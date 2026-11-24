// 每账号 preset 构造 + 注册自检的单测。Task 4.4。
// 注意：2026-11-24 起 **人设不再走 preset**（走 src/persona.js），
// preset 只负责「每账号额外加载哪些插件行」。人设测试见 persona.test.mjs。
//
// 跑法：node test/preset.test.mjs
import assert from 'node:assert';
import {
  buildPresetDefinition,
  accountPresetId,
  verifyPreset,
  registerAccountPresets,
} from '../src/preset.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const cfg = (over = {}) => ({ llm: { personaPrefix: '', ...over.llm } });
const acc = (over = {}) => ({ qq: '2751722562', nickname: '', plugins: [], personPrefix: '', ...over });

console.log('=== accountPresetId ===');

await t('带 qq-bridge- 前缀', () => {
  assert.strictEqual(accountPresetId('2751722562'), 'qq-bridge-2751722562');
});

await t('不同账号不同 id', () => {
  assert.notStrictEqual(accountPresetId('1'), accountPresetId('2'));
});

await t('数字输入也转成字符串', () => {
  assert.strictEqual(accountPresetId(12345), 'qq-bridge-12345');
});

console.log('\n=== buildPresetDefinition：没有额外插件 → 不建 preset ===');

await t('plugins 为空 → 返回 null（人设由 persona.js 负责）', () => {
  assert.strictEqual(buildPresetDefinition(acc(), cfg()), null);
});

await t('plugins 里全是无效行 → 也返回 null', () => {
  assert.strictEqual(buildPresetDefinition(acc({ plugins: [{}, null, { id: 'x' }] }), cfg()), null);
});

console.log('\n=== buildPresetDefinition：有额外插件 ===');

const onePlug = () => acc({ plugins: [{ name: '@deepseek-ai/dsh-mcp-client', id: 'mcp-a', config: { s: 1 } }] });

await t('id 与 accountPresetId 一致', () => {
  assert.strictEqual(buildPresetDefinition(onePlug(), cfg()).id, 'qq-bridge-2751722562');
});

await t('有 name / description / order', () => {
  const d = buildPresetDefinition(onePlug(), cfg());
  assert.ok(d.name.includes('2751722562'));
  assert.ok(d.description.includes('2751722562'));
  assert.strictEqual(d.order, 11);
});

await t('description 说明人设不在这里', () => {
  assert.ok(buildPresetDefinition(onePlug(), cfg()).description.includes('persona.js'));
});

await t('nickname 出现在 preset 名称里', () => {
  const d = buildPresetDefinition(acc({ nickname: '白俄罗斯', plugins: [{ name: 'm' }] }), cfg());
  assert.ok(d.name.includes('白俄罗斯'), `实际: ${d.name}`);
});

await t('plugins 只有账号自己的行（没有 persona 行）', () => {
  const d = buildPresetDefinition(onePlug(), cfg());
  assert.strictEqual(d.plugins.length, 1);
  assert.strictEqual(d.plugins[0].name, '@deepseek-ai/dsh-mcp-client');
});

await t('没有 id 的行自动补 extra-N', () => {
  const d = buildPresetDefinition(acc({ plugins: [{ name: 'mod' }] }), cfg());
  assert.strictEqual(d.plugins[0].id, 'extra-0');
});

await t('没有 name 的行被丢弃', () => {
  const d = buildPresetDefinition(acc({ plugins: [{ id: 'x' }, null, { name: 'ok' }] }), cfg());
  assert.strictEqual(d.plugins.length, 1);
  assert.strictEqual(d.plugins[0].name, 'ok');
});

await t('disabled 透传', () => {
  const d = buildPresetDefinition(acc({ plugins: [{ name: 'mod', disabled: true }] }), cfg());
  assert.strictEqual(d.plugins[0].disabled, true);
});

await t('不修改输入的 account 对象（纯函数）', () => {
  const input = acc({ plugins: [{ name: 'mcp-x' }] });
  const snapshot = JSON.stringify(input);
  buildPresetDefinition(input, cfg());
  assert.strictEqual(JSON.stringify(input), snapshot);
});

