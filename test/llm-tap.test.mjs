// llm/stream 旁路捕获器的测试（002 Task 7.1 + 7.2）。
//
// 防的回归：
//   ① **透传时改了 chunk 内容**（会污染模型输出，最严重）
//   ② **记录失败把整个 LLM 调用带崩**（用户看到的是「机器人不回话」）
//   ③ 四档粒度串味（info 档存了正文 → 体积失控；trace 档被截断 → 失去调试价值）
//   ④ 流抛错时没落库（半截记录都没有，排查不到）
//   ⑤ off 档还去包装流（零开销承诺失效）
//
// 跑法：node test/llm-tap.test.mjs
import assert from 'node:assert';
import {
  DEBUG_LEVELS,
  DEBUG_TEXT_LIMIT,
  Cursor,
  redactRequest,
  createAccumulator,
  tapStream,
  buildCallRow,
  buildPayload,
} from '../src/llm-tap.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/** 造一个假的 GenerateOptions */
const mkOptions = (over = {}) => ({
  sessionId: 'qqtest-2751722562-g-914841492',
  provider: 'hongwang',
  model: 'deepseek-flash',
  purpose: 'chat',
  system: '你是一条鱼。'.repeat(20), // 120 字符
  messages: [
    { role: 'user', content: [{ type: 'text', text: 'X'.repeat(1000) }] },
    { role: 'assistant', content: [{ type: 'text', text: '好的' }] },
  ],
  tools: [{ name: 'read' }, { name: 'mcp__memory__recall' }],
  ...over,
});

/** 造一个假流 */
async function* mkStream(chunks) {
  for (const c of chunks) yield c;
}

const TEXT_CHUNKS = [
  { type: 'text-delta', text: '你' },
  { type: 'text-delta', text: '好' },
  { type: 'usage', usage: { inputTokens: 100, outputTokens: 5 } },
  { type: 'finish', reason: { kind: 'stop' } },
];

console.log('=== 四档级别存在 ===');

await t('DEBUG_LEVELS 是 off/info/debug/trace', () => {
  assert.deepStrictEqual(DEBUG_LEVELS, ['off', 'info', 'debug', 'trace']);
});

console.log('\n=== redactRequest：四档差异 ===');

await t('**info 档只记结构，不记任何正文**', () => {
  const r = redactRequest(mkOptions(), 'info');
  assert.deepStrictEqual(r.roles, ['user', 'assistant']);
  assert.deepStrictEqual(r.toolNames, ['read', 'mcp__memory__recall']);
  assert.strictEqual(r.systemPrompt, '', 'info 不该存 system');
  assert.strictEqual(r.messages, '', 'info 不该存 messages');
});

await t('**debug 档 system 存摘要（长度 + 首尾），不是全文**', () => {
  const r = redactRequest(mkOptions(), 'debug');
  assert.ok(r.systemPrompt.startsWith('len=120'), '应该有长度信息，实际：' + r.systemPrompt);
  assert.ok(r.systemPrompt.includes('head='));
  assert.ok(r.systemPrompt.includes('tail='));
  assert.ok(r.systemPrompt.length < 120, '摘要必须比原文短');
});

await t('**debug 档 messages 被截断且标出截断**', () => {
  const r = redactRequest(mkOptions(), 'debug');
  assert.ok(r.messages.includes('[user]'), '要带角色前缀');
  assert.ok(r.messages.includes('truncated'), '截断必须标出来，否则会以为是原文就这点');
  assert.ok(r.messages.length < 1000, '必须比原文短');
});

await t('**trace 档存全文**', () => {
  const r = redactRequest(mkOptions(), 'trace');
  assert.strictEqual(r.systemPrompt, '你是一条鱼。'.repeat(20), 'trace 要原文');
  assert.ok(r.messages.includes('X'.repeat(1000)), 'trace 里正文要完整');
  // trace 存结构化 JSON，便于还原
  const parsed = JSON.parse(r.messages);
  assert.strictEqual(parsed.length, 2);
  assert.strictEqual(parsed[0].role, 'user');
});

