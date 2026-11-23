---
status: planned
created: 2026-11-23
priority: high
tags:
- plugin
- qq
- architecture
- rewrite
---

# 001 dsh-qq-bridge：进程内 QQ 桥接插件

> **Status**: planned · **Priority**: high · **Created**: 2026-11-23

## Overview

### 要解决什么

现有 `qq-bridge`（`E:\NodeProjects\qq-bridge`，单文件 `bridge.js` 12,715 行）是一个**外部进程**：
它夹在 SnowLuma 和 DSH 之间，靠 131 个 HTTP 端点 + 33 个 MCP 工具 + HTTP/Cookie 认证工作。
实测代价（`docs/architecture-for-rewrite.md` §7）：

| 指标 | 实测值 | 成因 |
|---|---|---|
| 每会话固定前缀 | **≈50.4k token** | 33 工具 schema 7.9k + 人设 + 唤醒模板 |
| 每轮 LLM 往返 | **9.6 步** | LLM 要自己决定回不回、读消息、选表情、发消息、mark_read、设唤醒 |
| 每轮延迟 | **14 秒** | ≈1.5s/步 × 9.6 步 |
| 唤醒提示词重复率 | **64%** | 13 段手写死字面量逐字重发（22 条共 72,792 字符，其中 46,844 是重复） |
| 表情策略注入 | **500 字符/条** | 每轮重发 697 字符策略 + 266 字符表情列表 |
| 工具 schema 浪费 | **4.0k token** | 19/33 工具在 229 次调用窗口内 0 调用 |
| compaction | **从未生效** | 会话从 50k 单调涨到 138k，130 步内 0 次回落 |

### 目标

**把"决策"从 LLM 移到代码，LLM 只做一件事：看着聊天记录，说一句话。**

验收口径（可二值判定）：

1. 单轮 LLM 步数 = **1**（零工具调用）
2. **记录容器恒定**：每轮只有 1 个 `user` 容器节点，内容受 `contextMaxBlocks/Chars` 约束
3. 表情包**不进常驻提示词**，只在命中时出现
4. 配置全部在 **DSH 插件配置页**可改，且能一键重启桥接
5. 多机器人账号：每账号一个 Workspace，命名 `昵称（QQ号）`
6. 每群一个 Session，命名 `群名（群号）`；每账号可挂独立工具集
7. **每个 QQ Session 有独立配置页**，入口在会话标签栏「轨迹」之后
8. **唤醒即必说**：不提供「醒了可以不说」的配置项

### 不做什么（第一版明确不做）

- ❌ 黑话学习 / 联网搜索注入 / 语音发送
- ❌ 迁移旧 `state/*.json`、修改 DSH 核心
- ❌ 保留 131 个 HTTP 控制台端点（改为 DSH 配置页 + Remote action）

## Design

### 架构总览

```
       WS          WS + HTTP                ┌──────────────────────────────┐
  QQ ◄────► SnowLuma ◄──────────► DSH 进程 │  dsh-qq-bridge 插件（进程内）  │
                (多账号)                    │                              │
   ┌──────────────┐                        │  决策层（纯代码）              │
   │ bge-m3 可选   │◄──(可选 embedding)──────│   唤醒判定 / 表情检索 /        │
   │ 1024 维       │                        │   mark_read / 唤醒配置 /       │
   └──────────────┘                        │   摘要压缩                    │
                                            │         │                    │
                                            │         ▼                    │
                                            │  ctx.sessions.append()       │
                                            │  ctx.agentPresets.register() │
                                            │  ctx.settings.section        │
                                            └──────────────────────────────┘
```

**关键转变**：不再是外部进程调 DSH HTTP API，而是进程内 Host 插件，直接持有
`ctx.sessions` / `ctx.agentLoop` / `ctx.agentPresets` / `ctx.settings` / `ctx.webServer`，
消除了 HTTP 认证、Cookie 铸造、端口发现、令牌传递四层开销。

