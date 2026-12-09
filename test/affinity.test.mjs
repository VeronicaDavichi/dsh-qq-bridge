// 「反思」—— 喜恶打分 + 人设自改（2026-12-09 主人需求）。
//
// ## 需求原话
//
// > 「给一个 ai 能否修改自己人设卡的口子，然后给一个给 ai 对用户/事件打喜恶的口子，
// >   喜恶的默认值是 0，最大是 1，最小是 -1，其中如果记忆库需要关注度，
// >   那么关注度 = abs(喜恶+0.25) / 1.25」
//
// 追问后拍板：
// - 触发方式：**后台定期反思**
// - 人设自改：**不备份**；「人确不确认」是配置项（可选自动）；改完**通知紧急联系人**并带 diff
//
// ## 这组测试钉什么
//
// - 关注度公式的**端点值**（-1→0.6、-0.25→0、0→0.2、1→1），且恒在 [0,1]
// - 解析：两段格式、默认不记、人设段的各种边界（NOCHANGE / 太短 / 没写）
// - 存储：覆盖不追加、越界夹取
// - 接线：缓冲在观察之前（观察模式也能反思）、定时器存在、通知带 diff
//
// 跑法：node test/affinity.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  attentionFromScore,
  clampScore,
  parseReflect,
  shouldReflect,
  personaDiff,
  REFLECT_SYSTEM,
  DEFAULT_EVERY_MS,
} from '../src/affinity.js';
import { openAffinityDb, upsertAffinity, listAffinity, getAffinity } from '../src/affinity-db.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

console.log('=== 关注度公式：abs(喜恶+0.25)/1.25 ===');

t('**端点值全对**（这条公式是主人自己定的）', () => {
  assert.strictEqual(attentionFromScore(-1), 0.6);
  assert.strictEqual(attentionFromScore(-0.5), 0.2);
  assert.strictEqual(attentionFromScore(-0.25), 0);
  assert.strictEqual(attentionFromScore(0), 0.2);
  assert.strictEqual(attentionFromScore(0.5), 0.6);
  assert.strictEqual(attentionFromScore(1), 1);
});

t('**恒在 [0,1]**（记忆库只收这个范围）', () => {
  for (let s = -1; s <= 1.0001; s += 0.05) {
    const a = attentionFromScore(s);
    assert.ok(a >= 0 && a <= 1, `喜恶 ${s} 算出 ${a}`);
  }
});

t('**极厌恶也是高关注度**（attention 不是亲密度，不分正负）', () => {
  // 1.0 和 -1.0 都该是「高」，而不是 -1 变成 0
  assert.ok(attentionFromScore(-1) > attentionFromScore(0), '厌恶竟然比中性还低关注');
});

t('越界夹取：5 → 1，-5 → 0.6', () => {
  assert.strictEqual(attentionFromScore(5), 1);
  assert.strictEqual(attentionFromScore(-5), 0.6);
});

t('非数字按中性（0 → 0.2）', () => {
  assert.strictEqual(attentionFromScore('abc'), 0.2);
  assert.strictEqual(clampScore(NaN), 0);
});

t('结果不带浮点尾巴（≤4 位小数）', () => {
  for (const s of [0.1, 0.33, -0.77, 0.999]) {
    const a = attentionFromScore(s);
    assert.ok(String(a).length <= 6 || Number.isInteger(a), `${s} → ${a}`);
  }
});

console.log('\n=== 反思输出解析 ===');

const PERSONA = 'You are a member of a QQ group chat.\n\n直接说话，像群里的一员。不要解释你在做什么。禁止客服腔。';

t('喜恶行被解析成 {name, score, note}', () => {
  const r = parseReflect('喜恶\n- 小张 0.6 因为他总帮我\n- 小李 -0.4 老是阴阳怪气\n\n人设\nNOCHANGE');
  assert.deepStrictEqual(r.ratings.map((x) => x.name), ['小张', '小李']);
  assert.strictEqual(r.ratings[0].score, 0.6);
  assert.strictEqual(r.ratings[0].note, '因为他总帮我');
  assert.strictEqual(r.ratings[1].score, -0.4);
});

t('**NOCHANGE 不产生新人设**', () => {
  const r = parseReflect('喜恶\nNONE\n\n人设\nNOCHANGE');
  assert.strictEqual(r.persona, null);
  assert.strictEqual(r.why, 'nochange');
});

t('**新人设被完整取出**（不混进「人设」标题字）', () => {
  const r = parseReflect(`喜恶\nNONE\n\n人设\n${PERSONA}`);
  assert.ok(r.persona, '没解析出人设');
  assert.ok(!r.persona.startsWith('人设'), '标题字混进正文了');
  assert.ok(r.persona.includes('群里的一员'));
});

