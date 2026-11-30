---
status: in-progress
created: 2026-11-23
started: 2026-11-30
priority: high
parent: '001'
tags:
- plugin
- ops
- degradation
---

# 008 故障降级与紧急联络

> **Status**: in-progress（2026-11-30 开工）· **Priority**: high · **Created**: 2026-11-23
> **Parent**: [001 dsh-qq-bridge](../001-dsh-qq-bridge-plugin/README.md)

> ⚠️ **2026-11-30 核实：本 Spec 的核心机制大部分已交付**
> （故障分类 / 统一 report·recover / 健康面板 / 绕过 agent 私聊通知 / 同类节流 / 恢复通知）。
> 真正剩下的是 `emergency.notify` 配置字段 + 测试补齐 + 真机验证，
> 详见 [requirements.md](./requirements.md) 开头那张对照表与 [tasks.md](./tasks.md)。

## Overview

### 三条原则（主人定的）

1. **不在群里公开故障** —— 出问题就说"服务不可用"是客服腔，真人不会这样
2. **能发消息的故障才通知人** —— 只有 SnowLuma 断了才发不出去
3. **记忆类故障静默降级** —— 没记忆也能聊天，不值得打扰

### 故障矩阵（核心）

| 故障 | 能发 QQ？ | 对 QQ 的表现 | 处理 | 通知紧急联络人 |
|---|---|---|---|---|
| **SnowLuma 断线** | ❌ | 完全不说话 | 指数退避重连 | ❌（发不出去） |
| **LLM 断线/超时** | ✅ | 这轮不说话（或兜底话术） | 重试 → Agent 内报错 | ✅ |
| **记忆服务挂** | ✅ | **正常聊，就像没记忆** | 静默跳过 recall | ❌ |
| **数据库坏** | ✅ | 表情/配置失效，文字正常 | Agent 内报错 + 禁用相关功能 | ✅ |
| **embedding 不可用** | ✅ | 表情不发表情了 | Agent 内报错 + 退回关键词模式 | ✅ |

**关键区别**：SnowLuma 断 = 通道没了 = 只能记录；其它断 = 通道还在 = 可以通知。

## Design

### 「Agent 内报错」到底是什么意思

**不是**发到 QQ，**也不是**塞进模型上下文。

| 位置 | 可见性 | 用途 |
|---|---|---|
| 插件日志（文件） | 开发者 | 排查 |
| DSH 状态面板（007/002 的配置页） | 主人 | 一眼看健康度 |
| DSH Chat 面板的 turn error | 主人 | LLM 故障时 DSH 自己就会显示 |
| **QQ 群/私聊** | 群友 | ❌ **不出现** |

**不写 session 事件的理由**：会进模型上下文、涨 token、还可能被模型复述出去。

```js
// ✅ 正确
log(`[fault] LLM 超时 ${key}: ${err.message}`);
healthPanel.record('llm', 'degraded', err.message);

// ❌ 错误：不要这么干
session.append('developer/message', { message: { content: '错误：LLM 超时' } });
```

### 各故障的具体处理

#### 1. SnowLuma 断线

```
检测：WS close / HTTP 连续失败
处理：指数退避重连（1s → 2s → 4s → ... → 30s 封顶）
      恢复后重新同步表情库
表现：期间所有投递进队列（上限 N），不发任何 QQ 消息
通知：❌ 通道本身断了，发不出去
     → 只在日志 + 状态面板标记「⚠️ 连接断开 X 分钟」
```

#### 2. LLM 断线 / 超时

```
检测：turn/end 的 reason 是 error / aborted，或 300ms recall 后主调用超时
处理：自动重试 1 次 → 仍失败则本轮放弃
表现：这轮不回（如果是 mustReply，用兜底话术）
      —— 但兜底话术也是 LLM 生成的，LLM 挂了就真的没话说
通知：✅ 发紧急联络人：「LLM 不通，群 X 已静默 N 分钟」
```

#### 3. 记忆服务挂

```
检测：ctx.tools.execute 返回 isError，或超时
处理：**跳过本次 recall，正常继续**
表现：就像没记忆一样聊天（完全静默，无提示）
通知：❌ 不打扰 —— 记忆是增强，不是必需
```

#### 4. 数据库坏

