# Design: 012 群聊气氛快照（休眠唤醒背景）

> 工作流：Design-First（先设计，再反推需求）

## Technical Vision

**一句话**：机器人睡了一觉刚醒时，先花一次**极便宜的调用**把「刚才群里在聊什么、什么气氛」总结成两三行背景，塞进这一轮的**隐藏层上下文**，让它接话像"人一直在场"，而不是像"刚被拉进群"。

核心做法（复用现有三条通道，不新造轮子）：

| 需要什么 | 用什么现成东西 |
|---|---|
| 休眠判定 | `stateOf(key).lastSpokeAt` / 最后一次处理时间 |
| 向上扒历史 | **QQ 历史消息 API** `get_group_msg_history`（已实测 SnowLuma 支持） |
| 无人设小调用 | 仿 `src/quick.js` 的 `quickDecide`：**不注入人设**、极小 system、`maxTokens` 小 |
| 塞进上下文 | `injectHiddenContext(session, text)`（隐藏层，群友看不到） |

## Context

### 为什么现在做不了

现有 `pendingMessages` / `takeIncrement` 只攒「**自上次触发以来**的增量」：

- 进程重启 → 全丢
- 机器人睡着那段时间别人聊的 → 有些能收到（在 pending 里），但**触发前就被 `takeIncrement` 清掉**
- 机器人**启动之前**的历史 → 完全没有

所以「刚睡醒」这一轮，模型看到的只有 `buildVisibleMessage(msg, fresh, 10)` 那几条，
无法判断气氛与话题。表现为突然插一句和上下文无关的话。

### 三条硬约束（都是之前踩出来的）

1. **隐藏层有首轮限制**：`injectHiddenContext` 要求 session 已有 system 头；
   首轮注入会把 session 搞成 corrupt（见 `src/hidden.js` 注释）。
   → 所以「只进隐藏层」意味着**首轮只能放弃注入**，不能降级到可见层（那会污染屏幕）。
2. **preflight 强制路由**：`llm.provider/model` 被强制成 `hongwang / deepseek-flash`，
   配置里的 provider/model 不生效。总结调用必须走同一个 `llm.stream`。
3. **群友零感知**（008 原则）：任何回顾内容**绝不能**出现在 QQ 群消息里。

### 已实测的技术前提

```
POST /get_group_msg_history  { group_id, count }
→ { status:"ok", retcode:0, data:{ messages:[ {
      time, user_id, message_id, message_seq,
      message:[{type:"text", data:{text:"…"}}],
      raw_message, sender:{ user_id, nickname, card, role }
  }, … ] } }
```

实测能拿到完整消息段与发送者卡片名，**条数与时间都可用于裁剪**。

## Goals / Non-Goals

**Goals:**

- 休眠后首次唤醒时，把「气氛 + 话题」作为背景注入该轮上下文
- 条数与时间窗口**都**可配，且各有**硬上限**（防止有人配成 10000 条）
- 总结调用极便宜：无人设、极小提示词、小 `maxTokens`、有超时上限
- 任何一步失败都**静默跳过**，聊天照常
- 群聊专属；群友完全看不到

**Non-Goals:**

- ❌ 不做私聊（私聊没有「群气氛」这个概念）
- ❌ 不落库（回顾是内存态，重启即失忆 —— 与 008 的「刻意不落盘」一致）
- ❌ 不改变唤醒判定本身（本 Spec 只决定「醒来后看到什么」）
- ❌ 不做总结缓存复用（每次休眠转换都重新总结，简单优先）
- ❌ 不注入到可见层（群友零感知是硬约束）
- ❌ 不做「自动选最活跃的群」之类跨会话编排

## Architecture

### System Context

```
QQ ──ws──> transport ──> onMessage ──> evaluateWake（判定，不变）
                                          │ 唤醒
                                          ▼
                              ┌───────────────────────────┐
                              │ 012：休眠转换？             │
                              │  否 → 照旧                 │
                              │  是 ↓                      │
                              │  取历史(QQ API) → 裁剪      │
                              │  → 小调用总结 → 解析         │
                              │  → injectHiddenContext     │
                              └───────────────────────────┘
                                          ▼
                                   runTurn（不变）
```

