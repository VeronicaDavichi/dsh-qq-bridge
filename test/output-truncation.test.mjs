// 输出超长时的「温和合并」回归保护（2026-12-15）。
//
// ## 真事
//
// 主人在 QQ 里看到机器人发：
//
//     收到，我被 @ 了但没看到具体内容 😅
//     乌角鲨在大群（505456846）里圈了我一下，没说要干嘛。…
//
// 模型实际输出了 7 条 / 89 字，`splitReply` 按 burstMax=2 只留前 2 条，
// 在第二条末尾加了个「…」。主人：「截断的方式过于粗暴」。
//
// ## 现在的语义
//
// - 句子超过 burstMax 时，多出来的句子**并入最后一条**（不超过 maxChars 时内容不丢）
// - 不再往末尾追加「…」
// - 只有最后一条也超过 maxChars 时，才丢弃末尾装不下的句子；
//   这时 `splitReplyInfo` 返回 `truncated: true` 和 `droppedChars`
// - 日志仍然要打出实际发送的每一条，丢弃时也单独记一条
//
// 跑法：node test/output-truncation.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import { splitReply, splitReplyInfo, buildOutgoing } from '../src/output.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const SRC = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');

// 之前的图片分析长文骨架
const LONG =
  '这幅画真好看，像一幅古典肖像。\n\n' +
  '画中是一位棕发蓝眼的女子，侧身回望。头饰是她身上最吸引人的细节。\n\n' +
  '她穿着柔和的浅蓝色衣裙。\n\n' +
  '你是想让我做点什么吗？';

// 真机那条 89 字的回复
const MENTION_REPLY = [
  '收到，我被 @ 了但没看到具体内容 😅',
  '乌角鲨在大群（505456846）里圈了我一下，没说要干嘛。可能是：',
  '- 想让我看群里的某条消息',
  '- 手滑了',
  '- 有事但没打完',
  '有事直接说就行，需要我做什么？',
].join('\n');

console.log('=== 超出 burstMax：并入最后一条，不再粗暴截断 ===');

t('**burstMax=2：长回复仍是 2 条、内容完整、末尾没有 `…`**', () => {
  const cut = splitReply(LONG, { burstMax: 2, maxChars: 300 });
  assert.strictEqual(cut.length, 2);
  assert.ok(!cut[cut.length - 1].endsWith('…'), '不该再加假省略号');
  const all = cut.join('');
  for (const key of ['浅蓝色衣裙', '你是想让我做点什么吗？', '头饰']) {
    assert.ok(all.includes(key), `丢了内容：${key}`);
  }
});

t('**真机那条 89 字：第 2 条把剩余句子全并进来**', () => {
  const cut = splitReply(MENTION_REPLY, { burstMax: 2, maxChars: 300 });
  assert.strictEqual(cut.length, 2);
  assert.strictEqual(cut[0], '收到，我被 @ 了但没看到具体内容 😅');
  assert.ok(cut[1].includes('没说要干嘛'), '第二条没接上');
  assert.ok(cut[1].includes('有事直接说就行，需要我做什么？'), '末尾内容丢了');
  assert.ok(!cut[1].endsWith('…'), '不该出现截断省略号');
});

t('splitReplyInfo 标记 merged=true、truncated=false、droppedChars=0', () => {
  const info = splitReplyInfo(MENTION_REPLY, { burstMax: 2, maxChars: 300 });
  assert.strictEqual(info.merged, true);
  assert.strictEqual(info.truncated, false);
  assert.strictEqual(info.droppedChars, 0);
});

t('不设上限时完整版才会拆成多条（用来对比）', () => {
  const all = splitReply(LONG, { burstMax: 999, maxChars: 300 });
  assert.ok(all.length > 2, '完整版应该不止 2 条');
  assert.ok(all.join('').includes('浅蓝色衣裙'));
});

t('burstMax=1：合成一条完整内容', () => {
  const cut = splitReply('甲。乙。丙。', { burstMax: 1, maxChars: 300 });
  assert.deepStrictEqual(cut, ['甲。乙。丙。']);
});

console.log('\n=== 只有单条也放不下时才丢弃末尾 ===');

t('**超 maxChars 才截断，并如实标记 truncated / droppedChars**', () => {
  const long = '这是一句话。'.repeat(100); // 600 字，单句 6 字
  const info = splitReplyInfo(long, { burstMax: 2, maxChars: 30 });
  assert.strictEqual(info.parts.length, 2);
  assert.ok(info.truncated, '应标记 truncated');
  assert.ok(info.droppedChars > 0, '应统计丢弃字数');
  assert.ok(info.parts.every((p) => p.length <= 30), '每条仍须 <= maxChars');
  assert.ok(!info.parts[info.parts.length - 1].endsWith('…'), '不加省略号');
});

t('**合并后的最后一条不超 maxChars 就不算截断**', () => {
  const info = splitReplyInfo('甲。乙。丙。丁。', { burstMax: 2, maxChars: 300 });
  assert.strictEqual(info.parts.length, 2);
  assert.strictEqual(info.parts[1], '乙。丙。丁。');
  assert.strictEqual(info.truncated, false);
});

t('buildOutgoing 透传 truncated 诊断信息', () => {
  const r = buildOutgoing('这是一句话。'.repeat(100), { send: { burstMax: 2, maxChars: 30, fallback: '嗯' } });
  assert.strictEqual(r.truncated, true);
  assert.ok(r.droppedChars > 0);
});

t('内容本来就不多时不该有任何标记', () => {
  const short = splitReply('好', { burstMax: 2, maxChars: 300 });
  assert.deepStrictEqual(short, ['好']);
});

console.log('\n=== 可观测性：日志必须能核对实际内容 ===');

t('**日志要打出实际发出去的每一条**', () => {
  assert.ok(
    /parts\.map\(\(p\) => `「\$\{p\}」`\)\.join/.test(SRC),
    '日志没打发送内容',
  );
});

t('**真正丢弃内容时要单独记一条**（带 burstMax 和丢了多少字）', () => {
  assert.ok(/内容被截断/.test(SRC), '没有截断日志');
  assert.ok(/丢弃末尾 \$\{droppedChars\} 字/.test(SRC), '没记丢弃了多少字');
  assert.ok(!/截断标记，不是模型写的/.test(SRC), '旧的「…」截断日志应已删除');
});

t('日志不再用「不设上限跑一遍」来推断截断（那会把合并误报成截断）', () => {
  assert.ok(!/burstMax: 999/.test(SRC), '还留着旧的 burstMax: 999 对照');
  assert.ok(/splitReplyInfo/.test(fs.readFileSync(new URL('../src/output.js', import.meta.url), 'utf8')));
});

console.log('\n=== 反假绿 ===');

t('splitReply 仍然是纯函数（没被塞进日志副作用）', () => {
  const out = fs.readFileSync(new URL('../src/output.js', import.meta.url), 'utf8');
  assert.ok(!/console\.|log\(/.test(out.split('export function splitReplyInfo')[1].slice(0, 1800)), 'splitReplyInfo 里混进了日志');
});

t('LONG 这条测试文本确实够长（否则截断测试是空过）', () => {
  assert.ok(LONG.length > 60, `只有 ${LONG.length} 字`);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
