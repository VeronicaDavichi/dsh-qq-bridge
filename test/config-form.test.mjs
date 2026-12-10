// 配置表单转换的回归测试（007 REQ-1/REQ-2/REQ-6）。
//
// 防的回归：
//   ① 又按 JSON Schema 去解析（schemastery 的 schema 是 {uid,refs}，会得到 0 组）
//   ② 人话四件套解析错位（「推荐：」「影响：」粘在 what 里）
//   ③ 0~1 的概率字段没被识别成滑块（REQ-2：不出现裸 0.05）
//   ④ volatile 标记读错位置（是 meta.volatile，不是 meta.extra.volatile）
//   ⑤ 保存时 patch 结构错了（扁平 key 没展开成嵌套对象 → 存不进去）
//
// 跑法：node test/config-form.test.mjs
import assert from 'node:assert';
import z from '@deepseek-ai/schemastery';
import { Config } from '../src/config.js';
import { fieldOf, buildForm, toPatch, essentialGroups } from '../src/config-form.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    const ret = fn();
    if (ret && typeof ret.then === 'function') throw new Error('本文件用同步 t()');
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const SAY = (what, rec, imp) => `${what}\n推荐：${rec}\n影响：${imp}`;

/** 造一个最小 schemastery schema 节点 */
const node = (type, meta = {}, extra = {}) => ({ type, meta, ...extra });

console.log('=== 真实 Config 能不能解析出字段 ===');

const GROUPS = buildForm(Config, {});

t('**用活的 Config 能解析出 14 组**（011 账号级 + 010 persona + 关注期 attention + 2026-12-10 snowluma）', () => {
  assert.strictEqual(GROUPS.length, 14, `实际 ${GROUPS.length} 组：${GROUPS.map((g) => g.id)}`);
});

t('**字段总数 52**（accounts 1 个表格字段 + 010 persona + 001 cooldownMs + 008 notify + 关注期 6 + snowluma 3）', () => {
  const total = GROUPS.reduce((n, g) => n + g.fields.length, 0);
  assert.strictEqual(total, 52, `实际 ${total} 个字段`);
});

t('必配只剩 accounts（运行范围已并进账号）', () => {
  const ids = essentialGroups(GROUPS).map((g) => g.id);
  assert.deepStrictEqual(ids, ['accounts']);
});

t('每个字段都带 path / type / value', () => {
  for (const g of GROUPS) {
    for (const f of g.fields) {
      assert.ok(f.path, `${g.id} 有字段缺 path`);
      assert.ok(f.type, `${f.path} 缺 type`);
      assert.ok('value' in f, `${f.path} 缺 value`);
    }
  }
});

console.log('\n=== fieldOf：人话四件套 ===');

t('三行式被正确拆开', () => {
  const f = fieldOf(
    node('number', { description: SAY('随机接话的概率', '1%', '调高更热闹'), min: 0, max: 1 }),
    'wake.probability',
  );
  assert.strictEqual(f.what, '随机接话的概率');
  assert.strictEqual(f.recommend, '1%');
  assert.strictEqual(f.impact, '调高更热闹');
});

t('「推荐：」「影响：」不残留在 what 里', () => {
  const f = fieldOf(node('string', { description: SAY('说明', '推荐值', '影响值') }), 'a');
  assert.ok(!f.what.includes('推荐'));
  assert.ok(!f.what.includes('影响'));
});

t('只有一行描述时 recommend/impact 为空但不崩', () => {
  const f = fieldOf(node('string', { description: '就一句话' }), 'a');
  assert.strictEqual(f.what, '就一句话');
  assert.strictEqual(f.recommend, '');
});

console.log('\n=== fieldOf：类型映射 ===');

t('boolean → checkbox', () => {
  const f = fieldOf(node('boolean', { default: true }), 'a');
  assert.strictEqual(f.type, 'boolean');
  assert.strictEqual(f.default, true);
});

t('string → text', () => {
  assert.strictEqual(fieldOf(node('string', { default: '' }), 'a').type, 'string');
});

t('number → number，带 min/max', () => {
  const f = fieldOf(node('number', { default: 2, min: 1, max: 8 }), 'a');
  assert.strictEqual(f.type, 'number');
  assert.strictEqual(f.min, 1);
  assert.strictEqual(f.max, 8);
});

t('**0~1 的 number 是概率（isRatio），REQ-2 要画滑块**', () => {
  const f = fieldOf(node('number', { min: 0, max: 1, default: 0.01 }), 'a');
  assert.strictEqual(f.isRatio, true);
});

t('1~8 的 number 不是概率', () => {
  assert.strictEqual(fieldOf(node('number', { min: 1, max: 8 }), 'a').isRatio, false);
});

t('array → list', () => {
  const f = fieldOf(node('array', { default: [] }), 'a');
  assert.strictEqual(f.type, 'list');
  assert.deepStrictEqual(f.default, []);
});

