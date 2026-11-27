// 分析主人的人工标注（docs/sticker-labels-<account>.json），验证分类假设。
//
// 目的：
//   ① 她的分类分布 vs 模型原来的分布（验证「绷会更多」）
//   ② 模型标注的准确率（bad 比例）
//   ③ 从 memo 里提炼**现有 8 个 tag 装不下**的语义类别
//
// 跑法：node scripts/analyze-labels.mjs [account]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { listStickers } from '../src/sticker-db.js';

const ACCOUNT = process.argv[2] || '505456846';
const labels = JSON.parse(fs.readFileSync(path.join('docs', `sticker-labels-${ACCOUNT}.json`), 'utf8'));

const db = new DatabaseSync(
  path.join(os.homedir(), '.dsh', 'profiles', 'qqtest', 'qq-bridge', 'sticker.db'),
  { allowExtension: true },
);
const rows = listStickers(db, ACCOUNT);
db.close();

const shortId = (r) => {
  const m = String(r.md5 || '').toUpperCase();
  return m.length >= 8 ? m.slice(-8) : m;
};
const bySid = new Map(rows.map((r) => [shortId(r), r]));

// 大小写不敏感匹配
const norm = {};
for (const [k, v] of Object.entries(labels)) norm[k.toUpperCase()] = v;

let matched = 0;
const missing = [];
const humanTagCount = new Map();
const modelTagCount = new Map();
const memos = [];
let badCount = 0;
const pairwise = []; // {sid, human, model, bad}

for (const [sid, v] of Object.entries(norm)) {
  const r = bySid.get(sid);
  if (!r) { missing.push(sid); continue; }
  matched++;
  const human = Array.isArray(v.tags) ? v.tags : [];
  const model = Array.isArray(r.tags) ? r.tags : [];
  for (const t of human) humanTagCount.set(t, (humanTagCount.get(t) || 0) + 1);
  for (const t of model) modelTagCount.set(t, (modelTagCount.get(t) || 0) + 1);
  if (v.bad) badCount++;
  if (v.memo) memos.push({ sid, memo: String(v.memo), human, note: String(r.note || '') });
  pairwise.push({ sid, human, model, bad: !!v.bad });
}

const pct = (n, d) => (d ? ((n / d) * 100).toFixed(0) : '0');
const show = (m) => [...m.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t}=${n}`).join('  ');

console.log(`匹配 ${matched} / ${Object.keys(norm).length}（库里 ${rows.length} 张）`);
if (missing.length) console.log(`⚠️ 对不上的短 id：${missing.join(' ')}`);

console.log('\n=== ① 分类分布对比 ===');
console.log(`  主人标的（${matched} 张，可多选 → 总数 ${[...humanTagCount.values()].reduce((a, b) => a + b, 0)}）：`);
console.log(`    ${show(humanTagCount)}`);
console.log(`  模型原判（同一批）：`);
console.log(`    ${show(modelTagCount)}`);

console.log('\n=== ② 模型标注准确率 ===');
console.log(`  勾了「标注有问题」：${badCount} / ${matched}（${pct(badCount, matched)}%）`);

console.log('\n=== ③ 有 memo 的（含真实用法）===');
const groups = [
  { name: '无意义/冒泡（不是真表情）', re: /无意义|冒泡|随便发/ },
  { name: '我自己都不用（建议排除）', re: /我自己都不用/ },
  { name: '催更/请大佬创作', re: /催|请大佬|创作/ },
  { name: '管理/戒严', re: /管理|戒严/ },
  { name: '特定梗（需背景知识）', re: /梗|专门针对|新闻|判决/ },
  { name: '情绪/其他', re: /./ },
];
const bucketed = new Set();
for (const g of groups) {
  const hit = memos.filter((m) => !bucketed.has(m.sid) && g.re.test(m.memo));
  for (const m of hit) bucketed.add(m.sid);
  if (!hit.length) continue;
  console.log(`  【${g.name}】${hit.length} 条`);
  for (const m of hit) console.log(`    ${m.sid}  [${m.human.join('·') || '无标签'}]  ${m.memo}`);
}

console.log('\n=== ④ 她的判断 vs 模型判断：不一致的（只看双方都有标签的）===');
const diff = pairwise.filter((p) => p.human.length && p.model.length && !p.human.some((t) => p.model.includes(t)));
console.log(`  完全不一致：${diff.length} 条 / 可比 ${pairwise.filter((p) => p.human.length && p.model.length).length} 条`);
for (const d of diff.slice(0, 15)) {
  console.log(`    ${d.sid}  主人=${d.human.join('·')}  模型=${d.model.join('·')}`);
}

console.log('\n=== ⑤ 模型给了标签但她认为空的 ===');
const sheEmpty = pairwise.filter((p) => p.human.length === 0 && p.model.length > 0);
console.log(`  ${sheEmpty.length} 条`);
for (const d of sheEmpty.slice(0, 10)) console.log(`    ${d.sid}  模型=${d.model.join('·')}`);
