// skill 依赖扫描单测（2026-12-15）：
// 显式 `depends-on` 优先 + 正文启发式兜底 + 递归 skill + 防环。
// 跑法：node test/skill-deps.test.mjs
import assert from 'node:assert';
import {
  parseFrontmatterDeps,
  heuristicDeps,
  resolveSkillDependencies,
} from '../src/skill-deps.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const TOOLS = [
  'skill',
  'mcp__apifox__getHttpEndpoint',
  'mcp__chrome-devtools__navigate_page',
  'mcp__amarantine__memory_recall',
  'mcp__depserver__do_thing',
  'mcp__genericserver__search',
  'read',
];
const SKILLS = ['root-skill', 'helper-skill', 'cycle-a', 'cycle-b'];

console.log('=== parseFrontmatterDeps：显式 depends-on ===');

await t('块列表形式', () => {
  const md = '---\nname: root-skill\ndepends-on:\n  - mcp:apifox\n  - skill:helper-skill\n---\n正文';
  assert.deepStrictEqual(parseFrontmatterDeps(md), [
    { kind: 'mcp', name: 'apifox' },
    { kind: 'skill', name: 'helper-skill' },
  ]);
});

await t('行内数组 + 引号', () => {
  const md = '---\ndepends-on: [mcp:apifox, "skill:helper-skill"]\n---\n';
  assert.deepStrictEqual(parseFrontmatterDeps(md), [
    { kind: 'mcp', name: 'apifox' },
    { kind: 'skill', name: 'helper-skill' },
  ]);
});

await t('depends_on 下划线也认', () => {
  const md = '---\ndepends_on: mcp:apifox\n---\n';
  assert.deepStrictEqual(parseFrontmatterDeps(md), [{ kind: 'mcp', name: 'apifox' }]);
});

await t('裸名字（kind 为空）保留给调用方推断', () => {
  const md = '---\ndepends-on:\n  - apifox\n---\n';
  assert.deepStrictEqual(parseFrontmatterDeps(md), [{ kind: '', name: 'apifox' }]);
});

await t('没有 frontmatter / 没有 depends-on → []', () => {
  assert.deepStrictEqual(parseFrontmatterDeps('正文 depends-on: mcp:apifox'), []);
  assert.deepStrictEqual(parseFrontmatterDeps('---\nname: x\n---\n正文'), []);
});

console.log('\n=== heuristicDeps：正文启发式 ===');

await t('server 名匹配（大小写不敏感）', () => {
  const r = heuristicDeps('这里需要 Apifox MCP server 来同步接口', { skills: SKILLS, tools: TOOLS, self: 'root-skill' });
  assert.deepStrictEqual(r.filter((d) => d.kind === 'mcp').map((d) => d.name), ['apifox']);
});

await t('完整工具名 mcp__<server>__<tool> 命中', () => {
  const r = heuristicDeps('调用 `mcp__amarantine__memory_recall` 查记忆', { skills: SKILLS, tools: TOOLS, self: 'root-skill' });
  assert.ok(r.some((d) => d.kind === 'mcp' && d.name === 'amarantine' && d.via === 'full-tool-name'));
});

await t('特征工具尾名（getHttpEndpoint）命中', () => {
  const r = heuristicDeps('先调用 getHttpEndpoint 拿结构', { skills: SKILLS, tools: TOOLS, self: 'root-skill' });
  assert.ok(r.some((d) => d.kind === 'mcp' && d.name === 'apifox' && d.via === 'tool-name'));
});

await t('通用短工具名（search）不误命中', () => {
  const r = heuristicDeps('search the web for answers', { skills: SKILLS, tools: TOOLS, self: 'root-skill' });
  assert.ok(!r.some((d) => d.kind === 'mcp' && d.name === 'genericserver'));
});

await t('其他 skill 名命中（排除自己）', () => {
  const r = heuristicDeps('先跑 helper-skill，再继续', { skills: SKILLS, tools: TOOLS, self: 'root-skill' });
  assert.ok(r.some((d) => d.kind === 'skill' && d.name === 'helper-skill'));
  const self = heuristicDeps('root-skill 自己', { skills: SKILLS, tools: TOOLS, self: 'root-skill' });
  assert.ok(!self.some((d) => d.kind === 'skill' && d.name === 'root-skill'));
});

console.log('\n=== resolveSkillDependencies：递归 + 显式 + 未解析 + 防环 ===');

const loaderFrom = (map) => async (name) => map[name];

await t('**root skill 未加载 → ok:false**', async () => {
  const r = await resolveSkillDependencies('missing', {
    loadSkill: loaderFrom({}),
    skillNames: SKILLS,
    tools: TOOLS,
  });
  assert.strictEqual(r.ok, false);
  assert.ok(/未加载/.test(r.reason));
});

