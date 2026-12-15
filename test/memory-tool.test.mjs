// 「长期记忆工具」账号级单值配置的单测（2026-12-15）。
//
// 约束：
//   - 只能配 0 或 1 个：类型（mcp/skill）+ 名字，必须成对；
//   - 只认已加载：mcp 展开成该 server 的真实工具名；skill 放行 `skill` 工具；
//   - 只有选 skill 时 preset 才需要额外挂 skill-filesystem + tool-skill。
//
// 跑法：node test/memory-tool.test.mjs
import assert from 'node:assert';
import {
  parseMemoryTool,
  memoryToolAllow,
  memoryToolPresetPlugins,
  isSkillAvailable,
} from '../src/memory-tool.js';
import { buildPresetDefinition } from '../src/preset.js';
import { Config } from '../src/config.js';
import { buildForm } from '../src/config-form.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const acc = (kind, name, over = {}) => ({
  qq: '2751722562',
  plugins: [],
  memoryToolKind: kind,
  memoryToolName: name,
  ...over,
});

console.log('=== parseMemoryTool：0 或 1 个 ===');

t('都留空 → 不配（合法）', () => {
  const r = parseMemoryTool(acc('', ''));
  assert.deepStrictEqual(r, { configured: false, ok: true, kind: '', name: '', reason: '' });
});

t('mcp + 一个名字 → 配好', () => {
  const r = parseMemoryTool(acc('mcp', 'amarantine'));
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.configured, true);
  assert.strictEqual(r.kind, 'mcp');
  assert.strictEqual(r.name, 'amarantine');
});

t('skill + 一个名字 → 配好', () => {
  const r = parseMemoryTool(acc('skill', 'path-verbatim'));
  assert.strictEqual(r.configured, true);
  assert.strictEqual(r.kind, 'skill');
  assert.strictEqual(r.name, 'path-verbatim');
});

t('类型大小写宽容（MCP → mcp）', () => {
  assert.strictEqual(parseMemoryTool(acc('MCP', 'amarantine')).kind, 'mcp');
});

t('**只填类型没填名字 → 无效**', () => {
  const r = parseMemoryTool(acc('mcp', ''));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.configured, false);
  assert.ok(/必须同时填/.test(r.reason));
});

t('**只填名字没填类型 → 无效**', () => {
  const r = parseMemoryTool(acc('', 'amarantine'));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.configured, false);
});

t('**类型不是 mcp/skill → 无效**', () => {
  const r = parseMemoryTool(acc('tool', 'read'));
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.configured, false);
  assert.ok(/mcp 或 skill/.test(r.reason));
});

t('**名字里塞多个（逗号/空格）→ 无效**（强制最多一个）', () => {
  for (const bad of ['a,b', 'a，b', 'a b', 'a、b']) {
    const r = parseMemoryTool(acc('mcp', bad));
    assert.strictEqual(r.ok, false, `「${bad}」应该被拒`);
    assert.ok(/只能填一个/.test(r.reason));
  }
});

console.log('\n=== memoryToolAllow：只放行已加载的 ===');

t('mcp：只放行该 server 的工具', () => {
  const spec = parseMemoryTool(acc('mcp', 'amarantine'));
  const got = memoryToolAllow(spec, [
    'mcp__amarantine__memory_recall',
    'mcp__amarantine__memory_remember',
    'mcp__qqfixture__fixture_echo',
    'read',
  ]);
  assert.deepStrictEqual(got, ['mcp__amarantine__memory_recall', 'mcp__amarantine__memory_remember']);
});

t('mcp：未加载 → []', () => {
  const spec = parseMemoryTool(acc('mcp', 'amarantine'));
  assert.deepStrictEqual(memoryToolAllow(spec, ['mcp__qqfixture__fixture_echo']), []);
});

t('skill：放行 skill 工具本身', () => {
  const spec = parseMemoryTool(acc('skill', 'path-verbatim'));
  assert.deepStrictEqual(memoryToolAllow(spec, ['skill', 'read', 'mcp__a__b']), ['skill']);
});

t('skill：skill 工具未加载 → []', () => {
  const spec = parseMemoryTool(acc('skill', 'path-verbatim'));
  assert.deepStrictEqual(memoryToolAllow(spec, ['read']), []);
});

