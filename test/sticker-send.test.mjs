// 表情「发图」（001 Task 2.8）的单元测试。
//
// 防的回归：
//   ① 挑到没有 url 的图（发出去等于没发，还占了一次冷却）
//   ② 挑到 file:// 的图（OneBot 侧读不到）
//   ③ 冷却不生效，连着刷图
//   ④ rate=0 还发表情（配置写着「从不发」却发了）
//   ⑤ 分类下没图却"假装"发了
//
// 跑法：node test/sticker-send.test.mjs
import assert from 'node:assert';
import { pickStickerForCategory, shouldSendSticker, stickerCategoriesFor } from '../src/stickers.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const row = (over = {}) => ({ id: 'x', url: 'https://p.qpic.cn/a.png', tags: ['乐'], ...over });

console.log('=== 挑图（pickStickerForCategory）===');

await t('按分类挑中对应 tag 的图', () => {
  const rows = [row({ id: 'a', tags: ['乐'] }), row({ id: 'b', tags: ['麻'] })];
  const p = pickStickerForCategory(rows, '乐', { random: () => 0 });
  assert.strictEqual(p.id, 'a');
});

await t('**没 url 的图不参与**（发不出去，等于没发）', () => {
  const rows = [row({ id: 'a', url: '' }), row({ id: 'b', tags: ['乐'], url: 'https://x/b.png' })];
  const p = pickStickerForCategory(rows, '乐', { random: () => 0 });
  assert.strictEqual(p.id, 'b');
});

await t('**file:// 不参与**（OneBot 侧读不到本地路径）', () => {
  const rows = [row({ id: 'a', url: 'file:///C:/x.png' })];
  assert.strictEqual(pickStickerForCategory(rows, '乐'), null);
});

await t('**分类下没图 → null**（不能返回空对象假装成功）', () => {
  assert.strictEqual(pickStickerForCategory([row({ tags: ['麻'] })], '乐'), null);
  assert.strictEqual(pickStickerForCategory([], '乐'), null);
});

await t('空分类名 / 坏输入 → null', () => {
  assert.strictEqual(pickStickerForCategory([row()], ''), null);
  assert.strictEqual(pickStickerForCategory(null, '乐'), null);
  assert.strictEqual(pickStickerForCategory([row()], '   '), null);
});

await t('随机源边界：0 → 第一张，1.0 → 最后一张（不越界）', () => {
  const rows = [row({ id: 'a' }), row({ id: 'b' }), row({ id: 'c' })];
  assert.strictEqual(pickStickerForCategory(rows, '乐', { random: () => 0 }).id, 'a');
  assert.strictEqual(pickStickerForCategory(rows, '乐', { random: () => 0.999 }).id, 'c');
  assert.strictEqual(pickStickerForCategory(rows, '乐', { random: () => 1 }).id, 'c');
  assert.strictEqual(pickStickerForCategory(rows, '乐', { random: () => -5 }).id, 'a');
});

await t('坏随机源（NaN）不崩', () => {
  const rows = [row()];
  const p = pickStickerForCategory(rows, '乐', { random: () => NaN });
  assert.ok(p, '应退回第一张');
});

await t('一张图有多个 tag，任一个匹配就算', () => {
  const rows = [row({ id: 'a', tags: ['乐', '麻'] })];
  assert.strictEqual(pickStickerForCategory(rows, '麻', { random: () => 0 }).id, 'a');
});

console.log('\n=== 发不发（shouldSendSticker）===');

const NOW = 1_800_000_000_000;

await t('**总开关关闭 → 不发**', () => {
  const r = shouldSendSticker({ enabled: false, rate: 1, now: NOW, random: () => 0 });
  assert.strictEqual(r.send, false);
  assert.ok(r.reason.includes('关闭'));
});

await t('**rate=0 → 从不发**（配置语义必须尊重）', () => {
  const r = shouldSendSticker({ rate: 0, now: NOW, random: () => 0 });
  assert.strictEqual(r.send, false);
  assert.ok(r.reason.includes('频率为 0'));
});

await t('rate=1 → 必发', () => {
  const r = shouldSendSticker({ rate: 1, now: NOW, random: () => 0.999 });
  assert.strictEqual(r.send, true, r.reason);
});

await t('**rate=0.5 → 掷骰子决定**（0.49 中 / 0.51 不中）', () => {
  assert.strictEqual(shouldSendSticker({ rate: 0.5, now: NOW, random: () => 0.49 }).send, true);
  assert.strictEqual(shouldSendSticker({ rate: 0.5, now: NOW, random: () => 0.51 }).send, false);
});

await t('**冷却中不发**（防连刷）', () => {
  const r = shouldSendSticker({ rate: 1, now: NOW, lastStickerAt: NOW - 5000, cooldownMs: 60000, random: () => 0.1 });
  assert.strictEqual(r.send, false);
  assert.ok(r.reason.includes('冷却'));
});

await t('冷却过了就发', () => {
  const r = shouldSendSticker({ rate: 1, now: NOW, lastStickerAt: NOW - 90000, cooldownMs: 60000, random: () => 0.1 });
  assert.strictEqual(r.send, true, r.reason);
});

await t('从没发过（lastStickerAt=0）不受冷却限制', () => {
  const r = shouldSendSticker({ rate: 1, now: NOW, lastStickerAt: 0, cooldownMs: 60000, random: () => 0.1 });
  assert.strictEqual(r.send, true, r.reason);
});

await t('cooldownMs=0 → 不冷却', () => {
  const r = shouldSendSticker({ rate: 1, now: NOW, lastStickerAt: NOW - 100, cooldownMs: 0, random: () => 0.1 });
  assert.strictEqual(r.send, true, r.reason);
});

await t('**冷却优先于掷骰子**（省一次无意义的随机）', () => {
  const r = shouldSendSticker({ rate: 1, now: NOW, lastStickerAt: NOW - 100, cooldownMs: 60000, random: () => 0 });
  assert.strictEqual(r.send, false);
  assert.ok(r.reason.includes('冷却'), 'reason 要说清是冷却挡的');
});

console.log('\n=== 分类 ∩ 库（stickerCategoriesFor 回归）===');

await t('库里有图有 tag → 出分类', async () => {
  const cats = await stickerCategoriesFor('1', {
    listStickers: async () => [row({ tags: ['乐'] }), row({ tags: ['麻'] })],
  });
  assert.ok(cats.includes('乐'));
  assert.ok(cats.includes('麻'));
});

await t('库空 → 空数组（不假装有分类）', async () => {
  assert.deepStrictEqual(await stickerCategoriesFor('1', { listStickers: async () => [] }), []);
});

await t('没注入 listStickers → 空数组', async () => {
  assert.deepStrictEqual(await stickerCategoriesFor('1', {}), []);
});

await t('listStickers 抛错 → 空数组（不崩）', async () => {
  const cats = await stickerCategoriesFor('1', { listStickers: async () => { throw new Error('boom'); } });
  assert.deepStrictEqual(cats, []);
});

await t('最多 9 个（快问快答只认一位数字编号）', async () => {
  const many = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'].map((t) => row({ tags: [t] }));
  const cats = await stickerCategoriesFor('1', { listStickers: async () => many });
  assert.ok(cats.length <= 9, `实际 ${cats.length}`);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
