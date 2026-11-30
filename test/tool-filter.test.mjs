// 工具可见性过滤的测试（002 Task 4.2）。
//
// 防的回归：
//   ① **deny 输给 allow**（绕过 UI 直写 YAML 时必须是 deny 优先）
//   ② **会话级把账号没加载的工具「放宽」出来**（一个群撬开整账号的工具，越权）
//   ③ 非 MCP 工具被误伤（`read` / `write` 不该被 mcpDeny 干掉）
//   ④ 前缀匹配写错（`mcp__memory2__x` 被当成 `memory` 的）
//
// 跑法：node test/tool-filter.test.mjs
import assert from 'node:assert';
import { resolveToolAllow, mcpServersOf, isMcpToolOf } from '../src/tool-filter.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    const ret = fn();
    if (ret && typeof ret.then === 'function') throw new Error('本文件用同步 t()');
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const BASE = [
  'mcp__memory__recall',
  'mcp__memory__remember',
  'mcp__search__web',
  'read',
  'write',
  'bash',
];

console.log('=== 没有会话级配置：不限制 ===');

t('mcpAllow / mcpDeny 都空 → 原样保留', () => {
  assert.deepStrictEqual(resolveToolAllow({}, BASE).allow, BASE);
});

t('传 null 也不崩', () => {
  assert.deepStrictEqual(resolveToolAllow(null, BASE).allow, BASE);
});

console.log('\n=== mcpAllow：只留这些 server ===');

t('mcpAllow=[memory] → 只留 memory 的工具', () => {
  const r = resolveToolAllow({ mcpAllow: ['memory'] }, BASE);
  assert.deepStrictEqual(r.allow, ['mcp__memory__recall', 'mcp__memory__remember']);
});

t('mcpAllow 多个 server', () => {
  const r = resolveToolAllow({ mcpAllow: ['memory', 'search'] }, BASE);
  assert.strictEqual(r.allow.length, 3);
});

t('**非 MCP 工具也会被 mcpAllow 滤掉**（allow 非空就是白名单语义）', () => {
  const r = resolveToolAllow({ mcpAllow: ['memory'] }, BASE);
  assert.ok(!r.allow.includes('read'), 'read 不在白名单里，应该被滤掉');
});

console.log('\n=== mcpDeny：剔除这些 server ===');

t('mcpDeny=[memory] → memory 的工具全没了', () => {
  const r = resolveToolAllow({ mcpDeny: ['memory'] }, BASE);
  assert.ok(!r.allow.some((n) => n.startsWith('mcp__memory__')));
  assert.ok(r.allow.includes('mcp__search__web'), '别的 server 不受影响');
});

t('**非 MCP 工具不被 mcpDeny 误伤**', () => {
  const r = resolveToolAllow({ mcpDeny: ['memory'] }, BASE);
  assert.ok(r.allow.includes('read'));
  assert.ok(r.allow.includes('bash'));
});

t('前缀匹配要严格（mcp__memory2__x 不算 memory）', () => {
  const base = ['mcp__memory__a', 'mcp__memory2__b'];
  const r = resolveToolAllow({ mcpDeny: ['memory'] }, base);
  assert.deepStrictEqual(r.allow, ['mcp__memory2__b']);
});

console.log('\n=== deny 优先（关键）===');

t('**同一个 server 同时在 allow 和 deny 里 → deny 赢**', () => {
  const r = resolveToolAllow({ mcpAllow: ['memory', 'search'], mcpDeny: ['memory'] }, BASE);
  assert.ok(!r.allow.some((n) => n.startsWith('mcp__memory__')), 'deny 应该赢');
  assert.ok(r.allow.every((n) => n.startsWith('mcp__search__')), '只剩 search');
});

console.log('\n=== 不能放宽（越权防护）===');

t('**零工具基线 + 会话级想开 → 仍然是零工具**', () => {
  const r = resolveToolAllow({ mcpAllow: ['memory'] }, []);
  assert.deepStrictEqual(r.allow, []);
});

t('**会话说要但账号没加载 → allow 为空且报 notLoaded**', () => {
  const r = resolveToolAllow({ mcpAllow: ['nope'] }, BASE);
  assert.deepStrictEqual(r.allow, []);
  assert.deepStrictEqual(r.notLoadedServers, ['nope']);
});

t('账号加载了就不算 notLoaded', () => {
  const r = resolveToolAllow({ mcpAllow: ['memory'] }, BASE);
  assert.deepStrictEqual(r.notLoadedServers, []);
});

console.log('\n=== 健壮性 ===');

t('baseAllow 不是数组 → 当空', () => {
  assert.deepStrictEqual(resolveToolAllow({}, null).allow, []);
  assert.deepStrictEqual(resolveToolAllow({}, 'x').allow, []);
});

t('mcpAllow 里混空白与重复 → 去重去空', () => {
  const r = resolveToolAllow({ mcpAllow: [' memory ', '', 'memory'] }, BASE);
  assert.strictEqual(r.allow.length, 2);
  assert.deepStrictEqual(r.allowedServers, ['memory']);
});

t('available 给了就滤掉不存在的', () => {
  const r = resolveToolAllow({}, BASE, ['mcp__memory__recall']);
  assert.deepStrictEqual(r.allow, ['mcp__memory__recall']);
});

console.log('\n=== mcpServersOf / isMcpToolOf ===');

t('从定义里抽出 server 名（去重保序）', () => {
  const defs = BASE.map((n) => ({ name: n }));
  assert.deepStrictEqual(mcpServersOf(defs), ['memory', 'search']);
});

t('没有 MCP 时返回空数组', () => {
  assert.deepStrictEqual(mcpServersOf([{ name: 'read' }, { name: 'bash' }]), []);
  assert.deepStrictEqual(mcpServersOf(null), []);
});

t('isMcpToolOf 严格按前缀', () => {
  assert.strictEqual(isMcpToolOf('mcp__memory__recall', 'memory'), true);
  assert.strictEqual(isMcpToolOf('mcp__memory2__x', 'memory'), false);
  assert.strictEqual(isMcpToolOf('read', 'memory'), false);
  assert.strictEqual(isMcpToolOf('mcp__memory__x', ''), false);
});


t('**mcpServersOf 也接受纯工具名字符串**（003 踩过）', () => {
  // 原来只认 `{name}` 对象。003 里把 config.tools.allow（字符串数组）传进来时，
  // d?.name 是 undefined ⇒ 永远返回空 ⇒ 可见 MCP 永远为空 ⇒ 功能静默失效。
  assert.deepStrictEqual(mcpServersOf(['mcp__a__x', 'mcp__b__y', 'mcp__a__z']), ['a', 'b']);
  // 对象形状仍然工作
  assert.deepStrictEqual(mcpServersOf([{ name: 'mcp__a__x' }, { name: 'plain' }]), ['a']);
  // 混着也能认
  assert.deepStrictEqual(mcpServersOf(['mcp__a__x', { name: 'mcp__b__y' }]), ['a', 'b']);
  // 空/坏输入不崩
  assert.deepStrictEqual(mcpServersOf([]), []);
  assert.deepStrictEqual(mcpServersOf(null), []);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