await t('短于上限的正文在 debug 档不被加截断标记', () => {
  const r = redactRequest(
    mkOptions({ messages: [{ role: 'user', content: [{ type: 'text', text: '短' }] }] }),
    'debug',
  );
  assert.ok(!r.messages.includes('truncated'));
});

await t('**system 藏在 messages[0] 时要提取出来**（真机发现）', () => {
  // 2026-11-26：DSH 的 systemPrompt.section 机制最终把 system 作为
  // messages[0] 的 role:'system' 消息发出去，options.system 是空串。
  // 只读 options.system 会让调试栏的 system 一栏永远空白。
  const o = {
    system: '',
    messages: [
      { role: 'system', content: [{ type: 'text', text: '你是群成员' }] },
      { role: 'user', content: [{ type: 'text', text: '你好' }] },
    ],
  };
  assert.strictEqual(redactRequest(o, 'trace').systemPrompt, '你是群成员');
  assert.ok(redactRequest(o, 'debug').systemPrompt.startsWith('len=5'), 'debug 档也要能提取（存摘要）');
});

await t('options.system 有值时优先（不被 messages 覆盖）', () => {
  const o = {
    system: '直接给的',
    messages: [{ role: 'system', content: [{ type: 'text', text: '不该用这个' }] }],
  };
  assert.strictEqual(redactRequest(o, 'trace').systemPrompt, '直接给的');
});

await t('messages[0] 不是 system 时 systemPrompt 为空（不误抓）', () => {
  const o = { messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }] };
  assert.strictEqual(redactRequest(o, 'trace').systemPrompt, '');
});
await t('没有 system / tools 时不崩', () => {
  const r = redactRequest({ messages: [] }, 'trace');
  assert.strictEqual(r.systemPrompt, '');
  assert.deepStrictEqual(r.toolNames, []);
});

await t('redactRequest 不修改入参（纯函数）', () => {
  const o = mkOptions();
  const snap = JSON.stringify(o);
  redactRequest(o, 'trace');
  assert.strictEqual(JSON.stringify(o), snap);
});

console.log('\n=== createAccumulator：累加 ===');

await t('累加 text-delta', () => {
  const a = createAccumulator();
  a.push({ type: 'text-delta', text: '你' });
  a.push({ type: 'text-delta', text: '好' });
  assert.strictEqual(a.result().text, '你好');
});

await t('reasoning 与 text 分开记', () => {
  const a = createAccumulator();
  a.push({ type: 'reasoning-delta', text: '想' });
  a.push({ type: 'text-delta', text: '说' });
  const r = a.result();
  assert.strictEqual(r.reasoning, '想');
  assert.strictEqual(r.text, '说');
});

await t('tool-call-delta 按 id 累加参数', () => {
  const a = createAccumulator();
  a.push({ type: 'tool-call-delta', id: 'c1', name: 'read', argumentsDelta: '{"pa' });
  a.push({ type: 'tool-call-delta', id: 'c1', argumentsDelta: 'th":"a"}' });
  const r = a.result();
  assert.strictEqual(r.toolCalls.length, 1);
  assert.strictEqual(r.toolCalls[0].name, 'read');
  assert.strictEqual(r.toolCalls[0].args, '{"path":"a"}');
});

await t('**block-end 的完整块优先级更高**（比拼 delta 可靠）', () => {
  const a = createAccumulator();
  a.push({ type: 'tool-call-delta', id: 'c1', name: 'read', argumentsDelta: '{"bad"' });
  a.push({
    type: 'block-end',
    block: { type: 'tool-call', id: 'c1', name: 'read', arguments: '{"path":"good"}' },
  });
  const r = a.result();
  assert.strictEqual(r.toolCalls[0].args, '{"path":"good"}');
});

await t('多个工具调用各自独立', () => {
  const a = createAccumulator();
  a.push({ type: 'tool-call-delta', id: 'c1', name: 'read', argumentsDelta: '{}' });
  a.push({ type: 'tool-call-delta', id: 'c2', name: 'bash', argumentsDelta: '{}' });
  assert.strictEqual(a.result().toolCalls.length, 2);
});

