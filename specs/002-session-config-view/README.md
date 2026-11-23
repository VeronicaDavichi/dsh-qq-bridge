---
status: planned
created: 2026-11-23
priority: high
parent: '001'
tags:
- plugin
- ui
- session-config
---

# 002 会话级配置视图（「轨迹」后面的 QQ 配置页）

> **Status**: planned · **Priority**: high · **Created**: 2026-11-23
> **Parent**: [001 dsh-qq-bridge](../001-dsh-qq-bridge-plugin/README.md)

## Overview

### 要解决什么

001 定的是**全局**配置（插件 Config + DSH 设置页）。但 QQ 的实际使用里，每个群的氛围完全不同：

- 有的群严肃，不该被概率唤醒
- 有的群玩梗，要多接话
- 有的群只在被 @ 时才该说话
- 有的群要停用表情

把全部这些塞进全局配置，等于每次换群都要改全局再改回来。所以需要**每个 Session 自己的配置**。

### 目标

1. 每个 QQ Session 有独立配置页
2. 入口在会话标签栏 **「轨迹」之后**（第三个标签）
3. 修改**立即生效**，不需要重启桥接
4. 三层继承：全局 → 账号 → 会话，逐层覆盖
5. 非 QQ 会话**不出现**这个标签页
6. 支持「恢复继承值」
7. **唤醒即必说**：不提供「醒了可以不说」的配置项

### 不做什么

- ❌ 不做全局配置页（那是 001 的 `settings.section`）；不允许会话级改连接参数或 LLM 模型

## Design

### Slot 落点（已实测确认）

`conversation.view` 是 `scope: session` 的 list slot，owner 契约：

> "Registered Conversation target Views, rendered one at a time."

现有 occupants：

| id | order | 显示 |
|---|---|---|
| `chat` | 0 | 对话 |
| `trajectory` | 10 | 轨迹 |

**注册第三个 entry 即可出现在「轨迹」后面**：

```js
ctx.slots.inject('conversation.view', () => ctx.slots.register({
  name: 'conversation.view',
  id: 'qq-bridge-config',
  order: 20,
  label: () => t('view.title'),   // 「QQ 配置」；thunk 跟随语言
}, QQSessionConfigView));
```

该 slot 的标准 props 已含 `sessionId: SessionId`、`useSession`、`useProjection`，
所以组件**天然知道服务于哪个会话**，不需要额外传参。

> 备选点 `conversation.session.header.views.actions` 是「More 菜单里的行」，
> 只在标签被宽度预算折叠时出现，**不作为主入口**。

### 三层继承

```
全局默认（001 的插件 Config，DSH 设置页）
   └─ 账号级（accounts[i]，同一机器人账号下所有群共享）
        └─ 会话级（本篇，per-session）
             effective = session ?? account ?? global
```

UI 上每一行标注它当前的值来自哪一层：

```
普通消息概率  [1]%    ← 继承自账号
关键词        [芙芙]  ← 本会话自定义   [恢复继承]
```

### 唤醒必说（无例外）

**没有「唤醒了但不说话」这个配置项。** 一旦代码判定该唤醒，本轮就必须产出至少一条消息。

```
代码唤醒判定命中
   └─ 产生一次 turn（必说）
        ├─ LLM 有实质输出 ──→ 包装 → 发送 ✅
        ├─ 输出空 / 只有空白或标点
        │     └─ 重试一次（附「直接说话，不要解释」的一句话）
        │           └─ 仍空 → 发 fallbackReplies 随机一条 ✅
        └─ 输出是元描述（「我要回复：xxx」）
              └─ 清洗器剥离前缀/引号 → 剩空则走兜底 ✅
```

推论：

- `atMention` 开关的语义只是**「@ 算不算唤醒触发」**，不是「@ 后要不要回」
- 想「安静」就关掉触发源（关键词清空、概率归零、关拍一拍），而不是配置「醒了不回」
- 兜底话术可配，默认 `["嗯","在","咋了","？"]`；**不允许配成空数组**（schema 校验拦截）
- 兜底也计入 `maxSendPerHour` 限频，但**不受 `cooldownMs` 抑制**（否则会绕过必说）

