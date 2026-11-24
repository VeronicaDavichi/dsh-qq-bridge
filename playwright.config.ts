import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright 配置 —— 来源 capability `frontend.e2e = playwright`，按本项目改造。
 *
 * 与其他项目的区别：本项目的「UI」是 DSH 自己的 Web GUI，
 * 没有需要 harness 拉起的前端 dev-server，所以**不配 webServer 段**，
 * 只要求 DSH 实例已在跑（由 verify-e2e.sh 预检）。
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  expect: { timeout: 5_000 },
  fullyParallel: false,
  retries: 0,
  reporter: [['list']],
  use: {
    // 不带 token 的基址；token 由测试自己拼到 /?token= 上
    baseURL: process.env.E2E_BASE_URL || 'http://127.0.0.1:50394',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // 用**系统已装的 Chrome/Edge**，不下载 Playwright 自带的 Chromium。
        // 原因：国内网络下 playwright CDN 经常卡住（实测下载 5 分钟仍是 0 MB）。
        // 想用自带 Chromium：E2E_CHANNEL=chrome-msedge 改成别的值前先 npx playwright install chromium。
        channel: process.env.E2E_CHANNEL || 'chrome',
      },
    },
  ],
});
