// 本地词典（多组别）的回归测试 —— 007 REQ-10 / Task 5.4。
//
// 防的回归：
//   ① 同样的 note + 组别算出不同 tags（不确定会让用户以为「重建分类」坏了）
//   ② 空 note 给出莫名其妙的标签
//   ③ tag 数量没上限（一张图挂 7 个标签等于没分类）
//   ④ 组别切换后拿不到对应分类（那是「每人习惯不同」这个需求的核心）
//   ⑤ 未知组别 id 抛错（应该回退默认，不炸）
//
// 跑法：node test/sticker-lexicon.test.mjs
import assert from 'node:assert';
import {
  LEXICON_GROUPS,
  DEFAULT_GROUP,
  DEFAULT_LEXICON,
  getLexiconGroup,
  listLexiconGroups,
  tagsOfGroup,
  deriveTagsFromNote,
  coverage,
} from '../src/sticker-lexicon.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    const ret = fn();
    if (ret && typeof ret.then === 'function') throw new Error('本文件用同步 t()');
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

console.log('=== 组别结构 ===');

t('内置 5 套组别', () => {
  assert.strictEqual(Object.keys(LEXICON_GROUPS).length, 5);
});

t('默认组别是 abstract', () => {
  assert.strictEqual(DEFAULT_GROUP, 'abstract');
});

t('每套都有 name / desc / tags，tags 非空', () => {
  for (const [id, g] of Object.entries(LEXICON_GROUPS)) {
    assert.ok(g.name, `${id} 缺 name`);
    assert.ok(g.desc, `${id} 缺 desc`);
    assert.ok(Array.isArray(g.tags) && g.tags.length > 0, `${id} 没有分类`);
    for (const { tag, words } of g.tags) {
      assert.ok(tag, `${id} 有分类缺 tag`);
      assert.ok(Array.isArray(words) && words.length > 0, `${id}/${tag} 没有关键词`);
    }
  }
});

t('abstract 组别含七字体系 + 装死', () => {
  const tags = tagsOfGroup('abstract');
  for (const need of ['典', '孝', '急', '乐', '绷', '麻', '草', '装死']) {
    assert.ok(tags.includes(need), `缺 ${need}`);
  }
});

t('五套组别的分类互不相同（这就是「每人习惯不同」）', () => {
  const sets = Object.values(LEXICON_GROUPS).map((g) => g.tags.map((x) => x.tag).join(','));
  assert.strictEqual(new Set(sets).size, sets.length, '有重复的组别');
});

t('getLexiconGroup：认识的返回对应组', () => {
  assert.strictEqual(getLexiconGroup('emotion').name, '日常情绪');
});

t('**getLexiconGroup：未知 id / 空值回退默认，不抛错**', () => {
  assert.strictEqual(getLexiconGroup('不存在').name, '抽象话');
  assert.strictEqual(getLexiconGroup('').name, '抽象话');
  assert.strictEqual(getLexiconGroup(null).name, '抽象话');
  assert.strictEqual(getLexiconGroup(undefined).name, '抽象话');
});

t('listLexiconGroups 给下拉用的结构', () => {
  const list = listLexiconGroups();
  assert.strictEqual(list.length, 5);
  for (const g of list) {
    assert.ok(g.value && g.label && Array.isArray(g.tags));
  }
});

t('DEFAULT_LEXICON 仍指向 abstract（向后兼容）', () => {
  assert.deepStrictEqual(DEFAULT_LEXICON, LEXICON_GROUPS.abstract.tags);
});

console.log('\n=== deriveTagsFromNote：按组别推断 ===');

const NOTE = '有人装死又好笑，真的很无语';

t('**同一句话在不同组别下得到不同分类**', () => {
  const a = deriveTagsFromNote(NOTE, 'abstract');
  const e = deriveTagsFromNote(NOTE, 'emotion');
  const w = deriveTagsFromNote(NOTE, 'work');
  assert.ok(a.length > 0 && e.length > 0, '至少这两套该命中');
  assert.notDeepStrictEqual(a, e, '不同组别必须给出不同答案，否则组别没意义');
  assert.ok(a.includes('装死') || a.includes('乐'), `abstract 实际：${a}`);
  assert.ok(e.includes('开心') || e.includes('无语'), `emotion 实际：${e}`);
  assert.ok(w.includes('装死'), `work 实际：${w}`);
});

t('不传组别时用默认（abstract）', () => {
  assert.deepStrictEqual(deriveTagsFromNote(NOTE), deriveTagsFromNote(NOTE, 'abstract'));
});

t('传数组词表仍兼容（旧调用方式）', () => {
  const mine = [{ tag: 'X', words: ['特殊词'] }];
  assert.deepStrictEqual(deriveTagsFromNote('这里有特殊词', mine), ['X']);
});

t('gaming / anime 组别对无关场景不硬塞标签', () => {
  assert.deepStrictEqual(deriveTagsFromNote('有人装死又好笑', 'gaming'), []);
});

console.log('\n=== 基本命中（abstract 组）===');

t('含「无语」→ 麻', () => {
  assert.ok(deriveTagsFromNote('有人说了离谱的话，表示无语', 'abstract').includes('麻'));
});

t('含「装死」→ 装死', () => {
  assert.deepStrictEqual(deriveTagsFromNote('看到有人装死', 'abstract'), ['装死']);
});

t('含「好笑」→ 乐', () => {
  assert.ok(deriveTagsFromNote('看到好笑的梗', 'abstract').includes('乐'));
});

console.log('\n=== 边界 ===');

t('空 note → 空 tags', () => {
  for (const v of ['', '   ', null, undefined]) {
    assert.deepStrictEqual(deriveTagsFromNote(v, 'abstract'), []);
  }
});

t('没有关键词 → 空 tags（不硬塞「其他」）', () => {
  assert.deepStrictEqual(deriveTagsFromNote('完全无关的描述 xyz', 'abstract'), []);
});

t('最多 3 个 tag', () => {
  const all = '典 孝 急 乐 绷 麻 草 装死';
  assert.ok(deriveTagsFromNote(all, 'abstract').length <= 3);
});

t('maxTags 可调', () => {
  assert.strictEqual(deriveTagsFromNote('典 孝 急', 'abstract', 1).length, 1);
});

t('**同一输入两次结果相同**（确定性）', () => {
  const a = deriveTagsFromNote(NOTE, 'emotion');
  const b = deriveTagsFromNote(NOTE, 'emotion');
  assert.deepStrictEqual(a, b);
});

t('每套组别的每个分类都能被自己的关键词命中（词表自洽）', () => {
  for (const [id, g] of Object.entries(LEXICON_GROUPS)) {
    for (const { tag, words } of g.tags) {
      // 用第一个关键词造一个 note，应该命中这个 tag
      const note = `前缀 ${words[0]} 后缀`;
      const hit = deriveTagsFromNote(note, id, 9);
      assert.ok(hit.includes(tag), `${id}/${tag} 第一个关键词「${words[0]}」命中不到自己，实际：${hit}`);
    }
  }
});

console.log('\n=== coverage ===');

t('统计覆盖率', () => {
  assert.deepStrictEqual(coverage([{ tags: ['乐'] }, { tags: [] }, { tags: ['麻', '草'] }, {}]), {
    tagged: 2, untagged: 2, total: 4,
  });
});

t('空输入返回全 0', () => {
  assert.deepStrictEqual(coverage(null), { tagged: 0, untagged: 0, total: 0 });
  assert.deepStrictEqual(coverage([]), { tagged: 0, untagged: 0, total: 0 });
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