await t('**显式声明 + 正文启发式合并**（显式 mcp 优先且不重复）', async () => {
  const md = [
    '---',
    'name: root-skill',
    'depends-on:',
    '  - mcp:apifox',
    '  - skill:helper-skill',
    '---',
    '正文也提到了 Apifox MCP 和 chrome-devtools MCP。',
  ].join('\n');
  const r = await resolveSkillDependencies('root-skill', {
    loadSkill: loaderFrom({ 'root-skill': md }),
    skillNames: SKILLS,
    tools: TOOLS,
  });
  assert.strictEqual(r.ok, true);
  assert.ok(r.mcp.some((m) => m.name === 'apifox' && m.via === 'explicit'));
  assert.ok(r.mcp.some((m) => m.name === 'chrome-devtools'));
  assert.ok(!r.mcp.some((m) => m.name === 'apifox' && m.via !== 'explicit'), '显式优先，不应再出现启发式的 apifox');
  assert.ok(r.skills.some((s) => s.name === 'helper-skill' && s.via === 'explicit'));
  // helper-skill 没有正文 → unresolved？
  assert.ok(r.unresolved.some((u) => u.kind === 'skill' && u.name === 'helper-skill'));
});

await t('**递归**：root → helper → dep MCP，记录 from 路径', async () => {
  const map = {
    'root-skill': '---\ndepends-on:\n  - skill:helper-skill\n---\n',
    'helper-skill': '---\ndepends-on:\n  - mcp:depserver\n---\n',
  };
  const r = await resolveSkillDependencies('root-skill', {
    loadSkill: loaderFrom(map),
    skillNames: SKILLS,
    tools: TOOLS,
  });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.skills.map((s) => s.name), ['helper-skill']);
  const dep = r.mcp.find((m) => m.name === 'depserver');
  assert.ok(dep, '递归依赖的 MCP 没扫出来');
  assert.deepStrictEqual(dep.from, ['root-skill', 'helper-skill']);
  assert.ok(dep.tools.includes('mcp__depserver__do_thing'));
  assert.deepStrictEqual(r.scanned.sort(), ['helper-skill', 'root-skill'].sort());
});

await t('**防环**：cycle-a ↔ cycle-b 不死循环，记录 cycles', async () => {
  const map = {
    'cycle-a': '---\ndepends-on:\n  - skill:cycle-b\n---\n',
    'cycle-b': '---\ndepends-on:\n  - skill:cycle-a\n---\n',
  };
  const r = await resolveSkillDependencies('cycle-a', {
    loadSkill: loaderFrom(map),
    skillNames: SKILLS,
    tools: TOOLS,
  });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(r.skills.map((s) => s.name).sort(), ['cycle-a', 'cycle-b']);
  assert.ok(r.cycles.length > 0, '没有记录环');
  assert.ok(r.cycles.some((c) => c.at === 'cycle-a' && c.from.includes('cycle-b')));
});

await t('未加载的 MCP / skill 进 unresolved（不假装能放行）', async () => {
  const md = '---\ndepends-on:\n  - mcp:nope\n  - skill:ghost\n---\n';
  const r = await resolveSkillDependencies('root-skill', {
    loadSkill: loaderFrom({ 'root-skill': md }),
    skillNames: SKILLS,
    tools: TOOLS,
  });
  assert.ok(r.unresolved.some((u) => u.kind === 'mcp' && u.name === 'nope'));
  assert.ok(r.unresolved.some((u) => u.kind === 'skill' && u.name === 'ghost'));
  assert.strictEqual(r.mcp.length, 0);
});

await t('裸名字按已加载工具/skill 自动推断类型', async () => {
  const md = '---\ndepends-on:\n  - apifox\n  - helper-skill\n---\n';
  const r = await resolveSkillDependencies('root-skill', {
    loadSkill: loaderFrom({ 'root-skill': md }),
    skillNames: SKILLS,
    tools: TOOLS,
  });
  assert.ok(r.mcp.some((m) => m.name === 'apifox' && m.via === 'explicit'));
  assert.ok(r.skills.some((s) => s.name === 'helper-skill' && s.via === 'explicit'));
});

await t('无法识别的显式依赖 → unresolved unknown', async () => {
  const md = '---\ndepends-on:\n  - 这不是依赖\n---\n';
  const r = await resolveSkillDependencies('root-skill', {
    loadSkill: loaderFrom({ 'root-skill': md }),
    skillNames: SKILLS,
    tools: TOOLS,
  });
  assert.ok(r.unresolved.some((u) => u.kind === 'unknown'));
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
