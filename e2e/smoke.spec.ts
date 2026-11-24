import { test, expect } from '@playwright/test';

/**
 * Smoke：DSH Web 可达 + 鉴权生效 + 插件状态路由可用。
 *
 * 为什么不是「页面标题非空」就完事：
 * 本插件不提供自己的页面，它的价值在 **挂到 DSH webServer 上的两条状态路由**。
 * 所以 smoke 的核心断言是 `/qq-bridge/health` 返回 `ok: true`。
 *
 * 没传 DSH_TOKEN 时只跑前两条（验证鉴权确实拦住了），不会假绿。
 */

const TOKEN = process.env.E2E_TOKEN ?? '';
const PLUGIN = process.env.E2E_PLUGIN_PATH ?? '/qq-bridge';
const BASE = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:50394';

/**
 * 拼绝对 URL。
 *
 * 为什么不依赖 Playwright 的 `baseURL` + 相对路径：
 * 在 Git Bash / MSYS2 下 `E2E_PLUGIN_PATH=/qq-bridge` 会被改写成
 * `C:/Program Files/Git/qq-bridge`，导致 `Protocol "c:" not supported`。
 * 这里同时做了兜底：如果 PLUGIN 被改写成了盘符路径，就取最后一段。
 */
function urlOf(path: string, query = ''): string {
  let p = path;
  const m = /^[A-Za-z]:[\\/]/.exec(p);
  if (m) p = '/' + p.slice(m[0].length).split(/[\\/]/).pop();
  const u = new URL(p, BASE.endsWith('/') ? BASE : BASE + '/');
  if (query) u.search = query;
  return u.toString();
}

function withToken(path: string): string {
  return urlOf(path, TOKEN ? `token=${TOKEN}` : '');
}

test('smoke: DSH Web 在线且未鉴权时返回 401', async ({ request }) => {
  const res = await request.get('/', { maxRedirects: 0 });
  expect(
    [200, 302, 401],
    `DSH Web 不可达或异常（HTTP ${res.status()}），请确认 dsh 实例在跑`,
  ).toContain(res.status());

  // 没带 token ⇒ 必须是 401（证明鉴权没被绕过）
  expect(res.status()).toBe(401);
});

test('smoke: 插件状态路由 /health 已挂载', async ({ request }) => {
  test.skip(!TOKEN, '未提供 DSH_TOKEN，跳过需鉴权的断言');

  const res = await request.get(withToken(`${PLUGIN}/health`), { maxRedirects: 0 });
  expect(res.status(), `期望 200，实际 ${res.status()}（token 是否过期？DSH 重启会换 token）`).toBe(200);

  const body = await res.json();
  expect(body.ok).toBe(true);
  expect(body).toHaveProperty('states');
  expect(body).toHaveProperty('history');
});

test('smoke: 插件状态路由 /status 返回账号信息', async ({ request }) => {
  test.skip(!TOKEN, '未提供 DSH_TOKEN，跳过需鉴权的断言');

  const res = await request.get(withToken(`${PLUGIN}/status`), { maxRedirects: 0 });
  expect(res.status()).toBe(200);

  const body = await res.json();
  expect(body.ok).toBe(true);
  expect(Array.isArray(body.accounts)).toBe(true);
  // 配了账号就必须有 qq 字段；一个账号都没配说明插件没启用
  if (body.accounts.length > 0) {
    const a = body.accounts[0];
    expect(a).toHaveProperty('qq');
    expect(a).toHaveProperty('connected');
    // Task 4.5：凭证模式（credentials / plain / none），绝不能是真值
    expect(['credentials', 'plain', 'none', 'unknown']).toContain(a.tokenMode);
    // Task 4.4：动态注册的 preset id（或以 qq-bridge-<qq> 结尾，或为 null）
    if (a.preset !== null) {
      expect(a.preset).toMatch(/qq-bridge/);
    }
  }
});

test('smoke: 带 token 能打开 DSH 页面', async ({ page }) => {
  test.skip(!TOKEN, '未提供 DSH_TOKEN，跳过需鉴权的断言');

  await page.goto(withToken('/'));
  await expect(page).toHaveTitle(/.+/);
  // DSH 首页应该渲染出点东西，不是空 body
  const html = await page.content();
  expect(html.length).toBeGreaterThan(500);
});