console.log('\n=== 关键：两账号工具集隔离（REQ-6 验收）===');

await t('两账号 → 两个不同 preset id', () => {
  const a = buildPresetDefinition(acc({ qq: '111', plugins: [{ name: 'mcp-x' }] }), cfg());
  const b = buildPresetDefinition(acc({ qq: '222', plugins: [{ name: 'mcp-x' }] }), cfg());
  assert.notStrictEqual(a.id, b.id);
});

await t('两账号挂不同 MCP → 模块名集合不同', () => {
  const a = buildPresetDefinition(acc({ qq: '111', plugins: [{ name: 'mcp-x' }] }), cfg());
  const b = buildPresetDefinition(acc({ qq: '222', plugins: [{ name: 'mcp-y' }] }), cfg());
  const namesA = a.plugins.map((r) => r.name);
  const namesB = b.plugins.map((r) => r.name);
  assert.ok(namesA.includes('mcp-x') && !namesA.includes('mcp-y'));
  assert.ok(namesB.includes('mcp-y') && !namesB.includes('mcp-x'));
});

await t('一个账号有 MCP、另一个没有 → 一个有 preset 一个没有', () => {
  const a = buildPresetDefinition(acc({ qq: '111', plugins: [{ name: 'mcp-x' }] }), cfg());
  const b = buildPresetDefinition(acc({ qq: '222', plugins: [] }), cfg());
  assert.ok(a);
  assert.strictEqual(b, null);
});

console.log('\n=== verifyPreset：注册后回读自检（2026-11-24 事故补丁）===');

const svcList = (rows) => ({ list: async () => rows });

await t('list 里没有这条 → 判定失败', async () => {
  const r = await verifyPreset(svcList([{ id: 'other' }]), 'qq-bridge-111');
  assert.strictEqual(r.ok, false);
  assert.ok(r.reason.includes('找不到'));
});

await t('list 里有 broken → 判定失败并带原因', async () => {
  const r = await verifyPreset(
    svcList([{ id: 'qq-bridge-111', broken: 'service "systemPrompt" has been registered' }]),
    'qq-bridge-111',
  );
  assert.strictEqual(r.ok, false);
  assert.ok(r.reason.includes('has been registered'));
});

await t('list 里正常 → 通过', async () => {
  const r = await verifyPreset(svcList([{ id: 'qq-bridge-111' }]), 'qq-bridge-111');
  assert.strictEqual(r.ok, true);
});

await t('兼容 { presets: [...] } 形状', async () => {
  const r = await verifyPreset({ list: async () => ({ presets: [{ id: 'x' }] }) }, 'x');
  assert.strictEqual(r.ok, true);
});

await t('list 抛错 → 判定失败（不崩）', async () => {
  const r = await verifyPreset({ list: async () => { throw new Error('炸了'); } }, 'x');
  assert.strictEqual(r.ok, false);
  assert.ok(r.reason.includes('炸了'));
});

await t('服务不支持 list → 放行（无法验证不等于失败）', async () => {
  const r = await verifyPreset({}, 'x');
  assert.strictEqual(r.ok, true);
  assert.ok(r.reason.includes('无法验证'));
});

console.log('\n=== registerAccountPresets：失败要能被看见 ===');

const botsWith = (spec) => spec.map(({ qq, plugins = [] }) => ({
  account: { qq, nickname: '', plugins, personPrefix: '' },
}));

const mkFaults = () => {
  const reports = [];
  const api = {
    reports,
    recovered: 0,
    report: (k, d) => reports.push([k, d]),
    recover: () => { api.recovered++; },
  };
  return api;
};

await t('注册成功 + 回读通过 → 进 registered，并 recover', async () => {
  const logs = [];
  const f = mkFaults();
  const svc = { register: async () => async () => {}, list: async () => [{ id: 'qq-bridge-111' }] };
  const r = await registerAccountPresets(svc, botsWith([{ qq: '111', plugins: [{ name: 'm' }] }]), cfg(), (m) => logs.push(m), f);
  assert.deepStrictEqual(r.registered, ['qq-bridge-111']);
  assert.deepStrictEqual(r.failed, []);
  assert.strictEqual(f.recovered, 1);
  assert.ok(logs.some((l) => l.includes('回读验证通过')));
});

