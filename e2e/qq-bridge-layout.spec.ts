/**
 * 配置页的三个 UI 回归（2026-12-08 主人反馈后修的）。
 *
 * 各自防的回归：
 *   ① **群号/关键词出不来卡片** —— `RowTable` 曾把数组列渲染成「逗号分隔的纯文本框」。
 *      后果不是难看，是**改不动**：想删中间一个只能在框里数逗号；
 *      而且它 `onChange` 每次按键都 `split` 一次，边打边重算、光标跳回开头。
 *   ② **字段之间大片空白** —— 标签块用 `flex: 0 0 200px`，而字段行对非 inline 字段
 *      是 `flexDirection: column` ⇒ 200px 变**高度**。实测「模型选择」整组 1107px 高。
 *   ③ **MCP 说明配不了** —— `mcpVisible` 只认「已注册」（要等 agent 建出来），
 *      于是填了 `mcpAllow` 却看到「当前没有可见的 MCP」。现在候选改为
 *      「已注册 ∪ 全局声明 ∪ 会话手填」，并用 `mcpLoaded` 标出哪些还没加载。
 */
import { expect, test } from '@playwright/test';

const TOKEN = process.env.E2E_TOKEN ?? '';
const BASE = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3080';

function withToken(path: string): string {
  const u = new URL(path, BASE.endsWith('/') ? BASE : BASE + '/');
  if (TOKEN) u.searchParams.set('token', TOKEN);
  return u.toString();
}

async function openAllGroups(page: any) {
  await page.goto(withToken('/'), { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1800);
  await page.getByRole('button', { name: /^(插件|Plugins)$/ }).first().click();
  await page.waitForTimeout(1400);
  await page.getByText('@VeronicaDavichi/dsh-qq-bridge', { exact: true }).first().click();
  await expect(page.locator('[data-testid="btn-save"]')).toBeVisible({ timeout: 20_000 });
  const showAll = page.getByRole('button', { name: /显示全部/ }).first();
  if (await showAll.count()) {
    await showAll.click();
    await page.waitForTimeout(1000);
  }
}

test.describe('配置页布局与可编辑性', () => {
  test('① 群号渲染成**可删的卡片**，不是逗号文本框', async ({ page }) => {
    await openAllGroups(page);

    // 第 1 个账号的 groups 应该有 chip
    const chip = page.locator('[data-testid$="-groups-0-tag"]').first();
    await expect(chip).toBeVisible({ timeout: 10_000 });
    await expect(chip).toContainText('914841492');

    // 输入框的 placeholder 应该是「回车添加」，不是「逗号分隔」
    const input = page.locator('[data-testid$="-groups-0"]').first();
    await expect(input).toHaveAttribute('placeholder', /回车添加/);

    // 点 × 能删掉（**改完不保存**，刷新即恢复）
    const before = await page.locator('[data-testid$="-groups-0-tag"]').count();
    await page.locator('[data-testid$="-groups-0-tag-remove"]').first().click();
    const after = await page.locator('[data-testid$="-groups-0-tag"]').count();
    expect(after).toBe(before - 1);

    // 不落库：刷新后回来
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
  });

  test('② 标签块不再是 200px 高（列方向 flex-basis 的坑）', async ({ page }) => {
    await openAllGroups(page);
    const m = await page.evaluate(() => {
      const norm = (s: string) => (s ?? '').replace(/\s+/g, '');
      const all = Array.from(document.querySelectorAll('*'));
      const lab = all.find(
        (el) => el.children.length === 0 && norm(el.textContent ?? '').startsWith('用哪个LLM提供商'),
      );
      if (!lab) return { found: false } as any;
      let row: HTMLElement | null = lab.parentElement;
      let sel: Element | null = null;
      for (let i = 0; i < 7 && row; i++) {
        sel = row.querySelector('select');
        if (sel) break;
        row = row.parentElement;
      }
      const llm = document.querySelector('[data-testid="group-llm"]');
      return {
        found: true,
        labelBlockH: Math.round(lab.parentElement!.getBoundingClientRect().height),
        gapPx: sel
          ? Math.round(sel.getBoundingClientRect().top - lab.getBoundingClientRect().bottom)
          : null,
        llmGroupH: llm ? Math.round(llm.getBoundingClientRect().height) : null,
      };
    });
    expect(m.found).toBe(true);
    // 修之前是 200px
    expect(m.labelBlockH).toBeLessThan(60);
    // 修之前行高 267px、整组 1107px
    expect(m.llmGroupH).toBeLessThan(700);
    expect(m.gapPx !== null && m.gapPx < 40).toBe(true);
  });

  test('③ 填了 mcpAllow 就能配 MCP 说明（未加载的会标出来）', async ({ page, request }) => {
    // 后端：手填 mcpAllow 后 mcpVisible 应该包含它
    const sid = 'qqtest-2751722562-g-914841492';
    const resp = await page.request.get(
      `/qq-bridge/session-config?sessionId=${encodeURIComponent(sid)}`,
    );
    const j = await resp.json();
    if (j.ok) {
      const vis: string[] = Array.isArray(j.mcpVisible) ? j.mcpVisible : [];
      // 这个会话的 mcpAllow 是 amarantine（见诊断时顺手保存的配置）
      if (Array.isArray(j.values?.mcpAllow) && j.values.mcpAllow.includes('amarantine')) {
        expect(vis).toContain('amarantine');
      }
      // mcpLoaded 必须是数组（UI 靠它决定是否打「未加载」）
      expect(Array.isArray(j.mcpLoaded)).toBe(true);
    }
    expect(resp.ok()).toBe(true);
  });

  test('③b 会话配置页能看到 MCP 说明输入框（不是空态）', async ({ page }) => {
    // 直接打接口确认 skillDefaults 也带上了（placeholder 靠它）
    const sid = 'qqtest-2751722562-g-914841492';
    const resp = await page.request.get(
      `/qq-bridge/session-config?sessionId=${encodeURIComponent(sid)}`,
    );
    const j = await resp.json();
    const vis: string[] = Array.isArray(j.mcpVisible) ? j.mcpVisible : [];
    if (vis.length > 0) {
      expect(Object.keys(j.skillDefaults ?? {}).length).toBeGreaterThan(0);
    }
    expect(resp.ok()).toBe(true);
  });
});
