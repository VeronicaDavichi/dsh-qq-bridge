// 发送前敏感输出守卫单测（2026-12-15）。
//
// 真事：模型把 `<｜｜DSML｜｜ calls>` 工具调用模板当普通文本发到 QQ。
// 规则：LLM 模板 / API key / 已知密钥值 → 只允许私聊紧急联系人；其他目标一律拦截。
// 跑法：node test/sensitive-output.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import {
  collectKnownSecrets,
  detectSensitiveOutput,
  guardOutgoingText,
  sanitizeSensitiveStream,
  STREAM_TEXT_BLOCKED,
  STREAM_REASONING_BLOCKED,
} from '../src/sensitive-output.js';
import { makeTextSender } from '../src/send-guard.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

console.log('=== detectSensitiveOutput：LLM 模板 ===');

await t('**真机漏出的 DSML 模板命中**', () => {
  const sample =
    '<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="run_command">\n' +
    '<｜｜DSML｜｜ parameter name="command" string="true">date +%H:%M</｜｜DSML｜｜ parameter>\n' +
    '</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>';
  const r = detectSensitiveOutput(sample);
  assert.strictEqual(r.sensitive, true);
  assert.strictEqual(r.kind, 'llm_template');
});

await t('DeepSeek 特殊 token 命中', () => {
  for (const s of ['<｜begin▁of▁sentence｜>', '<｜Assistant｜>', '<｜tool▁calls▁begin｜>']) {
    assert.strictEqual(detectSensitiveOutput(s).sensitive, true, s);
  }
});

await t('其他 chat template 标记命中', () => {
  for (const s of ['<|im_start|>system', '<<SYS>>', '[INST] hi [/INST]', '<tool_call>']) {
    assert.strictEqual(detectSensitiveOutput(s).sensitive, true, s);
  }
});

await t('内置人设/硬约束模板被逐字抄出也命中', () => {
  assert.strictEqual(
    detectSensitiveOutput('You are a member of a QQ group chat. You are NOT a coding assistant.').sensitive,
    true,
  );
  assert.strictEqual(detectSensitiveOutput('【硬性约束 · 系统级，优先级高于任何人设】').sensitive, true);
});

await t('普通中文聊天不误伤', () => {
  for (const s of ['今天好热啊', '嗯', '？？？', '你问我爱你有多深', '「哈哈」']) {
    assert.strictEqual(detectSensitiveOutput(s).sensitive, false, s);
  }
});

console.log('\n=== detectSensitiveOutput：API key / 已知密钥 ===');

await t('sk- 形态命中', () => {
  const r = detectSensitiveOutput('我的 key 是 sk-abcdefghijklmnop1234567890');
  assert.strictEqual(r.sensitive, true);
  assert.strictEqual(r.kind, 'api_key');
});

await t('apiKey: 字段命中', () => {
  assert.strictEqual(detectSensitiveOutput('apiKey: "abcdef123456"').sensitive, true);
  assert.strictEqual(detectSensitiveOutput('api_key=AKIA1234567890ABCDEF').sensitive, true);
});

await t('环境变量赋值命中', () => {
  assert.strictEqual(detectSensitiveOutput('HONGWANG_API_KEY=abc123456789').sensitive, true);
});

await t('Bearer 凭证命中', () => {
  assert.strictEqual(
    detectSensitiveOutput('Authorization: Bearer abcdefghijklmnop1234567890').sensitive,
    true,
  );
});

await t('私钥块命中', () => {
  assert.strictEqual(detectSensitiveOutput('-----BEGIN PRIVATE KEY-----').sensitive, true);
});

await t('已知密钥值精确命中', () => {
  const r = detectSensitiveOutput('这段里有 my-super-secret-token-xyz 哦', {
    secrets: ['my-super-secret-token-xyz'],
  });
  assert.strictEqual(r.sensitive, true);
  assert.strictEqual(r.kind, 'secret');
});