```
检测：SQLite open/prepare 抛错
处理：禁用表情 + 会话配置，退回内存默认值
表现：文字聊天正常；表情不再发；会话配置用全局默认
通知：✅ 发紧急联络人：「数据库坏了，表情和会话配置已暂停」
```

#### 5. embedding 不可用

```
检测：POST /v1/embeddings 失败或超时
处理：表情系统退回「不发表情」；recall 退回纯文本（如果 memory 支持）
表现：不再发表情，其他正常
通知：✅ 发紧急联络人（首次发生时）
```

### ⚠️ 实战案例：一次「完全静默」的失败

P0 首次联调时，群里 @ 它 5 次，**一次都没回，也没有任何错误日志**。

**真相**（解压 session 文件才看到）：

```
seq=5  agent/inbox/spliced  inserted:[{id:qq-...}]     ← followup 进队列
seq=8  agent/inbox/spliced  removedCount:1
       outcome: "canceled"                             ← 被取消了
```

没有 `turn/start`、没有 `assistant/message` —— **turn 从来没启动过**。

**根因**：`ctx.effect` 的返回值语义用错。

```js
ctx.effect(() => handle.dispose());        // ❌ callback 被立即执行 ⇒ agent 创建即销毁
ctx.effect(() => () => handle.dispose());  // ✅ 返回清理函数
```

**为什么难查**：

1. 创建 agent 不报错（`create` 正常返回）
2. `followup` 不报错（入队成功）
3. `whenIdle()` 正常 resolve（agent 已 idle）
4. **没有任何 error 事件**
5. 只有 session 日志里那句 `outcome:"canceled"`

**诊断工具**：Node 24 自带 zstd，直接解压 session 看事件：

```js
const zlib = require('node:zlib');
const text = zlib.zstdDecompressSync(fs.readFileSync(path)).toString('utf8');
// 每行一个事件，看 type 和 data
```

**教训**：查「没有回复」时，**先看 session 里有什么**，别猜时序。
鱼鱼当时先怀疑 `whenIdle` 秒回、再怀疑 `session/event` scope 过滤，都是治标。

### ⚠️ 实战案例二：`online` 不等于 `good`

2026-11-24 实战踩到：账号「在线」，但群里发消息**一条都收不到**。

**OneBot 的两个字段是两件事**：

```json
{ "online": true, "good": false }
```

| 字段 | 含义 |
|---|---|
| `online: true` | 登录着，能调 HTTP API（查群信息、发消息） |
| **`good: false`** | **收不到任何消息** —— QQ 客户端的 hook 通道断了 |

**SnowLuma 是 Hook 模式**：它注入 QQ 客户端（`[Hook] initial connection started: PID=xxx`），
拿到消息流。而这个握手**只在启动时尝试一次**：

```
11:34:03 DEBUG [Hook] initial connection started: PID=25448 timeoutMs=60000
11:35:03 ERROR [Hook] initial connection timed out: PID=25448
          → 之后没有任何重试，3000/3001 根本不会起来
```

**所以「进程活着 + WebUI 显示已在线」完全可能是坏的。**

**桥接的正确做法**：每 60s 调 `get_status`，`good !== true` 就上报：

```js
if (good === false) {
  faults.report('snowluma',
    '账号状态不健康（good=false）：能调 API 但收不到消息。' +
    '通常是 QQ 客户端 hook 失效，需要重启 QQ 再重启 SnowLuma。');
}
```

**修复顺序（不能反）**：

```
① 停 SnowLuma
② 退出 QQ 客户端
③ 重新登录 QQ（等完全登录）
④ 再启动 SnowLuma   ← 它只在这时尝试 hook
```

### 紧急联络人

```jsonc
"emergency": {
  "contactQQ": "505456846",     // 紧急联络人 QQ 号，空则不通知
  "notify": ["llm", "db", "embedding"],   // 哪几类故障要通知
  "cooldownMs": 300000          // 同类故障 5 分钟内只报一次
}
```

**发送机制：绕过 agent，直接调连接层**

