// 唤醒判定的单测（纯函数）。
// 说明：白名单/会话 key 已迁到 src/accounts.js，对应测试在 accounts.test.mjs。
// 跑法：node test/wake.test.mjs
import assert from 'node:assert';
import { evaluateWake } from '../src/wake.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    fn();
    console.log(`  ✅ ${name}`);
    pass++;
  } catch (e) {
    console.log(`  ❌ ${name}: ${e.message}`);
    fail++;
  }
}

const baseCfg = (over = {}) => ({
  wake: {
    atMention: true,
    probability: 0,
    keywordProbability: 0,
    keywords: [],
    cooldownMs: 0,
    ...over.wake,
  },
  runtime: { groupAllow: [], ownerQQ: '', ...over.runtime },
});

const msg = (over = {}) => ({
  scope: 'group',
  targetId: '123',
  senderId: '456',
  senderName: '测试',
  text: '普通消息',
  messageId: '1',
  atSelf: false,
  quoteSelf: false,
  time: Date.now(),
  ...over,
});

const st = (over = {}) => ({ lastSpokeAt: 0, busy: false, ...over });

console.log('=== evaluateWake ===');

t('私聊恒唤醒', () => {
  assert.strictEqual(evaluateWake(msg({ scope: 'private' }), baseCfg(), st()), 'private');
});

t('被 @ 必回', () => {
  assert.strictEqual(evaluateWake(msg({ atSelf: true }), baseCfg(), st()), 'atMention');
});

t('被引用也必回', () => {
  assert.strictEqual(evaluateWake(msg({ quoteSelf: true }), baseCfg(), st()), 'atMention');
});

t('概率 0 → 普通消息不唤醒', () => {
  const cfg = baseCfg({ wake: { probability: 0 } });
  for (let i = 0; i < 50; i++) {
    assert.strictEqual(evaluateWake(msg(), cfg, st()), null);
  }
});

t('概率 1 → 普通消息必唤醒', () => {
  const cfg = baseCfg({ wake: { probability: 1 } });
  for (let i = 0; i < 50; i++) {
    assert.strictEqual(evaluateWake(msg(), cfg, st()), 'probability');
  }
});

t('关键词命中且概率 1 → keyword 唤醒', () => {
  const cfg = baseCfg({ wake: { keywords: ['芙芙'], keywordProbability: 1, probability: 0 } });
  assert.strictEqual(evaluateWake(msg({ text: '今天芙芙好可爱' }), cfg, st()), 'keyword:芙芙');
});

t('关键词没命中 → 继续往下判（概率 1 时仍唤醒）', () => {
  const cfg = baseCfg({ wake: { keywords: ['芙芙'], keywordProbability: 0, probability: 1 } });
  assert.strictEqual(evaluateWake(msg({ text: '完全无关' }), cfg, st()), 'probability');
});

t('关键词骰子没中 → 不吃掉普通概率', () => {
  const cfg = baseCfg({ wake: { keywords: ['芙芙'], keywordProbability: 0, probability: 0 } });
  assert.strictEqual(evaluateWake(msg({ text: '今天芙芙好可爱' }), cfg, st()), null);
});

t('冷却期内不按概率搭腔', () => {
  const cfg = baseCfg({ wake: { probability: 1, cooldownMs: 60000 } });
  assert.strictEqual(evaluateWake(msg(), cfg, st({ lastSpokeAt: Date.now() - 1000 })), null);
});

t('冷却期外正常判定', () => {
  const cfg = baseCfg({ wake: { probability: 1, cooldownMs: 60000 } });
  assert.strictEqual(evaluateWake(msg(), cfg, st({ lastSpokeAt: Date.now() - 120000 })), 'probability');
});

t('冷却不拦 @', () => {
  const cfg = baseCfg({ wake: { probability: 0, cooldownMs: 60000 } });
  assert.strictEqual(evaluateWake(msg({ atSelf: true }), cfg, st({ lastSpokeAt: Date.now() })), 'atMention');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
