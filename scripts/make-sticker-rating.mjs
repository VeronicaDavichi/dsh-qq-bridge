// 生成表情**人工打分**校准页（给主人逐张标正确分类用）。
//
// 与 make-sticker-review.mjs 的区别：
//   - review 页是「只读对照」（看图 vs 模型标注）
//   - **rating 页是可交互的**：主人逐张勾选正确分类（可多选），
//     结果存 localStorage，一键导出 JSON 给我回填成词库规则。
//
// 为什么需要人工这一层：2026-11-27 主人指出
// 「无语/离谱也要看情况 —— 气笑了是典，跟我没关系是绷」，
// 这类**立场差异**模型从静态图上看不出来（同一张图在不同语境下能当麻也能当绷），
// 只能靠人给一遍基准。
//
// 跑法：node scripts/make-sticker-rating.mjs [account]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { listStickers } from '../src/sticker-db.js';

const ACCOUNT = process.argv[2] || '505456846';
const db = new DatabaseSync(
  path.join(os.homedir(), '.dsh', 'profiles', 'qqtest', 'qq-bridge', 'sticker.db'),
  { allowExtension: true },
);
const rows = listStickers(db, ACCOUNT);
db.close();
if (rows.length === 0) {
  console.error(`❌ 账号 ${ACCOUNT} 库里没有表情`);
  process.exit(1);
}

/** 短 id = md5 后 8 位（和 docs/sticker-notes-505456846.md 对齐） */
const shortId = (r) => {
  const md5 = String(r.md5 || '').toUpperCase();
  return md5.length >= 8 ? md5.slice(-8) : md5 || String(r.id || '').slice(-8).toUpperCase();
};

/** 可选分类 —— 顺序按「主人的口径」：麻/典/绷 放前面，因为这三个最容易混 */
const TAGS = [
  { tag: '麻', hint: '我被烦到 / 血压上来' },
  { tag: '典', hint: '对方太典型，我嘲讽（气笑了）' },
  { tag: '绷', hint: '忍不住笑 / 破防（跟我没关系）' },
  { tag: '草', hint: '纯粹惊讶爆粗' },
  { tag: '乐', hint: '我开心 / 纯粹好笑' },
  { tag: '装死', hint: '我不想理 / 回避' },
  { tag: '急', hint: '我着急 / 焦虑' },
  { tag: '孝', hint: '讽刺对方舔 / 孝顺' },
];

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const items = rows.map((r, i) => ({
  no: i + 1,
  sid: shortId(r),
  url: String(r.url || ''),
  desc: String(r.qqDesc || '').trim(),
  note: String(r.note || '').trim(),
  autoTags: Array.isArray(r.tags) ? r.tags : [],
}));

const total = items.length;

const cards = items
  .map((it) => {
    const tagBtns = TAGS.map(
      (t) =>
        `<button class="tg" data-tag="${esc(t.tag)}" data-no="${it.no}" title="${esc(t.hint)}">${esc(t.tag)}</button>`,
    ).join('');
    return `<div class="card" id="c${it.no}" data-no="${it.no}" data-sid="${esc(it.sid)}" data-text="${esc((it.desc + ' ' + it.note).toLowerCase())}">
  <div class="head">
    <span class="no">#${it.no}</span>
    <code>${esc(it.sid)}</code>
    <span class="auto">模型判：${it.autoTags.length ? esc(it.autoTags.join('·')) : '无标签'}</span>
    <span class="mark" data-mark="${it.no}"></span>
  </div>
  <div class="body">
    <div class="thumb"><img src="${esc(it.url)}" loading="lazy" alt="" data-zoom="${it.no}"></div>
    <div class="txt">
      ${it.desc ? `<div class="desc"><b>QQ 备注</b>${esc(it.desc)}</div>` : ''}
      <div class="note">${esc(it.note)}</div>
    </div>
  </div>
  <div class="tags">${tagBtns}</div>
  <div class="tail">
    <label class="bad"><input type="checkbox" data-bad="${it.no}"> 标注有问题</label>
    <input class="memo" type="text" data-memo="${it.no}" placeholder="补充说明（可留空）">
  </div>
</div>`;
  })
  .join('\n');

