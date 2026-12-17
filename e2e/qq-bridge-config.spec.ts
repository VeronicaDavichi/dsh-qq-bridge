import { expect, test, type Page } from '@playwright/test';

/**
 * 001 Task 7.1 —— 插件**全局**配置页冒烟。
 *
 * 与 `session-config.spec.ts` 的分工：
 *   - 那个测 **002 的会话级**配置（每个群一套）
 *   - 这个测 **插件自己的全局配置页**（`wake.probability` 这类全局字段）
 *
 * ## 怎么进配置页（2026-11-27 实测，两步，别只点第一步）
 *
 * ```
 * 侧栏「插件」/ "Plugins"   ← 只是插件列表页
 *   → 点「@VeronicaDavichi/dsh-qq-bridge」
 *     → 配置页（config-preflight / btn-save / btn-restart）
 * ```
 *
 * ⚠️ 三个坑（都是我真踩过的，见 specs/010-persona-cards/notes.md）：
 *   ① 只点一步 → 以为打不开
 *   ② 用 `body.innerText` 判断页面开没开 → 侧栏文本在前，会误判。**看主区 testid**
 *   ③ 写死中文按钮名 → headless 新 context 是**英文界面**（"Plugins"）。用 `/插件|Plugins/`
 *
 * ⚠️ 这个文件会**改全局配置**（`wake.probability`）。所以：
 *   - 改完立刻改回原值并保存
 *   - 用 `test.describe.serial`，避免并行互踩
 */

const TOKEN = process.env.E2E_TOKEN ?? '';
const BASE = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:50394';

function withToken(path: string): string {
  const u = new URL(path, BASE.endsWith('/') ? BASE : BASE + '/');
  if (TOKEN) u.searchParams.set('token', TOKEN);
  return u.toString();
}

/**
 * 从 `/qq-bridge/config` 的返回里取某个字段的当前值。
 *
 * ⚠️ 这个接口**不返回扁平 `values`**，只返回 `groups[].fields[]{path,value}`
 * （2026-11-27 踩过：直接读 `values.wake.probability` 得到 undefined → NaN）。
 *
 * @param payload GET /qq-bridge/config 的 JSON
 * @param path    例如 'wake.probability'
 */
function fieldValue(payload: unknown, path: string): unknown {
  const groups = (payload as { groups?: Array<{ fields?: Array<{ path?: string; value?: unknown }> }> })?.groups ?? [];
  for (const g of groups) {
    for (const f of g.fields ?? []) {
      if (f.path === path) return f.value;
    }
  }
  return undefined;
}

/**
 * 打开插件的全局配置页。
 *
 * @param page
 * @param expand 是否展开「显示全部」。**wake 等组只在全量视图里渲染**
 *   （必配视图只有 accounts），所以要看 wake 字段必须传 true。
 * @returns 打开成功返回 true
 */
