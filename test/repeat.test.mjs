// 复读机制的单测（2026-11-24 新增）。
// 决策分工：代码掷骰子给机会 → 模型判断逆天与否 → 复读内容只取触发句。
// 跑法：node test/repeat.test.mjs
import assert from 'node:assert';
import {
  shouldOfferRepeat,
  isRepeatable,
  buildRepeatHint,
  planRepeat,
  looksLikeRepeat,
  looksLikeSelfRepeat,
  ownTextsFrom,
} from '../src/repeat.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const SELF = '2751722562';
const cfg = (over = {}) => ({ repeat: { enabled: true, rate: 1, ...over } });
const msg = (over = {}) => ({
  scope: 'group',
  text: '这梁男是被啥刺激到了',
  senderId: '505456846',
  senderName: '主人',
  ...over,
});

console.log('=== shouldOfferRepeat：开关与频率 ===');

t('总开关关 → 永不给机会', () => {
  assert.strictEqual(shouldOfferRepeat(cfg({ enabled: false })), false);
});

t('没有 repeat 配置 → 不给（默认关）', () => {
  assert.strictEqual(shouldOfferRepeat({}), false);
});

t('rate=0 → 不给', () => {
  assert.strictEqual(shouldOfferRepeat(cfg({ rate: 0 }), () => 0), false);
});

t('rate=1 → 必给', () => {
  assert.strictEqual(shouldOfferRepeat(cfg({ rate: 1 }), () => 0.999), true);
});

t('rate=0.3，骰子 0.1 → 给', () => {
  assert.strictEqual(shouldOfferRepeat(cfg({ rate: 0.3 }), () => 0.1), true);
});

t('rate=0.3，骰子 0.5 → 不给', () => {
  assert.strictEqual(shouldOfferRepeat(cfg({ rate: 0.3 }), () => 0.5), false);
});

t('rate 非法值（NaN）→ 不给，不崩', () => {
  assert.strictEqual(shouldOfferRepeat({ repeat: { enabled: true, rate: 'abc' } }), false);
});

console.log('\n=== isRepeatable：内容是否适合复读 ===');

t('正常一句话 → 可复读', () => {
  assert.strictEqual(isRepeatable(msg(), SELF).ok, true);
});

t('空文本 → 不可', () => {
  assert.strictEqual(isRepeatable(msg({ text: '' }), SELF).ok, false);
  assert.strictEqual(isRepeatable(msg({ text: '   ' }), SELF).reason, 'empty');
});

t('纯图片 → 不可（复读个 [图片] 没意义）', () => {
  assert.strictEqual(isRepeatable(msg({ text: '[图片]' }), SELF).reason, 'media');
});

t('纯表情 → 不可', () => {
  assert.strictEqual(isRepeatable(msg({ text: '[表情]' }), SELF).reason, 'media');
});

t('多个媒体占位连在一起 → 也不可', () => {
  assert.strictEqual(isRepeatable(msg({ text: '[图片][表情]' }), SELF).reason, 'media');
});

t('文本里带 [图片] 但不是纯图片 → 可复读', () => {
  assert.strictEqual(isRepeatable(msg({ text: '看这个[图片]' }), SELF).ok, true);
});

t('太短（1 字）→ 不可', () => {
  assert.strictEqual(isRepeatable(msg({ text: '嗯' }), SELF).reason, 'too-short');
});

t('太长（>60 字）→ 不可（复读长文很怪）', () => {
  assert.strictEqual(isRepeatable(msg({ text: '啊'.repeat(61) }), SELF).reason, 'too-long');
});

t('正好 60 字 → 可以', () => {
  assert.strictEqual(isRepeatable(msg({ text: '啊'.repeat(60) }), SELF).ok, true);
});

t('bot 自己说的 → 不可（不能复读自己）', () => {
  assert.strictEqual(isRepeatable(msg({ senderId: SELF }), SELF).reason, 'self');
});

t('数字/字符串形式的 QQ 号都能比', () => {
  assert.strictEqual(isRepeatable(msg({ senderId: 2751722562 }), SELF).reason, 'self');
});

console.log('\n=== buildRepeatHint：提示文案 ===');

t('提示里包含触发句原文', () => {
  const h = buildRepeatHint(msg());
  assert.ok(h.includes('这梁男是被啥刺激到了'));
});

t('提示里说明「原样发出去」', () => {
  assert.ok(buildRepeatHint(msg()).includes('原样发出去'));
});

t('提示里带说话人名字', () => {
  assert.ok(buildRepeatHint(msg()).includes('主人'));
});

t('没有 senderName 时退回 QQ 号', () => {
  assert.ok(buildRepeatHint(msg({ senderName: '' })).includes('505456846'));
});

t('标成【复读】而不是软绵绵的「提示」', () => {
  assert.ok(buildRepeatHint(msg()).includes('【复读】'));
});

t('**不留退路**：不能再出现「不想复读就正常接话」这种台阶', () => {
  const h = buildRepeatHint(msg());
  assert.ok(!h.includes('不想复读'), '不许给模型台阶下');
  assert.ok(!h.includes('正常接话'), '不许给模型台阶下');
  assert.ok(!h.includes('如果'), '不许用条件句');
});

t('明确禁止加引号/解释/反问', () => {
  const h = buildRepeatHint(msg());
  assert.ok(h.includes('不加引号'));
  assert.ok(h.includes('不加解释'));
  assert.ok(h.includes('不要补别的话'));
});

