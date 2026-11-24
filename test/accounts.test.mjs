// 多账号路由的纯函数测试。
// 跑法：node test/accounts.test.mjs
import assert from 'node:assert';
import { sessionKeyOf, encodeSessionId, isAllowedFor } from '../src/accounts.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const acc = (qq, groups) => ({ qq, groups });
const gmsg = (tid) => ({ scope: 'group', targetId: String(tid), senderId: '111' });
const pmsg = (sid) => ({ scope: 'private', targetId: String(sid), senderId: String(sid) });
const cfg = (over = {}) => ({ runtime: { privateAllow: ['505456846'], groupAllow: [], ...over } });

console.log('=== sessionKeyOf ===');

t('带账号前缀', () => {
  assert.strictEqual(sessionKeyOf(acc('2751722562'), gmsg(914841492)), '2751722562:group:914841492');
});

t('私聊也带账号', () => {
  assert.strictEqual(sessionKeyOf(acc('2751722562'), pmsg(505456846)), '2751722562:private:505456846');
});

t('不同账号同一个群 → 不同 key（关键）', () => {
  const a = sessionKeyOf(acc('111'), gmsg(999));
  const b = sessionKeyOf(acc('222'), gmsg(999));
  assert.notStrictEqual(a, b);
});

console.log('\n=== encodeSessionId ===');

t('新格式：账号-g-群号', () => {
  assert.strictEqual(encodeSessionId('2751722562:group:914841492'), 'qqb-2751722562-g-914841492');
});

t('新格式：账号-p-QQ号', () => {
  assert.strictEqual(encodeSessionId('2751722562:private:505456846'), 'qqb-2751722562-p-505456846');
});

t('旧格式仍兼容（没有账号前缀）', () => {
  assert.strictEqual(encodeSessionId('group:914841492'), 'qqb-g-914841492');
});

t('自定义前缀', () => {
  assert.strictEqual(encodeSessionId('111:group:1', 'qqtest-'), 'qqtest-111-g-1');
});

t('不同账号同一群 → 不同 session id', () => {
  assert.notStrictEqual(
    encodeSessionId('111:group:999'),
    encodeSessionId('222:group:999'),
  );
});

console.log('\n=== isAllowedFor ===');

t('群名单为空 → 不接管', () => {
  assert.strictEqual(isAllowedFor(acc('1'), gmsg(999), cfg()), false);
});

t('全局群名单命中 → 接管', () => {
  assert.strictEqual(isAllowedFor(acc('1'), gmsg(999), cfg({ groupAllow: ['999'] })), true);
});

t('账号级名单覆盖全局', () => {
  const c = cfg({ groupAllow: ['999'] });
  // 账号只接 888，所以 999 不该接
  assert.strictEqual(isAllowedFor(acc('1', ['888']), gmsg(999), c), false);
  assert.strictEqual(isAllowedFor(acc('1', ['888']), gmsg(888), c), true);
});

t('账号级名单为空数组 → 退回全局', () => {
  const c = cfg({ groupAllow: ['999'] });
  assert.strictEqual(isAllowedFor(acc('1', []), gmsg(999), c), true);
});

t('私聊：只有私聊白名单里的号能触发', () => {
  assert.strictEqual(isAllowedFor(acc('1'), pmsg('505456846'), cfg()), true);
});

t('私聊：陌生人拒绝', () => {
  assert.strictEqual(isAllowedFor(acc('1'), pmsg('999'), cfg()), false);
});

t('私聊：白名单为空时全拒（安全默认）', () => {
  assert.strictEqual(isAllowedFor(acc('1'), pmsg('505456846'), cfg({ privateAllow: [] })), false);
});

t('私聊：白名单有多个号时都放行', () => {
  const c = cfg({ privateAllow: ['505456846', '111'] });
  assert.strictEqual(isAllowedFor(acc('1'), pmsg('505456846'), c), true);
  assert.strictEqual(isAllowedFor(acc('1'), pmsg('111'), c), true);
  assert.strictEqual(isAllowedFor(acc('1'), pmsg('999'), c), false);
});

t('**ownerQQ 字段已彻底删除**（不做兼容）', () => {
  // 传了也不会生效：privateAllow 为空就是全拒
  assert.strictEqual(isAllowedFor(acc('1'), pmsg('505456846'), cfg({ privateAllow: [], ownerQQ: '505456846' })), false);
});

t('群号数字/字符串都能匹配', () => {
  assert.strictEqual(isAllowedFor(acc('1', [999]), gmsg(999), cfg()), true);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
