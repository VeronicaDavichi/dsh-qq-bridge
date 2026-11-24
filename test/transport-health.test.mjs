// Transport 健康检查的单测（重点：online 与 good 是两件事）。
// 跑法：node test/transport-health.test.mjs
import assert from 'node:assert';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

// 只测 getStatus 的解析逻辑，不真连 WS
const { SnowLumaTransport } = await import('../src/transport/snowluma.js');

function makeTransport(statusResponse) {
  const tr = new SnowLumaTransport({ httpUrl: 'http://x', accessToken: 't' }, () => {});
  tr._call = async () => statusResponse;
  return tr;
}

console.log('=== getStatus 解析 ===');

await t('online+good 都 true', async () => {
  const tr = makeTransport({ data: { online: true, good: true } });
  assert.deepStrictEqual(await tr.getStatus(), { online: true, good: true });
});

await t('online 但 good=false（实战踩到的情形）', async () => {
  const tr = makeTransport({ data: { online: true, good: false } });
  assert.deepStrictEqual(await tr.getStatus(), { online: true, good: false });
});

await t('good 缺失 → 视为 false（保守）', async () => {
  const tr = makeTransport({ data: { online: true } });
  const st = await tr.getStatus();
  assert.strictEqual(st.good, false, '没明确说 good 就当不好');
});

await t('调用失败返回 null', async () => {
  const tr = makeTransport(null);
  tr._call = async () => { throw new Error('连不上'); };
  assert.strictEqual(await tr.getStatus(), null);
});

console.log('\n=== 健康轮询 ===');

await t('未连接时不查状态（避免无谓请求）', async () => {
  const tr = makeTransport({ data: { online: true, good: true } });
  let called = 0;
  tr._call = async () => { called++; return { data: { online: true, good: true } }; };
  tr.ws = null; // 未连接
  tr.startHealthMonitor(10);
  await new Promise((r) => setTimeout(r, 40));
  tr.stopHealthMonitor();
  assert.strictEqual(called, 0, `未连接时不该查状态，实际查了 ${called} 次`);
});

await t('连接后 good=false 会上报', async () => {
  const tr = makeTransport({ data: { online: true, good: false } });
  const events = [];
  tr.onStatus((e) => events.push(e));
  tr.ws = { readyState: 1 };
  tr.startHealthMonitor(10);
  await new Promise((r) => setTimeout(r, 45));
  tr.stopHealthMonitor();
  assert.ok(events.length > 0, '应该有状态事件');
  assert.ok(events.every((e) => e.good === false), 'good 应该是 false');
  assert.ok(events.every((e) => e.reason === 'account-not-good'));
});

await t('stopHealthMonitor 后不再查', async () => {
  const tr = makeTransport({ data: { online: true, good: true } });
  let called = 0;
  tr._call = async () => { called++; return { data: { online: true, good: true } }; };
  tr.ws = { readyState: 1 };
  tr.startHealthMonitor(10);
  await new Promise((r) => setTimeout(r, 30));
  tr.stopHealthMonitor();
  const n = called;
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(called, n, '停止后不该继续查');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
