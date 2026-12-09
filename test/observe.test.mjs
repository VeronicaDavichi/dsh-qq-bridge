// 观察模式（只看不回复 + 攒批写记忆）—— 2026-12-09 主人需求。
//
// ## 需求原话
//
// > 「加一个群级配置，只看消息不回复，看完的消息自己决定要不要存进记忆库」
//
// 追问后拍板：
// - **半小时一次**，但要**看打包消息**
// - 纯静默：不回话 / 不发表情 / 不复读 / 不回顾
// - 用当前记忆库（会混入个人记忆，主人接受）
//
// ## 这组测试钉什么
//
// - 触发条件（到点 / 缓冲满 / 没消息 / 没到点）
// - 打包文本：**保留最新的**（最近的更重要）
// - 解析默认不记（NONE、太短、重复都丢掉）
// - 接线：主流程真的在唤醒前就 return、定时器存在、写记忆有退路
//
// 跑法：node test/observe.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import {
  shouldFlushObserve,
  buildObserveDigest,
  parseObserveItems,
  pickMemoryWriteTools,
  OBSERVE_SYSTEM,
  DEFAULT_EVERY_MS,
  DEFAULT_MAX_MESSAGES,
} from '../src/observe.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

console.log('=== 默认值 ===');

t('判定间隔默认 30 分钟', () => {
  assert.strictEqual(DEFAULT_EVERY_MS, 30 * 60 * 1000);
});

t('缓冲上限默认 200 条', () => {
  assert.strictEqual(DEFAULT_MAX_MESSAGES, 200);
});

console.log('\n=== 什么时候打包 ===');

const NOW = 1_800_000_000_000;
const H = 30 * 60 * 1000;
const base = { now: NOW, lastFlushAt: NOW - H, pendingCount: 10, everyMs: H, maxMessages: 200 };

t('没有新消息 ⇒ 不判', () => {
  assert.strictEqual(shouldFlushObserve({ ...base, pendingCount: 0 }).reason, 'nothing-new');
});

t('**到半小时 ⇒ 判（interval）**', () => {
  assert.deepStrictEqual(shouldFlushObserve(base), { flush: true, reason: 'interval' });
});

t('没到点 ⇒ 等', () => {
  assert.strictEqual(shouldFlushObserve({ ...base, lastFlushAt: NOW - 1000 }).reason, 'waiting');
});

t('**缓冲攒满 ⇒ 提前判（不能等半小时把中介挤掉）**', () => {
  assert.deepStrictEqual(
    shouldFlushObserve({ ...base, lastFlushAt: NOW - 1000, pendingCount: 200 }),
    { flush: true, reason: 'full' },
  );
});

t('**`lastFlushAt=0`（从没判过）也会立刻判 —— 所以调用方必须先起钟**', () => {
  // 这是 2026-12-09 实测到的 bug：初值 0 ⇒ now-0 极大 ⇒ 第一条消息立刻打包。
  // 纯函数这边保留原语义（0 = 很久以前），由 index.js 在首次 push 时把钟起上。
  assert.strictEqual(shouldFlushObserve({ ...base, lastFlushAt: 0, pendingCount: 1 }).flush, true);
  // 并且 index.js 里确实有「起钟」那一行
  const SRC0 = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  assert.ok(/if \(!st\.lastObserveFlushAt\) st\.lastObserveFlushAt = Date\.now\(\)/.test(SRC0), 'index.js 没有起钟');
});

t('正好卡在边界上也触发（>=）', () => {
  assert.strictEqual(shouldFlushObserve({ ...base, lastFlushAt: NOW - H, pendingCount: 1 }).judge ?? shouldFlushObserve({ ...base, lastFlushAt: NOW - H, pendingCount: 1 }).flush, true);
  assert.strictEqual(shouldFlushObserve({ ...base, lastFlushAt: NOW - 1000, pendingCount: 200 }).flush, true);
});

console.log('\n=== 打包文本 ===');

t('拼成「名字(号): 内容」', () => {
  const out = buildObserveDigest([
    { name: '甲', id: '1', text: '在吗' },
    { name: '乙', id: '2', text: '在' },
  ]);
  assert.ok(out.includes('甲(1): 在吗'));
  assert.ok(out.includes('乙(2): 在'));
});

t('**超出字数时保留最新的**（近期更重要）', () => {
  const many = Array.from({ length: 200 }, (_, i) => ({ name: 'u', id: String(i), text: `第${i}条` }));
  const out = buildObserveDigest(many, { maxChars: 300 });
  assert.ok(out.includes('第199条'), '最新的被丢了');
  assert.ok(!out.includes('第0条'), '最早的应该被截掉');
});

t('空文本的消息不计入（避免「名字(号): 」空行）', () => {
  const out = buildObserveDigest([{ name: '甲', id: '1', text: '' }, { name: '乙', id: '2', text: '有内容' }]);
  assert.ok(!out.includes('甲(1)'));
  assert.ok(out.includes('乙(2)'));
});

t('空数组返回空串', () => {
  assert.strictEqual(buildObserveDigest([]), '');
});

console.log('\n=== 解析：默认不记 ===');

t('`NONE` ⇒ 空（没什么值得记的）', () => {
  assert.deepStrictEqual(parseObserveItems('NONE'), []);
  assert.deepStrictEqual(parseObserveItems('none'), []);
});

