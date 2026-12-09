// 「关注期」的回归保护（2026-12-08 主人要求）。
//
// ## 需求原话
//
// > 「唤醒之后应该要一直关注群里的事情，在判断到是自己的时候接话，
// >   这个判断是否和自己有关可以走快问快答（带上文5句）」
//
// ## 两个参数是主人拍的
//
// - 关注期 **10 分钟**（从最后一次被叫到/自己说话算起）
// - 批量判断 **每 30 秒 或 5 句，先到先触发**
//
// 批量是硬要求：群里一分钟几十条，逐条问会把钱烧穿。
//
// ## 这组测试钉什么
//
// - 触发条件（时间先到 / 条数先到 / 继续攒 / 过期 / 空队列）
// - 解析默认沉默（认不出来一律当无关 —— 宁可漏接也别乱说话）
// - **判断失败绝不卡住**（超时折成 unrelated）
//
// 跑法：node test/attention.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import {
  shouldJudgeAttention,
  parseAttentionVerdict,
  buildAttentionInput,
  ATTENTION_SYSTEM,
  DEFAULT_WINDOW_MS,
  DEFAULT_BATCH_MS,
  DEFAULT_BATCH_COUNT,
  DEFAULT_CONTEXT,
} from '../src/attention.js';
import { judgeAttention } from '../src/attention-judge.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const NOW = 1_800_000_000_000;
const H = 10 * 60 * 1000;

console.log('=== 默认值就是主人拍的那两个 ===');

await t('关注期默认 10 分钟', () => {
  assert.strictEqual(DEFAULT_WINDOW_MS, 600000);
});
await t('批量默认 30 秒 / 5 句 / 上文 5 条', () => {
  assert.strictEqual(DEFAULT_BATCH_MS, 30000);
  assert.strictEqual(DEFAULT_BATCH_COUNT, 5);
  assert.strictEqual(DEFAULT_CONTEXT, 5);
});

console.log('\n=== 什么时候该问 ===');

const base = { now: NOW, engagedUntil: NOW + H, batchMs: 30000, batchCount: 5 };

await t('**不在关注期 ⇒ 不问**', () => {
  assert.strictEqual(
    shouldJudgeAttention({ ...base, engagedUntil: 0, lastJudgeAt: 0, pendingCount: 3 }).judge,
    false,
  );
});

await t('关注期已过期 ⇒ 不问（就算攒了一堆）', () => {
  assert.strictEqual(
    shouldJudgeAttention({ ...base, engagedUntil: NOW - 1, lastJudgeAt: 0, pendingCount: 9 }).reason,
    'expired',
  );
});

await t('没有新消息 ⇒ 不问', () => {
  assert.strictEqual(
    shouldJudgeAttention({ ...base, lastJudgeAt: NOW, pendingCount: 0 }).reason,
    'nothing-new',
  );
});

await t('**攒够 5 句 ⇒ 立刻问（条数先到）**', () => {
  const r = shouldJudgeAttention({ ...base, lastJudgeAt: NOW, pendingCount: 5 });
  assert.deepStrictEqual(r, { judge: true, reason: 'count' });
});

await t('**距上次 ≥30 秒 ⇒ 问（时间先到）**', () => {
  const r = shouldJudgeAttention({ ...base, lastJudgeAt: NOW - 30000, pendingCount: 1 });
  assert.deepStrictEqual(r, { judge: true, reason: 'time' });
});

await t('两条都没到 ⇒ 继续攒', () => {
  const r = shouldJudgeAttention({ ...base, lastJudgeAt: NOW - 5000, pendingCount: 2 });
  assert.deepStrictEqual(r, { judge: false, reason: 'waiting' });
});

await t('正好卡在边界值上也触发（>=，不是 >）', () => {
  assert.strictEqual(shouldJudgeAttention({ ...base, lastJudgeAt: NOW - 30000, pendingCount: 1 }).judge, true);
  assert.strictEqual(shouldJudgeAttention({ ...base, lastJudgeAt: NOW, pendingCount: 5 }).judge, true);
});

await t('阈值可覆盖（测试/配置传入的值优先）', () => {
  const r = shouldJudgeAttention({
    ...base,
    lastJudgeAt: NOW,
    pendingCount: 2,
    batchCount: 2,
  });
  assert.strictEqual(r.judge, true);
});

console.log('\n=== 解析：认不出来就沉默 ===');

await t('Y / y / 是 ⇒ related', () => {
  for (const s of ['Y', 'y', ' Y ', '是', 'Y。', 'yes']) {
    assert.strictEqual(parseAttentionVerdict(s), 'related', `「${s}」`);
  }
});

await t('**N / 乱码 / 空 ⇒ unrelated**（宁可漏接也不乱说）', () => {
  for (const s of ['N', 'n', '否', '', '  ', '???', '不知道', null, undefined]) {
    assert.strictEqual(parseAttentionVerdict(s), 'unrelated', `「${s}」`);
  }
});

console.log('\n=== 判断输入 ===');

await t('带名字和号码，取尾部 N 条', () => {
  const msgs = [
    { name: '甲', id: '1', text: 'a' },
    { name: '乙', id: '2', text: 'b' },
    { name: '丙', id: '3', text: 'c' },
  ];
  const out = buildAttentionInput(msgs, 2);
  assert.ok(!out.includes('甲'), '不该带最早的');
  assert.ok(out.includes('乙(2): b'));
  assert.ok(out.includes('丙(3): c'));
});

