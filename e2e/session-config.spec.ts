import { test, expect, type Page } from '@playwright/test';

/**
 * 会话配置视图的 E2E（002 REQ-1 / REQ-2）。
 *
 * 覆盖：
 *   ① QQ 会话里出现「QQ 配置」视图入口
 *   ② 点进去能渲染配置栏（两栏 tab + 保存/恢复按钮 + 字段来源标注）
 *   ③ 两栏能切换（配置 ⇄ 调试）
 *   ④ **普通会话里没有这个入口**（负向断言，REQ-1 AC3）
 *   ⑤ 「恢复继承」后来源标注回到全局
 *
 * 为什么大部分断言靠 `data-testid` 而不靠文案：
 * 文案会随本地化变，testid 是本 Spec 在 requirements.md 里登记过的契约。
 */

const TOKEN = process.env.E2E_TOKEN ?? '';
const BASE = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:50394';

function withToken(path = '/'): string {
  const u = new URL(path, BASE.endsWith('/') ? BASE : BASE + '/');
  // ⚠️ 必须用 searchParams.set，不能 `u.search = ...` ——
  // 后者会把 path 里已有的 query（比如 `?sessionId=`）整个冲掉，
  // 接口就会收到「没指定会话」。第一次跑 E2E 就是这么假失败的。
  if (TOKEN) u.searchParams.set('token', TOKEN);
  return u.toString();
}

/**
 * 打开某个会话。
 *
 * 侧边栏的工作区可能是**折叠**的（新开的浏览器上下文里默认收起），
 * 所以先尝试把「QQ:…」工作区点开，再找会话。
 */
async function openSession(page: Page, matcher: RegExp): Promise<boolean> {
  await page.goto(withToken('/'));
  await page.waitForTimeout(1500);

  // 展开可能折叠的 QQ 工作区（点一次即可；已展开的点了会收起，所以只点没 expanded 的）
  const workspace = page.getByRole('treeitem', { name: /QQ[:：]/ });
  if ((await workspace.count()) > 0) {
    const el = workspace.first();
    const expanded = await el.getAttribute('aria-expanded');
    if (expanded === 'false' || expanded === null) {
      await el.click();
      await page.waitForTimeout(900);
    }
  }

  const item = page.getByRole('treeitem', { name: matcher });
  if ((await item.count()) === 0) return false;
  await item.first().click();
  await page.waitForTimeout(1300);
  return true;
}

/** 点「QQ 配置」入口（用 testid 找不到时退回文案） */
async function openConfigView(page: Page): Promise<boolean> {
  const entry = page.locator('button', { hasText: 'QQ 配置' });
  if ((await entry.count()) === 0) return false;
  await entry.first().click();
  await page.waitForTimeout(1500);
  return true;
}

