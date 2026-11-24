// 每账号 preset 构造的单测（Task 4.4）。
// 跑法：node test/preset.test.mjs
import assert from 'node:assert';
import { buildPresetDefinition, accountPresetId, DEFAULT_PERSONA } from '../src/preset.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const cfg = (over = {}) => ({ llm: { personaPrefix: '', ...over.llm } });
const acc = (over = {}) => ({ qq: '2751722562', nickname: '', plugins: [], personPrefix: '', ...over });

console.log('=== accountPresetId ===');

t('带 qq-bridge- 前缀', () => {
  assert.strictEqual(accountPresetId('2751722562'), 'qq-bridge-2751722562');
});

t('不同账号不同 id', () => {
  assert.notStrictEqual(accountPresetId('1'), accountPresetId('2'));
});

t('数字输入也转成字符串', () => {
  assert.strictEqual(accountPresetId(12345), 'qq-bridge-12345');
});

console.log('\n=== buildPresetDefinition 基本形状 ===');

t('id 与 accountPresetId 一致', () => {
  const d = buildPresetDefinition(acc(), cfg());
  assert.strictEqual(d.id, 'qq-bridge-2751722562');
});

t('有 name / description / order', () => {
  const d = buildPresetDefinition(acc(), cfg());
  assert.ok(d.name.includes('2751722562'));
  assert.ok(d.description.includes('2751722562'));
  assert.strictEqual(d.order, 11);
});

t('第一个 plugins 行是 persona', () => {
  const d = buildPresetDefinition(acc(), cfg());
  assert.strictEqual(d.plugins[0].id, 'persona');
  assert.strictEqual(d.plugins[0].name, '@deepseek-ai/dsh-persona');
  assert.ok(typeof d.plugins[0].config.prefix === 'string');
});

t('nickname 出现在 preset 名称里', () => {
  const d = buildPresetDefinition(acc({ nickname: '白俄罗斯' }), cfg());
  assert.ok(d.name.includes('白俄罗斯'), `实际: ${d.name}`);
});

console.log('\n=== 人设优先级 ===');

t('账号级 personPrefix 优先于全局', () => {
  const d = buildPresetDefinition(acc({ personPrefix: '我是A' }), cfg({ llm: { personaPrefix: '我是全局' } }));
  assert.strictEqual(d.plugins[0].config.prefix, '我是A');
});

t('全局 personaPrefix 其次', () => {
  const d = buildPresetDefinition(acc(), cfg({ llm: { personaPrefix: '我是全局' } }));
  assert.strictEqual(d.plugins[0].config.prefix, '我是全局');
});

t('都没有则用内置兜底人设', () => {
  const d = buildPresetDefinition(acc(), cfg());
  assert.strictEqual(d.plugins[0].config.prefix, DEFAULT_PERSONA);
});

t('空白 personPrefix 视为没配', () => {
  const d = buildPresetDefinition(acc({ personPrefix: '   ' }), cfg({ llm: { personaPrefix: '全局' } }));
  assert.strictEqual(d.plugins[0].config.prefix, '全局');
});

console.log('\n=== 额外插件行（决定「加载哪些 MCP」）===');

t('空 plugins → 只有 persona 一行', () => {
  const d = buildPresetDefinition(acc(), cfg());
  assert.strictEqual(d.plugins.length, 1);
});

t('额外行被原样带上', () => {
  const row = { name: '@deepseek-ai/dsh-mcp-client', id: 'mcp-a', config: { server: 'x' } };
  const d = buildPresetDefinition(acc({ plugins: [row] }), cfg());
  assert.strictEqual(d.plugins.length, 2);
  assert.deepStrictEqual(d.plugins[1], row);
});

t('没有 id 的额外行自动补 extra-N', () => {
  const d = buildPresetDefinition(acc({ plugins: [{ name: 'mod' }] }), cfg());
  assert.strictEqual(d.plugins[1].id, 'extra-0');
});

t('没有 name 的行被丢弃', () => {
  const d = buildPresetDefinition(acc({ plugins: [{ id: 'x' }, null, { name: 'ok' }] }), cfg());
  assert.strictEqual(d.plugins.length, 2, '只保留有 name 的那条');
  assert.strictEqual(d.plugins[1].name, 'ok');
});

t('disabled 透传', () => {
  const d = buildPresetDefinition(acc({ plugins: [{ name: 'mod', disabled: true }] }), cfg());
  assert.strictEqual(d.plugins[1].disabled, true);
});

console.log('\n=== 关键：两账号的 preset 不同（REQ-6 验收）===');

t('两账号 → 两个不同 preset id', () => {
  const a = buildPresetDefinition(acc({ qq: '111' }), cfg());
  const b = buildPresetDefinition(acc({ qq: '222' }), cfg());
  assert.notStrictEqual(a.id, b.id);
});

t('两账号挂不同 MCP → plugins 行数不同（工具集隔离的地基）', () => {
  const a = buildPresetDefinition(acc({ qq: '111', plugins: [{ name: 'mcp-x' }] }), cfg());
  const b = buildPresetDefinition(acc({ qq: '222', plugins: [] }), cfg());
  assert.strictEqual(a.plugins.length, 2);
  assert.strictEqual(b.plugins.length, 1);
});

t('两账号不同 MCP → 模块名集合不同', () => {
  const a = buildPresetDefinition(acc({ qq: '111', plugins: [{ name: 'mcp-x' }] }), cfg());
  const b = buildPresetDefinition(acc({ qq: '222', plugins: [{ name: 'mcp-y' }] }), cfg());
  const namesA = a.plugins.map((r) => r.name);
  const namesB = b.plugins.map((r) => r.name);
  assert.ok(namesA.includes('mcp-x') && !namesA.includes('mcp-y'));
  assert.ok(namesB.includes('mcp-y') && !namesB.includes('mcp-x'));
});

t('不修改输入的 account 对象（纯函数）', () => {
  const input = acc({ plugins: [{ name: 'mcp-x' }] });
  const snapshot = JSON.stringify(input);
  buildPresetDefinition(input, cfg());
  assert.strictEqual(JSON.stringify(input), snapshot);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