await t('没名字用号码兜底，空数组返回空串', () => {
  assert.strictEqual(buildAttentionInput([], 5), '');
  assert.ok(buildAttentionInput([{ id: '9', text: 'x' }], 5).includes('9'));
});

console.log('\n=== 提示词口径 ===');

await t('**绝不能写「你是机器人/助手」**（一写就开始旁白分析）', () => {
  assert.ok(!/你是.{0,4}(机器人|助手)/.test(ATTENTION_SYSTEM), '提示词把身份写成了机器人/助手');
});

await t('要求只输出一个字符 Y/N', () => {
  assert.ok(/一个字符/.test(ATTENTION_SYSTEM));
  assert.ok(ATTENTION_SYSTEM.includes('Y ='));
  assert.ok(ATTENTION_SYSTEM.includes('N ='));
});

console.log('\n=== judgeAttention：永不抛错、绝不卡住 ===');

/** 造一个假 stream */
function fakeStream(chunks) {
  return () => (async function* () {
    for (const c of chunks) yield c;
    yield { type: 'finish', reason: { kind: 'stop' } };
  })();
}

await t('模型回 Y ⇒ related', async () => {
  const r = await judgeAttention({
    stream: fakeStream([{ type: 'text-delta', text: 'Y' }]),
    messages: [{ name: '甲', id: '1', text: '鱼鱼呢' }],
  });
  assert.strictEqual(r.verdict, 'related');
  assert.strictEqual(r.raw, 'Y');
});

await t('模型回 N ⇒ unrelated', async () => {
  const r = await judgeAttention({
    stream: fakeStream([{ type: 'text-delta', text: 'N' }]),
    messages: [{ name: '甲', id: '1', text: '今天下雨' }],
  });
  assert.strictEqual(r.verdict, 'unrelated');
});

await t('**空消息队列 ⇒ 直接 unrelated，根本不去调模型**', async () => {
  let called = false;
  const r = await judgeAttention({
    stream: () => { called = true; throw new Error('不该被调'); },
    messages: [],
  });
  assert.strictEqual(r.verdict, 'unrelated');
  assert.strictEqual(called, false);
  assert.strictEqual(r.error, 'empty-input');
});

await t('**流卡住 ⇒ 超时折成 unrelated，不抛不挂**', async () => {
  const never = { stream: () => (async function* () { await new Promise(() => {}); })() };
  const t0 = Date.now();
  const r = await judgeAttention({ ...never, timeoutMs: 500, messages: [{ id: '1', text: 'x' }] });
  const spent = Date.now() - t0;
  assert.strictEqual(r.verdict, 'unrelated');
  assert.strictEqual(r.error, 'timeout');
  assert.ok(spent < 3000, `卡了 ${spent}ms`);
});

await t('stream 直接抛错 ⇒ unrelated（不让这一轮挂掉）', async () => {
  const r = await judgeAttention({
    stream: () => { throw new Error('boom'); },
    messages: [{ id: '1', text: 'x' }],
  });
  assert.strictEqual(r.verdict, 'unrelated');
  assert.ok(String(r.error).includes('boom'));
});

await t('空输出 + finish=error ⇒ 记成失败（别当成「它觉得无关」）', async () => {
  const r = await judgeAttention({
    stream: () => (async function* () {
      yield { type: 'finish', reason: { kind: 'error' } };
    })(),
    messages: [{ id: '1', text: 'x' }],
  });
  assert.strictEqual(r.verdict, 'unrelated');
  assert.ok(String(r.error).startsWith('finish:'), `实际 error=${r.error}`);
});

console.log('\n=== 反假绿 ===');

await t('阈值常量不是 0（否则上面的边界测试全是空过）', () => {
  assert.ok(DEFAULT_BATCH_MS > 0 && DEFAULT_BATCH_COUNT > 0 && DEFAULT_WINDOW_MS > 0);
});

console.log('\n=== 接线：安静时也必须能自己醒 ===');

const IDX = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');

await t('**关注期分支里有 setTimeout**（否则单条消息会永远卡在队列里）', () => {
  // 2026-12-09 真 bug：批量触发只在「下一条消息进来」时检查。
  // 群里说完一句就安静 ⇒ 30 秒那条永远走不到 ⇒ 消息卡住，表现成「明明在接我上一句却不理」。
  // ⚠️ 锚在**分支**上，不要锚在声明上 —— attentionTickKeys 的声明在最前面，
  //    从那里切 4000 字根本到不了 setTimeout（测试第一版就这么假红了）。
  const i = IDX.indexOf('else if (!isAttentionTick) {');
  assert.ok(i > 0, '找不到「当下不该判」那个分支');
  const seg = IDX.slice(i, i + 1500);
  assert.ok(/setTimeout\(/.test(seg), '关注期分支里没有 setTimeout —— 安静时不会自己醒');
  assert.ok(/attentionTimers\.set\(/.test(seg), '定时器没存起来（无法取消/去重）');
});

await t('定时器触发时不要重复计入增量（模型会看到同一句两次）', () => {
  assert.ok(/isAttentionTick \? \[\] : takeIncrement\(/.test(IDX), '取增量的地方没跳过 tick');
});

await t('声明在 handleInbound **之前**（否则会 TDZ ReferenceError）', () => {
  const decl = IDX.indexOf('const attentionTimers = new Map();');
  const fn = IDX.indexOf('async function handleInbound(');
  assert.ok(decl > 0 && fn > 0, '找不到声明或函数');
  assert.ok(decl < fn, '声明在函数之后 —— 消息早到时会是 ReferenceError');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