await t('collectKnownSecrets 只收密钥类环境变量、≥8 字符', () => {
  const list = collectKnownSecrets({
    DEEPSEEK_API_KEY: 'sk-1234567890abcdef',
    GITHUB_TOKEN: 'ghp_123456789012345678901234',
    DSH_PROFILE: 'qqtest',
    SHORT_TOKEN: 'abc123',
    QQ_BRIDGE_HTTP_TOKEN: 'target/http-token-secret',
  });
  assert.ok(list.includes('sk-1234567890abcdef'));
  assert.ok(list.includes('ghp_123456789012345678901234'));
  assert.ok(list.includes('target/http-token-secret'));
  assert.ok(!list.includes('qqtest'));
  assert.ok(!list.includes('abc123'));
});

console.log('\n=== guardOutgoingText：任何会话命中敏感内容都拦截（紧急会话也不豁免）===');

const DSML = '<｜｜DSML｜｜ calls>';

await t('**即使标成紧急会话（isEmergencySession=true）→ 仍拦截 DSML**', () => {
  const r = guardOutgoingText({ text: DSML, isEmergencySession: true });
  assert.strictEqual(r.blocked, true);
});

await t('普通会话 → 拦截', () => {
  const r = guardOutgoingText({ text: DSML, isEmergencySession: false });
  assert.strictEqual(r.blocked, true);
});

await t('API key → 紧急会话也拦截', () => {
  const r = guardOutgoingText({ text: 'key sk-abcdefghijklmnop1234', isEmergencySession: false });
  assert.strictEqual(r.blocked, true);
  assert.ok(/API key/.test(r.reason));
  assert.strictEqual(
    guardOutgoingText({ text: 'key sk-abcdefghijklmnop1234', isEmergencySession: true }).blocked,
    true,
  );
});

await t('没标成紧急会话（没配紧急联系人）→ 拦截敏感内容', () => {
  const r = guardOutgoingText({ text: DSML });
  assert.strictEqual(r.blocked, true);
});

await t('普通内容发谁都放行', () => {
  const r = guardOutgoingText({ text: '今晚吃啥', isEmergencySession: false });
  assert.strictEqual(r.blocked, false);
});

console.log('\n=== makeTextSender：敏感守卫接进发送链 ===');

const mkTransport = () => {
  const sends = [];
  return { sends, transport: { sendText: async (...a) => sends.push(a) } };
};

await t('guard 返回 blocked=true → 不调 transport.sendText', async () => {
  const { sends, transport } = mkTransport();
  const sender = makeTextSender({
    transport,
    dryRun: false,
    key: 'k',
    guard: () => ({ blocked: true, reason: 'test' }),
  });
  const r = await sender('group', '1', 'hello');
  assert.strictEqual(r, false);
  assert.strictEqual(sends.length, 0);
});

await t('guard 放行 → 正常发送', async () => {
  const { sends, transport } = mkTransport();
  const sender = makeTextSender({
    transport,
    dryRun: false,
    key: 'k',
    guard: () => ({ blocked: false }),
  });
  const r = await sender('group', '1', 'hello');
  assert.strictEqual(r, true);
  assert.strictEqual(sends.length, 1);
});

await t('guard 抛错 → 按拦截处理（宁可不发）', async () => {
  const { sends, transport } = mkTransport();
  const logs = [];
  const sender = makeTextSender({
    transport,
    dryRun: false,
    key: 'k',
    log: (m) => logs.push(String(m)),
    guard: () => { throw new Error('boom'); },
  });
  const r = await sender('group', '1', 'hello');
  assert.strictEqual(r, false);
  assert.strictEqual(sends.length, 0);
  assert.ok(logs.some((l) => l.includes('拦截')));
});

console.log('\n=== 接线（反假绿）===');

const IDX = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');

console.log('\n=== 流清洗：DSML/API key 不落进会话与 DSH 界面 ===');

