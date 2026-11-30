import { expect, test } from '@playwright/test';

/**
 * 004 Task 4.2 —— 记忆 recall 的诊断接口 E2E。
 *
 * ## 为什么这个 Spec 特别需要诊断接口
 *
 * recall 的触发条件是「被 @ / 被叫名 / 指定成员发言 / 私聊」——
 * **E2E 造不出这些事件**，真机验证又要等白名单群刚好有人说话。
 * 所以核心验证放在 `GET /qq-bridge/recall` 和 `POST /qq-bridge/recall {op:'probe'}`：
 * 前者回答「此刻会不会查、为什么不会」，后者直接跑一遍真实链路。
 *
 * ## 前置
 *
 * - qqtest 在跑，`E2E_BASE_URL` / `E2E_TOKEN` 指向它
 * - qqtest 装了真实记忆 MCP（`amarantine`）——否则 probe 那条会退化成「没有工具」而非失败
 */

const TOKEN = process.env.E2E_TOKEN ?? '';
const BASE = process.env.E2E_BASE_URL ?? 'http://127.0.0.1:50394';

function withToken(path: string): string {
  const u = new URL(path, BASE.endsWith('/') ? BASE : BASE + '/');
  if (TOKEN) u.searchParams.set('token', TOKEN);
  return u.toString();
}

/** 找第一个配了群的 QQ 会话 id（接口层用，不需要浏览器） */
async function firstQqSessionId(request: import('@playwright/test').APIRequestContext): Promise<string> {
  // ⚠️ 用 /status 不是 /health —— health 里没有 accounts（2026-11-30 踩过）
  const r = await request.get(withToken('/qq-bridge/status'));
  expect(r.ok()).toBeTruthy();
  const j = await r.json();
  const accounts: Array<{ qq?: string; groups?: string[]; sessionPrefix?: string }> = j.accounts ?? [];
  for (const a of accounts) {
    for (const g of a.groups ?? []) {
      return `${a.sessionPrefix || 'qqb-'}${a.qq}-g-${g}`;
    }
  }
  test.skip(true, '当前没有配置任何群 —— 跳过接口断言');
  return '';
}

/** 7 个真实唤醒原因（与 src/wake.js 的 evaluateWake 返回一致） */
const REAL_REASONS = ['private', 'atMention', 'nameMention', 'speaker', 'question', 'anyMessage', 'probability'];

test.describe('004 记忆 recall 诊断', () => {
  test('**GET 返回完整状态**', async ({ request }) => {
    const sid = await firstQqSessionId(request);
    const r = await request.get(withToken(`/qq-bridge/recall?sessionId=${sid}`));
    expect(r.ok()).toBeTruthy();
    const j = await r.json();
    expect(j.ok).toBeTruthy();
    expect(j.isQq).toBeTruthy();

    // 三个开关的当前值
    expect(typeof j.enabled.private).toBe('boolean');
    expect(typeof j.enabled.address).toBe('boolean');
    expect(typeof j.enabled.initiative).toBe('boolean');

    // 判定结果 + 判据（009 的规矩：跳过必须能回答「为什么」）
    expect(typeof j.wouldRecall).toBe('boolean');
    expect(typeof j.reason).toBe('string');
    expect(j.reason.length).toBeGreaterThan(0);

    // 上次查询状态
    expect(typeof j.lastRecallAt).toBe('number');
    expect(Array.isArray(j.memoryTools)).toBeTruthy();
  });

  test('**byReason 一次列全 7 个原因**（排查「改了开关怎么还不查」）', async ({ request }) => {
    const sid = await firstQqSessionId(request);
    const j = await (await request.get(withToken(`/qq-bridge/recall?sessionId=${sid}`))).json();
    expect(Object.keys(j.byReason).sort()).toEqual([...REAL_REASONS].sort());
    for (const r of REAL_REASONS) {
      expect(typeof j.byReason[r].recall, r).toBe('boolean');
      expect(typeof j.byReason[r].reason, r).toBe('string');
    }
    // `mustReply` / `poke` 不存在，绝不能出现
    expect(j.byReason.mustReply).toBeUndefined();
    expect(j.byReason.poke).toBeUndefined();
  });

  test('**switch 语义正确**：主动插话默认关，其余默认开', async ({ request }) => {
    const sid = await firstQqSessionId(request);
    const j = await (await request.get(withToken(`/qq-bridge/recall?sessionId=${sid}`))).json();
    // enabled 反映配置；byReason 反映「按这个配置，该原因会不会查」
    expect(j.enabled.initiative).toBe(false);
    expect(j.byReason.probability.recall).toBe(false);
    expect(j.byReason.question.recall).toBe(false);
    // 被点名/私聊默认查
    expect(j.byReason.atMention.recall).toBe(true);
    expect(j.byReason.private.recall).toBe(true);
  });

  test('**非 QQ 会话拒绝**（REQ-1 AC3 的同款护栏）', async ({ request }) => {
    const j = await (await request.get(withToken('/qq-bridge/recall?sessionId=not-a-qq-session'))).json();
    expect(j.ok).toBeFalsy();
  });

  test('缺 sessionId 时报错而不是崩', async ({ request }) => {
    const j = await (await request.get(withToken('/qq-bridge/recall'))).json();
    expect(j.ok).toBeFalsy();
    expect(String(j.error)).toContain('sessionId');
  });

  test('**probe 真的跑通一次 recall**（端到端，不是 mock）', async ({ request }) => {
    const sid = await firstQqSessionId(request);
    const j = await (
      await request.post(withToken('/qq-bridge/recall'), {
        data: { op: 'probe', sessionId: sid, query: '主人喜欢什么' },
      })
    ).json();
    expect(j.ok).toBeTruthy();

    if ((j.memoryTools ?? []).length === 0) {
      // 没有记忆 MCP 的环境：应当明确说明「什么都没查」，而不是假装成功
      expect(String(j.note)).toContain('没有可用的记忆类');
      return;
    }

    // 有记忆 MCP ⇒ 真的查到东西了
    expect(j.tookMs).toBeGreaterThan(0);
    expect(j.attempts.length).toBeGreaterThan(0);
    expect(typeof j.query).toBe('string');
    // 命中时必须有头尾标记（注入的是「资料」不是「指令」）
    if (j.block) {
      expect(j.block).toContain('【相关记忆');
      expect(j.block).toContain('【相关记忆结束】');
      // 只有 summary，绝不能带 raw_quotes / trace（那是 4.5~24KB 的体积来源）
      expect(j.block).not.toContain('raw_quote_ids');
      expect(j.block).not.toContain('empty_reason');
      // 长度闸
      expect([...j.block].length).toBeLessThanOrEqual(400);
    }
  });

  test('probe 缺 query → 报错，不瞎查', async ({ request }) => {
    const sid = await firstQqSessionId(request);
    const j = await (
      await request.post(withToken('/qq-bridge/recall'), { data: { op: 'probe', sessionId: sid } })
    ).json();
    expect(j.ok).toBeFalsy();
    expect(String(j.error)).toContain('query');
  });

  test('未知 op → 报错并列出支持的操作', async ({ request }) => {
    const sid = await firstQqSessionId(request);
    const j = await (
      await request.post(withToken('/qq-bridge/recall'), { data: { op: 'nonsense', sessionId: sid } })
    ).json();
    expect(j.ok).toBeFalsy();
    expect(String(j.error)).toContain('status');
  });
});
