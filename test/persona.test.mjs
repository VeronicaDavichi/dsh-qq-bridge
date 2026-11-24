// QQ 人设注入的单测（2026-11-24 重做：走 systemPrompt.section + complete=true）。
// 跑法：node test/persona.test.mjs
import assert from 'node:assert';
import { installPersona, personaTextFor, DEFAULT_PERSONA, PERSONA_SECTION } from '../src/persona.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/** 造一个假的 agent.ctx，能记录 section / suppressRuntimeContext 的调用 */
function mockAgentCtx(opts = {}) {
  const calls = { sections: [], suppressed: 0, disposed: 0 };
  const svc = opts.noService
    ? undefined
    : {
        section(section) {
          if (opts.throwOnSection) throw new Error('section 炸了');
          calls.sections.push(section);
          return () => { calls.disposed++; };
        },
        suppressRuntimeContext() {
          if (opts.noSuppress) return undefined;
          calls.suppressed++;
          return () => { calls.disposed++; };
        },
      };
  return {
    calls,
    systemPrompt: svc,
    get: (name) => (name === 'systemPrompt' ? svc : undefined),
  };
}

const logs = [];
const log = (m) => logs.push(m);

console.log('=== personaTextFor：优先级 ===');

t('账号级 personPrefix 优先', () => {
  assert.strictEqual(
    personaTextFor({ personPrefix: '我是A' }, { llm: { personaPrefix: '我是全局' } }, 'F'),
    '我是A',
  );
});

t('全局 personaPrefix 其次', () => {
  assert.strictEqual(personaTextFor({}, { llm: { personaPrefix: '我是全局' } }, 'F'), '我是全局');
});

t('都没有 → 用兜底', () => {
  assert.strictEqual(personaTextFor({}, { llm: {} }, 'F'), 'F');
});

t('空白 personPrefix 视为没配', () => {
  assert.strictEqual(personaTextFor({ personPrefix: '   ' }, { llm: { personaPrefix: '全局' } }, 'F'), '全局');
});

t('account/config 为 undefined 也不崩', () => {
  assert.strictEqual(personaTextFor(undefined, undefined, 'F'), 'F');
});

console.log('\n=== installPersona：注入 ===');

t('注册一个 complete 的 section', () => {
  logs.length = 0;
  const ctx = mockAgentCtx();
  const r = installPersona(ctx, { personPrefix: '我是群友' }, {}, 'F', log);
  assert.strictEqual(r.installed, true);
  assert.strictEqual(ctx.calls.sections.length, 1);
});

t('section 名字固定为 qq-persona（用于 shadow 全局）', () => {
  const ctx = mockAgentCtx();
  installPersona(ctx, {}, {}, 'F', log);
  assert.strictEqual(ctx.calls.sections[0].name, PERSONA_SECTION);
});

t('complete=true（成为唯一 section，顶掉全局编程助手提示词）', () => {
  const ctx = mockAgentCtx();
  installPersona(ctx, {}, {}, 'F', log);
  assert.strictEqual(ctx.calls.sections[0].complete, true);
});

t('section.text 就是人设正文', () => {
  const ctx = mockAgentCtx();
  installPersona(ctx, { personPrefix: '你好我是鱼' }, {}, 'F', log);
  assert.strictEqual(ctx.calls.sections[0].text, '你好我是鱼');
});

t('顺手抑制 runtime context', () => {
  const ctx = mockAgentCtx();
  installPersona(ctx, {}, {}, 'F', log);
  assert.strictEqual(ctx.calls.suppressed, 1);
});

t('返回可释放的 disposers', () => {
  const ctx = mockAgentCtx();
  const r = installPersona(ctx, {}, {}, 'F', log);
  assert.ok(r.disposers.length >= 2, `实际 ${r.disposers.length}`);
  for (const d of r.disposers) assert.strictEqual(typeof d, 'function');
});

console.log('\n=== installPersona：降级 ===');

t('拿不到 systemPrompt 服务 → 不崩，标记失败', () => {
  logs.length = 0;
  const ctx = mockAgentCtx({ noService: true });
  const r = installPersona(ctx, {}, {}, 'F', log);
  assert.strictEqual(r.installed, false);
  assert.strictEqual(r.reason, 'service-unavailable');
  assert.ok(logs.some((l) => l.includes('⚠️')), '必须醒目提示');
  assert.ok(logs.some((l) => l.includes('编程助手')), '必须说明后果');
});

t('section 抛错 → 标记失败但不崩', () => {
  logs.length = 0;
  const ctx = mockAgentCtx({ throwOnSection: true });
  const r = installPersona(ctx, {}, {}, 'F', log);
  assert.strictEqual(r.installed, false);
  assert.ok(logs.some((l) => l.includes('注入人设失败')));
});

t('不支持 suppressRuntimeContext → 不影响人设', () => {
  const ctx = mockAgentCtx({ noSuppress: true });
  const r = installPersona(ctx, {}, {}, 'F', log);
  assert.strictEqual(r.installed, true);
  assert.strictEqual(ctx.calls.suppressed, 0);
});

t('人设为空 → 不注入', () => {
  const ctx = mockAgentCtx();
  const r = installPersona(ctx, {}, {}, '', log);
  assert.strictEqual(r.installed, false);
  assert.strictEqual(r.reason, 'empty-persona');
  assert.strictEqual(ctx.calls.sections.length, 0);
});

console.log('\n=== DEFAULT_PERSONA 内容约束 ===');

t('明确说自己不是编程助手', () => {
  assert.ok(DEFAULT_PERSONA.includes('NOT a coding assistant'));
});

t('禁止客服腔', () => {
  assert.ok(DEFAULT_PERSONA.includes('禁止客服腔'));
});

t('禁止分点/列清单/markdown', () => {
  assert.ok(DEFAULT_PERSONA.includes('不要分点'));
  assert.ok(DEFAULT_PERSONA.includes('markdown'));
});

t('写明没有任何工具', () => {
  assert.ok(DEFAULT_PERSONA.includes('没有任何工具'));
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
