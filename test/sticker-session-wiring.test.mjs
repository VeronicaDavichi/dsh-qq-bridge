// 会话级表情开关的**接线**测试（2026-12-07）。
//
// ## 修的什么
//
// `stickerEnabled` / `stickerRate` 这两个会话字段原来**只保存不生效** ——
// 发送链路只读全局 `config.sticker.*`，于是群配置页里调了没反应
// （用户把「带表情频率」调到 0 也照样发）。
//
// ## 为什么用静态检查
//
// 这两个字段的生效点埋在 `tryFastPath` 里（一个依赖大量运行态的闭包函数），
// 直接跑它要造 bot / transport / db / llm…成本极高，而且容易变成「测 mock 不测逻辑」。
//
// 真正会坏的是**接线本身**（有人又改回读 `config.sticker`），
// 那种回归用源码结构断言最直接、也最不会误报。
//
// 跑法：node test/sticker-session-wiring.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const SRC = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const LINES = SRC.split(/\r?\n/);
const isComment = (l) => /^\s*(\/\/|\*|\/\*)/.test(l);

/** 找 tryFastPath 函数体（从定义行到下一个「同级 function」或文件尾） */
function fastPathBody() {
  const start = LINES.findIndex((l) => /async function tryFastPath\(/.test(l));
  assert.ok(start >= 0, '找不到 tryFastPath 定义');
  let end = LINES.length;
  for (let i = start + 1; i < LINES.length; i++) {
    // 顶层（2 空格缩进）的函数声明即视为结束
    if (/^ {2}(async )?function \w+\(/.test(LINES[i])) { end = i; break; }
  }
  return LINES.slice(start, end).join('\n');
}

console.log('=== 会话表情开关真的接上了 ===');

t('`tryFastPath` 接收 `values`（会话生效配置）参数', () => {
  const line = LINES.find((l) => /async function tryFastPath\(/.test(l));
  assert.ok(/values\s*\)/.test(line), `签名里没有 values：${line}`);
});

t('调用点把 `effWake.values` 传进去了', () => {
  const call = LINES.find((l) => /await tryFastPath\(/.test(l) && !isComment(l));
  assert.ok(call, '找不到 tryFastPath 调用');
  assert.ok(/effWake\.values/.test(call), `调用点没传 effWake.values：${call.trim()}`);
});

t('**表情总开关读的是 `values.stickerEnabled`**（不是只读全局）', () => {
  const body = fastPathBody();
  const hit = body.split('\n').find((l) => /stickerEnabled/.test(l) && !isComment(l));
  assert.ok(hit, 'tryFastPath 里没有读 stickerEnabled');
  assert.ok(/values\?\.stickerEnabled/.test(hit), `没有以 values 为准：${hit.trim()}`);
});

t('**发送频率读的是 `values.stickerRate`**', () => {
  const body = fastPathBody();
  const hit = body.split('\n').find((l) => /stickerRate/.test(l) && !isComment(l));
  assert.ok(hit, 'tryFastPath 里没有读 stickerRate');
  assert.ok(/values\?\.stickerRate/.test(hit), `没有以 values 为准：${hit.trim()}`);
});

t('**`shouldSendSticker` 的 enabled/rate 不再直接用全局**', () => {
  const body = fastPathBody();
  const i = body.indexOf('shouldSendSticker(');
  assert.ok(i >= 0, '找不到 shouldSendSticker 调用');
  const seg = body.slice(i, i + 400);
  assert.ok(!/^\s*enabled:\s*config\.sticker\?\.enabled/m.test(seg), 'enabled 又改回只读全局了');
  assert.ok(!/^\s*rate:\s*config\.sticker\?\.rate/m.test(seg), 'rate 又改回只读全局了');
  assert.ok(/values\?\.stickerEnabled/.test(seg), 'enabled 没接会话值');
  assert.ok(/values\?\.stickerRate/.test(seg), 'rate 没接会话值');
});

t('**全局值仍作为兜底**（`values` 缺省时不会变成 undefined）', () => {
  // 用 ?? 而不是 ||：`rate: 0` 是合法值（不发图），|| 会把它当假值丢掉。
  const body = fastPathBody();
  const rateLine = body.split('\n').find((l) => /rate:\s*values\?\.stickerRate/.test(l));
  assert.ok(rateLine, 'rate 那行没写对');
  assert.ok(/\?\?/.test(rateLine), '必须用 ?? 兜底（用 || 会把 rate=0 吞掉）');
});

console.log('\n=== 字段说明与实际一致 ===');

t('`stickerEnabled` / `stickerRate` 的说明里**不再写「预留」**', () => {
  const cfg = fs.readFileSync(new URL('../src/session-config.js', import.meta.url), 'utf8');
  for (const k of ['stickerEnabled', 'stickerRate']) {
    // 抓这个字段定义到下一个 `F(` 之间那段
    const i = cfg.indexOf(`${k}: F(`);
    assert.ok(i >= 0, `找不到字段 ${k}`);
    const seg = cfg.slice(i, i + 300);
    const say = seg.slice(0, seg.indexOf(')'));
    assert.ok(!say.includes('预留'), `${k} 的说明里还写着「预留」，但已经接上了`);
  }
});

t('`stickerAdaptive` 仍是预留（没被误标成已实现）', () => {
  const cfg = fs.readFileSync(new URL('../src/session-config.js', import.meta.url), 'utf8');
  const i = cfg.indexOf('stickerAdaptive: F(');
  assert.ok(i >= 0);
  assert.ok(cfg.slice(i, i + 300).includes('预留'), 'stickerAdaptive 其实没实现，说明里必须有「预留」');
});

console.log('\n=== 反假绿 ===');

t('上面找的函数和调用点**确实存在**（否则全是空过）', () => {
  assert.ok(/async function tryFastPath\(/.test(SRC), 'tryFastPath 没了');
  assert.ok(/shouldSendSticker\(/.test(SRC), 'shouldSendSticker 调用没了');
  assert.ok(fastPathBody().length > 500, 'tryFastPath 函数体过短，可能解析出错');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