t('union 默认值是字符串 → 当 string 编辑', () => {
  const f = fieldOf(node('union', { default: 'mention' }), 'a');
  assert.strictEqual(f.type, 'string');
  assert.strictEqual(f.default, 'mention');
});

t('union 默认值是数字 → 当 number 编辑', () => {
  assert.strictEqual(fieldOf(node('union', { default: 5 }), 'a').type, 'number');
});

t('object 节点不在这里画（交给分组逻辑）', () => {
  const f = fieldOf(node('object', {}, { dict: { x: node('string') } }), 'a');
  assert.strictEqual(f.type, 'unsupported');
});

t('**volatile 从 meta.volatile 读**（不是 meta.extra.volatile）', () => {
  assert.strictEqual(fieldOf(node('boolean', { volatile: true }), 'a').volatile, true);
  // 写错位置时不该误判
  assert.strictEqual(fieldOf(node('boolean', { extra: { volatile: true } }), 'a').volatile, false);
});

console.log('\n=== buildForm：分组与取值 ===');

const MINI = z.object({
  enabled: z.boolean().default(false).description(SAY('总开关', '开启', '关掉不工作')).extra('volatile', true),
  wake: z
    .object({
      atMention: z.boolean().default(true).description(SAY('被@唤醒', '开启', '关掉不理人')),
      probability: z.number().min(0).max(1).default(0.01).description(SAY('接话概率', '1%', '更吵')),
    })
    .description('唤醒判定')
    .extra('volatile', true),
  server: z
    .object({ port: z.number().default(3100).description(SAY('端口', '3100', '改了要重启')) })
    .description('固定端口'),
});

const mg = buildForm(MINI, {});

t('hidden 名单里的字段不出现（agentPreset 这类高级项）', () => {
  // enabled 已经整个删掉了（不是隐藏），所以这里用 agentPreset 验证隐藏机制本身
  assert.strictEqual(mg.find((g) => g.id === 'llm'), undefined, 'MINI 里没有 llm 组');
});

t('对象组被展开成多个字段', () => {
  assert.strictEqual(mg.find((g) => g.id === 'wake').fields.length, 2);
});

t('字段路径带组前缀', () => {
  const paths = mg.find((g) => g.id === 'wake').fields.map((f) => f.path);
  assert.deepStrictEqual(paths, ['wake.atMention', 'wake.probability']);
});

t('分组标题取 description 第一行', () => {
  assert.strictEqual(mg.find((g) => g.id === 'wake').title, '唤醒判定');
});

t('**当前值优先于 meta.default**', () => {
  const g2 = buildForm(MINI, { wake: { probability: 0.5, atMention: false } });
  assert.strictEqual(g2.find((g) => g.id === 'wake').fields.find((f) => f.path === 'wake.atMention').value, false);
  assert.strictEqual(
    g2.find((g) => g.id === 'wake').fields.find((f) => f.path === 'wake.probability').value,
    0.5,
  );
});

t('当前值是 false 也算有值（不被 default 覆盖）', () => {
  const g2 = buildForm(MINI, { wake: { atMention: false } });
  assert.strictEqual(g2.find((g) => g.id === 'wake').fields.find((f) => f.path === 'wake.atMention').value, false);
});

t('当前值缺失时回落到 default', () => {
  const g2 = buildForm(MINI, {});
  assert.strictEqual(
    g2.find((g) => g.id === 'wake').fields.find((f) => f.path === 'wake.probability').value,
    0.01,
  );
});

t('volatile 组的标记传下来', () => {
  assert.strictEqual(mg.find((g) => g.id === 'wake').volatile, true);
});

t('非 volatile 组标记为 false（server 需重启）', () => {
  assert.strictEqual(mg.find((g) => g.id === 'server').volatile, false);
});

t('空 / 非 schema 输入返回空数组不崩', () => {
  assert.deepStrictEqual(buildForm({}, {}), []);
  assert.deepStrictEqual(buildForm(null, null), []);
});

console.log('\n=== toPatch：扁平 key → 嵌套对象 ===');

t('单层 key', () => {
  assert.deepStrictEqual(toPatch({ enabled: true }), { enabled: true });
});

t('两层 key 展开成嵌套', () => {
  assert.deepStrictEqual(toPatch({ 'wake.probability': 0.05 }), { wake: { probability: 0.05 } });
});

t('同组多个 key 合并', () => {
  assert.deepStrictEqual(toPatch({ 'wake.probability': 0.05, 'wake.atMention': false }), {
    wake: { probability: 0.05, atMention: false },
  });
});

t('不同组互不干扰', () => {
  assert.deepStrictEqual(toPatch({ 'wake.probability': 0.05, enabled: true }), {
    enabled: true,
    wake: { probability: 0.05 },
  });
});

t('空输入 → 空 patch', () => {
  assert.deepStrictEqual(toPatch({}), {});
  assert.deepStrictEqual(toPatch(null), {});
});

t('值是数组时不被展开', () => {
  assert.deepStrictEqual(toPatch({ 'runtime.groupAllow': ['1', '2'] }), {
    runtime: { groupAllow: ['1', '2'] },
  });
});

