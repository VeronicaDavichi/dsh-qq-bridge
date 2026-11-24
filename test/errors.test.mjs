// 错误消息人话化的回归测试（007 REQ-4 / Task 1.3）。
//
// 防的回归：
//   ① 错误只给技术原文（ECONNREFUSED / 401），用户看不懂
//   ② 三件套缺一件 —— 尤其「怎么修」，说「请联系管理员」等于没说
//   ③ 401 被解释成「token 错了」而不是「两个 token 填混了」
//      —— 后者才是本项目最高频的真实原因
//   ④ humanize 自己抛错（错误处理成为新的崩溃源）
//
// 跑法：node test/errors.test.mjs
import assert from 'node:assert';
import { humanize, humanizeOneLine, humanizeBlock } from '../src/errors.js';
import { FaultReporter } from '../src/faults.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    const ret = fn();
    if (ret && typeof ret.then === 'function') {
      throw new Error('本文件用同步 t()，回调不能是 async');
    }
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

console.log('=== 四条 REQ-4 点名的错误 ===');

t('ECONNREFUSED → 连不上 SnowLuma + 查端口', () => {
  const h = humanize('ECONNREFUSED 127.0.0.1:3001');
  assert.strictEqual(h.code, 'econnrefused');
  assert.ok(h.what.includes('连不上 SnowLuma'));
  assert.ok(h.fix.includes('3001'), '修复建议要指出具体端口');
});

t('401 → **两个 token 填混**（不是笼统的「token 错了」）', () => {
  const h = humanize('401 Unauthorized');
  assert.strictEqual(h.code, 'unauthorized');
  assert.ok(h.what.includes('token'), 'what 要指明是 token 问题');
  assert.ok(
    h.why.includes('两个不同') || h.why.includes('填成了同一个'),
    `why 必须点出「两个 token 不同」这个真实原因，实际：${h.why}`,
  );
});

t('unknown entry id → 插件版本对不上', () => {
  const h = humanize('unknown entry id: qq-bridge');
  assert.strictEqual(h.code, 'entry-not-found');
  assert.ok(h.fix.includes('重启'));
});

t('SQLITE_CORRUPT → 数据库坏了 + 提醒会丢备注', () => {
  const h = humanize('SQLITE_CORRUPT: database disk image is malformed');
  assert.strictEqual(h.code, 'sqlite-corrupt');
  assert.ok(h.fix.includes('丢') || h.fix.includes('表情备注'), '必须提醒重建会丢东西');
});

console.log('\n=== 其它已知错误 ===');

t('403 → token 对但没权限', () => {
  assert.strictEqual(humanize('403 Forbidden').code, 'forbidden');
});

t('WS 关闭码 1006 → 握手失败 + 查 token/端口', () => {
  const h = humanize('code=1006');
  assert.strictEqual(h.code, 'ws-1006');
  assert.ok(h.why.includes('token') || h.why.includes('端口'));
});

t('ETIMEDOUT → 超时', () => {
  assert.strictEqual(humanize('ETIMEDOUT').code, 'timeout');
});

t('ENOTFOUND → 地址解析不了', () => {
  assert.strictEqual(humanize('getaddrinfo ENOTFOUND foo').code, 'enotfound');
});

t('LlmError 401 → LLM key 不对（和 QQ 的 401 区分开）', () => {
  const h = humanize('LlmError: https://api.deepseek.com/models answered HTTP 401');
  // 两条规则都可能命中，重点是 must 提到 API key 或 token
  assert.ok(h.what.includes('key') || h.what.includes('token'), `实际：${h.what}`);
});

console.log('\n=== 三件套完整性（每条都必须齐全）===');

const ALL_SAMPLES = [
  'ECONNREFUSED 127.0.0.1:3001',
  '401 Unauthorized',
  '403 Forbidden',
  'unknown entry id',
  'SQLITE_CORRUPT',
  'code=1006',
  'ETIMEDOUT',
  'ENOTFOUND',
  'preset not found',
  '完全没有见过的新错误',
];

t('每条 what/why/fix 都非空且有实质内容', () => {
  for (const s of ALL_SAMPLES) {
    const h = humanize(s);
    assert.ok(h.what && h.what.length >= 4, `${s}: what 太短`);
    assert.ok(h.why && h.why.length >= 8, `${s}: why 太短`);
    assert.ok(h.fix && h.fix.length >= 10, `${s}: fix 太短`);
  }
});

t('**fix 不能是「请联系管理员」这种废话**', () => {
  for (const s of ALL_SAMPLES) {
    const h = humanize(s);
    assert.ok(!/请联系管理员|联系客服|咨询技术支持/.test(h.fix), `${s}: fix 是废话`);
  }
});

