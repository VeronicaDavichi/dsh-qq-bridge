// `candidateMcpServers` 的单测 —— 2026-12-08「MCP 说明配不了」的回归保护。
//
// ## 修的什么
//
// 原来 `mcpVisible` 只认「已注册」的 MCP，而注册发生在 `agent/created`
// ——要等群里先有人说话。于是主人填了 `mcpAllow: ['amarantine']`，
// 界面仍然说「当前没有可见的 MCP」，**一行说明都写不了**。
//
// ## 为什么这条必须有单测
//
// E2E 只能验证「当前这个实例恰好是什么状态」。想证明并集语义，
// 得直接喂输入 —— 否则换个环境（比如已经加载过工具）就测不出来了。
//
// 跑法：node test/mcp-visible.test.mjs
import assert from 'node:assert';
import { candidateMcpServers } from '../src/mcp-visible.js';
import { visibleMcpServers } from '../src/mcp-skill.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

console.log('=== 并集：三个来源都算候选 ===');

t('**会话手填的也算**（这条就是修的 bug）', () => {
  const r = candidateMcpServers(
    { known: [], declared: [], sessionAllow: ['amarantine'] },
    visibleMcpServers,
  );
  assert.deepStrictEqual(r.visible, ['amarantine'], '手填了却看不到 ⇒ 又回到「配不了」');
  assert.deepStrictEqual(r.loaded, [], '还没加载，loaded 应该是空');
});

t('全局声明的也算', () => {
  const r = candidateMcpServers(
    { known: [], declared: ['mysql'], sessionAllow: [] },
    visibleMcpServers,
  );
  assert.deepStrictEqual(r.visible, ['mysql']);
});

t('已注册的算，且 loaded 里标出来', () => {
  const r = candidateMcpServers(
    { known: ['memory'], declared: [], sessionAllow: [] },
    visibleMcpServers,
  );
  assert.deepStrictEqual(r.visible, ['memory']);
  assert.deepStrictEqual(r.loaded, ['memory']);
});

t('三个来源合起来去重，且**已加载的排在前面**', () => {
  const r = candidateMcpServers(
    { known: ['memory'], declared: ['mysql', 'memory'], sessionAllow: ['amarantine', 'mysql'] },
    visibleMcpServers,
  );
  assert.deepStrictEqual(r.visible, ['memory', 'mysql', 'amarantine']);
  assert.deepStrictEqual(r.loaded, ['memory']);
});

console.log('\n=== allow / deny 仍然生效（不能因为放宽候选就无视过滤）===');

t('**deny 优先于 allow**（与 tool-filter 语义一致）', () => {
  const r = candidateMcpServers(
    { known: ['a'], declared: [], sessionAllow: ['a'], allow: ['a'], deny: ['a'] },
    visibleMcpServers,
  );
  assert.deepStrictEqual(r.visible, []);
});

t('allow 非空 → 只留这些', () => {
  const r = candidateMcpServers(
    { known: ['a', 'b'], declared: ['c'], sessionAllow: [], allow: ['a', 'c'] },
    visibleMcpServers,
  );
  assert.deepStrictEqual(r.visible.sort(), ['a', 'c']);
});

t('allow 空 → 不过滤', () => {
  const r = candidateMcpServers(
    { known: ['a'], declared: ['b'], sessionAllow: ['c'], allow: [], deny: [] },
    visibleMcpServers,
  );
  assert.deepStrictEqual(r.visible, ['a', 'b', 'c']);
});

console.log('\n=== 坏输入不崩 ===');

t('全部缺省 → 空数组（不抛）', () => {
  const r = candidateMcpServers({}, visibleMcpServers);
  assert.deepStrictEqual(r.visible, []);
  assert.deepStrictEqual(r.loaded, []);
});

t('null / 字符串 / 数字混进来不崩，且过滤掉非字符串脏值', () => {
  const r = candidateMcpServers(
    { known: null, declared: ['ok', '', null, 42], sessionAllow: 'not-an-array' },
    visibleMcpServers,
  );
  assert.ok(r.visible.includes('ok'), '正常的应该留下');
  assert.ok(r.visible.every((x) => typeof x === 'string' && x.length > 0));
});

t('空白名字被 trim 后丢弃', () => {
  const r = candidateMcpServers(
    { known: [], declared: ['  ', '\t', 'real'], sessionAllow: [] },
    visibleMcpServers,
  );
  assert.deepStrictEqual(r.visible, ['real']);
});

t('不给 filterFn 时用朴素 allow/deny（可选路径也要能用）', () => {
  const r = candidateMcpServers({ known: ['a', 'b'], allow: ['a'], deny: [] });
  assert.deepStrictEqual(r.visible, ['a']);
  assert.deepStrictEqual(r.loaded, ['a', 'b'], 'loaded 反映的是「已加载」，不受 allow 影响');
});

// ⚠️ 这条是变异测试逼出来的：一开始只测了「传 filterFn 时 deny 生效」，
//    而 `deny` 在**朴素回退路径**里自己也判一次。把朴素路径的 deny 注释掉，
//    12 条测试全绿 —— 说明那段代码没被测到。补上。
t('**朴素路径的 deny 也生效**（不传 filterFn 时）', () => {
  const r = candidateMcpServers({ known: ['a', 'b'], allow: [], deny: ['b'] });
  assert.deepStrictEqual(r.visible, ['a'], 'deny 没生效');
});

console.log('\n=== 反假绿 ===');

t('`visibleMcpServers` 确实被当成默认过滤器用（不是空转）', () => {
  const r = candidateMcpServers({ known: ['x'], declared: [], sessionAllow: [] }, visibleMcpServers);
  assert.strictEqual(r.visible.length, 1);
  assert.strictEqual(r.visible[0], 'x');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
