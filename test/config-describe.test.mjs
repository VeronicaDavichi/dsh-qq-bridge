// 配置字段的「人话四件套」回归测试（007 REQ-1 / Task 1.1）。
//
// 防的回归：
//   ① 新增字段忘了写说明 → 用户看到裸字段名，等于回到「配置是考试」的状态
//   ② 说明只写「是什么」不写「推荐值 / 影响」→ 用户还是不知道填多少
//   ③ 概率类写成裸小数（0.01）→ 用户分不清是 1% 还是 0.01%
//   ④ send 组被重复定义覆盖（2026-11-24 真实发生：maxSendPerHour 成了死配置）
//
// 跑法：node test/config-describe.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import { Config } from '../src/config.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    const ret = fn();
    // ⚠️ 防假绿：本文件用的同步 t()，如果回调是 async，
    // 异常会变成 unhandledRejection —— try/catch 抓不到，测试会假通过。
    // 2026-11-24 真实踩过：一条 async 断言全程没执行，仍然显示 28 pass。
    if (ret && typeof ret.then === 'function') {
      throw new Error('这个测试文件用同步 t()，回调不能是 async（会假绿）。请改成同步写法。');
    }
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/**
 * 遍历所有叶子字段。
 *
 * ⚠️ 2026-11-25 修：以前只展开 `type === 'object'`，但 schemastery 的
 * 数组元素在 **`inner`**（不是 dict）。所以 `accounts[]` 里那 15 个字段
 * **一直没被这个测试覆盖** —— 也就是说它们的「人话四件套」从来没被检查过。
 * 现在把 array 也展开（路径写成 `accounts.<key>`，不带下标）。
 *
 * @returns {Array<{ path: string, schema: object, desc: string }>}
 */
function leaves(schema, prefix = '') {
  const out = [];
  const dict = schema?.dict;
  if (!dict) return out;
  for (const [k, v] of Object.entries(dict)) {
    const path = prefix ? `${prefix}.${k}` : k;
    const meta = v.meta ?? {};
    const desc = String(meta.description ?? '');

    // 对象：递归进 dict
    if (v.type === 'object' && v.dict) {
      out.push(...leaves(v, path));
      continue;
    }
    // 数组：元素在 inner，递归展开它的字段（不带下标，便于断言）
    if (v.type === 'array' && v.inner?.dict) {
      out.push(...leaves(v.inner, path));
      continue;
    }
    out.push({ path, schema: v, desc, meta });
  }
  return out;
}

const ALL = leaves(Config);
const PATHS = ALL.map((f) => f.path);

console.log('=== 结构完整性 ===');

// ⚠️ 这个数字是**刻意钉死的**：加配置字段时必须来这里改一次，
//    强迫你确认「我真的要加」，而不是悄悄多出一堆没人懂的开关。
// 2026-12-08：+6（attention 组：enabled/windowMs/batchMs/batchCount/context/timeoutMs）
// 2026-12-10：+3（snowluma 组：path / autoStart / nodeBin）
t('字段数与预期一致（71 个叶子字段 —— 011 账号级 + 010 persona + 001 cooldownMs + 008 notify + 关注期 6 + snowluma 3 + 长期记忆工具 2）', () => {
  assert.strictEqual(ALL.length, 71);
});

t('**send 组里没有重复定义**（2026-11-24 bug：maxSendPerHour 被覆盖成死配置）', () => {
  const sendKeys = PATHS.filter((p) => p.startsWith('send.')).map((p) => p.split('.')[1]);
  const dup = sendKeys.filter((k, i) => sendKeys.indexOf(k) !== i);
  assert.deepStrictEqual(dup, [], `send 组有重复键：${dup.join(', ')}`);
});

t('send 组恰好 5 个字段（burstMax/minGapMs/maxChars/fallback/quoteMode）', () => {
  const sendKeys = PATHS.filter((p) => p.startsWith('send.')).map((p) => p.split('.')[1]).sort();
  assert.deepStrictEqual(sendKeys, ['burstMax', 'fallback', 'maxChars', 'minGapMs', 'quoteMode']);
});

