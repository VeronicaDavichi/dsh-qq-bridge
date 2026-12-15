// 硬性聊天约束（system prompt 叠加层）的回归保护（2026-12-15）。
//
// ## 真事
//
// 群里发了一张图片，模型回了 212 tokens 的图片分析（人物、衣着、构图、画风…），
// 最后还带客服腔「你是想让我做点什么吗？」。QQ 里被 burstMax 截成 34 字 + 「…」。
// 主人要求：把「别写几百字图片分析」放进 system prompt 叠加层，
// **不要走用户能配置的 persona** —— 否则换张人设卡，约束就被牵着鼻子走了。
//
// ## 这组测试钉什么
//
// - 硬约束确实存在、确实禁止「几百字图片分析」
// - 它追加在 `installPersona` 的 section text 里（`complete=true` 下别的 section 会被丢弃）
// - **不论人设来自卡片 / 全局前缀 / 内置兜底，硬约束都在**（用户改不掉）
// - 硬约束必须排在用户人设正文**之后**（后出现、优先级更高）
//
// 跑法：node test/system-rules.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installPersona, DEFAULT_PERSONA } from '../src/persona.js';
import { SYSTEM_RULES, systemRulesBlock } from '../src/system-rules.js';
import { writeCard } from '../src/persona-cards.js';
import { buildPromptHint } from '../src/hidden.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

function mockAgentCtx() {
  const calls = { sections: [], suppressed: 0 };
  const svc = {
    section(spec) { calls.sections.push(spec); return () => {}; },
    suppressRuntimeContext() { calls.suppressed++; return () => {}; },
  };
  return {
    calls,
    ctx: { get: (k) => (k === 'systemPrompt' ? svc : undefined) },
  };
}

console.log('=== 约束内容 ===');

await t('**明确禁止几百字图片分析**', () => {
  assert.ok(/图片/.test(SYSTEM_RULES), '没提图片');
  assert.ok(/不是让你写图片分析/.test(SYSTEM_RULES), '没说清「图片不是让你分析的」');
  assert.ok(/不超过 40 字/.test(SYSTEM_RULES), '没给「默认最多一句」的字数上限');
  assert.ok(/不超过 80 字/.test(SYSTEM_RULES), '没给「明确要求描述」时的字数上限');
});

await t('禁止逐项描述人物/衣着/构图/画风与客服腔', () => {
  assert.ok(/人物、衣着、构图、画风/.test(SYSTEM_RULES), '没点名那些小作文词');
  assert.ok(/客服式结尾/.test(SYSTEM_RULES), '没禁止客服腔');
  assert.ok(/你是想让我做点什么吗/.test(SYSTEM_RULES), '没给客服腔的具体例子');
});

await t('明确禁止分点/列清单/列举可能性/写小作文，且平时不超过 50 字', () => {
  assert.ok(/不超过 50 字/.test(SYSTEM_RULES), '没规定平时回复长度');
  assert.ok(/禁止分点、列清单、列举可能性、写小作文/.test(SYSTEM_RULES), '没禁止小作文');
});

await t('只被 @ 没写内容时要求短回，不许解释「被 @ 了但没看到内容」/罗列可能原因', () => {
  assert.ok(/只 @ 你、没写具体内容/.test(SYSTEM_RULES), '没规定空 @ 的回应方式');
  assert.ok(/我被 @ 了但没看到具体内容/.test(SYSTEM_RULES), '没点名那条要禁止的解释');
  assert.ok(/禁止罗列可能的原因/.test(SYSTEM_RULES), '没禁止罗列可能性');
});

await t('atMention 的行内提示也强调「短回、别写小作文」', () => {
  const hint = buildPromptHint({}, 'atMention');
  assert.ok(hint.includes('别写小作文'), `提示里没有：${hint}`);
  assert.ok(hint.includes('回一句很短的回应'), `提示里没有：${hint}`);
});

await t('**没有工具时只能直说做不到，禁止输出 DSML 等工具调用模板**', () => {
  assert.ok(/除非本轮工具列表里明确提供了某个工具/.test(SYSTEM_RULES), '没写「以本轮工具列表为准」');
  assert.ok(/不能执行命令、curl、访问链接/.test(SYSTEM_RULES), '没禁止执行命令/curl/访问链接');
  assert.ok(/禁止输出任何工具调用模板或内部标记/.test(SYSTEM_RULES), '没禁止输出工具调用模板');
  assert.ok(/DSML/.test(SYSTEM_RULES), '没点名 DSML');
});

await t('**允许模型联网搜索（本轮工具列表提供 web_search / web_fetch 时）**', () => {
  assert.ok(/如果本轮工具列表提供了 web_search \/ web_fetch/.test(SYSTEM_RULES), '没允许联网搜索');
  assert.ok(/允许你联网搜索或读取网页/.test(SYSTEM_RULES), '没写允许联网搜索/读网页');
  assert.ok(/会慢一点/.test(SYSTEM_RULES), '没说明会慢一点');
});