### 机制 1：LLM 视角的历史结构

**人设不动**：沿用 DSH 的 soul 人设卡（`soul-md` 的「蓝色大肥鱼」）。preset 的
`persona.prefix` 重写为极简版（安全规则 + 「直接输出要说的话，不要解释」）。

**⚠️ 探针实测（2026-11-23）推翻了一版设计**：`assistant/message` **不能用 `surfaceOp: replace`**，
因为它禁止 `sourceEventSeqs`（类型里是 `never`），而 replace 又强制要求它。硬约束，绕不过。

| role | append | replace（单条/范围） | 说明 |
|---|---|---|---|
| `assistant` | ✅ | ❌ / ❌ | `embeds its source stream and cannot carry sourceEventSeqs` |
| `user` | ✅ | ✅ / ✅ | **采用** |
| `developer` | ✅ | ✅ / ✅ | 可用，但语义偏系统指令 |
| `system` | ✅ | ⚠️ / ❌ | node 0 是 system prompt |

**所以聊天记录必须用 `user/message`**（assistant 写进去就删不掉）。

**结构（双层：隐藏 + 可见）**：

```
┌─────────────────────────────────────────────────┐
│ system: soul 人设卡 + 极简 prefix（不动 / 重写）  │
├─────────────────────────────────────────────────┤
│ user(隐藏): 【群聊记录】张三：今天好热 / 李四：是啊 │ ← append 空→replace 成记录
├─────────────────────────────────────────────────┤ │    UI 看不到，模型看得到
│ user(可见): 【现在】@你：芙芙在吗                  │ ← 正常 append
├─────────────────────────────────────────────────┤
│ assistant: ��复（agent 自然写入）                 │
└─────────────────────────────────────────────────┘
```

**原理**（`dsh-session/surface.ts` 原文）：

> "Append-origin events are that transcript's durable source material;
> **replacement copies stay model-only**."

UI 只渲染 append-origin 事件；replace 出来的副本**只有模型看得见**。

| 层 | 写入方式 | UI | 模型 |
|---|---|---|---|
| 隐藏 | `append(空 content)` → `replace(成记录)` | 保留 append 版（空） | 看到 replace 后的记录 |
| 可见 | 直接 `append(触发句)` | 显示 | 显示 |

**已验证（探针）**：`append(空)` → `replace(成记录)` 后，`deriveMessages()` 只返回 replace 后的版本
（旧节点被遮蔽），模型拿到完整记录；但空消息本身会进 deriveMessages，所以两者**必须成对执行**。
UI 是否渲染空气泡待实机观察。详见 `docs/probe-empty.md`；每轮只塞新的，累积到阈值再压缩（机制 4）。

### 机制 2：零工具 LLM 与输出包装

LLM **不注册任何工具**。它只输出文本。

```
LLM 输出文本
   → 桥接监听 assistant/message 事件捕获全文
   → 代码包装：分条 / 表情插入 / 引用绑定 / 限流
   → SnowLuma HTTP send_group_msg
```

**包装器的职责**（姐姐说的「经代码包装后发给 SnowLuma」）：
- 按句读/换行切 1~N 条（受 `send.burstMax` 限制，默认 2）；长度裁剪、敏感词审计
- 表情命中且 LLM 未指定 → 按混合策略插入
- 解析 `[表情:N]` / `[引用:消息id]` 轻量标记（标记说明只在首次唤醒注入一次）
- 空输出 / 只有标点 → 走兜底话术（唤醒必说，不跳过）

### 机制 3：唤醒判定（纯代码，短路序）

继承 `evaluateWakeTriggerV2` 的语义，但**不再让 LLM 二次决定**：

