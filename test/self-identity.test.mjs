// 「模型知不知道记录里哪个是自己」的回归保护（2026-12-08）。
//
// ## 真事
//
// 主人：「我发现当唤醒之后关于自己的聊天内容还是很难识别到」。
//
// 群聊记录长这样：
//
// ```
// 狐狐(3371825943): 谢谢老板w
// 𝒜𝓇𝓉𝓊𝓇𝒾𝒶 𝒢.(2751722562): 我搓的玻璃      ← 这是它自己说的
// ```
//
// **从来没人告诉它哪一行是自己。** 于是它把自己说过的话当成别人的，
// 接不上自己的话、下一句自相矛盾。
//
// ## ⚠️ 这里有个必须钉住的细节
//
// 记录里显示的是 **QQ 那边的昵称/群名片**（`𝒜𝓇𝓉𝓊𝓇𝒾𝒶 𝒢.`），
// 而本地配置里写的是别名（`阿图`）—— 两者不一样，用户还能随时改昵称。
// **所以身份只能以 QQ 号为锚。**
// 如果哪天有人「优化」成按昵称匹配，这条测试要立刻红。
//
// 跑法：node test/self-identity.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import { selfIdentityBlock } from '../src/persona.js';
import { buildSelfNote } from '../src/hidden.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const ACC = { qq: '2751722562', nickname: '阿图' };

console.log('=== selfIdentityBlock（system prompt 里的完整版）===');

t('**点名了自己的 QQ 号**', () => {
  const b = selfIdentityBlock(ACC);
  assert.ok(b.includes('2751722562'), '没写 QQ 号 —— 模型没法把号码和记录对起来');
});

t('**明确说「括号里是这个号的行就是你自己」**', () => {
  const b = selfIdentityBlock(ACC);
  assert.ok(/就是你之前说过的话/.test(b), '没说是自己说的');
  assert.ok(/不是别人/.test(b), '没排除「别人说的」这个误解');
});

t('**以号码为准，且说明昵称可能不一样**', () => {
  const b = selfIdentityBlock(ACC);
  assert.ok(/以号码为准/.test(b), '没声明号码才是判据 —— 昵称会变');
  assert.ok(/可能.*别的昵称/.test(b), '没说群里显示名可能不同');
});

t('带上本地别名，但不让它当判据', () => {
  const b = selfIdentityBlock(ACC);
  assert.ok(b.includes('阿图'), '没提本地别名');
  // 别名只出现在「本地给你配的名字是…」那一句里
  assert.ok(/本地给你配的名字是/.test(b));
});

t('要求顺着自己的话接、别自相矛盾', () => {
  const b = selfIdentityBlock(ACC);
  assert.ok(/顺着自己的话往下接/.test(b));
  assert.ok(/自相矛盾/.test(b));
});

t('拿不到 QQ 号 ⇒ 空串（不塞「QQ 号 undefined」这种垃圾）', () => {
  assert.strictEqual(selfIdentityBlock({}), '');
  assert.strictEqual(selfIdentityBlock({ qq: '' }), '');
  assert.strictEqual(selfIdentityBlock(null), '');
});

t('没有昵称也不会崩', () => {
  const b = selfIdentityBlock({ qq: '123' });
  assert.ok(b.includes('123'));
  assert.ok(!/undefined|null/.test(b), `出现了 undefined/null：${b}`);
});

console.log('\n=== buildSelfNote（隐藏层里的就近版）===');

t('**带上自己的号码并指明是自己**', () => {
  const n = buildSelfNote(ACC);
  assert.ok(n.includes('2751722562'));
  assert.ok(/你自己/.test(n));
});

t('拿不到号 ⇒ 空串', () => {
  assert.strictEqual(buildSelfNote({}), '');
  assert.strictEqual(buildSelfNote(null), '');
});

t('全角括号包住（和别的隐藏层提示格式一致）', () => {
  const n = buildSelfNote(ACC);
  assert.ok(n.startsWith('（') && n.endsWith('）'), n);
});

console.log('\n=== 接线：两处都必须真的用上 ===');

const SRC = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const PS = fs.readFileSync(new URL('../src/persona.js', import.meta.url), 'utf8');

t('**人设里真的把 selfIdentityBlock 拼进去了**', () => {
  assert.ok(/selfIdentityBlock\(account\)/.test(PS), 'persona.js 里没调用 selfIdentityBlock');
  assert.ok(/text = selfBlock \?/.test(PS) || /\$\{baseText\}\$\{selfBlock\}/.test(PS), '拼进去了但没用上');
});

t('**隐藏层里也注入了 buildSelfNote**', () => {
  assert.ok(/buildSelfNote/.test(SRC), 'index.js 没用 buildSelfNote');
  assert.ok(/buildSelfNote\(account\)/.test(SRC), '构建了但没传 account');
  const i = SRC.indexOf('buildSelfNote(account)');
  const around = SRC.slice(Math.max(0, i - 600), i + 200);
  assert.ok(/injectHiddenContext/.test(around), '没和 injectHiddenContext 放在一起');
});

t('身份块对所有来源生效（卡片 / 全局前缀 / 内置兜底）', () => {
  // personaTextFor 有 5 个 return 点；身份块在 installPersona 里统一追加，
  // 所以只要它追加在 personaTextFor **之后**就覆盖全部来源
  const i = PS.indexOf('personaTextFor(account, config, fallbackPersona');
  // ⚠️ 必须找「调用」而不是「定义」—— `export function selfIdentityBlock(account)`
  //    也含 `selfIdentityBlock(account)`，用 indexOf 会先命中它（测试一开始就这么假红了）。
  const j = PS.indexOf('const selfBlock = selfIdentityBlock(account)');
  assert.ok(i > 0, '找不到 personaTextFor 调用');
  assert.ok(j > 0, '找不到 selfBlock 的调用');
  assert.ok(j > i, '身份块不是在 personaTextFor 之后追加的 —— 卡片路径会漏掉');
});

console.log('\n=== 反假绿 ===');

t('人设总长度够（否则拼接可能没生效）', () => {
  const b = selfIdentityBlock(ACC);
  assert.ok(b.length > 80, `只有 ${b.length} 字`);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