const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>表情分类打分 · ${esc(ACCOUNT)}</title>
<style>
:root{--bg:#0d1117;--card:#161b22;--line:#30363d;--fg:#e6edf3;--dim:#8b949e;--acc:#58a6ff;--ok:#3fb950;--warn:#d29922;--bad:#f85149}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.55 -apple-system,"Segoe UI",system-ui,"Microsoft YaHei",sans-serif}
header{position:sticky;top:0;z-index:20;background:rgba(13,17,23,.97);backdrop-filter:blur(8px);border-bottom:1px solid var(--line);padding:12px 20px}
h1{margin:0 0 8px;font-size:16px;font-weight:600}
h1 small{font-weight:400;color:var(--dim);font-size:12px;margin-left:8px}
.row{display:flex;flex-wrap:wrap;gap:7px;align-items:center;margin-bottom:8px}
button{background:var(--card);color:var(--fg);border:1px solid var(--line);border-radius:7px;padding:5px 11px;font-size:12.5px;cursor:pointer}
button:hover{border-color:var(--acc)}
button.on{background:var(--acc);color:#0d1117;border-color:var(--acc);font-weight:600}
input[type=search]{background:var(--card);color:var(--fg);border:1px solid var(--line);border-radius:7px;padding:6px 11px;font-size:12.5px;min-width:200px}
.prog{flex:1;min-width:180px;height:8px;background:var(--card);border:1px solid var(--line);border-radius:99px;overflow:hidden}
.prog>i{display:block;height:100%;background:var(--ok);width:0}
.pnum{font-size:12px;color:var(--dim);min-width:110px}
.hint{font-size:11.5px;color:var(--dim)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(360px,1fr));gap:12px;padding:14px 20px 80px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:10px}
.card.done{border-color:rgba(63,185,80,.5)}
.head{display:flex;gap:8px;align-items:center;font-size:11.5px;color:var(--dim);margin-bottom:7px}
.no{font-weight:700;color:var(--fg)}
code{font-family:ui-monospace,Consolas,monospace;font-size:10.5px;background:#0b0f14;padding:1px 5px;border-radius:4px}
.auto{margin-left:auto}
.mark{font-size:11px;color:var(--ok);min-width:54px;text-align:right}
.body{display:flex;gap:11px;margin-bottom:8px}
.thumb{flex:0 0 104px;height:104px;background:#0b0f14;border-radius:8px;overflow:hidden;display:flex;align-items:center;justify-content:center;cursor:zoom-in}
.thumb img{max-width:100%;max-height:100%;object-fit:contain}
.txt{min-width:0;flex:1}
.desc{font-size:12px;color:var(--dim);margin-bottom:4px;word-break:break-word}
.desc b{color:var(--acc);font-weight:600;margin-right:5px;font-size:10.5px}
.note{font-size:13px;word-break:break-word}
.tags{display:flex;flex-wrap:wrap;gap:5px;margin-bottom:7px}
.tg{padding:3px 12px;font-size:13px;font-weight:600;border-radius:7px}
.tg.on{background:var(--ok);color:#0d1117;border-color:var(--ok)}
.tail{display:flex;gap:10px;align-items:center;font-size:11.5px;color:var(--dim)}
.bad{display:flex;gap:4px;align-items:center;cursor:pointer;white-space:nowrap}
.memo{flex:1;background:#0b0f14;color:var(--fg);border:1px solid var(--line);border-radius:6px;padding:4px 8px;font-size:11.5px;min-width:60px}
.hide{display:none}
#zoom{position:fixed;inset:0;background:rgba(0,0,0,.88);display:none;align-items:center;justify-content:center;z-index:99;cursor:zoom-out}
#zoom img{max-width:92vw;max-height:92vh;object-fit:contain}
#out{position:fixed;inset:6vh 6vw;background:var(--card);border:1px solid var(--acc);border-radius:12px;padding:14px;display:none;flex-direction:column;gap:10px;z-index:100}
#out textarea{flex:1;width:100%;background:#0b0f14;color:var(--fg);border:1px solid var(--line);border-radius:8px;padding:10px;font-family:ui-monospace,Consolas,monospace;font-size:11.5px;resize:none}
</style></head><body>
<header>
  <h1>表情分类打分 · ${esc(ACCOUNT)} <small>逐张勾正确分类（可多选）；按你的口径：被烦到=麻、气笑了=典、忍不住笑/跟我没关系=绷</small></h1>
  <div class="row">
    <div class="prog"><i id="bar"></i></div>
    <span class="pnum" id="pnum">0 / ${total}</span>
    <button id="onlyUndone">只看没打的</button>
    <button id="clearAll">清空重来</button>
    <button id="exportBtn" class="on">导出结果</button>
  </div>
  <div class="row">
    <button class="on" data-f="all">全部</button>
    <button data-f="desc">有 QQ 备注</button>
    <button data-f="vis">无备注（纯视觉）</button>
    <button data-f="auto">模型给了标签</button>
    <button data-f="noauto">模型无标签</button>
    <input type="search" id="q" placeholder="搜备注 / 标注…">
    <span class="hint">快捷键：1~8 勾分类 · Enter 下一张 · Esc 关弹层</span>
  </div>
</header>

<div class="grid" id="grid">
${cards}
</div>

<div id="zoom"><img id="zoomImg" alt=""></div>
<div id="out">
  <div class="row" style="margin:0">
    <b>打分结果</b>
    <span class="hint">全选复制这段给我就行（或点「复制」）</span>
    <button id="copyBtn" style="margin-left:auto">复制</button>
    <button id="closeOut">关闭</button>
  </div>
  <textarea id="outText" spellcheck="false"></textarea>
</div>

<script>
const KEY = 'qq-sticker-rating-${esc(ACCOUNT)}';
const TAGS = ${JSON.stringify(TAGS.map((t) => t.tag))};
const cards = [...document.querySelectorAll('.card')];
const state = JSON.parse(localStorage.getItem(KEY) || '{}');
let filter = 'all';
let onlyUndone = false;

const save = () => localStorage.setItem(KEY, JSON.stringify(state));
const entry = (no) => (state[no] ||= { tags: [], bad: false, memo: '' });

function paint(no) {
  const c = document.querySelector('.card[data-no="' + no + '"]');
  if (!c) return;
  const e = state[no];
  const done = !!(e && e.tags.length);
  c.classList.toggle('done', done);
  for (const b of c.querySelectorAll('.tg')) {
    b.classList.toggle('on', !!(e && e.tags.includes(b.dataset.tag)));
  }
  const bad = c.querySelector('[data-bad]');
  if (bad) bad.checked = !!(e && e.bad);
  const memo = c.querySelector('[data-memo]');
  if (memo && document.activeElement !== memo) memo.value = (e && e.memo) || '';
  const mk = c.querySelector('.mark');
  if (mk) mk.textContent = done ? '✓ 已打' : '';
}

function paintAll() {
  const done = cards.filter((c) => state[c.dataset.no] && state[c.dataset.no].tags.length).length;
  document.getElementById('bar').style.width = (done / ${total} * 100).toFixed(1) + '%';
  document.getElementById('pnum').textContent = done + ' / ${total}';
  for (const c of cards) paint(c.dataset.no);
}

function apply() {
  const kw = (document.getElementById('q').value || '').trim().toLowerCase();
  for (const c of cards) {
    let ok = true;
    const no = c.dataset.no;
    if (filter === 'desc') ok = c.querySelector('.desc') !== null;
    else if (filter === 'vis') ok = c.querySelector('.desc') === null;
    else if (filter === 'auto') ok = !c.querySelector('.auto').textContent.includes('无标签');
    else if (filter === 'noauto') ok = c.querySelector('.auto').textContent.includes('无标签');
    if (ok && onlyUndone) ok = !(state[no] && state[no].tags.length);
    if (ok && kw) ok = c.dataset.text.includes(kw);
    c.classList.toggle('hide', !ok);
  }
}

// 分类按钮
for (const b of document.querySelectorAll('.tg')) {
  b.onclick = () => {
    const no = b.dataset.no;
    const e = entry(no);
    const t = b.dataset.tag;
    const i = e.tags.indexOf(t);
    if (i >= 0) e.tags.splice(i, 1); else e.tags.push(t);
    save(); paint(no); paintAll(); apply();
  };
}
// 标注有问题 / 备注
for (const cb of document.querySelectorAll('[data-bad]')) {
  cb.onchange = () => { const e = entry(cb.dataset.bad); e.bad = cb.checked; save(); };
}
for (const m of document.querySelectorAll('[data-memo]')) {
  m.onchange = () => { const e = entry(m.dataset.memo); e.memo = m.value.trim(); save(); };
}

// 筛选
for (const b of document.querySelectorAll('button[data-f]')) {
  b.onclick = () => {
    document.querySelectorAll('button[data-f]').forEach((x) => x.classList.remove('on'));
    b.classList.add('on'); filter = b.dataset.f; apply();
  };
}
document.getElementById('q').oninput = apply;
document.getElementById('onlyUndone').onclick = (ev) => {
  onlyUndone = !onlyUndone;
  ev.target.classList.toggle('on', onlyUndone);
  apply();
};
document.getElementById('clearAll').onclick = () => {
  if (!confirm('清空所有打分？不可撤销')) return;
  for (const k of Object.keys(state)) delete state[k];
  save(); paintAll(); apply();
};

// 放大
const zoom = document.getElementById('zoom'), zoomImg = document.getElementById('zoomImg');
document.addEventListener('click', (ev) => {
  const img = ev.target.closest('[data-zoom]');
  if (img) { zoomImg.src = img.src; zoom.style.display = 'flex'; }
  else if (ev.target === zoom || ev.target === zoomImg) zoom.style.display = 'none';
});

// 键盘：1~8 勾当前可见第一张；Enter 打勾并滚下一张
document.addEventListener('keydown', (ev) => {
  const a = document.activeElement;
  if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')) return;
  if (ev.key === 'Escape') { zoom.style.display = 'none'; document.getElementById('out').style.display = 'none'; return; }
  const visible = cards.filter((c) => !c.classList.contains('hide'));
  const cur = visible.find((c) => { const r = c.getBoundingClientRect(); return r.top > 60; }) || visible[0];
  if (!cur) return;
  if (/^[1-8]$/.test(ev.key)) {
    const tag = TAGS[Number(ev.key) - 1];
    const btn = cur.querySelector('.tg[data-tag="' + tag + '"]');
    if (btn) { btn.click(); ev.preventDefault(); }
  } else if (ev.key === 'Enter') {
    cur.scrollIntoView({ behavior: 'smooth', block: 'start' });
    ev.preventDefault();
  }
});

// 导出
document.getElementById('exportBtn').onclick = () => {
  const out = {};
  for (const c of cards) {
    const no = c.dataset.no;
    const e = state[no];
    if (!e || (!e.tags.length && !e.bad && !e.memo)) continue;
    out[c.dataset.sid] = { tags: e.tags, bad: e.bad || false };
    if (e.memo) out[c.dataset.sid].memo = e.memo;
  }
  document.getElementById('outText').value = JSON.stringify(out, null, 1);
  document.getElementById('out').style.display = 'flex';
  document.getElementById('outText').focus();
  document.getElementById('outText').select();
};
document.getElementById('closeOut').onclick = () => { document.getElementById('out').style.display = 'none'; };
document.getElementById('copyBtn').onclick = async () => {
  const ta = document.getElementById('outText');
  ta.select();
  try { await navigator.clipboard.writeText(ta.value); document.getElementById('copyBtn').textContent = '已复制'; }
  catch { document.execCommand('copy'); }
};

paintAll(); apply();
</script>
</body></html>`;

const out = path.join('docs', `sticker-rating-${ACCOUNT}.html`);
fs.writeFileSync(out, html, 'utf8');
console.log(`✅ ${out}`);
console.log(`   ${total} 张 · 可多选分类：${TAGS.map((t) => t.tag).join(' / ')}`);
console.log(`   文件大小：${(fs.statSync(out).size / 1024).toFixed(1)} KB`);
