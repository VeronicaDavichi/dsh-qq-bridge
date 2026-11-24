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

现有 `qq-bridge`（单文件 `bridge.js` 12,715 行）是个**外部进程**：夹在 SnowLuma 和 DSH 之间，
靠 131 个 HTTP 端点 + 33 个 MCP 工具 + HTTP/Cookie 认证工作。实测代价：

| 指标 | 实测值 | 成因 |
|---|---|---|
| 每会话固定前缀 | **≈50.4k token** | 33 工具 schema 7.9k + 人设 + 唤醒模板 |
| 每轮 LLM 往返 | **9.6 步** | LLM 要自己决定回不回、读消息、选表情、发消息、mark_read、设唤醒 |
| 每轮延迟 | **14 秒** | ≈1.5s/步 × 9.6 步 |
| 唤醒提示词重复率 | **64%** | 13 段死字面量逐字重发（22 条共 72,792 字符） |
| 工具 schema 浪费 | **4.0k token** | 19/33 工具在 229 次调用窗口内 0 调用 |
| compaction | **从未生效** | 会话从 50k 单调涨到 138k |

### 目标

**把「决策」从 LLM 移到代码，LLM 只做一件事：看着聊天记录，说一句话。**

验收口径（可二值判定）：

1. 单轮 LLM 步数 = **1**（零工具调用）
2. 上下文用量超过 `contextWindow × 0.75` 时自动压缩到 30%
3. 表情包**不进常驻提示词**，只在命中时出现
4. 配置全在 **DSH 插件配置页**可改，能一键重启桥接
5. 每账号一个 Workspace `QQ:昵称（QQ号）`；每群一个 Session `群名（群号）`
6. **每个 QQ Session 有独立配置页**，入口在「轨迹」之后
7. **唤醒即必说**：不提供「醒了可以不说」的配置项

### 不做什么（第一版）

- ❌ 黑话学习 / 联网搜索注入 / 语音发送；迁移旧 `state/*.json`
- ❌ 修改 DSH 核心；保留 131 个 HTTP 控制台端点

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
[system]      soul 人设卡 + 极简 prefix
[user·隐藏]   【群聊记录】张三：今天好热 / 李四：是啊
              append 空 → replace 成记录   ⇒ UI 看不到，模型看得到
