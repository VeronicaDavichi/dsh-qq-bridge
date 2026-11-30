// 006 Task 1.2 —— 连接层边界的**静态检查**。
//
// ## 这条测试在防什么
//
// 006 REQ-1：业务层只能通过 Transport 的**公开方法**访问连接层。
// 这条约束最容易在「临时加个功能」时被破坏 —— 直接在业务代码里
// `transport._call(\'some_action\')` 就完事了，代码能跑、测试能过，
// 但等到换 adapter（比如接官方 API）时，那一处会**静默失效**。
//
// 2026-11-30 之前就有一处：`src/sticker-adapter.js` 直接调了
// `transport._call(\'fetch_custom_face_detail\')`。已收进 `getCustomFaces()`。
//
// ## 为什么用「静态扫描」而不是单测
//
// 这类违规不会导致运行错误，所以单测/类型都抓不到。只能直接读源码文本。
// 粗糙但有效 —— 而且**一旦有人加回来就立刻红**。
//
// 跑法：node test/transport-boundary.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');

/** 读一个源文件（按相对仓库根的路径） */
function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

/** 把注释行剔掉，避免「注释里提到 _call」被误报 */
function stripComments(src) {
  return src
    .split(/\r?\n/)
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');
}

console.log('=== 边界：业务层不许碰 Transport 的私有 _call ===');

// ⚠️ 白名单只有 transport 自己 —— 它是 `_call` 的实现者。
const TRANSPORT_FILES = new Set(['src/transport/snowluma.js']);

/** 收集 src/ 与仓库根下的 .js（不含 test/、scripts/、client/） */
function businessFiles() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (['test', 'scripts', 'client', 'e2e', 'specs', 'docs', 'logs'].includes(rel)) continue;
        walk(rel);
      } else if (e.name.endsWith('.js')) {
        out.push(rel);
      }
    }
  };
  walk('');
  return out;
}

t('**业务代码里没有 `transport._call(`**', () => {
  const bad = [];
  for (const f of businessFiles()) {
    if (TRANSPORT_FILES.has(f)) continue;
    const code = stripComments(read(f));
    if (/\btransport\._call\s*\(/.test(code)) bad.push(f);
  }
  assert.deepStrictEqual(bad, [], `这些文件绕过了 Transport 接口：${bad.join(', ')}`);
});

t('**业务代码里没有 `._call(` 的其它写法**（this./xxx. 都算）', () => {
  const bad = [];
  for (const f of businessFiles()) {
    if (TRANSPORT_FILES.has(f)) continue;
    const code = stripComments(read(f));
    // 允许 `this._call(` 仅出现在 transport 自身（已排除），其它一律拦
    if (/(?<![\w$])_call\s*\(/.test(code)) bad.push(f);
  }
  assert.deepStrictEqual(bad, [], `这些文件直接调了 _call：${bad.join(', ')}`);
});

t('transport 自己**必须**有 `_call`（不然上面两条是假绿）', () => {
  const code = read('src/transport/snowluma.js');
  assert.ok(/_call\s*\(/.test(code), 'transport 里找不到 _call 定义，边界测试失去意义');
});

console.log('\n=== 边界：业务层不许直接 import OneBot 动作名 ===');

t('**业务代码里没有裸的 OneBot 动作字符串**（如 `send_group_msg`）', () => {
  // 动作名应该只出现在 transport 里。业务层出现说明它在自己拼协议。
  const ACTIONS = ['send_group_msg', 'send_private_msg', 'get_group_msg_history', 'fetch_custom_face_detail'];
  const bad = [];
  for (const f of businessFiles()) {
    if (TRANSPORT_FILES.has(f)) continue;
    const code = stripComments(read(f));
    for (const a of ACTIONS) {
      // 允许出现在「注释掉的说明」之外的地方就报 —— 但注释已剔除
      if (code.includes(a)) bad.push(`${f} → ${a}`);
    }
  }
  assert.deepStrictEqual(bad, [], `OneBot 动作名泄漏到业务层：\n    ${bad.join('\n    ')}`);
});

console.log('\n=== 边界：transport 的公开方法确实存在 ===');

t('**业务层用到的方法都在 transport 里有定义**', () => {
  const tr = read('src/transport/snowluma.js');
  // 这些是 006/003/004 里业务层实际调用的公开方法
  const used = [
    'sendText', 'sendImage', 'getGroupInfo', 'getGroupHistory', 'getStrangerInfo',
    'getLoginInfo', 'getStatus', 'getCustomFaces', 'connect', 'disconnect',
  ];
  const missing = used.filter((m) => !new RegExp(`async\\s+${m}\\s*\\(`).test(tr));
  assert.deepStrictEqual(missing, [], `transport 缺这些公开方法：${missing.join(', ')}`);
});

t('`getCustomFaces` 是 006 Task 1.1 加的（防被回退）', () => {
  assert.ok(/async\s+getCustomFaces\s*\(/.test(read('src/transport/snowluma.js')));
  assert.ok(/getCustomFaces/.test(read('src/sticker-adapter.js')), 'sticker-adapter 应该改用它');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
