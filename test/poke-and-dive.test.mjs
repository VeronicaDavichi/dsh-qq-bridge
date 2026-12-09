// 2026-12-07 新增的两件事：
//   ① `poke`（被拍一拍）—— transport 处理 notice + wake 判定 + 可见文本
//   ② 潜水计时（`infinite` / `sleepMs`）—— 到点自动醒
//
// 防的回归（每条都真的会坏事）：
//   - poke 被编一句假文本 ⇒ 两人连拍会被复读判定当成「群友在刷同一句」，
//     于是机器人**真的把那句话发出去**（这是最糟的形态）
//   - poke 默认打开 ⇒ 群里一拍就回，突然变得很吵（而且是行为回退）
//   - 潜水计时算错 ⇒ `infinite=true` 的用户突然被「自动唤醒」（行为回退）
//
// 跑法：node test/poke-and-dive.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import { evaluateWake } from '../src/wake.js';
import { toInboundNotice, SnowLumaTransport } from '../src/transport/snowluma.js';
import { buildVisibleMessage } from '../src/hidden.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/** 固定 now，避免测试依赖真实时钟 */
const NOW = 1_800_000_000_000;

const mkPoke = (over = {}) => ({
  scope: 'group',
  targetId: '485490399',
  senderId: '505456846',
  senderName: '',
  text: '',
  messageId: '',
  atSelf: false,
  quoteSelf: false,
  images: [],
  notice: true,
  pokeSelf: true,
  ...over,
});

console.log('=== toInboundNotice：只认 notify/poke ===');

t('群拍一拍 → 解析出 group / 目标 / 是否拍我', () => {
  const n = toInboundNotice(
    { post_type: 'notice', notice_type: 'notify', sub_type: 'poke', group_id: 485490399, user_id: 505456846, target_id: 2751722562 },
    '2751722562',
  );
  assert.ok(n, '应该解析出来');
  assert.strictEqual(n.scope, 'group');
  assert.strictEqual(n.targetId, '485490399');
  assert.strictEqual(n.senderId, '505456846');
  assert.strictEqual(n.pokeSelf, true);
  assert.strictEqual(n.notice, true);
});

t('拍的是别人 → pokeSelf=false', () => {
  const n = toInboundNotice(
    { notice_type: 'notify', sub_type: 'poke', group_id: 1, user_id: 2, target_id: 999 },
    '2751722562',
  );
  assert.strictEqual(n.pokeSelf, false);
});

t('**`text` 必须是空串**（编假文本会让复读判定误判）', () => {
  const n = toInboundNotice(
    { notice_type: 'notify', sub_type: 'poke', group_id: 1, user_id: 2, target_id: 3 },
    '3',
  );
  assert.strictEqual(n.text, '', `text 是「${n.text}」，必须为空`);
});

t('私聊拍一拍 → scope=private，targetId 是对方', () => {
  const n = toInboundNotice(
    { notice_type: 'notify', sub_type: 'poke', user_id: 505456846, sender_id: 505456846, target_id: 2751722562 },
    '2751722562',
  );
  assert.strictEqual(n.scope, 'private');
  assert.strictEqual(n.targetId, '505456846');
  assert.strictEqual(n.pokeSelf, true);
});

t('非 poke 的 notice 一律忽略（群成员进出、撤回…都不归这里）', () => {
  for (const p of [
    { notice_type: 'group_increase', group_id: 1, user_id: 2 },
    { notice_type: 'group_recall', group_id: 1, user_id: 2 },
    { notice_type: 'notify', sub_type: 'profile_like', user_id: 2 },
    { notice_type: 'notify', sub_type: 'title' },
  ]) {
    assert.strictEqual(toInboundNotice(p, '3'), null, JSON.stringify(p));
  }
});

t('selfId 还没学到时 → pokeSelf=false（宁可漏一次也不误唤醒）', () => {
  const n = toInboundNotice(
    { notice_type: 'notify', sub_type: 'poke', group_id: 1, user_id: 2, target_id: 3 },
    '',
  );
  assert.strictEqual(n.pokeSelf, false);
});

t('缺 group_id / user_id → null（不猜）', () => {
  assert.strictEqual(toInboundNotice({ notice_type: 'notify', sub_type: 'poke' }, '3'), null);
});

console.log('\n=== 唤醒判定：poke 必须显式打开 ===');

const BASE = { atMention: true, nameMention: true, probability: 0, cooldownMs: 0 };

t('**`poke: true` 才唤醒**（默认关，防行为回退）', () => {
  const msg = mkPoke();
  // 没配 poke（老配置）⇒ 不唤醒
  assert.strictEqual(evaluateWake(msg, { ...BASE }, {}, { now: NOW }), null, '没配 poke 就不该唤醒');
  assert.strictEqual(evaluateWake(msg, { ...BASE, poke: false }, {}, { now: NOW }), null);
  assert.strictEqual(evaluateWake(msg, { ...BASE, poke: true }, {}, { now: NOW }), 'poke');
});

