// 唤醒判定的回归测试（002 Task 4.1 重写）。
//
// ⚠️ 2026-11-25 签名变了：从「读全局 `cfg.wake` 段」改成「读三层合并后的扁平配置」
// （`effective(sessionId).values`，24 个字段扁平的）。
// 所以这个文件整体重写 —— 旧断言按 `cfg.wake.probability` 取值，已经不对了。
//
// 防的回归：
//   ① 会话级改的 probability / keywords / mode 不生效（这几条是本轮的核心目的）
//   ② 潜水模式下仍然主动搭话（mode 默认必须 active，否则老用户行为回退）
//   ③ @ 被 atMention=false 关掉之后还能叫醒
//   ④ 关键词没中骰子却把普通消息的概率也吃掉
//   ⑤ 冷却把 @ 也拦了（@ 该无条件回）
//
// 跑法：node test/wake.test.mjs
import assert from 'node:assert';
import { evaluateWake } from '../src/wake.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    const ret = fn();
    if (ret && typeof ret.then === 'function') throw new Error('本文件用同步 t()');
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/** 默认全部关掉，用例按需打开 —— 这样每条断言只验一件事 */
const BASE = {
  atMention: true,
  nameMention: true,
  poke: true,
  questionProbability: 0,
  anyMessageProbability: 0,
  keywords: [],
  keywordProbability: 0,
  probability: 0,
  speakerIds: [],
  batchWindowMs: 15000,
  cooldownMs: 0,
  mode: 'active',
  infinite: true,
  sleepMs: 3600000,
  burstMax: 2,
  stickerEnabled: true,
  stickerRate: 0.2,
  stickerAdaptive: false,
  fallbackReplies: ['嗯'],
  mcpAllow: [],
  mcpDeny: [],
  contextMaxBlocks: 12,
  contextMaxChars: 8000,
  debugLevel: 'off',
};

const eff = (over = {}) => ({ ...BASE, ...over });
const gmsg = (over = {}) => ({ scope: 'group', text: '普通消息', senderId: '111', targetId: '914841492', atSelf: false, quoteSelf: false, ...over });
const pmsg = (over = {}) => ({ scope: 'private', text: '悄悄话', senderId: '505456846', targetId: '505456846', atSelf: false, quoteSelf: false, ...over });
/** 冷却相关：lastSpokeAt 是过去时间 */
const st = (lastSpokeAt = 0) => ({ lastSpokeAt });

console.log('=== 私聊恒唤醒 ===');

t('私聊不需要任何开关就唤醒', () => {
  assert.strictEqual(evaluateWake(pmsg(), eff({ atMention: false, nameMention: false }), st()), 'private');
});

t('私聊不受 mode=diving 影响', () => {
  assert.strictEqual(evaluateWake(pmsg(), eff({ mode: 'diving' }), st()), 'private');
});

console.log('\n=== @ / 引用（受 atMention 控制）===');

t('被 @ → atMention', () => {
  assert.strictEqual(evaluateWake(gmsg({ atSelf: true }), eff(), st()), 'atMention');
});

t('引用自己的消息 → atMention', () => {
  assert.strictEqual(evaluateWake(gmsg({ quoteSelf: true }), eff(), st()), 'atMention');
});

t('**atMention=false 时 @ 不唤醒**（会话级能关掉）', () => {
  assert.strictEqual(evaluateWake(gmsg({ atSelf: true }), eff({ atMention: false }), st()), null);
});

t('@ 不受冷却影响（刚说完话被 @ 也要回）', () => {
  const s = st(Date.now() - 100); // 100ms 前刚说过
  assert.strictEqual(evaluateWake(gmsg({ atSelf: true }), eff({ cooldownMs: 60000 }), s), 'atMention');
});

t('@ 在潜水模式下也唤醒（算「明确叫到」）', () => {
  assert.strictEqual(evaluateWake(gmsg({ atSelf: true }), eff({ mode: 'diving' }), st()), 'atMention');
});

console.log('\n=== 名字 / 指定成员 / 提问 ===');

t('消息里出现机器人名字 → nameMention', () => {
  const r = evaluateWake(gmsg({ text: '阿图你在吗' }), eff(), st(), { botName: '阿图' });
  assert.strictEqual(r, 'nameMention');
});

