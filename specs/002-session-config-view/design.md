# Design: 002 会话级配置视图

> 工作流：Design-First（先设计，再反推需求）
> Related: [requirements.md](./requirements.md) · [tasks.md](./tasks.md)

## Technical Vision

给每个 QQ 会话一份**独立的运行时配置**，入口挂在会话的「轨迹」之后。
配置按 `会话 > 账号 > 全局` 三层继承，改完**立即生效**，不重启桥接、不重建 session。

核心架构约束（来自 007 的实测结论，不是推测）：

| 约束 | 影响 |
|---|---|
| **不用 `host.call` + `@Remote`** —— `@deepseek-ai/dsh-typert-protocol` 在本环境不可用，Host 侧的 Remote 注册做不了（007 实测） | Client ↔ Host 走 **HTTP 路由**，复用 DSH 的 `webServer` |
| `conversation.view` 是 list slot，`rendered one at a time` | 注册即出现在「轨迹」后面，是**整页视图**不是并排 Tab |
| `webServer` 在 `apply()` 时可能还没就绪 | 必须 `ctx.inject(['webServer'], cb)` |
| 配置读取点散落在多处 | 「立即生效」要求逐处改成读 `effective(sessionId)` |

## Context

### 现状（2026-11-25）

- 全局配置已能通过插件配置页读写（007 完成，`85d27d3`）
- 表情库按账号隔离（`sticker-db.js`，表里有 account 列）
- 唤醒判定、快问快答、复读、表情、工具限制**全都直接读全局 `config`**
- 会话 id 形如 `qqb-<QQ>-g-<群号>`，由 `src/accounts.js` 的 `encodeSessionId` 生成

### 为什么不能放 DSH settings

`settings` 按 profile entry id 定位，是**插件级**不是 per-session。
一个插件只有一份配置，装不下 N 个会话各自的覆盖。

## Goals / Non-Goals

**Goals:**
- 每个 QQ 会话有独立配置页，入口在「轨迹」之后
- 三层继承，支持「恢复继承值」
- 改完下一条消息就按新值判定
- 非 QQ 会话不出现这个视图

**Non-Goals:**

- ❌ 不做全局配置页（那是 007 的插件配置区）
- ❌ 会话级不改连接参数（`wsUrl` / `httpUrl` / token）和 LLM 模型
- ❌ 会话级不控制「加载哪些 MCP」（只能在账号已加载的范围里选「可见哪些」）
- ❌ 不提供「唤醒了但不说话」的开关（见下）

## Architecture

### System Context

```
┌─ Browser（client/client.js）──────────────────────────┐
│  QQSessionConfigView                                  │
│    props.sessionId  ← slot 天然提供                    │
│    fetch('/qq-bridge/session-config')                 │
└───────────────────┬───────────────────────────────────┘
                    │ HTTP（复用 DSH webServer 鉴权）
┌───────────────────▼───────────────────────────────────┐
│ Host（index.js）                                       │
│  mountRoutes → /qq-bridge/session-config              │
│    → session-config.js（纯函数，可单测）                │
│    → SQLite session_config 表                         │
└───────────────────┬───────────────────────────────────┘
                    │ 内存 effectiveConfig
┌───────────────────▼───────────────────────────────────┐
│ 判定链路：evaluateWake / quick / repeat / sticker      │
│   全部改读 effective(sessionId)                        │
└───────────────────────────────────────────────────────┘
```

### Component Design

| Component | Responsibility | Interface |
|---|---|---|
| `src/session-config.js` | 三层合并、稀疏读写、迁移补齐（**纯函数**） | `effective(sessionId, {session, account, global})` / `readPatch(db, id)` / `writePatch(db, id, patch, revision)` |
| `src/session-config-db.js` | 建表与 SQL（薄封装） | `openSessionConfigDb(db)` / `get` / `set` / `del` |
| `index.js` 的 `sessionConfigAction` | HTTP 入口 | `POST /qq-bridge/session-config`，body 里的 `op` |
| `QQSessionConfigView`（client） | 表单渲染与提交 | 注册到 `conversation.view` |
| `effectiveFor(sessionId)`（host 内部） | 判定链路统一入口 | 返回合并后的配置对象 |

