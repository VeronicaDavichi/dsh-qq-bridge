// 入站消息解析的测试（2026-11-25 紧急修复的回归锁）。
//
// 背景：群里发图后机器人回「除了图啥也没有啊 / 我瞎，天生的」——
// 因为 `toInbound` 只把图片段拼成 `[图片]` 占位文字，**图片 URL 被丢掉了**，
// 模型收到的是纯文字「[图片]」，当然看不到图。
//
// 防的回归：
//   ① 图片 URL 被丢弃（回到「只拼占位符」的老行为）
//   ② 只接受 http(s)，把 file:// / 内网 path 当图片地址
//   ③ 图片段顺序被打乱（多图时）
//   ④ 没有图片时 images 不是空数组（下游会误判「有图」）
//
// 跑法：node test/inbound.test.mjs
import assert from 'node:assert';
import { toInbound } from '../src/transport/snowluma.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    const ret = fn();
    if (ret && typeof ret.then === 'function') throw new Error('本文件用同步 t()');
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const SELF = '2751722562';

/** 造一个 OneBot v11 群消息 payload */
const payload = (segments, over = {}) => ({
  post_type: 'message',
  message_type: 'group',
  group_id: 914841492,
  user_id: 505456846,
  self_id: SELF,
  message_id: 12345,
  time: 1732500000,
  message: segments,
  sender: { card: '阿图', nickname: '阿图' },
  ...over,
});

console.log('=== 图片 URL 必须被收集（核心修复）===');

t('**单个图片段 → images 里有 URL**', () => {
  const m = toInbound(
    payload([
      { type: 'image', data: { url: 'https://gchat.qpic.cn/a.gif', file: 'a.gif' } },
    ]),
    SELF,
  );
  assert.strictEqual(m.images.length, 1, '图片 URL 被丢了 —— 模型又要说「我看不到图」');
  assert.strictEqual(m.images[0].url, 'https://gchat.qpic.cn/a.gif');
});

t('文字 + 图片 → 两者都在', () => {
  const m = toInbound(
    payload([
      { type: 'text', data: { text: '看这个' } },
      { type: 'image', data: { url: 'https://x.test/a.png' } },
    ]),
    SELF,
  );
  assert.ok(m.text.includes('看这个'));
  assert.ok(m.text.includes('[图片]'), '占位符还要留着，纯文本兜底时能看出有图');
  assert.strictEqual(m.images.length, 1);
});

t('多张图按顺序收集', () => {
  const m = toInbound(
    payload([
      { type: 'image', data: { url: 'https://x.test/1.png' } },
      { type: 'image', data: { url: 'https://x.test/2.png' } },
    ]),
    SELF,
  );
  assert.deepStrictEqual(m.images.map((x) => x.url), ['https://x.test/1.png', 'https://x.test/2.png']);
});

t('url 缺失时退回 file 字段（部分实现放这里）', () => {
  const m = toInbound(
    payload([{ type: 'image', data: { file: 'https://x.test/f.png' } }]),
    SELF,
  );
  assert.strictEqual(m.images.length, 1);
  assert.strictEqual(m.images[0].url, 'https://x.test/f.png');
});

t('url 缺失时退回 path 字段', () => {
  const m = toInbound(
    payload([{ type: 'image', data: { path: 'https://x.test/p.png' } }]),
    SELF,
  );
  assert.strictEqual(m.images.length, 1);
});

console.log('\n=== 只接受 http(s)（安全）===');

t('**file:// / 本地路径不当图片地址**', () => {
  for (const bad of ['file:///etc/passwd', '/tmp/a.png', 'C:\\Windows\\a.png', 'data:image/png;base64,xxx']) {
    const m = toInbound(payload([{ type: 'image', data: { url: bad } }]), SELF);
    assert.strictEqual(m.images.length, 0, `${bad} 不该被当成图片地址`);
  }
});

t('内网 http 地址**这里先不管**（SSRF 由下载层拦）', () => {
  // toInbound 只做格式过滤，安全拦截交给 sticker-adapter 的 checkImageUrl。
  // 这里明确记下职责边界，免得以后误以为两处都在防。
  const m = toInbound(payload([{ type: 'image', data: { url: 'http://127.0.0.1/x.png' } }]), SELF);
  assert.strictEqual(m.images.length, 1, '格式合法就收下，拦内网是下载层的事');
});

console.log('\n=== 没有图片时 images 必须是空数组 ===');

t('**纯文字消息 → images = []**（下游靠 length 判断有没有图）', () => {
  const m = toInbound(payload([{ type: 'text', data: { text: '你好' } }]), SELF);
  assert.ok(Array.isArray(m.images));
  assert.strictEqual(m.images.length, 0);
});

t('表情段不算图片', () => {
  const m = toInbound(payload([{ type: 'face', data: { id: '1' } }]), SELF);
  assert.strictEqual(m.images.length, 0);
  assert.ok(m.text.includes('[表情]'));
});

t('空消息段 → images = []，text 为空串', () => {
  const m = toInbound(payload([]), SELF);
  assert.strictEqual(m.images.length, 0);
  assert.strictEqual(m.text, '');
});

console.log('\n=== 原有行为不能被破坏 ===');

t('@机器人 → atSelf', () => {
  const m = toInbound(payload([{ type: 'at', data: { qq: SELF } }]), SELF);
  assert.strictEqual(m.atSelf, true);
});

t('@别人 → 拼进文本，atSelf 为 false', () => {
  const m = toInbound(payload([{ type: 'at', data: { qq: '999' } }]), SELF);
  assert.strictEqual(m.atSelf, false);
  assert.ok(m.text.includes('@999'));
});

t('私聊 scope 正确', () => {
  const m = toInbound(payload([], { message_type: 'private', user_id: 505456846 }), SELF);
  assert.strictEqual(m.scope, 'private');
});

t('群聊 scope 与 targetId 正确', () => {
  const m = toInbound(payload([{ type: 'text', data: { text: 'x' } }]), SELF);
  assert.strictEqual(m.scope, 'group');
  assert.strictEqual(m.targetId, '914841492');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
