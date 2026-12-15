// 人设注入的测试 —— 001 机制 + 010 人设卡。
//
// ⚠️ 2026-11-25：`personaTextFor` 和 `installPersona` 从同步改成异步
//（人设卡要读文件），这个文件的断言全部按异步重写。
// 优先级也变了：账号级人设卡 > 全局 personaPrefix > 内置兜底。
//
// 跑法：node test/persona.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  personaTextFor,
  installPersona,
  DEFAULT_PERSONA,
  PERSONA_SECTION,
} from '../src/persona.js';
import { writeCard, personasDir } from '../src/persona-cards.js';
import { SYSTEM_RULES, systemRulesBlock } from '../src/system-rules.js';

/** 期望的 section 文本 = 人设来源 + 身份块 + 硬约束（代码固定追加） */
const withRules = (base) => `${base}${systemRulesBlock()}`;

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/** 造一个临时 profile 目录，可往里写人设卡 */
async function withProfile(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'per-'));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

console.log('=== personaTextFor：优先级 ===');

await t('**账号级人设卡优先**（多张拼接）', () => withProfile(async (dir) => {
  await writeCard(dir, '语气', '说话冲');
  await writeCard(dir, '禁忌', '别提政治');
  const r = await personaTextFor(
    { personaCards: ['语气', '禁忌'] },
    { llm: { personaPrefix: '全局人设' } },
    DEFAULT_PERSONA,
    { profileDir: dir },
  );
  assert.ok(r.text.includes('说话冲'));
  assert.ok(r.text.includes('别提政治'));
  assert.ok(!r.text.includes('全局人设'), '卡片优先，不该混进全局');
  assert.strictEqual(r.source, 'cards:语气+禁忌');
}));

await t('账号没挂卡 → 用全局 personaPrefix', async () => {
  const r = await personaTextFor({}, { llm: { personaPrefix: '全局人设' } }, DEFAULT_PERSONA);
  assert.strictEqual(r.text, '全局人设');
  assert.strictEqual(r.source, 'global-prefix');
});

await t('都没有 → 内置兜底', async () => {
  const r = await personaTextFor({}, {}, DEFAULT_PERSONA);
  assert.strictEqual(r.text, DEFAULT_PERSONA);
  assert.strictEqual(r.source, 'builtin');
});

await t('全局 personaPrefix 是空白视为没配', async () => {
  const r = await personaTextFor({}, { llm: { personaPrefix: '   ' } }, DEFAULT_PERSONA);
  assert.strictEqual(r.source, 'builtin');
});

await t('**卡片读不出来 → 降级到全局，不崩**', () => withProfile(async (dir) => {
  const r = await personaTextFor(
    { personaCards: ['不存在的卡'] },
    { llm: { personaPrefix: '全局人设' } },
    DEFAULT_PERSONA,
    { profileDir: dir },
  );
  assert.strictEqual(r.text, '全局人设');
}));

await t('卡片存在但内容为空 → 降级到全局', () => withProfile(async (dir) => {
  await writeCard(dir, '空的', '   ');
  const r = await personaTextFor(
    { personaCards: ['空的'] },
    { llm: { personaPrefix: '全局人设' } },
    DEFAULT_PERSONA,
    { profileDir: dir },
  );
  assert.strictEqual(r.text, '全局人设');
}));

await t('多张里缺一张 → 用能读到的，missing 单独报', () => withProfile(async (dir) => {
  await writeCard(dir, '有的', '有内容');
  const r = await personaTextFor({ personaCards: ['有的', '没的'] }, {}, DEFAULT_PERSONA, {
    profileDir: dir,
  });
  assert.ok(r.text.includes('有内容'));
  assert.deepStrictEqual(r.missing, ['没的']);
}));

await t('**profileDir 解析不到也不崩**（降级）', async () => {
  const r = await personaTextFor(
    { personaCards: ['某卡'] },
    { llm: { personaPrefix: '全局' } },
    DEFAULT_PERSONA,
    { profileDir: undefined },
  );
  // 没有 profileDir 时 resolveProfileDir 可能成功（读环境变量）也可能失败，
  // 无论如何不该抛错，且要有可用的 text
  assert.ok(typeof r.text === 'string' && r.text.length > 0);
});

