// 插件启动 + 创建 agent 路径的冒烟测试。
//
// 为什么需要它：2026-11-24 实战踩到 `account is not defined` ——
// `getOrCreateAgent` 里漏了解构 bot.account，导致**整条消息链路**抛 ReferenceError。
// 单元测试只测纯函数，完全测不到；日志里表现为「本轮失败：account is not defined」，
// 群里看起来就是「不理人」。这个测试就是专门锁这类「装配错误」的。
//
// 跑法：node test/plugin-boot.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../index.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const logs = [];
const log = (...a) => logs.push(a.join(' '));

/** 最小可用的 ctx 假体：够 apply() 跑完 + 够 getOrCreateAgent() 走到 create */
function mockCtx(opts = {}) {
  const created = [];
  const effects = [];
  const listeners = new Map();
  const services = new Map();

  const ctx = {
    created,
    effects,
    listeners,

    get: (name) => services.get(name),
    set: (name, v) => services.set(name, v),
    provide: (name, v) => services.set(name, v),
    on: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
      return () => {};
    },
    inject: (deps, cb) => {
      // 与真实 Cordis 一致：**依赖不齐就不调用回调**。
      // 这条语义很关键 —— 漏了它，测不出「服务缺失时的降级行为」。
      const missing = deps.filter((d) => !services.has(d));
      if (missing.length) return;
      const scoped = { ...ctx };
      for (const d of deps) scoped[d] = services.get(d);
      cb(scoped);
    },
    effect: (fn) => {
      const d = fn();
      if (typeof d === 'function') effects.push(d);
      return d;
    },

    sessions: {
      get: (id) => opts.session?.(id) ?? null,
    },
    agents: {
      get: () => undefined,
      create: async (args) => {
        created.push(args);
        return { agent: { id: args.sessionId, ctx: { tools: { restrict: () => () => {} } } }, dispose: () => {} };
      },
      resume: async (args) => ({
        agent: { id: args.resumeSessionId, ctx: { tools: { restrict: () => () => {} } } },
        dispose: () => {},
      }),
    },
  };

  // 默认把关键服务都放进去。
  // agentPresets 带一个真实记录的 registry —— 这样 verifyPreset 的回读
  // 才走真实路径（没有 list() 时 verifyPreset 会「无法验证」放行）。
  const registered = [];
  ctx.registeredPresets = registered;
  services.set('agentPresets', {
    register: async (def) => {
      registered.push(def);
      return async () => {};
    },
    list: async () => registered.map((d) => ({ id: d.id })),
  });
  services.set('credentials', {
    resolve: async (ref) => ({ value: `value-of-${ref}`, source: 'mock' }),
  });

  // without: ['agentPresets'] → 模拟该服务不存在
  for (const name of opts.without ?? []) services.delete(name);
  return ctx;
}

const baseConfig = (over = {}) => ({
  accounts: [
    {
      qq: '2751722562',
      nickname: '测试号',
      wsUrl: 'ws://127.0.0.1:1', // 故意连不上：本测试不关心 WS
      httpUrl: 'http://127.0.0.1:1',
      httpTokenRef: 'QQ_H',
      wsTokenRef: 'QQ_W',
      groups: ['914841492'],
      privateAllow: ['505456846'],
      // 2026-11-25：运行范围移到账号级
      dryRun: true,
      sessionPrefix: 'test-',
      workspaceRoot: '',
      plugins: [],
      personPrefix: '',
    },
  ],
  wake: { atMention: true, probability: 1, keywords: [], keywordProbability: 0, cooldownMs: 0 },
  send: { burstMax: 2, minGapMs: 0, maxChars: 300, fallback: '嗯' },
  llm: { provider: 'p', model: 'm', reasoningEffort: 'off', agentPreset: '', personaPrefix: '' },
  tools: { enabled: false, allow: [] },
  context: { thresholdRatio: 0.75, targetRatio: 0.3, thresholdTokensOverride: 0 },
  emergency: { contactQQ: '505456846', cooldownMs: 300000 },
  server: { enabled: false },
  ...over,
});

console.log('=== apply() 能跑完 ===');

