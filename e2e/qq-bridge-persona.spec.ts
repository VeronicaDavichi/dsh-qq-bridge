import { expect, test, type Page } from '@playwright/test';

/**
 * 010 人设卡 —— E2E。
 *
 * ## 配置页怎么进（2026-11-27 实测，两步，别只点第一步）
 *
 * ```
 * 侧栏「插件」按钮          ← 只是打开插件列表页（不是配置页！）
 *   → 点「@VeronicaDavichi/dsh-qq-bridge」
 *     → 配置页（testid: config-preflight / btn-save / btn-toggle-all）
 *       → 点「显示全部」
 *         → 人设卡管理（testid: persona-manager）
 * ```
 *
 * ⚠️ **踩过的坑**：我一度以为「配置页打不开」，理由是「点了侧栏『插件』之后
 * `document.body.innerText` 里没有配置页内容」。那是个**错误的检测方法** ——
 * body 里侧栏文本排在前面，而且插件列表页和配置页的 body 文本长度差不多。
 * 真相是：只点了一次「插件」，没点第二步的插件名。**弹层/路由是不是真的开了，
 * 要看主区 DOM（或者截图），不能只看 body 文本长度。**
 *
 * ## 两类用例
 *
 * - **接口层**：`/qq-bridge/personas` 的增删改查 + 安全边界（同名不覆盖、路径穿越）
 * - **UI 层**：人设卡管理区块的状态文案、新建/编辑/删除走一遍、未保存改动保护
 *
 * ⚠️ UI 用例会真的增删人设卡文件（qqtest profile 的 personas/ 目录），
 *    所以每张卡名都带随机后缀，跑完自己清理。
 */

const TOKEN = process.env.E2E_TOKEN ?? '';
const BASE = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:50394';

function withToken(path: string): string {
  const u = new URL(path, BASE.endsWith('/') ? BASE : BASE + '/');
  if (TOKEN) u.searchParams.set('token', TOKEN);
  return u.toString();
}