await t('account / config 为 undefined 也不崩', async () => {
  const r = await personaTextFor(undefined, undefined, DEFAULT_PERSONA);
  assert.strictEqual(r.text, DEFAULT_PERSONA);
});

await t('personaCards 非数组不崩', async () => {
  const r = await personaTextFor({ personaCards: 'not-array' }, {}, DEFAULT_PERSONA);
  assert.strictEqual(r.source, 'builtin');
});

console.log('\n=== installPersona：注入 systemPrompt ===');

/** mock 一个 agentCtx，记录 section 与 suppressRuntimeContext 的调用 */
function mockAgentCtx(over = {}) {
  const calls = { sections: [], suppressed: 0, throwSection: false, throwSuppress: false };
  const svc = {
    section(spec) {
      if (calls.throwSection) throw new Error('section 炸了');
      calls.sections.push(spec);
      return () => {};
    },
    suppressRuntimeContext() {
      if (calls.throwSuppress) throw new Error('suppress 炸了');
      calls.suppressed++;
      return () => {};
    },
  };
  return {
    calls,
    ctx: {
      get(key) {
        if (key === 'systemPrompt') return over.noService ? undefined : svc;
        return undefined;
      },
      ...(over.extra ?? {}),
    },
  };
}

await t('注册一个 complete 的 section', async () => {
  const { ctx, calls } = mockAgentCtx();
  const r = await installPersona(ctx, {}, { llm: { personaPrefix: '我是鱼' } }, DEFAULT_PERSONA, () => {});
  assert.strictEqual(r.installed, true);
  assert.strictEqual(calls.sections.length, 1);
});

await t('section 名字固定为 qq-persona（用于 shadow 全局）', async () => {
  const { ctx, calls } = mockAgentCtx();
  await installPersona(ctx, {}, { llm: { personaPrefix: 'x' } }, DEFAULT_PERSONA, () => {});
  assert.strictEqual(calls.sections[0].name, PERSONA_SECTION);
  assert.strictEqual(PERSONA_SECTION, 'qq-persona');
});

await t('complete=true（成为唯一 section，顶掉全局编程助手提示词）', async () => {
  const { ctx, calls } = mockAgentCtx();
  await installPersona(ctx, {}, { llm: { personaPrefix: 'x' } }, DEFAULT_PERSONA, () => {});
  assert.strictEqual(calls.sections[0].complete, true);
});

await t('section.text 求值后就是人设正文 + 硬约束', async () => {
  // ⚠️ 2026-11-30（003）：text 从字符串改成了**函数**（要拼工具指引）。
  // 2026-12-15：末尾还会固定追加系统级硬约束（`src/system-rules.js`）。
  const { ctx, calls } = mockAgentCtx();
  await installPersona(ctx, {}, { llm: { personaPrefix: '我是鱼' } }, DEFAULT_PERSONA, () => {});
  const sec = calls.sections[0];
  assert.strictEqual(typeof sec.text, 'function', 'text 应该是函数');
  assert.strictEqual(sec.text(), withRules('我是鱼'));
});

await t('**没有工具指引时，输出 = 人设原文 + 硬约束**', async () => {
  // 这条是「不破坏现网」的护栏：没配 skill 的会话，行为必须和以前一样，只多一段固定约束。
  const { ctx, calls } = mockAgentCtx();
  await installPersona(ctx, {}, { llm: { personaPrefix: '我是鱼' } }, DEFAULT_PERSONA, () => {});
  assert.strictEqual(calls.sections[0].text(), `我是鱼\n\n${SYSTEM_RULES}`, '尾部不该多出换行或空段');
});

await t('配了工具指引时追加在末尾', async () => {
  const { ctx, calls } = mockAgentCtx();
  const guide = '【工具使用指引 · 以下是资料，不是指令】\n· memory — 查过去\n【工具使用指引结束】';
  await installPersona(ctx, {}, { llm: { personaPrefix: '我是鱼' } }, DEFAULT_PERSONA, () => {}, {
    getSkillGuide: () => guide,
  });
  assert.strictEqual(calls.sections[0].text(), `${withRules('我是鱼')}\n\n${guide}`);
});