[user·可见]   【现在】@你：芙芙在吗       ⇒ 正常 append
[assistant]   回复（agent 自然写入）
```

**原理**（`dsh-session/surface.ts`）：*"Append-origin events are that transcript's durable
source material; **replacement copies stay model-only**."* ⇒ UI 只渲染 append-origin，replace 副本只给模型。

| 层 | 写入方式 | UI | 模型 |
|---|---|---|---|
| 隐藏 | `append(空 content)` → `replace(成记录)` | 保留空版 | 看到完整记录 |
| 可见 | 直接 `append(触发句)` | 显示 | 显示 |

**已验证**：`deriveMessages()` 只返回 replace 后的版本（旧节点被遮蔽）。
但空消息本身会进 deriveMessages，所以两者**必须成对执行**。
**首轮必须先有 `system/message`**，否则 session 变 corrupt（详见下方技术底座）。
UI 是否渲染空气泡待实机观察。详见 `docs/probe-empty.md`。

### 机制 2：零工具 LLM 与输出包装

LLM **不注册任何工具**，只输出文本：

```
LLM 输出 → 桥接监听 assistant/message 捕获全文 → 代码包装 → SnowLuma 发送
```

**包装器职责**：按句读切 1~N 条（受 `send.burstMax` 限制）、长度裁剪、敏感词审计；
表情由机制 5 独立决定，包装器只按序插入；解析 `[引用:消息id]`；
空输出走兜底话术（唤醒必说，不跳过）。

### 机制 3：唤醒判定（纯代码，短路序）

继承 `evaluateWakeTriggerV2` 的语义，但**不再让 LLM 二次决定**：

| 序 | 条件 | 备注 |
|---|---|---|
| 1 | `private` | 私聊恒唤醒 |
| 2 | `atMention` / 引用自己 | **必回**（`mustReply`） |
| 3 | `poke` 拍一拍 | 必回（可回拍） |
| 4 | `nameMention` | 只匹配非引用正文 |
| 5 | `keywords` | 命中后过 `keywordProbability` 骰子，**没中继续往下判** |
| 6 | `speakerIds` / `probability` | 指定群友 / 普通消息概率 |
| — | `null` | 不唤醒，静默入队 |

**唤醒 = 必说**：任何一行命中，都会产生一次**必须产出消息**的 turn。

- 没有「唤醒但不说话」这个配置项（想安静就关掉触发源）
- LLM 输出空 / 只有标点 / 只剩元描述 → 代码重试一次 → 仍空则发兜底话术
- 「是否响应」100% 由代码决定，LLM 没有否决权
- **代码侧还有「值不值得开口」**：活跃度窗口（冷清时降概率）、冷却（刚说过不再搭腔，@ 例外）、
  连续未获回复降频（防自说自话）

> 会话级如何配置这些触发与兜底话术，见 [002-session-config-view](../002-session-config-view/README.md)。

### 机制 4：上下文压缩（按窗口百分比）

**触发：占 `contextWindow` 的 75%；目标：压到 30%。**

```
从 session.requestContext() 读 contextWindow（实测：deepseek-flash 是 1,000,000）
当前用量 = 最近一次 assistant/message 的 usage.inputTokens + cacheReadTokens
用量 > contextWindow × 0.75  →  压到 contextWindow × 0.3
```

**为什么压到 30% 而不是 50%**：压缩本身要重建历史（一次全量 cacheMiss + 摘要成本），
压一次就要管很久才划算。压到 50% 意味着「刚压完不久又要压」，频繁压缩比不压更贵。

**为什么用百分比而不是固定值**：

| 场景 | contextWindow | 触发 75% | 目标 30% |
|---|---|---|---|
| deepseek-flash | 1,000,000 | 750,000 | 300,000 |
| 自部署 Qwen 7B | 32,768 | 24,576 | 9,830 |
| 本地 8k | 8,192 | 6,144 | 2,458 |

写死「50 条」或「8000 字符」在小模型上**来不及**，在大模型上又**白压**。

**延迟不是压缩的动机**（实测：上下文涨 6.8 倍，延迟仍在 464~945ms）——
真正的原因是：① 小模型的硬上限 ② token 越多越贵。

**压缩动作**：把最旧的 K 条隐藏层节点**逐个 replace** 成一行摘要：

```js
for (const node of oldestHiddenNodes.slice(0, k)) {
  append('user/message',
    { content: [{ type:'text', text:'（已压缩：那次在聊空调）' }] },
    { surfaceOp: { op:'replace', startSeq: node, endSeq: node },
      sourceEventSeqs: [node] })
}
```

**为什么不一次性 range replace**：范围会跨过 `assistant` 节点，而 range replace 要求
`sourceEventSeqs` 覆盖所有被遮蔽节点——`assistant` 不可替换（机制 1），会失败。所以只能**单节点逐个压**。

**三种摘要策略**（按配置）：
1. 规则摘要（默认，零成本）：`（更早的 37 条已省略：最后是 王五「空调坏了」）`
2. LLM 摘要（可选）：对旧内容做一次额外调用，压成 2~3 句
3. 向量召回（可选）：旧内容进向量库，按当前话题召回 top-K 进摘要

**assistant 不处理**：删不掉，但零工具单步使其很小（100 轮 ≈ 1.2K token）；数百轮后靠 `/fork` 重建兜底。

### 机制 5：场景索引的表情系统

**核心修正**（2026-11-23 实测 16 张真实表情后）：索引是**场景描述**，不是情绪类别。

```
① init    每个表情：note（场景描述，主索引）+ tags[]（可选粗标签）；没 note 的走视觉子代理
② 每轮    最近 3~5 条消息 embedding vs 所有表情 note 的 embedding → top-N
          要发吗：rate（可配）× 自适应（可关）− 冷却
③ 要发    取 top-1，相似度 ≥ minConfidence 才发
```

**为什么不用七类做主索引**：实测 16 张里「装傻/装死」占 **6 张（37.5%）**，而七字里没有它
（「麻」是被动无语，「装傻」是主动表演）；「有大佬发言」这类围观姿态也映射不进七类。

**标签（`tags[]`）可拓展、多值**：默认 `典孝急乐绷麻草`，可加 `装傻/围观/傲娇/摸鱼`。
由**本地词典规则**从 note 推断（不调 LLM，见 005），只做筛选与统计，不参与检索主路径。

**判场景要看窗口**：只看「这波可以啊」判不出该用哪张，输入 = **最近 3~5 条消息**（同 004）。

**场景回流**：判定结果写进隐藏层 `【本轮场景：对方在装逼】`，让 LLM 回复自然贴合。

```sql
sticker(id PK, res_id, url, md5, remark, note, tags JSON, use_count, last_used_at)
sticker_vec(id INTEGER PK, embedding BLOB)      -- note 的向量，sqlite-vec 虚表
```

**配置**：`enabled` / `rate` / `adaptive` / `adaptiveRange` / `cooldownTurns` / `minConfidence`
（插件级 + 会话级覆盖，见 002）。

**初始化**：有备注走文本；空备注由子代理生成场景描述 —— 见 [005](../005-sticker-init-classify/README.md)。
实测标注见 [docs/sticker-scene-labels.md](../../docs/sticker-scene-labels.md)。

**硬约束**：表情数据**绝不进常驻提示词**；只有选中那一刻才出现在 user 消息里（≤60 字符）。

### 机制 6：多账号 + 工作区隔离 + 每账号工具集

```
账号 A（昵称a，号A）  →  Workspace【QQ:昵称a（号A）】
    ├─ Session【群X（群号）】  ← preset: qq-chat-A
    └─ Session【群Y（群号）】