```js
async function alertEmergency(kind, detail) {
  if (!cfg.emergency?.contactQQ) return;
  if (!cfg.emergency.notify.includes(kind)) return;
  if (!cooldownPassed(kind)) return;          // 同类故障节流

  // 关键：不经过 agent，不经过 LLM
  await transport.sendPrivate(cfg.emergency.contactQQ,
    `[dsh-qq-bridge] ${KIND_LABEL[kind]}：${detail}\n` +
    `影响：${IMPACT[kind]}\n` +
    `时间：${new Date().toLocaleString()}`
  );
}
```

**为什么绕过 agent**：
- LLM 挂了的时候，agent 根本跑不起来
- 告警必须是**独立的、最低依赖**的通道

**恢复通知**：故障恢复时发一条「✅ XX 已恢复」，同样节流。

### 健康状态面板

配置页顶部显示：

```
┌─ 桥接状态 ────────────────────────┐
│ SnowLuma  ✅ 已连接（2 个账号）    │
│ DSH       ✅ 就绪                 │
│ 数据库    ✅ 正常                 │
│ 记忆服务  ⚠️ 1 个不可用           │
│ embedding ✅ 可用                 │
│                                  │
│ 最近故障：10 分钟前 LLM 超时（已恢复）│
└──────────────────────────────────┘
```

**这是「Agent 内报错」的可视化落点。**

### 降级优先级

```
SnowLuma 挂  →  全停（通道没了）
    ↓
LLM 挂      →  文字停，表情还能发？不能（表情是代码发的，可以！）
    ↓
DB 挂       →  表情停、配置退回默认
    ↓
记忆挂      →  只影响记忆
    ↓
embedding 挂 →  只影响表情检索
```

**注意**：LLM 挂了但 SnowLuma 正常时，**代码仍可发表情**（表情不依赖 LLM）。
这是一个有趣的降级可能性，但要谨慎（乱发表情更奇怪）。默认关闭。

## Plan

### P0 — 分级与日志

- [ ] 统一故障分类（`snowluma` / `llm` / `memory` / `db` / `embedding`）
- [ ] 每类故障的处理策略表（照上文实现）
- [ ] 所有故障走统一 `reportFault(kind, detail)`，不散落

### P1 — 健康面板

- [ ] 配置页顶部健康状态
- [ ] 最近故障列表（最近 10 条）

### P2 — 紧急联络

- [ ] `emergency.contactQQ` 配置
- [ ] 直接调 transport 发私聊（绕过 agent）
- [ ] 同类故障节流 + 恢复通知
- [ ] 通知内容模板

## Test

- [ ] 拔掉 SnowLuma：QQ 完全不说话，日志有记录，状态面板标红，**不发告警**（发不出去）
- [ ] 让 LLM 超时：群友看不到错误，紧急联络人收到「LLM 不通」
- [ ] 停掉记忆服务：聊天完全正常，**无任何提示**
- [ ] 删掉数据库文件：文字正常、表情不发、紧急联络人收到通知
- [ ] embedding 端点断掉：表情停、其他正常、收到通知
- [ ] 同一故障 5 分钟内反复出现，只通知一次
- [ ] 故障恢复后收到「已恢复」
- [ ] 所有故障情况下，**QQ 群里都不出现错误信息**

## Notes

### 「不当众出丑」是这层的核心

真人聊天时，如果自己脑子卡了，会说「等下我理一下」，**不会说「ERROR: LLM_TIMEOUT」**。

所以：
- 给群友：要么正常回，要么不回（兜底话术是「嗯」「在」这种）
- 给主人：完整错误信息（日志 + 面板 + 告警）

### 与「唤醒必说」的冲突

001 说「唤醒必说」，但 LLM 挂了怎么办？

| 场景 | 行为 |
|---|---|
| LLM 正常但输出空 | 发兜底话术（能说） |
| LLM 挂 / 超时 | **这轮放弃**（说不出） |

**「必说」的前提是「能说」。** LLM 没了，兜底话术也生成不了（它也是 LLM 生成的）。

> 注：兜底话术可以做成**静态字符串数组**（不走 LLM），那 LLM 挂了也能发。
> 这是个可选增强，默认不用（因为固定文案重复发会很怪）。

### 待确认

1. **`transport.sendPrivate` 在 SnowLuma 半死状态（WS 断但 HTTP 活）时能否用** —— 需要实测
2. **告警的冷却窗口该多长** —— 5 分钟起步，可按故障类型不同
3. **是否要支持多个紧急联络人** —— 先做单个
