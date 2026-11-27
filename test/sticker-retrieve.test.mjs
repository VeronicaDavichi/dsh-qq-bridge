// 场景检索 + 场景模式快问快答的测试（2026-11-27）。
//
// 这条链路是：群聊语境 → 本地字符检索（免费 1ms）→ top8 场景塞进快问快答
//             → 模型输出 0（不发）/ 1~8（发第 N 张）→ 真的发出去
//
// 防的回归（每条都会坏事）：
//   ① 索引把 excluded（「我自己都不用」）的图也收进去 → 可能发出去
//   ② 序号越界时瞎猜第一张 → 发错图
//   ③ 模型说「该发表情」但没给序号时猜第一张 → 在不该发的场合乱发
//   ④ IDF 没生效 → 「离谱/无语」这种满大街的词主导排序，等于随机
//
// 跑法：node test/sticker-retrieve.test.mjs
import assert from 'node:assert';
import { bigrams, buildSceneIndex, retrieveScenes, createSceneIndexCache } from '../src/sticker-retrieve.js';
import { buildQuickSystem, parseQuickVerdict, VERDICTS } from '../src/quick.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const row = (note, tags = [], over = {}) => ({
  id: 'x',
  md5: 'ABCDEF0123456789ABCDEF0123456789',
  url: 'https://p.qpic.cn/a.png',
  note,
  tags,
  ...over,
});

console.log('=== bigram 切词 ===');

t('切成二字滑窗', () => {
  assert.deepStrictEqual(bigrams('离谱'), ['离谱']);
  assert.deepStrictEqual(bigrams('太离谱了'), ['太离', '离谱', '谱了']);
});

t('标点/空格当分隔（不产生含标点的 gram）', () => {
  const g = bigrams('离谱，无语！');
  assert.ok(g.every((x) => !/[，！]/.test(x)));
});

t('空串/纯标点 → 空数组', () => {
  assert.deepStrictEqual(bigrams(''), []);
  assert.deepStrictEqual(bigrams('，。！'), []);
  assert.deepStrictEqual(bigrams(null), []);
});

console.log('\n=== 建索引（过滤规则）===');

t('**被 excluded 的图不进索引**（发不出去的不该参与）', () => {
  const idx = buildSceneIndex([row('有人吹牛时的嘲讽图', ['麻', 'excluded']), row('有人分享好消息时祝贺', ['乐'])]);
  assert.strictEqual(idx.count, 1);
  assert.ok(idx.items[0].row.note.includes('好消息'));
});

t('没 url 的不进索引', () => {
  const idx = buildSceneIndex([row('场景甲甲甲甲', [], { url: '' }), row('场景乙乙乙乙', [], { url: 'file:///x.png' })]);
  assert.strictEqual(idx.count, 0);
});

t('描述太短的不进索引（<4 字没信息量）', () => {
  const idx = buildSceneIndex([row('乐'), row('有人分享好消息时祝贺')]);
  assert.strictEqual(idx.count, 1);
});

t('空库 → count 0', () => {
  assert.strictEqual(buildSceneIndex([]).count, 0);
  assert.strictEqual(buildSceneIndex(null).count, 0);
});

console.log('\n=== 检索质量 ===');

const INDEX_ROWS = [
  row('有人吹牛说大话时表示不屑和嘲讽', ['麻'], { md5: 'A'.repeat(32) }),
  row('群友装逼吹牛时发图威胁要按下退群键', ['麻'], { md5: 'B'.repeat(32) }),
  row('朋友分享好消息时发图祝贺庆祝', ['乐'], { md5: 'C'.repeat(32) }),
  row('深夜 emo 时默默陪伴安慰', ['乐'], { md5: 'D'.repeat(32) }),
];
const idx = buildSceneIndex(INDEX_ROWS);

t('**「吹牛」类查询排在最前**（相对排序要对）', () => {
  const top = retrieveScenes(idx, '这人又在吹牛逼了', { topK: 2 });
  assert.ok(top.length >= 1);
  assert.ok(/吹牛|装逼/.test(top[0].row.note), `top1 是「${top[0].row.note}」`);
});

t('「分享好消息」类查询能命中祝贺那张', () => {
  const top = retrieveScenes(idx, '我升职了分享个好消息', { topK: 2 });
  assert.ok(top.some((x) => x.row.note.includes('好消息')), JSON.stringify(top.map((x) => x.row.note)));
});

t('**IDF 生效**：满大街的词不该主导排序', () => {
  // 三条都含「离谱」，只有一条含「分享好消息」
  const rows = [
    row('看到离谱言论时无语', [], { md5: '1'.repeat(32) }),
    row('看到离谱发言时震惊', [], { md5: '2'.repeat(32) }),
    row('有人分享离谱的好消息时祝贺', [], { md5: '3'.repeat(32) }),
  ];
  const i2 = buildSceneIndex(rows);
  // 「好消息」只在一条里 → idf 高；「离谱」满大街 → idf 低
  assert.ok(i2.idf('消息') > i2.idf('离谱'), `idf(消息)=${i2.idf('消息')} 应 > idf(离谱)=${i2.idf('离谱')}`);
  const top = retrieveScenes(i2, '我有个好消息', { topK: 1 });
  assert.ok(top[0].row.note.includes('好消息'), `top1 是「${top[0].row.note}」`);
});

t('topK 上限与默认', () => {
  const many = Array.from({ length: 30 }, (_, i) => row(`场景描述第${i}号测试用例`, [], { md5: String(i).padStart(32, '0') }));
  const i3 = buildSceneIndex(many);
  assert.strictEqual(retrieveScenes(i3, '场景描述', { topK: 5 }).length, 5);
  assert.ok(retrieveScenes(i3, '场景描述').length <= 8, '默认 8');
  assert.strictEqual(retrieveScenes(i3, '场景描述', { topK: 999 }).length <= 20, true, 'clamp 到 20');
});

