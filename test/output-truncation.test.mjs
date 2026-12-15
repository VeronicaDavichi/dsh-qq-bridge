// 输出超出 burstMax 时的切分回归保护（2026-12-15）。
//
// ## 语义（主人两次反馈后的最终版）
//
// - **只有回车太多**（非空行数 > burstMax）才按行**均分**到 burstMax 条；
// - 普通多句话（同一行/行数不超过 burstMax）**不逐句均分**：
//   前 burstMax-1 条照常，剩余句子全部并入最后一条；
// - 两种都**不丢后文**、不追加「…」；单条可能超过 maxChars（保内容优先）；
// - `splitReplyInfo` 的 `truncated` 恒为 false、`droppedChars` 恒为 0。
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

const LONG =
  '这幅画真好看，像一幅古典肖像。\n\n' +
  '画中是一位棕发蓝眼的女子，侧身回望。头饰是她身上最吸引人的细节。\n\n' +
  '她穿着柔和的浅蓝色衣裙。\n\n' +
  '你是想让我做点什么吗？';

const MENTION_REPLY = [
  '收到，我被 @ 了但没看到具体内容 😅',
  '乌角鲨在大群（505456846）里圈了我一下，没说要干嘛。可能是：',
  '- 想让我看群里的某条消息',
  '- 手滑了',
  '- 有事但没打完',
  '有事直接说就行，需要我做什么？',
].join('\n');

const allChars = (parts) => parts.join('').replace(/\s+/g, '');

console.log('=== 回车太多（非空行数 > burstMax）：按行均分，不丢后文 ===');

t('**burstMax=2：长回复 4 行 → 2 条、内容完整、末尾没有 `…`**', () => {
  const cut = splitReply(LONG, { burstMax: 2, maxChars: 300 });
  assert.strictEqual(cut.length, 2);
  assert.ok(!cut[cut.length - 1].endsWith('…'), '不该再加假省略号');
  const all = allChars(cut);
  for (const key of ['浅蓝色衣裙', '你是想让我做点什么吗', '头饰']) {
    assert.ok(all.includes(key), `丢了内容：${key}`);
  }
});

t('**真机那条 89 字 6 行：分 2 条且一条不丢**', () => {
  const cut = splitReply(MENTION_REPLY, { burstMax: 2, maxChars: 300 });
  assert.strictEqual(cut.length, 2);
  const all = allChars(cut);
  for (const key of ['收到，我被', '没说要干嘛', '可能是', '手滑了', '有事直接说就行']) {
    assert.ok(all.includes(key), `丢了内容：${key}`);
  }
  assert.ok(!cut.some((p) => p.endsWith('…')), '不该出现截断省略号');
});

t('**四行 burstMax=2 → 每两条一组**', () => {
  assert.deepStrictEqual(
    splitReply('第一行\n第二行\n第三行\n第四行', { burstMax: 2, maxChars: 300 }),
    ['第一行\n第二行', '第三行\n第四行'],
  );
});

t('**带句号的行也按行保留换行边界**', () => {
  assert.deepStrictEqual(
    splitReply('甲。\n乙。\n丙。\n丁。', { burstMax: 2, maxChars: 300 }),
    ['甲。\n乙。', '丙。\n丁。'],
  );
});

t('三行 burstMax=2 → 一行 + 两行（不丢行）', () => {
  assert.deepStrictEqual(
    splitReply('第一行\n第二行\n第三行', { burstMax: 2, maxChars: 300 }),
    ['第一行', '第二行\n第三行'],
  );
});

console.log('\n=== 回车不多：不逐句均分，前几条照常、剩余并入最后一条 ===');

t('**四句同一行 burstMax=2 → 不是 2+2 均分，而是 1 句 + 3 句**', () => {
  assert.deepStrictEqual(
    splitReply('甲。乙。丙。丁。', { burstMax: 2, maxChars: 300 }),
    ['甲。', '乙。丙。丁。'],
  );
});

t('**六句同一行 burstMax=3 → 1+1+4，不逐句均分**', () => {
  assert.deepStrictEqual(
    splitReply('甲。乙。丙。丁。戊。己。', { burstMax: 3, maxChars: 300 }),
    ['甲。', '乙。', '丙。丁。戊。己。'],
  );
});

t('三句 burstMax=2 → 1 句 + 2 句（同上）', () => {
  assert.deepStrictEqual(splitReply('甲。乙。丙。', { burstMax: 2, maxChars: 300 }), ['甲。', '乙。丙。']);
});

t('splitReplyInfo 标记 merged=true、truncated=false、droppedChars=0', () => {
  const info = splitReplyInfo('甲。乙。丙。丁。', { burstMax: 2, maxChars: 300 });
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

console.log('\n=== 超 maxChars 也不丢，但不逐句均分 ===');

t('**单行 100 句 / 600 字、maxChars=30、burstMax=2 → 仍有 2 条且一句不丢**', () => {
  const long = '这是一句话。'.repeat(100);
  const info = splitReplyInfo(long, { burstMax: 2, maxChars: 30 });
  assert.strictEqual(info.parts.length, 2);
  assert.strictEqual(info.truncated, false, '不能标记 truncated');
  assert.strictEqual(info.droppedChars, 0);
  const all = allChars(info.parts);
  assert.strictEqual((all.match(/这是一句话/g) || []).length, 100, '必须一句不丢');
  assert.ok(!info.parts.some((p) => p.endsWith('…')), '不加省略号');
});

t('**单行 100 句:不是均分（第一条 1 句，后面 99 句全并进最后一条）**', () => {
  const long = '这是一句话。'.repeat(100);
  const info = splitReplyInfo(long, { burstMax: 2, maxChars: 30 });
  assert.strictEqual(info.parts[0].length, 6, `第一条应只有第一句，实际 ${info.parts[0].length}`);
  assert.strictEqual(info.parts[1].length, 594, `剩余应全部并入最后一条，实际 ${info.parts[1].length}`);
});

t('buildOutgoing 透传：长内容不截断、不丢字、不逐句均分', () => {
  const r = buildOutgoing('这是一句话。'.repeat(100), { send: { burstMax: 2, maxChars: 30, fallback: '嗯' } });
  assert.strictEqual(r.truncated, false);
  assert.strictEqual(r.droppedChars, 0);
  assert.strictEqual(r.parts.length, 2);
  assert.strictEqual(allChars(r.parts).length, 600);
  assert.ok(r.parts[0].length < r.parts[1].length, '普通句子不该被均分');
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

t('**不再有「丢弃末尾」的截断逻辑/日志**（保内容优先）', () => {
  assert.ok(!/丢弃末尾/.test(SRC), 'index.js 里还留着丢弃末尾的日志');
  assert.ok(!/内容被截断/.test(SRC), 'index.js 里还留着截断日志');
});

t('splitReplyInfo 只用「行数 > burstMax」触发均分，且有自然并入分支', () => {
  const out = fs.readFileSync(new URL('../src/output.js', import.meta.url), 'utf8');
  assert.ok(/function balanceInto/.test(out));
  assert.ok(/if \(lines\.length > burstMax\)/.test(out), '缺少回车太多的判断');
  assert.ok(/balanceInto\(lines, burstMax/.test(out), '应按行均分');
  assert.ok(/const head = wrapped\.slice\(0, burstMax - 1\)/.test(out), '缺少自然并入分支');
  assert.ok(/droppedChars: 0/.test(out), 'droppedChars 应该恒为 0');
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
