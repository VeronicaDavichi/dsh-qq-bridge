// 纯函数单测：唤醒判定 / 白名单 / 会话 key。
// 跑法：node test/wake.test.mjs
import assert from 'node:assert';
import { evaluateWake, isAllowed, sessionKey } from '../src/wake.js';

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
  wake: { atMention: true, probability: 0, keywordProbability: 0, keywords: [], cooldownMs: 0, ...over.wake },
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
  const r = evaluateWake(msg({ scope: 'private' }), baseCfg(), st());
  assert.strictEqual(r, 'private');
});

t('被 @ 必回', () => {
  const r = evaluateWake(msg({ atSelf: true }), baseCfg(), st());
  assert.strictEqual(r, 'atMention');
});

t('被引用也必回', () => {
  const r = evaluateWake(msg({ quoteSelf: true }), baseCfg(), st());
  assert.strictEqual(r, 'atMention');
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
  const r = evaluateWake(msg({ text: '完全无关' }), cfg, st());
  assert.strictEqual(r, 'probability', '应该继续走到概率分支');
});

t('关键词骰子没中 → 不吃掉普通概率', () => {
  const cfg = baseCfg({ wake: { keywords: ['芙芙'], keywordProbability: 0, probability: 0 } });
  const r = evaluateWake(msg({ text: '今天芙芙好可爱' }), cfg, st());
  assert.strictEqual(r, null, '骰子没中应该继续判，最终 null');
});

t('冷却期内不按概率搭腔', () => {
  const cfg = baseCfg({ wake: { probability: 1, cooldownMs: 60000 } });
  const r = evaluateWake(msg(), cfg, st({ lastSpokeAt: Date.now() - 1000 }));
  assert.strictEqual(r, null);
});

t('冷却期外正常判定', () => {
  const cfg = baseCfg({ wake: { probability: 1, cooldownMs: 60000 } });
  const r = evaluateWake(msg(), cfg, st({ lastSpokeAt: Date.now() - 120000 }));
  assert.strictEqual(r, 'probability');
});

t('冷却不拦 @', () => {
  const cfg = baseCfg({ wake: { probability: 0, cooldownMs: 60000 } });
  const r = evaluateWake(msg({ atSelf: true }), cfg, st({ lastSpokeAt: Date.now() }));
  assert.strictEqual(r, 'atMention');
});

console.log('\n=== isAllowed ===');

t('白名单为空 → 不接管群', () => {
  assert.strictEqual(isAllowed(msg(), baseCfg()), false);
});

t('白名单命中 → 接管', () => {
  assert.strictEqual(isAllowed(msg(), baseCfg({ runtime: { groupAllow: ['123'] } })), true);
});

t('白名单不命中 → 不接管', () => {
  assert.strictEqual(isAllowed(msg(), baseCfg({ runtime: { groupAllow: ['999'] } })), false);
});

t('群号比较用字符串（数字 vs 字符串不混）', () => {
  assert.strictEqual(isAllowed(msg({ targetId: '123' }), baseCfg({ runtime: { groupAllow: ['123'] } })), true);
  assert.strictEqual(isAllowed(msg({ targetId: 123 }), baseCfg({ runtime: { groupAllow: ['123'] } })), true);
});

console.log('\n=== sessionKey ===');

t('群会话 key', () => assert.strictEqual(sessionKey(msg()), 'group:123'));
t('私聊会话 key', () => assert.strictEqual(sessionKey(msg({ scope: 'private', targetId: '456' })), 'private:456'));

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
