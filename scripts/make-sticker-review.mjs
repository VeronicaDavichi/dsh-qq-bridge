// 生成表情标注对照页（给主人肉眼验收用）。
//
// 为什么做成 HTML：光看「note 文本」判断不出标得对不对，
// 必须**图和标注放在一起**才能一眼看出「这张图标成这样是瞎编还是真读懂了」。
//
// 跑法：node scripts/make-sticker-review.mjs [account]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { listStickers } from '../src/sticker-db.js';
import { META_TAGS, isExcluded } from '../src/stickers.js';

const ACCOUNT = process.argv[2] || '505456846';
const dbPath = path.join(os.homedir(), '.dsh', 'profiles', 'qqtest', 'qq-bridge', 'sticker.db');
const db = new DatabaseSync(dbPath, { allowExtension: true });
const rows = listStickers(db, ACCOUNT);
db.close();

if (rows.length === 0) {
  console.error(`❌ 账号 ${ACCOUNT} 库里没有表情`);
  process.exit(1);
}

/**
 * 短 id：取 md5 的**后 8 位**。
 *
 * ⚠️ 2026-11-27：一开始我取的是**前** 8 位，结果子代理文档里点名的
 * 「219F95FD」这类编号一条都对不上（它用的是后 8 位）。
 * 因为它已经写进 `docs/sticker-notes-505456846.md`，这里是按它对齐，
 * 方便两边交叉核对。
 */
const shortId = (r) => {
  const md5 = String(r.md5 || '').toUpperCase();
  if (md5.length >= 8) return md5.slice(-8);
  return md5 || String(r.id || '').slice(-8).toUpperCase();
};

/** 高频雷同句式 —— 用来量化「标注是不是套模板」 */
const TEMPLATE_WORDS = ['离谱', '无语', '逆天', '震惊', '心累', '嫌弃'];

/** 子代理点名「看过原图、认为可能跑偏」的那几张（它给的就是短 id） */
const FLAGGED = {
  '219F95FD': '同一套梗（拎起来抖）另一张标对了，这张标成「发癫/想揍人」',
  '0D00A7EB': '同套梗，这张标成「抖一抖看有没有粮」（对照用）',
  '59792F87': '与 8570F523 措辞不同但意思几乎一样，至少一张错',
  '8570F523': '与 59792F87 同上',
  'FDBE28E3': '备注「无生命体征雕」，标注编出「熬夜打游戏不回消息」，图上只有「喂！喂！」',
};

const items = rows.map((r, i) => {
  const note = String(r.note || '').trim();
  const desc = String(r.qqDesc || '').trim();
  const tags = Array.isArray(r.tags) ? r.tags : [];
  const sid = shortId(r);
  const tmplHits = TEMPLATE_WORDS.filter((w) => note.includes(w));
  return {
    no: i + 1,
    sid,
    url: String(r.url || ''),
    desc,
    note,
    tags,
    source: String(r.noteSource || ''),
    hasDesc: Boolean(desc),
    hasTags: tags.length > 0,
    tmplHits,
    // 用「md5 包含」而不是精确等于：短 id 取前 8 还是后 8，将来改了也不会漏
    flag: Object.entries(FLAGGED).find(([k]) => String(r.md5 || '').toUpperCase().includes(k))?.[1] || '',
  };
});

