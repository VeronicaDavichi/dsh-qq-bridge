---
status: in-progress
created: 2026-11-23
started: 2026-11-30
priority: high
parent: '001'
tags:
- plugin
- transport
- migration
---

# 006 连接层抽象（保险，不是迁移计划）

> ## 当前交付状态（2026-12-08）
>
> | 需求 | 状态 |
> |---|---|
> | **REQ-1** 业务层只经 Transport 公开方法 | ✅ **已交付** —— 唯一一处泄漏（`sticker-adapter` 直调 `_call`）已收进 `getCustomFaces()`；6 条静态边界检查 + 变异验证 |
> | **REQ-2** caps 与自动降级（Task 2.1~2.4） | ⏸ **触发式推迟** —— 只定义不实现降级是假交付，要么一起做要么都不做。触发条件见 [tasks.md](./tasks.md) 的 Phase 2 |
> | **REQ-3** qqbot adapter | ⛔ **明确不做** —— 官方 API 无 sticker/poke，迁移是产品能力降级（四条硬事实见 [notes.md](./notes.md)） |
>
> **7/11 任务完成，剩下 4 条是刻意推迟的，不是漏做。**
>
> **Parent**: in-progress（2026-11-30 开工）· **Priority**: high · **Created**: 2026-11-23
>
> ⚠️ **原正文写 `Priority: low（保险）`，与 frontmatter 的 `high` 矛盾** —— 2026-12-08 统一成 `high`。
> 它的性质确实是「保险」（防将来迁移踩空），但保险 ≠ 低优先级：
> 接口边界一旦破，换 adapter 时会**静默坏掉**，那属于 P0 隐患。
> **Parent**: [001 dsh-qq-bridge](../001-dsh-qq-bridge-plugin/README.md)

## Overview

### 背景

当前连接方式是 **SnowLuma**（个人号协议，OneBot v11）。但 **SnowLuma 已删库**。

社区有官方替代：`@tencent-connect/dsh-qqbot@0.5.5`（DSH 官方 bundle，QQ Bot API v2）。

### 决策：SnowLuma 是主线（2026-11-23，主人拍板）

> 「倾向于 A，到实在不行了再走官方的小垃圾。」

| 方案 | 取舍 |
|---|---|
| **A. SnowLuma 用到不能再用**（已选） | 保留表情包；**拍一拍至今未实现**（见文末勘误）；承认随时可能失效 |
| B. 现在做双 adapter | 两条路都通，但工作量翻倍 |
| C. 尽快迁官方 | 官方维护更稳，但**丢失表情包和拍一拍** |

**理由**：官方 Bot API 没有 sticker / poke 能力，迁过去是**产品能力降级**，不是技术优化。
SnowLuma 现在还能跑，那就先把它用尽。

**所以本 spec 不是迁移计划，是保险**：
- 现在只做**薄抽象**（让业务代码别直接依赖 SnowLuma）
- qqbot adapter **不做**，等真的需要那天

### 目标

1. 业务层通过一个**薄接口**访问连接层，不直接 import SnowLuma
2. 接口带**能力声明**，为将来降级预留位置
3. **不实现** qqbot adapter（除非 SnowLuma 真的失效）

### 不做什么

- ❌ 现在不迁移（SnowLuma 还能跑）
- ❌ 不实现 qqbot adapter（留着接口即可）
- ❌ 不为 QQ Bot API 重写表情系统

## Design

### 两代协议的能力矩阵（关键）

`@tencent-connect/dsh-qqbot` 的实现里只有：Markdown 输出 / 图片理解 / 附件发送。
`@tencent-connect/qqbot-nodejs` 的描述是 "message + media + streaming"——**没有 sticker**。

| 能力 | SnowLuma（个人号） | QQ Bot API（官方） | 对设计的影响 |
|---|---|---|---|
| 文字 | ✅ | ✅ Markdown | 无 |
| **QQ 收藏表情** | ✅ | ❌ **不支持** | **机制 5 整体失效** |
| **拍一拍** | ✅ | ❌ **不支持** | 机制 3 的 poke 分支失效 |
| 图片/文件 | ✅ | ✅ | 无 |
| 群历史 | ✅ WS 事件流 | 只能被动接收 | 隐藏层记录的来源受限 |
| 主动发言 | ✅ 随时 | ⚠️ 需「主动消息」权限 | 定时唤醒/主动开话题可能发不出 |
| 被动回复限制 | 无 | **有**（每条消息可回 N 次） | 「唤醒必说」在非被动场景会失败 |

**结论：迁移到官方 API = 失去表情包 + 拍一拍**。这是产品能力降级，不是技术优化。

### Adapter 抽象

