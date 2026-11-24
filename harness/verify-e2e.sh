#!/usr/bin/env bash
# verify-e2e.sh — Headless 浏览器端到端验证（Playwright）
#
# 来源：capability `frontend.e2e = playwright`
#       （document-checker/docs/assets/capabilities/frontend/e2e/playwright/）
# 已按本项目改造：目标是 DSH 自己的 Web GUI，没有「前端 + 后端」两段。
#
# 用法：
#   ./harness/verify-e2e.sh                       # 跑所有 e2e/*.spec.ts
#   ./harness/verify-e2e.sh smoke                 # 只跑含 "smoke" 的用例
#   ./harness/verify-e2e.sh config                # 只跑配置页相关
#
# 前置：DSH 实例已在跑（dsh --profile <name>）。
# 完整断言需要 DSH_TOKEN；不传则只验证「鉴权生效」。
set -euo pipefail

HARNESS_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck disable=SC1091
source "$HARNESS_DIR/env.sh"

ROOT_DIR="$(cd "$HARNESS_DIR/.." && pwd)"
FILTER="${1:-}"

cd "$ROOT_DIR"

echo "▶ 预检 DSH Web: $E2E_BASE_URL"
if [ -n "${E2E_TOKEN}" ]; then
  echo "  token: 已提供（长度 ${#E2E_TOKEN}）"
else
  echo "  token: 未提供 —— 将只验证「鉴权生效（401）」"
  echo "         如需完整断言：DSH_TOKEN=<启动日志里的 token> ./harness/verify-e2e.sh"
fi

# 预检：DSH 必须在跑（401 也算在线，说明服务活着只是要鉴权）
CODE="$(curl -sS --max-time 5 -o /dev/null -w "%{http_code}" "$E2E_BASE_URL/" || echo "000")"
if ! echo "$CODE" | grep -qE "^(200|30[0-9]|401)$"; then
  echo "✗ DSH Web 不可达（HTTP $CODE）: $E2E_BASE_URL"
  echo "  请先启动：dsh --profile <name>"
  exit 1
fi
echo "  ✓ DSH Web 在线（HTTP $CODE）"

# 首次运行装 Chromium
if [ ! -d "$HOME/Library/Caches/ms-playwright" ] && [ ! -d "$HOME/.cache/ms-playwright" ] \
   && [ ! -d "$LOCALAPPDATA/ms-playwright" ]; then
  echo "▶ 首次运行，安装 Chromium…"
  npx --yes playwright install chromium
fi

if [ -n "$FILTER" ]; then
  echo "▶ Playwright 过滤: $FILTER"
  npx playwright test --grep "$FILTER"
else
  echo "▶ Playwright 全量"
  npx playwright test
fi

echo "✓ E2E 验证通过"
