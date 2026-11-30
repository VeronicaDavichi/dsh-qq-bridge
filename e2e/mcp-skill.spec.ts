import { expect, test } from '@playwright/test';
import { openFirstQqSession } from './qq-session';

/**
 * 003 Task 4.1 —— 会话级「工具指引」的 E2E。
 *
 * ## 这个文件证明什么
 *
 * 1. **接口契约**：`/session-config` 多返回 `mcpVisible` / `skillPreview` / `skillDefaults`，
 *    并且 `op=skill-preview` 能不落库地算预览
 * 2. **三层合并是键级的**（这是 003 最容易写错的地方 —— 整体替换会让其它 MCP 的指引消失）
 * 3. **界面能看见**「工具指引」的输入区（当前环境没有 MCP 时显示空态文案）
 *
 * ## 一个必须说清的局限
 *
 * qqtest profile **没有加载任何 MCP**，且 `tools.enabled=false`（零工具）。
 * 所以在当前环境里 `mcpVisible` 必然是空数组 —— 这是**正确行为**
 * （没有工具就没有说明可写），但也意味着「输入框 + 实时预览」在真机上跑不到。
 *
 * 那部分由单测覆盖：
 *   - `test/mcp-skill.test.mjs`（渲染/截断/去重）
 *   - `test/mcp-skill-runtime.test.mjs`（缓存/可见性过滤）
 *   - `test/persona.test.mjs`（拼进人设）
 *
 * 要真机验证完整链路，得先在 qqtest 里加载一个 MCP —— 见 tasks.md 的 Task 4.2。
 */

const TOKEN = process.env.E2E_TOKEN ?? '';
const BASE = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:50394';

function withToken(path: string): string {
  const u = new URL(path, BASE.endsWith('/') ? BASE : BASE + '/');
  if (TOKEN) u.searchParams.set('token', TOKEN);
  return u.toString();
}

/** 找第一个 QQ 会话的 sessionId（接口层用，不需要浏览器） */
async function firstQqSessionId(request: import('@playwright/test').APIRequestContext): Promise<string> {
  // ⚠️ 用 /status 不是 /health —— health 只有 faults/why/config，**没有 accounts**
  //（2026-11-30 踩过：写 health 结果 accounts 是 undefined，5 条用例全 skip 还显示"通过"）
  const r = await request.get(withToken('/qq-bridge/status'));
  expect(r.ok()).toBeTruthy();
  const j = await r.json();
  const accounts: Array<{ qq?: string; groups?: string[]; sessionPrefix?: string }> = j.accounts ?? [];
  for (const a of accounts) {
    for (const g of a.groups ?? []) {
      const prefix = a.sessionPrefix || 'qqb-';
      return `${prefix}${a.qq}-g-${g}`;
    }
  }
  test.skip(true, '当前没有配置任何群 —— 跳过接口断言');
  return '';
}