### MCP 的两级控制（为什么不是一个开关）

**诉求**：不同会话要加载不同的 MCP 工具（尤其不同记忆服务）。

**约束**（实测 `agentPresets` 契约）：

> `select(agent, preset)` — "Select a preset **before a session starts its first turn**"
> `recompose(ctx, id)` — "Rebind a **blank Agent**"

即：**session 跑过第一个 turn 后，preset 就固定了，不能换**。若会话级直接控制「加载」，
改一次配置就得重建 session（丢上下文）——不可接受。

**所以拆成两级**：

```
账号级（01 的 accounts[].tools.mcps）  →  决定「加载」哪些 MCP
                                          = agent preset 的 plugins 行
                                          = session 创建时绑定，之后不变

会话级（本篇 mcpAllow / mcpDeny）      →  决定「可见」哪些 MCP
                                          = ctx.tools.restrict({ allow, deny })
                                          = 在 agent.ctx 上，可随时改，立即生效
```

**可见性用 `tools.restrict` 的理由**（practices.md 推荐做法）：

> "Hiding tools from one agent is `ctx.tools.restrict()` on that agent's context;
> it keeps **schema presentation, lookup, and execution aligned**."

三层对齐 = 模型看不到 schema / `get()` 查不到 / `executable()` 拒绝执行。**是真正的隔离，不只是藏起来。**

**实现要点**：

| 项 | 说明 |
|---|---|
| 调用位置 | `agent.ctx`（拿到后立刻注册，跟着 agent 生命周期销毁） |
| 形态 | 优先用 `deny`（安全）；`allow` 需先校验名字存在，否则抛错 |
| 名字来源 | `ctx.tools.definitions()` 里以 `mcp__<server>__` 开头的工具名 |
| **重叠校验** | **UI 禁止同一 MCP 同时出现在 allow 与 deny**（保存前拦截并提示） |
| **冲突优先级** | 绕过 UI 直写 YAML 时，**`deny` 优先**（先 allow 再剔除） |
| 生效 | 返回 disposer；改配置 → 先 dispose 旧的 → 注册新的 → **下一轮即生效** |
| 注销 | 插件卸载 / agent 销毁时自动清理（`ctx.effect`） |

**边界**：会话级只能在**账号已加载**的集合里选。若某会话需要账号级没加载的 MCP，
UI 明确提示「请先在账号配置里加载」，**不自动拉起**（否则一个群拖累整账号）。
每个 MCP 的**会话级技能提示**（在这个群该怎么用它）见 [003](../003-mcp-skill-hints/README.md)。

### 存储

```sql
CREATE TABLE session_config (
  session_id     TEXT PRIMARY KEY,
  schema_version INTEGER NOT NULL DEFAULT 1,
  json           TEXT NOT NULL,
  revision       INTEGER NOT NULL DEFAULT 1,
  updated_at     INTEGER NOT NULL
);
```

**版本迁移策略**（已决议）：

- 每次 `SELECT` 后，用当前的 `defaultsSchema` 做一次**读时补齐**：
  缺失字段填默认、未知字段保留（不删，方便回滚）、类型不符则回退默认并在日志留痕
- 补齐是**纯内存**操作，不回写库（避免读操作产生写放大）
- 真正回写只发生在用户点「保存」时，此时顺带把 `schema_version` 升到当前值
- `schema_version` 比当前**新**（降级场景）→ 只读展示 + 提示「版本较新，请谨慎修改」

**为什么不放别处**：

| 候选 | 否决原因 |
|---|---|
| Session 事件 | 事件类型固定；`appendPluginRecord()` 仅限 DSH 实验包，且迁移只能 best-effort |
| DSH `settings` | 按 profile entry id 定位，是插件级不是 per-session |
| 一个 session 一个 JSON 文件 | 可，但查询/事务/并发都不如 SQLite；且已有 `qq-bridge.sqlite` |