t('拍的是别人 → 就算 poke=true 也不唤醒', () => {
  const msg = mkPoke({ pokeSelf: false });
  assert.strictEqual(evaluateWake(msg, { ...BASE, poke: true }, {}, { now: NOW }), null);
});

t('poke 不受冷却影响（属于「明确叫到」）', () => {
  const msg = mkPoke();
  const st = { lastSpokeAt: NOW - 1 }; // 刚说过话
  assert.strictEqual(evaluateWake(msg, { ...BASE, poke: true, cooldownMs: 600000 }, st, { now: NOW }), 'poke');
});

t('poke 判定在 @ 之前（两者都命中时返回 poke）', () => {
  const msg = mkPoke({ atSelf: true });
  assert.strictEqual(evaluateWake(msg, { ...BASE, poke: true }, {}, { now: NOW }), 'poke');
});

console.log('\n=== 潜水计时 ===');

const DIVE = { ...BASE, mode: 'diving' };

t('**`infinite` 默认（true）⇒ 潜到永远，与以前一致**', () => {
  const st = {};
  // 无论过多久都不醒
  assert.strictEqual(evaluateWake({ text: 'hi', scope: 'group' }, { ...DIVE }, st, { now: NOW }), null);
  assert.strictEqual(evaluateWake({ text: 'hi', scope: 'group' }, { ...DIVE, infinite: true }, st, { now: NOW + 9e9 }), null);
});

t('**`infinite: false` + `sleepMs` ⇒ 到点自动醒**', () => {
  const cfg = { ...DIVE, infinite: false, sleepMs: 3600000 };
  const st = {};

  // 第一次：记下起点，仍在潜水
  assert.strictEqual(evaluateWake({ text: 'hi', scope: 'group' }, cfg, st, { now: NOW }), null);
  assert.strictEqual(st.divingSince, NOW, '应该记下潜水起点');

  // 中途：还在潜水
  assert.strictEqual(evaluateWake({ text: 'hi', scope: 'group' }, cfg, st, { now: NOW + 1000 }), null);

  // 到期：醒了（这条消息按 active 继续判）
  const r = evaluateWake(
    { text: 'hi', scope: 'group' },
    { ...cfg, probability: 1 }, // 概率拉满，醒了就一定命中
    st,
    { now: NOW + 3600000 },
  );
  assert.strictEqual(r, 'probability', `到期应该回到 active，实际 ${r}`);
  assert.strictEqual(st.divingSince, 0, '醒了要清掉标记');
});

t('**`infinite: false` 但 `sleepMs<=0` ⇒ 当无限期**（别让「没填时长」变成立刻醒）', () => {
  const st = {};
  for (const sleepMs of [0, undefined, null]) {
    const cfg = { ...DIVE, infinite: false, sleepMs };
    assert.strictEqual(evaluateWake({ text: 'hi', scope: 'group' }, cfg, st, { now: NOW }), null, `sleepMs=${sleepMs}`);
  }
});

t('**潜水期间「被 @」照样能叫醒**（这是原设计，不能因为加了计时就破）', () => {
  const cfg = { ...DIVE, infinite: false, sleepMs: 3600000 };
  const st = { divingSince: NOW };
  assert.strictEqual(
    evaluateWake({ scope: 'group', atSelf: true, text: '' }, cfg, st, { now: NOW + 1000 }),
    'atMention',
  );
});

t('非 diving 模式不受这两个字段影响', () => {
  const cfg = { ...BASE, mode: 'active', infinite: false, sleepMs: 1, probability: 1 };
  assert.strictEqual(evaluateWake({ text: 'hi', scope: 'group' }, cfg, {}, { now: NOW }), 'probability');
});

console.log('\n=== 可见文本：poke 要有一句人能看懂的描述 ===');

t('拍我 → 「（X 拍了拍你）」', () => {
  const out = buildVisibleMessage(mkPoke({ senderId: '505456846', senderName: '薇落妮卡' }), []);
  assert.strictEqual(out, '（薇落妮卡 拍了拍你）');
});

t('拍别人 → 「（X 拍了别人）」', () => {
  const out = buildVisibleMessage(mkPoke({ pokeSelf: false, senderName: '甲' }), []);
  assert.strictEqual(out, '（甲 拍了别人）');
});

t('没有昵称时用 QQ 号兜底（不留空白）', () => {
  const out = buildVisibleMessage(mkPoke({ senderName: '', senderId: '505456846' }), []);
  assert.ok(out.includes('505456846'), out);
});