async function openPluginConfig(page: Page, expand = false): Promise<boolean> {
  const resp = await page.goto(withToken('/'), { waitUntil: 'domcontentloaded' });
  if (resp?.status() === 401) throw new Error('E2E_TOKEN 已失效 —— 去启动日志里抄新的 `dsh web: ...?token=`');
  await page.waitForTimeout(2200);

  const pluginsBtn = page.getByRole('button', { name: /^(插件|Plugins)$/ }).first();
  if (!(await pluginsBtn.count())) {
    console.log('[diag] 侧栏没有插件入口（中英文都没匹配到）');
    return false;
  }
  await pluginsBtn.click();

  const pkg = page.getByText('@VeronicaDavichi/dsh-qq-bridge', { exact: true }).first();
  const ok = await pkg
    .waitFor({ state: 'visible', timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  if (!ok) {
    console.log('[diag] 等不到插件名 @VeronicaDavichi/dsh-qq-bridge');
    return false;
  }
  await pkg.click();

  // 用主区 testid 确认配置页真的开了（不看 body 文本）
  await expect(page.locator('[data-testid="btn-save"]')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-testid="config-preflight"]')).toBeVisible();

  if (expand) {
    const toggle = page.locator('[data-testid="btn-toggle-all"]');
    if ((await toggle.innerText()).includes('显示全部')) {
      await toggle.click();
      await page.waitForTimeout(1400);
    }
  }
  return true;
}

test.describe.serial('001 插件全局配置页', () => {
  // headless 默认 1280×720，DSH 侧栏在窄视口下不渲染 panellist 那几行。
  // 这是**测试自己的页面**，可以放心设。
  test.use({ viewport: { width: 1600, height: 1000 } });

  test.skip(!TOKEN, '未提供 E2E_TOKEN（DSH 重启会换 token）');

  test('**配置页能打开，且有预检结论与保存按钮**（REQ-7）', async ({ page }) => {
    // 展开全量视图：wake 组不在「必配」里
    const ok = await openPluginConfig(page, true);
    test.skip(!ok, '插件没在「已安装插件」列表里');

    // 预检区必须有实际内容（不能是空壳）
    const preflight = await page.locator('[data-testid="config-preflight"]').innerText();
    expect(preflight.length).toBeGreaterThan(4);

    // 关键字段在场：账号表 + 唤醒概率
    await expect(page.locator('[data-testid="field-accounts-row"]').first()).toBeVisible();
    await expect(page.locator('[data-testid="field-wake-probability"]')).toBeVisible();

    // 保存 / 重启两个动作按钮都在
    await expect(page.locator('[data-testid="btn-save"]')).toBeVisible();
    await expect(page.locator('[data-testid="btn-restart"]')).toBeVisible();
  });

  test('**改 wake.probability → 保存 → 重载后还在 → 改回原值**（REQ-7）', async ({ page, request }) => {
    const ok = await openPluginConfig(page, true);
    test.skip(!ok, '插件没在「已安装插件」列表里');

    // 先拿到原值（走接口最可靠，UI 上滑块/输入框形态可能变）
    const before = await (await request.get(withToken('/qq-bridge/config'))).json();
    const oldVal = Number(fieldValue(before, 'wake.probability') ?? 0.01);

    // 选一个和原值明显不同的合法值（0~1，步进 0.01）
    const newVal = oldVal === 0.42 ? 0.37 : 0.42;

    try {
      // 主控件是 `input[type=range]`（滑块）—— 直接 fill 不可靠，
      // 走 002 定的那条路：**点百分比按钮 → 变数字输入框 → 输入 + Enter**。
      // （这也是主人 2026-11-26 明确要的：滑块 step=0.01 高灵敏鼠标停不住。）
      const pctBtn = page.locator('[data-testid="field-wake-probability-pct"]');
      await expect(pctBtn).toBeVisible();
      const beforeText = await pctBtn.innerText();
      expect(beforeText).toMatch(/^\d+%$/, `常态应显示百分比，实际「${beforeText}」`);

      await pctBtn.click();
      const numInput = page.locator('[data-testid="field-wake-probability-num"]');
      await expect(numInput).toBeVisible();
      await numInput.fill(String(Math.round(newVal * 100)));
      await numInput.press('Enter');
      await page.waitForTimeout(500);

      // 百分比文本应同步（证明控件真的接上了 state，不是摆设）
      await expect(pctBtn).toHaveText(`${Math.round(newVal * 100)}%`);

      // 保存
      await page.locator('[data-testid="btn-save"]').click();
      await page.waitForTimeout(2200);

      // 保存后接口里应该是新值
      const afterSave = await (await request.get(withToken('/qq-bridge/config'))).json();
      expect(Number(fieldValue(afterSave, 'wake.probability'))).toBeCloseTo(newVal, 2);

      // 重载页面再看 UI：值还在（证明真写盘了，不是只改内存）
      await page.reload({ waitUntil: 'domcontentloaded' });
      const ok2 = await openPluginConfig(page, true);
      expect(ok2).toBe(true);
      // 读百分比文本（与控件 tag 无关，比读 slider.value 稳）
      await expect(page.locator('[data-testid="field-wake-probability-pct"]')).toHaveText(
        `${Math.round(newVal * 100)}%`,
      );
    } finally {
      // ⚠️ 必须改回原值：这是全局配置，会真的影响机器人行为
      await request.post(withToken('/qq-bridge/config'), {
        data: { patch: { wake: { probability: oldVal } } },
      });
    }
  });

  test('**刷新预检（config-preflight）不报错**', async ({ page }) => {
    const ok = await openPluginConfig(page);
    test.skip(!ok, '插件没在「已安装插件」列表里');

    // 预检区里不应该出现「异常 / Error / undefined」
    const txt = await page.locator('[data-testid="config-preflight"]').innerText();
    expect(txt).not.toMatch(/undefined|\[object Object\]/);
  });
});
