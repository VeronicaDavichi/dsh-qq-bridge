# 集成规范

> 本插件有两个外部集成点：**SnowLuma（QQ 侧）** 与 **DSH（宿主侧）**。
> 两者都必须遵守「不确定就降级，绝不把故障抛给用户」的原则。

## SnowLuma 契约

### 双 token（最容易错的地方）

| token | 位置 | 用途 | 长度 |
|---|---|---|---|
| `httpToken` | `networks.httpServers[0].accessToken` | 发消息（`POST /send_group_msg` 等） | 64 字符 |
| `wsToken` | `networks.wsServers[0].accessToken` | WS 握手（连 `:3001`） | 43 字符 |

**填混的后果**：WS 握手返回 1006 且没有明确错误信息。所以 transport 在没配 `wsToken` 时
会打印告警而不是静默失败。

**历史教训**：早期用 `homeDir` 自动扫 `config/onebot_<qq>.json` 发现 token，
但填错目录就静默失败，极难排查。现已改为显式配置。

### 端口

| 端口 | 协议 | 方向 |
|---|---|---|
| 3000 | HTTP | 插件 → SnowLuma（发消息、查群信息、查状态） |
| 3001 | WS | SnowLuma → 插件（推事件） |

### 健康状态

`get_status` 返回 `{ online, good }`，**两者是两件事**：

- `online: true` —— 登录着，能调 HTTP API
- **`good: false`** —— **收不到任何消息**（QQ 客户端 hook 通道断了）

实测（2026-11-24）：SnowLuma 是 **Hook 模式**，注入 QQ 客户端拿消息流。这个握手
**只在启动时尝试一次**，失败后不重试，3000/3001 根本不会起来。

**修复顺序（不能反）**：停 SnowLuma → 退出 QQ → 重新登录 QQ → 再启动 SnowLuma。

### 事件格式

OneBot v11。本插件关心的字段：

```jsonc
{
  "post_type": "message",
  "message_type": "group | private",
  "group_id": 123, "user_id": 456, "self_id": "<机器人QQ>",
  "message": [{ "type": "text", "data": { "text": "..." } }],
  "sender": { "card": "...", "nickname": "..." }
}
```

纯图片/表情/转发在 P0 **直接跳过**（`msg.text` 为空即不处理）。

## DSH 契约

### 服务就绪时序（已踩 3 次）

`apply()` 执行时，以下 service **可能还是 `undefined`**：

| service | 正确做法 |
|---|---|
| `sessionTitle` | 延迟到首次要用时 `ctx.get()`，取不到下次再试 |
| `workspaceRegistry` | 同上，且**不缓存失败** |
| `webServer` | `ctx.inject(['webServer'], cb)` —— 等依赖就绪才执行 |

**不要**在 `apply()` 里直接 `ctx.get('webServer')` 然后判断「拿不到就跳过」——
那会永久跳过。

### Session 事件约束

- `assistant/message` **不能** `surfaceOp: replace`（`sourceEventSeqs` 类型是 `never`）
- 范围 replace 要求 `sourceEventSeqs` 覆盖**所有**被遮蔽节点 ⇒ 不能跨过 assistant
- `system/message` 必须是第一个 surface 事件

### 工具控制

- `tools.restrict()` **只能在 `agent.ctx` 上调用**，插件 ctx 会抛
  `tools.restrict() requires a scoped context`
- `allow: []` 是合法的（零工具）
- preset **挡不住**全局工具：`assemble()` 会把全局与 scoped 合并

### 人设绑定

`ctx.agents.create({ meta: { cwd, agentPreset } })`：
- `cwd` 决定 Workspace 归组（但**不会**自动填 `sessionIds`）
- `agentPreset` 决定人设；不指定就用 DSH 默认（编程助手语气，会问「你卡在哪」）

## 外部服务降级策略

| 外部依赖 | 不可用时 |
|---|---|
| SnowLuma WS | 指数退避重连（1→30s 封顶），期间不处理消息 |
| SnowLuma HTTP | 本轮回复发不出去，记日志；不重试（避免重复发送） |
| LLM provider | 记 `report('llm')`，通知紧急联络人；本轮不发消息 |
| 记忆服务 | 当作没有记忆，静默降级 |
| Embedding | 退回 2-gram 倒排检索 |
| SQLite | 上报 `report('db')`，表情/游标功能停用，聊天继续 |

**共同原则**：降级不能让主链路（收到消息 → 回复）挂掉。
