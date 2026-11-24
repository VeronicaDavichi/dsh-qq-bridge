// 上下文压缩（001 机制 4）的单测。
// 跑法：node test/compact.test.mjs
import assert from 'node:assert';
import {
  readUsage, collectHiddenNodes, replaceWithSummary, ruleSummary, maybeCompact,
} from '../src/compact.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/** 造一个可控的 session mock */
function mockSession({ window = 1000, used = 0, nodes = [] } = {}) {
  const events = [];
  const appended = [];
  const seqOf = new Map();

  for (const n of nodes) {
    events.push({ type: 'user/message', seq: n.seq, data: { id: n.id, content: n.content ?? [] } });
    seqOf.set(n.seq, events[events.length - 1]);
  }
  if (used > 0) {
    events.push({
      type: 'assistant/message',
      seq: 9000,
      data: { usage: { inputTokens: 0, cacheReadTokens: used, outputTokens: 10 } },
    });
  }

  return {
    appended,
    requestContext: () => ({ contextWindow: window }),
    snapshotEvents: () => events,
    surface: { nodes: nodes.map((n) => n.seq) },
    eventAt: (seq) => seqOf.get(seq),
    append(type, data, opts) {
      appended.push({ type, data, opts });
      return { seq: 9999 };
    },
  };
}

const textNode = (seq, chars, id = `qq-hidden-${seq}`) => ({
  seq,
  id,
  content: [{ type: 'text', text: 'x'.repeat(chars) }],
});

console.log('=== readUsage ===');

t('没有 assistant/message → null', () => {
  assert.strictEqual(readUsage(mockSession({ used: 0 })), null);
});

t('没有 contextWindow → null', () => {
  const s = mockSession({ window: 0, used: 100 });
  assert.strictEqual(readUsage(s), null);
});

t('正常读取 used 与 window', () => {
  const r = readUsage(mockSession({ window: 100000, used: 4200 }));
  assert.deepStrictEqual(r, { used: 4200, window: 100000 });
});

t('取最后一次 assistant 的 usage', () => {
  const s = mockSession({ window: 100000, used: 100 });
  s.snapshotEvents = () => [
    { type: 'assistant/message', seq: 1, data: { usage: { inputTokens: 0, cacheReadTokens: 111 } } },
    { type: 'assistant/message', seq: 2, data: { usage: { inputTokens: 0, cacheReadTokens: 222 } } },
  ];
  assert.strictEqual(readUsage(s).used, 222);
});

console.log('\n=== collectHiddenNodes ===');

t('只收 qq-hidden- 前缀的 user 节点', () => {
  const s = mockSession({
    nodes: [
      { seq: 1, id: 'qq-hidden-1', content: [{ type: 'text', text: 'a' }] },
      { seq: 2, id: 'user-real', content: [{ type: 'text', text: 'b' }] },
      { seq: 3, id: 'qq-hidden-3', content: [{ type: 'text', text: 'c' }] },
    ],
  });
  const nodes = collectHiddenNodes(s);
  assert.strictEqual(nodes.length, 2);
  assert.deepStrictEqual(nodes.map((n) => n.seq), [1, 3]);
});

t('统计字符数', () => {
  const s = mockSession({ nodes: [textNode(1, 50)] });
  assert.strictEqual(collectHiddenNodes(s)[0].chars, 50);
});

t('空 session 返回空数组', () => {
  assert.deepStrictEqual(collectHiddenNodes(mockSession()), []);
});

console.log('\n=== replaceWithSummary ===');

t('生成合法的 replace 事件', () => {
  const s = mockSession({ nodes: [textNode(1, 10)] });
  replaceWithSummary(s, 1, '（已压缩）');
  assert.strictEqual(s.appended.length, 1);
  const a = s.appended[0];
  assert.strictEqual(a.type, 'user/message');
  assert.deepStrictEqual(a.opts.surfaceOp, { op: 'replace', startSeq: 1, endSeq: 1 });
  assert.deepStrictEqual(a.opts.sourceEventSeqs, [1]);
  assert.strictEqual(a.data.content[0].text, '（已压缩）');
});

