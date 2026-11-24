#!/usr/bin/env bash
# 本项目的 harness 环境变量（唯一数据源，禁止在脚本里硬编码端口）。
#
# 与其他项目（ai-gateway-mcp）的区别：本项目没有「前端 + 后端」两段启动，
# 它的 UI 就是 **DSH 自己的 Web GUI**，所以只有一个目标地址。
#
# 用法：
#   ./harness/verify-e2e.sh                 # 用默认地址（desktop profile 端口）
#   DSH_WEB_URL=http://127.0.0.1:3080 ./harness/verify-e2e.sh
#   DSH_TOKEN=<从启动日志复制> ./harness/verify-e2e.sh
set -euo pipefail

# DSH Web GUI 基址（不带 token）。desktop profile 默认 50394。
export DSH_WEB_URL="${DSH_WEB_URL:-http://127.0.0.1:50394}"

# DSH 每次重启都会换 token，且**不落盘**（只打印在启动日志
# `dsh web: http://127.0.0.1:<port>/?token=xxx` 那一行）。
# 所以只能显式传入；不传时 smoke 测试会退化成「断言鉴权生效（401）」。
export DSH_TOKEN="${DSH_TOKEN:-}"

# Playwright 的 baseURL 用不带 token 的基址，
# token 由测试自己拼到 `/?token=` 上（避免 baseURL 带 query 被 goto 冲掉）。
export E2E_BASE_URL="${DSH_WEB_URL}"
export E2E_TOKEN="${DSH_TOKEN}"

# 插件挂在 DSH webServer 上的状态路由前缀（见 src/web-routes.js）
export E2E_PLUGIN_PATH="${E2E_PLUGIN_PATH:-/qq-bridge}"

# ⚠️ Git Bash / MSYS2 会把「看起来像 POSIX 路径」的环境变量值在传给 Windows 程序时
# 改写成 Windows 路径。实测 `/qq-bridge` 被改成 `C:/Program Files/Git/qq-bridge`，
# 导致 Playwright 报 `Protocol "c:" not supported`。
# 这里把这几个变量排除出转换列表。
export MSYS2_ENV_CONV_EXCL="${MSYS2_ENV_CONV_EXCL:-}E2E_PLUGIN_PATH;E2E_BASE_URL;DSH_WEB_URL"
export MSYS_ENV_CONV_EXCL="${MSYS_ENV_CONV_EXCL:-}E2E_PLUGIN_PATH;E2E_BASE_URL;DSH_WEB_URL"
