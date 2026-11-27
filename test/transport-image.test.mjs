// transport.sendImage 的测试（001 Task 2.8 的发送层）。
//
// 为什么要单独测：纯函数挑对了图，**消息段拼错**一样发不出去 ——
// 而这类错误只有真机才能发现，成本高。这里用假 `_call` 把「发出去的 payload」
// 原样抓下来断言。
//
// 跑法：node test/transport-image.test.mjs
import assert from 'node:assert';
import { SnowLumaTransport } from '../src/transport/snowluma.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/** 造一个只替换 _call 的 transport，把调用参数记下来 */
function mk() {
  const calls = [];
  const tr = new SnowLumaTransport({ httpUrl: 'http://x', wsUrl: 'ws://x' }, () => {});
  tr._httpToken = async () => 'tk';
  tr._call = async (action, params) => {
    calls.push({ action, params });
    return { status: 'ok', retcode: 0, data: { message_id: 1 } };
  };
  return { tr, calls };
}

const URL_OK = 'https://p.qpic.cn/qq_expression/abc/0';

console.log('=== 消息段形状（发不出去多半是这里错了）===');

await t('群聊：action=send_group_msg，group_id 是数字', async () => {
  const { tr, calls } = mk();
  await tr.sendImage('group', '914841492', URL_OK);
  assert.strictEqual(calls[0].action, 'send_group_msg');
  assert.strictEqual(calls[0].params.group_id, 914841492);
  assert.strictEqual(typeof calls[0].params.group_id, 'number');
});

await t('私聊：action=send_private_msg，user_id 是数字', async () => {
  const { tr, calls } = mk();
  await tr.sendImage('private', '505456846', URL_OK);
  assert.strictEqual(calls[0].action, 'send_private_msg');
  assert.strictEqual(calls[0].params.user_id, 505456846);
});

await t('**message 是一个 image 段，file 就是那个 url**', async () => {
  const { tr, calls } = mk();
  await tr.sendImage('group', 1, URL_OK);
  const msg = calls[0].params.message;
  assert.ok(Array.isArray(msg), 'message 必须是段数组（OneBot v11）');
  assert.strictEqual(msg.length, 1, '只有图，不夹文字');
  assert.strictEqual(msg[0].type, 'image');
  assert.strictEqual(msg[0].data.file, URL_OK);
});

await t('带 summary → 写进 data.summary（图片下方小字）', async () => {
  const { tr, calls } = mk();
  await tr.sendImage('group', 1, URL_OK, { summary: '乐' });
  assert.strictEqual(calls[0].params.message[0].data.summary, '乐');
});

await t('不带 summary → data 里就没有这个键（别塞空串）', async () => {
  const { tr, calls } = mk();
  await tr.sendImage('group', 1, URL_OK);
  assert.ok(!('summary' in calls[0].params.message[0].data));
});

await t('summary 过长会被截断（QQ 侧有长度限制）', async () => {
  const { tr, calls } = mk();
  await tr.sendImage('group', 1, URL_OK, { summary: 'x'.repeat(100) });
  assert.ok(calls[0].params.message[0].data.summary.length <= 30);
});

console.log('\n=== url 合法性（本地路径必须当场拒绝）===');

await t('**file:// 抛错**（OneBot 侧读不到本地路径）', async () => {
  const { tr, calls } = mk();
  await assert.rejects(() => tr.sendImage('group', 1, 'file:///C:/x.png'), /http/);
  assert.strictEqual(calls.length, 0, '不该真的发出去');
});

await t('**相对路径 / 空串抛错**', async () => {
  const { tr } = mk();
  await assert.rejects(() => tr.sendImage('group', 1, 'C:/x.png'), /http/);
  await assert.rejects(() => tr.sendImage('group', 1, ''), /http/);
  await assert.rejects(() => tr.sendImage('group', 1, null), /http/);
});

await t('http:// 也允许（内网图床）', async () => {
  const { tr, calls } = mk();
  await tr.sendImage('group', 1, 'http://127.0.0.1:8080/a.png');
  assert.strictEqual(calls[0].params.message[0].data.file, 'http://127.0.0.1:8080/a.png');
});

console.log('\n=== 引用（只对群聊有效）===');

await t('群聊带 replyTo → 第一个段是 reply', async () => {
  const { tr, calls } = mk();
  await tr.sendImage('group', 1, URL_OK, { replyTo: 12345 });
  const msg = calls[0].params.message;
  assert.strictEqual(msg[0].type, 'reply');
  assert.strictEqual(msg[0].data.id, '12345');
  assert.strictEqual(msg[1].type, 'image');
});

await t('**私聊带 replyTo → 自动忽略**（私聊引用会渲染成怪块）', async () => {
  const { tr, calls } = mk();
  await tr.sendImage('private', 1, URL_OK, { replyTo: 999 });
  const msg = calls[0].params.message;
  assert.strictEqual(msg.length, 1, '只有 image 段');
  assert.strictEqual(msg[0].type, 'image');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