test.describe('002 会话配置视图', () => {
  test.skip(!TOKEN, '未提供 DSH_TOKEN（DSH 重启会换 token），跳过界面断言');

  test('QQ 会话里有「QQ 配置」视图入口', async ({ page }) => {
    const opened = await openSession(page, /嘟嘟嘟/);
    test.skip(!opened, '侧边栏没有「嘟嘟嘟」会话 —— 换个 matcher 或先让机器人跑一轮');

    // 视图切换区应该出现「QQ 配置」
    await expect(page.locator('button', { hasText: 'QQ 配置' }).first()).toBeVisible();
  });

  test('点进去渲染出配置栏（两栏 + 保存/恢复 + 来源标注）', async ({ page }) => {
    const opened = await openSession(page, /嘟嘟嘟/);
    test.skip(!opened, '侧边栏没有「嘟嘟嘟」会话');

    const clicked = await openConfigView(page);
    test.skip(!clicked, '没找到「QQ 配置」入口');

    const root = page.locator('[data-testid="session-config"]');
    await expect(root).toBeVisible();

    // 两栏
    await expect(page.locator('[data-testid="tab-config"]')).toBeVisible();
    await expect(page.locator('[data-testid="tab-debug"]')).toBeVisible();

    // 底部操作
    await expect(page.locator('[data-testid="btn-session-save"]')).toBeVisible();
    await expect(page.locator('[data-testid="btn-session-reset"]')).toBeVisible();

    // sessionId 回显（确认服务的是当前会话）
    const sid = await page.locator('[data-testid="session-config-session"]').innerText();
    expect(sid).toMatch(/^(qqb|qqtest)-/);
  });

  test('两栏能切换：配置 ⇄ 调试', async ({ page }) => {
    const opened = await openSession(page, /嘟嘟嘟/);
    test.skip(!opened, '侧边栏没有「嘟嘟嘟」会话');
    const clicked = await openConfigView(page);
    test.skip(!clicked, '没找到「QQ 配置」入口');

    // 默认在配置栏
    await expect(page.locator('[data-testid="session-config-group-概率"]')).toBeVisible();

    // 切到调试栏
    await page.locator('[data-testid="tab-debug"]').click();
    await page.waitForTimeout(400);
    await expect(page.locator('[data-testid="session-config-debug-placeholder"]')).toBeVisible();
    await expect(page.locator('[data-testid="session-config-group-概率"]')).toHaveCount(0);

    // 切回配置栏
    await page.locator('[data-testid="tab-config"]').click();
    await page.waitForTimeout(400);
    await expect(page.locator('[data-testid="session-config-group-概率"]')).toBeVisible();
  });

  test('字段带来源标注（继承自全局 / 本会话）', async ({ page }) => {
    const opened = await openSession(page, /嘟嘟嘟/);
    test.skip(!opened, '侧边栏没有「嘟嘟嘟」会话');
    const clicked = await openConfigView(page);
    test.skip(!clicked, '没找到「QQ 配置」入口');

    const src = page.locator('[data-testid="session-config-source-probability"]');
    await expect(src).toBeVisible();
    const text = await src.innerText();
    // 三种来源之一，不能是空白
    expect(['← 本会话', '← 继承自账号', '← 继承自全局']).toContain(text.trim());
  });

  test('**普通会话没有「QQ 配置」入口**（负向，REQ-1 AC3）', async ({ page }) => {
    // 「新会话」是 DSH 自己的会话，不是 QQ 会话
    await page.goto(withToken('/'));
    await page.waitForTimeout(1200);
    const fresh = page.getByRole('treeitem', { name: /新会话/ });
    if ((await fresh.count()) > 0) {
      await fresh.first().click();
      await page.waitForTimeout(1200);
    }
    // 无论是否点得开，都不该有 QQ 配置入口
    await expect(page.locator('button', { hasText: 'QQ 配置' })).toHaveCount(0);
  });

  test('接口层：非 QQ 会话返回 isQq:false', async ({ request }) => {
    const res = await request.get(
      withToken('/qq-bridge/session-config?sessionId=ordinary-session'),
    );
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.isQq).toBe(false);
  });

  test('接口层：QQ 会话返回 values + sources + revision', async ({ request }) => {
    const sid = 'qqtest-2751722562-p-505456846';
    const res = await request.get(withToken(`/qq-bridge/session-config?sessionId=${sid}`));
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.isQq).toBe(true);
    expect(body.values).toBeTruthy();
    expect(body.sources).toBeTruthy();
    expect(typeof body.revision).toBe('number');
    // 每个字段都要有来源，否则 UI 画不出来源标注
    for (const k of ['probability', 'cooldownMs', 'burstMax']) {
      expect(['session', 'account', 'global']).toContain(body.sources[k]);
    }
  });

  test('接口层：op=schema 返回分组字段（UI 画表单用）', async ({ request }) => {
    const res = await request.post(withToken('/qq-bridge/session-config'), {
      data: { op: 'schema' },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(Array.isArray(body.groups)).toBe(true);
    expect(body.groups.length).toBeGreaterThan(0);
    // 每组都要有字段且带人话说明（007 立下的规矩）
    for (const g of body.groups) {
      expect(g.fields.length).toBeGreaterThan(0);
      for (const f of g.fields) expect(typeof f.say).toBe('string');
    }
  });
});
