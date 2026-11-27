// 把主人的人工标注应用进数据库（docs/sticker-labels-<account>.json）。
//
// 设计要点：
//   ① 人工标注 → `note_source = 'manual'`
//      ⇒ `stickersRedescribable()` 会排除它们，`updateStickerNote()` 也不会覆盖。
//        语义上 note_source 现在同时表示「note 是人工认可的 / tags 是人工给的」——
//        这样这 105 张**不会再被视觉模型重标**（省钱，也防止把人的判断冲掉）。
//   ② memo 里的真实用法 → 转成**用途标记**（META_TAGS），不是分类：
//      「我自己都不用」→ excluded   「无意义冒泡」→ 冒泡
//      「催大佬创作」  → 催更       「管理/戒严」  → 管理
//      「政治梗/专门针对」→ 梗
//   ③ 只改 tags，**不动 note**（视觉描述还是有用的，留着）
//
// 跑法：node scripts/apply-labels.mjs [account] [--dry]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { listStickers } from '../src/sticker-db.js';

const ACCOUNT = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : '505456846';
const DRY = process.argv.includes('--dry');

const labels = JSON.parse(fs.readFileSync(path.join('docs', `sticker-labels-${ACCOUNT}.json`), 'utf8'));
const db = new DatabaseSync(
  path.join(os.homedir(), '.dsh', 'profiles', 'qqtest', 'qq-bridge', 'sticker.db'),
  { allowExtension: true },
);
const rows = listStickers(db, ACCOUNT);
const shortId = (r) => {
  const m = String(r.md5 || '').toUpperCase();
  return m.length >= 8 ? m.slice(-8) : m;
};
const bySid = new Map(rows.map((r) => [shortId(r), r]));

/** memo → 用途标记（顺序有意义：先判更强语义的） */
const META_RULES = [
  { tag: 'excluded', re: /我自己都不用/ },
  { tag: '冒泡', re: /无意义|冒泡/ },
  { tag: '催更', re: /催.{0,3}创作|请大佬/ },
  { tag: '管理', re: /管理|戒严/ },
  { tag: '梗', re: /梗|专门针对|新闻|判决/ },
];

/** 一个条目最终该有哪些 tags */
function mergeTags(entry) {
  const base = (Array.isArray(entry.tags) ? entry.tags : []).map((t) => String(t).trim()).filter(Boolean);
  const out = [...base];
  const memo = String(entry.memo || '');
  if (memo) {
    for (const r of META_RULES) {
      if (r.re.test(memo) && !out.includes(r.tag)) out.push(r.tag);
    }
  }
  return out;
}

const plan = [];
let notFound = [];
for (const [rawSid, entry] of Object.entries(labels)) {
  const sid = String(rawSid).toUpperCase();
  const r = bySid.get(sid);
  if (!r) { notFound.push(sid); continue; }
  const nextTags = mergeTags(entry);
  const before = Array.isArray(r.tags) ? r.tags : [];
  const changed = JSON.stringify(before) !== JSON.stringify(nextTags);
  plan.push({ sid, id: r.id, before, nextTags, changed, noteSource: r.noteSource });
}

console.log(`账号 ${ACCOUNT}：标注 ${Object.keys(labels).length} 条，库中匹配 ${plan.length} 条`);
if (notFound.length) console.log(`⚠️ 对不上：${notFound.join(' ')}`);
console.log(`  需要更新：${plan.filter((p) => p.changed).length} 条`);

const stat = new Map();
for (const p of plan) for (const t of p.nextTags) stat.set(t, (stat.get(t) || 0) + 1);
console.log(`  新 tags 分布：${[...stat.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join('  ')}`);

console.log('\n=== 变更样例（前 8 条有变化的）===');
for (const p of plan.filter((x) => x.changed).slice(0, 8)) {
  console.log(`  ${p.sid}  [${p.before.join('·') || '空'}] → [${p.nextTags.join('·') || '空'}]`);
}

if (DRY) {
  console.log('\n（--dry 模式，没有写库）');
  db.close();
  process.exit(0);
}

const upd = db.prepare("UPDATE sticker SET tags = ?, note_source = 'manual', updated_at = ? WHERE id = ?");
const now = Date.now();
db.exec('BEGIN');
try {
  let n = 0;
  for (const p of plan) {
    upd.run(JSON.stringify(p.nextTags), now, p.id);
    n++;
  }
  db.exec('COMMIT');
  console.log(`\n✅ 已写入 ${n} 条（note_source 全部设为 manual）`);
} catch (e) {
  db.exec('ROLLBACK');
  console.error('❌ 写库失败，已回滚：', e.message);
  db.close();
  process.exit(1);
}

// 复核
const after = listStickers(db, ACCOUNT);
const manual = after.filter((r) => r.noteSource === 'manual').length;
const excluded = after.filter((r) => (r.tags || []).includes('excluded')).length;
console.log(`  复核：manual=${manual}  excluded=${excluded}  总=${after.length}`);
db.close();
