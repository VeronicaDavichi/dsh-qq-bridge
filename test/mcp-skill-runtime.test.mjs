// 工具指引的**运行时装配**测试（003 Phase 2）。
//
// 这一层测的不是渲染本身（那在 mcp-skill.test.mjs），而是：
//   ① 缓存：assemble 每轮都调，不能每次都重算/查库
//   ② 过滤联动：被 mcpDeny 掉的 MCP 不注入
//   ③ 失败隔离：渲染抛错时返回空串，绝不能连累人设/聊天
//   ④ 跳过可见性：被挡住但有指引配置的，要有日志（009 的规矩）
//
// 跑法：node test/mcp-skill-runtime.test.mjs
import assert from 'node:assert';
import { createSkillGuideProvider } from '../src/mcp-skill-runtime.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const SERVERS = ['amarantine', 'memory', 'github'];

function make(opts = {}) {
  const logs = [];
  let calls = 0;
  const guideFor = createSkillGuideProvider({
    serversOf: (values) => {
      calls++;
      return opts.servers ?? SERVERS;
    },
    log: (m) => logs.push(m),
  });
  return { guideFor, logs, calls: () => calls };
}

console.log('=== 基本行为 ===');

t('配了指引 → 有输出，含头尾', () => {
  const { guideFor } = make();
  const out = guideFor({ mcpSkills: { amarantine: '查记忆' } });
  assert.ok(out.includes('【工具使用指引'), out);
  assert.ok(out.includes('amarantine'));
});

t('**没配任何指引 → 空串**（不是空标题）', () => {
  const { guideFor } = make();
  // 内置默认里 amarantine/memory/github 都有，所以用 useDefaults 关掉的场景不适用。
  // 这里测「可见集合里全是没默认的」→ 靠传入未知 server 模拟
  const g = createSkillGuideProvider({ serversOf: () => ['unknown-x'], log: () => {} });
  assert.strictEqual(g({ mcpSkills: {} }), '');
});

t('空配置对象 → 不崩', () => {
  const { guideFor } = make();
  assert.strictEqual(guideFor(null), '');
  assert.strictEqual(guideFor(undefined), '');
  assert.strictEqual(guideFor('x'), '');
  assert.strictEqual(guideFor(42), '');
});

console.log('\n=== 缓存（assemble 每轮都调）===');

t('**同一个配置对象只算一次**', () => {
  const { guideFor, calls } = make();
  const values = { mcpSkills: { amarantine: '查记忆' } };
  guideFor(values);
  guideFor(values);
  guideFor(values);
  assert.strictEqual(calls(), 1, `serversOf 被调了 ${calls()} 次，应该只 1 次`);
});

t('**换了新配置对象 → 重新算**（保存后生效靠这个）', () => {
  const { guideFor, calls } = make();
  const v1 = { mcpSkills: { amarantine: '旧' } };
  guideFor(v1);
  const v2 = { mcpSkills: { amarantine: '新' } };
  const out2 = guideFor(v2);
  assert.strictEqual(calls(), 2);
  assert.ok(out2.includes('新'), '应该是新值');
});

t('缓存命中时结果与首次一致（逐字节）', () => {
  const { guideFor } = make();
  const v = { mcpSkills: { amarantine: '查记忆' } };
  assert.strictEqual(guideFor(v), guideFor(v));
});

console.log('\n=== 与 mcpAllow / mcpDeny 联动 ===');

t('**deny 掉的不注入**', () => {
  const { guideFor } = make();
  const out = guideFor({ mcpSkills: { amarantine: 'A', memory: 'M' }, mcpDeny: ['memory'] });
  assert.ok(out.includes('amarantine'));
  assert.ok(!out.includes('memory'), '被 deny 的还在');
});

t('allow 非空 → 只注入这些', () => {
  const { guideFor } = make();
  const out = guideFor({ mcpSkills: { amarantine: 'A', memory: 'M' }, mcpAllow: ['amarantine'] });
  assert.ok(out.includes('amarantine'));
  assert.ok(!out.includes('memory'));
});

t('**deny 优先于 allow**', () => {
  const { guideFor } = make();
  const out = guideFor({ mcpSkills: { amarantine: 'A' }, mcpAllow: ['amarantine'], mcpDeny: ['amarantine'] });
  assert.strictEqual(out, '');
});

t('**被挡住但有配指引的 → 有日志说明**（009 的规矩）', () => {
  const { guideFor, logs } = make();
  guideFor({ mcpSkills: { memory: 'M' }, mcpDeny: ['memory'] });
  const hit = logs.find((l) => l.includes('不可见'));
  assert.ok(hit, `缺日志，实际：${JSON.stringify(logs)}`);
  assert.ok(hit.includes('memory'), '日志要点名是哪个 MCP');
});

t('被挡住但**没**配指引的 → 不刷日志', () => {
  const { guideFor, logs } = make();
  guideFor({ mcpSkills: {}, mcpDeny: ['memory'] });
  assert.ok(!logs.some((l) => l.includes('不可见')), '没配指引就不该报警');
});

console.log('\n=== 失败隔离 ===');

t('**serversOf 抛错 → 返回空串，不抛**', () => {
  const logs = [];
  const g = createSkillGuideProvider({
    serversOf: () => { throw new Error('boom'); },
    log: (m) => logs.push(m),
  });
  assert.strictEqual(g({ mcpSkills: {} }), '');
  assert.ok(logs.some((l) => l.includes('渲染失败')), '应该有日志');
});

t('serversOf 返回非数组 → 当作空，不崩', () => {
  const g = createSkillGuideProvider({ serversOf: () => null, log: () => {} });
  assert.strictEqual(g({ mcpSkills: { amarantine: 'A' } }), '');
});

t('mcpSkills 是坏数据（数组）→ 不崩', () => {
  const { guideFor } = make();
  // 数组会被 renderSkillGuide 当成非对象，回落默认
  assert.doesNotThrow(() => guideFor({ mcpSkills: ['x'] }));
});

console.log('\n=== 零工具（tools.enabled=false）===');

t('**没加载任何 MCP → 空串**（不是 bug）', () => {
  const g = createSkillGuideProvider({ serversOf: () => [], log: () => {} });
  assert.strictEqual(g({ mcpSkills: { amarantine: 'A' } }), '');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