**并发**：`revision` 做乐观锁，避免 UI 与代码同时改时互相覆盖。

### 会话级字段（对齐 qq-bridge 现有能力）

| 分组 | 字段 | 类型 / 默认 |
|---|---|---|
| 触发 | `atMention` | bool / true（算唤醒触发） |
| | `nameMention` | bool / true |
| | `poke` | bool / true |
| | `question` | bool / false |
| | `anyMessage` | bool / false |
| 关键词 | `keywords[]` | string[] / [] |
| | `keywordProbability` | 0~1 / 0.02 |
| 概率 | `probability` | 0~1 / 0.01 |
| 成员 | `speakerIds[]` | string[] / [] |
| 节奏 | `batchWindowMs` | 5000~120000 / 15000 |
| | `cooldownMs` | 0~3600000 / 60000 |
| 潜水 | `mode` | `diving` 或 `active`，默认 diving |
| | `infinite` | bool / true |
| | `sleepMs` | 60000~86400000 / 3600000 |
| 响应 | `burstMax` | 1~8 / 2 |
| | `proactive` | bool / false |
| | 表情 `stickerEnabled` / `stickerRate` / `stickerAdaptive` | bool / 0~1 / bool，默认 true / 0.2 / false |
| | `fallbackReplies[]` | string[] / `["嗯","在","咋了","？"]` |
| 工具 | `mcpAllow[]` | string[] / []（空=不限制；非空=只留这些） |
| | `mcpDeny[]` | string[] / []（屏蔽这些 MCP server） |
| | `llmTools[]` | string[] / []（**可选**：给 LLM 主动调的工具，默认空=零工具，见 003） |
| 上下文 | `contextMaxBlocks` | 2~100 / 12 |
| | `contextMaxChars` | 1000~50000 / 8000 |

**不在此列的字段**（放全局或账号级）：
`wsUrl` / `httpUrl` / token / `homeDir` / `llm.provider` / `llm.model` / `embedding.*` / `mcpOverride`
—— 后两个中 `mcpOverride` 见 001 的账号级工具集，本页只做「本会话额外禁用某工具」的后续增强。

### 读写通路（已实测确认）

```
Client 组件
   └─ host.call('getSessionConfig', { sessionId })
   └─ host.call('setSessionConfig', { sessionId, patch, revision })
        │
        ▼  (Package-private JSON RPC → Host 的 Remote namespace)
Host 插件
   ├─ qqBridge.getSessionConfig(sessionId)  → { effective, layers, revision }
   └─ qqBridge.setSessionConfig(...)        → 写 SQLite → 生效标记
```

> 依据：Client builtin `host` 的签名 `host.call(method, args)`；
> `dsh-cordis-client-runner` 的注释 "Route one `host.call` to the package's host half
> through the Remote namespace"。

**生效机制**：每个会话在内存里持有一份 `effectiveConfig`。写库后**同步刷新该会话的内存副本**，
下一条消息的 `evaluateWake` 立即按新值判定。**不重启、不重建连接。**

### 组件结构

```
QQSessionConfigView(props)
├─ useSession() → 当前 sessionId
├─ host.call('getSessionConfig', {sessionId})
│    → null  ⇒ 不是 QQ 会话 ⇒ return null（不渲染标签页）
├─ 表单（受控）
│   ├─ Section「唤醒触发」  5 个开关
│   ├─ Section「关键词」    chips + 概率滑杆
│   ├─ Section「节奏」      合并窗口 / 冷却
│   ├─ Section「潜水」      模式 / 时长
│   ├─ Section「响应方式」  必回 / 分条 / 主动 / 表情
│   └─ Section「上下文」    块数 / 字符
└─ 底部操作
    ├─ [恢复继承值]  → setSessionConfig({}, reset: true)
    └─ [保存]        → setSessionConfig(patch, revision)
        成功：toast + 行内「已保存」；失败：原样展示 error.message
```