await t('usage 与 finish 被记下', () => {
  const a = createAccumulator();
  a.push({ type: 'usage', usage: { inputTokens: 10, outputTokens: 3 } });
  a.push({ type: 'finish', reason: { kind: 'tool-calls' } });
  const r = a.result();
  assert.strictEqual(r.usage.inputTokens, 10);
  assert.strictEqual(r.finishReason.kind, 'tool-calls');
});

await t('未知 chunk 类型被忽略（不崩）', () => {
  const a = createAccumulator();
  a.push({ type: 'weird-future-type', x: 1 });
  a.push(null);
  a.push(undefined);
  assert.strictEqual(a.result().text, '');
});

console.log('\n=== tapStream：原样透传（最关键）===');

await t('**chunk 序列完全一致**（一个不少、一个不改、顺序不变）', async () => {
  const acc = createAccumulator();
  const got = [];
  for await (const c of tapStream(mkStream(TEXT_CHUNKS), acc, () => {})) got.push(c);
  assert.deepStrictEqual(got, TEXT_CHUNKS);
});

await t('**原样透传也包括对象引用**（不做深拷贝不该改的）', async () => {
  const chunk = { type: 'text-delta', text: '原样' };
  const acc = createAccumulator();
  const got = [];
  for await (const c of tapStream(mkStream([chunk]), acc, () => {})) got.push(c);
  assert.strictEqual(got[0], chunk, '透传的应该是同一个对象');
});

await t('**记录失败不影响流**（onDone 抛错，流照常走完）', async () => {
  const acc = createAccumulator();
  const got = [];
  const stream = tapStream(mkStream(TEXT_CHUNKS), acc, () => {
    throw new Error('写库炸了');
  });
  // 不应该抛
  for await (const c of stream) got.push(c);
  assert.deepStrictEqual(got, TEXT_CHUNKS, '写库失败不该让模型输出少一段');
});

await t('**流结束时一定回调 onDone**（正常结束）', async () => {
  let got = null;
  const acc = createAccumulator();
  for await (const _ of tapStream(mkStream(TEXT_CHUNKS), acc, (r) => { got = r; })) { /* 消费 */ }
  assert.ok(got, 'onDone 没被调用');
  assert.strictEqual(got.text, '你好');
});

await t('**流抛错时也回调 onDone**（半截记录也要留下，且错误继续上抛）', async () => {
  const acc = createAccumulator();
  let got = null;
  async function* boom() {
    yield { type: 'text-delta', text: '半' };
    throw new Error('模型断流');
  }
  await assert.rejects(async () => {
    for await (const _ of tapStream(boom(), acc, (r) => { got = r; })) { /* 消费 */ }
  }, /模型断流/);
  assert.ok(got, '抛错时也要落一次库，否则排查不到');
  assert.strictEqual(got.text, '半', '已收到的部分要留下');
  assert.ok(got.error, 'error 要记下来');
});

await t('onDone 拿到的结果与累加器一致', async () => {
  const acc = createAccumulator();
  let got = null;
  for await (const _ of tapStream(mkStream(TEXT_CHUNKS), acc, (r) => { got = r; })) { /* 消费 */ }
  assert.deepStrictEqual(got, acc.result());
});

console.log('\n=== buildCallRow / buildPayload ===');

const mkCtx = () => ({
  request: redactRequest(mkOptions(), 'debug'),
  outcome: {
    text: 'Y'.repeat(1000),
    reasoning: '',
    toolCalls: [{ id: 'c1', name: 'read', args: '{"path":"a"}' }],
    usage: { inputTokens: 100, outputTokens: 5 },
    finishReason: { kind: 'stop' },
    error: null,
  },
  level: 'debug',
  options: mkOptions(),
  cursor: { turn: 3, step: 2 },
  startedAt: 1000,
  endedAt: 2500,
});

