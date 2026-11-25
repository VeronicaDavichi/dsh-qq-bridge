# Notes: 002 会话级配置视图（2026-11-23 原始调研）

> 这些是立项时的调研记录与决策依据，**不是当前设计**。
> 当前设计见 [design.md](./design.md)。

## 已实测确认 / 风险 / 已决议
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