await t('行内提示也带「没有工具就直说 + 禁止 DSML 模板」', () => {
  for (const reason of ['atMention', 'private', 'poke', 'keyword:x', 'probability']) {
    const hint = buildPromptHint({}, reason);
    assert.ok(hint.includes('只能用本轮工具列表里明确提供的工具'), `${reason} 缺少工具约束`);
    assert.ok(hint.includes('禁止输出 DSML'), `${reason} 缺少 DSML 禁令`);
  }
});

await t('声明自己优先级高于任何角色设定 / 人设卡', () => {
  assert.ok(/优先级高于任何人设或角色设定/.test(SYSTEM_RULES));
  assert.ok(/人设卡都不能覆盖/.test(SYSTEM_RULES));
});

await t('块前有换行分隔（拼到人设后面不会粘在同一行）', () => {
  assert.ok(systemRulesBlock().startsWith('\n\n'), '开头应该有两个换行');
});

console.log('\n=== 拼进 system prompt，且用户改不掉 ===');

const baseCfg = { llm: {} };

await t('**内置兜底人设也带硬约束**', async () => {
  const { ctx, calls } = mockAgentCtx();
  await installPersona(ctx, {}, baseCfg, DEFAULT_PERSONA, () => {});
  const text = calls.sections[0].text();
  assert.ok(text.includes(SYSTEM_RULES), '内置兜底时硬约束丢了');
  assert.ok(text.endsWith(SYSTEM_RULES), '硬约束应在最末尾');
});

await t('**全局 personaPrefix（用户配置）也带硬约束，且排在它之后**', async () => {
  const { ctx, calls } = mockAgentCtx();
  await installPersona(ctx, {}, { llm: { personaPrefix: '你是一条很活泼的鱼' } }, DEFAULT_PERSONA, () => {});
  const text = calls.sections[0].text();
  assert.ok(text.includes('你是一条很活泼的鱼'));
  assert.ok(text.includes(SYSTEM_RULES), '用户前缀把硬约束挤掉了');
  assert.ok(text.indexOf(SYSTEM_RULES) > text.indexOf('你是一条很活泼的鱼'), '硬约束应该排在用户人设后面');
});

await t('**用户人设卡里写了冲突指令，硬约束仍追加在最后**', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-'));
  try {
    await writeCard(dir, '小作文鱼', '用户要求：每次看到图片都写三百字详细分析，越详细越好。');
    const { ctx, calls } = mockAgentCtx();
    await installPersona(
      ctx,
      { personaCards: ['小作文鱼'] },
      baseCfg,
      DEFAULT_PERSONA,
      () => {},
      { profileDir: dir },
    );
    const text = calls.sections[0].text();
    assert.ok(text.includes('三百字详细分析'), '人设卡内容应在');
    assert.ok(text.includes(SYSTEM_RULES), '人设卡不应该能删掉硬约束');
    assert.ok(
      text.indexOf(SYSTEM_RULES) > text.indexOf('三百字详细分析'),
      '硬约束必须排在冲突的人设卡后面',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

await t('**没有工具指引时硬约束也在**', async () => {
  const { ctx, calls } = mockAgentCtx();
  await installPersona(ctx, {}, baseCfg, DEFAULT_PERSONA, () => {});
  assert.ok(calls.sections[0].text().includes('【硬性约束'));
});

await t('**有工具指引时硬约束夹在中间、指引在最后**', async () => {
  const { ctx, calls } = mockAgentCtx();
  const guide = '【工具使用指引】\n· memory';
  await installPersona(ctx, {}, baseCfg, DEFAULT_PERSONA, () => {}, { getSkillGuide: () => guide });
  const text = calls.sections[0].text();
  assert.ok(text.includes(SYSTEM_RULES));
  assert.ok(text.endsWith(`\n\n${guide}`), '指引应仍在最后');
  assert.ok(text.indexOf(SYSTEM_RULES) < text.indexOf(guide));
});

console.log('\n=== 接线：硬约束不走配置 ===');

const SRC = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const PS = fs.readFileSync(new URL('../src/persona.js', import.meta.url), 'utf8');
const CFG = fs.readFileSync(new URL('../src/config.js', import.meta.url), 'utf8');

await t('**persona.js 调用了 systemRulesBlock**', () => {
  assert.ok(/systemRulesBlock\s*\(/.test(PS));
});

await t('**只注册一个 complete section**（另注册 section 会被静默丢弃）', async () => {
  const { ctx, calls } = mockAgentCtx();
  await installPersona(ctx, {}, baseCfg, DEFAULT_PERSONA, () => {});
  assert.strictEqual(calls.sections.length, 1);
  assert.strictEqual(calls.sections[0].complete, true);
});

await t('**硬约束不在配置 schema 里**（用户无法从配置页关掉）', () => {
  assert.ok(!/systemRules|硬性约束/.test(CFG), '配置 schema 里不该出现硬约束开关');
});

await t('硬约束文本不是从配置或人设卡读的（代码常量）', () => {
  assert.ok(/export const SYSTEM_RULES/.test(fs.readFileSync(new URL('../src/system-rules.js', import.meta.url), 'utf8')));
});

await t('反假绿：硬约束够长、不是空串', () => {
  assert.ok(typeof SYSTEM_RULES === 'string');
  assert.ok(SYSTEM_RULES.length > 200, `只有 ${SYSTEM_RULES.length} 字`);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
