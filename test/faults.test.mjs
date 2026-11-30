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

await ta('db / preset 故障会通知（这两个在默认范围内）', async () => {
  const { reporter, sent } = make();
  reporter.report('db', 'SQLITE_CORRUPT');
  reporter.report('preset', '激活失败');
  await tick();
  assert.strictEqual(sent.length, 2);
});

await ta('embedding 默认不通知，但显式开启后会通知', async () => {
  // 当前 DSH 没有向量服务，embedding 没有产生点，所以不在默认范围里。
  // 但机制是支持的 —— 未来接上向量时，用户把它加进 notify 就能用。
  const off = make();
  off.reporter.report('embedding', '连接超时');
  await tick();
  assert.strictEqual(off.sent.length, 0, '默认不该通知');

  const on = make({ notifyKinds: ['llm', 'db', 'preset', 'embedding'] });
  on.reporter.report('embedding', '连接超时');
  await tick();
  assert.strictEqual(on.sent.length, 1, '显式开启后应该通知');
});

console.log('\n=== 通知范围可配（008 REQ-1 / Task 2.1）===');

await ta('**空数组 = 一类都不通知**（不是回退默认）', async () => {
  // 用户把三类全去掉，意思是「别烦我」。如果这里回退了默认值，
  // 用户配了「都别通知」却还是被骚扰 —— 那是最烦人的一种 bug。
  const { reporter, sent, logs } = make({ notifyKinds: [] });
  reporter.report('llm', '超时');
  reporter.report('db', '损坏');
  reporter.report('preset', '激活失败');
  await tick();
  assert.strictEqual(sent.length, 0, `空数组时不该发任何通知，实际发了 ${sent.length} 条`);
  assert.ok(logs.some((l) => l.includes('不在通知范围')), '应该有「不在通知范围」的日志');
});

await ta('**只配 db → llm 不发、db 发**', async () => {
  const { reporter, sent } = make({ notifyKinds: ['db'] });
  reporter.report('llm', '超时');
  await tick();
  assert.strictEqual(sent.length, 0, 'llm 不在范围，不该发');

  reporter.report('db', 'SQLITE_CORRUPT');
  await tick();
  assert.strictEqual(sent.length, 1, 'db 在范围里，应该发');
  assert.ok(sent[0].text.includes('数据库'), '内容要是数据库那条');
});

await ta('**不在范围时日志写明当前范围**（排查用）', async () => {
  const { reporter, logs } = make({ notifyKinds: ['db'] });
  reporter.report('llm', '超时');
  await tick();
  const hit = logs.find((l) => l.includes('不在通知范围'));
  assert.ok(hit, '缺日志');
  assert.ok(hit.includes('db'), `日志要带上当前范围，实际「${hit}」`);
});

await ta('范围全空时日志写「空」而不是空白', async () => {
  const { reporter, logs } = make({ notifyKinds: [] });
  reporter.report('db', '损坏');
  await tick();
  const hit = logs.find((l) => l.includes('不在通知范围'));
  assert.ok(hit && hit.includes('空'), `日志应写「空」，实际「${hit}」`);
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
