---
status: planned
created: 2026-11-23
priority: high
parent: '001'
tags:
- plugin
- transport
- migration
---

# 006 连接层抽象与迁移（SnowLuma → QQ Bot API）

> **Status**: planned · **Priority**: high · **Created**: 2026-11-23
> **Parent**: [001 dsh-qq-bridge](../001-dsh-qq-bridge-plugin/README.md)

## Overview

### 背景

当前连接方式是 **SnowLuma**（个人号协议，OneBot v11）。但：

- **SnowLuma 已删库**，不再维护
- 社区已有官方替代：`@tencent-connect/dsh-qqbot@0.5.5`（DSH 官方 bundle，QQ Bot API v2）

### 目标

1. **抽象连接层**：上层逻辑不绑死 SnowLuma
2. **声明能力**：每个 adapter 说明自己支持什么
3. **能力降级**：不支持的功能自动跳过，而不是崩溃
4. **不强制迁移**：现在是设计，P2 才考虑切

### 不做什么

- ❌ 现在不迁移（SnowLuma 还能跑）
- ❌ 不 fork `dsh-qqbot`（它是完整方案，只需要它的连接层思路）
- ❌ 不为 QQ Bot API 重写表情系统（做不到就是做不到）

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

### P0 — 接口与现有实现

- [ ] 定义 `QQAdapter` / `AdapterCapabilities` / 事件类型
- [ ] SnowLuma adapter 包装现有连接逻辑（行为不变）
- [ ] 业务层改为只调 Adapter，不直接碰 SnowLuma

### P1 — 能力门控

- [ ] 启动时读 caps，禁用不支持的功能
- [ ] 降级日志（一次性，不刷屏）
- [ ] 002 配置页按 caps 置灰不可用项

### P2 — qqbot adapter

- [ ] 接 `@tencent-connect/qqbot-nodejs`
- [ ] 扫码绑定流程（参考官方的 `setup/`）
- [ ] 被动回复配额管理
- [ ] 主动消息权限检测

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