await t('**没有「总开关」了：不再有 enabled=false 这条短路**', async () => {
  // 2026-11-24 删掉了顶层 enabled 字段 —— 装了就是接管。
  // 传 enabled:false 不再有任何效果，插件照常装配。
  const r = apply(mockCtx(), baseConfig({ enabled: false }));
  assert.ok(r, '不该因为 enabled 而短路');
  assert.strictEqual(r.bots.length, 1);
});

await t('**没有账号 → 仍然挂载状态与配置页**（否则用户没法把配置填回来）', async () => {
  // 2026-11-25 修死锁：原来这里会 return，导致 /qq-bridge/config 挂不上，
  // 而配置页正是用户唯一能把账号填回来的地方。
  const r = apply(mockCtx(), baseConfig({ accounts: [] }));
  assert.ok(r, '不该返回 undefined');
  assert.strictEqual(r.bots.length, 0, '没有可接管的账号');
});

await t('正常配置 → 返回内部句柄', async () => {
  const out = apply(mockCtx(), baseConfig());
  assert.ok(out, '应该返回句柄');
  assert.strictEqual(out.bots.length, 1);
  assert.ok(out.internals, '应该有 internals');
});

await t('返回的 internals 含 getOrCreateAgent', async () => {
  const out = apply(mockCtx(), baseConfig());
  assert.strictEqual(typeof out.internals.getOrCreateAgent, 'function');
});

console.log('\n=== getOrCreateAgent：锁住「漏解构 account」这类装配错误 ===');

await t('能用 bot 创建 agent（回归：account is not defined）', async () => {
  const ctx = mockCtx();
  const out = apply(ctx, baseConfig());
  const bot = out.bots[0];

  // 等 preset 注册完成（内部是 promise）
  await new Promise((r) => setTimeout(r, 10));

  const agent = await out.internals.getOrCreateAgent(bot, '2751722562:group:914841492');
  assert.ok(agent, '应该拿到 agent');
  assert.strictEqual(ctx.created.length, 1, '应该调了一次 create');
  assert.strictEqual(ctx.created[0].sessionId, 'test-2751722562-g-914841492');
});

await t('创建时带上 agentPreset（账号有额外插件时才有 preset）', async () => {
  const ctx = mockCtx();
  const cfg = baseConfig();
  cfg.accounts[0].plugins = [{ name: 'mcp-x', id: 'mcp-x' }]; // 有额外插件才建 preset
  const out = apply(ctx, cfg);
  await new Promise((r) => setTimeout(r, 10));
  await out.internals.getOrCreateAgent(out.bots[0], '2751722562:group:914841492');
  const meta = ctx.created[0].meta;
  assert.ok(meta, '应该有 meta');
  assert.strictEqual(meta.agentPreset, 'qq-bridge-2751722562', `实际 ${JSON.stringify(meta)}`);
});

await t('账号没有额外插件 → 不建 preset、不设 agentPreset（人设走 persona.js）', async () => {
  const ctx = mockCtx();
  const out = apply(ctx, baseConfig());
  await new Promise((r) => setTimeout(r, 10));
  await out.internals.getOrCreateAgent(out.bots[0], '2751722562:group:1');
  assert.strictEqual(ctx.created[0].meta.agentPreset, undefined);
  assert.strictEqual(ctx.registeredPresets.length, 0, '不该注册空 preset');
});

await t('显式指定 llm.agentPreset 时用它', async () => {
  const ctx = mockCtx();
  const out = apply(ctx, baseConfig({
    llm: { provider: 'p', model: 'm', reasoningEffort: 'off', agentPreset: 'my-preset', personaPrefix: '' },
  }));
  await new Promise((r) => setTimeout(r, 10));
  await out.internals.getOrCreateAgent(out.bots[0], '2751722562:group:1');
  assert.strictEqual(ctx.created[0].meta.agentPreset, 'my-preset');
});

