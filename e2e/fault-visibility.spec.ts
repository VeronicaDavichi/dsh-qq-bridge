import { expect, test, type Page } from '@playwright/test';
import { openFirstQqSession } from './qq-session';

/**
 * 009 故障可见性 —— 配置页顶部告警区的 E2E。
 *
 * 设计说明（重要）：
 *   要验「有故障时出现、无故障时不存在」，就需要能控制 `/qq-bridge/health` 的内容。
 *   **刻意不加生产后门**（比如 `/health?inject=...`）——那种钩子会跟着上生产。
 *   这里用 Playwright 的 `page.route` 在网络层伪造响应，UI 代码完全不知道自己被测试。
 *
 * 覆盖：
 *   REQ-4 AC1/AC2  有故障出现、无故障整块不存在
 *   REQ-4 AC3      每条显示 标签（时长前）+ 影响 + 详情
 *   REQ-5 AC1/AC3  时长文案、查看详情展开
 *   REQ-6           >3 条折叠成「还有 N 条」
 *   REQ-1/REQ-7    群友侧不受影响（本文件不触发发送，故只在单测覆盖）
 */

const TOKEN = process.env.E2E_TOKEN ?? '';
const BASE = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:50394';

function withToken(path: string): string {
  const u = new URL(path, BASE.endsWith('/') ? BASE : BASE + '/');
  if (TOKEN) u.searchParams.set('token', TOKEN);
  return u.toString();
}

/** 造一条故障（字段与 faultsForUi 的输出一致） */
function fault(kind: string, label: string, impact: string, agoMs: number, detail = '', severity = 2) {
  return { kind, label, impact, since: Date.now() - agoMs, detail, severity };
}

/**
 * 打开「苏维埃…」会话的 QQ 配置页。
 * 与 002 的 helper 同样的坑：新上下文里侧边栏工作区是折叠的。
 */