console.log('\n=== ruleSummary ===');

t('带片段', () => {
  const s = ruleSummary(3, '王五：空调坏了');
  assert.ok(s.includes('3'));
  assert.ok(s.includes('空调坏了'));
});

t('不带片段', () => {
  assert.ok(ruleSummary(5, '').includes('5'));
});

t('0 条', () => {
  assert.ok(ruleSummary(0, '').includes('更早'));
});

console.log('\n=== maybeCompact ===');

t('没到阈值 → 不压', () => {
  const s = mockSession({ window: 1000, used: 500, nodes: [textNode(1, 100)] });
  assert.strictEqual(maybeCompact(s, { thresholdRatio: 0.75 }), null);
  assert.strictEqual(s.appended.length, 0);
});

t('超过阈值 → 开始压', () => {
  const s = mockSession({
    window: 1000, used: 800,
    nodes: [textNode(1, 400), textNode(2, 400), textNode(3, 400)],
  });
  const r = maybeCompact(s, { thresholdRatio: 0.75, targetRatio: 0.3, tokensPerChar: 1 });
  assert.ok(r, '应该触发');
  assert.ok(r.compressed > 0, '应该压了至少一条');
  assert.ok(s.appended.length > 0);
});

t('至少保留一条最新节点不压', () => {
  const s = mockSession({
    window: 1000, used: 900,
    nodes: [textNode(1, 100), textNode(2, 100)],
  });
  const r = maybeCompact(s, { thresholdRatio: 0.5, targetRatio: 0.3, tokensPerChar: 100 });
  // 两条节点，最多压 1 条
  assert.ok(s.appended.length <= 1, `压了 ${s.appended.length} 条，应 ≤1`);
});

t('只有一个可压节点 → 跳过', () => {
  const s = mockSession({ window: 1000, used: 900, nodes: [textNode(1, 100)] });
  assert.strictEqual(maybeCompact(s, { thresholdRatio: 0.75 }), null);
  assert.strictEqual(s.appended.length, 0);
});

t('thresholdTokensOverride 生效（测试用绝对阈值）', () => {
  const s = mockSession({
    window: 1000000, used: 5000,
    nodes: [textNode(1, 2000), textNode(2, 2000)],
  });
  // 正常不会触发（5000 << 750000），但覆盖成 3000 就触发
  assert.strictEqual(maybeCompact(s, { thresholdRatio: 0.75 }), null);
  const r = maybeCompact(s, { thresholdRatio: 0.75, targetRatio: 0.3, thresholdTokensOverride: 3000 });
  assert.ok(r, '覆盖阈值后应该触发');
  assert.strictEqual(r.trigger, 3000);
});

t('同一个 usage 不重复压（防把摘要再压一遍）', () => {
  const s = mockSession({
    window: 1000, used: 800,
    nodes: [textNode(1, 200), textNode(2, 200), textNode(3, 200)],
  });
  const r1 = maybeCompact(s, { thresholdRatio: 0.75, tokensPerChar: 1 });
  assert.ok(r1, '第一次应该触发');
  const usedAfter = r1.before;
  // 用同一个 usage 值再调（模拟还没产生新请求）
  const r2 = maybeCompact(s, { thresholdRatio: 0.75, tokensPerChar: 1, lastCompactedUsage: usedAfter });
  assert.strictEqual(r2, null, '同一 usage 不该重复压');
});

t('覆盖阈值时目标按比例缩', () => {
  const s = mockSession({
    window: 1000000, used: 5000,
    nodes: [textNode(1, 1000), textNode(2, 1000), textNode(3, 1000)],
  });
  const r = maybeCompact(s, { thresholdRatio: 0.75, targetRatio: 0.3, thresholdTokensOverride: 3000 });
  // target = 3000 * (0.3/0.75) = 1200
  assert.strictEqual(r.target, 1200);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