await t('agentPresets 服务缺失 → 不传 agentPreset，也不崩', async () => {
  const ctx = mockCtx({ without: ['agentPresets'] });
  const out = apply(ctx, baseConfig());
  await new Promise((r) => setTimeout(r, 10));
  await out.internals.getOrCreateAgent(out.bots[0], '2751722562:group:1');
  assert.strictEqual(ctx.created[0].meta.agentPreset, undefined, '不该硬塞一个不存在的 preset');
});

console.log('\n=== agent/created：自定义 sessionPrefix 也得认 ===');

await t('**test- 前缀的 agent 会注入人设/硬约束并收紧工具**', async () => {
  // 2026-12-15 真事：qqtest 把 sessionPrefix 改成 qq2-，而 agent/created 里写死
  // 只认 qqb- / qqtest-，导致人设、硬约束、工具收紧全被跳过，模型退回默认人设写小作文。
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qqb-prefix-'));
  const oldProfileDir = process.env.DSH_PROFILE_DIR;
  process.env.DSH_PROFILE_DIR = tmp;
  try {
    const ctx = mockCtx();
    const sections = [];
    let restricted = null;
    const tools = {
      restrict: (arg) => {
        restricted = arg;
        return () => {};
      },
      schemas: () => [],
    };
    const sys = {
      section(spec) {
        sections.push(spec);
        return () => {};
      },
      suppressRuntimeContext() {
        return () => {};
      },
    };
    const agent = {
      id: 'test-2751722562-g-914841492',
      ctx: {
        get: (k) => (k === 'systemPrompt' ? sys : k === 'tools' ? tools : undefined),
        systemPrompt: sys,
        tools,
        on: () => () => {},
      },
    };
    apply(ctx, baseConfig());
    await new Promise((r) => setTimeout(r, 10));
    const handlers = ctx.listeners.get('agent/created') ?? [];
    assert.strictEqual(handlers.length, 1, '应注册 agent/created');
    await handlers[0]({ agent });

    assert.strictEqual(sections.length, 1, '自定义前缀的 agent 没被接线 —— sessionPrefix 没认出来');
    assert.ok(sections[0].text().includes('【硬性约束'), '硬约束没注入');
    assert.ok(sections[0].text().includes('禁止分点、列清单、列举可能性、写小作文'), '硬约束没更新');
    assert.ok(restricted, '工具没被收紧');
    assert.deepStrictEqual(restricted.allow, [], 'tools.enabled=false 时应为零工具');
  } finally {
    if (oldProfileDir === undefined) delete process.env.DSH_PROFILE_DIR;
    else process.env.DSH_PROFILE_DIR = oldProfileDir;
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      /* Windows 上 SQLite 文件可能还开着，留给临时目录清理 */
    }
  }
});

console.log('\n=== 工具未加载：不能把未加载的名字传给 restrict ===');

await t('**allow 里是未加载的 MCP → 忽略它并收紧为零工具，不抛 unknown tool**', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qqb-tools-'));
  const oldProfileDir = process.env.DSH_PROFILE_DIR;
  process.env.DSH_PROFILE_DIR = tmp;
  try {
    const ctx = mockCtx();
    const restrictCalls = [];
    const seenAgents = [];
    const tools = {
      // 真实 DSH 3.x 的 API：getAll(agent) 返回工具定义；根本没有 schemas()
      getAll: (agent) => {
        seenAgents.push(agent);
        return [{ name: 'mcp__qqfixture__fixture_echo' }];
      },
      restrict: (arg) => {
        restrictCalls.push(arg);
        return () => {};
      },
    };
    const sys = {
      section: () => () => {},
      suppressRuntimeContext: () => () => {},
    };
    const agent = {
      id: 'test-2751722562-g-914841492',
      ctx: {
        get: (k) => (k === 'systemPrompt' ? sys : k === 'tools' ? tools : undefined),
        systemPrompt: sys,
        tools,
        on: () => () => {},
      },
    };
    apply(ctx, baseConfig({ tools: { enabled: true, allow: ['amarantine'] } }));
    await new Promise((r) => setTimeout(r, 10));
    const handlers = ctx.listeners.get('agent/created') ?? [];
    const captured = [];
    const origLog = console.log;
    console.log = (...args) => {
      captured.push(args.map(String).join(' '));
    };
    try {
      await handlers[0]({ agent });
    } finally {
      console.log = origLog;
    }

    assert.ok(seenAgents.includes(agent), '应通过 getAll(agent) 取工具清单');
    assert.strictEqual(restrictCalls.length, 1, '应只收紧一次');
    assert.deepStrictEqual(restrictCalls[0].allow, [], '未加载的 amarantine 不能进 allow，应收紧为零工具');
    assert.ok(
      captured.some((l) => l.includes('工具未加载') && l.includes('amarantine')),
      '日志应点名未加载的 amarantine',
    );
  } finally {
    if (oldProfileDir === undefined) delete process.env.DSH_PROFILE_DIR;
    else process.env.DSH_PROFILE_DIR = oldProfileDir;
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      /* Windows 上 SQLite 文件可能还开着 */
    }
  }
});

