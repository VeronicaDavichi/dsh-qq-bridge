---
status: complete
created: 2026-11-26
started: 2026-11-27
completed: 2026-11-27
priority: high
parent: '001'
type: design-first
tags:
- plugin
- llm
- context
---

# 012 群聊气氛快照（休眠唤醒背景）

> **Status**: complete（2026-11-27）· **Priority**: high · **Created**: 2026-11-26 · **Started**: 2026-11-27
> **Parent**: [001 dsh-qq-bridge](../001-dsh-qq-bridge-plugin/README.md)
> **相关**：[002 会话配置页](../002-session-config-view/README.md)（复用它的三层继承 UI）、
> [008 故障降级](../008-fault-degradation/README.md)（静默降级原则）

## 一句话

机器人**睡了一觉刚醒**时，先花一次极便宜的小调用，把「刚才群里什么气氛、在聊什么」
总结成两三行，塞进这一轮的**隐藏层上下文** —— 让它接话像"人一直在场"，
而不是像"刚被拉进群"。

## 问题

现在的上下文只包含「自上次触发以来的增量」（`takeIncrement` 攒的 `pendingMessages`）：

- 进程重启 → 全丢
- 机器人睡着那段时间的对话 → 触发前就被清掉了
- 机器人启动之前的历史 → 完全没有

于是「刚睡醒」这一轮，模型只看到 `buildVisibleMessage(msg, fresh, 10)` 那几条，
判断不出气氛与话题，容易突然插一句和上下文无关的话。

## 方案（四个部件，全部复用现有通道）

| 需要 | 用什么 |
|---|---|
| 判断「睡了一觉」 | `lastActivityAt` + 可配阈值（**默认 30 分钟，可配 30–240**） |
| 向上扒历史 | QQ 历史消息 API `get_group_msg_history`（**已实测 SnowLuma 支持**） |
| 便宜的小调用 | 仿 `src/quick.js`：**无人设**极小 system + `maxTokens` 200 + 3s 超时 |
| 塞进上下文 | `injectHiddenContext`（**隐藏层，群友看不到**） |

两个上限都是硬夹紧的：条数 5–200、时间 10–360 分钟 —— 防止有人配成 10000 条。

## 注入长这样

```
【群聊背景 · 你刚睡了 42 分钟】
气氛：大家在互相吐槽加班，语气轻松
话题：调休政策 / 谁请客 / 昨天的比赛
（这是给你的背景，正常接话即可，不要提起这段背景本身）
```

最后一句是**必要**的：不加它会看到模型回「根据群聊背景…」这种 AI 味。

## 三条硬约束（都是之前踩出来的）

1. **首轮不能注入隐藏层** —— `injectHiddenContext` 要求 session 已有 system 头，
   首轮硬注入会把 session 搞成 corrupt。所以「只进隐藏层」意味着**首轮放弃注入**，
   不能降级到可见层（那会污染屏幕）。
2. **preflight 强制路由** —— `llm.provider/model` 被强制成 `hongwang / deepseek-flash`，
   总结调用必须走同一个 `llm.stream`。
3. **群友零感知**（008）—— 回顾内容绝不进 `sendText`。

## 明确不做

- ❌ 私聊（私聊没有「群气氛」）
- ❌ 不落库（内存态，重启即失忆 —— 于是重启后第一条**一定**算「睡醒」，这正是想要的）
- ❌ 不改唤醒判定（只决定「醒来后看到什么」）
- ❌ 不做总结缓存（每次休眠转换重新总结，简单优先）
- ❌ 不注入可见层
- ❌ 不加会跟着上生产的测试后门（钩子仅在 `dryRun` 或 `recap.debugForce` 时生效，且无写库能力）

## 文档

| 文件 | 内容 |
|---|---|
| [design.md](./design.md) | 技术方案、组件、数据模型、错误处理、取舍 |
| [requirements.md](./requirements.md) | 从设计反推的 6 条 REQ + EARS 验收标准 |
| [tasks.md](./tasks.md) | 8 个 Phase、分阶段任务与验证方式 |

## 进度

**21 / 21 个任务 —— 全部完成**

| Phase | 状态 |
|---|---|
| 0 前提验证 | ✅ 4/4 |
| 1 纯函数层 | ✅ 4/4 |
| 2 transport 拉历史 | ✅ 1/1 |
| 3 会话级配置 | ✅ 2/2 |
| 4 index 接线 | ✅ 3/3 |
| 5 可观测性 | ✅ 3/3 |
| 6 E2E 与真机 | ✅ 3/3 |
| 7 收口 | ⬜ 0/1 |
