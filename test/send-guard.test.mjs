// 发送守卫：行为单测 + **作用域结构检查**。
//
// ## 为什么需要「作用域结构检查」
//
// 2026-12-08 真事故：`sendTextGuarded` 定义在 `tryFastPath()` 内部，
// 而「正常回复」那条出口在 `handleInbound()` 里 —— 真机直接抛：
//
//     sendTextGuarded is not defined
//
// **一条消息都发不出去。** 而当时的静态测试只断言了「3 个调用点存在」，
// 完全没管作用域 —— 测试全绿、功能全废。
//
// 所以这里补上：**每个用到 `sendTextGuarded` 的函数体里，必须自己拿到绑定**。
//
// 跑法：node test/send-guard.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import { makeTextSender } from '../src/send-guard.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

console.log('=== makeTextSender：dryRun 语义 ===');

await t('**dryRun=true ⇒ 只记日志，不调 transport**', async () => {
  const calls = [];
  const logs = [];
  const send = makeTextSender({
    transport: { sendText: async (...a) => calls.push(a) },
    dryRun: true,
    key: 'QQ:1',
    log: (m) => logs.push(m),
  });
  const ok = await send('group', '99', '这句话不该出去', undefined, '正常回复');
  assert.strictEqual(ok, false, 'dryRun 应返回 false');
  assert.deepStrictEqual(calls, [], `竟然真发了：${JSON.stringify(calls)}`);
  assert.ok(logs.some((l) => l.includes('[dryRun]') && l.includes('正常回复')), '日志里没写出口名');
});

await t('dryRun=false ⇒ 真的调 transport，返回 true', async () => {
  const calls = [];
  const send = makeTextSender({
    transport: { sendText: async (...a) => calls.push(a) },
    dryRun: false,
    key: 'QQ:1',
    log: () => {},
  });
  const ok = await send('group', '99', '你好', { replyTo: 5 }, '正常回复');
  assert.strictEqual(ok, true);
  assert.strictEqual(calls.length, 1);
  assert.deepStrictEqual(calls[0], ['group', '99', '你好', { replyTo: 5 }]);
});

await t('opts 原样透传（引用回复不能丢）', async () => {
  const calls = [];
  const send = makeTextSender({
    transport: { sendText: async (...a) => calls.push(a) },
    dryRun: false,
  });
  await send('group', '1', 'x', { replyTo: 123 });
  assert.deepStrictEqual(calls[0][3], { replyTo: 123 });
});

await t('没给 log 也不崩', async () => {
  const send = makeTextSender({ transport: { sendText: async () => {} }, dryRun: true });
  await assert.doesNotReject(() => send('group', '1', 'x'));
});

await t('transport 不可用 ⇒ 抛清楚的话（不静默吞掉）', async () => {
  const send = makeTextSender({ transport: null, dryRun: false });
  await assert.rejects(() => send('group', '1', 'x'), /transport\.sendText 不可用/);
});

console.log('\n=== 作用域结构检查（这次事故的直接原因）===');

const SRC = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const LINES = SRC.split(/\r?\n/);

/** 取出某个函数体（从签名行到下一个同缩进的 function 声明） */
function fnBody(signatureRe) {
  const start = LINES.findIndex((l) => signatureRe.test(l));
  assert.ok(start >= 0, `找不到函数 ${signatureRe}`);
  const indent = (LINES[start].match(/^\s*/) ?? [''])[0];
  let end = LINES.length;
  const re = new RegExp(`^${indent}(async )?function \\w+\\(`);
  for (let i = start + 1; i < LINES.length; i++) {
    if (re.test(LINES[i])) { end = i; break; }
  }
  return { start: start + 1, body: LINES.slice(start, end).join('\n') };
}

await t('**`handleInbound` 自己拿到了 `sendTextGuarded` 绑定**', () => {
  const { body } = fnBody(/^\s*async function handleInbound\(/);
  assert.ok(/sendTextGuarded\s*=/.test(body), 'handleInbound 里没有绑定 —— 这就是 ReferenceError 的成因');
  assert.ok(/makeTextSender\(/.test(body), '应该由 makeTextSender 构造');
});

await t('**`tryFastPath` 也自己拿到了绑定**', () => {
  const { body } = fnBody(/^\s+async function tryFastPath\(/);
  assert.ok(/sendTextGuarded\s*=/.test(body), 'tryFastPath 里没有绑定');
  assert.ok(/makeTextSender\(/.test(body));
});

await t('**任何地方都不再有内联的 `const sendTextGuarded = async`**', () => {
  assert.ok(
    !/const sendTextGuarded = async/.test(SRC),
    '又内联定义了 —— 作用域事故会重演，请统一用 makeTextSender()',
  );
});

await t('每个 `sendTextGuarded(` 调用点都在上面两个函数里', () => {
  const inHandle = fnBody(/^\s*async function handleInbound\(/).body;
  const inFast = fnBody(/^\s+async function tryFastPath\(/).body;
  const totalInSrc = (SRC.match(/await sendTextGuarded\(/g) ?? []).length;
  const totalInFns =
    (inHandle.match(/await sendTextGuarded\(/g) ?? []).length +
    (inFast.match(/await sendTextGuarded\(/g) ?? []).length;
  assert.strictEqual(
    totalInFns,
    totalInSrc,
    `有 ${totalInSrc - totalInFns} 处调用落在了拿不到绑定的地方`,
  );
  assert.ok(totalInSrc >= 3, `调用点只有 ${totalInSrc} 处，少接了出口`);
});

console.log('\n=== 反假绿 ===');

await t('源码里确实有 makeTextSender 的 import', () => {
  assert.ok(/import \{ makeTextSender \} from '\.\/src\/send-guard\.js'/.test(SRC));
});

await t('两个函数体都非空（否则上面的检查是空过）', () => {
  assert.ok(fnBody(/^\s*async function handleInbound\(/).body.length > 500);
  assert.ok(fnBody(/^\s+async function tryFastPath\(/).body.length > 500);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