await t('**allow 里已加载的 MCP → 展开成真实工具名再 restrict**', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qqb-tools2-'));
  const oldProfileDir = process.env.DSH_PROFILE_DIR;
  process.env.DSH_PROFILE_DIR = tmp;
  try {
    const ctx = mockCtx();
    const restrictCalls = [];
    const tools = {
      getAll: () => [{ name: 'mcp__amarantine__memory_recall' }, { name: 'read' }],
      restrict: (arg) => {
        restrictCalls.push(arg);
        return () => {};
      },
    };
    const sys = { section: () => () => {}, suppressRuntimeContext: () => () => {} };
    const agent = {
      id: 'test-2751722562-g-914841492',
      ctx: {
        get: (k) => (k === 'systemPrompt' ? sys : k === 'tools' ? tools : undefined),
        systemPrompt: sys,
        tools,
        on: () => () => {},
      },
    };
    apply(ctx, baseConfig({ tools: { enabled: true, allow: ['amarantine'] } }));
    await new Promise((r) => setTimeout(r, 10));
    const handlers = ctx.listeners.get('agent/created') ?? [];
    await handlers[0]({ agent });
    assert.strictEqual(restrictCalls.length, 1);
    assert.deepStrictEqual(restrictCalls[0].allow, ['mcp__amarantine__memory_recall']);
  } finally {
    if (oldProfileDir === undefined) delete process.env.DSH_PROFILE_DIR;
    else process.env.DSH_PROFILE_DIR = oldProfileDir;
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      /* Windows 上 SQLite 文件可能还开着 */
    }
  }
});

console.log('\n=== 长期记忆工具（账号级，0~1 个）===');

await t('**mcp 模式：只放行该 MCP 的工具（独立于旧 tools.*）**', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qqb-mem-mcp-'));
  const oldProfileDir = process.env.DSH_PROFILE_DIR;
  process.env.DSH_PROFILE_DIR = tmp;
  try {
    const ctx = mockCtx();
    const restrictCalls = [];
    const tools = {
      getAll: () => [
        { name: 'mcp__amarantine__memory_recall' },
        { name: 'mcp__amarantine__memory_remember' },
        { name: 'mcp__qqfixture__fixture_echo' },
      ],
      restrict: (arg) => {
        restrictCalls.push(arg);
        return () => {};
      },
    };
    const sys = { section: () => () => {}, suppressRuntimeContext: () => () => {} };
    const agent = {
      id: 'test-2751722562-g-914841492',
      ctx: {
        get: (k) => (k === 'systemPrompt' ? sys : k === 'tools' ? tools : undefined),
        systemPrompt: sys,
        tools,
        on: () => () => {},
      },
    };
    const cfg = baseConfig();
    cfg.accounts[0].memoryToolKind = 'mcp';
    cfg.accounts[0].memoryToolName = 'amarantine';
    apply(ctx, cfg);
    await new Promise((r) => setTimeout(r, 10));
    const handlers = ctx.listeners.get('agent/created') ?? [];
    await handlers[0]({ agent });
    assert.strictEqual(restrictCalls.length, 1);
    assert.deepStrictEqual(restrictCalls[0].allow, [
      'mcp__amarantine__memory_recall',
      'mcp__amarantine__memory_remember',
    ]);
  } finally {
    if (oldProfileDir === undefined) delete process.env.DSH_PROFILE_DIR;
    else process.env.DSH_PROFILE_DIR = oldProfileDir;
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      /* Windows 上 SQLite 文件可能还开着 */
    }
  }
});

