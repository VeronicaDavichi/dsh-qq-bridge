// 004 Phase 2 —— recall 运行时装配的测试。
//
// 防的回归：
//   ① 未覆盖的唤醒原因**默认查** → 将来加一种唤醒原因就悄悄烧 MCP 调用
//   ② 超时/`isError` 被当成功 → 错误文本进 prompt，模型开始编
//   ③ 查询失败抛错 → 整个回合挂掉（记忆是增强，不是必需）
//   ④ 一个库挂了影响另一个库
//   ⑤ 节流失效 → 连发消息时每轮都查
//
// 跑法：node test/recall.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import {
  shouldRecall,
  recallOnce,
  recallAll,
  pickMemoryTools,
  QUERY_TOOL_LEAVES,
  REASON_SWITCH,
  DEFAULT_THROTTLE_MS,
} from '../src/recall.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const ON = { recallOnPrivate: true, recallOnAddress: true, recallOnInitiative: false };

console.log('=== 开关映射表 ===');

await t('**9 个真实唤醒原因都在表里**', () => {
  // 与 wake.js 的 evaluateWake 返回的原因一一对应。
  // ⚠️ 2026-12-08：`poke`（拍一拍）和 `attention`（关注期判出「在说我」）是今天新加的。
  //    它们刚加时**忘了映射**，于是按「未知原因默认不查」处理 —— 拍它一律查不到记忆。
  //    这条测试就是防「加了新唤醒原因却漏了映射」。
  const expected = [
    'private',
    'atMention',
    'nameMention',
    'speaker',
    'question',
    'anyMessage',
    'probability',
    'poke',
    'attention',
  ];
  assert.deepStrictEqual(Object.keys(REASON_SWITCH).sort(), expected.sort());
});

await t('`mustReply` 仍不在表里（这个原因压根不存在）', () => {
  // 2026-12-08 更正：以前这条同时断言 `poke` 不存在，但 poke 现在已经实现了。
  // `mustReply` 至今不存在，继续钉住。
  assert.strictEqual(REASON_SWITCH.mustReply, undefined);
});

await t('**poke / attention 归「被叫到」而不是「我自找话」**', () => {
  // 拍一拍、被判定「在说我」都是冲它来的；归到 recallOnInitiative 会让它们
  // 跟着「主动插话」开关走 —— 那个默认关，等于又不查了。
  assert.strictEqual(REASON_SWITCH.poke, 'recallOnAddress');
  assert.strictEqual(REASON_SWITCH.attention, 'recallOnAddress');
});

console.log('\n=== shouldRecall ===');

await t('私聊 + 开关开 → 查', () => {
  const r = shouldRecall({ reason: 'private', values: ON });
  assert.strictEqual(r.recall, true);
});

await t('被 @ + 开关开 → 查', () => {
  assert.strictEqual(shouldRecall({ reason: 'atMention', values: ON }).recall, true);
  assert.strictEqual(shouldRecall({ reason: 'speaker', values: ON }).recall, true);
  assert.strictEqual(shouldRecall({ reason: 'nameMention', values: ON }).recall, true);
});

await t('**主动插话 + 默认关 → 不查**', () => {
  for (const reason of ['question', 'anyMessage', 'probability']) {
    const r = shouldRecall({ reason, values: ON });
    assert.strictEqual(r.recall, false, reason);
    assert.ok(r.reason.includes('recallOnInitiative'), r.reason);
  }
});

await t('主动插话开关打开 → 查（保存即生效）', () => {
  const v = { ...ON, recallOnInitiative: true };
  for (const reason of ['question', 'anyMessage', 'probability']) {
    assert.strictEqual(shouldRecall({ reason, values: v }).recall, true, reason);
  }
});

await t('**未知唤醒原因 → 默认不查，且日志点名**', () => {
  const r = shouldRecall({ reason: 'someFutureReason', values: ON });
  assert.strictEqual(r.recall, false, '默认就必须沉默 —— 否则将来加原因会悄悄烧调用');
  assert.ok(r.reason.includes('someFutureReason'), r.reason);
});

await t('空原因也默认不查', () => {
  assert.strictEqual(shouldRecall({ reason: '', values: ON }).recall, false);
});