**样式约束**（来自 practices.md）：
- 只用 `--dsw-alias-*` 主题 token，不写死颜色
- 不 `require` 任何 DSH Client 包；控件自己写（照抄 primitives 的 markup/CSS 并改前缀）
- `role="switch"` + `aria-checked`，保留 Escape / focus 行为
- 文案走 Client locale service

### UI 草图

```
┌─ QQ 配置 ───────────────────────────────────┐
│ 群X（485490399）  生效来源：会话级 ▾           │
├─────────────────────────────────────────────┤
│ 唤醒触发                                     │
│   @我或引用我（必回）              [●]        │
│   叫我的名字                       [●]        │
│   拍一拍                           [●]        │
│   被提问                           [○]        │
│   任意消息（活跃模式）              [○]        │
├─────────────────────────────────────────────┤
│ 关键词  (芙芙) (芙宁娜) [+ 添加]              │
│ 关键词命中概率        [2]%   ← 继承账号        │
│ 普通消息概率          [1]%   ← 本会话  恢复    │
├─────────────────────────────────────────────┤
│ 指定成员唤醒  [123456] [+ 添加]               │
│ 合并窗口 [15]s   发言冷却 [60]s               │
├─────────────────────────────────────────────┤
│ 响应方式                                     │
│   分条上限 [2]    主动开话题 [○]              │
│   使用表情 [●]                               │
│   兜底话术 (嗯)(在)(咋了)(？) [+ 添加]         │
├─────────────────────────────────────────────┤
│ 工具（MCP）  ← 只能从账号已加载的服务里选      │
│   [●] 记忆A   [●] 记忆B   [○] 搜索           │
├─────────────────────────────────────────────┤
│ 上下文  保留块数 [12]  最大字符 [8000]         │
├─────────────────────────────────────────────┤
│                    [恢复继承值]  [保存]       │
└─────────────────────────────────────────────┘
```

### 降级与边界

| 情况 | 行为 |
|---|---|
| 非 QQ 会话 | `getSessionConfig` 返回 `null` → 组件 return null → **标签页不出现** |
| session_config 无记录 | 用账号级/全局值，UI 标「继承」 |
| DB 不可用 | `host.call` 返回 error → 组件显示只读错误提示，**不白屏** |
| 并发写冲突 | `revision` 不匹配 → 返回 `conflict` → UI 提示「已被别处修改，刷新后重试」 |
| Session 被归档 | 配置保留（按 sessionId），不清理 |

## Plan

### P0 — 数据层

- [ ] `session_config` 建表 + 迁移（幂等 `CREATE TABLE IF NOT EXISTS`）
- [ ] `schema_version` + 读时补齐默认值（缺失补、未知留、类型不符回退+留痕）
- [ ] `resolveEffective(sessionId)` 三层合并 + `layers` 溯源信息
- [ ] `revision` 乐观锁读写

### P1 — Host 接口

- [ ] `getSessionConfig(sessionId)` → `{ effective, layers, revision } | null`
- [ ] `setSessionConfig(sessionId, patch, expectedRevision)` → `{ ok } | { conflict }`
- [ ] 暴露到 Remote namespace（method 名与 `host.call` 对齐，需按 `dsh-api-remotes` 契约确认）
- [ ] 写入后同步刷新该会话内存副本
- [ ] **MCP 可见性**：`applyMcpRestriction(agent, cfg)` — 在 `agent.ctx` 上 `tools.restrict({allow, deny})`，
      改配置时先 dispose 旧限制再注册新的
- [ ] 名字校验：`allow` 里的每个名字必须存在于 `tools.definitions()` 的 `mcp__*` 集合，否则拒绝并提示

### P2 — Client 视图

