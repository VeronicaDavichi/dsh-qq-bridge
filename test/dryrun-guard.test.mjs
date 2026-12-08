// dryRun 守卫的**静态检查** —— 2026-12-01 真事故的回归保护。
//
// ## 事故经过
//
// 演练模式（`dryRun=true`）下，机器人**真的**往 QQ 群 `485490399` 发了一句 `🦟🦟🦟`。
// SnowLuma 日志铁证：
//
// ```
// 16:53:01 [2751722562] [Bridge.Action] send_group_msg group_id=485490399
// 16:53:02 [OneBot] 群聊 485490399 | 发送：🦟 🦟 🦟 …
// ```
//
// ## 根因不是「漏写一个 if」
//
// 发送有**多个出口**：正常回复 / 群里跟读 / 快问快答判复读 / 表情包。
// `dryRun` 只在「正常回复」那个出口上判了，另外两个纯文本出口直接调 `transport.sendText`。
// 这种结构下**漏判是必然的** —— 每加一个出口就多一次机会忘。
//
// ## 修法：让忘记保护变得不可能
//
// - 所有纯文本发送收进 `sendTextGuarded()`（内部判 dryRun）
// - 本测试静态断言：`transport.sendText(` 在 index.js 里**只允许出现 1 次**（在助手内部）
// - 表情那条有自己的细粒度日志，但它内部也有 `account.dryRun` 判断，这里断言它前面 15 行内有该判断
//
// ## 为什么必须静态测
//
// 这类漏洞**不会让任何单测变红** —— 代码能跑、逻辑正确，只是「演练时真的发了」。
// 唯一能抓的方式就是读源码结构。
//
// 跑法：node test/dryrun-guard.test.mjs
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

/** 某行是不是注释行 */
const isComment = (l) => /^\s*(\/\/|\*|\/\*)/.test(l);

/** 收集某个模式出现的行号（1-based，且跳过注释行） */
function hits(pattern) {
  const out = [];
  LINES.forEach((l, i) => {
    if (isComment(l)) return;
    if (pattern.test(l)) out.push(i + 1);
  });
  return out.filter((ln) => pattern.test(LINES[ln - 1]));
}

console.log('=== 纯文本发送只能有一个出口 ===');

// ⚠️ 2026-12-08 结构调整：真正的 `transport.sendText()` 调用搬到了
//    `src/send-guard.js`（模块层，作用域不会错）。见那里的注释：
//    内联在 `tryFastPath` 里导致 `handleInbound` 看不到它，真机抛
//    `sendTextGuarded is not defined`，一条都发不出去。
const GUARD_SRC = fs.readFileSync(new URL('../src/send-guard.js', import.meta.url), 'utf8');

t('**`src/send-guard.js` 里恰好 1 次 `transport.sendText(`**', () => {
  const n = (GUARD_SRC.match(/transport\.sendText\s*\(/g) ?? []).length;
  assert.strictEqual(n, 1, `send-guard.js 里有 ${n} 处，应该恰好 1 处`);
});

t('**`index.js` 里一处都没有**（所有文本发送都必须走守卫）', () => {
  const hs = hits(/transport\.sendText\s*\(/);
  assert.deepStrictEqual(
    hs,
    [],
    `index.js 第 ${hs.join(', ')} 行直接调了 transport.sendText —— 绕过守卫就等于绕过 dryRun`,
  );
});

t('`send-guard.js` 里的 dryRun 判断**真的在**（锚住边界，防子串假绿）', () => {
  assert.ok(/if\s*\(\s*dryRun\s*\)/.test(GUARD_SRC), 'send-guard.js 里没有 dryRun 判断');
  assert.ok(/return false/.test(GUARD_SRC), 'dryRun 时应 return false');
});

console.log('\n=== 所有文本出口都走助手 ===');

t('**恰好 3 个调用点**（正常回复 / 跟读 / 快问快答复读）', () => {
  // ⚠️ 定义那行是 `const sendTextGuarded = async (` —— 中间有 `= async`，
  //    不会被 `sendTextGuardeds*(` 匹配到。所以这里数到的**就是调用点**。
  //    第一版我按「1 定义 + 3 调用 = 4」断言，测试假红。
  const hs = hits(/sendTextGuarded\s*\(/);
  assert.strictEqual(hs.length, 3, `找到 ${hs.length} 个调用点（行 ${hs.join(", ")}）`);
});

t('**三个出口都真的接进助手了**（逐个按注释/日志特征点验）', () => {
  const src = SRC;
  assert.ok(/sendTextGuarded\(\s*msg\.scope,\s*msg\.targetId,\s*echo\.text/.test(src), '跟读出口没接助手');
  assert.ok(/sendTextGuarded\(msg\.scope,\s*msg\.targetId,\s*text, undefined, '快问快答复读'\)/.test(src), '快问快答复读出口没接助手');
  assert.ok(/sendTextGuarded\([\s\S]{0,200}'正常回复'/.test(src), '正常回复出口没接助手');
});

console.log('\n=== 表情出口自己有 dryRun 判断 ===');

t('`transport.sendImage(` 前 20 行内必须有 `account.dryRun`', () => {
  const hs = hits(/transport\.sendImage\s*\(/);
  assert.ok(hs.length >= 1, '找不到 sendImage 调用');
  for (const line of hs) {
    const from = Math.max(0, line - 20);
    const window = LINES.slice(from, line).join('\n');
    assert.ok(
      /account\.dryRun/.test(window),
      `第 ${line} 行的 sendImage 前面 20 行内没有 dryRun 判断`,
    );
  }
});

console.log('\n=== 反假绿 ===');

t('**源码里确实存在这些发送调用**（否则上面全是空过）', () => {
  // sendText 在 send-guard.js（恰好 1 处）；sendImage 还在 index.js（恰好 1 处）
  assert.strictEqual((GUARD_SRC.match(/transport\.sendText\s*\(/g) ?? []).length, 1, 'sendText 数量不对');
  assert.strictEqual(hits(/transport\.sendImage\s*\(/).length, 1, 'sendImage 数量不对');
});

t('`dryRun` 在 index.js 里确实被用到（不是被我删光了）', () => {
  const n = hits(/account\.dryRun/).length;
  assert.ok(n >= 3, `account.dryRun 只出现 ${n} 次，期望 >= 3（助手 + 正常回复 + 表情）`);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
