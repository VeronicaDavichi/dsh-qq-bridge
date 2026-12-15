// 「@ 识别」与「引用原文」的回归保护（2026-12-09）。
//
// ## 主人报的两件事
//
// ① 「@xxx 这个形态似乎不太能被识别成 mentioning xxx 说话，会被名字上的词汇干扰」
// ② 看截图发现它回了「乐完了记得去睡」—— 而输入里根本没有「睡」的线索
//
// ## 查出来的根因
//
// **②** 的那一轮日志：
//
// ```
// [in] from 505456846 at=false "@3599604450  我听过了，非常乐"
// 唤醒原因：atMention          ← 不是因为 @，是因为「引用了机器人的消息」
// 已回复 1 条 / 8 字            ← 「乐完了记得去睡。」（自己编的）
// ```
//
// `toInbound` 对引用段只记了 `quoteSelf = true`，**原话没保存** ——
// 模型只知道「有人在回我」，不知道回的是哪一句，于是硬接。
//
// **①** QQ 的 at 段只有号码，模型看到 `@3599604450` 不知道是谁；
// 而发言者标签用的是 QQ 昵称，群里有人的昵称本身就是句子
// （`乌角鲨邀请您加入大群`），很容易被当成内容。
//
// ## 修法
//
// - `toInbound` 捕获 `replyToId`；`transport.getMsg()` 还原原话
// - 可见层渲染 `↩ 被引用 名字(号): 原话`
// - `@号码` 在能查到名字时渲染成 `@名字(号码)`
// - 人设里把格式讲清楚（含「昵称可能是句子，不是内容」）
//
// 跑法：node test/at-and-quote.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import { buildVisibleMessage } from '../src/hidden.js';
import { toInbound } from '../src/transport/snowluma.js';
import { DEFAULT_PERSONA } from '../src/persona.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const SELF = '2751722562';
const groupMsg = (segments, over = {}) => ({
  post_type: 'message',
  message_type: 'group',
  group_id: 485490399,
  user_id: 505456846,
  message_id: 999,
  message: segments,
  sender: { card: '乌角鲨邀请您加入大群', nickname: '乌角鲨' },
  ...over,
});

console.log('=== toInbound：引用要留下 id ===');

t('**引用段会记下 replyToId**（原话靠它去取）', () => {
  const m = toInbound(
    groupMsg([
      { type: 'reply', data: { id: '123456' } },
      { type: 'text', data: { text: '我听过了，非常乐' } },
    ]),
    SELF,
  );
  assert.strictEqual(m.replyToId, '123456', '没记下被引用的消息 id');
  assert.strictEqual(m.quoteSelf, true);
});

t('**负数的 message_id 也要能保留**（QQ 的 id 有符号）', () => {
  const m = toInbound(groupMsg([{ type: 'reply', data: { id: '-1702261140' } }]), SELF);
  assert.strictEqual(m.replyToId, '-1702261140');
});

t('没有引用 ⇒ replyToId 是空串（不是 undefined）', () => {
  const m = toInbound(groupMsg([{ type: 'text', data: { text: '普通消息' } }]), SELF);
  assert.strictEqual(m.replyToId, '');
});

t('**@别人不会被当成在叫自己**（atSelf 只看号码）', () => {
  const m = toInbound(
    groupMsg([
      { type: 'at', data: { qq: '3599604450' } },
      { type: 'text', data: { text: ' 我听过了' } },
    ]),
    SELF,
  );
  assert.strictEqual(m.atSelf, false, '@的不是我，却标记成 atSelf');
  assert.ok(m.text.includes('3599604450'), '别人的 @ 号码应该留在文本里');
});

t('@自己 ⇒ atSelf=true，且自己的号不进正文', () => {
  const m = toInbound(
    groupMsg([{ type: 'at', data: { qq: SELF } }, { type: 'text', data: { text: ' 醒醒' } }]),
    SELF,
  );
  assert.strictEqual(m.atSelf, true);
  assert.ok(!m.text.includes(SELF), '自己的号码不该出现在正文里');
});

console.log('\n=== 可见层：引用原文要贴上 ===');

const CUR = {
  scope: 'group',
  senderId: '505456846',
  senderName: '乌角鲨邀请您加入大群',
  text: '@3599604450 我听过了，非常乐',
};

t('**有引用时多一行「被引用」**（这条直接防「自己编上下文」）', () => {
  const out = buildVisibleMessage(CUR, [], 10, {
    quote: { senderName: '阿图', senderId: SELF, text: '乐完了记得去睡。' },
  });
  assert.ok(out.includes('被引用'), '没有「被引用」标记');
  assert.ok(out.includes('乐完了记得去睡。'), '原话没进来');
  assert.ok(out.includes('阿图'), '被引用的人没写');
});

