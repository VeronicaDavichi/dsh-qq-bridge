// 表情库（SQLite）的回归测试 —— 007 REQ-10 / Task 5.2~5.4。
//
// 防的回归：
//   ① 同步把本地积累的 note / tags 冲掉（那是用户的成果）
//   ② 部分快照误当成完整快照，删掉还存在的表情
//   ③ 空数组 + complete 清空整个库（调用方拿不到合法数据时的灾难）
//   ④ 「重建描述」覆盖人工手写的 note（REQ-10 第 3 条硬约束）
//   ⑤ 重建分类偷偷改了 note（它是毫秒级的，不该碰 note）
//
// 跑法：node test/sticker-db.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  openStickerDb,
  syncStickers,
  listStickers,
  countStickers,
  retagStickers,
  stickersRedescribable,
  setStickerNote,
  noteSourceStats,
} from '../src/sticker-db.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    const ret = fn();
    if (ret && typeof ret.then === 'function') throw new Error('本文件用同步 t()');
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const ACC = '2751722562';

/** 每个用例一个干净库 */
function withDb(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stk-'));
  const { db, close } = openStickerDb(path.join(dir, 'sticker.db'));
  try {
    return fn(db);
  } finally {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** 造 SnowLuma 的返回条目 */
const item = (emojiId, over = {}) => ({
  emoji_id: emojiId,
  resId: over.resId ?? emojiId,
  url: over.url ?? `https://example.test/${emojiId}.gif`,
  md5: over.md5 ?? `MD5${emojiId}`,
  desc: over.desc ?? '',
});

console.log('=== 同步：增量合并 ===');

t('首次同步 3 张 → added=3', () => withDb((db) => {
  const r = syncStickers(db, ACC, [item('1'), item('2'), item('3')], { complete: true });
  assert.deepStrictEqual([r.added, r.updated, r.total], [3, 0, 3]);
}));

t('内容没变 → 不产生 update', () => withDb((db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  const r = syncStickers(db, ACC, [item('1')], { complete: true });
  assert.strictEqual(r.updated, 0);
  assert.strictEqual(r.added, 0);
}));

t('desc 变了 → 只更新那一条', () => withDb((db) => {
  syncStickers(db, ACC, [item('1'), item('2')], { complete: true });
  const r = syncStickers(db, ACC, [item('1'), item('2', { desc: '新备注' })], { complete: true });
  assert.strictEqual(r.updated, 1);
  assert.strictEqual(listStickers(db, ACC).find((s) => s.emojiId === '2').qqDesc, '新备注');
}));

t('**同步不冲掉 note / note_source / tags**', () => withDb((db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  setStickerNote(db, `${ACC}_1`, '手写的场景', 'manual');
  retagStickers(db, ACC, () => ['乐']);

  // 再同步一次（QQ 侧 desc 变了）
  syncStickers(db, ACC, [item('1', { desc: 'QQ 改备注了' })], { complete: true });

  const s = listStickers(db, ACC)[0];
  assert.strictEqual(s.note, '手写的场景', 'note 被同步冲掉了');
  assert.strictEqual(s.noteSource, 'manual');
  assert.deepStrictEqual(s.tags, ['乐'], 'tags 被同步冲掉了');
  assert.strictEqual(s.qqDesc, 'QQ 改备注了', 'QQ 备注该更新');
}));

t('多账号互不干扰', () => withDb((db) => {
  syncStickers(db, '111', [item('1')], { complete: true });
  syncStickers(db, '222', [item('2')], { complete: true });
  assert.strictEqual(countStickers(db, '111'), 1);
  assert.strictEqual(countStickers(db, '222'), 1);
  assert.strictEqual(listStickers(db, '111')[0].emojiId, '1');
}));

console.log('\n=== 同步：完整 vs 部分快照 ===');

t('**部分快照（complete:false）不删任何东西**', () => withDb((db) => {
  syncStickers(db, ACC, [item('1'), item('2'), item('3')], { complete: true });
  const r = syncStickers(db, ACC, [item('1')], { complete: false });
  assert.strictEqual(r.removed, 0);
  assert.strictEqual(countStickers(db, ACC), 3);
}));

t('完整快照会删掉 QQ 端已消失的', () => withDb((db) => {
  syncStickers(db, ACC, [item('1'), item('2')], { complete: true });
  const r = syncStickers(db, ACC, [item('1')], { complete: true });
  assert.strictEqual(r.removed, 1);
  assert.deepStrictEqual(listStickers(db, ACC).map((s) => s.emojiId), ['1']);
}));

t('**空数组 + complete:true 会清空**（所以调用方必须确认数据合法）', () => withDb((db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  const r = syncStickers(db, ACC, [], { complete: true });
  assert.strictEqual(r.removed, 1);
  assert.strictEqual(countStickers(db, ACC), 0);
}));

t('空数组 + complete:false 保留（这才是「拉不到数据」的安全姿势）', () => withDb((db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  syncStickers(db, ACC, [], { complete: false });
  assert.strictEqual(countStickers(db, ACC), 1);
}));

t('fetched 不是数组时不崩', () => withDb((db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  syncStickers(db, ACC, null, { complete: false });
  assert.strictEqual(countStickers(db, ACC), 1);
}));

t('条目缺 id 时跳过（不插空行）', () => withDb((db) => {
  const r = syncStickers(db, ACC, [{ url: 'x' }, item('2')], { complete: false });
  assert.strictEqual(r.added, 1);
}));

console.log('\n=== 重建分类：本地词典，不碰 note ===');

const derive = (note) => {
  const out = [];
  if (/炫耀|得意/.test(note)) out.push('典');
  if (/无语|麻了/.test(note)) out.push('麻');
  if (/笑|乐/.test(note)) out.push('乐');
  return out;
};

t('按 note 算出 tags', () => withDb((db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  setStickerNote(db, `${ACC}_1`, '得意地炫耀', 'auto');
  retagStickers(db, ACC, derive);
  assert.deepStrictEqual(listStickers(db, ACC)[0].tags, ['典']);
}));

t('**重建分类不改 note**', () => withDb((db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  setStickerNote(db, `${ACC}_1`, '得意地炫耀', 'manual');
  retagStickers(db, ACC, derive);
  assert.strictEqual(listStickers(db, ACC)[0].note, '得意地炫耀');
}));

t('note 为空 → tags 为空数组', () => withDb((db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  retagStickers(db, ACC, derive);
  assert.deepStrictEqual(listStickers(db, ACC)[0].tags, []);
}));

t('tags 没变化时不重复写（changed 只算真变的）', () => withDb((db) => {
  syncStickers(db, ACC, [item('1'), item('2')], { complete: true });
  setStickerNote(db, `${ACC}_1`, '得意地炫耀', 'auto');
  const first = retagStickers(db, ACC, derive);
  const second = retagStickers(db, ACC, derive);
  assert.ok(first.changed >= 1);
  assert.strictEqual(second.changed, 0, '第二次不该有变化');
}));

t('derive 返回空数组时清空旧 tags', () => withDb((db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  setStickerNote(db, `${ACC}_1`, '得意', 'auto');
  retagStickers(db, ACC, derive);
  retagStickers(db, ACC, () => []);
  assert.deepStrictEqual(listStickers(db, ACC)[0].tags, []);
}));

console.log('\n=== 重建描述：manual 保护 ===');

t('**manual 的 note 不能被 auto 覆盖**', () => withDb((db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  assert.strictEqual(setStickerNote(db, `${ACC}_1`, '我写的', 'manual'), true);
  assert.strictEqual(setStickerNote(db, `${ACC}_1`, '模型想改', 'auto'), false);
  assert.strictEqual(listStickers(db, ACC)[0].note, '我写的');
}));

t('auto 的 note 能被再次 auto 覆盖', () => withDb((db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  setStickerNote(db, `${ACC}_1`, '第一版', 'auto');
  assert.strictEqual(setStickerNote(db, `${ACC}_1`, '第二版', 'auto'), true);
  assert.strictEqual(listStickers(db, ACC)[0].note, '第二版');
}));

t('manual 能覆盖 auto（人比模型优先）', () => withDb((db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  setStickerNote(db, `${ACC}_1`, '模型版', 'auto');
  assert.strictEqual(setStickerNote(db, `${ACC}_1`, '人改的', 'manual'), true);
  assert.strictEqual(listStickers(db, ACC)[0].noteSource, 'manual');
}));

t('**可重建列表里不含 manual**', () => withDb((db) => {
  syncStickers(db, ACC, [item('1'), item('2'), item('3')], { complete: true });
  setStickerNote(db, `${ACC}_1`, 'auto 的', 'auto');
  setStickerNote(db, `${ACC}_2`, '手写的', 'manual');
  // 3 号没写过 note
  const ids = stickersRedescribable(db, ACC).map((s) => s.emojiId);
  assert.deepStrictEqual(ids, ['1', '3']);
}));

t('来源统计对得上', () => withDb((db) => {
  syncStickers(db, ACC, [item('1'), item('2'), item('3')], { complete: true });
  setStickerNote(db, `${ACC}_1`, 'a', 'auto');
  setStickerNote(db, `${ACC}_2`, 'b', 'manual');
  assert.deepStrictEqual(noteSourceStats(db, ACC), { auto: 1, manual: 1, none: 1 });
}));

console.log('\n=== 建库与健壮性 ===');

t('重复打开同一个库不炸（幂等建表）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stk2-'));
  const p = path.join(dir, 's.db');
  const a = openStickerDb(p);
  a.close();
  const b = openStickerDb(p);
  assert.strictEqual(countStickers(b.db, ACC), 0);
  b.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

t('目录不存在时自动创建', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stk3-'));
  const deep = path.join(dir, 'a', 'b', 'c', 's.db');
  const { db, close } = openStickerDb(deep);
  assert.ok(fs.existsSync(deep));
  close();
  fs.rmSync(dir, { recursive: true, force: true });
});

t('坏 tags JSON （人工改坏库）时当空标签，不崩', () => withDb((db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  db.prepare('UPDATE sticker SET tags = ? WHERE id = ?').run('这不是 JSON', `${ACC}_1`);
  assert.deepStrictEqual(listStickers(db, ACC)[0].tags, []);
}));

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