t('fix 带可执行的步骤（有编号或换行分步）', () => {
  for (const s of ALL_SAMPLES) {
    const h = humanize(s);
    const hasSteps = /①|②|③|1\.|2\.|\n/.test(h.fix);
    assert.ok(hasSteps, `${s}: fix 不像可照做的步骤：${h.fix.slice(0, 40)}`);
  }
});

t('raw 保留原文（方便贴给会看日志的人）', () => {
  for (const s of ALL_SAMPLES) {
    const h = humanize(s);
    assert.ok(h.raw.length > 0, `${s}: raw 丢了`);
  }
});

console.log('\n=== 输入形态兼容 ===');

t('Error 对象', () => {
  const e = new Error('connect ECONNREFUSED 127.0.0.1:3001');
  const h = humanize(e);
  assert.strictEqual(h.code, 'econnrefused');
});

t('带 code 属性的 Error', () => {
  const e = new Error('connect failed');
  e.code = 'ECONNREFUSED';
  assert.strictEqual(humanize(e).code, 'econnrefused');
});

t('纯字符串', () => {
  assert.strictEqual(humanize('401 Unauthorized').code, 'unauthorized');
});

t('{ error: ... } 包装对象', () => {
  assert.ok(humanize({ error: 'ECONNREFUSED' }).code === 'econnrefused');
});

t('null / undefined / 空字符串 → 兜底但不崩', () => {
  for (const v of [null, undefined, '']) {
    const h = humanize(v);
    assert.strictEqual(h.code, 'unknown');
    assert.ok(h.fix.length > 0, '兜底也要给 fix');
  }
});

t('数字 / 布尔 / 数组都不崩', () => {
  for (const v of [0, 42, true, [], [1, 2]]) {
    const h = humanize(v);
    assert.ok(h && typeof h.what === 'string');
  }
});

t('循环引用不崩', () => {
  const o = { message: 'boom' };
  o.self = o;
  const h = humanize(o);
  assert.ok(h.what.length > 0);
});

console.log('\n=== 压缩输出 ===');

t('humanizeOneLine 是一行（不含换行）', () => {
  const s = humanizeOneLine('401 Unauthorized');
  assert.ok(!s.includes('\n'), '单行输出不该有换行');
  assert.ok(s.includes('——'), '格式要是「什么 —— 为什么」');
});

t('humanizeBlock 是三段（出了什么事 / 为什么 / 怎么修）', () => {
  const b = humanizeBlock('ECONNREFUSED');
  const lines = b.split('\n');
  assert.ok(b.includes('出了什么事：'));
  assert.ok(b.includes('为什么：'));
  assert.ok(b.includes('怎么修：'));
  assert.ok(lines.length >= 3);
});

console.log('\n=== 接入 faults：故障快照带人话 hint ===');

function mk() {
  return new FaultReporter({
    transport: { sendText: async () => {}, connected: true },
    log: () => {},
    contactQQ: '',
  });
}

t('report 带原始错误 → 快照里有 hint 三件套', () => {
  const f = mk();
  f.report('snowluma', '2751722562 的 WS 未连接（code=1006）', 'code=1006');
  const snap = f.snapshot();
  const st = snap.states.snowluma;
  assert.ok(st.hint, '快照里该有 hint');
  assert.strictEqual(st.hint.code, 'ws-1006');
  assert.ok(st.hint.fix.length > 10);
});

t('report 不带错误 → 也能从 detail 认出已知错误', () => {
  const f = mk();
  f.report('llm', '401 Unauthorized');
  const st = f.snapshot().states.llm;
  assert.ok(st.hint, 'detail 里的 401 应该被认出来');
  assert.strictEqual(st.hint.code, 'unauthorized');
});

t('未知错误不进快照（避免臃肿）', () => {
  const f = mk();
  f.report('llm', '完全没见过的东西 xyz');
  const st = f.snapshot().states.llm;
  assert.strictEqual(st.hint, undefined, 'unknown 不该写进快照');
  assert.ok(st.detail, '但原始 detail 要保留');
});

t('恢复后 hint 不该让快照报错', () => {
  const f = mk();
  f.report('llm', 'ETIMEDOUT');
  f.recover('llm');
  const st = f.snapshot().states.llm;
  assert.strictEqual(st.status, 'ok');
});

t('原有 detail 字段不受影响（排查的人还需要它）', () => {
  const f = mk();
  f.report('snowluma', '原始技术细节 ABC123', 'code=1006');
  assert.strictEqual(f.snapshot().states.snowluma.detail, '原始技术细节 ABC123');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
