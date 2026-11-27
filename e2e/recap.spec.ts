import { expect, test, type Page } from '@playwright/test';
import { openFirstQqSession } from './qq-session';

/**
 * 012 群聊气氛快照 —— E2E。
 *
 * 重点：
 *   - **rewind 钩子的两道防护**（生产不开放）—— 这是最容易被改坏的地方
 *   - 诊断接口的字段完整性（`eligible` / `reason` / `willInject` / `last`）
 *   - 非 QQ 会话一律拒绝
 *   - 002 配置页自动出现「回顾」组 5 个字段（schema 驱动的回报）
 *
 * 刻意不做的事：
 *   - **不真的等 30 分钟休眠**（等不起），靠 `op=rewind` 回拨内存时间
 *   - **不真跑 LLM 总结**（会花钱、且需要群里有人说话），
 *     那一段由 `test/recap-runner.test.mjs`（15 条）和真机日志覆盖
 */

const TOKEN = process.env.E2E_TOKEN ?? '';
const BASE = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:50394';

function withToken(path: string): string {
  const u = new URL(path, BASE.endsWith('/') ? BASE : BASE + '/');
  if (TOKEN) u.searchParams.set('token', TOKEN);
  return u.toString();
}

test.describe('012 群聊气氛快照', () => {
  test.skip(!TOKEN, '未提供 E2E_TOKEN（DSH 重启会换 token）');

  test('token 有效（否则界面断言会假绿）', async ({ page }) => {
    const resp = await page.goto(withToken('/'), { waitUntil: 'domcontentloaded' });
    expect(resp?.status(), 'token 过期了，去启动日志里抄 `dsh web: ...?token=`').not.toBe(401);
    const text = await page.evaluate(() => document.body.innerText || '');
    expect(text).not.toContain('authentication required');
  });

  test('接口层：诊断接口返回完整字段', async ({ request }) => {
    // 先用 QQ 工作区的第一个会话拿一个真实 sessionId
    const sid = await findQqSessionId(request);
    test.skip(!sid, '侧栏里没有 QQ 会话（先让机器人在群里收一条消息）');

    const res = await request.get(withToken(`/qq-bridge/recap?sessionId=${encodeURIComponent(sid!)}`));
    expect(res.status()).toBe(200);
    const j = (await res.json()) as Record<string, unknown>;

    expect(j.ok).toBe(true);
    expect(j.isQq).toBe(true);
    expect(j.sessionId).toBe(sid);

    // REQ-5 的 5 个配置项都要报出来（值可能来自三层继承）
    const cfg = j.config as Record<string, number>;
    expect(typeof cfg.maxCount).toBe('number');
    expect(typeof cfg.maxAgeMinutes).toBe('number');
    expect(typeof cfg.maxTokens).toBe('number');
    expect(typeof j.sleepMinutes).toBe('number');

    // REQ-6：reason 是带具体值的人话（不是空串）
    expect(typeof j.reason).toBe('string');
    expect(String(j.reason).length).toBeGreaterThan(0);

    // eligible / willInject 必须是布尔或 null（不许是 undefined）
    expect(['boolean', 'object']).toContain(typeof j.eligible);
    expect([true, false, null]).toContain(j.willInject);

    // last 允许是 null（还没跑过）或有形状
    if (j.last !== null) {
      const last = j.last as Record<string, unknown>;
      expect(typeof last.ok).toBe('boolean');
      expect(typeof last.tookMs).toBe('number');
    }
  });

  test('接口层：非 QQ 会话被拒', async ({ request }) => {
    const res = await request.get(withToken('/qq-bridge/recap?sessionId=session-00000000-0000-0000-0000-000000000000'));
    expect(res.status()).toBe(200);
    const j = (await res.json()) as Record<string, unknown>;
    expect(j.ok).toBe(false);
    expect(j.isQq).toBe(false);
    expect(String(j.error)).toContain('QQ');
  });

  test('接口层：缺 sessionId 时明确报错（不是静默空对象）', async ({ request }) => {
    const res = await request.get(withToken('/qq-bridge/recap'));
    const j = (await res.json()) as Record<string, unknown>;
    expect(j.ok).toBe(false);
    expect(String(j.error)).toContain('sessionId');
  });

  test('**接口层：rewind 钩子的防护**（没开 debugForce 时必须被拒）', async ({ request }) => {
    const sid = await findQqSessionId(request);
    test.skip(!sid, '侧栏里没有 QQ 会话');

    // 当前配置如果 dryRun=false 且没开 debugForce，就必须被拒。
    // 这是**生产安全**的关键断言：不能让这个钩子在任何情况下随手可用。
    const before = (await (await request.get(withToken(`/qq-bridge/recap?sessionId=${encodeURIComponent(sid!)}`))).json()) as {
      config?: unknown;
    };
    expect(before.config).toBeTruthy();

    const cur = (await (await request.get(withToken('/qq-bridge/config'))).json()) as {
      values?: { accounts?: Array<{ dryRun?: boolean }> };
    };
    const allDryRun = (cur.values?.accounts ?? []).every((a) => a?.dryRun === true);

    const res = await request.post(withToken('/qq-bridge/recap'), {
      data: { op: 'rewind', sessionId: sid, minutes: 90 },
    });
    const j = (await res.json()) as Record<string, unknown>;

    if (allDryRun) {
      // dryRun 全开时允许（这是测试环境）
      expect([true, false]).toContain(j.ok);
    } else {
      // ⚠️ **非 dryRun 时必须拒绝** —— 这条断言防止有人不小心把钩子放出去
      expect(j.ok).toBe(false);
      expect(String(j.error)).toContain('未启用');
      expect(String(j.error)).toContain('dryRun');
    }
  });

  test('UI：002 配置页有「回顾」组，5 个字段都在', async ({ page }) => {
    const ok = await openFirstQqSession(page, BASE, TOKEN);
    test.skip(!ok, '侧栏里没有任何 QQ 会话（先让机器人在群里收一条消息）');

    // 回顾组由 schema 驱动自动出现
    const group = page.locator('[data-testid="session-config-group-回顾"]');
    await expect(group).toBeVisible();

    // 5 个字段逐个确认存在（缺一个就说明 SESSION_FIELDS 或 FIELD_GROUPS 被改坏了）
    for (const key of [
      'recapEnabled',
      'recapSleepMinutes',
      'recapMaxCount',
      'recapMaxAgeMinutes',
      'recapMaxTokens',
    ]) {
      await expect(page.locator(`[data-testid="session-config-field-${key}"]`)).toBeVisible();
      // 每个字段都要有来源标注（002 的契约）
      await expect(page.locator(`[data-testid="session-config-source-${key}"]`)).toBeVisible();
    }

    // 休眠阈值的默认值必须是 30（主人明确要求）
    const sleepInput = page.locator('[data-testid="input-recapSleepMinutes"]');
    await expect(sleepInput).toHaveValue('30');
  });

  test('UI：回顾字段的范围被夹在合法区间（改不坏）', async ({ page }) => {
    const ok = await openFirstQqSession(page, BASE, TOKEN);
    test.skip(!ok, '侧栏里没有任何 QQ 会话');

    // 后端 schema 里的 min/max 必须和 recap.js 的 CLAMPS 一致：
    // 休眠 30–240、条数 5–200、时间 10–360、token 60–400
    const bounds = await page.evaluate(() => {
      const pick = (key: string) => {
        const el = document.querySelector(`[data-testid="input-${key}"]`) as HTMLInputElement | null;
        return el ? { min: el.getAttribute('min'), max: el.getAttribute('max') } : null;
      };
      return {
        sleep: pick('recapSleepMinutes'),
        count: pick('recapMaxCount'),
        age: pick('recapMaxAgeMinutes'),
        tokens: pick('recapMaxTokens'),
      };
    });

    expect(bounds.sleep).toEqual({ min: '30', max: '240' });
    expect(bounds.count).toEqual({ min: '5', max: '200' });
    expect(bounds.age).toEqual({ min: '10', max: '360' });
    expect(bounds.tokens).toEqual({ min: '60', max: '400' });
  });
});