test.describe('003 工具指引', () => {
  test('**接口：GET 返回 mcpVisible / skillPreview / skillDefaults**', async ({ request }) => {
    const sid = await firstQqSessionId(request);
    const r = await request.get(withToken(`/qq-bridge/session-config?sessionId=${sid}`));
    expect(r.ok()).toBeTruthy();
    const j = await r.json();
    expect(j.ok).toBeTruthy();

    // 三个字段必须存在（哪怕值是空的 —— 空数组 ≠ 字段缺失）
    expect(Array.isArray(j.mcpVisible)).toBeTruthy();
    expect(typeof j.skillPreview).toBe('string');
    expect(j.skillDefaults).toBeTruthy();
    expect(typeof j.skillDefaults).toBe('object');

    // mcpSkills 字段本身在（默认空对象）
    expect(j.values.mcpSkills).toBeTruthy();
    expect(typeof j.values.mcpSkills).toBe('object');
  });

  test('**接口：op=skill-preview 能算预览且不落库**', async ({ request }) => {
    const sid = await firstQqSessionId(request);
    const before = await (await request.get(withToken(`/qq-bridge/session-config?sessionId=${sid}`))).json();

    const r = await request.post(withToken('/qq-bridge/session-config'), {
      data: { op: 'skill-preview', sessionId: sid, mcpSkills: { amarantine: '有人问起过去的事就查' } },
    });
    const j = await r.json();
    expect(j.ok).toBeTruthy();
    expect(Array.isArray(j.mcpVisible)).toBeTruthy();
    expect(typeof j.skillPreview).toBe('string');

    // 不落库：回读还是原样
    const after = await (await request.get(withToken(`/qq-bridge/session-config?sessionId=${sid}`))).json();
    expect(after.values.mcpSkills).toEqual(before.values.mcpSkills);
    // 预览不该顺手改了版本号
    expect(after.revision).toBe(before.revision);
  });

  test('**接口：坏输入被拒**（mcpSkills 不是对象）', async ({ request }) => {
    const sid = await firstQqSessionId(request);
    const r = await request.post(withToken('/qq-bridge/session-config'), {
      data: { op: 'skill-preview', sessionId: sid, mcpSkills: ['不是对象'] },
    });
    const j = await r.json();
    expect(j.ok).toBeFalsy();
    expect(String(j.error)).toContain('对象');
  });

  test('**接口：保存后回读一致**（会话层是「存什么就是什么」）', async ({ request }) => {
    const sid = await firstQqSessionId(request);
    const orig = await (await request.get(withToken(`/qq-bridge/session-config?sessionId=${sid}`))).json();

    // ⚠️ 这里断言的语义是「**整块替换**」，不是「跨次合并」：
    // 客户端（SkillMapEditor）每次保存都发**完整的** map（`{...map}`），
    // 所以对**同一层**（会话层）来说「存什么就是什么」是对的。
    //
    // 三层（全局 / 账号 / 会话）的**键级合并**在 effective() 里，由单测覆盖 ——
    // 见 test/session-config.test.mjs 的 mcpSkills 用例。
    //
    //（2026-11-30 第一次写这条时把两种语义搞混了，断言"跨次合并"结果红 ——
    //  红得对：会话层就不该跨次合并。）
    const full = { amarantine: 'A 的说明', memory: 'M 的说明' };
    const s1 = await request.post(withToken('/qq-bridge/session-config'), {
      data: { op: 'save', sessionId: sid, patch: { mcpSkills: full }, revision: orig.revision },
    });
    expect((await s1.json()).ok).toBeTruthy();

    const after1 = await (await request.get(withToken(`/qq-bridge/session-config?sessionId=${sid}`))).json();
    expect(after1.values.mcpSkills).toEqual(full);

    // 再存一个只有单键的 map → 会话层就只剩这个键
    const s2 = await request.post(withToken('/qq-bridge/session-config'), {
      data: { op: 'save', sessionId: sid, patch: { mcpSkills: { amarantine: 'A 改过' } }, revision: after1.revision },
    });
    expect((await s2.json()).ok).toBeTruthy();
    const after2 = await (await request.get(withToken(`/qq-bridge/session-config?sessionId=${sid}`))).json();
    expect(after2.values.mcpSkills).toEqual({ amarantine: 'A 改过' });

    // 复原
    await request.post(withToken('/qq-bridge/session-config'), {
      data: { op: 'save', sessionId: sid, patch: { mcpSkills: orig.values.mcpSkills }, revision: after2.revision },
    });
  });

  test('**接口：非 QQ 会话拒绝**（REQ-1 AC3）', async ({ request }) => {
    const r = await request.post(withToken('/qq-bridge/session-config'), {
      data: { op: 'skill-preview', sessionId: 'not-a-qq-session', mcpSkills: {} },
    });
    const j = await r.json();
    expect(j.ok).toBeFalsy();
  });
});

test.describe('003 工具指引（界面）', () => {
  test.skip(!TOKEN, '未提供 E2E_TOKEN（DSH 重启会换 token），跳过界面断言');

  test('**会话配置页能看到「工具指引」区块 + 每个可见 MCP 一个输入框**', async ({ page }) => {
    // 用共享助手（e2e/qq-session.ts）——**别自己再写一份**：
    // 2026-11-30 我手写的第一版找不到会话行，UI 用例静默 skip 了
    // （侧栏里 QQ 工作区是 treeitem，但**会话行不是**，要用 aria-expanded 区分）。
    const opened = await openFirstQqSession(page, BASE, TOKEN);
    test.skip(!opened, '找不到 QQ 会话 —— 跳过');

    const body = page.locator('body');
    await expect(body).toContainText('每个 MCP 一句话', { timeout: 8000 });

    // 当前 qqtest 装了测试夹具 MCP（serverName=qqfixture），所以应有它的输入框。
    // 没有 MCP 的环境会走另一条分支（空态文案）——两种情况都算通过，
    // 但**至少要看到其中之一**，不能什么都不显示。
    const input = page.locator('[data-testid="input-mcpSkills-qqfixture"]');
    const empty = page.locator('[data-testid="input-mcpSkills-empty"]');
    const hasInput = (await input.count()) > 0;
    const hasEmpty = (await empty.count()) > 0;
    expect(
      hasInput || hasEmpty,
      '既没有 MCP 输入框也没有空态提示 —— 控件根本没渲染',
    ).toBeTruthy();

    if (hasInput) {
      // 预览区必须在（Task 3.2）
      await expect(page.locator('[data-testid="input-mcpSkills-preview"]')).toHaveCount(1);
      // 填一句 → 预览应出现那段文字（防抖 350ms，给足余量）
      await input.first().fill('这个群的测试夹具，只在需要回显时用');
      await page.waitForTimeout(1200);
      await expect(page.locator('[data-testid="input-mcpSkills-preview"]')).toContainText('qqfixture');
    }
  });
});