### Component Design

| Component | Responsibility | Interface |
|---|---|---|
| `src/recap.js`（新） | 纯函数：休眠判定、历史裁剪、提示词构造、结果解析、注入文本组装 | `shouldRecap() / pickHistory() / buildRecapPrompt() / parseRecap() / formatRecapBlock()` |
| `src/transport/snowluma.js` | 新增历史拉取，只返回**已归一化**的数组 | `getGroupHistory(groupId, { count, maxAgeMs })` |
| `src/recap-runner.js`（新） | 编排：拿历史 → 调 LLM → 解析 → 返回文本或 null；**永不抛** | `buildRecap({ deps, sessionKey, groupId, sleepMs })` |
| `index.js` | 在唤醒后、`finalText` 之前调用；成功则注入隐藏层 | — |
| `src/session-config.js` | 新增「回顾」分组 5 个字段 | 白名单 + `formFields()` 自动出现在 002 的 UI |
| `client/client.js` | **不改**（002 的 schema 驱动表单会自动多出这一组） | — |

### 关键实现细节

**① 休眠判定**（`shouldRecap`）

```js
// 用「上一次活动时间」而不是 lastSpokeAt：机器人可能整晚潜水没说话，
// 但一直醒着处理消息 —— 那不是「睡了一觉」。
sleepMs = now - lastActivityAt
return enabled && sleepMs >= sleepMinutes * 60000
```

`lastActivityAt` 在**每条被处理的消息**上刷新（不论最终是否发言）。

**② 历史裁剪**（`pickHistory`）

先按**时间窗口**裁（`maxAgeMinutes`），再按**条数**裁（`maxCount`，保留最近的）。
两个上限都要夹紧到配置允许的最大值 —— 防有人把配置写成 100000。

**③ 小调用**（`buildRecap`）

- system：**不含人设**，只有一句「你是群聊观察员，只输出格式化的结果」
- 输入：把历史拼成 `昵称: 内容` 多行（沿用 `buildQuickInput` 的形制）
- `maxTokens`：默认 200（够三行）
- 超时：默认 3000ms，超时即弃
- 输出格式（要求模型严格按此，解析失败就放弃）：

```
气氛: <一句话，不超过 20 字>
话题: <话题1> / <话题2> / <话题3>
```

**④ 注入文本**（`formatRecapBlock`）

```
【群聊背景 · 你刚睡了 42 分钟】
气氛：大家在互相吐槽加班，语气轻松
话题：调休政策 / 谁请客 / 昨天的比赛
（这是给你的背景，正常接话即可，不要提起这段背景本身）
```

最后一句是**必要的**：不加它会看到模型回「根据群聊背景…」这种 AI 味。

## Data Models

**QQ 历史项（归一化后）**

| 字段 | 类型 | 说明 |
|---|---|---|
| `time` | number | Unix 毫秒（API 给秒，`*1000`） |
| `userId` | string | 发送者 QQ |
| `name` | string | 优先 `sender.card`，回落 `nickname` |
| `text` | string | 只取 `type==='text'` 段拼起来；图片记 `[图片]` |

**会话级配置（新增「回顾」分组）**

| key | 类型 | 默认 | 范围 | 说明 |
|---|---|---|---|---|
| `recapEnabled` | boolean | `true` | — | 总开关 |
| `recapSleepMinutes` | number | **30** | **30–240** | 多久没活动算「睡了一觉」 |
| `recapMaxCount` | number | 50 | 5–200 | 最多看多少条历史 |
| `recapMaxAgeMinutes` | number | 60 | 10–360 | 最久往前看多少分钟 |
| `recapMaxTokens` | number | 200 | 60–400 | 总结调用的小上限 |

> 前四个是主人明确要的「条数 + 时间可配、有上限 + 休眠默认 30 可配到 240」；
> `recapMaxTokens` 一并暴露，方便按群调「话多话少」。