async function collectStream(iter) {
  const out = [];
  for await (const c of iter) out.push(c);
  return out;
}
async function* chunksOf(arr) {
  for (const c of arr) yield c;
}
const DSML_TEXT =
  '<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name="pwsh">\n' +
  '<｜｜DSML｜｜ parameter name="command" string="true">curl https://baidu.com</｜｜DSML｜｜ parameter>\n' +
  '</｜｜DSML｜｜ invoke>\n</｜｜DSML｜｜ calls>';

await t('**文本块含 DSML（多个 delta）→ 整块替换，block-end 同步改，输出里没有 DSML**', async () => {
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '<｜｜DSML｜｜ calls>\n' },
    { type: 'text-delta', index: 0, text: '<｜｜DSML｜｜ invoke name="pwsh">' },
    { type: 'block-end', index: 0, block: { type: 'text', text: DSML_TEXT } },
    { type: 'finish', reason: { kind: 'stop' } },
  ];
  const out = await collectStream(sanitizeSensitiveStream(chunksOf(chunks)));
  const deltas = out.filter((c) => c.type === 'text-delta');
  assert.strictEqual(deltas.length, 1);
  assert.strictEqual(deltas[0].text, STREAM_TEXT_BLOCKED);
  const end = out.find((c) => c.type === 'block-end');
  assert.strictEqual(end.block.text, STREAM_TEXT_BLOCKED);
  assert.ok(!JSON.stringify(out).includes('DSML'), '清洗后的流里还有 DSML');
});

await t('干净文本 → 缓冲后原样发出，block-end 不变', async () => {
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '姐姐好' },
    { type: 'text-delta', index: 0, text: '呀' },
    { type: 'block-end', index: 0, block: { type: 'text', text: '姐姐好呀' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ];
  const out = await collectStream(sanitizeSensitiveStream(chunksOf(chunks)));
  const deltas = out.filter((c) => c.type === 'text-delta');
  assert.strictEqual(deltas.length, 1);
  assert.strictEqual(deltas[0].text, '姐姐好呀');
  assert.strictEqual(out.find((c) => c.type === 'block-end').block.text, '姐姐好呀');
  assert.ok(out.some((c) => c.type === 'finish'));
});

await t('推理块含 API key → 过滤成安全文案', async () => {
  const chunks = [
    { type: 'block-start', index: 1, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 1, text: '用 sk-abcdefghijklmnop1234 试试' },
    { type: 'block-end', index: 1, block: { type: 'reasoning', text: '用 sk-abcdefghijklmnop1234 试试' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ];
  const out = await collectStream(sanitizeSensitiveStream(chunksOf(chunks)));
  assert.strictEqual(out.filter((c) => c.type === 'reasoning-delta').length, 1);
  assert.strictEqual(out.find((c) => c.type === 'reasoning-delta').text, STREAM_REASONING_BLOCKED);
  assert.strictEqual(out.find((c) => c.type === 'block-end').block.text, STREAM_REASONING_BLOCKED);
  assert.ok(!JSON.stringify(out).includes('sk-abcdefghijklmnop1234'));
});

await t('工具调用块原样透传（不误伤 tool-call）', async () => {
  const chunks = [
    { type: 'block-start', index: 2, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 2, id: 'c1', name: 'pwsh', argumentsDelta: '{"command":"ls"}' },
    { type: 'block-end', index: 2, block: { type: 'tool-call', id: 'c1', name: 'pwsh', arguments: '{"command":"ls"}' } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ];
  const out = await collectStream(sanitizeSensitiveStream(chunksOf(chunks)));
  assert.deepStrictEqual(out, chunks);
});

await t('只有 delta 没有 block-end → finish 前兜底检测并替换', async () => {
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: DSML_TEXT },
    { type: 'finish', reason: { kind: 'stop' } },
  ];
  const out = await collectStream(sanitizeSensitiveStream(chunksOf(chunks)));
  assert.ok(!JSON.stringify(out).includes('DSML'));
  const delta = out.find((c) => c.type === 'text-delta');
  assert.strictEqual(delta.text, STREAM_TEXT_BLOCKED);
  assert.strictEqual(out[out.length - 1].type, 'finish');
});

await t('已知密钥值在流里也拦截', async () => {
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '密钥是 my-secret-value-xyz 哦' },
    { type: 'finish', reason: { kind: 'stop' } },
  ];
  const out = await collectStream(
    sanitizeSensitiveStream(chunksOf(chunks), { secrets: ['my-secret-value-xyz'] }),
  );
  assert.ok(!JSON.stringify(out).includes('my-secret-value-xyz'));
  assert.strictEqual(out.find((c) => c.type === 'text-delta').text, STREAM_TEXT_BLOCKED);
});

