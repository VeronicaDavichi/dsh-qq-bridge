// 用途标记（META_TAGS）与人工排除的回归测试。
//
// 背景（2026-11-27）：主人人工标了 105 张之后暴露出 5 类**现有 8 个分类装不下**的东西：
//   excluded（我自己都不用）/ 冒泡（无意义图）/ 催更 / 管理 / 梗（需背景知识）
//
// 防的回归（每一条都真的会坏事）：
//   ① 用途标记漏进快问快答的候选分类 → 模型把「excluded」当分类选，语义完全不对
//   ② 被 excluded 的图还能被挑中发出去 → 主人明确说「我自己都不用」，发了很尴尬
//   ③ excluded 的图参与分类统计 → 「麻」因为一堆废图而虚高，把真分类挤掉
//
// 跑法：node test/sticker-meta.test.mjs
import assert from 'node:assert';
import {
  META_TAGS,
  realTags,
  isExcluded,
  pickStickerForCategory,
  stickerCategoriesFor,
} from '../src/stickers.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const row = (tags, over = {}) => ({ id: 'x', url: 'https://p.qpic.cn/a.png', tags, ...over });

console.log('=== 用途标记的基本行为 ===');

await t('META_TAGS 就是这 5 个（改动要显式）', () => {
  assert.deepStrictEqual([...META_TAGS].sort(), ['excluded', '冒泡', '催更', '管理', '梗'].sort());
});

await t('realTags 只留真分类', () => {
  assert.deepStrictEqual(realTags(['麻', 'excluded', '冒泡']), ['麻']);
  assert.deepStrictEqual(realTags(['excluded']), []);
  assert.deepStrictEqual(realTags([]), []);
});

await t('isExcluded 认得出 excluded', () => {
  assert.strictEqual(isExcluded(['麻', 'excluded']), true);
  assert.strictEqual(isExcluded(['麻']), false);
  assert.strictEqual(isExcluded([]), false);
  assert.strictEqual(isExcluded(null), false);
});

console.log('\n=== ① 用途标记不能漏进候选分类 ===');

await t('**分类列表里不出现任何 META_TAGS**', async () => {
  const rows = [row(['麻']), row(['乐']), row(['麻', 'excluded']), row(['冒泡']), row(['催更']), row(['管理']), row(['梗'])];
  const cats = await stickerCategoriesFor('1', { listStickers: async () => rows });
  for (const m of META_TAGS) assert.ok(!cats.includes(m), `分类里混进了「${m}」：${cats.join(',')}`);
  assert.deepStrictEqual(cats.sort(), ['乐', '麻'].sort());
});

await t('库里只有用途标记 → 分类为空（不假装有分类）', async () => {
  const rows = [row(['excluded']), row(['冒泡']), row(['梗'])];
  assert.deepStrictEqual(await stickerCategoriesFor('1', { listStickers: async () => rows }), []);
});

console.log('\n=== ② 被排除的图不能发出去 ===');

await t('**pickStickerForCategory 跳过 excluded**', () => {
  const rows = [row(['麻', 'excluded'], { id: 'bad' }), row(['麻'], { id: 'ok' })];
  const p = pickStickerForCategory(rows, '麻', { random: () => 0 });
  assert.strictEqual(p.id, 'ok', '挑到了被排除的图');
});

await t('分类下只有被排除的图 → null（不能退而求其次）', () => {
  assert.strictEqual(pickStickerForCategory([row(['麻', 'excluded'])], '麻'), null);
});

await t('**拿用途标记当分类名 → null**（「excluded」不是一种表情）', () => {
  for (const m of META_TAGS) {
    assert.strictEqual(pickStickerForCategory([row([m])], m), null, `「${m}」被当分类用了`);
  }
});

console.log('\n=== ③ 被排除的图不参与分类统计（否则会虚高）===');

await t('**excluded 的图不把分类撑起来**', async () => {
  // 3 张「麻」里 2 张被排除 → 只剩 1 张真的麻
  const rows = [row(['麻', 'excluded']), row(['麻', 'excluded']), row(['麻'])];
  const cats = await stickerCategoriesFor('1', { listStickers: async () => rows });
  assert.ok(cats.includes('麻'), '还有 1 张真的麻，应该有这个分类');
});

await t('全部被排除 → 该分类消失', async () => {
  const rows = [row(['麻', 'excluded']), row(['麻', 'excluded'])];
  const cats = await stickerCategoriesFor('1', { listStickers: async () => rows });
  assert.deepStrictEqual(cats, []);
});

console.log('\n=== 与既有能力的兼容 ===');

await t('真分类 + 用途标记并存时，真分类照常可用', async () => {
  const rows = [row(['绷', '梗']), row(['草', '冒泡'])];
  const cats = await stickerCategoriesFor('1', { listStickers: async () => rows });
  assert.deepStrictEqual(cats.sort(), ['绷', '草'].sort());
  // 而且「梗/冒泡」的图本身是可以发的（只是不作为分类）
  const p = pickStickerForCategory(rows, '绷', { random: () => 0 });
  assert.ok(p, '带「梗」标记的图仍然可以按真分类被挑中');
});

await t('最多仍只给 9 个分类', async () => {
  const rows = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'].map((t) => row([t]));
  const cats = await stickerCategoriesFor('1', { listStickers: async () => rows });
  assert.ok(cats.length <= 9, `实际 ${cats.length}`);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