## API Design

**不新增对外路由**。内部只加一个**只读诊断**（同时解决"这个功能怎么测"的问题）：

| Method | Path | Description | Auth |
|---|---|---|---|
| GET | `/qq-bridge/recap?sessionId=` | 报告「此刻会不会注入、为什么」 | 内部路由（同其它 `/qq-bridge/*`） |

响应示例：

```json
{
  "ok": true,
  "enabled": true,
  "sleepMinutes": 30,
  "sleepMs": 2520000,
  "eligible": true,
  "reason": "休眠 42 分钟，满足 >= 30 分钟",
  "willInject": true,
  "historyPreview": { "fetched": 0, "kept": 0 },
  "last": { "at": 0, "status": "none", "tookMs": 0 }
}
```

**为什么加这个**：休眠是**时间条件**，E2E 不可能等 30 分钟。
有了这个只读接口 + 一个可控的测试钩子（见下），才能自动化验证「该注入/不该注入」。

> ⚠️ 测试钩子只允许在 `dryRun` 或 `recap.debugForce` 打开时生效，
> 且**不提供任何写库能力** —— 不接受 `/health?inject=...` 那种会跟着上生产的后门。

## Security Considerations

- 历史消息里可能有手机号/链接 → 总结 prompt 里明确要求「不要输出个人隐私信息」
- 注入文本只进隐藏层，**绝不**进 `transport.sendText`
- 历史拉取失败/超时不得阻塞主链路（不 await 超过 `recap.timeoutMs`）

## Error Handling

| 情况 | 行为 |
|---|---|
| 历史 API 失败/超时 | 跳过注入，日志 `[recap] 拉历史失败（跳过）：…` |
| 历史条数 < 2 | 跳过（没必要总结） |
| 总结调用失败/超时 | 跳过注入，日志 `[recap] 总结失败（跳过）：…` |
| 解析不出结构 | 跳过注入，日志带上原始输出前 80 字 |
| session 无 system 头（首轮） | 跳过注入，日志 `[recap] 首轮无 system 头，跳过隐藏层注入` |
| 配置被写坏 | `sanitize` 夹紧到范围内，不报错 |

**所有分支都不抛异常**，最坏结果 = 本轮没有背景（与今天行为一致）。

## Testing Strategy

- **Unit**：`recap.js` 全部纯函数（休眠边界、时间/条数裁剪、提示词、解析、格式化）
- **Integration**：`recap-runner` 用假 transport + 假 llm，覆盖 6 种失败分支
- **E2E**：
  - 接口层：`/qq-bridge/recap` 的 eligible/reason 随 `sleepMs` 变化
  - UI 层：002 的配置页出现「回顾」分组 5 个字段（schema 驱动的既有断言模式）
- **真机**：把 `recapSleepMinutes` 调到下限 30 后等真实冷场，或临时把 `lastActivityAt` 经诊断接口打到过去
  （后者需要测试钩子，见上）→ 看日志与「模型第一句是否贴着话题」

## Decisions & Trade-offs

| Decision | Rationale | Trade-off |
|---|---|---|
| 用 QQ 历史 API，不用本地缓冲 | Bot 启动前的消息也能拿到；重启不失忆 | 每次多一次 HTTP（同一进程内，毫秒级） |
| 只进隐藏层 | 群友零感知是硬原则 | 首轮（无 system 头）只能放弃注入 |
| 每次休眠转换重新总结 | 简单、无缓存失效问题 | 每次多一次小 LLM 调用（~200 token） |
| 会话级配置而非全局 | 各群活跃度差很多（有的 5 分钟冷场，有的 5 小时） | 配置项多 5 个 |
| 总结失败一律静默跳过 | 背景是锦上添花，不能因为它影响回复 | 出问题时只能靠日志发现（所以加了诊断接口 + `why`） |
| 不落库 | 与 008「刻意不落盘」一致 | 重启后 `lastActivityAt` 归零 → 重启后首条**一定**算「睡醒」（这其实是想要的行为） |