t('引用行排在当前消息**之前**（紧挨着，方便对照）', () => {
  const out = buildVisibleMessage(CUR, [], 10, {
    quote: { senderName: '阿图', senderId: SELF, text: '原话' },
  });
  const iQuote = out.indexOf('被引用');
  const iCur = out.indexOf('乌角鲨邀请您加入大群');
  assert.ok(iQuote >= 0 && iCur > iQuote, '引用没有排在当前消息前面');
});

t('没有引用 ⇒ 不出现「被引用」（别留空壳）', () => {
  const out = buildVisibleMessage(CUR, [], 10, {});
  assert.ok(!out.includes('被引用'));
});

t('引用原话过长要截断（防止一条长文吃掉上下文）', () => {
  const out = buildVisibleMessage(CUR, [], 10, {
    quote: { senderName: '甲', senderId: '1', text: 'x'.repeat(500) },
  });
  assert.ok(out.length < 400, `太长：${out.length}`);
});

console.log('\n=== 可见层：@ 号码补名字 ===');

t('**名字表里有 ⇒ 渲染成 @名字(号码)**', () => {
  const out = buildVisibleMessage(CUR, [], 10, { nameOf: { '3599604450': '小张' } });
  assert.ok(out.includes('@小张(3599604450)'), `实际：${out}`);
});

t('**名字表里没有 ⇒ 保持 @号码**（绝不凭空编名字）', () => {
  const out = buildVisibleMessage(CUR, [], 10, { nameOf: {} });
  assert.ok(out.includes('@3599604450'), '号码丢了');
  assert.ok(!out.includes('undefined'), '出现了 undefined');
});

t('@ 补名字在历史行里也生效（不只当前这条）', () => {
  const increment = [
    { name: '甲', id: '1', text: '@3599604450 你好' },
    { name: '乌角鲨邀请您加入大群', id: '505456846', text: '我听过了' },
  ];
  const out = buildVisibleMessage(CUR, increment, 10, { nameOf: { '3599604450': '小张' } });
  assert.ok(out.includes('@小张(3599604450)'), `历史行没补：${out}`);
});

t('很短的 @（如 @全体）不会被误改', () => {
  const m = { ...CUR, text: '@全体成员 注意一下' };
  const out = buildVisibleMessage(m, [], 10, { nameOf: { 全体成员: 'X' } });
  assert.ok(out.includes('@全体成员'), '短 @ 被弄坏了');
});

console.log('\n=== 人设：格式必须讲清楚 ===');

t('**说明「昵称(QQ号)」是发言者标签**', () => {
  assert.ok(/发言者标签/.test(DEFAULT_PERSONA), '人设没说是发言者标签');
});

t('**说明昵称可能是句子 / 广告语，不是内容**', () => {
  assert.ok(/昵称可能很长/.test(DEFAULT_PERSONA));
  assert.ok(/不是内容|不是指令/.test(DEFAULT_PERSONA), '没说清不是内容/指令');
  assert.ok(/乌角鲨邀请您加入大群/.test(DEFAULT_PERSONA), '没给具体例子');
});

t('**说明 @号码 = 在叫那个号的人**，且不是自己时不该接', () => {
  assert.ok(/在叫这个号码的人/.test(DEFAULT_PERSONA));
  assert.ok(/不是你/.test(DEFAULT_PERSONA));
});

t('**说明「↩ 被引用」要接着那句说**', () => {
  assert.ok(/被引用/.test(DEFAULT_PERSONA));
  assert.ok(/接着/.test(DEFAULT_PERSONA));
});

console.log('\n=== 接线：真的用上了吗 ===');

const SRC = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const TR = fs.readFileSync(new URL('../src/transport/snowluma.js', import.meta.url), 'utf8');

t('`get_msg` 在只读白名单里（否则 dryRun 下取不到引用）', () => {
  assert.ok(/'get_msg'/.test(TR));
});

