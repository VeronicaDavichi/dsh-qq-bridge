// 引用回复的判定 + transport 段构造测试（2026-11-24）。
//
// 规则（姐姐定的）：
//   群聊里**明确在跟它说话**（@ / 引用它）→ 引用，让人看清在回谁
//   群聊里**突然插话聊大家在聊的**       → 不引用（那是参与话题）
//   私聊 / 复读 / 表情包                 → 不引用
//
// 跑法：node test/quote.test.mjs
import assert from 'node:assert';
import { SnowLumaTransport } from '../src/transport/snowluma.js';
import { looksLikeRepeat } from '../src/repeat.js';
import { shouldQuoteReply, isDirectAddress } from '../src/quote.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/** 造一个只记录 _call 的 transport */
function mockTransport() {
  const calls = [];
  const tr = new SnowLumaTransport({ httpUrl: 'http://x', httpToken: 't' }, () => {});
  tr._call = async (action, params) => { calls.push({ action, params }); return { ok: true }; };
  return { tr, calls };
}

const segsOf = (calls, i = 0) => calls[i].params.message;

console.log('=== transport.sendText：段构造 ===');

await t('群聊 + replyTo → 第一段是 reply，第二段是 text', async () => {
  const { tr, calls } = mockTransport();
  await tr.sendText('group', '914841492', '你好', { replyTo: '12345' });
  const segs = segsOf(calls);
  assert.strictEqual(segs.length, 2);
  assert.deepStrictEqual(segs[0], { type: 'reply', data: { id: '12345' } });
  assert.deepStrictEqual(segs[1], { type: 'text', data: { text: '你好' } });
});

await t('群聊不带 replyTo → 只有 text 一段', async () => {
  const { tr, calls } = mockTransport();
  await tr.sendText('group', '914841492', '你好');
  assert.strictEqual(segsOf(calls).length, 1);
});

await t('私聊就算传了 replyTo → 也忽略', async () => {
  const { tr, calls } = mockTransport();
  await tr.sendText('private', '505456846', '你好', { replyTo: '12345' });
  const segs = segsOf(calls);
  assert.strictEqual(segs.length, 1, '不该出现 reply 段');
  assert.strictEqual(segs[0].type, 'text');
});

await t('action 用对：群 → send_group_msg / 私聊 → send_private_msg', async () => {
  const { tr, calls } = mockTransport();
  await tr.sendText('group', '1', 'a', { replyTo: '9' });
  await tr.sendText('private', '2', 'b');
  assert.strictEqual(calls[0].action, 'send_group_msg');
  assert.strictEqual(calls[1].action, 'send_private_msg');
});

await t('replyTo 为空串 / null / undefined → 不加引用段', async () => {
  const { tr, calls } = mockTransport();
  await tr.sendText('group', '1', 'a', { replyTo: '' });
  await tr.sendText('group', '1', 'b', { replyTo: null });
  await tr.sendText('group', '1', 'c', { replyTo: undefined });
  await tr.sendText('group', '1', 'd');
  for (let i = 0; i < 4; i++) assert.strictEqual(segsOf(calls, i).length, 1);
});

await t('数字 messageId 也接受', async () => {
  const { tr, calls } = mockTransport();
  await tr.sendText('group', '1', 'a', { replyTo: 987654321 });
  assert.deepStrictEqual(segsOf(calls)[0], { type: 'reply', data: { id: '987654321' } });
});

await t('负数 messageId 也能用（QQ 消息 id 可能为负）', async () => {
  const { tr, calls } = mockTransport();
  await tr.sendText('group', '1', 'a', { replyTo: -123 });
  assert.deepStrictEqual(segsOf(calls)[0], { type: 'reply', data: { id: '-123' } });
});

console.log('\n=== shouldQuoteReply：按唤醒原因区分「回复」与「插话」 ===');

const base = { scope: 'group', reason: 'atMention', isRepeat: false, messageId: '123' };
const q = (over = {}) => shouldQuoteReply({ ...base, ...over });