t('没配 / 无效 → []', () => {
  assert.deepStrictEqual(memoryToolAllow(parseMemoryTool(acc('', '')), ['skill']), []);
  assert.deepStrictEqual(memoryToolAllow(parseMemoryTool(acc('oops', 'x')), ['skill']), []);
});

console.log('\n=== isSkillAvailable：只认已加载且可模型调用 ===');

t('已加载且 modelInvocable 默认 → true', () => {
  assert.strictEqual(
    isSkillAvailable([{ name: 'path-verbatim', invocation: { modelInvocable: true } }], 'path-verbatim'),
    true,
  );
  assert.strictEqual(isSkillAvailable([{ name: 'path-verbatim' }], 'path-verbatim'), true);
});

t('**disable-model-invocation → 不算可用**', () => {
  assert.strictEqual(
    isSkillAvailable([{ name: 'x', invocation: { modelInvocable: false } }], 'x'),
    false,
  );
});

t('未知 / 空 → false', () => {
  assert.strictEqual(isSkillAvailable([{ name: 'a' }], 'b'), false);
  assert.strictEqual(isSkillAvailable([], 'a'), false);
  assert.strictEqual(isSkillAvailable(null, 'a'), false);
});

console.log('\n=== preset 插件行：只有 skill 模式才挂 ===');

t('skill 模式 → 挂 skill-filesystem + tool-skill', () => {
  const rows = memoryToolPresetPlugins(acc('skill', 'path-verbatim'));
  assert.deepStrictEqual(rows.map((x) => x.name), [
    '@deepseek-ai/dsh-skill-filesystem',
    '@deepseek-ai/dsh-tool-skill',
  ]);
});

t('mcp / 不配 / 无效 → 不挂任何插件', () => {
  assert.deepStrictEqual(memoryToolPresetPlugins(acc('mcp', 'amarantine')), []);
  assert.deepStrictEqual(memoryToolPresetPlugins(acc('', '')), []);
  assert.deepStrictEqual(memoryToolPresetPlugins(acc('skill', '')), []);
});

t('**skill 模式 + 无 account.plugins → 也会生成 preset**', () => {
  const d = buildPresetDefinition(acc('skill', 'path-verbatim'), {});
  assert.ok(d, 'skill 模式需要 preset 承载 skill 工具');
  assert.deepStrictEqual(
    d.plugins.map((p) => p.name),
    ['@deepseek-ai/dsh-skill-filesystem', '@deepseek-ai/dsh-tool-skill'],
  );
});

t('skill 模式 + 已有 account.plugins → 保留原插件并追加 skill 工具（不重复）', () => {
  const a = acc('skill', 'path-verbatim', {
    plugins: [
      { name: '@deepseek-ai/dsh-mcp-client', id: 'mcp-a' },
      { name: '@deepseek-ai/dsh-tool-skill', id: 'my-tool-skill' },
    ],
  });
  const d = buildPresetDefinition(a, {});
  const names = d.plugins.map((p) => p.name);
  assert.ok(names.includes('@deepseek-ai/dsh-mcp-client'));
  assert.strictEqual(names.filter((n) => n === '@deepseek-ai/dsh-tool-skill').length, 1, '重复挂了 tool-skill');
});

t('mcp 模式 + 无 account.plugins → 不生成 preset（不需要额外挂载）', () => {
  assert.strictEqual(buildPresetDefinition(acc('mcp', 'amarantine'), {}), null);
});

console.log('\n=== 配置表单里能看到这两栏（账号级） ===');

t('Config 有 memoryToolKind / memoryToolName 两个字段', () => {
  const account = Config.dict.accounts.inner;
  assert.ok(account?.dict?.memoryToolKind, '缺 memoryToolKind');
  assert.ok(account?.dict?.memoryToolName, '缺 memoryToolName');
});

t('表单账号表格里两栏都直接显示，并且类型是下拉', () => {
  const groups = buildForm(Config, {}, { choices: {} });
  const accGroup = groups.find((g) => g.id === 'accounts');
  const cols = accGroup.fields[0].columns;
  const kind = cols.find((c) => c.key === 'memoryToolKind');
  const name = cols.find((c) => c.key === 'memoryToolName');
  assert.strictEqual(kind.essential, true);
  assert.strictEqual(name.essential, true);
  assert.strictEqual(kind.type, 'enum');
  assert.deepStrictEqual(kind.choices.map((c) => c.value), ['', 'mcp', 'skill']);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