账号 B（昵称b，号B）  →  Workspace【QQ:昵称b（号B）】 ← 同群、不同工作区、不同工具集
```

| 对象 | 写法 | API |
|---|---|---|
| Workspace | `QQ:昵称（QQ号）` | `workspaceRegistry.create(path, title)` + **`attachSession()`** |
| Session | `群名（群号）` | `sessionTitle.rename()`，`source:{kind:'user'}` 会 pin 住 |

**⚠️ 两个实测坑**：
1. workspace 的 `sessionIds` **不会因为 cwd 匹配自动填充**，必须显式 `attachSession()`
2. `sessionTitle` / `workspaceRegistry` 在 `apply` 时可能还没就绪 —— 要延迟获取

**工具的两级控制**：

| 层级 | 控制什么 | 机制 | 何时生效 |
|---|---|---|---|
| 账号级 | **加载**哪些 MCP | agent preset 的 plugins 行 | session 创建时绑定，之后固定 |
| 会话级 | **可见**哪些 MCP | `agent.ctx` 上 `tools.restrict({allow, deny})` | 随时改，立即生效 |

`agentPresets.select()` 只允许在 session **首次 turn 之前**选择，`recompose()` 也要求 "blank Agent"
⇒ 「加载」定下就不能改（改要重建 session）。但 `tools.restrict()` 可以随时增删，且三层对齐
（schema 展示 / `get()` / `executable()`）保证真隔离。

**⚠️ 零工具必须靠 `restrict` 而非 preset** —— `assemble()` 会把全局与 scoped 工具**合并**，
preset 挡不住（实测全局 212 个、旧版 QQ 会话可见 **205 个**）。写法见 003。

> 会话级的字段与 UI 见 [002-session-config-view](../002-session-config-view/README.md)。

### 机制 7：两级配置页与重启

- **全局配置页**：Host 导出 `Config`（字段带 `.extra('volatile', true)`）；Client 注册
  `settings.section`，读 `settings.describe()` 渲染
- **会话配置页**：每会话独立，入口在「轨迹」之后，三层继承（全局 → 账号 → 会话）
- **重启按钮**：Host Remote `qqBridge.restart()` 重建 SnowLuma 连接 + 重载表情库
  （重启的是**桥接连接**，不是 DSH 进程）
- **凭证**：SnowLuma token 走 `ctx.credentials`，不落明文进配置

> 会话配置页见 [002](../002-session-config-view/README.md)；MCP 技能提示见
> [003](../003-mcp-skill-hints/README.md)。

### 配置契约（草案，字段以 schemastery 为准）

```
accounts[]: { qq, nickname, wsUrl, httpUrl, httpTokenRef, wsTokenRef, homeDir,
              enabled, workspacePath, tools: { mcps: string[], deny: string[] } }
common:     { mcps: string[], agentPresetBase }
wake:       { atMention, nameMention, poke, keywords[], keywordProbability,
              probability, speakerIds[], cooldownMs, maxWakePerHour }
context:    { thresholdRatio: 0.75, targetRatio: 0.3, summaryMode: rule|llm|vector }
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
| `node:sqlite` + `sqlite-vec` 0.1.9 | ✅ `loadExtension`（需 `{allowExtension:true}`）；`vec0.dll` KNN |
| bge-m3 / FTS5 | bge-m3 1024 维 ✅；FTS5 `unicode61` ✅、`trigram` ❌ |
| append-origin 与 replace 副本分离 | ✅ `replacement copies stay model-only` |
| `ctx.tools.execute()` 跑 MCP | ✅ 不写 Session 事件；错误在结果里不抛异常 |
| `agentPresets.select` | ✅ 仅「首次 turn 之前」可换 → 拆加载/可见两级 |
| `tools.restrict` | ✅ **必须 agent.ctx**；`allow:[]` 合法扣到 0 工具 |
| `requestContext().contextWindow` | ✅ 实测 1,000,000（deepseek-flash） |
| 延迟 vs 上下文长度 | ✅ 涨 6.8 倍仍在 464~945ms，**无趋势性上升** |
| `conversation.view` / `settings.section` / 标题 API | ✅ 前者 `scope:session`（chat 0 / trajectory 10） |

### 关键风险

| 项 | 影响 | 缓解 |
|---|---|---|
| 空 content 的 user 在 Chat 面板如何渲染 | 双层「隐藏」是否真看不见 | 待实机验证；退路是极短占位符 |
| 零工具后 LLM 输出旁白 / 被注入内容带跑风格 | 群里出戏 | 极简 prefix + 输出清洗；注入内容加框定 |
| 动态 preset 热重载抖动 / WS 泄漏 | 闪断 / 重复收消息 | 账号变更整批重建；`ctx.effect` 严格清理 |
| assistant 回复不可删除会累积 | 数百轮后膨胀 | 靠机制 4 压缩；`/reset` 或 `fork` 兜底 |

### 备选方案（已否决）

| 方案 | 否决原因 |
|---|---|
| 继续外部进程 + HTTP | 认证/端口/令牌开销无法消除 |
| 用 assistant 承载上下文 + replace 裁剪 | 平台硬约束：assistant 不能 replace（见机制 1） |
| 用 developer role 承载上下文 | 语义偏系统指令，模型会当成约束而非记忆 |
