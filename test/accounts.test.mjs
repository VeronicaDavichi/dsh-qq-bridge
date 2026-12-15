// 会话 key / 白名单判定的测试。
//
// ⚠️ 2026-11-25 重构：运行范围从全局移到**账号级**。
//   原来是 `runtime.groupAllow` / `runtime.privateAllow` 一套管所有账号，
//   现在每个账号有自己的 `groups` / `privateAllow`。
//   这个文件的断言全部按新结构重写。
//
// 跑法：node test/accounts.test.mjs
import assert from 'node:assert';
import {
  sessionKeyOf,
  encodeSessionId,
  isAllowedFor,
  privateAllowList,
  groupAllowList,
  emergencySessionId,
  toolModeCommand,
} from '../src/accounts.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    const ret = fn();
    if (ret && typeof ret.then === 'function') throw new Error('本文件用同步 t()');
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/** 造一个账号（默认配置齐全） */
const acc = (qq = '1', over = {}) => ({
  qq,
  groups: ['914841492'],
  privateAllow: ['505456846'],
  ...over,
});

/** 群消息 */
const gmsg = (targetId, over = {}) => ({ scope: 'group', targetId: String(targetId), senderId: '999', ...over });
/** 私聊消息 */
const pmsg = (senderId) => ({ scope: 'private', senderId: String(senderId), targetId: String(senderId) });

console.log('=== sessionKeyOf ===');

t('群聊 key = QQ:group:群号', () => {
  assert.strictEqual(sessionKeyOf(acc('2751722562'), gmsg('914841492')), '2751722562:group:914841492');
});

t('私聊 key 用 senderId（targetId 可能是机器人自己）', () => {
  assert.strictEqual(
    sessionKeyOf(acc('2751722562'), { scope: 'private', senderId: '505456846', targetId: '2751722562' }),
    '2751722562:private:505456846',
  );
});

console.log('\n=== encodeSessionId ===');

t('群 → <prefix><QQ>-g-<群号>', () => {
  assert.strictEqual(encodeSessionId('2751722562:group:914841492', 'qqb-'), 'qqb-2751722562-g-914841492');
});

t('私聊 → <prefix><QQ>-p-<QQ号>', () => {
  assert.strictEqual(encodeSessionId('2751722562:private:505456846', 'qqb-'), 'qqb-2751722562-p-505456846');
});

t('能换前缀', () => {
  assert.strictEqual(encodeSessionId('1:group:2', 'qqtest-'), 'qqtest-1-g-2');
});

t('坏 key 不崩，返回 invalid', () => {
  assert.strictEqual(encodeSessionId('坏掉', 'qqb-'), 'qqb-invalid');
  assert.strictEqual(encodeSessionId(null, 'qqb-'), 'qqb-invalid');
});

console.log('\n=== emergencySessionId（由配置拼出紧急联系人私聊会话 id）===');

t('qq + sessionPrefix + emergency.contactQQ → 私聊 sessionId', () => {
  const a = acc('2751722562', { sessionPrefix: 'qq2-' });
  assert.strictEqual(emergencySessionId(a, '505456846'), 'qq2-2751722562-p-505456846');
});

t('没配 sessionPrefix 用默认 qqb-', () => {
  assert.strictEqual(emergencySessionId(acc('2751722562'), '505456846'), 'qqb-2751722562-p-505456846');
});

t('没配紧急联系人 / 没 qq → 空串（= 没有紧急会话）', () => {
  assert.strictEqual(emergencySessionId(acc('2751722562'), ''), '');
  assert.strictEqual(emergencySessionId({ sessionPrefix: 'qq2-' }, '505456846'), '');
  assert.strictEqual(emergencySessionId(null, '505456846'), '');
});

t('改配置里的 contactQQ 会拼出不同会话（不写死 qq2-...-p-505456846）', () => {
  const a = acc('2751722562', { sessionPrefix: 'qq2-' });
  assert.notStrictEqual(emergencySessionId(a, '111111'), emergencySessionId(a, '505456846'));
});

console.log('\n=== toolModeCommand（/完全工具、/零工具）===');

t('/完全工具 → full；/零工具 → config', () => {
  assert.strictEqual(toolModeCommand('/完全工具'), 'full');
  assert.strictEqual(toolModeCommand('/零工具'), 'config');
});

t('兼容全角斜杠和首尾空白', () => {
  assert.strictEqual(toolModeCommand('  ／完全工具  '), 'full');
  assert.strictEqual(toolModeCommand('\n/零工具\n'), 'config');
});

t('普通消息不是命令', () => {
  for (const s of ['完全工具', '/完全工具吗', '你好', '', null, undefined]) {
    assert.strictEqual(toolModeCommand(s), '');
  }
});

console.log('\n=== 群白名单（账号级）===');

t('群在白名单里 → 接管', () => {
  assert.strictEqual(isAllowedFor(acc(), gmsg('914841492')), true);
});