t('已废弃的 maxSendPerHour 不再出现', () => {
  assert.ok(!PATHS.includes('send.maxSendPerHour'), 'maxSendPerHour 应该已被清理');
});

console.log('\n=== 人话四件套：每个字段都有 ===');

t('**每个字段都有非空说明**', () => {
  const empty = ALL.filter((f) => !f.desc.trim()).map((f) => f.path);
  assert.deepStrictEqual(empty, [], `这些字段没写说明：${empty.join(', ')}`);
});

t('**每个字段的说明都含「推荐：」**', () => {
  const missing = ALL.filter((f) => !f.desc.includes('推荐：')).map((f) => f.path);
  assert.deepStrictEqual(missing, [], `这些字段缺推荐值：${missing.join(', ')}`);
});

t('**每个字段的说明都含「影响：」**', () => {
  const missing = ALL.filter((f) => !f.desc.includes('影响：')).map((f) => f.path);
  assert.deepStrictEqual(missing, [], `这些字段缺影响提示：${missing.join(', ')}`);
});

t('说明是三行式（是什么 / 推荐 / 影响）', () => {
  const bad = ALL.filter((f) => f.desc.split('\n').length < 3).map((f) => f.path);
  assert.deepStrictEqual(bad, [], `这些字段说明不是三行式：${bad.join(', ')}`);
});

t('说明以中文人话为主（不是一堆英文标识符）', () => {
  // 允许以英文术语开头（token / DSH / preset 这些没法翻译），
  // 但整段说明里中文字符必须占一定比例，否则就是「变量名式说明」。
  const bad = ALL.filter((f) => {
    const cjk = (f.desc.match(/[\u4e00-\u9fa5]/g) ?? []).length;
    return cjk < 10;
  }).map((f) => f.path);
  assert.deepStrictEqual(bad, [], `这些说明中文太少（像变量名）：${bad.join(', ')}`);
});

console.log('\n=== 概率类：必须说人话（百分比），不能只给裸小数 ===');

/** min=0 max=1 的 number 视为概率型 */
const RATIOS = ALL.filter(
  (f) => f.schema.type === 'number' && f.meta.min === 0 && f.meta.max === 1,
);

t('识别到概率型字段（应 ≥ 4 个）', () => {
  assert.ok(RATIOS.length >= 4, `只找到 ${RATIOS.length} 个概率字段`);
});

t('**每个概率字段的说明都提到了百分比**', () => {
  const bad = RATIOS.filter((f) => !/%|百分/.test(f.desc)).map((f) => f.path);
  assert.deepStrictEqual(bad, [], `这些概率字段没写百分比：${bad.join(', ')}`);
});

t('概率字段的说明里给了具体推荐数值', () => {
  const bad = RATIOS.filter((f) => !/\d+(\.\d+)?%|\d+\.\d+/.test(f.desc)).map((f) => f.path);
  assert.deepStrictEqual(bad, [], `这些没给推荐数值：${bad.join(', ')}`);
});

console.log('\n=== 危险 / 高影响字段：必须有边界警告 ===');

const NEEDS_WARNING = [
  ['accounts.qq', '账号 QQ'],
  ['accounts.groups', '群白名单（账号级）'],
  ['repeat.rate', '复读频率'],
  ['sticker.visionModel', '视觉模型'],
];

for (const [path, label] of NEEDS_WARNING) {
  t(`${path}（${label}）有 ⚠️ 或明确的边界说明`, () => {
    const f = ALL.find((x) => x.path === path);
    assert.ok(f, `找不到字段 ${path}`);
    const hasWarn = f.desc.includes('⚠️');
    const hasBoundary = /留空|填错|空数组|一个群都不|不会出现|全部拒绝/.test(f.desc);
    assert.ok(hasWarn || hasBoundary, `${path} 缺边界说明：${f.desc.slice(0, 60)}`);
  });
}

