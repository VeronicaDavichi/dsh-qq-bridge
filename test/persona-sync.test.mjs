// 人设卡引用同步的回归测试 —— spec 010。
//
// 防的回归：
//   ① 删卡片后账号还引用着它（指向不存在的文件，人设静默失效）
//   ② 改名后账号还引用旧名（同上）
//   ③ 改名成已存在的名字时产生重复引用
//   ④ 改到一半把没引用它的账号也改了
//
// 跑法：node test/persona-sync.test.mjs
import assert from 'node:assert';
import {
  stripCardFromAccounts,
  renameCardInAccounts,
  accountsUsingCard,
} from '../src/persona-sync.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    const ret = fn();
    if (ret && typeof ret.then === 'function') throw new Error('本文件用同步 t()');
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const acc = (qq, cards) => ({ qq, personaCards: cards });

console.log('=== stripCardFromAccounts：删卡片时清引用 ===');

t('**从所有账号里摘掉**（真删的核心）', () => {
  const accounts = [acc('111', ['语气卡', '禁忌卡']), acc('222', ['语气卡'])];
  const r = stripCardFromAccounts(accounts, '语气卡');
  assert.strictEqual(r.changed, true);
  assert.deepStrictEqual(r.accounts[0].personaCards, ['禁忌卡']);
  assert.deepStrictEqual(r.accounts[1].personaCards, []);
});

t('只有一张卡时摘掉变空数组（不是删掉字段）', () => {
  const r = stripCardFromAccounts([acc('1', ['唯一'])], '唯一');
  assert.deepStrictEqual(r.accounts[0].personaCards, []);
});

t('没人引用它 → changed=false，原数组原样返回', () => {
  const accounts = [acc('1', ['别的卡'])];
  const r = stripCardFromAccounts(accounts, '没人用');
  assert.strictEqual(r.changed, false);
  assert.strictEqual(r.accounts, accounts, '不该新建数组');
});

t('**没引用它的账号对象保持同一引用**（避免无意义的配置 diff）', () => {
  const untouched = acc('999', ['别的']);
  const r = stripCardFromAccounts([acc('1', ['目标']), untouched], '目标');
  assert.strictEqual(r.accounts[1], untouched, '没改的账号该是同一个对象');
});

t('账号没 personaCards 字段时不崩', () => {
  const r = stripCardFromAccounts([{ qq: '1' }, null, acc('2', ['目标'])], '目标');
  assert.strictEqual(r.changed, true);
  assert.deepStrictEqual(r.accounts[2].personaCards, []);
});

t('personaCards 不是数组时不崩', () => {
  const r = stripCardFromAccounts([{ qq: '1', personaCards: 'not-array' }], '目标');
  assert.strictEqual(r.changed, false);
});

t('空名字 / 非数组输入 → 不改', () => {
  assert.strictEqual(stripCardFromAccounts([acc('1', ['x'])], '').changed, false);
  assert.strictEqual(stripCardFromAccounts([acc('1', ['x'])], null).changed, false);
  assert.strictEqual(stripCardFromAccounts(null, 'x').changed, false);
});

console.log('\n=== renameCardInAccounts：改名 ===');

t('**改名后所有引用跟着改**', () => {
  const accounts = [acc('111', ['旧名', '别的']), acc('222', ['旧名'])];
  const r = renameCardInAccounts(accounts, '旧名', '新名');
  assert.strictEqual(r.changed, true);
  assert.deepStrictEqual(r.accounts[0].personaCards, ['新名', '别的']);
  assert.deepStrictEqual(r.accounts[1].personaCards, ['新名']);
});

t('**改名成已存在的名字时去重**', () => {
  const accounts = [acc('1', ['旧名', '已存在'])];
  const r = renameCardInAccounts(accounts, '旧名', '已存在');
  assert.deepStrictEqual(r.accounts[0].personaCards, ['已存在'], '不该变成两个「已存在」');
});

t('to 为空 → 等同于删除引用', () => {
  const r = renameCardInAccounts([acc('1', ['旧名'])], '旧名', '');
  assert.deepStrictEqual(r.accounts[0].personaCards, []);
});

t('to 为 null → 等同于删除引用', () => {
  const r = renameCardInAccounts([acc('1', ['旧名'])], '旧名', null);
  assert.deepStrictEqual(r.accounts[0].personaCards, []);
});

t('新旧名字相同时不改', () => {
  const accounts = [acc('1', ['同名'])];
  const r = renameCardInAccounts(accounts, '同名', '同名');
  // 值没变，changed 可能是 true（因为它确实「替换」了），但内容必须一致
  assert.deepStrictEqual(r.accounts[0].personaCards, ['同名']);
});

t('没人引用旧名 → changed=false', () => {
  assert.strictEqual(renameCardInAccounts([acc('1', ['别的'])], '旧名', '新名').changed, false);
});

t('空 from → 不改', () => {
  assert.strictEqual(renameCardInAccounts([acc('1', ['x'])], '', 'new').changed, false);
});

console.log('\n=== accountsUsingCard：删除前提示 ===');

t('列出引用了这张卡的账号', () => {
  const accounts = [acc('111', ['目标']), acc('222', ['别的']), acc('333', ['目标', '别的'])];
  assert.deepStrictEqual(accountsUsingCard(accounts, '目标'), ['111', '333']);
});

t('没人用 → 空数组', () => {
  assert.deepStrictEqual(accountsUsingCard([acc('1', ['别的'])], '目标'), []);
});

t('异常输入不崩', () => {
  assert.deepStrictEqual(accountsUsingCard(null, 'x'), []);
  assert.deepStrictEqual(accountsUsingCard([acc('1', ['x'])], ''), []);
  assert.deepStrictEqual(accountsUsingCard([{ qq: '1' }], 'x'), []);
});

console.log('\n=== 组合场景（真删的完整流程）===');

t('**删一张被 2 个账号引用的卡**：文件没了，引用也要清干净', () => {
  const accounts = [
    acc('111', ['共用卡', 'A专属']),
    acc('222', ['共用卡']),
    acc('333', ['B专属']),
  ];
  const r = stripCardFromAccounts(accounts, '共用卡');
  assert.strictEqual(r.changed, true);
  // 清完后：不该有任何账号还引用它
  assert.deepStrictEqual(accountsUsingCard(r.accounts, '共用卡'), []);
  // 其他卡不受影响
  assert.deepStrictEqual(r.accounts[0].personaCards, ['A专属']);
  assert.deepStrictEqual(r.accounts[2].personaCards, ['B专属']);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
