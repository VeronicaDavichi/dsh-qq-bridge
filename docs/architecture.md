# 系统架构

> 本文档是 AI 按需加载的架构索引。详细设计见
> [`specs/001-dsh-qq-bridge-plugin/design.md`](../specs/001-dsh-qq-bridge-plugin/design.md)。

## 架构概览

本仓库是 **DSH（DeepSeek Harness）的 Host 插件**，不是独立服务。它把 QQ 群聊接入 DSH，
并把「要不要回、怎么回」的决策从 LLM 移到代码。

```
QQ ◄─WS─► SnowLuma ──WS(3001) 收──►  ┌─────────────────────────┐
                └─────HTTP(3000) 发──► │  dsh-qq-bridge（进程内） │
                                       │  决策层（纯代码）        │
                                       │   ↓                     │
                                       │  ctx.sessions / agents  │
                                       │  ctx.webServer          │
                                       └─────────────────────────┘
```

**关键转变**：旧 `qq-bridge` 是外部进程，靠 HTTP + Cookie 调 DSH；
本插件直接持有 `ctx.sessions` / `ctx.agents` / `ctx.agentPresets` / `ctx.webServer`，
消除认证、Cookie 铸造、端口发现、令牌传递四层开销。

## 分层

| 层 | 文件 | 职责 |
|---|---|---|
| 插件入口 | `index.js` | `apply(ctx, rawConfig)`：解 volatile、建 transport、驱动 turn |
| 配置 | `src/config.js` | schemastery `Config`，全字段中文 `.description()` |
| 连接 | `src/transport/snowluma.js` | WS 收 / HTTP 发 / 健康轮询 / 指数退避重连 |
| 判定 | `src/wake.js` · `src/accounts.js` | 唤醒短路序 / 账号白名单 / session key |
| 消息 | `src/hidden.js` | 构造可见层文本（私聊原文 / 群聊增量） |
| 压缩 | `src/compact.js` | 按窗口百分比压缩隐藏层节点 |
| 运维 | `src/faults.js` · `src/title.js` · `src/workspace.js` | 故障分级 / 会话标题 / 工作区 |
| HTTP | `src/web-routes.js` · `src/server.js` | 挂 DSH webServer / 可选独立服务 |

## 请求处理流程（一轮消息）

```
1. transport.onMessage        收到 OneBot 事件
2. isAllowedFor()             白名单过滤（群名单 / 私聊只认 ownerQQ）
3. evaluateWake()             纯代码判定要不要回（短路序）
4. getOrCreateAgent()         create 或 resume DSH agent（带 cwd + agentPreset）
5. takeIncrement()            取「上次触发之后」的新消息
6. buildVisibleMessage()      拼成「昵称(QQ号): 内容」多行
7. agent.followup()           推进 inbox
8. runTurn() 轮询              等末条变 assistant 且 seq 稳定
9. readLastAssistant()        读回复文本（末条非 assistant 则放弃）
10. transport.sendText()      发到 QQ
11. maybeCompact()            超过窗口 75% 则压到 30%
```

**第 8 步是最容易错的地方**：收敛判定必须是「**末条**是 assistant」，
不能是「历史上出现过 assistant」—— 后者会读到上一轮的回复，表现为「QQ 与 DSH 差一轮」。

## 认证流程

- **插件 ↔ SnowLuma**：两个不同 token。`httpToken` 用于发消息（Bearer），
  `wsToken` 用于 WS 握手。填混会 1006 断连。
- **插件 ↔ DSH**：无认证（进程内直接调 service）。
- **状态路由**：挂在 DSH 自己的 `webServer` 上，鉴权由 DSH 负责，不自建端口与 token。

## 部署

作为 DSH profile 的一个插件行存在：

```yaml
# ~/.dsh/profiles/<profile>/cordis.patch.yml
- insert:
    - id: qq-bridge
      name: '@local/dsh-qq-bridge'
      config: { enabled: true, accounts: [...] }
```

运行：`dsh --profile <profile>`。插件随 DSH 启动/停止，同生共死。

## 已知硬约束

详见 [design.md](../specs/001-dsh-qq-bridge-plugin/design.md)「Constraints」：

1. `assistant/message` **永远不能** `surfaceOp: replace` → 聊天记录只能走 `user/message`
2. `system/message` 必须是第一个 surface 事件 → 首轮不能注入隐藏层
3. `tools.restrict()` 只能在 `agent.ctx` 上调用
4. `sessionTitle` / `workspaceRegistry` / `webServer` 在 `apply()` 时可能未就绪 → 延迟获取
