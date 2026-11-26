# API 契约文档

按模块组织接口文档。

```
docs/api-contracts/
├── qq-bridge-status.md   # 状态路由（健康 + 运行状态）
└── README.md             # 本文件
```

每份模块文档建议包含：
- 接口列表（Method + Path + Description + Auth）
- 请求/响应示例
- 错误码映射
- 与前端/调用方的对齐

## 本项目的 HTTP 面

> **2026-11-25 更新**：本文档原先写「只有两条只读状态路由」。
> 007 / 002 / Phase 7 陆续加了内部读写路由，现在一共 9 条 —— 原文已不符合事实。

**仍然成立的部分**：插件不自建端口、不自管 token，全部挂在 DSH 自己的
`webServer` 上，鉴权交给 DSH（见 [../standards/integration.md](../standards/integration.md)）。

**语义调整**：「不对外提供业务 API」现在的准确含义是
**不承诺给第三方调用、不做版本兼容**，而不是「只有只读」。
这些路由是**配置页自己用的内部接口**，接口形状可随 UI 需要调整。

| Method | Path | 用途 | 读写 | 引入 |
|---|---|---|---|---|
| GET | `/qq-bridge/health` | 故障快照 + 配置预检 | 只读 | 001 |
| GET | `/qq-bridge/status` | 账号连接状态 | 只读 | 001 |
| GET | `/qq-bridge/config` | 配置表单字段 + 当前值 + revision + patch 路径 | 只读 | 007 |
| POST | `/qq-bridge/config` | 保存配置（走 `settings.update`） | 读写 | 007 |
| GET/POST | `/qq-bridge/personas` | 人设卡列表 / read / write / delete | 读写 | 010 |
| GET/POST | `/qq-bridge/sticker` | 表情库 status / sync / retag / redesc | 读写 | 007 |
| GET/POST | `/qq-bridge/restart` | 重建 SnowLuma 连接（不重启 DSH） | 有副作用 | 007 |
| GET/POST | `/qq-bridge/session-config` | 会话级配置：读 effective / save / reset / schema | 读写 | **002** |
| GET/POST | `/qq-bridge/llm-calls` | 调试记录：list / detail / clear | 读写 | **002 P7** |
| GET/POST | `/qq-bridge/diag-workspace` | workspace 归属诊断（POST op=attach 可补挂） | 读 / 修复 | 2026-11-26 |

## 统一约定（007 起沿用）

四条内部路由共享同一套约定，新增路由请照抄：

1. **一条 exact 路由 + body 里的 `op`**，不搞 RESTful 子路径
   （`webServer.register` 只支持 exact / prefix，用 prefix 要自己解析且要处理
   URL 编码的中文名，得不偿失）
2. POST 必须 `content-type: application/json`（挡掉表单式跨站提交）
3. **业务失败用 `{ok:false, error}`，不抛 500** —— 500 表示「服务挂了」，
   而「参数不对 / 冲突 / 库打不开」是操作结果
4. 错误文案说人话（`humanize`），不把 `ENOENT` / stack 丢给用户

## 可选的独立服务

`server.enabled: true` 时另有 `/` · `/health` · `/status`，
自带固定端口 + token，**默认关闭**。

详细契约见 [qq-bridge-status.md](./qq-bridge-status.md)。