```ts
interface QQAdapter {
  readonly kind: 'snowluma' | 'qqbot';
  readonly caps: AdapterCapabilities;

  connect(): Promise<void>;
  disconnect(): Promise<void>;
  onEvent(handler: (e: QqInboundEvent) => void): () => void;

  // 必需
  sendText(target: Target, text: string): Promise<void>;
  sendImage(target: Target, image: AttachmentRef): Promise<void>;

  // 可选：能力不支持的 adapter 实现为 undefined
  sendSticker?(target: Target, stickerId: string): Promise<void>;
  sendPoke?(target: Target, userId: string): Promise<void>;
  fetchHistory?(target: Target, limit: number): Promise<QqMessage[]>;
}

interface AdapterCapabilities {
  readonly sticker: boolean;
  readonly poke: boolean;
  readonly activeMessage: boolean;   // 能否主动发言
  readonly passiveReplyLimit: number; // 0 = 无限制
  readonly history: boolean;
}
```

### 能力降级

启动时读 `caps`，把不支持的功能**自动关闭**：

| caps.sticker = false | 机制 5 整个跳过，不建表情库、不搜表情 |
| caps.poke = false | 机制 3 删掉 poke 分支 |
| caps.activeMessage = false | `proactiveCheck` / 定时唤醒不投递，改为「等下次被动机会」 |
| passiveReplyLimit > 0 | 实现回复配额管理（官方 `dsh-qqbot` 的 `reply-limiter` 就在做这个） |

**降级必须打日志**，不能静默 —— 否则用户会以为"表情系统坏了"。

### 对现有 Spec 的影响

| Spec | 影响 |
|---|---|
| 001 机制 3（唤醒） | `poke` 分支在 qqbot adapter 下失效 |
| 001 机制 5（表情） | **整体失效**（qqbot 无 sticker） |
| 001 机制 1（隐藏层） | 群历史来源受限，可能需要改为"只记录 bot 收到的消息" |
| 002 会话配置 | 表情相关字段在 qqbot 下置灰 |
| 005 表情初始化 | 整体失效 |

**这是 006 存在的最重要理由**：让这些失效点**显式可见**，而不是迁移时才发现。

### 迁移路径

```
P0-P1：SnowLuma adapter（现状，能力完整）
        └─ 但加一层 Adapter 接口，别让业务代码直接调 SnowLuma

P2：   qqbot adapter
        ├─ 复用 @tencent-connect/qqbot-nodejs（协议层）
        ├─ 参考 @tencent-connect/dsh-qqbot 的 transport/ 设计
        └─ 通过 caps 自动降级

切换：配置项 adapter: 'snowluma' | 'qqbot'（默认 snowluma，直到它真的不能用）
```

### 为什么现在就要抽象

**因为 SnowLuma 已删库，随时可能因为 QQ 协议变更而失效。**

如果不抽象：
- 迁移时业务代码要全改
- 能力差异会散落在各处

如果抽象了：
- 换 adapter 只改一处
- 能力差异集中在一个 `caps` 表里

## Plan

### P0 — 薄接口（现在做，防止耦合）

- [ ] 定义极简 `Transport` 接口：`connect` / `disconnect` / `onEvent` / `sendText` / `sendImage`
- [ ] SnowLuma 实现该接口（行为完全不变，只是换个门面）
- [ ] **业务代码禁止直接 import `snowluma-*`**，只能经由 `Transport`
- [ ] 可选方法（sticker / poke）先全部按「SnowLuma 支持」写死，不搞 capability 分支

> **P0 只要一件事：让将来能换。不需要现在就支持两套。**

### P2 — 能力声明（SnowLuma 出现失效迹象时再做）

- [ ] `AdapterCapabilities` + 启动时读
- [ ] 不支持的能力自动跳过 + 一次性日志
- [ ] 002 配置页按 capabilities 置灰

### P3 — qqbot adapter（只在 SnowLuma 真的不能用时）

- [ ] 接 `@tencent-connect/qqbot-nodejs`
- [ ] 扫码绑定（参考官方 `setup/`）
- [ ] 被动回复配额管理
- [ ] 主动消息权限检测
- [ ] 届时要接受：表情/拍一拍失效

## Test

- [ ] SnowLuma adapter 下行为与现在完全一致（回归）
- [ ] 把 caps.sticker 强制设 false ⇒ 表情系统不初始化，且日志说明原因
- [ ] 把 caps.poke 强制设 false ⇒ poke 事件不触发唤醒
- [ ] adapter 切换后，上层逻辑零改动
- [ ] qqbot adapter 下：文字/图片正常，表情/拍一拍调用被安全跳过
- [ ] 被动回复超限时给明确的错误，不是静默失败

