# harness

验证脚本。目前只有一条：E2E（Playwright）。

## 来源与改造

| 项 | 来源 |
|---|---|
| `verify-e2e.sh` | capability `frontend.e2e = playwright`（`document-checker/docs/assets/capabilities/frontend/e2e/playwright/`） |
| 已装配实例参考 | `ai-gateway-mcp/harness/verify-e2e.sh` |

**改造点**（本项目与那两个项目的区别）：

1. **没有「前端 + 后端」两段**。本项目的 UI 是 DSH 自己的 Web GUI，
   不需要 harness 拉起 dev-server，所以 `playwright.config.ts` **不配 `webServer` 段**。
2. **预检只有一个目标**（DSH Web），不是 curl 两个 URL。
3. **token 不落盘**。DSH 每次启动会换 token 且只打印在启动日志里，
   所以 `env.sh` 显式接收 `DSH_TOKEN`；不传时 smoke 退化成「断言鉴权生效（401）」，
   不会假绿。

## 用法

```bash
# 最简：只验证 DSH 在线 + 鉴权生效
./harness/verify-e2e.sh

# 完整：带上从 dsh 启动日志复制的 token
DSH_TOKEN=<token> ./harness/verify-e2e.sh

# 换实例（例如测试 profile）
DSH_WEB_URL=http://127.0.0.1:3080 DSH_TOKEN=<token> ./harness/verify-e2e.sh

# 只跑某个用例
DSH_TOKEN=<token> ./harness/verify-e2e.sh smoke
```

## 环境变量（全部集中在 `env.sh`）

| 变量 | 默认 | 说明 |
|---|---|---|
| `DSH_WEB_URL` | `http://127.0.0.1:50394` | DSH Web 基址（不带 token） |
| `DSH_TOKEN` | 空 | DSH 的 web token；空则跳过需鉴权的断言 |
| `E2E_PLUGIN_PATH` | `/qq-bridge` | 插件状态路由前缀 |

## 为什么 token 不能自动发现

DSH 不把 token 落盘（`~/.dsh` 下没有任何 token 文件），只打印一行：

```
dsh web: http://127.0.0.1:50394/?token=xxxxxxxx
```

所以要么人工复制，要么用 `dsh-reverse-proxy-gateway` 固定一个长期 token。