### Slot 落点

`conversation.view`，`scope: session`，owner 契约原文：
> "Registered Conversation target Views, rendered one at a time."

现有 occupants（实测）：

| id | order | 显示 |
|---|---|---|
| `chat` | 0 | 对话 |
| `trajectory` | 10 | 轨迹 |

注册第三个 entry 即出现在「轨迹」后面：

```js
ctx.slots.inject('conversation.view', () => ctx.slots.register({
  name: 'conversation.view',
  id: 'qq-bridge-config',
  order: 20,
  label: () => 'QQ 配置',
}, QQSessionConfigView));
```

该 slot 的标准 props 已含 `sessionId` / `useSession` / `useProjection`，
**组件天然知道服务于哪个会话**，不需要额外传参。

> 备选点 `conversation.session.header.views.actions` 是「More 菜单里的行」，
> 只在标签被宽度预算折叠时出现，**不作为主入口**。

### 三维继承

```
全局默认（插件 Config，来自 cordis.patch.yml）
   └─ 账号级（accounts[i]，同账号下所有群共享）
        └─ 会话级（本 Spec，per-session）
             effective = session ?? account ?? global
```

**逐字段合并**，不是整个对象替换。UI 每行标注来源：
`普通消息概率 [1]% ← 继承自账号` / `关键词 [芙芙] ← 本会话 [恢复继承]`

## Data Models

```sql
CREATE TABLE session_config (
  session_id     TEXT PRIMARY KEY,
  schema_version INTEGER NOT NULL DEFAULT 1,
  json           TEXT NOT NULL,      -- 稀疏：只存被覆盖的字段
  revision       INTEGER NOT NULL DEFAULT 1,
  updated_at     INTEGER NOT NULL    -- Unix 毫秒（docs/standards/data.md）
);
```

### 稀疏存储语义

- **只写被覆盖的字段**。没配的字段不出现在 json 里
- 写空对象 `{}` = 清除这个会话的所有覆盖（「恢复继承值」）
- 单字段恢复继承：把该 key 从 json 里删掉（`undefined` 视为「删除该覆盖」）

### 版本迁移（读时补齐，纯内存）

- 每次 SELECT 后用当前 `defaultsSchema` 补齐：缺字段填默认、未知字段**保留**（便于回滚）
- 类型不符 → 回退默认 + 日志留痕
- **补齐不回写库**（避免读操作产生写放大）
- 只有用户点「保存」时才回写并升 `schema_version`
- `schema_version` 比当前**新**（降级场景）→ 只读展示 + 提示「版本较新，请谨慎修改」

### 会话级字段（对齐现有能力）

| 分组 | 字段 | 类型 / 默认 |
|---|---|---|
| 触发 | `atMention` | bool, 默认 true |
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
| 潜水 | `mode` | `diving` \| `active` / diving |
| | `infinite` | bool / true |
| | `sleepMs` | 60000~86400000 / 3600000 |
| 响应 | `burstMax` | 1~8 / 2 |
| | `stickerEnabled` / `stickerRate` | bool / 0~1 |
| | `fallbackReplies[]` | string[] / `["嗯","在","咋了","？"]`，**不允许空数组** |
| 工具 | `mcpAllow[]` / `mcpDeny[]` | string[] / []，**同一 MCP 不能两边都有** |
| 上下文 | `contextMaxBlocks` | 2~100 / 12 |
| | `contextMaxChars` | 1000~50000 / 8000 |

**不在此列**（放全局或账号级）：`wsUrl` / `httpUrl` / token / `llm.provider` / `llm.model` / `embedding.*`

### 唤醒必说（无例外）

**没有「唤醒了但不说话」这个配置项。** 一旦判定该唤醒，本轮必须产出至少一条消息。