- [ ] `dsh.client` 声明 + `client.js` 工厂
- [ ] `conversation.view` 注册（`id: qq-bridge-config`, `order: 20`）
- [ ] 表单组件（开关 / 数字 / chips / 成员列表）
- [ ] 继承来源标注 + 「恢复继承值」
- [ ] 保存 / 冲突 / 错误三态
- [ ] locale（zh / en）

### P3 — 打磨

- [ ] 实时预览「当前生效值」
- [ ] 一键「本群静默 1 小时」
- [ ] 最近命中记录（哪条消息触发了唤醒）

## Test

### 可二值判定

- [ ] 标签栏出现「QQ 配置」，位置在「轨迹」**右侧**
- [ ] 普通 DSH 会话**不出现**该标签
- [ ] 改概率 0.01 → 1.00，保存后**下一条普通消息必然唤醒**（不重启）
- [ ] 三层覆盖：全局 0.01 / 账号 0.5 / 会话 1.0，把会话清掉 → 生效值变 0.5
- [ ] 关掉 `stickerEnabled` 后该群不再发表情
- [ ] **唤醒必说**：连续 20 次唤醒，每次都至少发出 1 条消息（含兜底话术）
- [ ] 关掉 `atMention` 后，@ 不再算唤醒触发（也就不存在这条唤醒）
- [ ] LLM 返回空文本 → 自动发 `fallbackReplies` 中随机一条，不出现「醒了没声」
- [ ] 并发：两个页面同时改同一会话 → 后改者收到 conflict 提示，数据不丢
- [ ] 断网时打开标签页 → 显示错误提示，不白屏
- [ ] 语言切 en → 标签与表单文案跟随

### 回归

- [ ] 不影响 `settings.section` 的全局配置页（001）
- [ ] 插件卸载后标签页消失（`ctx.slots.inject` 清理生效）

## Notes

### 已实测确认

| 项 | 结果 |
|---|---|
| `conversation.view` 可注册新 View | ✅ `kind:list`, `scope:session`，chat(0)/trajectory(10) |
| 组件能拿到 `sessionId` | ✅ 标准 props 含 `sessionId: SessionId` |
| Client → Host 私有 RPC | ✅ `host.call(method, args)` |
| 路由去向 | ✅ "through the Remote namespace" |
| `label` 支持 thunk | ✅ 每次投影重读，跟随语言 |

### 风险

| # | 风险 | 缓解 |
|---|---|---|
| R1 | `host.call` 的 method 命名格式未逐项实测 | P1 第一天写探针：注册一个 echo 方法，Client 打一发 |
| R2 | `conversation.view` entry 的渲染契约（是否要求特定 props 形状） | 照 `chat`/`trajectory` 的注册形态抄 |
| R3 | 标签宽度预算可能把第三个 tab 折叠进 More | 接受折叠；`conversation.session.header.views.actions` 可补 More 行 |
| R4 | 每 session 一份内存副本，群多时内存增长 | 副本是纯 JSON（< 1KB），100 个群 < 100KB |
| R5 | UI 与代码同时改配置 | `revision` 乐观锁 |

### 开放问题

1. **~~`mustReplyOnAt` 与 `atMention` 的关系~~**：**已决议** —— 不提供这个组合。
   唤醒即必说，LLM 没有「不说话」的权力；空输出走兜底话术（见「唤醒必说」）。
2. **~~`mcpOverride` 是否下放到会话级~~**：**已决议** —— 必须下放。
   拆成两级：账号级「加载」+ 会话级「可见」（见「MCP 的两级控制」）。
3. **~~配置迁移~~**：**已决议** —— `schema_version` + 读时补齐默认值（见「存储」）。
4. **~~`mcpAllow` 与 `mcpDeny` 同时非空时谁优先~~**：**已决议** ——
   **UI 层禁止同一个 MCP 同时出现在 allow 与 deny**（保存时校验并提示，不允许提交）；
   若用户直接在 YAML 里写重复，**`deny` 优先**（先 allow 再剔除，与 `tools.restrict` 的
   "Restrictions intersect" 语义一致）。