t('nameMention=false 时名字不唤醒', () => {
  const r = evaluateWake(gmsg({ text: '阿图你在吗' }), eff({ nameMention: false }), st(), { botName: '阿图' });
  assert.strictEqual(r, null);
});

t('没传 botName 时不误判（不会拿空串去 includes）', () => {
  const r = evaluateWake(gmsg({ text: '随便说点啥' }), eff(), st(), { botName: '' });
  assert.strictEqual(r, null);
});

t('指定成员发言 → speaker', () => {
  assert.strictEqual(evaluateWake(gmsg({ senderId: '999' }), eff({ speakerIds: ['999'] }), st()), 'speaker');
});

t('非指定成员不唤醒', () => {
  assert.strictEqual(evaluateWake(gmsg({ senderId: '888' }), eff({ speakerIds: ['999'] }), st()), null);
});

t('**提问概率 0 = 关**（默认值，老配置行为不变）', () => {
  assert.strictEqual(evaluateWake(gmsg({ text: '这是啥？' }), eff({ questionProbability: 0 }), st()), null);
});

t('**提问概率 1 = 必接**（等于原来把开关打开）', () => {
  assert.strictEqual(evaluateWake(gmsg({ text: '这是啥？' }), eff({ questionProbability: 1 }), st()), 'question');
  // 全角问号也算
  assert.strictEqual(evaluateWake(gmsg({ text: '这是啥?' }), eff({ questionProbability: 1 }), st()), 'question');
});

t('提问概率拉满，但消息里没问号 → 不触发', () => {
  assert.strictEqual(evaluateWake(gmsg({ text: '这是啥' }), eff({ questionProbability: 1 }), st()), null);
});

t('**提问概率是独立于普通消息的**（只开提问、不开普通）', () => {
  // 普通消息概率 0，提问概率 1 → 只有问句能唤醒
  const e = eff({ probability: 0, questionProbability: 1 });
  assert.strictEqual(evaluateWake(gmsg({ text: '这是啥？' }), e, st()), 'question');
  assert.strictEqual(evaluateWake(gmsg({ text: '这是啥' }), e, st()), null);
});

t('**提问骰子没中时，普通消息概率仍能生效**（不能把概率吃掉）', () => {
  // questionProbability 极小 → 几乎必不中；probability=1 → 必走普通
  const e = eff({ questionProbability: 1e-12, probability: 1 });
  assert.strictEqual(evaluateWake(gmsg({ text: '这是啥？' }), e, st()), 'probability');
});

console.log('\n=== 潜水模式（关键：默认不能改变老行为）===');

t('**mode=diving 时不主动搭话**（概率拉满也不说）', () => {
  assert.strictEqual(evaluateWake(gmsg(), eff({ mode: 'diving', probability: 1 }), st()), null);
});

t('**mode=active（默认）时按概率搭话**', () => {
  assert.strictEqual(evaluateWake(gmsg(), eff({ mode: 'active', probability: 1 }), st()), 'probability');
});

t('**不传 mode 也当活跃**（老配置行为不变）', () => {
  const e = eff();
  delete e.mode;
  assert.strictEqual(evaluateWake(gmsg(), { ...e, probability: 1 }, st()), 'probability');
});

t('diving 模式下关键词也不搭话（潜水就是不主动）', () => {
  const e = eff({ mode: 'diving', keywords: ['芙芙'], keywordProbability: 1, probability: 1 });
  assert.strictEqual(evaluateWake(gmsg({ text: '芙芙来了' }), e, st()), null);
});

t('diving 模式下 @ 仍唤醒（明确叫到）', () => {
  assert.strictEqual(evaluateWake(gmsg({ atSelf: true }), eff({ mode: 'diving' }), st()), 'atMention');
});

console.log('\n=== 任意消息 / 关键词 / 概率 ===');

t('**任何消息概率 0 = 关**（默认值）', () => {
  assert.strictEqual(evaluateWake(gmsg(), eff({ anyMessageProbability: 0 }), st()), null);
});

