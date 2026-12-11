// 「实际发出去的内容要能被核对」—— 2026-12-11 主人报的可观测性缺口。
//
// ## 真事
//
// 主人在 QQ 里看到机器人发：
//
//     画中是一位棕发蓝眼的女子，侧身回望。…
//
// 问「为什么会有三个点」，而且「我在 dsh 这边看不到这个」。
//
// ## 查出来的真相
//
// 1. 模型实际输出是**完整长文**（212 tokens，几百字）——
//    会话文件里 `assistant/message` 存的是这个原文。
// 2. 发到 QQ 的是 `splitReply` 处理后的版本：切成多条 → `burstMax` 只留前 2 条 →
//    最后一条末尾加 `…` 表示截断。
// 3. 日志当时只有「已回复 2 条 / 34 字」，**没有内容** ——
//    所以两边的差异无从核对。
//
// 15 + 19 = 34 字，和日志完全对上。
//
// ## 这组测试钉什么
//
// - 截断行为本身是对的（2026-11-24 的决策：拼成一条墙更难看）
// - **但截断必须可见**：日志要打「实际发了哪几条」+「有没有被截断」
//
// 跑法：node test/output-truncation.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import { splitReply } from '../src/output.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const SRC = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');

// 真机那条回复的骨架
const LONG =
  '这幅画真好看，像一幅古典肖像。\n\n' +
  '画中是一位棕发蓝眼的女子，侧身回望。头饰是她身上最吸引人的细节。\n\n' +
  '她穿着柔和的浅蓝色衣裙。\n\n' +
  '你是想让我做点什么吗？';

console.log('=== 截断行为（设计如此，不是 bug）===');

t('**burstMax=2 会把长回复砍成 2 条，末尾加 `…`**', () => {
  const cut = splitReply(LONG, { burstMax: 2, maxChars: 300 });
  assert.strictEqual(cut.length, 2);
  assert.ok(cut[1].endsWith('…'), '末尾没有截断标记 —— 用户会以为模型自己写了省略号');
});

t('不设上限时内容是完整的（用来对比）', () => {
  const all = splitReply(LONG, { burstMax: 999, maxChars: 300 });
  assert.ok(all.length > 2, '完整版应该不止 2 条');
  assert.ok(!all[all.length - 1].endsWith('…'));
  assert.ok(all.join('').includes('浅蓝色衣裙'));
});

t('**真机那 34 字能精确复现**（15 + 19）', () => {
  const cut = splitReply(LONG, { burstMax: 2, maxChars: 300 });
  const total = cut.reduce((n, p) => n + p.length, 0);
  // 真机日志：「已回复 2 条 / 34 字」
  assert.strictEqual(total, 34, `实际 ${total} 字：${JSON.stringify(cut)}`);
  assert.strictEqual(cut[0], '这幅画真好看，像一幅古典肖像。');
  assert.strictEqual(cut[1], '画中是一位棕发蓝眼的女子，侧身回望。…');
});

t('burstMax=1 时只剩一条，也带 `…`', () => {
  const cut = splitReply(LONG, { burstMax: 1, maxChars: 300 });
  assert.strictEqual(cut.length, 1);
  assert.ok(cut[0].endsWith('…'));
});

t('内容本来就不多时**不该**加 `…`', () => {
  const short = splitReply('好', { burstMax: 2, maxChars: 300 });
  assert.ok(!short[0].endsWith('…'), '短回复被误加省略号');
});

console.log('\n=== 可观测性：日志必须能核对实际内容 ===');

t('**日志要打出实际发出去的每一条**', () => {
  // 原来只有「已回复 2 条 / 34 字」，没有内容 —— 无从核对
  assert.ok(
    /parts\.map\(\(p\) => `「\$\{p\}」`\)\.join/.test(SRC),
    '日志没打发送内容',
  );
});

t('**截断时要单独记一条**（说明「…」是截断标记）', () => {
  assert.ok(/内容被截断/.test(SRC), '没有截断日志');
  assert.ok(
    /是截断标记，不是模型写的/.test(SRC),
    '没说清「…」是谁加的 —— 这是主人最困惑的点',
  );
});

t('截断日志要带 burstMax 的值（方便判断该调哪个配置）', () => {
  assert.ok(/按 burstMax=\$\{cap\}/.test(SRC), '没打出 burstMax');
});

t('截断检测用「不设上限」的对照结果', () => {
  assert.ok(/burstMax: 999/.test(SRC), '没用 999 做对照');
});

console.log('\n=== 反假绿 ===');

t('splitReply 仍然是纯函数（没被塞进日志副作用）', () => {
  const out = fs.readFileSync(new URL('../src/output.js', import.meta.url), 'utf8');
  assert.ok(!/console\.|log\(/.test(out.split('export function splitReply')[1].slice(0, 1500)), 'splitReply 里混进了日志');
});

t('LONG 这条测试文本确实够长（否则截断测试是空过）', () => {
  assert.ok(LONG.length > 60, `只有 ${LONG.length} 字`);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
