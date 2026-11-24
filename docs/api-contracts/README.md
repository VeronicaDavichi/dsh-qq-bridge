# API 契约文档

按模块组织接口文档。

```
docs/api-contracts/
├── qq-bridge-status.md   # 插件状态路由（健康 + 运行状态）
└── README.md             # 本文件
```

每份模块文档建议包含：
- 接口列表（Method + Path + Description + Auth）
- 请求/响应示例
- 错误码映射
- 与前端/调用方的对齐

## 本项目的特殊情况

本插件**不对外提供业务 API**。它靠 DSH 的 service 工作，不走 HTTP。

唯一的 HTTP 面是两条**只读**状态路由，挂在 DSH 自己的 `webServer` 上：

| Method | Path | Auth |
|---|---|---|
| GET | `/qq-bridge/health` | DSH token |
| GET | `/qq-bridge/status` | DSH token |

它们由 `src/web-routes.js` 注册，鉴权交给 DSH —— 插件**不自建端口也不自管 token**。
（原因见 [../standards/integration.md](../standards/integration.md)：我们是内部插件，
不是外部反代网关。）

可选的独立服务（`server.enabled: true`）另有 `/` · `/health` · `/status`，
自带固定端口 + token，默认关闭。

详细契约见 [qq-bridge-status.md](./qq-bridge-status.md)。