await t('注册成功但回读 broken → 进 failed + 上报 preset 故障 + 醒目日志', async () => {
  const logs = [];
  const f = mkFaults();
  const svc = {
    register: async () => async () => {},
    list: async () => [{ id: 'qq-bridge-111', broken: 'module not found' }],
  };
  const r = await registerAccountPresets(svc, botsWith([{ qq: '111', plugins: [{ name: 'm' }] }]), cfg(), (m) => logs.push(m), f);
  assert.deepStrictEqual(r.registered, []);
  assert.deepStrictEqual(r.failed, ['qq-bridge-111']);
  assert.strictEqual(f.reports.length, 1);
  assert.strictEqual(f.reports[0][0], 'preset');
  assert.ok(logs.some((l) => l.includes('⚠️')), '必须有醒目前缀');
  assert.ok(logs.some((l) => l.includes('编程助手人设')), '必须说明后果');
  assert.strictEqual(f.recovered, 0, '失败时不该 recover');
});

await t('register 抛错 → 进 failed + 上报（不崩）', async () => {
  const f = mkFaults();
  const svc = { register: async () => { throw new Error('boom'); } };
  const r = await registerAccountPresets(svc, botsWith([{ qq: '111', plugins: [{ name: 'm' }] }]), cfg(), () => {}, f);
  assert.deepStrictEqual(r.failed, ['qq-bridge-111']);
  assert.strictEqual(f.reports.length, 1);
});

await t('没有额外插件 → 不注册、不上报', async () => {
  const f = mkFaults();
  const logs = [];
  const svc = { register: async () => { throw new Error('不该被调用'); }, list: async () => [] };
  const r = await registerAccountPresets(svc, botsWith([{ qq: '111', plugins: [] }]), cfg(), (m) => logs.push(m), f);
  assert.deepStrictEqual(r.registered, []);
  assert.deepStrictEqual(r.failed, []);
  assert.strictEqual(f.reports.length, 0);
});

await t('服务不可用 → skipped，不上报故障', async () => {
  const f = mkFaults();
  const r = await registerAccountPresets(undefined, botsWith([{ qq: '111' }]), cfg(), () => {}, f);
  assert.strictEqual(r.skipped, 'service-unavailable');
  assert.strictEqual(f.reports.length, 0);
});

await t('显式 agentPreset → skipped，不上报', async () => {
  const f = mkFaults();
  const r = await registerAccountPresets(
    { register: async () => async () => {} },
    botsWith([{ qq: '111', plugins: [{ name: 'm' }] }]),
    { llm: { agentPreset: 'mine' } },
    () => {},
    f,
  );
  assert.strictEqual(r.skipped, 'explicit-preset');
  assert.strictEqual(f.reports.length, 0);
});

await t('两账号其中一个失败 → 另一个仍进 registered', async () => {
  const f = mkFaults();
  const svc = {
    register: async (def) => {
      if (def.id.endsWith('222')) throw new Error('只让 222 失败');
      return async () => {};
    },
    list: async () => [{ id: 'qq-bridge-111' }],
  };
  const r = await registerAccountPresets(
    svc,
    botsWith([{ qq: '111', plugins: [{ name: 'm' }] }, { qq: '222', plugins: [{ name: 'm' }] }]),
    cfg(),
    () => {},
    f,
  );
  assert.deepStrictEqual(r.registered, ['qq-bridge-111']);
  assert.deepStrictEqual(r.failed, ['qq-bridge-222']);
});

await t('faults 缺失也不崩', async () => {
  const svc = { register: async () => { throw new Error('x'); } };
  const r = await registerAccountPresets(svc, botsWith([{ qq: '111', plugins: [{ name: 'm' }] }]), cfg(), () => {}, undefined);
  assert.deepStrictEqual(r.failed, ['qq-bridge-111']);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