t('`### 人设` 这种装饰也认', () => {
  const r = parseReflect(`喜恶\nNONE\n\n### 人设\n${PERSONA}`);
  assert.ok(r.persona);
});

t('人设太短（<40 字）丢掉（多半是模型偷懒）', () => {
  const r = parseReflect('喜恶\nNONE\n\n人设\n我是鱼。');
  assert.strictEqual(r.persona, null);
  assert.strictEqual(r.why, 'persona-too-short');
});

t('只写喜恶不写人设段 ⇒ persona=null 且注明原因', () => {
  const r = parseReflect('喜恶\n- 小张 0.6');
  assert.strictEqual(r.persona, null);
  assert.strictEqual(r.why, 'no-persona-section');
});

t('乱码 / 空 ⇒ 什么都不做（默认沉默）', () => {
  assert.deepStrictEqual(parseReflect('哈哈哈哈哈'), { ratings: [], persona: null, why: 'no-persona-section' });
  assert.deepStrictEqual(parseReflect('').ratings, []);
  assert.deepStrictEqual(parseReflect(null).ratings, []);
});

t('`NONE` / 名字过长 / 重复 都被挡掉', () => {
  const r = parseReflect('喜恶\n- NONE 0.5 x\n- 小张 0.6 a\n- 小张 -0.6 b');
  assert.strictEqual(r.ratings.length, 1, JSON.stringify(r.ratings));
});

t('最多 6 条（成本可控）', () => {
  const lines = Array.from({ length: 12 }, (_, i) => `- 人${i} 0.5 理由`).join('\n');
  assert.ok(parseReflect(`喜恶\n${lines}\n\n人设\nNOCHANGE`).ratings.length <= 6);
});

console.log('\n=== 触发条件 ===');

const NOW = 1_800_000_000_000;
const H = 30 * 60 * 1000;

t('没消息不反思；到点反思；没到点等', () => {
  assert.strictEqual(shouldReflect({ now: NOW, lastAt: NOW - H, pendingCount: 0 }).reason, 'nothing-new');
  assert.strictEqual(shouldReflect({ now: NOW, lastAt: NOW - H, pendingCount: 5 }).reason, 'interval');
  assert.strictEqual(shouldReflect({ now: NOW, lastAt: NOW - 1000, pendingCount: 5 }).reason, 'waiting');
});

t('攒满提前反思', () => {
  assert.strictEqual(
    shouldReflect({ now: NOW, lastAt: NOW - 1000, pendingCount: 200, maxMessages: 200 }).reason,
    'full',
  );
});

t('默认间隔 30 分钟', () => {
  assert.strictEqual(DEFAULT_EVERY_MS, 1800000);
});

console.log('\n=== diff ===');

t('逐行标出增删', () => {
  const d = personaDiff('a\nb\nc', 'a\nB\nc');
  assert.ok(d.includes('- b'), d);
  assert.ok(d.includes('+ B'), d);
});

t('带长度变化', () => {
  assert.ok(/长度 \d+ → \d+ 字/.test(personaDiff('abc', 'abcdef')));
});

t('没变化时说清楚', () => {
  assert.strictEqual(personaDiff('a\nb', 'a\nb'), '（内容没变）');
});

console.log('\n=== 本地存储 ===');

