// 本地词典的回归测试 —— 007 REQ-10 / Task 5.4。
//
// 防的回归：
//   ① 同样的 note 算出不同 tags（不确定会让用户以为「重建分类」坏了）
//   ② 空 note 给出莫名其妙的标签
//   ③ tag 数量没上限（一张图挂 7 个标签等于没分类）
//
// 跑法：node test/sticker-lexicon.test.mjs
import assert from 'node:assert';
import { deriveTagsFromNote, coverage, DEFAULT_LEXICON } from '../src/sticker-lexicon.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    const ret = fn();
    if (ret && typeof ret.then === 'function') throw new Error('本文件用同步 t()');
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

console.log('=== 基本命中 ===');

t('含「无语」→ 麻', () => {
  assert.ok(deriveTagsFromNote('有人说了离谱的话，表示无语').includes('麻'));
});

t('含「装死」→ 装死（实测最高频那类）', () => {
  assert.deepStrictEqual(deriveTagsFromNote('看到有人装死'), ['装死']);
});

t('含「好笑」→ 乐', () => {
  assert.ok(deriveTagsFromNote('看到好笑的梗').includes('乐'));
});

t('含「破防」→ 急', () => {
  assert.ok(deriveTagsFromNote('被人说到破防').includes('急'));
});

t('含「绷不住」→ 绷或急（词表里两边都有）', () => {
  const tags = deriveTagsFromNote('真的绷不住了');
  assert.ok(tags.length > 0, '至少命中一个');
  assert.ok(tags.includes('急') || tags.includes('绷'));
});

console.log('\n=== 边界 ===');

t('空 note → 空 tags', () => {
  assert.deepStrictEqual(deriveTagsFromNote(''), []);
  assert.deepStrictEqual(deriveTagsFromNote('   '), []);
  assert.deepStrictEqual(deriveTagsFromNote(null), []);
  assert.deepStrictEqual(deriveTagsFromNote(undefined), []);
});

t('没有关键词 → 空 tags（不硬塞「其他」）', () => {
  assert.deepStrictEqual(deriveTagsFromNote('完全无关的描述 xyz'), []);
});

t('最多给 3 个 tag（挂太多等于没分类）', () => {
  const all = '典 孝 急 乐 绷 麻 草 装死';
  const tags = deriveTagsFromNote(all);
  assert.ok(tags.length <= 3, `实际给了 ${tags.length} 个：${tags}`);
});

t('顺序稳定：同一输入两次结果相同', () => {
  const a = deriveTagsFromNote('有人装死又好笑还挺离谱');
  const b = deriveTagsFromNote('有人装死又好笑还挺离谱');
  assert.deepStrictEqual(a, b);
});

t('maxTags 可调', () => {
  const tags = deriveTagsFromNote('典 孝 急 乐 绷 麻 草', DEFAULT_LEXICON, 1);
  assert.strictEqual(tags.length, 1);
});

console.log('\n=== 词表结构 ===');

t('每个 tag 都有 words 且非空', () => {
  for (const { tag, words } of DEFAULT_LEXICON) {
    assert.ok(tag && typeof tag === 'string', 'tag 不能为空');
    assert.ok(Array.isArray(words) && words.length > 0, `${tag} 没有关键词`);
  }
});

t('七字体系 + 装死都在（实测需要）', () => {
  const tags = DEFAULT_LEXICON.map((x) => x.tag);
  for (const need of ['典', '孝', '急', '乐', '绷', '麻', '草', '装死']) {
    assert.ok(tags.includes(need), `缺 tag: ${need}`);
  }
});

t('可以注入自定义词表', () => {
  const mine = [{ tag: 'X', words: ['特殊词'] }];
  assert.deepStrictEqual(deriveTagsFromNote('这里有特殊词', mine), ['X']);
});

console.log('\n=== coverage ===');

t('统计覆盖率', () => {
  const c = coverage([{ tags: ['乐'] }, { tags: [] }, { tags: ['麻', '草'] }, {}]);
  assert.deepStrictEqual(c, { tagged: 2, untagged: 2, total: 4 });
});

t('空输入返回全 0', () => {
  assert.deepStrictEqual(coverage(null), { tagged: 0, untagged: 0, total: 0 });
  assert.deepStrictEqual(coverage([]), { tagged: 0, untagged: 0, total: 0 });
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