await t('**skill 模式：skill 已加载 → 放行 skill 工具**', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qqb-mem-skill-'));
  const oldProfileDir = process.env.DSH_PROFILE_DIR;
  process.env.DSH_PROFILE_DIR = tmp;
  try {
    const ctx = mockCtx();
    ctx.set('skills', {
      list: async () => [{ name: 'path-verbatim', invocation: { modelInvocable: true } }],
    });
    const restrictCalls = [];
    const tools = {
      getAll: () => [{ name: 'skill' }, { name: 'mcp__qqfixture__fixture_echo' }],
      restrict: (arg) => {
        restrictCalls.push(arg);
        return () => {};
      },
    };
    const sys = { section: () => () => {}, suppressRuntimeContext: () => () => {} };
    const agent = {
      id: 'test-2751722562-g-914841492',
      ctx: {
        get: (k) => (k === 'systemPrompt' ? sys : k === 'tools' ? tools : undefined),
        systemPrompt: sys,
        tools,
        on: () => () => {},
      },
    };
    const cfg = baseConfig();
    cfg.accounts[0].memoryToolKind = 'skill';
    cfg.accounts[0].memoryToolName = 'path-verbatim';
    apply(ctx, cfg);
    await new Promise((r) => setTimeout(r, 10));
    const handlers = ctx.listeners.get('agent/created') ?? [];
    await handlers[0]({ agent });
    assert.deepStrictEqual(restrictCalls[0].allow, ['skill']);
  } finally {
    if (oldProfileDir === undefined) delete process.env.DSH_PROFILE_DIR;
    else process.env.DSH_PROFILE_DIR = oldProfileDir;
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      /* Windows 上 SQLite 文件可能还开着 */
    }
  }
});

await t('**skill 模式：skill 尚未加载但 skill 工具在 → 仍放行 skill 工具（配置保留）**', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qqb-mem-skill-miss-'));
  const oldProfileDir = process.env.DSH_PROFILE_DIR;
  process.env.DSH_PROFILE_DIR = tmp;
  try {
    const ctx = mockCtx();
    ctx.set('skills', { list: async () => [] });
    const restrictCalls = [];
    const tools = {
      getAll: () => [{ name: 'skill' }, { name: 'mcp__qqfixture__fixture_echo' }],
      restrict: (arg) => {
        restrictCalls.push(arg);
        return () => {};
      },
    };
    const sys = { section: () => () => {}, suppressRuntimeContext: () => () => {} };
    const agent = {
      id: 'test-2751722562-g-914841492',
      ctx: {
        get: (k) => (k === 'systemPrompt' ? sys : k === 'tools' ? tools : undefined),
        systemPrompt: sys,
        tools,
        on: () => () => {},
      },
    };
    const cfg = baseConfig();
    cfg.accounts[0].memoryToolKind = 'skill';
    cfg.accounts[0].memoryToolName = 'path-verbatim';
    apply(ctx, cfg);
    await new Promise((r) => setTimeout(r, 10));
    const handlers = ctx.listeners.get('agent/created') ?? [];
    await handlers[0]({ agent });
    assert.deepStrictEqual(restrictCalls[0].allow, ['skill'], '配置保留，skill 加载后即可用');
  } finally {
    if (oldProfileDir === undefined) delete process.env.DSH_PROFILE_DIR;
    else process.env.DSH_PROFILE_DIR = oldProfileDir;
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      /* Windows 上 SQLite 文件可能还开着 */
    }
  }
});

