// 故障上报与紧急联络（008）的单测。
// 跑法：node test/faults.test.mjs
import assert from 'node:assert';
import { FaultReporter } from '../src/faults.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}
async function ta(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const tick = () => new Promise((r) => setTimeout(r, 20));

function make(opts = {}) {
  const sent = [];
  const logs = [];
  const reporter = new FaultReporter({
    transport: {
      connected: opts.connected ?? true,
      sendText: async (scope, target, text) => {
        sent.push({ scope, target, text });
      },
    },
    log: (x) => logs.push(x),
    contactQQ: opts.contactQQ ?? '505456846',
    cooldownMs: opts.cooldownMs ?? 0,
    notifyKinds: opts.notifyKinds,
  });
  return { reporter, sent, logs };
}

console.log('=== 上报与通知 ===');

await ta('llm 故障会通知紧急联络人', async () => {
  const { reporter, sent } = make();
  reporter.report('llm', '超时 90s');
  await tick();
  assert.strictEqual(sent.length, 1, `期望发 1 条，实际 ${sent.length}`);
  assert.strictEqual(sent[0].scope, 'private');
  assert.strictEqual(sent[0].target, '505456846');
  assert.ok(sent[0].text.includes('LLM 调用 故障'), '消息里要有故障名');
});

await ta('snowluma 故障不通知（通道本身断了）', async () => {
  const { reporter, sent } = make();
  reporter.report('snowluma', 'WS 断开');
  await tick();
  assert.strictEqual(sent.length, 0, 'snowluma 断线发不出去，不该尝试');
});

await ta('memory 故障不通知（静默降级）', async () => {
  const { reporter, sent } = make();
  reporter.report('memory', 'amarantine 不可用');
  await tick();
  assert.strictEqual(sent.length, 0);
});

await ta('db / embedding 故障会通知', async () => {
  const { reporter, sent } = make();
  reporter.report('db', 'SQLITE_CORRUPT');
  reporter.report('embedding', '连接超时');
  await tick();
  assert.strictEqual(sent.length, 2);
});

console.log('\n=== 防刷屏 ===');

await ta('同类故障连续报两次 → 只通知一次（从 ok 变 down 才通知）', async () => {
  const { reporter, sent } = make();
  reporter.report('llm', '第一次');
  reporter.report('llm', '第二次');
  reporter.report('llm', '第三次');
  await tick();
  assert.strictEqual(sent.length, 1, `期望 1 条，实际 ${sent.length}`);
});

await ta('cooldown 内恢复后再次故障 → 被节流', async () => {
  const { reporter, sent } = make({ cooldownMs: 5000 });
  reporter.report('llm', '第一次');
  await tick();
  reporter.recover('llm');
  await tick();
  reporter.report('llm', '第二次');
  await tick();
  // 第二次故障在 cooldown 内，通知被节流
  assert.strictEqual(sent.length, 2, `期望 2 条（故障+恢复），实际 ${sent.length}`);
});

console.log('\n=== 恢复 ===');

await ta('恢复会发通知', async () => {
  const { reporter, sent } = make();
  reporter.report('llm', '挂了');
  await tick();
  reporter.recover('llm');
  await tick();
  assert.strictEqual(sent.length, 2);
  assert.ok(sent[1].text.includes('已恢复'), '第二条应该是恢复通知');
});

await ta('没故障时 recover 不发通知', async () => {
  const { reporter, sent } = make();
  reporter.recover('llm');
  await tick();
  assert.strictEqual(sent.length, 0);
});

console.log('\n=== 边界 ===');

await ta('没配联络人 → 不发送但记录状态', async () => {
  const { reporter, sent, logs } = make({ contactQQ: '' });
  reporter.report('llm', 'x');
  await tick();
  assert.strictEqual(sent.length, 0);
  assert.ok(logs.some((l) => l.includes('未配置紧急联络人')), '应该有跳过日志');
  assert.strictEqual(reporter.snapshot().states.llm.status, 'down');
});

await ta('通道不可用 → 不发送但记录', async () => {
  const { reporter, sent } = make({ connected: false });
  reporter.report('llm', 'x');
  await tick();
  assert.strictEqual(sent.length, 0);
  assert.strictEqual(reporter.snapshot().states.llm.status, 'down');
});

await ta('通知失败不影响状态记录', async () => {
  const logs = [];
  const reporter = new FaultReporter({
    transport: { connected: true, sendText: async () => { throw new Error('发送失败'); } },
    log: (x) => logs.push(x),
    contactQQ: '505456846',
    cooldownMs: 0,
  });
  reporter.report('llm', 'x');
  await tick();
  assert.strictEqual(reporter.snapshot().states.llm.status, 'down');
  assert.ok(logs.some((l) => l.includes('通知失败')));
});

console.log('\n=== 快照 ===');

t('快照包含状态与历史', () => {
  const { reporter } = make();
  reporter.report('llm', 'a');
  reporter.report('db', 'b');
  const s = reporter.snapshot();
  assert.strictEqual(s.states.llm.status, 'down');
  assert.strictEqual(s.states.db.status, 'down');
  assert.ok(Array.isArray(s.history));
  assert.ok(s.history.length >= 2);
});

t('历史最多留 10 条', () => {
  const { reporter } = make();
  for (let i = 0; i < 20; i++) reporter.report(i % 2 ? 'llm' : 'db', `第${i}次`);
  assert.ok(reporter.snapshot().history.length <= 10, `实际 ${reporter.snapshot().history.length}`);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
