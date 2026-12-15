// turn 收敛判定与回复读取的时序测试（2026-11-24 修的错位 bug）。
// 跑法：node test/turn.test.mjs
import assert from 'node:assert';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/**
 * 复刻 runTurn 的收敛判定 + readLastAssistant 的读取规则，
 * 用来固定「必须末条是 assistant」这个契约。
 */

function isConverged(msgs) {
  const last = msgs[msgs.length - 1];
  return last?.role === 'assistant';
}

function readReply(msgs) {
  const last = msgs[msgs.length - 1];
  if (last?.role !== 'assistant') return '';
  return (last.content ?? []).filter((b) => b?.type === 'text').map((b) => b.text).join('').trim();
}

/** 2026-12-15：多步工具调用收敛还必须已看到 turn/end */
function isConvergedWithTurnEnd(msgs, ended) {
  return Boolean(ended) && isConverged(msgs);
}

const user = (text) => ({ role: 'user', content: [{ type: 'text', text }] });
const asst = (text) => ({ role: 'assistant', content: [{ type: 'text', text }] });
const sys = () => ({ role: 'system', content: [] });

console.log('=== 收敛判定：必须是「末条 = assistant」===');

t('历史有 assistant 但末条是 user → 不算收敛（这就是那个 bug）', () => {
  const msgs = [sys(), user('第一轮'), asst('旧回复'), user('第二轮')];
  assert.strictEqual(isConverged(msgs), false, '不能因为历史有 assistant 就判定完成');
});

t('末条是 assistant → 收敛', () => {
  const msgs = [sys(), user('第一轮'), asst('新回复')];
  assert.strictEqual(isConverged(msgs), true);
});

t('空消息列表 → 不收敛', () => {
  assert.strictEqual(isConverged([]), false);
});

t('只有 system → 不收敛', () => {
  assert.strictEqual(isConverged([sys()]), false);
});

console.log('\n=== 多步工具调用：没看到 turn/end 前绝不算收敛 ===');

const toolCallAsst = () => ({
  role: 'assistant',
  content: [{ type: 'tool-call', name: 'pwsh', id: 'c1', input: '{}' }],
});

t('**第 1 步 assistant(tool-call) 落地、seq 稳定，但 turn/end 还没来 → 不收敛**', () => {
  const msgs = [sys(), user('curl 一下'), toolCallAsst()];
  assert.strictEqual(isConvergedWithTurnEnd(msgs, null), false);
  assert.strictEqual(isConverged(msgs), true, '旧判据只看末条会误判（这个测试锁的就是它）');
});

t('**看到 turn/end 且末条 assistant 文本 → 收敛**', () => {
  const msgs = [sys(), user('curl 一下'), toolCallAsst(), { role: 'tool', content: [] }, asst('curl 通了')];
  assert.strictEqual(isConvergedWithTurnEnd(msgs, { type: 'turn/end', reason: { kind: 'completed' } }), true);
});

t('看到 turn/end 但末条不是 assistant（如 tool 结果）→ 仍等 assistant 落地', () => {
  const msgs = [sys(), user('x'), toolCallAsst(), { role: 'tool', content: [] }];
  assert.strictEqual(isConvergedWithTurnEnd(msgs, { type: 'turn/end' }), false);
});

console.log('\n=== 读取回复：末条不是 assistant 就放弃 ===');

t('末条是 user → 读到空（宁可不发，也不发旧的）', () => {
  const msgs = [sys(), user('第一轮'), asst('上一轮的回复'), user('第二轮')];
  assert.strictEqual(readReply(msgs), '', '不能把上一轮回复当成这一轮的');
});

t('末条是 assistant → 读到它的文本', () => {
  const msgs = [sys(), user('x'), asst('本轮回复')];
  assert.strictEqual(readReply(msgs), '本轮回复');
});

t('末条 assistant 内容为空 → 返回空串', () => {
  const msgs = [sys(), user('x'), { role: 'assistant', content: [] }];
  assert.strictEqual(readReply(msgs), '');
});

t('末条 assistant 只有空白 → 返回空串', () => {
  const msgs = [sys(), user('x'), asst('   ')];
  assert.strictEqual(readReply(msgs), '');
});

console.log('\n=== 回归：真实错位场景 ===');

t('三轮对话，每轮都能读到各自正确的回复', () => {
  // 模拟：turn 1 完成 → 读 A；turn 2 开始时末条还是 A（不该读成 A 当 turn2）
  const afterTurn1 = [sys(), user('q1'), asst('a1')];
  assert.strictEqual(readReply(afterTurn1), 'a1');

  // turn 2 的 user 已写入，assistant 还没落 → 此时不可读
  const midTurn2 = [sys(), user('q1'), asst('a1'), user('q2')];
  assert.strictEqual(readReply(midTurn2), '');

  // turn 2 完成
  const afterTurn2 = [sys(), user('q1'), asst('a1'), user('q2'), asst('a2')];
  assert.strictEqual(readReply(afterTurn2), 'a2');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
