# 参考资料

存放外部参考项目源码说明、第三方集成文档、设计模式样例等。

每份参考建议包含：
- 来源（仓库 URL / 文档链接）
- 参考场景（何时需要查阅）
- 关键片段摘录 + 在本项目如何落地

## 本项目的外部依赖

| 来源 | 类型 | 何时查阅 |
|---|---|---|
| **SnowLuma 2.4.2** (`D:\Programs\SnowLuma-2.4.2`) | OneBot v11 实现（已 EOL 删库） | 排查 WS 握手、双 token、`good` 状态、Hook 模式问题 |
| **OneBot v11 协议** | 机器人事件/API 标准 | 加新事件类型（拍一拍、图片、转发）时 |
| **DSH 源码** (`D:\Programs\DeepSeek Harness\resources\app.asar\dsh\`) | 宿主实现 | 查 `session.append` 约束、service 方法、preset 机制 |
| **官方 `@tencent-connect/dsh-qqbot`** | 腾讯官方 QQ Bot SDK | SnowLuma 彻底不可用时的兜底（优先级最低） |
| **旧 `qq-bridge`** (`E:\NodeProjects\qq-bridge`) | 本项目要替代的外部进程实现 | 对照行为（唤醒语义、表情策略、mark_read 时机） |

## 本项目的实测记录（不是外部参考，但排查时最有用）

| 文件 | 内容 |
|---|---|
| [../probe-2026-11-23.md](../probe-2026-11-23.md) | 宿主 API 全量探针：append/replace 约束、restrict 行为 |
| [../probe-empty.md](../probe-empty.md) | 空 content user 节点 + replace 的实测 |
| [../probe-tools.md](../probe-tools.md) | `ctx.tools.execute()` 跑 MCP 的行为 |
| [../context-ceiling.md](../context-ceiling.md) | 上下文极限实测：1M 窗口、延迟无趋势上升 |
| [../latency-analysis.md](../latency-analysis.md) | 旧版 9.6 步 → 14 秒的逐段拆解 |
| [../cache-analysis.md](../cache-analysis.md) | 旧版 cacheMiss 成因 |
| [../sticker-scene-labels.md](../sticker-scene-labels.md) | 16 张表情的场景标注（表情系统设计依据） |

## 关键外部片段摘录

### DSH：replace 副本只给模型看

`dsh-session/surface.ts`：

> "Append-origin events are that transcript's durable source material;
> **replacement copies stay model-only**."

**落地**：隐藏层用 `append(空 content)` → `replace(成记录)`，UI 保留空版，模型看到记录。

### DSH：assistant 不能 replace

```ts
// assistant/message 的 sourceEventSeqs 类型是 never
// 错误原文：assistant/message embeds its source stream and cannot carry sourceEventSeqs
```

**落地**：聊天记录只能走 `user/message`；assistant 节点删不掉，只能压缩或 `/fork` 重建。

### SnowLuma：Hook 模式一次性握手

```
11:34:03 DEBUG [Hook] initial connection started: PID=25448 timeoutMs=60000
11:35:03 ERROR [Hook] initial connection timed out: PID=25448 phase=handshake
          → 之后没有任何重试，3000/3001 根本不会起来
```

**落地**：运维顺序必须是「QQ 先登录完成 → 再启动 SnowLuma」；
插件侧通过 `get_status().good` 每 60s 探测并报警。