```
判定命中
  ├─ LLM 有实质输出 ──→ 发送 ✅
  ├─ 输出空 / 只有空白
  │     └─ 重试一次（附「直接说话，不要解释」）
  │           └─ 仍空 → 发 fallbackReplies 随机一条 ✅
  └─ 输出是元描述（「我要回复：xxx」）
        └─ 清洗器剥离前缀/引号 → 剩空则走兜底 ✅
```

推论：

- `atMention` 的语义只是「@ 算不算触发」，不是「@ 后要不要回」
- 想安静就关**触发源**（清空关键词、概率归零、关拍一拍），不是配「醒了不回」
- 兜底也计入 `maxSendPerHour`，但**不受 `cooldownMs` 抑制**（否则会绕过必说）

## API Design

单条 exact 路由 + body 里的 `op`（沿用 007 的 personas / sticker 风格）：

| Method | Path | body | 返回 |
|---|---|---|---|
| GET | `/qq-bridge/session-config?sessionId=<id>` | — | `{ok, effective, layers, revision, schemaVersion}` |
| POST | `/qq-bridge/session-config` | `{op:'save', sessionId, patch, revision}` | `{ok, revision}` |
| POST | `/qq-bridge/session-config` | `{op:'reset', sessionId, revision}` | `{ok}` |
| POST | `/qq-bridge/session-config` | `{op:'schema'}` | `{ok, fields:[...]}` ← UI 画表单用 |

**为什么 GET 带 query 而 POST 带 body**：GET 无 body；且 `sessionId` 含 QQ 号与群号，
放 query 里便于调试时直接看。

**非 QQ 会话**：`effective` 返回 `null` → 组件不渲染（见降级表）。

错误码（一律 `ok:false` + 人话，不抛 500）：

| 场景 | error |
|---|---|
| 非 QQ 会话 | `这不是 QQ 会话，没有可配的项` |
| revision 不匹配 | `已被别处修改，请刷新后重试` |
| schema_version 较新 | 只读模式，附说明 |
| DB 不可用 | `配置库打不开：<原因>` |

## Security Considerations

- 路由复用 DSH `webServer` 的鉴权（与 007 的 `/config` `/personas` 同一层）
- 只允许写**白名单字段**（`SESSION_FIELDS`），未知 key 一律丢弃 —— 防止 UI bug 写到全局字段
- `sessionId` 必须匹配 `^(qqb|qqtest)-` 前缀，否则拒绝（防越权读写别的会话）
- 配置里不含任何 token

## Error Handling

| Category | 行为 |
|---|---|
| 校验失败（类型/越界/空兜底话术） | `ok:false` + 指出哪个字段，UI 行内标红 |
| 并发冲突 | `ok:false` + `code:'conflict'`，UI 提示刷新 |
| DB 不可用 | 配置页只读 + 顶部错误条，**不白屏**，聊天链路不受影响 |
| 非 QQ 会话 | `effective:null`，视图不渲染 |

## Testing Strategy

- **Unit**（`test/session-config.test.mjs`）：三层优先级、稀疏合并、删覆盖后回落、未覆盖字段跟随全局变化、版本补齐、白名单过滤、非法 sessionId 拒绝
- **Integration**（`test/web-routes.test.mjs`）：四条 op 的分支、冲突、非 QQ 会话
- **E2E**（`e2e/session-config.spec.ts`）：`./harness/verify-e2e.sh session-config headless` 跑绿
- **手工**：改会话 probability → 下一条群消息是否立刻唤醒（需真 SnowLuma）

## Decisions & Trade-offs