t('目标原文在**最后一行**（就近原则）', () => {
  const lines = buildRepeatHint(msg()).split('\n');
  assert.strictEqual(lines[lines.length - 1], '这梁男是被啥刺激到了');
});

t('提示里不再给原文套引号（模型爱跟着套）', () => {
  const h = buildRepeatHint(msg());
  assert.ok(!h.includes('「这梁男'), '原文不该被引号包起来');
});

console.log('\n=== planRepeat：完整判定链 ===');

t('总开关关 → disabled', () => {
  assert.deepStrictEqual(planRepeat(cfg({ enabled: false }), msg(), SELF), { offer: false, reason: 'disabled' });
});

t('内容不合适 → 先被内容规则拦（骰子都没掷）', () => {
  let rolled = false;
  const r = planRepeat(cfg({ rate: 1 }), msg({ text: '[图片]' }), SELF, () => { rolled = true; return 0; });
  assert.strictEqual(r.offer, false);
  assert.strictEqual(r.reason, 'media');
  assert.strictEqual(rolled, false, '不该白掷骰子');
});

t('内容合适 + 骰子中 → offer 且带 hint', () => {
  const r = planRepeat(cfg({ rate: 1 }), msg(), SELF);
  assert.strictEqual(r.offer, true);
  assert.ok(r.hint.includes('这梁男'));
});

t('内容合适 + 骰子没中 → dice', () => {
  const r = planRepeat(cfg({ rate: 0.3 }), msg(), SELF, () => 0.9);
  assert.strictEqual(r.offer, false);
  assert.strictEqual(r.reason, 'dice');
});

console.log('\n=== 频率统计（模拟 1000 次）===');

t('rate=0.15 → 命中率接近 15%（±5%）', () => {
  let hits = 0;
  for (let i = 0; i < 1000; i++) {
    if (shouldOfferRepeat(cfg({ rate: 0.15 }))) hits++;
  }
  const pct = hits / 1000;
  assert.ok(Math.abs(pct - 0.15) < 0.05, `实际 ${(pct * 100).toFixed(1)}%`);
});

t('rate=0 → 1000 次一次都不中', () => {
  let hits = 0;
  for (let i = 0; i < 1000; i++) if (shouldOfferRepeat(cfg({ rate: 0 }))) hits++;
  assert.strictEqual(hits, 0);
});

console.log('\n=== 绝不复读自己（2026-11-24 姐姐定的规矩）===');

const conv = (roles) => roles.map(([role, text]) => ({ role, content: [{ type: 'text', text }] }));

await t('ownTextsFrom 只取 assistant 的话', () => {
  const msgs = conv([
    ['user', '你好'],
    ['assistant', '你搁这开机呢'],
    ['user', '那你有本事复读我啊'],
    ['assistant', '学我说话是吧'],
  ]);
  assert.deepStrictEqual(ownTextsFrom(msgs), ['你搁这开机呢', '学我说话是吧']);
});

await t('ownTextsFrom 忽略空 assistant / 纯工具块', () => {
  const msgs = [
    { role: 'assistant', content: [{ type: 'text', text: '   ' }] },
    { role: 'assistant', content: [] },
    { role: 'assistant', content: [{ type: 'text', text: '真的话' }] },
  ];
  assert.deepStrictEqual(ownTextsFrom(msgs), ['真的话']);
});

await t('ownTextsFrom 按 limit 只取最近几条', () => {
  const msgs = conv([
    ['assistant', '第一条'],
    ['assistant', '第二条'],
    ['assistant', '第三条'],
  ]);
  assert.deepStrictEqual(ownTextsFrom(msgs, 2), ['第二条', '第三条']);
});

await t('回复等于自己说过的话 → 判为复读自己', () => {
  assert.strictEqual(looksLikeSelfRepeat('你搁这开机呢', ['你搁这开机呢', '学我说话是吧']), true);
});

await t('归一化后相同也算（引号/标点/空白差异）', () => {
  assert.strictEqual(looksLikeSelfRepeat('「你搁这开机呢」', ['你搁这开机呢']), true);
  assert.strictEqual(looksLikeSelfRepeat('好耶！', ['好耶']), true);
});

await t('跟自己说过的话不同 → 放行', () => {
  assert.strictEqual(looksLikeSelfRepeat('这是一句新话', ['你搁这开机呢']), false);
});

await t('没有任何历史 → 一律放行（首轮不可能复读自己）', () => {
  assert.strictEqual(looksLikeSelfRepeat('随便什么', []), false);
});

await t('回复为空 → 不算复读自己（交给兜底逻辑）', () => {
  assert.strictEqual(looksLikeSelfRepeat('', ['你搁这开机呢']), false);
});

await t('只包含、不等于 → 放行（不是卡带）', () => {
  assert.strictEqual(looksLikeSelfRepeat('你搁这开机呢是吧', ['你搁这开机呢']), false);
});

console.log('\n=== 复读别人 vs 复读自己的区别 ===');

await t('同一句：别人说过 = 可以复读（不引用）；自己说过 = 干掉', () => {
  const line = '你搁这开机呢';
  // 别人说的 → 算「复读」，正常发出去（不引用）
  assert.strictEqual(looksLikeRepeat(line, { text: '那你有本事复读我啊' }, [line]), true);
  // 自己说的 → 算「复读自己」，必须干掉
  assert.strictEqual(looksLikeSelfRepeat(line, [line]), true);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
