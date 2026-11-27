// transport.getGroupHistory 的测试（012 Phase 2）。
//
// 防的回归（全部来自 notes.md 0.1 的实测结论）：
//   ① 返回是 `data.messages[]`（对象里的数组），不是 `data` 直接是数组
//   ② `count` 上限 200（传 500 也只给 200，我们这边先夹紧）
//   ③ 群不存在/无消息 = `retcode:0 + 空数组`，**不报错**
//   ④ 这是可选的旁路操作 —— **永不抛**，失败返回 []
//
// 跑法：node test/transport-history.test.mjs
import assert from 'node:assert';
import { SnowLumaTransport } from '../src/transport/snowluma.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/**
 * 造一个只替换了 `_call` 的 transport。
 * @param {(action:string, params:object, timeoutMs:number) => any} impl
 */
function mk(impl) {
  const logs = [];
  const tr = new SnowLumaTransport({ httpUrl: 'http://x', wsUrl: 'ws://x' }, (m) => logs.push(String(m)));
  tr._httpToken = async () => 'tk';
  tr._call = async (action, params, timeoutMs) => impl(action, params, timeoutMs);
  return { tr, logs };
}

/** QQ 真实形状的一条（秒级 time、sender.card） */
const rawItem = (over = {}) => ({
  time: 1795652903,
  user_id: 505456846,
  message: [{ type: 'text', data: { text: '在吗' } }],
  sender: { nickname: 'Veronica', card: '群名片' },
  ...over,
});

console.log('=== 成功路径 ===');

await t('拿到 messages → 归一化（time 毫秒、name 用群名片）', async () => {
  const { tr } = mk(() => ({ status: 'ok', retcode: 0, data: { messages: [rawItem()] } }));
  const out = await tr.getGroupHistory(914841492, { count: 10 });
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].time, 1795652903 * 1000);
  assert.strictEqual(out[0].name, '群名片');
  assert.strictEqual(out[0].text, '在吗');
});

await t('多条保持顺序（升序 = 老 → 新）', async () => {
  const { tr } = mk(() => ({
    status: 'ok',
    retcode: 0,
    data: { messages: [rawItem({ time: 100 }), rawItem({ time: 200 }), rawItem({ time: 300 })] },
  }));
  const out = await tr.getGroupHistory(1, { count: 10 });
  assert.deepStrictEqual(out.map((x) => x.time), [100000, 200000, 300000]);
});

await t('没可读文本的条目被过滤（纯 at）', async () => {
  const { tr } = mk(() => ({
    status: 'ok',
    retcode: 0,
    data: { messages: [rawItem({ message: [{ type: 'at', data: { qq: '1' } }] }), rawItem()] },
  }));
  const out = await tr.getGroupHistory(1, { count: 10 });
  assert.strictEqual(out.length, 1, '纯 at 那一条该被 normalizeHistoryItem 丢掉');
});

await t('**用的是 get_group_msg_history，且参数是 {group_id,count}**', async () => {
  let seen = null;
  const { tr } = mk((action, params) => {
    seen = { action, params };
    return { status: 'ok', retcode: 0, data: { messages: [] } };
  });
  await tr.getGroupHistory('914841492', { count: 30 });
  assert.strictEqual(seen.action, 'get_group_msg_history');
  assert.deepStrictEqual(seen.params, { group_id: 914841492, count: 30 });
});

await t('**count 被夹到 1..200**（API 上限 200）', async () => {
  let got = null;
  const { tr } = mk((a, p) => {
    got = p.count;
    return { status: 'ok', retcode: 0, data: { messages: [] } };
  });
  await tr.getGroupHistory(1, { count: 500 });
  assert.strictEqual(got, 200);
  await tr.getGroupHistory(1, { count: 0 });
  assert.strictEqual(got, 1);
  await tr.getGroupHistory(1);
  assert.strictEqual(got, 50, '缺省 50');
});

console.log('\n=== 失败路径（全部返回 []，都不抛）===');

await t('**群不存在 = retcode:0 + 空数组 → 返回 []**，不报错', async () => {
  const { tr, logs } = mk(() => ({ status: 'ok', retcode: 0, data: { messages: [] } }));
  const out = await tr.getGroupHistory(999999999, { count: 5 });
  assert.deepStrictEqual(out, []);
  assert.strictEqual(logs.filter((l) => l.includes('拉历史失败')).length, 0, '这不是失败，不该记失败日志');
});

await t('**形状不对（data 直接是数组）→ 返回 [] 并记日志**', async () => {
  const { tr, logs } = mk(() => ({ status: 'ok', retcode: 0, data: [rawItem()] }));
  const out = await tr.getGroupHistory(1, { count: 5 });
  assert.deepStrictEqual(out, []);
  assert.ok(logs.some((l) => l.includes('没有 data.messages 数组')), `日志: ${logs.join(' | ')}`);
});

await t('**超时 / 抛错 → 返回 [] 并记日志，不抛**', async () => {
  const { tr, logs } = mk(() => {
    throw new Error('get_group_msg_history HTTP 401');
  });
  const out = await tr.getGroupHistory(1, { count: 5 });
  assert.deepStrictEqual(out, []);
  assert.ok(logs.some((l) => l.includes('拉历史失败') && l.includes('401')));
});

await t('**默认超时 2000ms 真的传给了 _call**（旁路操作慢不起）', async () => {
  let timeout = null;
  const { tr } = mk((a, p, ms) => {
    timeout = ms;
    return { status: 'ok', retcode: 0, data: { messages: [] } };
  });
  await tr.getGroupHistory(1, { count: 5 });
  assert.strictEqual(timeout, 2000);
  await tr.getGroupHistory(1, { count: 5, timeoutMs: 800 });
  assert.strictEqual(timeout, 800);
});

await t('空 groupId → 直接返回 []，不发请求', async () => {
  let called = false;
  const { tr } = mk(() => {
    called = true;
    return { status: 'ok', retcode: 0, data: { messages: [] } };
  });
  assert.deepStrictEqual(await tr.getGroupHistory(''), []);
  assert.deepStrictEqual(await tr.getGroupHistory(null), []);
  assert.strictEqual(called, false);
});

await t('messages 里混入 null/垃圾项不崩', async () => {
  const { tr } = mk(() => ({ status: 'ok', retcode: 0, data: { messages: [null, 'x', 42, rawItem()] } }));
  const out = await tr.getGroupHistory(1, { count: 5 });
  assert.strictEqual(out.length, 1);
});

await t('data 缺失 / 整个返回 null 不崩', async () => {
  for (const bad of [null, undefined, {}, { data: null }]) {
    const { tr } = mk(() => bad);
    assert.deepStrictEqual(await tr.getGroupHistory(1, { count: 5 }), []);
  }
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