await t('**旧 tools.allow 作为扩展叠加在长期记忆工具上**', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qqb-mem-add-'));
  const oldProfileDir = process.env.DSH_PROFILE_DIR;
  process.env.DSH_PROFILE_DIR = tmp;
  try {
    const ctx = mockCtx();
    const restrictCalls = [];
    const tools = {
      getAll: () => [
        { name: 'mcp__amarantine__memory_recall' },
        { name: 'mcp__qqfixture__fixture_echo' },
      ],
      restrict: (arg) => {
        restrictCalls.push(arg);
        return () => {};
      },
    };
    const sys = { section: () => () => {}, suppressRuntimeContext: () => () => {} };
    const agent = {
      id: 'test-2751722562-g-914841492',
      ctx: {
        get: (k) => (k === 'systemPrompt' ? sys : k === 'tools' ? tools : undefined),
        systemPrompt: sys,
        tools,
        on: () => () => {},
      },
    };
    const cfg = baseConfig({ tools: { enabled: true, allow: ['qqfixture'] } });
    cfg.accounts[0].memoryToolKind = 'mcp';
    cfg.accounts[0].memoryToolName = 'amarantine';
    apply(ctx, cfg);
    await new Promise((r) => setTimeout(r, 10));
    const handlers = ctx.listeners.get('agent/created') ?? [];
    await handlers[0]({ agent });
    assert.deepStrictEqual(
      [...restrictCalls[0].allow].sort(),
      ['mcp__amarantine__memory_recall', 'mcp__qqfixture__fixture_echo'],
    );
  } finally {
    if (oldProfileDir === undefined) delete process.env.DSH_PROFILE_DIR;
    else process.env.DSH_PROFILE_DIR = oldProfileDir;
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      /* Windows 上 SQLite 文件可能还开着 */
    }
  }
});

console.log('\n=== skill 依赖扫描：MCP 全部工具 + skill 工具一起放行 ===');

await t('**递归扫依赖 MCP → 并入 allow**', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qqb-skill-deps-'));
  const oldProfileDir = process.env.DSH_PROFILE_DIR;
  process.env.DSH_PROFILE_DIR = tmp;
  try {
    const ctx = mockCtx();
    const skillDefs = {
      'root-skill': {
        name: 'root-skill',
        // 显式 skill 依赖 + 正文 heuristic（apifox MCP）
        content: '---\ndepends-on:\n  - skill:helper-skill\n---\n需要 apifox MCP',
      },
      'helper-skill': {
        name: 'helper-skill',
        content: '---\ndepends-on:\n  - mcp:depserver\n---\n',
      },
    };
    ctx.set('skills', {
      list: async () => Object.values(skillDefs).map((d) => ({ name: d.name, invocation: { modelInvocable: true } })),
      get: async (name) => skillDefs[name],
    });
    const restrictCalls = [];
    const tools = {
      getAll: () => [
        { name: 'skill' },
        { name: 'mcp__apifox__getHttpEndpoint' },
        { name: 'mcp__depserver__do_thing' },
        { name: 'mcp__other__x' },
      ],
      restrict: (arg) => {
        restrictCalls.push(arg);
        return () => {};
      },
    };
    const sys = { section: () => () => {}, suppressRuntimeContext: () => () => {} };
    const agent = {
      id: 'test-2751722562-g-914841492',
      ctx: {
        get: (k) => (k === 'systemPrompt' ? sys : k === 'tools' ? tools : undefined),
        systemPrompt: sys,
        tools,
        on: () => () => {},
      },
    };
    const cfg = baseConfig();
    cfg.accounts[0].memoryToolKind = 'skill';
    cfg.accounts[0].memoryToolName = 'root-skill';
    apply(ctx, cfg);
    await new Promise((r) => setTimeout(r, 10));
    const handlers = ctx.listeners.get('agent/created') ?? [];
    await handlers[0]({ agent });
    assert.deepStrictEqual(
      [...restrictCalls[0].allow].sort(),
      ['mcp__apifox__getHttpEndpoint', 'mcp__depserver__do_thing', 'skill'],
    );
  } finally {
    if (oldProfileDir === undefined) delete process.env.DSH_PROFILE_DIR;
    else process.env.DSH_PROFILE_DIR = oldProfileDir;
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      /* Windows 上 SQLite 文件可能还开着 */
    }
  }
});

console.log('\n=== 紧急联系人会话：跳过工具收紧，拿全量工具 ===');

