# API 契约：插件状态路由

> 实现：`src/web-routes.js`（挂 DSH webServer）· `src/server.js`（可选独立服务）

## 通用约定

- 全部 **GET**、只读、无副作用
- 响应 `content-type: application/json; charset=utf-8`
- 响应头 `cache-control: no-store`
- 鉴权：走 DSH 自己的 token（`?token=` 或 cookie）；独立服务另有自己的 token
- 所有响应带 `ok: boolean` 顶层字段

## GET /qq-bridge/health

健康快照。`states` 是每组件最新状态，`history` 是最近 10 条故障/恢复。

**响应 200**：

```json
{
  "ok": true,
  "states": {
    "snowluma": { "status": "ok",   "detail": "",       "since": 1732500000000 },
    "llm":      { "status": "down", "detail": "超时",    "since": 1732500100000 }
  },
  "history": [
    { "status": "down", "kind": "llm", "detail": "超时", "at": 1732500100000 }
  ]
}
```

**字段说明**：

| 字段 | 类型 | 说明 |
|---|---|---|
| `states.<kind>.status` | `ok` \| `down` | 当前状态 |
| `states.<kind>.since` | number | 该状态起始时间（Unix ms） |
| `states.<kind>.detail` | string | 人类可读原因 |
| `history[]` | array | 最近 10 条，`at` 为发生时间 |

`kind` 取值：`snowluma` · `llm` · `memory` · `db` · `embedding`

`states` 为空 `{}` 表示「还没发生过任何故障」——不是错误。

## GET /qq-bridge/status

运行状态。多账号时 `accounts` 有多条。

**响应 200**：

```json
{
  "ok": true,
  "accounts": [
    { "qq": "2751722562", "connected": true, "groups": ["914841492"] }
  ],
  "dryRun": false,
  "sessions": 0
}
```

**字段说明**：

| 字段 | 类型 | 说明 |
|---|---|---|
| `accounts[].qq` | string | 机器人 QQ 号 |
| `accounts[].connected` | boolean | WS 是否连着 |
| `accounts[].groups` | string[] | 该账号接管的群（账号级优先，回退全局） |
| `dryRun` | boolean | 演练模式（走流程但不真发） |
| `sessions` | number | 当前内存里活跃的会话数 |

## 错误码

| Status | 场景 | 响应体 |
|---|---|---|
| 200 | 正常 | `{ ok: true, ... }` |
| 401 | 独立服务未带 token | `{ ok: false, error: "unauthorized" }` |
| 404 | 未知路径 | `{ ok: false, error: "not-found", path: "/xxx" }` |
| 500 | provider 抛错 | `{ ok: false, error: "internal" }` |

`500` 只在 provider 自身抛异常时出现；路由层已 try/catch，不会让进程崩。

## 独立服务（`server.enabled: true`）

额外提供 `GET /` —— 一个 HTML 状态页，渲染 `states` 表格与 `history` 列表。
故障详情做 HTML 转义（`& < > "`），防 XSS。

Token 换 cookie：`GET /?token=<token>` → `303` + `Set-Cookie: qq-bridge-auth-session=...`，
之后凭 cookie 访问。**配了 token 就全量校验，本机也不开后门**。