/** 每轮随机卡名，避免与真实卡片冲突 */
const tmpName = (tag: string) => `E2E-${tag}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

/**
 * 走到「人设卡管理」区块。
 * @returns 走到了返回 true；插件没装/没在列表里返回 false（此时才允许 skip）
 */
async function openPersonaManager(page: Page): Promise<boolean> {
  const resp = await page.goto(withToken('/'), { waitUntil: 'domcontentloaded' });
  if (resp?.status() === 401) throw new Error('E2E_TOKEN 已失效 —— 去启动日志里抄新的 `dsh web: ...?token=`');
  await page.waitForTimeout(2200);

  // ① 侧栏「插件」→ 插件列表页
  //
  // ⚠️ **不能用中文文案定位**：headless 的全新 context 是**英文界面**
  // （按钮叫 "Plugins"），而主人日常浏览器是中文（"插件"）。
  // 2026-11-27 就是栽在这：中文写死 → 新 context 里 count 为 0 → 用例静默 skip。
  // 我们的**插件自己的**按钮文案是硬编码中文，不受 DSH 语言影响，那些可以写中文。
  const pluginsBtn = page.getByRole('button', { name: /^(插件|Plugins)$/ }).first();
  const btnCount = await pluginsBtn.count();
  if (!btnCount) {
    console.log('[diag] 没有侧栏插件入口（中英文都没匹配到）');
    return false;
  }
  await pluginsBtn.click();

  // ② 点插件名 → 进它的配置页（**这一步最容易漏**）
  //
  // ⚠️ 这里必须**显式等插件名出现**，不能用固定 sleep：
  // 2026-11-27 实测固定等 2s 时插件列表还没渲染完，`count()` 直接是 0 ——
  // 于是整个 UI 用例被 skip 掉，看起来「配置页打不开」，其实是等太短。
  const pkg = page.getByText('@VeronicaDavichi/dsh-qq-bridge', { exact: true }).first();
  const appeared = await pkg
    .waitFor({ state: 'visible', timeout: 15_000 })
    .then(() => true)
    .catch(() => false);
  if (!appeared) {
    // skip 时必须说清「为什么」，否则以后又是「静默不验」
    const diag = await page.evaluate(() => ({
      toggleAll: !!document.querySelector('[data-testid="btn-toggle-all"]'),
      loose: document.body.innerText.includes('dsh-qq-bridge'),
      head: document.body.innerText.slice(0, 160).replace(/\s+/g, ' '),
    }));
    console.log('[diag] 等不到插件名 @VeronicaDavichi/dsh-qq-bridge：', JSON.stringify(diag));
    return false;
  }
  await pkg.click();
  await page.waitForTimeout(1800);

  // 配置页必须真的渲染出来（用主区的 testid 判定，不看 body 文本）
  await expect(page.locator('[data-testid="btn-toggle-all"]')).toBeVisible({ timeout: 15_000 });

  // ③ 展开「显示全部」—— 人设卡管理只在全量视图里渲染
  const toggle = page.locator('[data-testid="btn-toggle-all"]');
  if ((await toggle.innerText()).includes('显示全部')) {
    await toggle.click();
    await page.waitForTimeout(1500);
  }

  await expect(page.locator('[data-testid="persona-manager"]')).toBeVisible({ timeout: 10_000 });
  return true;
}

test.describe('010 人设卡 · 接口层', () => {
  test.skip(!TOKEN, '未提供 E2E_TOKEN（DSH 重启会换 token）');

  test('token 有效（否则后面的断言会假绿）', async ({ page }) => {
    const resp = await page.goto(withToken('/'), { waitUntil: 'domcontentloaded' });
    expect(resp?.status(), 'token 过期了 —— 去启动日志里抄新的 `dsh web: ...?token=`').not.toBe(401);
    const text = await page.evaluate(() => document.body.innerText || '');
    expect(text).not.toContain('authentication required');
  });

  test('列表接口可用且有目录信息（REQ-1）', async ({ request }) => {
    const res = await request.get(withToken('/qq-bridge/personas'));
    expect(res.status()).toBe(200);
    const j = (await res.json()) as { ok?: boolean; personas?: unknown[]; dir?: string };
    expect(j.ok).toBe(true);
    expect(Array.isArray(j.personas)).toBe(true);
    expect(typeof j.dir).toBe('string');
  });

  test('**新增 → 读取 → 列表可见 → 删除后消失**（REQ-1/REQ-3）', async ({ request }) => {
    const name = tmpName('crud');
    const body = '这是 E2E 建的人设卡正文。\n第二行。';

    try {
      const w = await request.post(withToken('/qq-bridge/personas'), { data: { op: 'write', name, content: body } });
      const wj = (await w.json()) as { ok?: boolean; error?: string };
      expect(wj.ok, `写入失败：${wj.error}`).toBe(true);

      const rj = (await (await request.post(withToken('/qq-bridge/personas'), { data: { op: 'read', name } })).json()) as {
        ok?: boolean;
        name?: string;
        content?: string;
      };
      expect(rj.ok).toBe(true);
      expect(rj.name).toBe(name);
      expect(rj.content).toBe(body);
    } finally {
      const d = await request.post(withToken('/qq-bridge/personas'), { data: { op: 'delete', name } });
      expect(((await d.json()) as { ok?: boolean }).ok).toBe(true);
    }

    const gone = await request.post(withToken('/qq-bridge/personas'), { data: { op: 'read', name } });
    expect(((await gone.json()) as { ok?: boolean }).ok).toBe(false);
  });

  test('**同名不静默覆盖**（REQ-1：撞名要报错，别把作品冲掉）', async ({ request }) => {
    const name = tmpName('dup');
    try {
      await request.post(withToken('/qq-bridge/personas'), { data: { op: 'write', name, content: '第一版' } });
      const sj = (await (
        await request.post(withToken('/qq-bridge/personas'), { data: { op: 'write', name, content: '第二版（不该覆盖）' } })
      ).json()) as { ok?: boolean; error?: string };
      expect(sj.ok, '同名写入必须被拒绝').toBe(false);
      expect(String(sj.error ?? '')).toMatch(/已存在|存在|重复|overwrite|rename/i);

      const r = (await (await request.post(withToken('/qq-bridge/personas'), { data: { op: 'read', name } })).json()) as {
        content?: string;
      };
      expect(r.content).toBe('第一版');
    } finally {
      await request.post(withToken('/qq-bridge/personas'), { data: { op: 'delete', name } });
    }
  });

  test('**改要走 renameFrom**（改名显式，不能悄悄换文件名）', async ({ request }) => {
    const from = tmpName('ren');
    const to = `${from}-改`;
    try {
      await request.post(withToken('/qq-bridge/personas'), { data: { op: 'write', name: from, content: 'X' } });
      const r = await request.post(withToken('/qq-bridge/personas'), {
        data: { op: 'write', name: to, content: 'Y', renameFrom: from },
      });
      expect(((await r.json()) as { ok?: boolean }).ok).toBe(true);

      const list = (await (await request.get(withToken('/qq-bridge/personas'))).json()) as {
        personas?: Array<{ name: string }>;
      };
      const names = (list.personas ?? []).map((p) => p.name);
      expect(names).not.toContain(from);
      expect(names).toContain(to);
    } finally {
      await request.post(withToken('/qq-bridge/personas'), { data: { op: 'delete', name: to } });
    }
  });

  test('**路径穿越被挡住**（REQ-1：名字里不能带 ../ 写到目录外）', async ({ request }) => {
    const bad = '../../evil-' + Date.now().toString(36);
    const j = (await (
      await request.post(withToken('/qq-bridge/personas'), { data: { op: 'write', name: bad, content: 'x' } })
    ).json()) as { ok?: boolean; name?: string; error?: string };
    if (j.ok) {
      expect(String(j.name ?? '')).not.toContain('/');
      expect(String(j.name ?? '')).not.toContain('..');
      await request.post(withToken('/qq-bridge/personas'), { data: { op: 'delete', name: j.name } });
    } else {
      expect(String(j.error ?? '').length).toBeGreaterThan(0);
    }
  });

  test('未知 op 明确报错（不静默成功）', async ({ request }) => {
    const j = (await (await request.post(withToken('/qq-bridge/personas'), { data: { op: 'nonsense' } })).json()) as {
      ok?: boolean;
      error?: string;
    };
    expect(j.ok).toBe(false);
    expect(String(j.error ?? '').length).toBeGreaterThan(0);
  });
});

test.describe('010 人设卡 · UI', () => {
  // ⚠️ 必须给足视口：Playwright 默认 1280×720，而 DSH 侧栏在窄视口下
  // **不渲染 `sidebar.panellist` 那几行**（「插件」「自动化任务」都不在 DOM 里），
  // 于是 `getByRole('button', {name:'插件'})` 直接是 0 —— 用例被 skip，
  // 看起来像「配置页打不开」（2026-11-27 就是这么误判的第二次）。
  // 这里设的是**测试自己的页面**，不是主人的浏览器，可以放心改。
  test.use({ viewport: { width: 1600, height: 1000 } });

  test.skip(!TOKEN, '未提供 E2E_TOKEN（DSH 重启会换 token）');

  test('**配置页能进，且人设卡区块有状态文案**（REQ-4 / REQ-6）', async ({ page }) => {
    const ok = await openPersonaManager(page);
    test.skip(!ok, '插件没在「已安装插件」列表里（只在 qqtest 装它时才可能出现）');

    const status = page.locator('[data-testid="persona-manager-status"]');
    await expect(status).toBeVisible();
    const txt = await status.innerText();
    // 四种状态之一，且必须带具体信息（不能是空串/占位符）
    expect(txt).toMatch(/只有 1 张|还没选默认|共 \d+ 张|还没有人设卡/);
    expect(txt.length).toBeGreaterThan(6);
  });

  test('**新建 → 列表 +1 → 编辑能载入正文**（REQ-1/REQ-3）', async ({ page, request }) => {
    const ok = await openPersonaManager(page);
    test.skip(!ok, '插件没在「已安装插件」列表里');

    const name = tmpName('ui');
    const body = 'UI 用例建的人设卡正文。';
    const items = page.locator('[data-testid="persona-manager-item"]');
    // 容器是 persona-manager-dialog（内部字段才是 -dlg-*）
    const dlg = page.locator('[data-testid="persona-manager-dialog"]');

    try {
      // 新建
      await page.locator('[data-testid="persona-manager-new"]').click();
      await expect(dlg).toBeVisible();
      await page.locator('[data-testid="persona-manager-dlg-name"]').fill(name);
      await page.locator('[data-testid="persona-manager-dlg-content"]').fill(body);
      await page.locator('[data-testid="persona-manager-dlg-save"]').click();
      await page.waitForTimeout(1600);

      // 列表里出现了
      const row = items.filter({ hasText: name }).first();
      await expect(row).toBeVisible({ timeout: 10_000 });

      // 点编辑能载入刚才的正文
      await row.locator('[data-testid="persona-manager-edit"]').click();
      await expect(dlg).toBeVisible();
      await expect(page.locator('[data-testid="persona-manager-dlg-content"]')).toHaveValue(body);

      // 没改内容 → 取消不该弹 confirm
      await page.locator('[data-testid="persona-manager-dlg-cancel"]').click();
      await expect(dlg).toHaveCount(0);
    } finally {
      // 清理：走接口真删，无论如何不留垃圾
      await request.post(withToken('/qq-bridge/personas'), { data: { op: 'delete', name } });
    }
  });

  test('**未保存改动时关弹框会被拦下**（REQ-6 / Task 3.2）', async ({ page }) => {
    const ok = await openPersonaManager(page);
    test.skip(!ok, '插件没在「已安装插件」列表里');

    await page.locator('[data-testid="persona-manager-new"]').click();
    // 容器是 persona-manager-dialog（内部字段才是 -dlg-*）
    const dlg = page.locator('[data-testid="persona-manager-dialog"]');
    await expect(dlg).toBeVisible();

    await page.locator('[data-testid="persona-manager-dlg-content"]').fill('改了一半的内容');

    // 第一次：选「不关」→ 弹框还在
    let seen = '';
    page.once('dialog', async (d) => {
      seen = d.message();
      await d.dismiss();
    });
    await page.locator('[data-testid="persona-manager-dlg-cancel"]').click();
    await page.waitForTimeout(700);
    expect(seen, '有未保存改动时点取消，必须弹确认框').toContain('没保存');
    await expect(dlg, '选了「不关」就该还开着').toBeVisible();

    // 第二次：选「关」→ 关掉
    page.once('dialog', async (d) => d.accept());
    await page.locator('[data-testid="persona-manager-dlg-cancel"]').click();
    await expect(dlg).toHaveCount(0);
  });

  test('**「设为默认」只在多张时出现**（REQ-4 AC1：1 张自动，不逼用户再选）', async ({ page, request }) => {
    const ok = await openPersonaManager(page);
    test.skip(!ok, '插件没在「已安装插件」列表里');

    const a = tmpName('da');
    const b = tmpName('db');
    try {
      // 造两张 → 必须出现「设为默认」，且状态提示「还没选默认」
      await request.post(withToken('/qq-bridge/personas'), { data: { op: 'write', name: a, content: 'A' } });
      await request.post(withToken('/qq-bridge/personas'), { data: { op: 'write', name: b, content: 'B' } });

      await page.reload({ waitUntil: 'domcontentloaded' });
      const ok2 = await openPersonaManager(page);
      expect(ok2).toBe(true);

      const setDefault = page.locator('[data-testid="persona-manager-set-default"]');
      expect(await setDefault.count(), '多张时必须给「设为默认」').toBeGreaterThan(0);

      const statusTxt = await page.locator('[data-testid="persona-manager-status"]').innerText();
      // 两张 + 没设默认 → 文案要明确指出「还没选默认」（或显示已设的默认名）
      expect(statusTxt).toMatch(/还没选默认|共 \d+ 张，默认用/);
    } finally {
      await request.post(withToken('/qq-bridge/personas'), { data: { op: 'delete', name: a } });
      await request.post(withToken('/qq-bridge/personas'), { data: { op: 'delete', name: b } });
    }
  });
});
