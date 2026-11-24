# 开发指南

> AI 在编码时按需加载本文档；`AGENTS.md` 的精要版不覆盖细节时查这里。

## 环境

| 项 | 要求 |
|---|---|
| Node.js | **≥ 22**（需要全局 `WebSocket`）；实测 24.22.3 |
| 包管理 | npm（无 workspace，无构建步骤） |
| 运行方式 | 作为 DSH profile 的插件行，`dsh --profile <name>` |

**没有** TypeScript、bundler、lint、prettier。改完代码直接生效（重启 DSH）。

## 常用命令

```bash
npm test                       # 全量单测（12 文件 / 139 用例，顺序执行）
node test/compact.test.mjs     # 只跑一个
node --check index.js          # 语法门禁（没有 lint，就靠它）
node --check src/config.js
```

**改完必做**：`node --check` 所有改动文件 + `npm test` 全绿。

## 项目结构

```
index.js                 # 插件入口 apply(ctx, rawConfig)
src/
  config.js              # schemastery Config（全中文字段说明）
  transport/snowluma.js  # 连接层
  wake.js                # 唤醒判定（纯函数）
  accounts.js            # 账号路由（纯函数）
  hidden.js              # 可见层文本构造（纯函数）
  compact.js             # 上下文压缩
  faults.js              # 故障分级
  title.js               # 会话标题
  workspace.js           # 工作区
  web-routes.js          # 挂 DSH webServer 的状态路由
  server.js              # 可选独立 HTTP 服务
test/                    # 与 src 一一对应的 *.test.mjs
specs/                   # LeanSpec 规约
docs/                    # 本文档所在的 SSoT
tools/                   # 一次性诊断脚本（tokens / watch-context / inspect-nodes / probe-ws / health / group-info）
```

## 加一个新配置字段

1. 在 `src/config.js` 对应 `z.object()` 里加字段
2. **必须**写中文 `.description()`（它直接渲染成配置页的说明文字）
3. 热更新字段加 `.extra('volatile', true)`
4. `index.js` 里读它时**记得走 `unwrap()`** —— volatile 字段到达时是
   `{ get(), [Symbol.volatile.write] }` 引用对象，不是普通值
5. **volatile 字段不能嵌套**在另一个 volatile 字段里

## 加一个新事件类型（拍一拍 / 图片 / 转发）

1. `src/transport/snowluma.js` 的 WS 消息解析里提取字段，塞进 `msg` 对象
2. `src/wake.js` 的 `evaluateWake()` 加判定分支（注意短路序位置）
3. `src/hidden.js` 的 `buildVisibleMessage()` 决定它怎么显示
4. 补 `test/wake.test.mjs` 与 `test/visible.test.mjs` 用例

## 调试技巧

### 为什么这条消息没被处理

日志已经分层打印，按顺序看：

```
[in] ...                       收到
[in] 不在白名单，忽略          权限问题
[in] 未触发唤醒                概率/冷却
[turn] 收敛                    本轮完成
[read] deriveMessages=...      读到几条
```

### 看 session 里到底有什么

```bash
node tools/inspect-nodes.mjs <session 目录>
```

session 文件是 zstd 压缩的：
`~/.dsh/sessions/<cwd编码>/<sessionId>/session.v4.jsonl.zstd`，
Node 24 有 `zlib.zstdDecompressSync` 可以直接解。

### 看 token 用量

```bash
node tools/tokens.mjs <session 目录>      # 事后统计每步 token
node tools/watch-context.mjs              # 实时监控上下文增长
```

### 验证 SnowLuma 通不通

```bash
node tools/health.mjs        # get_status 的 online / good
node tools/probe-ws.mjs      # 独立监听 WS，看事件到底推了什么（30s）
```

## 坑清单（改代码前先看）

1. **`ctx.effect(cb)` 会执行 cb**，返回值才是清理函数。写成
   `ctx.effect(() => handle.dispose())` 会在创建后立刻销毁。
2. **`tools.restrict()` 只能在 `agent.ctx` 上调用**，插件 ctx 抛错。
3. **`sessionTitle` / `workspaceRegistry` / `webServer` 在 `apply()` 时可能未就绪**
   → 延迟获取，或用 `ctx.inject([...], cb)`。
4. **workspace 的 `sessionIds` 不会因 cwd 匹配自动填充** → 必须 `attachSession()`。
5. **`assistant/message` 永远不能 replace** → 聊天记录走 `user/message`。
6. **首轮不能注入隐藏层** → `system/message` 必须是第一个 surface 事件。
7. **收敛判定必须是「末条是 assistant」** → 否则读到上一轮回复，差一轮。
8. **DSH 的 user message 不渲染 Markdown** → `**加粗**` 会显示字面星号。
9. **SnowLuma 的 HTTP token 与 WS token 不同** → 填混就 1006。
10. **SnowLuma 是 Hook 模式，握手只试一次** → 顺序必须「QQ 先登录 → 再启 SnowLuma」。

## 文档约定

- `docs/` 是唯一真相源（SSoT），按职责分层：
  `architecture.md`（架构）· `dev-guide.md`（本文件）· `sdd_flow.md`（方法论）·
  `standards/*.md`（编码/数据/集成/运维）· `api-contracts/` · `db-schema/` · `references/`
- `specs/` 是过程产物（LeanSpec），见 [sdd_flow.md](./sdd_flow.md)
- 写代码时如发现文档与现实不符，**改文档**，不要留旧描述