| 序 | 条件 | 备注 |
|---|---|---|
| 1 | `private` | 私聊恒唤醒 |
| 2 | `atMention` / 引用自己 | **必回**（`mustReply`） |
| 3 | `poke` 拍一拍 | 必回（可回拍） |
| 4 | `nameMention` | 只匹配非引用正文 |
| 5 | `keywords` | 命中后过 `keywordProbability` 骰子，**没中继续往下判** |
| 6 | `speakerIds` | 指定群友 |
| 7 | `probability` | 普通消息概率 |
| — | `null` | 不唤醒，静默入队 |

**唤醒 = 必说**：任何一行命中，都会产生一次**必须产出消息**的 turn。

- 没有「唤醒但不说话」这个配置项（想安静就关掉触发源）
- LLM 输出空 / 只有标点 / 只剩元描述 → 代码重试一次 → 仍空则发兜底话术
- 「是否响应」100% 由代码决定，LLM 没有否决权

> 会话级如何配置这些触发（以及兜底话术），见 [002-session-config-view](../002-session-config-view/README.md)。

**新增：代码侧「值不值得开口」**（替代 LLM 的自主判断）
- 活跃度窗口：最近 N 分钟群内消息数低于阈值 ⇒ 降低概率
- 冷却：距上次发言 < `replyCooldownMs` ⇒ 跳过概率类唤醒（@ 例外）
- 连续未获回复次数超阈值 ⇒ 降频（防止自说自话）

### 机制 4：上下文压缩

**平时不压缩**：每轮只 append 一条隐藏层记录，节点数随轮数增长。

触发：`隐藏层节点数 > context.maxBlocks`（默认 50）或总字符 > `context.maxChars`。

**压缩动作**：把最旧的 K 条隐藏层节点**逐个 replace** 成一行摘要：

```js
for (const node of oldestHiddenNodes.slice(0, k)) {
  append('user/message',
    { content: [{ type:'text', text:'（已压缩：那次在聊空调）' }] },
    { surfaceOp: { op:'replace', startSeq: node, endSeq: node },
      sourceEventSeqs: [node] })
}
```

**为什么不一次性 range replace**：范围会跨过 `assistant` 节点，
而 range replace 要求 `sourceEventSeqs` 覆盖所有被遮蔽节点——`assistant` 不可替换，会失败。
所以只能**单节点逐个压**。

**三种摘要策略**（按配置）：
1. 规则摘要（默认，零成本）：`（更早的 37 条已省略：最后是 王五「空调坏了」）`
2. LLM 摘要（可选）：对旧内容做一次额外调用，压成 2~3 句
3. 向量召回（可选）：旧内容进向量库，按当前话题召回 top-K 进摘要

**assistant 不处理**：删不掉，但零工具单步使其很小（100 轮 ≈ 1.2K token）；
数百轮后靠 `/reset` 或 `sessions.fork` 重建兜底。

### 机制 5：表情包检索（两套，默认无 embedding）

**数据模型**（`node:sqlite` 内置，零原生依赖）：

```sql
sticks(id TEXT PK, res_id, url, md5, remark, note, tags, source, use_count, last_used_at)
stick_terms(term TEXT, sticker_id TEXT, weight REAL)   -- 2-gram / 英文词 / 显式标签
stick_vec(id INTEGER PK, embedding BLOB)               -- 可选，sqlite-vec 虚表
```

**写入**：备注/note/tags → 中文 2-gram + 英文按词 进 `stick_terms`（**永远建**）；
配置了 embedding 端点时另算向量进 `stick_vec`（可选）。

**检索**：无 embedding（默认）`query → 2-gram → 倒排 → TF-IDF → top-N`；
有 embedding 时 `terms 粗筛 top-50 → 向量 KNN → (可选 reranker) → top-N`。

**投递（混合策略）**：
- `score ≥ autoSendThreshold`（默认 0.82）→ **代码直接发**，不打扰 LLM
- `score` 在 [候选阈值, autoSendThreshold) → 在触发消息里附 3 个候选：`【可发表情】1:无语 2:白眼 3:扶额`
- `score < 候选阈值` → 不出现

**硬约束**：表情数据 **绝不进常驻提示词**。只有被选中那一刻才出现在 user 消息里（≤60 字符）。