t('**普通消息不受影响**（poke 分支不能吃掉群聊记录）', () => {
  const msg = { scope: 'group', senderName: '甲', senderId: '1', text: '你好' };
  assert.strictEqual(buildVisibleMessage(msg, [], 10), '甲(1)：你好');
});

console.log('\n=== _dispatch：WS payload 真的能走到 handler ===');

/** 造一个只用来接 handler 的 transport */
function mkTransport() {
  const got = [];
  const tr = new SnowLumaTransport(
    { wsUrl: 'ws://127.0.0.1:1', httpUrl: 'http://127.0.0.1:1', selfId: '2751722562', getHttpToken: async () => 'x', getWsToken: async () => 'x' },
    () => {},
  );
  tr.onMessage((m) => got.push(m));
  return { tr, got };
}

t('**poke notice 真的会被分发出来**', () => {
  const { tr, got } = mkTransport();
  tr._dispatch({ post_type: 'notice', notice_type: 'notify', sub_type: 'poke', group_id: 914841492, user_id: 505456846, target_id: 2751722562 });
  assert.strictEqual(got.length, 1, '不应该一个都没分发');
  assert.strictEqual(got[0].notice, true);
  assert.strictEqual(got[0].pokeSelf, true);
  assert.strictEqual(got[0].targetId, '914841492');
});

t('非 poke 的 notice 不分发', () => {
  const { tr, got } = mkTransport();
  tr._dispatch({ post_type: 'notice', notice_type: 'group_increase', group_id: 1, user_id: 2 });
  tr._dispatch({ post_type: 'notice', notice_type: 'notify', sub_type: 'profile_like', user_id: 2 });
  assert.deepStrictEqual(got, []);
});

t('普通消息照常分发（notice 分支不能吃掉 message）', () => {
  const { tr, got } = mkTransport();
  tr._dispatch({
    post_type: 'message', message_type: 'group', group_id: 914841492, user_id: 1,
    message_id: 9, message: [{ type: 'text', data: { text: '在吗' } }], sender: { nickname: '甲' },
  });
  assert.strictEqual(got.length, 1);
  assert.strictEqual(got[0].text, '在吗');
  assert.ok(!got[0].notice, '普通消息不该带 notice 标记');
});

t('其他 post_type 一概忽略（heartbeat / meta_event）', () => {
  const { tr, got } = mkTransport();
  tr._dispatch({ post_type: 'meta_event', meta_event_type: 'heartbeat' });
  tr._dispatch({ post_type: 'message_sent' });
  assert.deepStrictEqual(got, []);
});

t('handler 抛错不影响其它 handler（也不能崩掉 WS）', () => {
  const { tr, got } = mkTransport();
  tr.onMessage(() => { throw new Error('boom'); });
  tr._dispatch({ post_type: 'notice', notice_type: 'notify', sub_type: 'poke', group_id: 1, user_id: 2, target_id: 2751722562 });
  assert.strictEqual(got.length, 1, '后面的 handler 应该照常收到');
});

console.log('\n=== handleInbound 的守卫：notice 不能被误杀 ===');

const SRC = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');

t('**「纯媒体才跳过」那条守卫给 notice 开了口子**', () => {
  // 2026-12-08 真 bug：poke 的 text 是空串、images 是空数组 ⇒ 被当成「纯媒体」
  //   直接 return，于是 cfg.poke=true 也永远不理人（主人报的症状）。
  // 2026-12-09：守卫重构成 `mentionsMe` 后，notice 和 atSelf/quoteSelf 一起豁免。
  // 这里改成检查「notice 必须被排除在丢弃条件之外」。
  assert.ok(
    /msg\.notice !== true &&/.test(SRC),
    '守卫里没有 notice 豁免 —— 拍一拍会在到达唤醒判定之前就被丢掉',
  );
  // 再确认 mentionsMe 里 notice 不会被当成「被圈」而放行（它是另一条通道）
  assert.ok(/const mentionsMe = msg\.notice !== true &&/.test(SRC));
});

t('**拍一拍不走快路径**（没有文本，复读/表情判定无从判断）', () => {
  const i = SRC.indexOf('await tryFastPath(');
  assert.ok(i > 0, '找不到快路径调用');
  const before = SRC.slice(Math.max(0, i - 400), i);
  assert.ok(/if \(msg\.notice !== true\) \{/.test(before), '没有 notice 判断包住快路径');
});

t('`evaluateWake` 里 poke 是真的一个分支（不是注释掉的）', () => {
  const W = fs.readFileSync(new URL('../src/wake.js', import.meta.url), 'utf8');
  assert.ok(/pokeSelf === true && cfg\.poke === true/.test(W), 'wake.js 里没有 poke 判定');
  assert.ok(/return 'poke'/.test(W));
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
