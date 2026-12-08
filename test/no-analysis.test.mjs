// 「模型不许分析对话」的回归保护（2026-12-08）。
//
// ## 真事
//
// 机器人终于在群里说话了，但说的内容是：
//
// > 「看起来他就是随口开个玩笑，意思是自己的鱼（或者自己）心里有太多想说的话，
// >   多到不敢让群里人看见。」
//
// 主人原话：「她怎么连分析都往上放啊我不行了」。
//
// ## 根因（两层都没生效）
//
// ① `buildPromptHint()` —— 「有人 @ 了你，直接说话」这句提示，从 001 就写好了，
//    **生产代码一次都没调用过**（只在单测里用）。模型从没见过这句。
// ② persona 里只说了「不要复述对方说了什么」，**没说「不要分析」** ——
//    分析和复述是两回事，模型钻了这个空子。
//
// ## 这组测试钉什么
//
// - persona 里有明确的「不许分析」条款
// - `buildPromptHint` 每一档都带「不要分析」
// - **`buildPromptHint` 真的被生产代码调用了**（这条最重要，防它再变回死代码）
//
// 跑法：node test/no-analysis.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import { buildPromptHint } from '../src/hidden.js';
import { DEFAULT_PERSONA } from '../src/persona.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

console.log('=== persona 必须明确禁止分析 ===');

t('**人设里有「不许分析」这一条**', () => {
  assert.ok(/不许分析/.test(DEFAULT_PERSONA), '人设里没写「不许分析」');
});

t('人设点名了要禁止的具体句式（看起来他是…/意思是…）', () => {
  assert.ok(/看起来他是/.test(DEFAULT_PERSONA), '没点名「看起来他是」这种句式');
  assert.ok(/意思是/.test(DEFAULT_PERSONA), '没点名「意思是」');
});

t('人设里说了「你就在这段聊天里，不是在分析它」', () => {
  assert.ok(/你\*\*就在\*\*这段聊天里/.test(DEFAULT_PERSONA) || /就在.*聊天里/.test(DEFAULT_PERSONA));
});

t('保留原有约束（别为了加这条删了别的）', () => {
  assert.ok(/禁止客服腔/.test(DEFAULT_PERSONA));
  assert.ok(/不要分点/.test(DEFAULT_PERSONA));
  assert.ok(/你没有能力/.test(DEFAULT_PERSONA));
});

console.log('\n=== buildPromptHint 每一档都带「不要分析」 ===');

for (const reason of ['atMention', 'private', 'poke', 'keyword:猫', 'probability', 'anyMessage']) {
  t(`${reason} 的提示里带「不要分析」`, () => {
    const out = buildPromptHint({}, reason);
    assert.ok(out.includes('不要分析'), `「${out}」里没有`);
    assert.ok(out.startsWith('（') && out.endsWith('）'), '格式应该被全角括号包住');
  });
}

t('未知 reason 也不崩（返回通用提示）', () => {
  const out = buildPromptHint({}, 'some-new-reason-from-未来');
  assert.ok(out.includes('不要分析'));
});

t('reason 是 null / undefined 不崩', () => {
  assert.doesNotThrow(() => buildPromptHint({}, null));
  assert.doesNotThrow(() => buildPromptHint({}, undefined));
});

console.log('\n=== 最重要：buildPromptHint 必须真的被调用 ===');

const SRC = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');

t('**index.js 里调用了 buildPromptHint**（防它再变回死代码）', () => {
  // 2026-12-08 之前：这个函数有 3 条单测、生产代码 0 调用 —— 测试全绿、功能从来没有
  assert.ok(
    /buildPromptHint\s*\(/.test(SRC),
    'buildPromptHint 又变成死代码了 —— 模型会重新开始分析聊天记录',
  );
});

t('它被真的注入进隐藏层（内容最终交给 injectHiddenContext）', () => {
  // 2026-12-08：原来是 `injectHiddenContext(session, buildPromptHint(...))` 直接调；
  // 后来把「别分析」和「你是谁」合成一句 hiddenNote 一起注入，所以这里
  // 改成检查**数据流**：buildPromptHint 的结果进了那个被注入的数组。
  const i = SRC.indexOf('buildPromptHint(msg, reason)');
  assert.ok(i > 0, '找不到 buildPromptHint 调用');
  const seg = SRC.slice(i, i + 700);
  assert.ok(/injectHiddenContext\s*\(/.test(seg), '调用了但没注入 —— 等于没调用');
  assert.ok(/\.filter\(Boolean\)/.test(seg) || /\.join\(/.test(seg), '应该拼成一句再注入');
});

t('注入带了 `hasSystemHead` 守卫（首轮注入会让 session corrupt）', () => {
  const i = SRC.indexOf('buildPromptHint(msg, reason)');
  assert.ok(i > 0, '找不到注入点');
  const before = SRC.slice(Math.max(0, i - 400), i);
  assert.ok(/hasSystemHead\(session\)/.test(before), '没有 hasSystemHead 守卫 —— 首轮会 corrupt');
});

t('注入包在 try 里（提示词失败不能拖垮这一轮）', () => {
  const i = SRC.indexOf('buildPromptHint(msg, reason)');
  const before = SRC.slice(Math.max(0, i - 600), i);
  assert.ok(/try\s*\{/.test(before), '没有 try 包裹');
});

console.log('\n=== 反假绿 ===');

t('DEFAULT_PERSONA 非空且够长（否则上面的正则可能匹配空气）', () => {
  assert.ok(typeof DEFAULT_PERSONA === 'string');
  assert.ok(DEFAULT_PERSONA.length > 300, `只有 ${DEFAULT_PERSONA.length} 字`);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