## Notes

### 已确认（npm registry，2026-11-23）

| 项 | 值 |
|---|---|
| `@tencent-connect/dsh-qqbot` | **0.5.5**（2026-10-30），DSH bundle + client |
| 底层 SDK | `@tencent-connect/qqbot-nodejs` 1.0.6 |
| 绑定 | `@tencent-connect/qqbot-connector` 1.2.0（扫码拿 AppID/Secret） |
| 兼容性 | 声明兼容 dsh 0.1.0-rc.8（CLI）与 0.2.0-rc.2（Desktop） |
| 消息能力 | message + media + streaming，**无 sticker** |
| 内置命令 | `/new` `/compact` `/model` `/preset` `/stop` `/bot-*` |

### 它的架构（值得借鉴）

```
QQ 用户 → QQ WebSocket → dsh-qqbot → ctx.agents → dsh agent loop → LLM
                                 ↑                           │
                                 └── session/event ──────────┘
                                       (assistant reply → QQ sendMarkdown)
```

**它是「直连模式」**：QQ 消息直接 `agent.followup()`，assistant 的回复直接 `sendMarkdown`。
没有中间的决策层——这跟我们的「调度模式」是两种哲学。

| | 官方 dsh-qqbot | 本插件 |
|---|---|---|
| 决策 | 交给 agent（`requireMention` 一个开关） | 纯代码（唤醒/情绪/表情） |
| 工具 | 全量 | 零工具 |
| 回复 | assistant 文本直发 | 代码包装后发 |
| 定位 | 让 DSH 能在 QQ 里对话 | 让 QQ 群聊有真人感 |

**两者可以共存**：官方解决"连得上"，我们解决"像个人"。

### 待确认

1. **QQ Bot API 是否真的完全没有 sticker 能力**：描述里只有 message/media，但要查 API 文档确认
2. **主动消息权限的申请门槛**：如果拿不到，"主动开话题"就得砍
3. **被动回复的精确配额**：官方实现里有 `reply-limiter`，具体数值要抄
4. **群历史能否通过 API 拉取**：如果不能，隐藏层记录只能来自"bot 收到的消息"

### 风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| SnowLuma 随时失效 | 现有功能全挂 | 抽象层 + 尽快做 qqbot adapter |
| 迁移后失去表情包 | 产品能力降级 | 显式告知；或考虑"图片冒充表情"（效果差） |
| 主动消息权限拿不到 | 定时唤醒失效 | 改为"等下次被动机会"模式 |
| 官方包升级破坏兼容 | 需要跟进 | 钉版本 + 启动自检 |

---

## 勘误（2026-11-30 核实）

补 [requirements.md](./requirements.md) / [tasks.md](./tasks.md) 时顺手核对了本文档的能力声称，
发现**以下几处与代码不符**。原文保留（当成历史决策记录），这里给出实际状态：

| 原文声称 | 实际 | 证据 |
|---|---|---|
| SnowLuma 保留「拍一拍」能力 | ❌ **从未实现**。`transport` 只处理 `post_type === 'message'`，`poke` 分支不存在 | `src/transport/snowluma.js:186`；`src/session-config.js:44`、`src/wake.js:23` 都标「预留，判定尚未使用」；`docs/dev-guide.md` 把「拍一拍」列在**待办**里 |
| 接口草案 `onEvent(handler)` | 实际是 `onMessage` + `onStatus` 两个 | `src/transport/snowluma.js` |
| 接口草案 `sendText(target, text)` | 实际是 `sendText(scope, targetId, text, opts)` | 同上 |
| 接口草案 `sendSticker(...)` | ❌ **不存在**。表情走 `sendImage(scope, targetId, url, opts)` 发 image 段 | 同上（001 Task 2.8 新增） |
| 接口草案 `fetchHistory(...)` | 实际是 `getGroupHistory(groupId, {count, timeoutMs})` | 同上（012 Phase 2 新增） |
| Plan 的 P0 三条全是 `- [ ]` | ✅ **实际已交付**：业务层只经 Transport 公开方法 | 全仓只有 `index.js:10` 一处 import `SnowLumaTransport` |
| 风险表缓解写「尽快做 qqbot adapter」 | ⛔ 与本文档自己的决策「qqbot adapter 不做」冲突 | 以决策为准：**不做** |

> **`poke` 这条要特别记**：如果以后有人看到「SnowLuma 支持拍一拍」就去写
> `session-config` 的 poke 开关，会发现**判定里根本没用它** —— 那是「预留字段」不是「已实现」。
> 真要做得先加事件类型（`notice` / `poke`），是新活，不是接线活。