t('**任何消息概率 1 = 必接**（等于原来打开「活跃模式」）', () => {
  assert.strictEqual(evaluateWake(gmsg(), eff({ anyMessageProbability: 1 }), st()), 'anyMessage');
});

t('**任何消息概率在冷却之前判**（拉满时不受冷却限制，与旧 anyMessage 一致）', () => {
  const justSpoke = st(Date.now() - 100);
  const e = eff({ anyMessageProbability: 1, cooldownMs: 60000 });
  assert.strictEqual(evaluateWake(gmsg(), e, justSpoke), 'anyMessage');
});

t('任何消息骰子没中 → 落到普通概率', () => {
  const e = eff({ anyMessageProbability: 1e-12, probability: 1 });
  assert.strictEqual(evaluateWake(gmsg(), e, st()), 'probability');
});

t('任何消息概率与普通概率独立（只开任何消息）', () => {
  const e = eff({ probability: 0, anyMessageProbability: 1 });
  assert.strictEqual(evaluateWake(gmsg(), e, st()), 'anyMessage');
});

t('关键词命中且过骰子 → keyword:<词>', () => {
  const r = evaluateWake(gmsg({ text: '芙芙来了' }), eff({ keywords: ['芙芙'], keywordProbability: 1 }), st());
  assert.strictEqual(r, 'keyword:芙芙');
});

t('**关键词没中骰子时，普通消息的概率仍能生效**（不能把概率吃掉）', () => {
  const e = eff({ keywords: ['芙芙'], keywordProbability: 0, probability: 1 });
  assert.strictEqual(evaluateWake(gmsg({ text: '芙芙来了' }), e, st()), 'probability');
});

t('关键词没命中时继续往下判', () => {
  const e = eff({ keywords: ['不存在'], keywordProbability: 1, probability: 1 });
  assert.strictEqual(evaluateWake(gmsg({ text: '普通消息' }), e, st()), 'probability');
});

t('概率 0 → 不唤醒', () => {
  assert.strictEqual(evaluateWake(gmsg(), eff({ probability: 0 }), st()), null);
});

t('**probability 由会话级覆盖后立即生效**（这是本轮的目的）', () => {
  // 全局 0，会话级 1 —— 模拟 effective 已经合并好的结果
  const merged = eff({ probability: 1 });
  assert.strictEqual(evaluateWake(gmsg(), merged, st()), 'probability');
});

console.log('\n=== 冷却 ===');

t('冷却内不按概率搭话', () => {
  const s = st(Date.now() - 100);
  assert.strictEqual(evaluateWake(gmsg(), eff({ probability: 1, cooldownMs: 60000 }), s), null);
});

t('冷却过了就恢复', () => {
  const s = st(Date.now() - 120000);
  assert.strictEqual(evaluateWake(gmsg(), eff({ probability: 1, cooldownMs: 60000 }), s), 'probability');
});

t('cooldownMs=0 时没有冷却', () => {
  const s = st(Date.now() - 1);
  assert.strictEqual(evaluateWake(gmsg(), eff({ probability: 1, cooldownMs: 0 }), s), 'probability');
});

console.log('\n=== 健壮性 ===');

t('空配置不崩（全默认）', () => {
  assert.strictEqual(evaluateWake(gmsg(), {}, st()), null);
});

t('null / undefined 配置不崩', () => {
  assert.strictEqual(evaluateWake(gmsg(), null, st()), null);
  assert.strictEqual(evaluateWake(gmsg(), undefined, st()), null);
});

t('state 为 undefined 不崩', () => {
  assert.strictEqual(evaluateWake(gmsg({ atSelf: true }), eff(), undefined), 'atMention');
});

t('keywords 不是数组不崩', () => {
  assert.strictEqual(evaluateWake(gmsg(), eff({ keywords: 'not-array', probability: 0 }), st()), null);
});

t('speakerIds 不是数组不崩', () => {
  assert.strictEqual(evaluateWake(gmsg(), eff({ speakerIds: 'not-array' }), st()), null);
});

t('msg.text 为空时不崩（includes 空串会误判，要防）', () => {
  const r = evaluateWake(gmsg({ text: '' }), eff({ nameMention: true }), st(), { botName: '' });
  assert.strictEqual(r, null);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