t('**index.js 真的调了 transport.getMsg**', () => {
  assert.ok(/transport\.getMsg\(/.test(SRC), '没有调 getMsg —— 引用原文永远拿不到');
});

t('调用点是按 `msg.replyToId` 触发的（不是无条件调）', () => {
  const i = SRC.indexOf('transport.getMsg(');
  const before = SRC.slice(Math.max(0, i - 300), i);
  assert.ok(/if \(msg\.replyToId\)/.test(before), '不是按 replyToId 触发');
});

t('**nameOf 真的传给了 buildVisibleMessage**', () => {
  const i = SRC.indexOf('buildVisibleMessage(msg, fresh, 10, {');
  assert.ok(i > 0, '调用点没传第 4 个参数');
  const seg = SRC.slice(i, i + 200);
  assert.ok(/nameOf:\s*nameMapFrom\(/.test(seg), '没传 nameOf');
});

console.log('\n=== 反假绿 ===');

t('buildVisibleMessage 不传 extra 时行为与以前一致', () => {
  const m = { scope: 'group', senderId: '1', senderName: '甲', text: '你好' };
  assert.strictEqual(buildVisibleMessage(m, [], 10), '甲(1)：你好');
});

console.log('\n=== 引用判定：别人互相引用不该唤醒它 ===');

const W = fs.readFileSync(new URL('../src/wake.js', import.meta.url), 'utf8');

t('唤醒判据确实是 atSelf || quoteSelf（所以要能把 quoteSelf 纠对）', () => {
  assert.ok(/msg\.atSelf \|\| msg\.quoteSelf/.test(W), '唤醒判据变了，这条测试要跟着改');
});

t('**index.js 在唤醒判定前纠正 quoteSelf**', () => {
  // 2026-12-09 真 bug：toInbound 对任何 reply 都置 quoteSelf=true，
  // 于是「甲引用丙」也会把机器人唤醒。群里互相引用很频繁 ⇒ 空烧钱。
  const i = SRC.indexOf('const mine = String(quotedMsg.senderId) === String(account.qq);');
  assert.ok(i > 0, '没有把被引用者的 senderId 和机器人比对');
  const after = SRC.slice(i, i + 400);
  assert.ok(/msg\.quoteSelf = mine/.test(after), '算出来了却没写回 msg.quoteSelf');
});

t('纠正发生在 evaluateWake **之前**（否则这一轮已经误唤醒了）', () => {
  const iCorrect = SRC.indexOf('msg.quoteSelf = mine');
  const iWake = SRC.indexOf('evaluateWake(msg,');
  assert.ok(iCorrect > 0 && iWake > 0, '找不到两处代码');
  assert.ok(iCorrect < iWake, '纠正放在唤醒之后了 —— 白改，这一轮还是会被误唤醒');
});

t('**取不到原话时保持保守（quoteSelf 仍为 true）** —— 宁可多醒也别漏', () => {
  // 分支里没有把 quoteSelf 改成 false，就是保守
  const i = SRC.indexOf('被引用消息取不到');
  assert.ok(i > 0, '没有「取不到」的日志分支');
  const before = SRC.slice(Math.max(0, i - 300), i);
  assert.ok(!/msg\.quoteSelf = false/.test(before), '取不到时被设成 false 了 —— 会漏掉真正在回它的话');
});

console.log('\n=== 重启桥接必须重读账号配置 ===');

const SRC2 = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');

await t('**restartBridges 里会先同步账号配置**', () => {
  // 2026-12-09 主人报：「更新了接管的群号，点了重启桥接，没生效」
  // 原因：bots[].account 是启动时的快照，restartBridges 只重连、不重读配置。
  assert.ok(/applyFreshAccountConfig/.test(SRC2), '没有同步配置的函数');
  const i = SRC2.indexOf('const sync = await applyFreshAccountConfig(');
  assert.ok(i > 0, 'restartBridges 里没调用它');
  const after = SRC2.slice(i, i + 200);
  assert.ok(/applyFreshAccountConfig\(targets\)/.test(after), '没传 targets');
});

await t('同步在**重连之前**（否则白改）', () => {
  const iSync = SRC2.indexOf('const sync = await applyFreshAccountConfig(');
  const iConn = SRC2.indexOf('await bot.transport.connect();');
  assert.ok(iSync > 0 && iConn > 0, '找不到两处代码');
  assert.ok(iSync < iConn, '同步放在重连之后了');
});

await t('**transport 的 dryRun 也要同步**（它是构造时固化的）', () => {
  // 只改 account.dryRun 会让「界面说真发、实际还被闸门挡」
  assert.ok(/bot\.transport\.dryRun = bot\.account\.dryRun === true/.test(SRC2), '没同步 transport.dryRun');
});

await t('同步的字段包含 groups / privateAllow / dryRun', () => {
  const i = SRC2.indexOf('const applyFreshAccountConfig = async');
  const seg = SRC2.slice(i, i + 3000);
  for (const f of ['groups', 'privateAllow', 'dryRun']) {
    assert.ok(new RegExp(`bot\\.account\\.${f} =`).test(seg), `没同步 ${f}`);
  }
});

await t('**连接参数不同步，而是报 needFullRestart**（不假装已生效）', () => {
  const i = SRC2.indexOf('const applyFreshAccountConfig = async');
  const seg = SRC2.slice(i, i + 3000);
  assert.ok(/needFullRestart\.push/.test(seg), '没有 needFullRestart 上报');
  assert.ok(/wsUrl/.test(seg) && /httpUrl/.test(seg), '没检查连接参数是否变了');
});

console.log('\n=== 「只 @ 不说话」不能被当成空消息丢掉 ===');

await t('**toInbound：只 @ 自己时 text 为空但 atSelf=true**', () => {
  const m = toInbound(groupMsg([{ type: 'at', data: { qq: SELF } }]), SELF);
  assert.strictEqual(m.atSelf, true);
  assert.strictEqual(m.text, '', '这正是当初被误杀的形态');
});

await t('**守卫必须放行「被 @ 或引用」的消息**（哪怕 text 为空）', () => {
  // 2026-12-09 真机：`[in] … at=true ""` 之后再无任何日志 —— 被纯媒体守卫吞了。
  assert.ok(/const mentionsMe = msg\.notice !== true && \(msg\.atSelf === true \|\| msg\.quoteSelf === true\)/.test(SRC2), '没有 mentionsMe 判据');
  const i = SRC2.indexOf('!mentionsMe &&');
  assert.ok(i > 0, '守卫里没用上 mentionsMe');
});

await t('**空文本要给准确占位，不能写「[发来一张图片]」**', () => {
  // 之前一律写「[发来一张图片]」，只 @ 不说话时模型会以为对方发了图
  assert.ok(/你被圈了/.test(SRC2), 'index.js 没有「你被圈了」的占位');
});

await t('可见层空文本也有内容（不渲染成「名字(号)：」后面空着）', () => {
  const out = buildVisibleMessage(
    { scope: 'group', senderId: '505456846', senderName: '乌角鲨', text: '', atSelf: true },
    [],
    10,
  );
  assert.ok(out.includes('你被圈了'), `实际：${out}`);
  // 末尾不能是「冒号 + 空白」（那就是空内容）
  assert.ok(!/[：:]\s*$/.test(out), '末尾还是空的');
});

console.log('\n=== turn 以错误结束时要立刻失败，不能白等 90 秒 ===');

await t('**runTurn 会检查 turn/end 的 reason=error**', () => {
  // 2026-12-09 真事：reasoningEffort=max 不被 deepseek-flash 支持，
  // 每轮都在 step=0 就 error。而 runTurn 只等「最后一条是 assistant」，
  // 于是白等 90 秒，日志写「turn 超时」，把真正原因整个埋掉。
  assert.ok(/findTurnEndAfter\(session, startSeq\)/.test(SRC2), 'runTurn 没有检查 turn/end');
  const i = SRC2.indexOf('const ended = findTurnEndAfter(session, startSeq);');
  const seg = SRC2.slice(i, i + 500);
  assert.ok(/kind === 'error'/.test(seg), '没判 error 分支');
  assert.ok(/throw new Error\(humanizeTurnError/.test(seg), 'error 分支没抛');
});

await t('**多步工具调用：runTurn 必须等 turn/end 才允许收敛（不能只看 seq 稳定）**', () => {
  // 2026-12-15 真 bug：第 1 步 assistant(tool-call) 后 seq 稳定 300ms+，
  // 旧条件 `replied && seq === lastSeq` 误判完成 → readLastAssistant 读到无 text 的
  // tool-call 消息 → 兜底「嗯」；真正最终回复在 11 秒后的 step 4 才来。
  assert.ok(
    /if \(ended && replied && seq === lastSeq\)/.test(SRC2),
    'runTurn 收敛条件没有要求 ended（turn/end 已出现）',
  );
  assert.ok(!/if \(replied && seq === lastSeq\)/.test(SRC2), '还留着旧的「只看末条+seq稳定」条件');
});

await t('**错误要翻成人话**（UNSUPPORTED_REASONING_EFFORT 指明改哪）', () => {
  const i = SRC2.indexOf('function humanizeTurnError');
  assert.ok(i > 0, '没有 humanizeTurnError');
  const seg = SRC2.slice(i, i + 900);
  assert.ok(/UNSUPPORTED_REASONING_EFFORT/.test(seg), '没针对推理强度档位的提示');
  assert.ok(/推理强度/.test(seg), '没告诉用户去改「推理强度」');
});

await t('findTurnEndAfter 拿不到事件时返回 null（不崩）', () => {
  assert.ok(/return null;/.test(SRC2.slice(SRC2.indexOf('function findTurnEndAfter'), SRC2.indexOf('function humanizeTurnError'))));
  assert.ok(/catch \{/.test(SRC2.slice(SRC2.indexOf('function findTurnEndAfter'), SRC2.indexOf('function humanizeTurnError'))));
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