t('正常的 `- ` 行被收下', () => {
  assert.deepStrictEqual(parseObserveItems('- 小张在上海做后端\n- 他们管周三叫摸鱼日'), [
    '小张在上海做后端',
    '他们管周三叫摸鱼日',
  ]);
});

t('数字列表 / 星号也认（模型偶尔不听话）', () => {
  assert.deepStrictEqual(parseObserveItems('1. 小张在上海做后端'), ['小张在上海做后端']);
  assert.deepStrictEqual(parseObserveItems('* 小张在上海做后端'), ['小张在上海做后端']);
});

t('**太短的丢掉**（「好」「是的」这种不是事实）', () => {
  assert.deepStrictEqual(parseObserveItems('- 好'), []);
  assert.deepStrictEqual(parseObserveItems('- 是的呀'), []);
});

t('超长的丢掉（一行 40 字的要求，200 字肯定是跑偏）', () => {
  assert.deepStrictEqual(parseObserveItems(`- ${'x'.repeat(200)}`), []);
});

t('重复的只留一条', () => {
  const out = parseObserveItems('- 小张在上海做后端\n- 小张在上海做后端');
  assert.strictEqual(out.length, 1);
});

t('最多 5 条（别一口气写 50 条）', () => {
  const many = Array.from({ length: 20 }, (_, i) => `- 这是第${i}条足够长的记忆条目`).join('\n');
  assert.ok(parseObserveItems(many).length <= 5);
});

t('不认的行（散文、空行、客套）全部丢掉', () => {
  assert.deepStrictEqual(parseObserveItems('好的我明白了\n\n这些消息都很平常。'), []);
});

t('空输入 / null 不崩', () => {
  assert.deepStrictEqual(parseObserveItems(''), []);
  assert.deepStrictEqual(parseObserveItems(null), []);
});

console.log('\n=== 写记忆的工具 ===');

t('只挑 memory_remember，不挑 recall', () => {
  assert.deepStrictEqual(
    pickMemoryWriteTools([
      'mcp__amarantine__memory_remember',
      'mcp__amarantine__memory_recall',
      'mcp__amarantine__memory_whoami',
    ]),
    ['mcp__amarantine__memory_remember'],
  );
});

t('非三段式名字不认', () => {
  assert.deepStrictEqual(pickMemoryWriteTools(['memory_remember', 'read_mcp_resource']), []);
});

console.log('\n=== 提示词口径 ===');

t('**明确要求「没什么值得记的就输出 NONE」**', () => {
  assert.ok(/NONE/.test(OBSERVE_SYSTEM), '没有 NONE 出口 —— 模型会凑数');
});

t('明确说了不要记情绪 / 寒暄 / 隐私', () => {
  assert.ok(/情绪/.test(OBSERVE_SYSTEM));
  assert.ok(/寒暄/.test(OBSERVE_SYSTEM));
  assert.ok(/隐私/.test(OBSERVE_SYSTEM));
});

t('限制条数与长度（成本可控）', () => {
  assert.ok(/最多 5 条/.test(OBSERVE_SYSTEM));
  assert.ok(/40 字/.test(OBSERVE_SYSTEM));
});

console.log('\n=== 接线 ===');

const SRC = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const CFG = fs.readFileSync(new URL('../src/session-config.js', import.meta.url), 'utf8');

t('**会话配置里有 observeOnly 字段**', () => {
  assert.ok(/observeOnly: F\(/.test(CFG), '没有 observeOnly 字段');
  assert.ok(/observeEveryMs: F\(/.test(CFG));
  assert.ok(/observeMaxMessages: F\(/.test(CFG));
  assert.ok(/observeStoreMemory: F\(/.test(CFG));
});

t('「观察」组名在 FIELD_GROUPS 里', () => {
  assert.ok(/'观察'/.test(CFG), '组名没登记 —— 表单不会画出来');
});

t('**主流程在唤醒判定前就 return**（不能白跑快路径 + LLM）', () => {
  const iObs = SRC.indexOf('observePush(key, st, msg, effWake.values)');
  const iWake = SRC.indexOf('let reason = evaluateWake(');
  assert.ok(iObs > 0, '找不到观察分支');
  assert.ok(iWake > 0, '找不到唤醒判定');
  assert.ok(iObs < iWake, '观察分支放在唤醒之后了 —— 会先跑一遍快路径和 LLM');
});

t('**有定时器**（否则群里安静就永远到不了半小时那个点）', () => {
  assert.ok(/observeTimers\.set\(/.test(SRC), '没挂定时器');
  assert.ok(/const observeTimers = new Map\(\)/.test(SRC));
});

t('**写记忆有「按配置推导」的退路**（观察模式从不建 agent，学不到工具名）', () => {
  const i = SRC.indexOf('let writeTools = pickMemoryWriteTools(lastKnownToolNames);');
  assert.ok(i > 0, '没有挑工具的代码');
  const seg = SRC.slice(i, i + 600);
  assert.ok(/mcpServersOf\(/.test(seg), '没有按配置推导的退路');
});

t('写记忆真的调了 ctx.tools.execute', () => {
  assert.ok(/await ctx\.tools\.execute\(\{/.test(SRC));
  assert.ok(/name: tool/.test(SRC));
});

console.log('\n=== 反假绿 ===');

t('提示词不是空的（否则上面正则可能匹配空气）', () => {
  assert.ok(OBSERVE_SYSTEM.length > 200);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
