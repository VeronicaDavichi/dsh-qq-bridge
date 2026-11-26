import type { Page } from '@playwright/test';

/**
 * 找到并打开一个**真的 QQ 桥会话**。
 *
 * 为什么需要这个（2026-11-26 的教训）：
 *   002 的 E2E 原来把会话名写死成 `/苏维埃|914841492/`。
 *   主人调试时会把那个会话删掉 —— 于是 10 条用例**全部静默 skip**，
 *   套件看起来是绿的，其实一条都没验。
 *
 *   改成「QQ 工作区的第一个子项」也不够：那个工作区里可能躺着普通 DSH 会话
 *   （主人的「新会话」也落在这个目录下），点进去根本没有「QQ 配置」标签。
 *
 *   所以这里做**探测式选择**：逐个点开 QQ 工作区下的会话，
 *   谁能渲染出「QQ 配置」标签就用谁。不依赖会话名、不依赖 id。
 *
 * @param page
 * @param baseUrl  DSH 地址（含协议与端口）
 * @param token    DSH 的 web token
 * @param options.tabText 用来判定「这是 QQ 会话」的标签文案，默认「QQ 配置」
 * @returns 找到并停在 QQ 配置页返回 `true`；侧栏里一条 QQ 会话都没有返回 `false`
 */
export async function openFirstQqSession(
  page: Page,
  baseUrl: string,
  token: string,
  options: { tabText?: string } = {},
): Promise<boolean> {
  const tabText = options.tabText ?? 'QQ 配置';

  const u = new URL('/', baseUrl.endsWith('/') ? baseUrl : baseUrl + '/');
  if (token) u.searchParams.set('token', token);
  await page.goto(u.toString());
  await page.waitForTimeout(2000);

  /** 收集「QQ 工作区」下的会话行（会话行的 aria-expanded 是 null，工作区不是） */
  const collectQqSessions = async (): Promise<number[]> => {
    const all = page.getByRole('treeitem');
    const n = await all.count();
    let wsIdx = -1;
    for (let i = 0; i < n; i++) {
      const t = (await all.nth(i).innerText().catch(() => '')).trim();
      if (/^QQ[:：]/.test(t)) { wsIdx = i; break; }
    }
    if (wsIdx < 0) return [];

    const rows: number[] = [];
    for (let i = wsIdx + 1; i < n; i++) {
      const exp = await all.nth(i).getAttribute('aria-expanded');
      if (exp !== null) break; // 遇到下一个工作区，停
      rows.push(i);
    }
    return rows;
  };

  // 先确保 QQ 工作区是展开的
  {
    const all = page.getByRole('treeitem');
    const n = await all.count();
    for (let i = 0; i < n; i++) {
      const t = (await all.nth(i).innerText().catch(() => '')).trim();
      if (!/^QQ[:：]/.test(t)) continue;
      const exp = await all.nth(i).getAttribute('aria-expanded');
      if (exp === 'false' || exp === null) {
        await all.nth(i).click();
        await page.waitForTimeout(800);
      }
      break;
    }
  }

  const rows = await collectQqSessions();
  if (rows.length === 0) return false;

  for (const idx of rows) {
    const all = page.getByRole('treeitem');
    if (idx >= (await all.count())) continue;
    await all.nth(idx).click();
    await page.waitForTimeout(1100);

    const tab = page.locator('button', { hasText: tabText });
    if ((await tab.count()) > 0) {
      await tab.first().click();
      await page.waitForTimeout(1200);
      return true;
    }
  }
  return false;
}
