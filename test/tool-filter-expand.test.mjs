// `resolveToolAllow` 的「server 名展开」—— 2026-12-08 真 bug 的回归保护。
//
// ## 事故
//
// 日志：
//
// ```
// [agent] qqtest-…-g-485490399 restrict 失败：
//   tools.restrict() names unknown global tool "amarantine";
//   known global tools: mcp__amarantine__memory_recall, …
// ```
//
// 配置页里「只保留这些 MCP」填的是 **server 名**（`amarantine`），
// 而 `tools.restrict()` 只认 **工具名**（`mcp__amarantine__memory_recall`）。
//
// 后果不是「少几个工具」，而是**整段 restrict 抛错 ⇒ 工具收紧完全没生效**
// —— 「零工具」契约直接破了，模型会看到全部工具。
//
// ## 修法
//
// `resolveToolAllow` 现在把 server 名展开成该 server 下的所有工具；
// 展开不出来的名字一律丢掉（不然 restrict 会抛，反而更糟）。
//
// 跑法：node test/tool-filter-expand.test.mjs
import assert from 'node:assert';
import { resolveToolAllow } from '../src/tool-filter.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const AVAIL = [
  'mcp__amarantine__memory_recall',
  'mcp__amarantine__memory_remember',
  'mcp__qqfixture__fixture_echo',
  'read_mcp_resource',
  'working_directory',
];

const NEUTRAL = { mcpAllow: [], mcpDeny: [] };

console.log('=== server 名 → 工具名 ===');

t('**`amarantine` 展开成它的两个工具**（这条就是修的 bug）', () => {
  const r = resolveToolAllow(NEUTRAL, ['amarantine'], AVAIL);
  assert.deepStrictEqual(r.allow, [
    'mcp__amarantine__memory_recall',
    'mcp__amarantine__memory_remember',
  ]);
});

t('展开结果里**不含其它 server 的工具**', () => {
  const r = resolveToolAllow(NEUTRAL, ['amarantine'], AVAIL);
  assert.ok(!r.allow.some((n) => n.includes('qqfixture')), '串到别的 server 了');
});

t('合法的工具名原样保留', () => {
  const r = resolveToolAllow(NEUTRAL, ['mcp__qqfixture__fixture_echo', 'read_mcp_resource'], AVAIL);
  assert.deepStrictEqual(r.allow, ['mcp__qqfixture__fixture_echo', 'read_mcp_resource']);
});

t('工具名 + server 名混着也能处理', () => {
  const r = resolveToolAllow(NEUTRAL, ['working_directory', 'amarantine'], AVAIL);
  assert.deepStrictEqual(r.allow, [
    'working_directory',
    'mcp__amarantine__memory_recall',
    'mcp__amarantine__memory_remember',
  ]);
});

t('**认不出来的名字被丢掉**（交给 restrict 会抛，反而让收紧失效）', () => {
  const r = resolveToolAllow(NEUTRAL, ['amarantine', '根本不存在的'], AVAIL);
  assert.ok(!r.allow.includes('根本不存在的'));
  assert.strictEqual(r.allow.length, 2);
});

t('全都不认识 ⇒ 空数组（零工具），不抛', () => {
  const r = resolveToolAllow(NEUTRAL, ['不存在A', '不存在B'], AVAIL);
  assert.deepStrictEqual(r.allow, []);
});

console.log('\n=== 不传 available 时保持旧行为 ===');

t('不给 available ⇒ 原样返回（不展开、不过滤）', () => {
  const r = resolveToolAllow(NEUTRAL, ['amarantine'], undefined);
  assert.deepStrictEqual(r.allow, ['amarantine']);
});

t('available 是空数组 ⇒ 同样不展开', () => {
  const r = resolveToolAllow(NEUTRAL, ['amarantine'], []);
  assert.deepStrictEqual(r.allow, ['amarantine']);
});

console.log('\n=== 会话级 allow/deny 仍然生效 ===');

t('`mcpAllow` 非空 → 只留这些 server（在展开之后过滤）', () => {
  const r = resolveToolAllow({ mcpAllow: ['qqfixture'], mcpDeny: [] }, ['amarantine', 'qqfixture'], AVAIL);
  assert.deepStrictEqual(r.allow, ['mcp__qqfixture__fixture_echo']);
});

t('**`mcpDeny` 优先于 allow**', () => {
  const r = resolveToolAllow(
    { mcpAllow: [], mcpDeny: ['amarantine'] },
    ['amarantine', 'qqfixture'],
    AVAIL,
  );
  assert.ok(!r.allow.some((n) => n.includes('amarantine')));
  assert.ok(r.allow.some((n) => n.includes('qqfixture')));
});

t('零工具上限（baseAllow 空）不能被会话级撬开', () => {
  const r = resolveToolAllow({ mcpAllow: ['amarantine'], mcpDeny: [] }, [], AVAIL);
  assert.deepStrictEqual(r.allow, []);
});

console.log('\n=== 反假绿 ===');

t('AVAIL 里确实有两种 server（否则「不串」那条是空过）', () => {
  assert.ok(AVAIL.some((n) => n.includes('amarantine')));
  assert.ok(AVAIL.some((n) => n.includes('qqfixture')));
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