### 机制 6：多账号 + 工作区隔离 + 每账号工具集

**层级**：

```
机器人账号 A（昵称a，2751722562）   →  Workspace【昵称a（2751722562）】
    ├─ Session【群X（485490399）】  ← preset: qq-chat-A
    └─ Session【群Y（995137175）】
机器人账号 B（昵称b，xxx）          →  Workspace【昵称b（xxx）】
    └─ Session【群X（485490399）】  ← preset: qq-chat-B（不同工具集）
```

**命名实现**：
| 对象 | 写法 | API |
|---|---|---|
| Workspace | `昵称（QQ号）` | `workspaceRegistry.create(path, title)` / `workspace.setTitle()` |
| Session | `群名（群号）` | `sessionTitle.rename()`，`source:{kind:'user'}` 会 pin 住（自动命名停用） |

**每账号工具集**：插件按配置**动态注册 agent preset**
`agentPresets.register({ id: 'qq-chat-<account>', plugins: [...] })`，
plugins 列表 = 基础行 + 该账号的 MCP 列表 + 全局共享 MCP 列表。
Session 创建时用 `agentPresets.select(agent, presetId)` 绑定。

**工具的两级控制**（重要）：

| 层级 | 控制什么 | 机制 | 何时生效 |
|---|---|---|---|
| 账号级 | **加载**哪些 MCP | agent preset 的 plugins 行 | session 创建时绑定，之后固定 |
| 会话级 | **可见**哪些 MCP | `agent.ctx` 上 `tools.restrict({allow, deny})` | 随时改，立即生效 |

原因：`agentPresets.select()` 只允许在 session **首次 turn 之前**选择，
`recompose()` 也要求 "blank Agent"。所以「加载」一旦定下就不能改（改要重建 session、丢上下文）。
但 `tools.restrict()` 可以在 agent 生命周期内随时增删，且它的三层对齐
（schema 展示 / `get()` 查找 / `executable()` 执行）保证了真正的隔离。
会话级只能在账号已加载的集合里选，超出范围时提示而不是自动拉起。

> 会话级的字段与 UI 见 [002-session-config-view](../002-session-config-view/README.md)。

### 机制 7：两级配置页与重启

- **全局配置页**：Host 导出 `Config`（schemastery，字段带 `.extra('volatile', true)`）；
  Client 注册 `settings.section`，渲染表单读 `settings.describe()`
- **会话配置页**：每个 QQ Session 有自己的配置页，入口在会话标签栏「轨迹」**之后**，
  可覆盖唤醒词/概率/响应方式；三层继承（全局 → 账号 → 会话）
- **重启按钮**：Host Remote action `qqBridge.restart()` → 断开并重建所有 SnowLuma 连接
  + 重载表情库（重启的是**桥接连接**，不是 DSH 进程）
- **凭证**：SnowLuma 的 HTTP/WS token 走 `ctx.credentials`，不落明文进配置

> 会话配置页见 [002-session-config-view](../002-session-config-view/README.md)；
> 每个 MCP 的会话级**技能提示**（让模型知道何时拉起它）见
> [003-mcp-skill-hints](../003-mcp-skill-hints/README.md)。

### 配置契约（草案，字段以 schemastery 为准）

```
accounts[]: { qq, nickname, wsUrl, httpUrl, httpTokenRef, wsTokenRef, homeDir,
              enabled, workspacePath, tools: { mcps: string[], deny: string[] } }
common:     { mcps: string[], agentPresetBase }
wake:       { atMention, nameMention, poke, keywords[], keywordProbability,
              probability, speakerIds[], cooldownMs, maxWakePerHour }
context:    { maxBlocks, maxChars, summaryMode: rule|llm|vector, keepChars }
send:       { burstMax, minGapMs, maxSendPerMinute, maxSendPerHour }
sticker:    { enabled, autoSendThreshold, candidateThreshold, candidates, promptOnceOnly }
embedding:  { enabled, endpoint, model, rerankModel, dimensions }   // enabled=false 时走倒排
llm:        { provider, model, reasoningEffort, maxTokens }
```