await t('**三个开关全关 → 单独报「都关了」**（排查时能一眼看出）', () => {
  const off = { recallOnPrivate: false, recallOnAddress: false, recallOnInitiative: false };
  const r = shouldRecall({ reason: 'private', values: off });
  assert.strictEqual(r.recall, false);
  assert.ok(r.reason.includes('都关了'), r.reason);
});

await t('**默认值是「查」而不是「不查」**（开关缺省 = 开）', () => {
  // values 里没有这三个字段时不能当成 false —— 老配置没有这些字段
  assert.strictEqual(shouldRecall({ reason: 'private', values: {} }).recall, true);
});

await t('节流：60 秒内不重复查', () => {
  const now = 1_000_000;
  const r = shouldRecall({ reason: 'private', values: ON, lastRecallAt: now - 5000, now });
  assert.strictEqual(r.recall, false);
  assert.ok(r.reason.includes('节流'), r.reason);
});

await t('节流：超过 60 秒可以查', () => {
  const now = 1_000_000;
  assert.strictEqual(shouldRecall({ reason: 'private', values: ON, lastRecallAt: now - DEFAULT_THROTTLE_MS - 1, now }).recall, true);
});

await t('可自定义节流窗口', () => {
  const now = 1_000_000;
  assert.strictEqual(shouldRecall({ reason: 'private', values: ON, lastRecallAt: now - 1000, now, throttleMs: 500 }).recall, true);
});

await t('没查过（lastRecallAt=0）不触发节流', () => {
  assert.strictEqual(shouldRecall({ reason: 'private', values: ON, lastRecallAt: 0 }).recall, true);
});

console.log('\n=== recallOnce：fail-open 与 isError ===');

const okResult = (materials) => ({
  results: [{ result: { content: [{ text: JSON.stringify({ materials, degraded: false }) }] } }],
});

await t('正常返回 → ok + materials + server 名从工具名解析', async () => {
  const r = await recallOnce({
    tool: 'mcp__amarantine__memory_recall',
    query: '报告',
    execute: async () => okResult([{ event_id: 'e1', summary: 'x' }]),
  });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.server, 'amarantine');
  assert.strictEqual(r.materials.length, 1);
});

await t('**`isError: true`（超时的形态）→ ok=false，不当记忆**', async () => {
  const r = await recallOnce({
    tool: 'mcp__amarantine__memory_recall',
    query: '报告',
    execute: async () => ({ results: [{ result: { isError: true, content: [{ text: 'timed out' }] } }] }),
  });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.materials.length, 0);
  assert.ok(r.error, '要有错误原因');
});

await t('**`execute` 抛错 → 不抛出去，返回 ok=false**', async () => {
  const r = await recallOnce({
    tool: 'mcp__amarantine__memory_recall',
    query: '报告',
    execute: async () => { throw new Error('boom'); },
  });
  assert.strictEqual(r.ok, false);
  assert.ok(String(r.error).includes('boom'));
});

await t('**失败时调 faults.report("memory")** —— 008 REQ-3 的产生点', async () => {
  const kinds = [];
  await recallOnce({
    tool: 'mcp__amarantine__memory_recall',
    query: '报告',
    execute: async () => { throw new Error('down'); },
    reportFault: (k) => kinds.push(k),
  });
  assert.deepStrictEqual(kinds, ['memory']);
});

await t('成功时**不**调 report（别把正常当故障）', async () => {
  const kinds = [];
  await recallOnce({
    tool: 'mcp__amarantine__memory_recall',
    query: '报告',
    execute: async () => okResult([]),
    reportFault: (k) => kinds.push(k),
  });
  assert.deepStrictEqual(kinds, []);
});

await t('缺工具名/查询词 → ok=false 且不调用 execute', async () => {
  let called = 0;
  const ex = async () => { called++; return okResult([]); };
  assert.strictEqual((await recallOnce({ tool: '', query: 'x', execute: ex })).ok, false);
  assert.strictEqual((await recallOnce({ tool: 'mcp__a__b', query: '', execute: ex })).ok, false);
  assert.strictEqual(called, 0);
});