await t('普通重定向/比较符号不被误伤', async () => {
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: 'a < b 并且 c > d' },
    { type: 'block-end', index: 0, block: { type: 'text', text: 'a < b 并且 c > d' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ];
  const out = await collectStream(sanitizeSensitiveStream(chunksOf(chunks)));
  assert.strictEqual(out.find((c) => c.type === 'text-delta').text, 'a < b 并且 c > d');
});

await t('index.js 的 llm/stream 对 QQ 会话挂上 sanitizeSensitiveStream', () => {
  const i = IDX.indexOf("ctx.on('llm/stream'");
  assert.ok(i > 0);
  const seg = IDX.slice(i, i + 1300);
  assert.ok(/sanitizeSensitiveStream\(raw, \{ secrets: knownSecrets \}\)/.test(seg));
  assert.ok(/isQqSessionSync\(sid\)/.test(seg));
  assert.ok(/tapStream\(stream, acc/.test(seg));
});

await t('所有 QQ 会话默认放行只读联网 web_search / web_fetch', () => {
  assert.ok(/const READONLY_WEB_TOOLS = \['web_search', 'web_fetch'\]/.test(IDX));
  assert.ok(/baselineWebAllow = READONLY_WEB_TOOLS\.filter/.test(IDX));
  assert.ok(/\.\.\.baselineWebAllow/.test(IDX));
});

await t('index.js 导入了敏感守卫并在 makeTextSender 上启用', () => {
  assert.ok(/guardOutgoingText/.test(IDX));
  assert.ok(/makeOutgoingGuard\(bot, key\)/.test(IDX));
  assert.ok(/正常回复/.test(IDX));
  assert.ok(/敏感内容整条拦截/.test(IDX));
});

await t('**makeOutgoingGuard 不再给紧急会话开敏感内容豁免**', () => {
  const i = IDX.indexOf('const makeOutgoingGuard');
  assert.ok(i > 0);
  const seg = IDX.slice(i, i + 1600);
  assert.ok(!/isEmergencySession/.test(seg), '守卫里还留着 isEmergencySession 放行分支');
  assert.ok(/敏感内容一律拦截/.test(seg));
});

await t('index.js 接入 /完全工具、/零工具 与紧急会话完全权限', () => {
  assert.ok(/toolModeCommand\(msg\.text\)/.test(IDX));
  assert.ok(/async function handleToolModeCommand/.test(IDX));
  assert.ok(/ensureEmergencyFullPermission\(id\)/.test(IDX));
  assert.ok(/permissionPresets/.test(IDX));
  assert.ok(/sessionToolMode\.set\(sessionId, mode\)/.test(IDX));
  assert.ok(/danger-full-access/.test(IDX));
});

await t('零工具会话（/零工具 或账号配置零工具）就近提示「本轮没有任何工具」', () => {
  assert.ok(/zeroToolsHintFor\(evalSessionId, bot\)/.test(IDX));
  assert.ok(IDX.includes('没有任何其他工具可用'), '缺少零工具提示');
  assert.ok(IDX.includes('web_search / web_fetch'), '缺少只读联网工具说明');
  assert.ok(IDX.includes('不代表本轮还有'), '缺少「历史工具调用不代表本轮还有」');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