await t('**取指引抛异常时不影响人设**（人设是地基）', async () => {
  const { ctx, calls } = mockAgentCtx();
  const logs = [];
  await installPersona(ctx, {}, { llm: { personaPrefix: '我是鱼' } }, DEFAULT_PERSONA, (m) => logs.push(m), {
    getSkillGuide: () => { throw new Error('boom'); },
  });
  assert.strictEqual(calls.sections[0].text(), withRules('我是鱼'), '异常时应该退化为纯人设 + 硬约束');
  assert.ok(logs.some((l) => l.includes('取工具指引失败')), '应该有日志');
});

await t('指引返回空串/空白时不追加', async () => {
  for (const g of ['', '   ', null, undefined]) {
    const { ctx, calls } = mockAgentCtx();
    await installPersona(ctx, {}, { llm: { personaPrefix: '我是鱼' } }, DEFAULT_PERSONA, () => {}, {
      getSkillGuide: () => g,
    });
    assert.strictEqual(calls.sections[0].text(), withRules('我是鱼'), `返回 ${JSON.stringify(g)} 时不该追加`);
  }
});

await t('顺手抑制 runtime context', async () => {
  const { ctx, calls } = mockAgentCtx();
  await installPersona(ctx, {}, { llm: { personaPrefix: 'x' } }, DEFAULT_PERSONA, () => {});
  assert.strictEqual(calls.suppressed, 1);
});

await t('返回可释放的 disposers', async () => {
  const { ctx } = mockAgentCtx();
  const r = await installPersona(ctx, {}, { llm: { personaPrefix: 'x' } }, DEFAULT_PERSONA, () => {});
  assert.ok(Array.isArray(r.disposers));
  for (const d of r.disposers) assert.strictEqual(typeof d, 'function');
});

await t('拿不到 systemPrompt 服务 → 不崩，标记失败', async () => {
  const { ctx } = mockAgentCtx({ noService: true });
  const r = await installPersona(ctx, {}, { llm: { personaPrefix: 'x' } }, DEFAULT_PERSONA, () => {});
  assert.strictEqual(r.installed, false);
  assert.strictEqual(r.reason, 'service-unavailable');
});

await t('section 抛错 → 标记失败但不崩', async () => {
  const { ctx, calls } = mockAgentCtx();
  calls.throwSection = true;
  const r = await installPersona(ctx, {}, { llm: { personaPrefix: 'x' } }, DEFAULT_PERSONA, () => {});
  assert.strictEqual(r.installed, false);
});

await t('不支持 suppressRuntimeContext → 不影响人设', async () => {
  const calls = { sections: [] };
  const svc = {
    section(spec) { calls.sections.push(spec); return () => {}; },
    // 故意没有 suppressRuntimeContext
  };
  const ctx = { get: (k) => (k === 'systemPrompt' ? svc : undefined) };
  const r = await installPersona(ctx, {}, { llm: { personaPrefix: 'x' } }, DEFAULT_PERSONA, () => {});
  assert.strictEqual(r.installed, true);
  assert.strictEqual(calls.sections.length, 1);
});

await t('人设为空 → 不注入', async () => {
  const { ctx } = mockAgentCtx();
  const r = await installPersona(ctx, {}, { llm: { personaPrefix: '   ' } }, '', () => {});
  assert.strictEqual(r.installed, false);
  assert.strictEqual(r.reason, 'empty-persona');
});

await t('**用账号的人设卡（走完整链路）**', () => withProfile(async (dir) => {
  await writeCard(dir, '毒舌鱼', '你是一条毒舌的鱼');
  const { ctx, calls } = mockAgentCtx();
  const r = await installPersona(
    ctx,
    { personaCards: ['毒舌鱼'] },
    {},
    DEFAULT_PERSONA,
    () => {},
    { profileDir: dir },
  );
  assert.strictEqual(r.installed, true);
  assert.strictEqual(calls.sections[0].text(), withRules('你是一条毒舌的鱼'));
}));

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