| Decision | Rationale | Trade-off |
|---|---|---|
| **HTTP 路由而非 `host.call`** | `@Remote` 在本环境不可用（007 实测）；HTTP 已被 4 条路由验证 | 多了个端口面；但复用 DSH 鉴权，且能 curl 调试 |
| 存 SQLite 而非 DSH settings | settings 是插件级，装不下 per-session | 要自己管迁移与并发 |
| 存 SQLite 而非每会话一个 JSON 文件 | 查询/事务/并发都不如 SQLite，且已有 `qq-bridge.sqlite` | 依赖 `node:sqlite` |
| 稀疏存而非全量快照 | 未覆盖字段能跟着全局变；「恢复继承」语义天然 | 合并逻辑要逐字段写对 |
| 读时补齐不回写 | 避免读操作写放大 | 第一次要有点补逻辑 |
| 会话级只控「可见」不控「加载」 | preset 在首个 turn 后固定，改要重建 session（丢上下文） | 用户可能困惑「为什么加不了新 MCP」→ UI 明确提示 |
| 用 `tools.restrict` 做可见性 | 三层对齐（schema/lookup/execution），是真隔离不是藏 | 要在 `agent.ctx` 上调 |
## 待验证项（开工前必须确认）

| 项 | 怎么验 | 不成立怎么办 |
|---|---|---|
| `conversation.view` 注册后真的出现在「轨迹」后面 | 注册一个空视图，看 UI（Task 0.1） | 退到 `conversation.session.header.views.actions`（More 菜单） |
| slot props 真的带 `sessionId` | 组件里打印 props（Task 0.1） | 从 `useSession()` / URL 取 |
| **`host.call` 能不能用** | 写 echo 探针（Task 0.2） | 用 HTTP 路由（本设计的默认方案） |
| Client 能否 `fetch` 内部路由 | 与 007 同样写法 | **已验证**：007 的 6 条路由都在跑 |

## Notes（2026-11-23 原始调研，保留作决策依据）
### 已实测确认

| 项 | 结果 |
|---|---|
| `conversation.view` 可注册新 View | ✅ `kind:list`, `scope:session`，现有 chat(0) / trajectory(10) |
| 组件能拿到 `sessionId` | ✅ 标准 props 含 `sessionId: SessionId` |
| Client → Host 私有 RPC 通道 | ✅ builtin `host` 存在：`host.call(method, args)` —— **通道在，但见 R1** |
| 路由去向 | ✅ "through the Remote namespace" |
| `label` 支持 thunk | ✅ 每次投影重读，跟随语言 |

> 2026-11-25 复核：`host` builtin 仍存在（inspect 结果一致），但 Host 侧要注册
> 可被 `host.call` 调到的 method，需要 `@Remote` 装饰器 + typert 注册；
> `@deepseek-ai/dsh-typert-protocol` 在本环境拿不到（007 实测）。
> **所以本设计默认走 HTTP 路由**，并用 Task 0.2 的探针确认「确实不通」，
> 避免只凭记忆下结论。

### 风险

| # | 风险 | 缓解 |
|---|---|---|
| R1 | `host.call` 的 method 命名格式与注册要求未逐项实测 | **Task 0.2 写探针**：注册 echo 方法，Client 打一发；不通就锁定 HTTP 方案 |
| R2 | `conversation.view` entry 的渲染契约（是否要求特定 props 形状） | 照 `chat` / `trajectory` 的注册形态抄 |
| R3 | 标签宽度预算可能把第三个 tab 折叠进 More | 接受折叠；`conversation.session.header.views.actions` 可补 More 行 |
| R4 | 每 session 一份内存副本，群多时内存增长 | 副本是纯 JSON（< 1KB），100 个群 < 100KB |
| R5 | UI 与代码同时改配置 | `revision` 乐观锁 |

### 已决议

| 问题 | 结论 |
|---|---|
| `mustReplyOnAt` 与 `atMention` 的关系 | 不提供这个组合。**唤醒即必说**，LLM 没有说话权 |
| `mcpOverride` 是否下放会话级 | 必须。拆成账号级「加载」+ 会话级「可见」 |
| 配置迁移 | `schema_version` + 读时补齐默认值 |
| `allow` / `deny` 重复时谁优先 | **UI 禁止同 MCP 两边都出现**；绕过 UI 直写 YAML 时 `deny` 优先 |