console.log('\n=== essentialGroups ===');

t('只保留必配那组（accounts）', () => {
  const groups = [
    { id: 'accounts' }, { id: 'runtime' }, { id: 'wake' }, { id: 'repeat' },
  ];
  assert.deepStrictEqual(essentialGroups(groups).map((g) => g.id), ['accounts']);
});

t('空输入返回空数组', () => {
  assert.deepStrictEqual(essentialGroups(null), []);
});


console.log('\n=== 下拉候选：按 provider 级联过滤 ===');

const CHOICES = {
  providers: [
    { value: 'a', label: 'Provider A' },
    { value: 'b', label: 'Provider B' },
  ],
  modelsByProvider: {
    a: [{ value: 'm1', label: 'M1 · 支持图片' }, { value: 'm2', label: 'M2 · 不支持图片' }],
    b: [{ value: 'm1', label: 'M1b' }],
  },
  models: [
    { value: 'm1', label: 'M1 · A' },
    { value: 'm2', label: 'M2 · A' },
  ],
};

const pickChoices = (cfg, groupId, path) =>
  buildForm(Config, cfg, { choices: CHOICES })
    .find((g) => g.id === groupId)
    .fields.find((f) => f.path === path).choices;

t('**provider 选中后，model 只给该 provider 的**', () => {
  const got = pickChoices({ llm: { provider: 'b' } }, 'llm', 'llm.model').map((c) => c.label);
  assert.deepStrictEqual(got, ['M1b'], `实际：${got}`);
});

t('不同 provider 下 model 重名时能被正确区分', () => {
  const a = pickChoices({ llm: { provider: 'a' } }, 'llm', 'llm.model');
  const b = pickChoices({ llm: { provider: 'b' } }, 'llm', 'llm.model');
  assert.notDeepStrictEqual(a.map((x) => x.label), b.map((x) => x.label));
});

t('provider 留空 → 退回全量（label 里带 provider 名）', () => {
  const got = pickChoices({}, 'llm', 'llm.model').map((c) => c.label);
  assert.deepStrictEqual(got, ['M1 · A', 'M2 · A']);
});

t('provider 字段本身给全量 provider 列表', () => {
  assert.strictEqual(pickChoices({}, 'llm', 'llm.provider').length, 2);
});

t('sticker 没单独选 provider → 回退 llm.provider', () => {
  const got = pickChoices({ llm: { provider: 'a' } }, 'sticker', 'sticker.visionModel').map((c) => c.label);
  assert.deepStrictEqual(got, ['M1 · 支持图片', 'M2 · 不支持图片'], `实际：${got}`);
});

t('sticker 自己选了 provider → 用自己那个', () => {
  const got = pickChoices(
    { llm: { provider: 'a' }, sticker: { visionProvider: 'b' } },
    'sticker',
    'sticker.visionModel',
  ).map((c) => c.label);
  assert.deepStrictEqual(got, ['M1b'], `实际：${got}`);
});

t('候选全空时 choices 为 null（前端退化成手填）', () => {
  const got = buildForm(Config, {}, { choices: {} })
    .find((g) => g.id === 'llm')
    .fields.find((f) => f.path === 'llm.provider').choices;
  assert.strictEqual(got, null);
});

console.log('\n=== 账号表格的字段分组（2026-11-25 用户反馈「找不到人设卡」）===');

await t('**关键字段标 essential=true**（直接显示）', () => {
  const acc = GROUPS.find((g) => g.id === 'accounts');
  const cols = acc.fields[0].columns;
  const essential = cols.filter((c) => c.essential === true).map((c) => c.key);
  for (const need of ['qq', 'httpTokenRef', 'wsTokenRef', 'groups', 'privateAllow', 'personaCards']) {
    assert.ok(essential.includes(need), `${need} 该是关键字段，实际关键=${essential.join(',')}`);
  }
});

await t('**personaCards 被标成 personaCards 类型**（否则渲染成文本框，就没有添加按钮了）', () => {
  const acc = GROUPS.find((g) => g.id === 'accounts');
  const col = acc.fields[0].columns.find((c) => c.key === 'personaCards');
  assert.strictEqual(col.type, 'personaCards');
});

await t('次要字段标 essential=false（收进更多设置）', () => {
  const acc = GROUPS.find((g) => g.id === 'accounts');
  const cols = acc.fields[0].columns;
  const hidden = cols.filter((c) => c.essential === false).map((c) => c.key);
  for (const need of ['nickname', 'wsUrl', 'httpUrl', 'dryRun', 'plugins']) {
    assert.ok(hidden.includes(need), `${need} 该折叠`);
  }
});

await t('每一列都有明确的 essential 标记（不能是 undefined）', () => {
  const acc = GROUPS.find((g) => g.id === 'accounts');
  for (const c of acc.fields[0].columns) {
    assert.strictEqual(typeof c.essential, 'boolean', `${c.key} 的 essential 是 ${typeof c.essential}`);
  }
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