/**
 * 从侧栏里捞一个真实的 QQ sessionId。
 *
 * 走 UI 太慢（要展开工作区、点会话、切视图），这里直接读 `/qq-bridge/status`
 * 拿 sessionPrefix，再拼出「该账号的群会话」—— 但那只在知道群号时才行。
 * 所以退一步：用 `/qq-bridge/diag-workspace` 列出 registry 里的 sessionIds，
 * 挑第一个符合 QQ 前缀的。
 */
async function findQqSessionId(
  request: { get: (url: string) => Promise<{ json: () => Promise<unknown> }> },
): Promise<string | null> {
  try {
    const st = (await (await request.get(withToken('/qq-bridge/status'))).json()) as {
      accounts?: Array<{ sessionPrefix?: string }>;
    };
    const prefixes = (st.accounts ?? [])
      .map((a) => String(a.sessionPrefix ?? '').trim())
      .filter(Boolean);
    if (prefixes.length === 0) return null;

    const ws = (await (await request.get(withToken('/qq-bridge/diag-workspace'))).json()) as {
      workspaces?: Array<{ title?: string; sessions?: string[] }>;
    };
    for (const w of ws.workspaces ?? []) {
      if (!String(w.title ?? '').startsWith('QQ:')) continue;
      for (const sid of w.sessions ?? []) {
        if (prefixes.some((p) => sid.startsWith(p))) return sid;
      }
    }
    return null;
  } catch {
    return null;
  }
}
