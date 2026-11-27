// 视觉模型输出的解析测试（2026-11-27 改了 prompt：场景 + 情绪两行）。
//
// 为什么必须测：这张表是「看图 → 分类」的唯一通路。
// 一旦解析坏了，要么分类全空（发不出表情），要么模型自创的分类污染候选列表
// （快问快答会选一个不存在的分类）。
//
// 跑法：node test/sticker-parse.test.mjs
import assert from 'node:assert';
import { MOOD_TAGS, parseDescribeOutput, DESCRIBE_PROMPT } from '../src/sticker-describe.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

console.log('=== prompt 与白名单 ===');

t('MOOD_TAGS 恰好是主人定的 8 个', () => {
  assert.deepStrictEqual([...MOOD_TAGS].sort(), ['典', '乐', '孝', '急', '装死', '绷', '草', '麻'].sort());
});

t('prompt 里带上了情绪口径（「麻/典/绷」的区分必须在里面）', () => {
  for (const k of ['麻', '典', '绷', '草', '乐', '装死', '急', '孝']) {
    assert.ok(DESCRIBE_PROMPT.includes(k), `prompt 缺少「${k}」的口径`);
  }
  // 主人原话里的关键区分要能体现
  assert.ok(/气笑|嘲讽/.test(DESCRIBE_PROMPT), '要说明「典」是嘲讽/气笑');
  assert.ok(/忍不住|破防|乐子/.test(DESCRIBE_PROMPT), '要说明「绷」是忍不住笑');
});

t('prompt 要求只输出两行（避免模型唠嗑）', () => {
  assert.ok(/只输出/.test(DESCRIBE_PROMPT));
});

console.log('\n=== 正常格式 ===');

t('标准两行 → note + tags', () => {
  const r = parseDescribeOutput('场景: 看到离谱言论时表达无语\n情绪: 麻, 草');
  assert.strictEqual(r.note, '看到离谱言论时表达无语');
  assert.deepStrictEqual(r.tags, ['麻', '草']);
  assert.strictEqual(r.formatted, true);
});

t('全角冒号也认', () => {
  const r = parseDescribeOutput('场景：别人炫耀时嘲讽\n情绪：典');
  assert.strictEqual(r.note, '别人炫耀时嘲讽');
  assert.deepStrictEqual(r.tags, ['典']);
});

t('markdown 强调也认（模型爱加 **）', () => {
  const r = parseDescribeOutput('**场景**: 有人吹牛\n**情绪**: 绷、乐');
  assert.strictEqual(r.note, '有人吹牛');
  assert.deepStrictEqual(r.tags, ['绷', '乐']);
});

t('顺序颠倒也认', () => {
  const r = parseDescribeOutput('情绪: 草\n场景: 震惊');
  assert.strictEqual(r.note, '震惊');
  assert.deepStrictEqual(r.tags, ['草']);
});

t('多行场景（模型溢出一行）时取场景那行', () => {
  const r = parseDescribeOutput('场景: 有人发疯\n补充: 图上是个歪嘴\n情绪: 麻');
  assert.strictEqual(r.note, '有人发疯');
  assert.deepStrictEqual(r.tags, ['麻']);
});

console.log('\n=== 容错（宁可退回也不要判失败）===');

t('**完全没按格式 → 整段当描述 + 空 tags + formatted=false**', () => {
  const r = parseDescribeOutput('就是一张很无语的图');
  assert.strictEqual(r.note, '就是一张很无语的图');
  assert.deepStrictEqual(r.tags, []);
  assert.strictEqual(r.formatted, false, '要把「没按格式」记下来，方便调 prompt');
});

t('只有场景没有情绪 → tags 空（交给词典兜底）', () => {
  const r = parseDescribeOutput('场景: 有人刷屏');
  assert.strictEqual(r.note, '有人刷屏');
  assert.deepStrictEqual(r.tags, []);
  assert.strictEqual(r.formatted, true);
});

t('**模型自创分类被过滤掉**（不能污染候选列表）', () => {
  const r = parseDescribeOutput('场景: x\n情绪: 愤怒, 开心, 麻');
  assert.deepStrictEqual(r.tags, ['麻'], '只留白名单里的');
});

t('情绪全不在白名单 → tags 空', () => {
  const r = parseDescribeOutput('场景: x\n情绪: 愤怒 悲伤');
  assert.deepStrictEqual(r.tags, []);
});

t('重复情绪去重', () => {
  const r = parseDescribeOutput('场景: x\n情绪: 麻, 麻, 麻');
  assert.deepStrictEqual(r.tags, ['麻']);
});

t('情绪超过 3 个只留前 3', () => {
  const r = parseDescribeOutput('场景: x\n情绪: 麻, 绷, 乐, 草');
  assert.deepStrictEqual(r.tags, ['麻', '绷', '乐']);
});

t('空输入 → 空结果', () => {
  for (const bad of ['', '   ', null, undefined]) {
    const r = parseDescribeOutput(bad);
    assert.strictEqual(r.note, '');
    assert.deepStrictEqual(r.tags, []);
  }
});

t('超长描述被截断（cleanSceneNote 的 120 字上限）', () => {
  const r = parseDescribeOutput('场景: ' + 'x'.repeat(300) + '\n情绪: 麻');
  assert.ok(r.note.length <= 120);
});

t('情绪行里的中文逗号/顿号/斜杠/空格都能分隔', () => {
  assert.deepStrictEqual(parseDescribeOutput('场景: x\n情绪: 麻，绷、乐/草 孝').tags, ['麻', '绷', '乐']);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
