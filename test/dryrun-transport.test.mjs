// 演练模式（dryRun）的**根治性**测试 —— 2026-12-01 真事故的护栏。
//
// ## 事故
//
// 演练模式下机器人真的往 QQ 群发了 `🦟🦟🦟`。根因是「每个发送出口自己判 dryRun」，
// 而出口有四个、只在两个上判了。
//
// ## 根治思路
//
// 闸门从「各个 sendXxx」下移到 `_call` —— 它是**所有** OneBot 动作的唯一出口。
// 并且用**只读白名单**：默认拒绝，将来新增任何发送动作都自动被挡。
//
// ## 这组测试要证明什么
//
// ① dryRun 下发送动作**真的没有发出网络请求**（不是「伪造成功就算过」）
// ② 只读动作**照常放行**（否则演练时什么都查不了，验证就没意义）
// ③ **未知动作默认被挡**（这条最重要：将来新增动作时的保护）
// ④ 非 dryRun 时一切照常（别把正常模式也挡了）
//
// 跑法：node test/dryrun-transport.test.mjs
import assert from 'node:assert';
import { SnowLumaTransport, READ_ONLY_ACTIONS } from '../src/transport/snowluma.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/**
 * 造一个 transport，并**接管网络**：
 * 一旦真的发生 fetch，就把 URL 记进 `fetched` —— 这样能区分
 * 「被挡住了」和「发了但假装成功」。
 */
function mk({ dryRun, respond } = {}) {
  const fetched = [];
  const logs = [];
  const tr = new SnowLumaTransport(
    {
      wsUrl: 'ws://127.0.0.1:1',
      httpUrl: 'http://127.0.0.1:1',
      selfId: '1',
      dryRun,
      getHttpToken: async () => 'x',
      getWsToken: async () => 'x',
      wsConfigured: true,
    },
    (msg) => logs.push(String(msg)),
  );
  // 换掉 fetch：默认返回成功
  globalThis.fetch = async (url) => {
    fetched.push(String(url));
    const body = respond ? respond(String(url)) : { status: 'ok', retcode: 0, data: { message_id: 42 } };
    return {
      ok: true,
      json: async () => body,
    };
  };
  return { tr, fetched, logs };
}

const realFetch = globalThis.fetch;

console.log('=== dryRun 下：发送动作被挡住 ===');

await t('**`sendText` 真的没有发出网络请求**（这条是核心）', async () => {
  const { tr, fetched } = mk({ dryRun: true });
  await tr.sendText('group', '123', '这句不该出去');
  assert.deepStrictEqual(fetched, [], `竟然 fetch 了：${fetched.join(', ')}`);
});

await t('**`sendImage` 也发不出去**', async () => {
  const { tr, fetched } = mk({ dryRun: true });
  await tr.sendImage('group', '123', 'https://example.com/a.png');
  assert.deepStrictEqual(fetched, []);
});

await t('**任何未知动作默认被挡**（将来新增发送动作也漏不出去）', async () => {
  const { tr, fetched } = mk({ dryRun: true });
  // 故意用几个「明显会改线上状态」的动作名 —— 都不在白名单里
  await tr._call('set_group_ban', { group_id: '1', user_id: '2', duration: 60 });
  await tr._call('set_group_kick', { group_id: '1', user_id: '2' });
  await tr._call('delete_msg', { message_id: 1 });
  await tr._call('some_future_action_that_does_not_exist_yet', {});
  assert.deepStrictEqual(fetched, [], `这些动作漏出去了：${fetched.join(', ')}`);
});

await t('被挡的动作记进了 `blockedActions`（排查用）', async () => {
  const { tr } = mk({ dryRun: true });
  await tr.sendText('group', '1', 'x');
  assert.ok(tr.blockedActions.length >= 1);
  assert.strictEqual(tr.blockedActions[0].action, 'send_group_msg');
});

await t('被挡时**打日志**，且日志里点名动作', async () => {
  const { tr, logs } = mk({ dryRun: true });
  await tr.sendText('group', '1', 'x');
  const hit = logs.find((l) => l.includes('拦截') && l.includes('send_group_msg'));
  assert.ok(hit, `日志里没有拦截记录：${JSON.stringify(logs)}`);
});

await t('被挡时**返回成功而不是抛错**（否则流程半路崩，演练就废了）', async () => {
  const { tr } = mk({ dryRun: true });
  const r = await tr._call('send_group_msg', { group_id: 1, message: 'x' });
  assert.strictEqual(r.status, 'ok');
  assert.strictEqual(r.data.dryRun, true);
  assert.strictEqual(r.data.blocked, 'send_group_msg');
});

console.log('\n=== dryRun 下：只读动作照常放行 ===');

for (const action of ['get_login_info', 'get_group_info', 'get_group_msg_history', 'fetch_custom_face_detail']) {
  await t(`${action} 照常发出（演练也要能查东西）`, async () => {
    const { tr, fetched } = mk({ dryRun: true });
    await tr._call(action, {});
    assert.strictEqual(fetched.length, 1, `${action} 被误挡了`);
    assert.ok(fetched[0].endsWith('/' + action));
  });
}

await t('`getCustomFaces` 在 dryRun 下能用（表情库初始化不会坏）', async () => {
  const { tr, fetched } = mk({
    dryRun: true,
    respond: () => ({ status: 'ok', retcode: 0, data: [{ emoji_id: 'e1' }] }),
  });
  const r = await tr.getCustomFaces(100);
  assert.strictEqual(fetched.length, 1);
  assert.strictEqual(r.items.length, 1);
});

console.log('\n=== 白名单本身 ===');

await t('白名单里**没有**任何发送类动作（逐个点名）', () => {
  const forbidden = [
    'send_group_msg', 'send_private_msg', 'send_msg', 'send_group_forward_msg',
    'set_group_ban', 'set_group_whole_ban', 'set_group_kick', 'set_group_card',
    'delete_msg', 'set_msg_emoji_like', 'send_like',
    'add_custom_face', 'delete_custom_face',
  ];
  const leaked = forbidden.filter((a) => READ_ONLY_ACTIONS.has(a));
  assert.deepStrictEqual(leaked, [], `白名单里混进了会改状态的动作：${leaked.join(', ')}`);
});

await t('白名单非空（否则 dryRun 下什么都做不了）', () => {
  assert.ok(READ_ONLY_ACTIONS.size >= 8, `只有 ${READ_ONLY_ACTIONS.size} 个`);
});

console.log('\n=== 非 dryRun：一切照常 ===');

await t('**`dryRun=false` 时发送照常**（别把正常模式也挡了）', async () => {
  const { tr, fetched } = mk({ dryRun: false });
  await tr.sendText('group', '123', '正常发');
  assert.strictEqual(fetched.length, 1);
  assert.ok(fetched[0].endsWith('/send_group_msg'));
});

await t('**`dryRun` 缺省 = false**（不传就是真发，保持向后兼容）', async () => {
  const { tr, fetched } = mk({});
  assert.strictEqual(tr.dryRun, false);
  await tr.sendText('group', '1', 'x');
  assert.strictEqual(fetched.length, 1);
});

await t('只有**严格等于 true** 才进演练（`\'true\'` 字符串不算）', async () => {
  const tr = new SnowLumaTransport(
    { wsUrl: 'x', httpUrl: 'http://x', selfId: '1', dryRun: 'true' },
    () => {},
  );
  assert.strictEqual(tr.dryRun, false, '字符串 "true" 不该被当成演练模式（宁可多发也不误判为演练）');
});

globalThis.fetch = realFetch;
console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
