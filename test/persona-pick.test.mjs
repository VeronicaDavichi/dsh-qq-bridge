// 人设卡的「初选」与「加载优先级」测试 —— spec 010 / Task 1.3。
//
// 防的回归（按重要度排序）：
//   ① **多张但没选时偷偷用第一张** —— 后果是「它说话语气不对」，用户极难排查。
//      这是本 Spec 最重要的决策：不猜，退回中性内置人设 + warn。
//   ② 只有一张时还要用户点「设为默认」（多余的仪式感）
//   ③ 选了但文件被删 → 去读一个必定失败的文件（应该落到下一层）
//   ④ 优先级顺序被改乱（比如全局默认压过账号指定）
//
// 跑法：node test/persona-pick.test.mjs
import assert from 'node:assert';
import { pickPersonaName, decidePersona, multiNoDefaultHint, chosenMissingHint } from '../src/persona-pick.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    fn();
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/** 造卡片列表（listCards 的输出形状） */
const cards = (...names) => names.map((n) => ({ name: n }));

console.log('=== 七种组合（Task 1.3 要求逐条断言）===');

t('① 0 张卡 → 用内置兜底', () => {
  const r = decidePersona({ cards: [] });
  assert.strictEqual(r.name, null);
  assert.strictEqual(r.source, 'builtin');
  assert.strictEqual(r.cardCount, 0);
});

t('② 恰好 1 张 → 自动用它（不逼用户点「设为默认」）', () => {
  const r = decidePersona({ cards: cards('阿图') });
  assert.strictEqual(r.name, '阿图');
  assert.strictEqual(r.source, 'only-one');
  assert.strictEqual(r.warn, undefined);
});

t('③ **多张未选 → 不猜，退回兜底 + warn**', () => {
  const r = decidePersona({ cards: cards('A', 'B', 'C') });
  assert.strictEqual(r.name, null, '绝不能偷偷用第一张');
  assert.strictEqual(r.source, 'builtin');
  assert.strictEqual(r.warn, 'multi-no-default');
  assert.strictEqual(r.cardCount, 3);
});

t('④ 多张已选（账号级）→ 用它', () => {
  const r = decidePersona({ account: { personaCard: 'B' }, cards: cards('A', 'B', 'C') });
  assert.strictEqual(r.name, 'B');
  assert.strictEqual(r.source, 'account');
  assert.strictEqual(r.warn, undefined);
});

t('⑤ 账号指定覆盖全局默认', () => {
  const r = decidePersona({
    account: { personaCard: 'A' },
    config: { persona: { defaultName: 'B' } },
    cards: cards('A', 'B'),
  });
  assert.strictEqual(r.name, 'A', '账号级优先于全局默认');
  assert.strictEqual(r.source, 'account');
});

t('⑥ 指定文件不存在 → **不当成命中**，落到下一层 + warn', () => {
  const r = decidePersona({ account: { personaCard: '没了' }, cards: cards('A') });
  assert.strictEqual(r.name, null, '不能返回一个必定读不到的名字');
  assert.strictEqual(r.source, 'builtin');
  assert.strictEqual(r.warn, 'chosen-missing');
});

t('⑦ llm.personaPrefix 兜底（还没建卡片时）', () => {
  const r = decidePersona({ config: { llm: { personaPrefix: '临时用这句话' } }, cards: [] });
  assert.strictEqual(r.name, null);
  assert.strictEqual(r.source, 'global-prefix');
  assert.strictEqual(r.prefix, '临时用这句话');
});

console.log('\n=== 层间交互（顺序被改乱就会挂）===');

t('全局默认命中 → source=global-default', () => {
  const r = decidePersona({ config: { persona: { defaultName: 'B' } }, cards: cards('A', 'B') });
  assert.strictEqual(r.name, 'B');
  assert.strictEqual(r.source, 'global-default');
});

t('全局默认也存在性校验（选了没这张 → chosen-missing）', () => {
  const r = pickPersonaName({ config: { persona: { defaultName: '不存在' } }, cards: cards('A') });
  assert.strictEqual(r.warn, 'chosen-missing');
});

