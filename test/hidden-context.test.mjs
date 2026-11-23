// 双层隐藏消息的调用序列测试（不需要真跑 DSH）。
// 跑法：node test/hidden-context.test.mjs
import assert from 'node:assert';
import { injectHiddenContext } from '../src/hidden.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

function mockSession() {
  const calls = [];
  return {
    calls,
    append(type, data, opts) {
      const seq = calls.length;
      calls.push({ type, data, opts, seq });
      return { seq };
    },
  };
}

console.log('=== injectHiddenContext ===');

t('正好两次 append', () => {
  const s = mockSession();
  injectHiddenContext(s, '【群聊记录】张三：你好');
  assert.strictEqual(s.calls.length, 2, `期望 2 次，实际 ${s.calls.length} 次`);
});

t('第一次：空 content + surfaceOp=append', () => {
  const s = mockSession();
  injectHiddenContext(s, 'x');
  const first = s.calls[0];
  assert.strictEqual(first.type, 'user/message');
  assert.deepStrictEqual(first.data.content, [], '必须真的空 content');
  assert.strictEqual(first.opts.surfaceOp, 'append');
});

t('第二次：replace 覆盖第一次的 seq', () => {
  const s = mockSession();
  injectHiddenContext(s, 'x');
  const first = s.calls[0];
  const second = s.calls[1];
  assert.strictEqual(second.type, 'user/message');
  assert.deepStrictEqual(
    second.opts.surfaceOp,
    { op: 'replace', startSeq: first.seq, endSeq: first.seq },
    'replace 的 start/end 必须是第一次的 seq',
  );
});

t('第二次必须带 sourceEventSeqs（不带会报 missing surface node）', () => {
  const s = mockSession();
  injectHiddenContext(s, 'x');
  const second = s.calls[1];
  assert.deepStrictEqual(second.opts.sourceEventSeqs, [s.calls[0].seq]);
});

t('第二次的 content 是真实文本', () => {
  const s = mockSession();
  injectHiddenContext(s, '【群聊记录】张三：你好');
  const text = s.calls[1].data.content[0].text;
  assert.strictEqual(text, '【群聊记录】张三：你好');
});

t('两个消息 id 不同（避免 id 冲突）', () => {
  const s = mockSession();
  injectHiddenContext(s, 'x');
  assert.notStrictEqual(s.calls[0].data.id, s.calls[1].data.id);
});

t('text 为空时完全不写（不制造空节点）', () => {
  const s = mockSession();
  injectHiddenContext(s, '');
  assert.strictEqual(s.calls.length, 0);
  injectHiddenContext(s, null);
  assert.strictEqual(s.calls.length, 0);
});

t('role 都是 user（assistant 不能 replace）', () => {
  const s = mockSession();
  injectHiddenContext(s, 'x');
  for (const c of s.calls) {
    assert.strictEqual(c.data.role, 'user', 'assistant/message 不能 replace，必须用 user');
  }
});

t('source 是 {kind:user}', () => {
  const s = mockSession();
  injectHiddenContext(s, 'x');
  for (const c of s.calls) {
    assert.deepStrictEqual(c.data.source, { kind: 'user' });
  }
});

t('连调两次互不干扰（seq 递增正确）', () => {
  const s = mockSession();
  injectHiddenContext(s, '第一次');
  injectHiddenContext(s, '第二次');
  assert.strictEqual(s.calls.length, 4);
  const [, , t3, t4] = s.calls;
  assert.deepStrictEqual(t4.opts.surfaceOp, { op: 'replace', startSeq: t3.seq, endSeq: t3.seq });
  assert.strictEqual(t4.data.content[0].text, '第二次');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