t('**覆盖而不是追加**（分数是当前状态，不是流水账）', () => {
  const f = path.join(os.tmpdir(), `aff-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  const db = openAffinityDb(f);
  try {
    upsertAffinity(db, 'a', '小张', 0.6, '第一次');
    upsertAffinity(db, 'a', '小张', 0.9, '改主意了');
    const list = listAffinity(db, 'a');
    assert.strictEqual(list.length, 1, '追加了两条 —— 应该是覆盖');
    assert.strictEqual(list[0].score, 0.9);
    assert.strictEqual(list[0].note, '改主意了');
  } finally {
    db.close();
    fs.rmSync(f, { force: true });
  }
});

t('**`openAffinityDb` 直接返回 db，不是 {db}**（照抄表情库会炸）', () => {
  // 2026-12-09 真机：`return cache.db` 拿到 undefined ⇒ `prepare` 报错 ⇒ 喜恶没存下来。
  const f = path.join(os.tmpdir(), `aff-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  const db = openAffinityDb(f);
  try {
    assert.strictEqual(typeof db.prepare, 'function', 'openAffinityDb 返回的不是 db 本身');
    assert.strictEqual(db.db, undefined, '它不该是 {db} 包装');
  } finally {
    db.close();
    fs.rmSync(f, { force: true });
  }
  // 并且 index.js 里用的是 `return affinityDbCache`（不是 .db）
  const SRC0 = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  assert.ok(/return affinityDbCache;/.test(SRC0), 'index.js 还在 return cache.db');
});

t('按绝对值降序（印象深的排前面）', () => {
  const f = path.join(os.tmpdir(), `aff-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  const db = openAffinityDb(f);
  try {
    upsertAffinity(db, 'a', '轻', 0.1, '');
    upsertAffinity(db, 'a', '重', -0.9, '');
    assert.deepStrictEqual(listAffinity(db, 'a').map((x) => x.subject), ['重', '轻']);
  } finally {
    db.close();
    fs.rmSync(f, { force: true });
  }
});

t('越界夹取 + 没有的记录返回 null', () => {
  const f = path.join(os.tmpdir(), `aff-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  const db = openAffinityDb(f);
  try {
    upsertAffinity(db, 'a', 'x', 9, '');
    assert.strictEqual(getAffinity(db, 'a', 'x').score, 1);
    assert.strictEqual(getAffinity(db, 'a', '不存在'), null);
  } finally {
    db.close();
    fs.rmSync(f, { force: true });
  }
});

console.log('\n=== 接线 ===');

const SRC = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const CFG = fs.readFileSync(new URL('../src/session-config.js', import.meta.url), 'utf8');

t('会话配置有 5 个反思字段，且都挂在「反思」组', () => {
  for (const k of ['reflectEnabled', 'reflectEveryMs', 'reflectMaxMessages', 'reflectSyncAttention', 'personaAutoApply']) {
    assert.ok(new RegExp(`${k}: F\\(`).test(CFG), `缺 ${k}`);
  }
  assert.ok(/'反思'/.test(CFG), '组名没登记');
});

t('**反思缓冲在观察分支之前**（观察模式也要能反思）', () => {
  const iRef = SRC.indexOf('reflectPush(bot, key, st, msg, effWake.values)');
  const iObs = SRC.indexOf('observePush(key, st, msg, effWake.values)');
  assert.ok(iRef > 0 && iObs > 0, '找不到两处');
  assert.ok(iRef < iObs, '反思缓冲在观察之后 —— 观察模式下永远攒不到');
});

t('反思有定时器（群里安静也要能触发）', () => {
  assert.ok(/reflectTimers\.set\(/.test(SRC));
  assert.ok(/const reflectTimers = new Map\(\)/.test(SRC));
});

t('**起钟**（否则第一条消息就立刻反思）', () => {
  assert.ok(/if \(!st\.lastReflectAt\) st\.lastReflectAt = Date\.now\(\)/.test(SRC));
});

t('**人设自改会通知紧急联系人，且带 diff**', () => {
  const i = SRC.indexOf('async function applyPersonaSelfEdit');
  assert.ok(i > 0, '没有 applyPersonaSelfEdit');
  const seg = SRC.slice(i, i + 2500);
  assert.ok(/personaDiff\(/.test(seg), '没有算 diff');
  assert.ok(/contactQQ/.test(seg), '没通知紧急联系人');
  assert.ok(/sendText\('private'/.test(seg), '没发出去');
});

t('`personaAutoApply` 决定写正式卡还是草稿', () => {
  const i = SRC.indexOf('async function applyPersonaSelfEdit');
  const seg = SRC.slice(i, i + 2500);
  assert.ok(/const auto = values\?\.personaAutoApply === true/.test(seg));
  assert.ok(/\.draft/.test(seg), '没有草稿路径');
});

t('喜恶同步关注度走 memory_attention，且有推导退路', () => {
  const i = SRC.indexOf('async function flushReflect');
  const seg = SRC.slice(i, i + 5000);
  assert.ok(/memory_attention/.test(seg), '没有 memory_attention');
  assert.ok(/mcpServersOf\(/.test(seg), '没有按配置推导的退路');
  assert.ok(/attentionFromScore\(/.test(seg), '没有用公式');
});

t('`reflectSyncAttention=false` 时跳过同步', () => {
  assert.ok(/values\?\.reflectSyncAttention === false/.test(SRC));
});

console.log('\n=== 反假绿 ===');

t('提示词要求中性的人不要写（否则全是噪音）', () => {
  assert.ok(/中性的人不要写/.test(REFLECT_SYSTEM));
});

t('提示词给了明确的输出格式', () => {
  assert.ok(/喜恶/.test(REFLECT_SYSTEM));
  assert.ok(/人设/.test(REFLECT_SYSTEM));
  assert.ok(/NOCHANGE/.test(REFLECT_SYSTEM));
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