console.log('\n=== 默认值合理性 ===');

t('**没有「插件总开关」字段**（2026-11-24 彻底删除，不是隐藏）', () => {
  assert.strictEqual(ALL.find((f) => f.path === 'enabled'), undefined);
});

t('accounts.groups 默认空（这个账号不接管任何群）', () => {
  const f = ALL.find((x) => x.path === 'accounts.groups');
  assert.deepStrictEqual(f.meta.default, []);
});

t('accounts.privateAllow 默认空（私聊全拒）', () => {
  const f = ALL.find((x) => x.path === 'accounts.privateAllow');
  assert.deepStrictEqual(f.meta.default, []);
});

t('**没有全局 runtime 组了**（运行范围全在账号里）', () => {
  assert.strictEqual(ALL.find((f) => f.path.startsWith('runtime.')), undefined);
});

t('repeat.enabled 默认关闭', () => {
  assert.strictEqual(ALL.find((f) => f.path === 'repeat.enabled').meta.default, false);
});

t('sticker.enabled 默认关闭（表情库未建好时不开）', () => {
  assert.strictEqual(ALL.find((f) => f.path === 'sticker.enabled').meta.default, false);
});

t('sticker.visionProvider/Model 默认空（回退聊天模型）', () => {
  assert.strictEqual(ALL.find((f) => f.path === 'sticker.visionProvider').meta.default, '');
  assert.strictEqual(ALL.find((f) => f.path === 'sticker.visionModel').meta.default, '');
});

t('llm.provider/model 默认空（跟 DSH 设置走，不打架）', () => {
  assert.strictEqual(ALL.find((f) => f.path === 'llm.provider').meta.default, '');
  assert.strictEqual(ALL.find((f) => f.path === 'llm.model').meta.default, '');
});

console.log('\n=== volatile 标记（REQ-6：热改即生效）===');

t('顶层 10 个可热改组都标了 volatile', () => {
  const groups = ['accounts', 'wake', 'send', 'llm', 'quick', 'repeat', 'tools',
    'emergency', 'context', 'sticker'];
  for (const g of groups) {
    const s = Config.dict[g];
    assert.strictEqual(s.meta?.volatile, true, `${g} 没标 volatile`);
  }
});

t('server 组**不**标 volatile（改端口必须重启）', () => {
  assert.notStrictEqual(Config.dict.server.meta?.volatile, true);
});

t('volatile 没有嵌套（DSH 硬约束）', () => {
  // 顶层 volatile 组的子字段不能自己也标 volatile
  for (const [k, v] of Object.entries(Config.dict)) {
    if (v.meta?.volatile !== true) continue;
    if (!v.dict) continue;
    for (const [ck, cv] of Object.entries(v.dict)) {
      assert.notStrictEqual(
        cv.meta?.volatile,
        true,
        `${k}.${ck} 在 volatile 组内又标了 volatile（会抛错）`,
      );
    }
  }
});

console.log('\n=== 空字符串默认值的消费方必须做回退 ===');

t('**llm.provider / model 的每处消费都带 `|| undefined`**', () => {
  // 默认值改成 '' 是为了「跟 DSH 设置走」。
  // 但 llm.stream({ provider: '' }) 会找不到 adapter 直接抛错，
  // 所以每一处传给 LLM 的地方都必须把空串转成 undefined。
  const src = fs.readFileSync('index.js', 'utf8');
  const lines = src.split('\n');
  const offenders = [];
  lines.forEach((l, i) => {
    // 只看真正把 provider/model 传给下游的写法（裸传 = 没有 || undefined）
    if (/^\s*(provider|model):\s*config\.llm\?\.(provider|model)\s*,?\s*$/.test(l)) {
      offenders.push(`index.js:${i + 1}: ${l.trim()}`);
    }
  });
  assert.deepStrictEqual(
    offenders,
    [],
    `这些地方把空串直接传下去了（应改成 || undefined）：\n${offenders.join('\n')}`,
  );
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