### 数据落盘

`qq-bridge.sqlite`（插件数据目录）存表情、terms、向量、消息游标、`session_config`；
账号凭证走 `ctx.credentials`；Session 历史由 DSH 原生管理；定时器与队列只在内存。

## Plan

### P0 — 最小闭环（单账号，单群，文字）

- [ ] 插件骨架：`package.json` + `cordis.patch.yml` + `index.js`（Host）+ `Config` schema
- [ ] SnowLuma WS 客户端：单账号连接、事件入队、HTTP 发送封装
- [ ] 唤醒判定：atMention / private / probability 三条先行
- [ ] 历史注入：`assistant/message` append + 一行 user 触发
- [ ] 回合驱动：append user → 等 `turn/end` → 取 assistant 文本
- [ ] 输出包装：分条 + 空输出跳过 + 长度裁剪
- [ ] 端到端：QQ 发一句 → 收到回复

### P1 — 表情与上下文

- [ ] SQLite schema + 2-gram 倒排写入与检索
- [ ] 表情同步（`fetch_custom_face_detail` → 入库）
- [ ] 混合投递（直发阈值 / 候选编号）
- [ ] 上下文压缩（规则摘要 + `surfaceOp: replace`）
- [ ] `[表情:N]` / `[引用:id]` 轻量标记解析

### P2 — 多账号与工具集

- [ ] 多账号连接管理（N 条 WS）
- [ ] Workspace 命名 + Session 命名
- [ ] 动态 preset 注册（每账号工具集）
- [ ] 凭证走 `ctx.credentials`
- [ ] 可选 embedding（sqlite-vec + bge-m3）

### P3 — UI 与生产化

- [ ] `settings.section` 全局配置页（插件级）
- [ ] **`conversation.view` 会话配置页**（`id: qq-bridge-config`, `order: 20`）：
      `session_config` 表 + 三层覆盖 + Host `@Remote` + Client 组件 + 非 QQ 会话不渲染
- [ ] 重启按钮（Remote action）+ 状态面板（连接数/今日发言/token）
- [ ] 富交互：@ / 拍一拍 / 图片 / 转发 / 视觉理解
- [ ] 重启自愈、断线重连、告警

## Test

### 可二值判定的验收

- [ ] 单轮 LLM 步数 = 1（查 `token-usage` 或 session 事件 `step/start` 计数）
- [ ] **双层生效**：隐藏层 user 在 Chat 面板不可见（或仅空占位），可见层触发句正常显示
- [ ] 每轮隐藏层只新增 1 条，累积过阈值后触发压缩，压缩后节点数回落
- [ ] 压缩只动隐藏层（`user`），assistant 节点数量不受影响
- [ ] 表情数据不出现在常驻提示词（grep 投递全文）
- [ ] 配置页改动后重启按钮生效：连接数从 0 → N
- [ ] 两账号同时在线：各自 Workspace 标题符合 `昵称（QQ号）`
- [ ] 同群跨账号：出现两个 Session，分属不同 Workspace，标题都是 `群名（群号）`
- [ ] 每账号工具集隔离：A 账号的 session 看不到 B 账号的 MCP 工具
- [ ] 会话级 MCP 隔离：同账号两个群，A 群屏蔽「记忆X」后 A 群看不到、B 群仍可见
- [ ] 会话级 MCP 改动后**无需重建 session**，下一轮请求的 schema 即不含被屏蔽项
- [ ] 屏蔽的三层对齐：`tools.get()` 查不到、`tools.executable()` 拒绝、模型 schema 里消失
- [ ] **会话配置页出现在「轨迹」右侧**，标签文字为「配置」/「QQ 配置」
- [ ] 会话配置改动后**无需重启**，下一条消息即按新配置判定（验证：把 probability 从 0 改成 1，普通消息立刻唤醒）
- [ ] 三层覆盖生效：全局改 → 账号改 → 会话改，逐层优先生效
- [ ] 普通 DSH 会话**不出现**该标签页
- [ ] 无 embedding 配置下，表情检索仍能命中（2-gram 倒排）
- [ ] 断网 30s 后恢复：WS 自动重连，无消息丢失（队列）