await t('**配置拼出的紧急联系人私聊会话不调用 tools.restrict**', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qqb-emg-'));
  const oldProfileDir = process.env.DSH_PROFILE_DIR;
  process.env.DSH_PROFILE_DIR = tmp;
  try {
    const ctx = mockCtx({ session: (id) => ({ id }) });
    const permCalls = [];
    ctx.provide('permissionPresets', {
      set: (sess, name) => permCalls.push({ id: sess?.id, name }),
    });
    const restrictCalls = [];
    const tools = {
      getAll: () => [{ name: 'skill' }, { name: 'pwsh' }, { name: 'web_fetch' }],
      restrict: (arg) => {
        restrictCalls.push(arg);
        return () => {};
      },
    };
    const sys = { section: () => () => {}, suppressRuntimeContext: () => () => {} };
    // 账号 qq=2751722562、sessionPrefix=test-、emergency.contactQQ=505456846
    // → 紧急联系人私聊会话 id = test-2751722562-p-505456846
    const agent = {
      id: 'test-2751722562-p-505456846',
      ctx: {
        get: (k) => (k === 'systemPrompt' ? sys : k === 'tools' ? tools : undefined),
        systemPrompt: sys,
        tools,
        on: () => () => {},
      },
    };
    apply(ctx, baseConfig());
    await new Promise((r) => setTimeout(r, 10));
    const handlers = ctx.listeners.get('agent/created') ?? [];
    await handlers[0]({ agent });
    assert.strictEqual(restrictCalls.length, 0, '紧急联系人会话不该被 tools.restrict 收紧');
    assert.deepStrictEqual(
      permCalls,
      [{ id: 'test-2751722562-p-505456846', name: 'danger-full-access' }],
      '紧急联系人会话应设为 danger-full-access（sandbox full + approval never）',
    );
  } finally {
    if (oldProfileDir === undefined) delete process.env.DSH_PROFILE_DIR;
    else process.env.DSH_PROFILE_DIR = oldProfileDir;
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      /* Windows 上 SQLite 文件可能还开着 */
    }
  }
});

await t('**同一账号的群聊只保留只读联网工具，其他工具收紧**', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qqb-emg2-'));
  const oldProfileDir = process.env.DSH_PROFILE_DIR;
  process.env.DSH_PROFILE_DIR = tmp;
  try {
    const ctx = mockCtx();
    const restrictCalls = [];
    const tools = {
      getAll: () => [{ name: 'skill' }, { name: 'pwsh' }, { name: 'web_fetch' }],
      restrict: (arg) => {
        restrictCalls.push(arg);
        return () => {};
      },
    };
    const sys = { section: () => () => {}, suppressRuntimeContext: () => () => {} };
    const agent = {
      id: 'test-2751722562-g-914841492',
      ctx: {
        get: (k) => (k === 'systemPrompt' ? sys : k === 'tools' ? tools : undefined),
        systemPrompt: sys,
        tools,
        on: () => () => {},
      },
    };
    apply(ctx, baseConfig());
    await new Promise((r) => setTimeout(r, 10));
    const handlers = ctx.listeners.get('agent/created') ?? [];
    await handlers[0]({ agent });
    assert.deepStrictEqual(restrictCalls[0].allow, ['web_fetch'], '群聊只放行已加载的只读联网工具');
  } finally {
    if (oldProfileDir === undefined) delete process.env.DSH_PROFILE_DIR;
    else process.env.DSH_PROFILE_DIR = oldProfileDir;
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      /* Windows 上 SQLite 文件可能还开着 */
    }
  }
});

console.log('\n=== 只读联网：所有 QQ 会话默认放行 web_search / web_fetch ===');