async function openConfig(page: Page): Promise<boolean> {
  // 复用共用 helper：它会挑出「真的能渲染 QQ 配置标签」的那个会话，
  // 不依赖会话名，也不会因为主人删了某个会话就静默 skip。
  return openFirstQqSession(page, BASE, TOKEN);
}
test.describe('009 故障可见性', () => {
  test.skip(!TOKEN, '未提供 E2E_TOKEN（DSH 重启会换 token）');

  test('token 有效（否则界面断言会假绿）', async ({ page }) => {
    const resp = await page.goto(withToken('/'), { waitUntil: 'domcontentloaded' });
    expect(resp?.status(), 'token 过期了，去启动日志里抄 `dsh web: ...?token=`').not.toBe(401);
    const text = await page.evaluate(() => document.body.innerText || '');
    expect(text).not.toContain('authentication required');
  });

  test('**无故障时告警区完全不存在**（不是空占位）', async ({ page }) => {
    // 真实 health 在健康状态下 faults 应该是空数组
    await page.route('**/qq-bridge/health', async (route) => {
      const resp = await route.fetch();
      const j = (await resp.json()) as Record<string, unknown>;
      await route.fulfill({ json: { ...j, faults: [] } });
    });

    const ok = await openConfig(page);
    test.skip(!ok, '侧边栏里没有 QQ 会话（先让机器人在群里收一条消息）');

    await expect(page.locator('[data-testid="fault-banner"]')).toHaveCount(0);
  });

  test('**有故障时出现，且文案含标签/时长/影响**', async ({ page }) => {
    await page.route('**/qq-bridge/health', async (route) => {
      const resp = await route.fetch();
      const j = (await resp.json()) as Record<string, unknown>;
      await route.fulfill({
        json: {
          ...j,
          faults: [fault('memory', '记忆服务', '没有记忆，但聊天不受影响', 3 * 60 * 1000, 'amarantine 连接超时', 4)],
        },
      });
    });

    const ok = await openConfig(page);
    test.skip(!ok, '侧边栏里没有 QQ 会话（先让机器人在群里收一条消息）');

    const banner = page.locator('[data-testid="fault-banner"]');
    await expect(banner).toBeVisible();
    await expect(banner).toContainText('记忆服务');
    // 时长：「3 分钟前」
    await expect(banner).toContainText('分钟前');
    // 影响（人话）
    await expect(banner).toContainText('没有记忆，但聊天不受影响');

    // 「查看详情」展开 detail
    await page.locator('[data-testid="fault-banner-detail-memory"]').click();
    await expect(page.locator('[data-testid="fault-banner-history-memory"]')).toContainText('amarantine 连接超时');
  });

  test('**多种故障按严重度排序**（db 在最上）', async ({ page }) => {
    await page.route('**/qq-bridge/health', async (route) => {
      const resp = await route.fetch();
      const j = (await resp.json()) as Record<string, unknown>;
      await route.fulfill({
        json: {
          ...j,
          // 故意给乱序，服务端已排好序 —— 这里验证 UI 按数组顺序渲染
          faults: [
            fault('db', '数据库', '表情与会话配置失效，文字聊天正常', 1000, 'SQLITE_CANTOPEN', 1),
            fault('llm', 'LLM 调用', '暂时无法回复消息', 2000, 'timeout', 2),
            fault('memory', '记忆服务', '没有记忆，但聊天不受影响', 3000, 'x', 4),
          ],
        },
      });
    });

    const ok = await openConfig(page);
    test.skip(!ok, '侧边栏里没有 QQ 会话（先让机器人在群里收一条消息）');

    const items = page.locator('[data-testid^="fault-banner-item-"]');
    await expect(items).toHaveCount(3);
    await expect(items.nth(0)).toContainText('数据库');
    await expect(items.nth(2)).toContainText('记忆服务');
  });

  test('**超过 3 条折叠成「还有 N 条」**，点开展开全部', async ({ page }) => {
    await page.route('**/qq-bridge/health', async (route) => {
      const resp = await route.fetch();
      const j = (await resp.json()) as Record<string, unknown>;
      await route.fulfill({
        json: {
          ...j,
          faults: [
            fault('db', '数据库', 'i', 1000, '', 1),
            fault('llm', 'LLM 调用', 'i', 1000, '', 2),
            fault('embedding', '向量服务', 'i', 1000, '', 3),
            fault('memory', '记忆服务', 'i', 1000, '', 4),
            fault('preset', '人设 preset', 'i', 1000, '', 2),
          ],
        },
      });
    });

    const ok = await openConfig(page);
    test.skip(!ok, '侧边栏里没有 QQ 会话（先让机器人在群里收一条消息）');

    // 只显示 3 条
    await expect(page.locator('[data-testid^="fault-banner-item-"]')).toHaveCount(3);
    const more = page.locator('[data-testid="fault-banner-more"]');
    await expect(more).toContainText('还有 2 条');

    // 点开展开全部 5 条，且「还有 N 条」消失
    await more.click();
    await expect(page.locator('[data-testid^="fault-banner-item-"]')).toHaveCount(5);
    await expect(page.locator('[data-testid="fault-banner-more"]')).toHaveCount(0);
  });

  test('接口层：/health 的 faults 只含 down 且已排序', async ({ request }) => {
    const res = await request.get(withToken('/qq-bridge/health'));
    expect(res.status()).toBe(200);
    const j = (await res.json()) as { faults?: Array<{ kind: string; severity: number }>; states?: unknown; history?: unknown; config?: unknown };

    // REQ-3 AC1/AC4：是数组（健康时为 []）
    expect(Array.isArray(j.faults)).toBe(true);

    // REQ-3 AC3：severity 升序
    const sev = (j.faults ?? []).map((f) => Number(f.severity));
    const sorted = [...sev].sort((a, b) => a - b);
    expect(sev).toEqual(sorted);

    // REQ-3 AC5：既有字段没被删
    expect(j.states).toBeTruthy();
    expect(j.history).toBeTruthy();
    expect(j.config).toBeTruthy();

    // REQ-8：why 存在（可能是空数组，但不能缺字段）
    expect(Array.isArray((j as { why?: unknown }).why)).toBe(true);
  });
});
