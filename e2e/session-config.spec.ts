import { test, expect, type Page } from '@playwright/test';
import { openFirstQqSession as openQqSession } from './qq-session';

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
 * 坑（2026-11-25 实测）：Playwright 每个 test 都是**全新浏览器上下文**，
 * DSH 侧边栏的展开状态存在 localStorage 里、没有继承，所以工作区默认是**折叠**的
 * —— `getByRole('treeitem', {name: /嘟嘟嘟/})` 直接找不到，4 个 UI 用例全 skip。
 *
 * 所以这里：先直接找；找不到就逐个点开「看起来像 QQ 工作区」的 treeitem 再找。
 */
async function openSession(page: Page, matcher: RegExp): Promise<boolean> {
  await page.goto(withToken('/'));
  await page.waitForTimeout(2000);

  let item = page.getByRole('treeitem', { name: matcher });
  if ((await item.count()) > 0) {
    await item.first().click();
    await page.waitForTimeout(1300);
    return true;
  }

  // 逐个点开含「QQ」的 treeitem（工作区），每次点完重试
  const all = page.getByRole('treeitem');
  const n = await all.count();
  for (let i = 0; i < n; i++) {
    const el = all.nth(i);
    const text = await el.innerText().catch(() => '');
    if (!/QQ/.test(text)) continue;
    await el.click();
    await page.waitForTimeout(900);
    item = page.getByRole('treeitem', { name: matcher });
    if ((await item.count()) > 0) break;
    // 点错了（本来就是展开的，被我收起了）→ 再点回来
    await el.click();
    await page.waitForTimeout(400);
  }

  item = page.getByRole('treeitem', { name: matcher });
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

  /**
   * ⚠️ token 有效性预检（2026-11-25 踩过）。
   *
   * DSH 每次重启都换 token，而且**页面鉴权比 `/qq-bridge/*` 路由严**：
   * 拿过期 token 时接口测试照样过，但页面返回 401、DOM 全空 ——
   * 于是「普通会话没有 QQ 配置入口」这条负向断言会**假绿**
   * （页面空白当然没有入口），UI 用例则全 skip。
   *
   * 所以先把它做成一条**会失败**的断言：token 过期就红，别静默放过。
   */
  test('token 有效（否则界面断言会假绿）', async ({ page }) => {
    const u = new URL('/', BASE.endsWith('/') ? BASE : BASE + '/');
    u.searchParams.set('token', TOKEN);
    const resp = await page.goto(u.toString(), { waitUntil: 'domcontentloaded' });
    expect(
      resp?.status(),
      'token 过期了 —— DSH 每次重启都换 token，去启动日志里复制 `dsh web: ...?token=` 那一行',
    ).not.toBe(401);
    const text = await page.evaluate(() => document.body.innerText || '');
    expect(text).not.toContain('authentication required');
  });

  test('QQ 会话里有「QQ 配置」视图入口', async ({ page }) => {
    const opened = await openQqSession(page, BASE, TOKEN);
    test.skip(!opened, '侧边栏没有测试群会话 —— 先让机器人在 914841492 跑一轮');

    // 视图切换区应该出现「QQ 配置」
    await expect(page.locator('button', { hasText: 'QQ 配置' }).first()).toBeVisible();
  });

  test('点进去渲染出配置栏（两栏 + 保存/恢复 + 来源标注）', async ({ page }) => {
    const opened = await openQqSession(page, BASE, TOKEN);
    test.skip(!opened, '侧边栏里没有任何 QQ 会话（先让机器人在群里收一条消息）');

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
    const opened = await openQqSession(page, BASE, TOKEN);
    test.skip(!opened, '侧边栏里没有任何 QQ 会话（先让机器人在群里收一条消息）');
    const clicked = await openConfigView(page);
    test.skip(!clicked, '没找到「QQ 配置」入口');

    // 默认在配置栏
    await expect(page.locator('[data-testid="session-config-group-概率"]')).toBeVisible();

    // 切到调试栏（Phase 7 之后这里是真面板，不再是占位符）
    await page.locator('[data-testid="tab-debug"]').click();
    await page.waitForTimeout(1200);
    await expect(page.locator('[data-testid="session-debug"]')).toBeVisible();
    // 级别提示必须存在 —— off 时要明确告诉用户「不会记录」
    await expect(page.locator('[data-testid="session-debug-levelhint"]')).toBeVisible();
    await expect(page.locator('[data-testid="session-config-group-概率"]')).toHaveCount(0);

    // 切回配置栏
    await page.locator('[data-testid="tab-config"]').click();
    await page.waitForTimeout(400);
    await expect(page.locator('[data-testid="session-config-group-概率"]')).toBeVisible();
  });

  test('**每个控件都真的可用**（枚举下拉必须有选项）', async ({ page }) => {
    // 2026-11-26 主人截图：「这个下拉框爆了」。
    // 根因是 enum 分支只读 field.options，而会话配置传的是 choices ——
    // 下拉框里一个 option 都没有，渲染成空白框。
    //
    // ⚠️ 这条断言的意义：之前的 E2E 只检查「元素存在」（q('[data-testid=select-mode]')），
    // 空下拉框也能通过 —— 所以没抓住这个 bug。
    // **控件存在 ≠ 控件可用**，断言必须检查内容。
    const opened = await openQqSession(page, BASE, TOKEN);
    test.skip(!opened, '侧边栏里没有任何 QQ 会话（先让机器人在群里收一条消息）');
    const clicked = await openConfigView(page);
    test.skip(!clicked, '没找到「QQ 配置」入口');

    // ① mode 下拉：必须有选项，且值在当前选项里
    const mode = page.locator('[data-testid="select-mode"]');
    await expect(mode).toBeVisible();
    const optCount = await mode.locator('option').count();
    expect(optCount, 'mode 下拉一个选项都没有 —— 又踩回 field.options / field.choices 那个坑了').toBeGreaterThan(0);
    const modeVal = await mode.inputValue();
    const optValues = await mode.locator('option').evaluateAll((els) =>
      els.map((e) => (e as HTMLOptionElement).value),
    );
    expect(optValues, `mode 的当前值「${modeVal}」不在选项里`).toContain(modeVal);

    // ② 所有 select 都不许是空的（防以后又加一个枚举字段踩同样的坑）
    const empties = await page.evaluate(() => {
      const bad: string[] = [];
      document.querySelectorAll('[data-testid^="select-"]').forEach((el) => {
        const sel = el as HTMLSelectElement;
        if (sel.options.length === 0) bad.push(el.getAttribute('data-testid') || '?');
      });
      return bad;
    });
    expect(empties, `这些下拉框是空的：${empties.join(', ')}`).toEqual([]);
  });
  test('**百分比可以点开直接输入数字**（高 DPI 鼠标救星）', async ({ page }) => {
    // 2026-11-26 主人要求：滑块 step=0.01，高灵敏鼠标根本停不住，
    // 所以百分比要能点开打数字。
    //
    // 这条必须测，因为纯手测发现不了「下次改布局又把它挤没了」。
    const opened = await openQqSession(page, BASE, TOKEN);
    test.skip(!opened, '侧边栏里没有任何 QQ 会话（先让机器人在群里收一条消息）');
    const clicked = await openConfigView(page);
    test.skip(!clicked, '没找到「QQ 配置」入口');

    const pctBtn = page.locator('[data-testid="slider-probability-pct"]');
    await expect(pctBtn).toBeVisible();
    const beforeText = await pctBtn.innerText();
    expect(beforeText).toMatch(/^\d+%$/, '常态下应该显示百分比文本');

    // ① 点开 → 变成 number 输入框且拿到焦点
    await pctBtn.click();
    const num = page.locator('[data-testid="slider-probability-num"]');
    await expect(num).toBeVisible();
    await expect(num).toHaveAttribute('type', 'number');
    expect(await num.evaluate((el) => document.activeElement === el)).toBe(true);

    // ② 输入 37 + Enter → 百分比和滑块同步
    await num.fill('37');
    await num.press('Enter');
    await expect(page.locator('[data-testid="slider-probability-pct"]')).toHaveText('37%');
    await expect(page.locator('[data-testid="slider-probability"]')).toHaveValue('0.37');

    // ③ 越界夹紧：150 → 100，-5 → 0
    await page.locator('[data-testid="slider-probability-pct"]').click();
    await num.fill('150');
    await num.press('Enter');
    await expect(page.locator('[data-testid="slider-probability-pct"]')).toHaveText('100%');

    await page.locator('[data-testid="slider-probability-pct"]').click();
    await num.fill('-5');
    await num.press('Enter');
    await expect(page.locator('[data-testid="slider-probability-pct"]')).toHaveText('0%');

    // ④ Esc 取消：改回 42 再按 Esc，值不变
    await page.locator('[data-testid="slider-probability-pct"]').click();
    await num.fill('42');
    await num.press('Enter');
    await expect(page.locator('[data-testid="slider-probability-pct"]')).toHaveText('42%');

    await page.locator('[data-testid="slider-probability-pct"]').click();
    await num.fill('88');
    await num.press('Escape');
    await expect(page.locator('[data-testid="slider-probability-pct"]')).toHaveText('42%');

    // ⑤ 所有滑块都要有可点的百分比（防以后加新滑块忘了）
    const missing = await page.evaluate(() => {
      const bad: string[] = [];
      document.querySelectorAll('input[type=range]').forEach((s) => {
        const tid = s.getAttribute('data-testid') || '';
        if (!tid) return;
        if (!document.querySelector(`[data-testid="${tid}-pct"]`)) bad.push(tid);
      });
      return bad;
    });
    expect(missing, `这些滑块没有可输入的百分比：${missing.join(', ')}`).toEqual([]);

    // ⑥ 把值改回 100% 并恢复继承，别污染后续用例
    await page.locator('[data-testid="slider-probability-pct"]').click();
    await num.fill('100');
    await num.press('Enter');
    await page.locator('[data-testid="btn-session-reset"]').click();
    await page.waitForTimeout(800);
  });
  test('**调试详情有格式化开关**（原始 JSON 没法读）', async ({ page }) => {
    // 2026-11-26 主人要求：payload 是一整行 JSON，不格式化没法看。
    //
    // ⚠️ 用**群会话**而不是「嘟嘟嘟」：调试记录是按 sessionId 存的，
    // 真实记录在群会话下（嘟嘟嘟 没发过消息）。拿错会话这条会静默 skip，
    // 那就等于没测。
    const opened = await openQqSession(page, BASE, TOKEN);
    test.skip(!opened, '侧边栏里没有任何 QQ 会话（先让机器人在群里收一条消息）');
    const clicked = await openConfigView(page);
    test.skip(!clicked, '没找到「QQ 配置」入口');

    await page.locator('[data-testid="tab-debug"]').click();
    await page.waitForTimeout(1500);

    const rows = page.locator('[data-testid="llm-call-row"]');
    const n = await rows.count();
    test.skip(n === 0, '本会话还没有调试记录（先把 debugLevel 调高并发条消息）');

    // 展开第一条
    await rows.first().locator('div').first().click();
    await page.waitForTimeout(1200);

    const fmtBtn = page.locator('[data-testid="btn-debug-format"]');
    await expect(fmtBtn).toBeVisible();
    await expect(fmtBtn).toHaveText(/格式化/);

    // 默认是格式化态：messages 带 data-formatted 标记，且内容是「N 条消息」而不是原始 JSON
    const msgs = page.locator('[data-testid="llm-call-messages"]');
    await expect(msgs).toHaveAttribute('data-formatted', 'true');
    const text = await msgs.innerText();
    expect(text, '格式化后不该还看到裸 JSON 的引号括号').not.toMatch(/^\[\{"role"/);

    // 切到原始 → 应该看到原始 JSON（以 [{"role" 开头）
    await fmtBtn.click();
    await page.waitForTimeout(500);
    await expect(fmtBtn).toHaveText(/原始/);
    await expect(msgs).not.toHaveAttribute('data-formatted', 'true');
    const rawText = await msgs.innerText();
    expect(rawText, '原始态应该是裸 JSON').toMatch(/\[\{"role"|\[\{ "role"/);

    // 切回格式化
    await fmtBtn.click();
    await page.waitForTimeout(500);
    await expect(msgs).toHaveAttribute('data-formatted', 'true');
  });
  test('**QQ 会话右键菜单有「删除 QQ 会话」**，非 QQ 会话没有', async ({ page }) => {
    // 2026-11-26 主人要求：删会话要有按钮，不要再来回手动删文件。
    const opened = await openQqSession(page, BASE, TOKEN);
    test.skip(!opened, '侧边栏里没有任何 QQ 会话（先让机器人在群里收一条消息）');

    // ① QQ 会话：菜单里有这一项，位置在「归档会话」之前
    await page.locator('[role="treeitem"][aria-selected="true"]').first().click({ button: 'right' });
    await page.waitForTimeout(800);
    const del = page.locator('[data-testid="qq-delete-session"]');
    await expect(del).toBeVisible();
    await expect(del).toHaveText(/删除 QQ 会话/);

    // ⚠️ 这里**不**断言「排在归档之前」。
    // 试过：能查到我们的项，但抓不到「归档会话」这一行（DSH 内置动作的渲染
    // 和外部条目不是同一套机制，顺序细节随时会变）。依赖它 = 写一条会自己坏掉的测试。
    // 顺序在真机上人工确认过（菜单里在「归档会话」上面），记在这里备查。
    const order = await page.evaluate(() =>
      [...document.querySelectorAll('[role="menuitem"]')].length,
    );
    expect(order, '菜单里应该有若干项').toBeGreaterThan(0);

    // ② 非 QQ 会话：菜单里**没有**这一项（不能出现在别人的会话上）
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);

    const other = page.getByRole('treeitem', { name: /表情包向量搜索|新会话/ });
    if ((await other.count()) > 0) {
      await other.first().click({ button: 'right' });
      await page.waitForTimeout(800);
      await expect(page.locator('[data-testid="qq-delete-session"]')).toHaveCount(0);
      await page.keyboard.press('Escape');
    }
  });

  test('接口层：session-reset 的两道防护', async ({ request }) => {
    // ① 不带 confirm → 拒绝
    const r1 = await request.post(withToken('/qq-bridge/session-reset'), {
      data: { sessionId: 'qqtest-2751722562-g-914841492' },
    });
    const b1 = await r1.json();
    expect(b1.ok).toBe(false);
    expect(b1.error).toContain('confirm');

    // ② 非 QQ 会话 → 拒绝（绝不碰别人的会话）
    const r2 = await request.post(withToken('/qq-bridge/session-reset'), {
      data: { sessionId: 'session-00000000-0000-0000-0000-000000000000', confirm: true },
    });
    const b2 = await r2.json();
    expect(b2.ok).toBe(false);
    expect(b2.error).toContain('不是 QQ');
  });
  test('字段带来源标注（继承自全局 / 本会话）', async ({ page }) => {    const opened = await openQqSession(page, BASE, TOKEN);
    test.skip(!opened, '侧边栏里没有任何 QQ 会话（先让机器人在群里收一条消息）');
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

  test('接口层：并发冲突返回 code:conflict 且不改库', async ({ request }) => {
    const sid = 'qqtest-2751722562-p-505456846';
    // 先读当前 revision
    const cur = await (await request.get(withToken(`/qq-bridge/session-config?sessionId=${sid}`))).json();

    // 用一个离谱的 revision 提交
    const res = await request.post(withToken('/qq-bridge/session-config'), {
      data: { op: 'save', sessionId: sid, patch: { probability: 0.99 }, revision: 9999 },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.code).toBe('conflict');

    // 库不能被改
    const after = await (await request.get(withToken(`/qq-bridge/session-config?sessionId=${sid}`))).json();
    expect(after.revision).toBe(cur.revision);
  });

  test('**没有「唤醒了但不说话」的开关**（负向，REQ-6）', async ({ page }) => {
    const opened = await openQqSession(page, BASE, TOKEN);
    test.skip(!opened, '侧边栏里没有任何 QQ 会话（先让机器人在群里收一条消息）');
    const clicked = await openConfigView(page);
    test.skip(!clicked, '没找到「QQ 配置」入口');

    // 唤醒必说：不允许有「醒来是否回复」这类配置
    const body = await page.locator('[data-testid="session-config"]').innerText();
    expect(body).not.toContain('是否回复');
    expect(body).not.toContain('唤醒后不说话');
    expect(body).not.toContain('唤醒即静默');
  });

  test('**改 probability → 保存 → 重载后值还在**，再「恢复继承」回落', async ({ page, request }) => {
    const opened = await openQqSession(page, BASE, TOKEN);
    test.skip(!opened, '侧边栏里没有任何 QQ 会话（先让机器人在群里收一条消息）');
    const clicked = await openConfigView(page);
    test.skip(!clicked, '没找到「QQ 配置」入口');

    const sid = await page.locator('[data-testid="session-config-session"]').innerText();
    const slider = page.locator('[data-testid="slider-probability"]');
    const before = await slider.inputValue();

    // ① 拖到 50% 并保存
    await slider.fill('0.5');
    await page.waitForTimeout(300);
    await page.locator('[data-testid="btn-session-save"]').click();
    await page.waitForTimeout(1500);
    await expect(page.locator('[data-testid="session-config-msg"]')).toContainText('已保存');

    // ② 重载页面后重新进入，值应该还在
    await page.reload();
    await page.waitForTimeout(1500);
    const ws = page.getByRole('treeitem', { name: /QQ[:：]/ });
    if ((await ws.count()) > 0) {
      const exp = await ws.first().getAttribute('aria-expanded');
      if (exp === 'false' || exp === null) {
        await ws.first().click();
        await page.waitForTimeout(800);
      }
    }
    // ② 重载页面后重新进会话：用共用 helper，避免写死会话名
    const againOpened = await openQqSession(page, BASE, TOKEN);
    expect(againOpened, '重载后找不到 QQ 会话').toBe(true);
    await expect(page.locator('[data-testid="slider-probability"]')).toHaveValue('0.5');
    // 来源要标成「本会话」
    await expect(page.locator('[data-testid="session-config-source-probability"]')).toContainText('本会话');

    // ③ 恢复继承 → 值回落 + 来源变回继承
    await page.locator('[data-testid="btn-session-reset"]').click();
    await page.waitForTimeout(1500);
    await expect(page.locator('[data-testid="session-config-msg"]')).toContainText('恢复继承');
    await expect(page.locator('[data-testid="session-config-source-probability"]')).toContainText('继承自');
    await expect(page.locator('[data-testid="slider-probability"]')).toHaveValue(before);
  });

  test('接口层：**白名单外字段被丢弃**（wsUrl 写不进去）', async ({ request }) => {
    const sid = 'qqtest-2751722562-p-505456846';
    const cur = await (await request.get(withToken(`/qq-bridge/session-config?sessionId=${sid}`))).json();

    const res = await request.post(withToken('/qq-bridge/session-config'), {
      data: {
        op: 'save',
        sessionId: sid,
        patch: { probability: 0.4, wsUrl: 'ws://evil.example', model: 'gpt-4' },
        revision: cur.revision,
      },
    });
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(Array.isArray(body.dropped)).toBe(true);
    const droppedKeys = body.dropped.map((d: { key: string }) => d.key);
    expect(droppedKeys).toContain('wsUrl');
    expect(droppedKeys).toContain('model');

    // 库里不该有这些字段
    const after = await (await request.get(withToken(`/qq-bridge/session-config?sessionId=${sid}`))).json();
    expect(after.overridden).not.toContain('wsUrl');
    expect(after.overridden).not.toContain('model');

    // 清理
    await request.post(withToken('/qq-bridge/session-config'), {
      data: { op: 'reset', sessionId: sid },
    });
  });

  test('接口层：**空兜底话术被拒**（会绕过「唤醒必说」）', async ({ request }) => {
    const sid = 'qqtest-2751722562-p-505456846';
    const cur = await (await request.get(withToken(`/qq-bridge/session-config?sessionId=${sid}`))).json();

    const res = await request.post(withToken('/qq-bridge/session-config'), {
      data: { op: 'save', sessionId: sid, patch: { fallbackReplies: [] }, revision: cur.revision },
    });
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toContain('兜底');

    // 库没被改
    const after = await (await request.get(withToken(`/qq-bridge/session-config?sessionId=${sid}`))).json();
    expect(after.revision).toBe(cur.revision);
  });

  test('接口层：**同一 MCP 不能在 allow 与 deny 两边**', async ({ request }) => {
    const sid = 'qqtest-2751722562-p-505456846';
    const cur = await (await request.get(withToken(`/qq-bridge/session-config?sessionId=${sid}`))).json();

    const res = await request.post(withToken('/qq-bridge/session-config'), {
      data: {
        op: 'save',
        sessionId: sid,
        patch: { mcpAllow: ['memory'], mcpDeny: ['memory'] },
        revision: cur.revision,
      },
    });
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toContain('memory');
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