t('**多张未选 + 有 prefix → 用 prefix，但 warn 保留**', () => {
  const r = decidePersona({ config: { llm: { personaPrefix: 'P' } }, cards: cards('A', 'B') });
  assert.strictEqual(r.source, 'global-prefix');
  assert.strictEqual(r.warn, 'multi-no-default', 'UI 仍要能标红提示「还没选默认」');
});

t('选了但不存在 + 有 prefix → 用 prefix + chosen-missing', () => {
  const r = decidePersona({ account: { personaCard: 'X' }, config: { llm: { personaPrefix: 'P' } }, cards: cards('A') });
  assert.strictEqual(r.source, 'global-prefix');
  assert.strictEqual(r.warn, 'chosen-missing');
});

t('单张卡不会被 prefix 抢走（③ 在 ④ 之前）', () => {
  const r = decidePersona({ config: { llm: { personaPrefix: 'P' } }, cards: cards('唯一') });
  assert.strictEqual(r.name, '唯一');
  assert.strictEqual(r.source, 'only-one');
});

t('多张未选但都没有 prefix → 内置兜底', () => {
  const r = decidePersona({ cards: cards('A', 'B') });
  assert.strictEqual(r.source, 'builtin');
  assert.strictEqual(r.prefix, '');
});

console.log('\n=== 兼容与边界 ===');

t('**`personaCards`（多张拼接）不归本模块管** —— 它是 `personaTextFor` 的独立分支', () => {
  // 2026-11-27：我一度把 personaCards[0] 当成「五层里的第①层」，
  // 结果删掉了 001 时期的多张拼接功能，直接跑挂 3 条既有测试。
  // 正确的分工：
  //   - personaCard  （单值）→ 本模块的第①层
  //   - personaCards （多值）→ personaTextFor 里单独 composeCards，语义是「拼接」不是「选一张」
  const r = decidePersona({ account: { personaCards: ['旧卡', '另一张'] }, cards: cards('旧卡', '另一张') });
  assert.strictEqual(r.name, null, 'personaCards 不该被当成单张选择');
  assert.strictEqual(r.warn, 'multi-no-default', '两张卡又没选 → 按「多张未选」处理');
});

t('新字段 personaCard 优先于旧数组', () => {
  const r = decidePersona({ account: { personaCard: '新卡', personaCards: ['旧卡'] }, cards: cards('新卡', '旧卡') });
  assert.strictEqual(r.name, '新卡');
});

t('空白字符串不当成「选了」', () => {
  assert.strictEqual(decidePersona({ account: { personaCard: '   ' }, cards: cards('A') }).source, 'only-one');
  assert.strictEqual(decidePersona({ config: { persona: { defaultName: '  ' } }, cards: [] }).source, 'builtin');
  assert.strictEqual(decidePersona({ config: { llm: { personaPrefix: '  ' } }, cards: [] }).source, 'builtin');
});

t('cards 里混入字符串/坏项也能用', () => {
  const r = decidePersona({ cards: ['A', { name: 'B' }, null, { name: '  ' }] });
  assert.strictEqual(r.cardCount, 2, 'null 与空名字不算卡片');
  assert.strictEqual(r.warn, 'multi-no-default');
});

t('全空参数不崩', () => {
  for (const o of [{}, { cards: null }, { account: null, cards: undefined }]) {
    const r = decidePersona(o);
    assert.strictEqual(r.source, 'builtin');
    assert.strictEqual(r.cardCount, 0);
  }
});

console.log('\n=== 提示文案（UI 与 /health 共用）===');

t('multiNoDefaultHint：>1 才有，且带具体数字', () => {
  assert.strictEqual(multiNoDefaultHint(0), '');
  assert.strictEqual(multiNoDefaultHint(1), '');
  const h = multiNoDefaultHint(3);
  assert.ok(h.includes('3 张'), h);
  assert.ok(h.includes('还没选默认'), h);
});

t('chosenMissingHint：带卡片名', () => {
  assert.strictEqual(chosenMissingHint(''), '');
  const h = chosenMissingHint('阿图');
  assert.ok(h.includes('阿图'), h);
  assert.ok(h.includes('不存在'), h);
});

t('提示文案对坏输入不崩', () => {
  for (const bad of [null, undefined, NaN, 'x', -1]) {
    assert.strictEqual(multiNoDefaultHint(bad), '');
  }
  assert.strictEqual(chosenMissingHint(null), '');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