await t('传给 execute 的参数是 query + token_budget', async () => {
  let seen = null;
  await recallOnce({
    tool: 'mcp__amarantine__memory_recall',
    query: '柿子',
    tokenBudget: 500,
    execute: async (input) => { seen = input; return okResult([]); },
  });
  const args = JSON.parse(seen.calls[0].arguments);
  assert.deepStrictEqual(args, { query: '柿子', token_budget: 500 });
  assert.ok(seen.signal, '必须带 signal（超时闸）');
  assert.strictEqual(seen.calls[0].name, 'mcp__amarantine__memory_recall');
});

console.log('\n=== recallAll：多库与整体 ===');

const mk = (byTool) => async (input) => {
  const name = input.calls[0].name;
  const fn = byTool[name];
  if (!fn) throw new Error('unknown tool');
  return fn();
};

await t('两个库都成功 → 合并 + 标来源', async () => {
  const r = await recallAll({
    tools: ['mcp__a__memory_recall', 'mcp__b__memory_recall'],
    query: '报告',
    execute: mk({
      'mcp__a__memory_recall': () => okResult([{ event_id: 'e1', summary: '主人要交 Q4 报告' }]),
      'mcp__b__memory_recall': () => okResult([{ event_id: 'e2', summary: '主人养了条蓝色大肥鱼' }]),
    }),
  });
  assert.ok(r.block, '应该有注入块');
  assert.strictEqual(r.items.length, 2);
  assert.ok(r.block.includes('[a]') && r.block.includes('[b]'), '多库时要标来源');
});

await t('**一个库挂了，另一个照常返回**', async () => {
  const r = await recallAll({
    tools: ['mcp__a__memory_recall', 'mcp__b__memory_recall'],
    query: '报告',
    execute: mk({
      'mcp__a__memory_recall': () => { throw new Error('down'); },
      'mcp__b__memory_recall': () => okResult([{ event_id: 'e2', summary: '能用的那条记忆' }]),
    }),
  });
  assert.ok(r.block.includes('能用的那条记忆'));
  assert.strictEqual(r.attempts.length, 2);
  assert.strictEqual(r.attempts.filter((a) => a.ok).length, 1);
});

await t('全失败 → block 为 null（不注入空标题）', async () => {
  const r = await recallAll({
    tools: ['mcp__a__memory_recall'],
    query: '报告',
    execute: async () => { throw new Error('down'); },
  });
  assert.strictEqual(r.block, null);
});

await t('**没有实义实体 → 一次都不调**（这是「装死时不查」的落点）', async () => {
  let called = 0;
  const r = await recallAll({
    tools: ['mcp__a__memory_recall'],
    messages: [{ text: '哈哈哈' }, { text: '嗯嗯' }],
    execute: async () => { called++; return okResult([]); },
  });
  assert.strictEqual(called, 0);
  assert.strictEqual(r.block, null);
});

await t('没有可用库 → 不调，block 为 null', async () => {
  const r = await recallAll({ tools: [], query: '报告', execute: async () => okResult([]) });
  assert.strictEqual(r.block, null);
});

await t('用 messages 自动构造 query（不用调用方传）', async () => {
  const r = await recallAll({
    tools: ['mcp__a__memory_recall'],
    messages: [{ text: '那个报告交了吗' }],
    execute: async () => okResult([{ event_id: 'e1', summary: '主人要交报告' }]),
  });
  assert.ok(r.query.includes('报告'), String(r.query));
  assert.ok(r.block.includes('主人要交报告'));
});

await t('**单库时不标来源**（省字符，也没必要）', async () => {
  const r = await recallAll({
    tools: ['mcp__a__memory_recall'],
    query: '报告',
    execute: async () => okResult([{ event_id: 'e1', summary: '主人要交 Q4 报告' }]),
  });
  assert.ok(!r.block.includes('[a]'), r.block);
});

console.log('\n=== 挑记忆工具（白名单，防「查」变「删」）===');

await t('认出 amarantine 的 memory_recall', () => {
  assert.deepStrictEqual(pickMemoryTools(['mcp__amarantine__memory_recall']), ['mcp__amarantine__memory_recall']);
});

await t('认出 memory 知识图谱的 search_nodes / open_nodes', () => {
  const names = ['mcp__memory__search_nodes', 'mcp__memory__open_nodes'];
  assert.deepStrictEqual(pickMemoryTools(names), names);
});