t('空 query / 空索引 → 空结果', () => {
  assert.deepStrictEqual(retrieveScenes(idx, ''), []);
  assert.deepStrictEqual(retrieveScenes(idx, '，。'), []);
  assert.deepStrictEqual(retrieveScenes(null, '吹牛'), []);
  assert.deepStrictEqual(retrieveScenes({ count: 0, items: [], idf: () => 1 }, '吹牛'), []);
});

t('**零分不算命中**（完全没词重叠 ≠ 相关度低）', () => {
  // 2026-11-27 真机踩到：分数 0 时原来也放进候选，结果给模型 8 条随机场景，
  // 它当然输出 0（不发）—— 表现就是「表情永远发不出来」。
  const top = retrieveScenes(idx, '完全无关的一句话呀', { topK: 4 });
  assert.deepStrictEqual(top, [], '零分必须丢掉');
});

t('有词重叠时不过滤（精度交给 LLM）', () => {
  const top = retrieveScenes(idx, '吹牛', { topK: 4 });
  assert.ok(top.length > 0, '有重叠就该给候选');
  assert.ok(top.every((x) => x.score > 0));
});

t('显式传 minScore 才过滤', () => {
  const top = retrieveScenes(idx, '完全无关的一句话呀', { topK: 4, minScore: 0.99 });
  assert.deepStrictEqual(top, []);
});

console.log('\n=== 索引缓存 ===');

t('同批数据复用同一个索引（不重复建）', () => {
  const cache = createSceneIndexCache();
  const rows = [row('有人分享好消息时祝贺')];
  assert.strictEqual(cache('1', rows), cache('1', rows));
});

t('数据变了（updatedAt 变）就重建', () => {
  const cache = createSceneIndexCache();
  const a = cache('1', [row('场景甲甲甲甲', [], { updatedAt: 1 })]);
  const b = cache('1', [row('场景甲甲甲甲', [], { updatedAt: 2 })]);
  assert.notStrictEqual(a, b);
});

t('条数变了也重建', () => {
  const cache = createSceneIndexCache();
  const a = cache('1', [row('场景甲甲甲甲')]);
  const b = cache('1', [row('场景甲甲甲甲'), row('场景乙乙乙乙')]);
  assert.notStrictEqual(a, b);
});

t('不同账号各存各的', () => {
  const cache = createSceneIndexCache();
  const a = cache('111', [row('场景甲甲甲甲')]);
  const b = cache('222', [row('场景甲甲甲甲')]);
  assert.notStrictEqual(a, b);
});

console.log('\n=== 场景模式的 prompt ===');

t('**prompt 里带上候选场景，且编号从 1 开始**', () => {
  const sys = buildQuickSystem([], [{ note: '有人吹牛时嘲讽' }, { note: '分享好消息时祝贺' }]);
  assert.ok(sys.includes('1. 有人吹牛时嘲讽'));
  assert.ok(sys.includes('2. 分享好消息时祝贺'));
});

t('prompt 要求「勉强就别发」（防乱发）', () => {
  const sys = buildQuickSystem([], [{ note: 'x 场景描述' }]);
  assert.ok(/贴切|勉强/.test(sys), sys);
});

t('没有场景候选时退回分类模式', () => {
  const sys = buildQuickSystem(['麻', '乐'], []);
  assert.ok(sys.includes('1=麻'), sys);
  assert.ok(!sys.includes('可以发的表情'));
});

t('场景描述过长会被截断（控制 token）', () => {
  const sys = buildQuickSystem([], [{ note: 'x'.repeat(200) }]);
  const line = sys.split('\n').find((l) => l.startsWith('1. '));
  assert.ok(line.length <= 66, `实际 ${line.length} 字`);
});

console.log('\n=== 场景模式的解析 ===');

const S = [{ note: 'a' }, { note: 'b' }, { note: 'c' }];

t('0 → 不发', () => {
  assert.strictEqual(parseQuickVerdict('0', [], S).verdict, VERDICTS.reply);
});

t('1/3 → stickerIndex 0/2', () => {
  assert.strictEqual(parseQuickVerdict('1', [], S).stickerIndex, 0);
  assert.strictEqual(parseQuickVerdict('3', [], S).stickerIndex, 2);
});

t('**越界（9 > 3 条）→ verdict null**（不能瞎猜）', () => {
  assert.strictEqual(parseQuickVerdict('9', [], S).verdict, null);
});

t('**说「该发表情」但没序号 → 当正常回复**（场景模式不猜第一张）', () => {
  const r = parseQuickVerdict('该发表情', [], S);
  assert.strictEqual(r.verdict, VERDICTS.reply, '场景模式下绝不能随便发一张');
  assert.strictEqual(r.stickerIndex, undefined);
});

t('分类模式（无场景）仍然猜第一类（旧行为不变）', () => {
  const r = parseQuickVerdict('该发表情', ['麻', '乐']);
  assert.strictEqual(r.verdict, VERDICTS.sticker);
  assert.strictEqual(r.category, '麻');
});

t('R 仍判复读（两种模式都一样）', () => {
  // ⚠️ VERDICTS 的键是 `repeat`，值是 'repetition' —— 别写错成 VERDICTS.repetition（那是 undefined）
  assert.strictEqual(parseQuickVerdict('R', [], S).verdict, VERDICTS.repeat);
  assert.strictEqual(parseQuickVerdict('R', ['麻']).verdict, VERDICTS.repeat);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
