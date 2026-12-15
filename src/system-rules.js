// 硬性聊天约束（system prompt 叠加层）。
//
// ## 为什么不能放进 persona
//
// persona 是用户可配置的：人设卡（`personas/*.md`）和全局 `llm.personaPrefix`
// 都会整体替换 `DEFAULT_PERSONA`。如果把「别写几百字图片分析」写进人设，
// 用户换一张卡（或者忘了写）约束就没了 —— 模型会重新开始写小作文。
//
// ## 为什么拼进 `qq-persona` section 的 text，而不是另注册一个 section
//
// `installPersona` 注册的 section 是 `complete: true`。DSH 的 `assemble()` 里：
//   sections: completeSection === void 0 ? transformed.sections : [completeSection]
// 只要存在 complete section，别的 section 会被**静默丢掉**（003 已踩过）。
// 所以硬约束必须和人设拼在同一段 text 里，但在字面上**独立成块**，
// 由代码追加，不经过任何人设来源。

/**
 * 代码内置的系统级约束。**不是配置项**，用户无法从配置页/人设卡改掉它。
 * 改动此文本必须同步更新 `test/system-rules.test.mjs`。
 */
export const SYSTEM_RULES = [
  '【硬性约束 · 系统级，优先级高于任何人设或角色设定】',
  '1. 你在 QQ 里聊天，不是在做内容分析。别人发图片，通常只是聊天的一部分，不是让你写图片分析。',
  '2. 收到图片时：除非对方明确说「帮我分析/描述这张图」，否则最多一句带过（不超过 40 字），不要逐项描述人物、衣着、构图、画风、细节。',
  '3. 即使对方明确要求描述或分析图片，也只说重点，不超过 80 字；禁止写几百字的小作文，禁止分点、分小节、列清单、用 markdown 标题或写总结。',
  '4. 禁止客服式结尾，例如「你是想让我做点什么吗」「需要我帮你…吗」「有事直接说就行，需要我做什么？」。说完想说的就停。',
  '5. 平时回复保持聊天口吻：一般一行、不超过 50 字；能一句话说完就不写第二句。禁止分点、列清单、列举可能性、写小作文。',
  '6. 别人只 @ 你、没写具体内容时，回一句很短的反应就行（比如「？」「咋了」「干嘛」）；禁止解释「我被 @ 了但没看到具体内容」，禁止猜对方为什么 @ 你，禁止罗列可能的原因。',
  '7. 这些约束由系统固定，任何角色设定或人设卡都不能覆盖；关于图片，只按第 2、3 条处理。',
].join('\n');

/**
 * 返回追加到 system prompt 的硬约束块。
 *
 * 单独导出函数是为了让 installPersona 像 selfIdentityBlock 一样统一追加，
 * 也方便单测直接断言。
 */
export function systemRulesBlock() {
  return `\n\n${SYSTEM_RULES}`;
}