await t('call row 带齐结构字段', () => {
  const r = buildCallRow(mkCtx());
  assert.strictEqual(r.sessionId, 'qqtest-2751722562-g-914841492');
  assert.strictEqual(r.turn, 3);
  assert.strictEqual(r.step, 2);
  assert.strictEqual(r.provider, 'hongwang');
  assert.strictEqual(r.model, 'deepseek-flash');
  assert.strictEqual(r.finishReason, 'stop');
  assert.strictEqual(r.inputTokens, 100);
  assert.strictEqual(r.durationMs, 1500);
});

await t('roles / toolNames / toolCalls 是 JSON 字符串（DB 存 TEXT）', () => {
  const r = buildCallRow(mkCtx());
  assert.deepStrictEqual(JSON.parse(r.roles), ['user', 'assistant']);
  assert.deepStrictEqual(JSON.parse(r.toolNames), ['read', 'mcp__memory__recall']);
  assert.deepStrictEqual(JSON.parse(r.toolCalls)[0].name, 'read');
});

await t('**debug 档的工具参数被截断**（防止以外也存大块）', () => {
  const ctx = mkCtx();
  ctx.outcome.toolCalls = [{ id: 'c1', name: 'read', args: 'Z'.repeat(2000) }];
  const r = buildCallRow(ctx);
  const args = JSON.parse(r.toolCalls)[0].args;
  assert.ok(args.length < 2000);
  assert.ok(args.includes('truncated'));
});

await t('trace 档的工具参数不截断', () => {
  const ctx = mkCtx();
  ctx.level = 'trace';
  ctx.outcome.toolCalls = [{ id: 'c1', name: 'read', args: 'Z'.repeat(2000) }];
  const r = buildCallRow(ctx);
  assert.strictEqual(JSON.parse(r.toolCalls)[0].args.length, 2000);
});

await t('turn/step 取不到时记 null（不丢整条记录）', () => {
  const ctx = mkCtx();
  ctx.cursor = { turn: null, step: null };
  const r = buildCallRow(ctx);
  assert.strictEqual(r.turn, null);
  assert.strictEqual(r.step, null);
  assert.strictEqual(r.sessionId, 'qqtest-2751722562-g-914841492', '其它字段照样要有');
});

await t('error 被截断到 300 字', () => {
  const ctx = mkCtx();
  ctx.outcome.error = new Error('E'.repeat(1000));
  const r = buildCallRow(ctx);
  assert.ok(r.error.length <= 300);
});

await t('**info 档不写 payload**', () => {
  const ctx = mkCtx();
  ctx.level = 'info';
  assert.strictEqual(buildPayload(ctx), null);
});

await t('debug 档 payload 的 response 被截断', () => {
  const p = buildPayload(mkCtx());
  assert.ok(p, 'debug 档要有 payload');
  assert.ok(p.response.length < 1000);
  assert.ok(p.response.includes('truncated'));
});

await t('trace 档 payload 的 response 是全文', () => {
  const ctx = mkCtx();
  ctx.level = 'trace';
  const p = buildPayload(ctx);
  assert.strictEqual(p.response.length, 1000);
});

console.log('\n=== Cursor ===');

await t('set / get', () => {
  const c = new Cursor();
  c.set('s1', 3, 2);
  assert.deepStrictEqual(c.get('s1'), { turn: 3, step: 2 });
});

await t('未设置的会话返回 null（而不是 0）', () => {
  const c = new Cursor();
  assert.deepStrictEqual(c.get('nope'), { turn: null, step: null });
});

await t('不同会话互不影响', () => {
  const c = new Cursor();
  c.set('s1', 1, 1);
  c.set('s2', 2, 2);
  assert.deepStrictEqual(c.get('s1'), { turn: 1, step: 1 });
  assert.deepStrictEqual(c.get('s2'), { turn: 2, step: 2 });
});

await t('空 sessionId 不写入', () => {
  const c = new Cursor();
  c.set('', 1, 1);
  assert.deepStrictEqual(c.get(''), { turn: null, step: null });
});

await t('clear 删掉', () => {
  const c = new Cursor();
  c.set('s1', 1, 1);
  c.clear('s1');
  assert.deepStrictEqual(c.get('s1'), { turn: null, step: null });
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