// ── 统计 ──
const stat = {
  total: items.length,
  withDesc: items.filter((x) => x.hasDesc).length,
  visual: items.filter((x) => !x.hasDesc).length,
  withTags: items.filter((x) => x.hasTags).length,
  noTags: items.filter((x) => !x.hasTags).length,
  flagged: items.filter((x) => x.flag).length,
  tmpl: items.filter((x) => x.tmplHits.length > 0).length,
};
const tagCount = new Map();
for (const it of items) for (const t of it.tags) tagCount.set(t, (tagCount.get(t) || 0) + 1);
const tagRank = [...tagCount.entries()].sort((a, b) => b[1] - a[1]);

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const cards = items
  .map((it) => {
    const cls = ['card'];
    if (it.flag) cls.push('flagged');
    const badges = [];
    badges.push(it.hasDesc ? '<span class="b b-desc">有原备注</span>' : '<span class="b b-vis">纯视觉</span>');
    if (it.hasTags) badges.push(`<span class="b b-tag">${esc(it.tags.join(' · '))}</span>`);
    else badges.push('<span class="b b-notag">无标签</span>');
    if (it.tmplHits.length) badges.push(`<span class="b b-tmpl">套话：${esc(it.tmplHits.join('/'))}</span>`);

    return `<div class="${cls.join(' ')}" data-no="${it.no}" data-desc="${it.hasDesc ? 1 : 0}" data-tags="${it.hasTags ? 1 : 0}" data-flag="${it.flag ? 1 : 0}" data-tmpl="${it.tmplHits.length ? 1 : 0}" data-text="${esc((it.desc + ' ' + it.note + ' ' + it.tags.join(' ')).toLowerCase())}">
  <div class="thumb"><img src="${esc(it.url)}" loading="lazy" alt=""></div>
  <div class="meta">
    <div class="top"><span class="no">#${it.no}</span><code>${esc(it.sid)}</code></div>
    ${it.desc ? `<div class="desc"><b>QQ 原备注</b>${esc(it.desc)}</div>` : ''}
    <div class="note">${esc(it.note)}</div>
    <div class="tags">${badges.join('')}</div>
    ${it.flag ? `<div class="flag">🚩 ${esc(it.flag)}</div>` : ''}
  </div>
</div>`;
  })
  .join('\n');

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>表情标注对照 · ${esc(ACCOUNT)}</title>
<style>
:root{--bg:#0d1117;--card:#161b22;--line:#30363d;--fg:#e6edf3;--dim:#8b949e;--acc:#58a6ff;--ok:#3fb950;--warn:#d29922;--bad:#f85149}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.55 -apple-system,"Segoe UI",system-ui,"Microsoft YaHei",sans-serif}
header{position:sticky;top:0;z-index:9;background:rgba(13,17,23,.96);backdrop-filter:blur(8px);border-bottom:1px solid var(--line);padding:14px 20px}
h1{margin:0 0 10px;font-size:17px;font-weight:600}
.stats{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px}
.stat{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:6px 11px;font-size:12.5px}
.stat b{color:var(--acc);font-size:15px;margin-left:4px}
.bar{display:flex;flex-wrap:wrap;gap:7px;align-items:center}
button{background:var(--card);color:var(--fg);border:1px solid var(--line);border-radius:7px;padding:5px 11px;font-size:12.5px;cursor:pointer}
button:hover{border-color:var(--acc)}
button.on{background:var(--acc);color:#0d1117;border-color:var(--acc);font-weight:600}
input[type=search]{background:var(--card);color:var(--fg);border:1px solid var(--line);border-radius:7px;padding:6px 11px;font-size:12.5px;min-width:220px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:12px;padding:16px 20px 60px}
.card{display:flex;gap:11px;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px}
.card.flagged{border-color:var(--warn);box-shadow:0 0 0 1px rgba(210,153,34,.25)}
.thumb{flex:0 0 96px;height:96px;background:#0b0f14;border-radius:8px;overflow:hidden;display:flex;align-items:center;justify-content:center}
.thumb img{max-width:100%;max-height:100%;object-fit:contain}
.meta{min-width:0;flex:1}
.top{display:flex;gap:8px;align-items:center;font-size:11.5px;color:var(--dim);margin-bottom:4px}
.no{font-weight:700;color:var(--fg)}
code{font-family:ui-monospace,Consolas,monospace;font-size:11px;background:#0b0f14;padding:1px 5px;border-radius:4px}
.desc{font-size:12px;color:var(--dim);margin-bottom:4px;word-break:break-word}
.desc b{color:var(--acc);font-weight:600;margin-right:5px;font-size:11px}
.note{font-size:13px;margin-bottom:6px;word-break:break-word}
.tags{display:flex;flex-wrap:wrap;gap:4px}
.b{font-size:10.5px;padding:1px 6px;border-radius:999px;border:1px solid var(--line)}
.b-desc{color:var(--ok);border-color:rgba(63,185,80,.45)}
.b-vis{color:var(--dim)}
.b-tag{color:var(--acc);border-color:rgba(88,166,255,.45)}
.b-notag{color:var(--bad);border-color:rgba(248,81,73,.45)}
.b-tmpl{color:var(--warn);border-color:rgba(210,153,34,.45)}
.flag{margin-top:6px;font-size:11.5px;color:var(--warn);border-top:1px dashed var(--line);padding-top:5px}
.hide{display:none}
footer{padding:0 20px 40px;color:var(--dim);font-size:12px}
footer li{margin:3px 0}
</style></head><body>
<header>
  <h1>表情标注对照 · 账号 ${esc(ACCOUNT)}</h1>
  <div class="stats">
    <div class="stat">总数<b>${stat.total}</b></div>
    <div class="stat">有 QQ 原备注<b>${stat.withDesc}</b></div>
    <div class="stat">纯视觉标注<b>${stat.visual}</b></div>
    <div class="stat">有标签<b>${stat.withTags}</b></div>
    <div class="stat">无标签<b>${stat.noTags}</b></div>
    <div class="stat">含套话<b>${stat.tmpl}</b></div>
    <div class="stat">已标疑<b>${stat.flagged}</b></div>
  </div>
  <div class="bar">
    <button class="on" data-f="all">全部</button>
    <button data-f="desc">有原备注</button>
    <button data-f="vis">纯视觉（无备注）</button>
    <button data-f="notags">无标签（发不出去）</button>
    <button data-f="tmpl">含套话</button>
    <button data-f="flag">🚩 怀疑跑偏</button>
    <input type="search" id="q" placeholder="搜备注 / 标注 / 标签…">
  </div>
</header>
<div class="grid" id="grid">
${cards}
</div>
<footer>
  <p><b>怎么看：</b>左边是真实表情图（点开可放大），右边是 QQ 原始备注、模型标的场景描述、推断出的标签。</p>
  <ul>
    <li>「纯视觉」= 这个表情在 QQ 里没有备注，描述完全是模型看图写的。</li>
    <li>「无标签」= 本地词典没能从描述里归纳出分类，<b>这类目前永远不会被选中发送</b>。</li>
    <li>「含套话」= 描述里出现「离谱/无语/逆天/震惊/心累/嫌弃」，用于判断模型是不是在套同一个模板。</li>
    <li>🚩 = 人工核过原图、认为可能标错的那几张（附具体理由）。</li>
  </ul>
  <p>标签分布：${tagRank.map(([t, n]) => `${esc(t)} ${n}`).join(' · ') || '（无）'}</p>
</footer>
<script>
const grid = document.getElementById('grid');
const cards = [...grid.querySelectorAll('.card')];
const q = document.getElementById('q');
let filter = 'all';

function apply() {
  const kw = (q.value || '').trim().toLowerCase();
  for (const c of cards) {
    let ok = true;
    if (filter === 'desc') ok = c.dataset.desc === '1';
    else if (filter === 'vis') ok = c.dataset.desc === '0';
    else if (filter === 'notags') ok = c.dataset.tags === '0';
    else if (filter === 'tmpl') ok = c.dataset.tmpl === '1';
    else if (filter === 'flag') ok = c.dataset.flag === '1';
    if (ok && kw) ok = c.dataset.text.includes(kw);
    c.classList.toggle('hide', !ok);
  }
}
for (const b of document.querySelectorAll('button[data-f]')) {
  b.onclick = () => {
    document.querySelectorAll('button[data-f]').forEach((x) => x.classList.remove('on'));
    b.classList.add('on');
    filter = b.dataset.f;
    apply();
  };
}
q.oninput = apply;
</script>
</body></html>`;

const out = path.join('docs', `sticker-review-${ACCOUNT}.html`);
fs.writeFileSync(out, html, 'utf8');
console.log(`✅ ${out}`);
console.log(`   ${stat.total} 张 · 有备注 ${stat.withDesc} · 纯视觉 ${stat.visual} · 有标签 ${stat.withTags} · 无标签 ${stat.noTags}`);
console.log(`   标签分布：${tagRank.map(([t, n]) => `${t}=${n}`).join(' ')}`);
console.log(`   文件大小：${(fs.statSync(out).size / 1024).toFixed(1)} KB`);