await t('被 @ / 引用 → 引用', () => {
  assert.strictEqual(q({ reason: 'atMention' }).quote, true);
  assert.strictEqual(q({ reason: 'atMention' }).why, 'direct:atMention');
});

await t('概率唤醒（突然插话聊大家在聊的）→ 不引用', () => {
  const r = q({ reason: 'probability' });
  assert.strictEqual(r.quote, false);
  assert.ok(r.why.includes('interject'));
});

await t('关键词唤醒（插话）→ 不引用', () => {
  const r = q({ reason: 'keyword:芙芙' });
  assert.strictEqual(r.quote, false);
  assert.ok(r.why.includes('interject'));
});

await t('私聊 → 不引用', () => {
  assert.strictEqual(q({ scope: 'private', reason: 'private' }).quote, false);
});

await t('复读 → 不引用（哪怕是被 @ 的）', () => {
  assert.strictEqual(q({ reason: 'atMention', isRepeat: true }).quote, false);
});

await t('没有 messageId → 不引用', () => {
  assert.strictEqual(q({ messageId: '' }).quote, false);
});

console.log('\n=== quoteMode 三档 ===');

await t('always → 群聊一律引用（复读除外）', () => {
  assert.strictEqual(q({ reason: 'probability', mode: 'always' }).quote, true);
  assert.strictEqual(q({ reason: 'probability', mode: 'always', isRepeat: true }).quote, false);
});

await t('never → 一律不引用', () => {
  assert.strictEqual(q({ reason: 'atMention', mode: 'never' }).quote, false);
});

await t('mention（默认）→ 只有 @ 才引用', () => {
  assert.strictEqual(q({ reason: 'atMention', mode: 'mention' }).quote, true);
  assert.strictEqual(q({ reason: 'probability', mode: 'mention' }).quote, false);
});

await t('不传 mode → 走默认 mention', () => {
  assert.strictEqual(shouldQuoteReply({ ...base }).quote, true);
});

console.log('\n=== isDirectAddress ===');

await t('atMention 算「对着它说」', () => {
  assert.strictEqual(isDirectAddress('atMention'), true);
});

await t('probability / keyword 不算', () => {
  assert.strictEqual(isDirectAddress('probability'), false);
  assert.strictEqual(isDirectAddress('keyword:x'), false);
});

console.log('\n=== looksLikeRepeat：复读判定（不引用）===');

const msg = (text) => ({ text, senderId: '505456846' });

await t('完全一致 → 判为复读', () => {
  assert.strictEqual(looksLikeRepeat('这梁男是被啥刺激到了', msg('这梁男是被啥刺激到了')), true);
});

await t('多了外层引号 → 仍判为复读', () => {
  assert.strictEqual(looksLikeRepeat('「这梁男是被啥刺激到了」', msg('这梁男是被啥刺激到了')), true);
});

await t('句末标点差异 → 仍判为复读', () => {
  assert.strictEqual(looksLikeRepeat('好耶！', msg('好耶')), true);
});

await t('空白差异 → 仍判为复读', () => {
  assert.strictEqual(looksLikeRepeat('  好 耶  ', msg('好耶')), true);
});

await t('内容不同 → 不是复读', () => {
  assert.strictEqual(looksLikeRepeat('这也太离谱了', msg('这梁男是被啥刺激到了')), false);
});

await t('只是包含 → 不是复读', () => {
  assert.strictEqual(looksLikeRepeat('这梁男是被啥刺激到了吧？', msg('这梁男是被啥刺激到了')), false);
});

await t('触发句为空 → 绝不判为复读', () => {
  assert.strictEqual(looksLikeRepeat('', msg('')), false);
});

await t('模型复读两轮前那句 → 也要判为复读（2026-11-24 实战漏判）', () => {
  const trigger = { text: '那你有本事复读我啊' };
  const recent = ['嘟嘟嘟', '你搁这开机呢', '学我说话是吧', '那你有本事复读我啊'];
  assert.strictEqual(looksLikeRepeat('你搁这开机呢', trigger), false, '只比触发句会漏判');
  assert.strictEqual(looksLikeRepeat('你搁这开机呢', trigger, recent), true, '比全部增量才对');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