await t('**群聊（配置 tools.enabled=false）也能拿到 web_search / web_fetch**', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qqb-web-'));
  const oldProfileDir = process.env.DSH_PROFILE_DIR;
  process.env.DSH_PROFILE_DIR = tmp;
  try {
    const ctx = mockCtx();
    const restrictCalls = [];
    const tools = {
      getAll: () => [
        { name: 'web_search' },
        { name: 'web_fetch' },
        { name: 'pwsh' },
        { name: 'skill' },
      ],
      restrict: (arg) => {
        restrictCalls.push(arg);
        return () => {};
      },
    };
    const sys = { section: () => () => {}, suppressRuntimeContext: () => () => {} };
    const agent = {
      id: 'test-2751722562-g-914841492',
      ctx: {
        get: (k) => (k === 'systemPrompt' ? sys : k === 'tools' ? tools : undefined),
        systemPrompt: sys,
        tools,
        on: () => () => {},
      },
    };
    apply(ctx, baseConfig());
    await new Promise((r) => setTimeout(r, 10));
    const handlers = ctx.listeners.get('agent/created') ?? [];
    await handlers[0]({ agent });
    assert.deepStrictEqual(restrictCalls[0].allow, ['web_search', 'web_fetch']);
  } finally {
    if (oldProfileDir === undefined) delete process.env.DSH_PROFILE_DIR;
    else process.env.DSH_PROFILE_DIR = oldProfileDir;
    try {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      /* Windows 上 SQLite 文件可能还开着 */
    }
  }
});

console.log('\n=== 连接层配置正确传入 ===');

await t('transport 用的是 credentials 解析器（不是明文）', async () => {
  const ctx = mockCtx();
  const out = apply(ctx, baseConfig());
  const bot = out.bots[0];
  assert.strictEqual(bot.secrets.mode, 'credentials');
  assert.strictEqual(bot.secrets.wsConfigured, true);
  const token = await bot.transport._wsToken();
  assert.strictEqual(token, 'value-of-QQ_W');
});

await t('明文兜底也能用', async () => {
  const ctx = mockCtx();
  const cfgPlain = baseConfig();
  cfgPlain.accounts[0].httpTokenRef = '';
  cfgPlain.accounts[0].wsTokenRef = '';
  cfgPlain.accounts[0].wsToken = 'plain-ws';
  const out = apply(ctx, cfgPlain);
  const bot = out.bots[0];
  assert.strictEqual(bot.secrets.mode, 'plain');
  assert.strictEqual(await bot.transport._wsToken(), 'plain-ws');
});

console.log('\n=== 多账号 ===');

await t('两个账号 → 两条 bot 记录', async () => {
  const ctx = mockCtx();
  const cfg2 = baseConfig();
  cfg2.accounts.push({ ...cfg2.accounts[0], qq: '999' });
  const out = apply(ctx, cfg2);
  assert.strictEqual(out.bots.length, 2);
  assert.deepStrictEqual(out.bots.map((b) => b.account.qq), ['2751722562', '999']);
});

await t('两个账号各自创建 agent，preset 不同', async () => {
  const ctx = mockCtx();
  const cfg2 = baseConfig();
  cfg2.accounts[0].plugins = [{ name: 'mcp-a' }];
  cfg2.accounts.push({ ...cfg2.accounts[0], qq: '999', plugins: [{ name: 'mcp-b' }] });
  const out = apply(ctx, cfg2);
  await new Promise((r) => setTimeout(r, 10));
  await out.internals.getOrCreateAgent(out.bots[0], '2751722562:group:1');
  await out.internals.getOrCreateAgent(out.bots[1], '999:group:1');
  assert.strictEqual(ctx.created.length, 2);
  assert.strictEqual(ctx.created[0].meta.agentPreset, 'qq-bridge-2751722562');
  assert.strictEqual(ctx.created[1].meta.agentPreset, 'qq-bridge-999');
  // 两账号的 preset 内容确实不同（工具集隔离的地基）
  const [a, b] = ctx.registeredPresets;
  assert.deepStrictEqual(a.plugins.map((p) => p.name), ['mcp-a']);
  assert.deepStrictEqual(b.plugins.map((p) => p.name), ['mcp-b']);
});

console.log('\n=== 清理函数 ===');

await t('所有 effect 都返回了可调用的清理函数', async () => {
  const ctx = mockCtx();
  apply(ctx, baseConfig());
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(ctx.effects.length > 0, '应该有 effect');
  for (const d of ctx.effects) {
    assert.strictEqual(typeof d, 'function', '清理函数应该是函数');
    d(); // 不该抛
  }
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