await t('**写/删工具绝不能被当成查询**（最糟的 bug 形态）', () => {
  const dangerous = [
    'mcp__amarantine__memory_remember',
    'mcp__amarantine__memory_forget',
    'mcp__memory__create_entities',
    'mcp__memory__delete_entities',
    'mcp__memory__add_observations',
    'mcp__snowluma__send_group_message',
  ];
  assert.deepStrictEqual(pickMemoryTools(dangerous), [], '写/删/发消息的工具一个都不能被选中');
});

await t('模糊名也不算（叶子必须精确在白名单里）', () => {
  assert.deepStrictEqual(pickMemoryTools([
    'mcp__x__memory_recall_v2',
    'mcp__x__recall',
    'mcp__x__search',
  ]), []);
});

await t('**两段式 / 无 mcp__ 前缀的名字不算**（三段式才算）', () => {
  // ⚠️ 注意：`mcp__onlyone__memory_recall` 是**合法**三段式（server=onlyone），
  //    应该被选中 —— 第一版我把它写进「不算」的期望里，测试假红。
  assert.deepStrictEqual(pickMemoryTools(['memory_recall', 'read']), []);
  assert.deepStrictEqual(pickMemoryTools(['mcp__onlyone__memory_recall']), ['mcp__onlyone__memory_recall']);
});

await t('多库都认出，去重保序', () => {
  const names = [
    'mcp__amarantine__memory_recall',
    'mcp__other__memory_recall',
    'mcp__amarantine__memory_recall', // 重复
  ];
  assert.deepStrictEqual(pickMemoryTools(names), [
    'mcp__amarantine__memory_recall',
    'mcp__other__memory_recall',
  ]);
});

await t('空 / 坏输入不崩', () => {
  assert.deepStrictEqual(pickMemoryTools([]), []);
  assert.deepStrictEqual(pickMemoryTools(null), []);
  assert.deepStrictEqual(pickMemoryTools([null, undefined, 42]), []);
});

await t('白名单恰好是那三个（不多不少）', () => {
  assert.deepStrictEqual([...QUERY_TOOL_LEAVES].sort(), ['memory_recall', 'open_nodes', 'search_nodes']);
});

console.log('\n=== 结构断言：记忆绝不碰发送路径 ===');

await t('**index.js 的 recall 段落里没有 sendText / sendImage**', () => {
  // 这条挡的是「记忆被当消息发出去」这种灾难：群友会看到「【相关记忆】主人讨厌柿子」。
  // 003 的硬约束测试同样思路（AC4：prompt 里不许出现表情数据）。
  const src = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  const start = src.indexOf('── 004：替模型去查长期记忆');
  const end = src.indexOf('── 012：睡醒后补一段');
  assert.ok(start > 0 && end > start, '找不到 recall 段落');
  const seg = src.slice(start, end);
  // ⚠️ 先剔掉注释行 —— 我的注释里写着「不碰 sendText」，
  //    不剔的话这条会**误报**（第一版就撞了）。
  const code = seg
    .split(/\r?\n/)
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');
  assert.ok(!/sendText|sendImage|sendPrivate|send_group_msg/.test(code), 'recall 段落（去掉注释后）里出现了发送调用');
  assert.ok(seg.includes('injectHiddenContext'), '必须走隐藏层注入');
});

await t('**index.js 的 recall 段落有 fail-open 的 try/catch**', () => {
  const src = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  const start = src.indexOf('── 004：替模型去查长期记忆');
  const end = src.indexOf('── 012：睡醒后补一段');
  const seg = src.slice(start, end);
  assert.ok(/try \{/.test(seg) && /catch \(e\)/.test(seg), '缺 try/catch，记忆失败会挂掉整轮');
});

await t('**首轮（layered=false）明确跳过，不降级到可见层**', () => {
  const src = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  const start = src.indexOf('── 004：替模型去查长期记忆');
  const end = src.indexOf('── 012：睡醒后补一段');
  const seg = src.slice(start, end);
  assert.ok(/!layered/.test(seg), '没有判断 layered');
  assert.ok(/不降级到可见层/.test(seg), '没有写明不降级的注释');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