### 回归对照（与旧 qq-bridge）

- [ ] 同一句话 @ 桥接，回复质量主观不低于旧版
- [ ] 被 @ 必回率 = 100%（连续 20 次）
- [ ] 普通消息概率唤醒率落在配置值 ±30% 内

## Notes

### 已实测确认的技术底座（2026-11-23）

完整探针日志与错误原文见 [docs/probe-2026-11-23.md](../../docs/probe-2026-11-23.md)（原始日志在 `docs/probe-logs/`）。摘要：

| 项 | 结果 |
|---|---|
| `node:sqlite` + `sqlite-vec` 0.1.9 | ✅ `DatabaseSync`+`loadExtension`（需 `{allowExtension:true}`）；`vec0.dll` KNN 距离 0/0.141/1.414 |
| FTS5 / bge-m3 | `unicode61` ✅、`trigram` ❌ 该 Node 未编译；bge-m3 1024 维 ✅ |
| **append-origin 与 replace 副本分离** | ✅ 源码注释明确：`replacement copies stay model-only` |
| **`ctx.tools.execute()` 跑 MCP** | ✅ 可执行且**不写 Session 事件**（004 的地基）；错误在结果里不抛异常 |
| `turn`/`step` 递增校验 | ❌ 无校验，任意值可 append |
| `agentPresets.register()` / `select` | ✅ 运行时注册；`select` 仅「首次 turn 之前」可换 → 拆加载/可见两级 |
| `tools.restrict({allow,deny})` | ✅ 按 agent scope，立即生效，三层对齐 |
| `conversation.view` / `settings.section` | ✅ 前者 `scope:session`（chat 0 / trajectory 10） |
| `sessionTitle.rename()` / `workspace.setTitle()` | ✅ 均可自定义标题（session 会 pin） |

### 关键风险与开放问题

| 项 | 影响 / 问题 | 缓解 / 待定 |
|---|---|---|
| **空 content 的 user 在 Chat 面板如何渲染** | 双层「隐藏」是否真的看不见 | **待实机验证**；若仍显气泡，退路是极短占位符 |
| 零工具后 LLM 输出旁白（"我要回复…"） | 群里出戏 | 极简 prefix + 输出清洗 |
| 每账号动态 preset 触发热重载抖动 | 连接闪断 | 账号变更整批重建，不做增量 |
| 插件内 WS 长连接在 DSH 重载时泄漏 | 重复收消息 | `ctx.effect` 严格注册清理 |
| `ctx.credentials` API 未逐项实测 | 凭证流程卡住 | P2 前验证 `resolve/set` |
| DSH 升级导致 Session 事件契约漂移 | 注入失效 | 启动自检 + 显式失败（不静默） |
| assistant 回复不可删除会累积 | 数百轮后膨胀 | 零工具单步使其很小；`/reset` 或 `fork` 重建兜底 |
| 多账号的 SnowLuma 发现方式 | 自动扫 vs 显式配 | P2 定 |

### 备选方案（已否决）

| 方案 | 否决原因 |
|---|---|
| 继续外部进程 + HTTP | 认证/端口/令牌开销无法消除 |
| 用 assistant 承载上下文 + replace 裁剪 | 平台硬约束：assistant 不能 replace（见机制 1） |
| 用 developer role 承载上下文 | 语义偏系统指令，模型会当成约束而非记忆 |
| 每次唤醒新建 Session | 丢 preset、丢缓存、成本更高 |
| 全量向量化（无倒排） | 用户明确要求无 embedding 也能工作 |