t('群不在白名单 → 拒绝', () => {
  assert.strictEqual(isAllowedFor(acc(), gmsg('485490399')), false);
});

t('**白名单为空 → 一个群都不接管**（安全默认）', () => {
  assert.strictEqual(isAllowedFor(acc('1', { groups: [] }), gmsg('914841492')), false);
});

t('白名单有多个群 → 都放行', () => {
  const a = acc('1', { groups: ['1', '2', '3'] });
  assert.strictEqual(isAllowedFor(a, gmsg('1')), true);
  assert.strictEqual(isAllowedFor(a, gmsg('3')), true);
  assert.strictEqual(isAllowedFor(a, gmsg('4')), false);
});

t('数字/字符串混用也能匹配', () => {
  assert.strictEqual(isAllowedFor(acc('1', { groups: ['914841492'] }), gmsg(914841492)), true);
});

t('**不同账号各自的白名单互不影响**（这次重构的核心）', () => {
  const a = acc('111', { groups: ['1'] });
  const b = acc('222', { groups: ['2'] });
  assert.strictEqual(isAllowedFor(a, gmsg('1')), true);
  assert.strictEqual(isAllowedFor(a, gmsg('2')), false);
  assert.strictEqual(isAllowedFor(b, gmsg('2')), true);
  assert.strictEqual(isAllowedFor(b, gmsg('1')), false);
});

t('白名单里的空白项被忽略', () => {
  const a = acc('1', { groups: ['  ', '914841492', ''] });
  assert.strictEqual(isAllowedFor(a, gmsg('914841492')), true);
  assert.strictEqual(isAllowedFor(a, gmsg('  ')), false);
});

console.log('\n=== 私聊白名单（账号级）===');

t('私聊号在白名单里 → 接管', () => {
  assert.strictEqual(isAllowedFor(acc(), pmsg('505456846')), true);
});

t('陌生人 → 拒绝', () => {
  assert.strictEqual(isAllowedFor(acc(), pmsg('999')), false);
});

t('**白名单为空 → 私聊全拒**（不是「谁都回」）', () => {
  assert.strictEqual(isAllowedFor(acc('1', { privateAllow: [] }), pmsg('505456846')), false);
});

t('白名单有多个号 → 都放行', () => {
  const a = acc('1', { privateAllow: ['505456846', '111'] });
  assert.strictEqual(isAllowedFor(a, pmsg('505456846')), true);
  assert.strictEqual(isAllowedFor(a, pmsg('111')), true);
  assert.strictEqual(isAllowedFor(a, pmsg('999')), false);
});

t('**私聊白名单不影响群聊**', () => {
  const a = acc('1', { privateAllow: [] });
  assert.strictEqual(isAllowedFor(a, gmsg('914841492')), true, '群聊该照常');
});

t('**群白名单不影响私聊**', () => {
  const a = acc('1', { groups: [] });
  assert.strictEqual(isAllowedFor(a, pmsg('505456846')), true, '私聊该照常');
});

t('不同账号的私聊白名单互不影响', () => {
  const a = acc('111', { privateAllow: ['1'] });
  const b = acc('222', { privateAllow: ['2'] });
  assert.strictEqual(isAllowedFor(a, pmsg('1')), true);
  assert.strictEqual(isAllowedFor(a, pmsg('2')), false);
  assert.strictEqual(isAllowedFor(b, pmsg('2')), true);
});

console.log('\n=== 辅助函数 ===');

t('privateAllowList 去重去空', () => {
  assert.deepStrictEqual(privateAllowList({ privateAllow: ['1', ' 1 ', '2', '', '  '] }), ['1', '2']);
});

t('privateAllowList 非数组不崩', () => {
  assert.deepStrictEqual(privateAllowList({}), []);
  assert.deepStrictEqual(privateAllowList({ privateAllow: 'not-array' }), []);
  assert.deepStrictEqual(privateAllowList(null), []);
});

t('groupAllowList 去重去空', () => {
  assert.deepStrictEqual(groupAllowList({ groups: ['1', '1', '2', ''] }), ['1', '2']);
});

t('groupAllowList 非数组不崩', () => {
  assert.deepStrictEqual(groupAllowList({}), []);
  assert.deepStrictEqual(groupAllowList({ groups: 42 }), []);
});

console.log('\n=== 已删除的旧字段（不做兼容）===');

t('**ownerQQ 传了也不生效**', () => {
  const a = acc('1', { privateAllow: [], ownerQQ: '505456846' });
  assert.strictEqual(isAllowedFor(a, pmsg('505456846')), false);
});

t('**全局 runtime 传了也不生效**', () => {
  const a = acc('1', { groups: [], privateAllow: [] });
  const cfg = { runtime: { groupAllow: ['914841492'], privateAllow: ['505456846'] } };
  assert.strictEqual(isAllowedFor(a, gmsg('914841492'), cfg), false, '群：不再看全局');
  assert.strictEqual(isAllowedFor(a, pmsg('505456846'), cfg), false, '私聊：不再看全局');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
