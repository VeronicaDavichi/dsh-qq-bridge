// 凭证解析的单测（Task 4.5）。
// 跑法：node test/secrets.test.mjs
import assert from 'node:assert';
import { makeTokenResolvers } from '../src/secrets.js';
import { SnowLumaTransport } from '../src/transport/snowluma.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/** 造一个假 ctx，credentials 服务行为可配 */
function mockCtx(store = {}, opts = {}) {
  const calls = [];
  const svc = opts.noService
    ? undefined
    : {
        async resolve(ref) {
          calls.push(ref);
          if (opts.throwOn) throw new Error('存储炸了');
          const v = store[ref];
          return v === undefined ? undefined : { value: v, source: 'mock' };
        },
      };
  return {
    calls,
    get: (name) => (name === 'credentials' ? svc : undefined),
  };
}

const logs = [];
const log = (m) => logs.push(m);

console.log('=== 明文模式（向后兼容）===');

await t('没有 ref 时直接用明文', async () => {
  const ctx = mockCtx();
  const r = makeTokenResolvers(ctx, { httpToken: 'H', wsToken: 'W' }, log);
  assert.strictEqual(await r.getHttpToken(), 'H');
  assert.strictEqual(await r.getWsToken(), 'W');
  assert.strictEqual(r.mode, 'plain');
});

await t('明文模式会提示一次（不刷屏）', async () => {
  logs.length = 0;
  const ctx = mockCtx();
  const r = makeTokenResolvers(ctx, { httpToken: 'H', wsToken: 'W' }, log);
  await r.getHttpToken();
  await r.getHttpToken();
  await r.getWsToken();
  const warnCount = logs.filter((l) => l.includes('明文 token')).length;
  assert.strictEqual(warnCount, 1, `应该只提示 1 次，实际 ${warnCount}`);
});

console.log('\n=== CredentialRef 模式 ===');

await t('从 credentials 解析', async () => {
  const ctx = mockCtx({ QQ_H: 'http-secret', QQ_W: 'ws-secret' });
  const r = makeTokenResolvers(ctx, { httpTokenRef: 'QQ_H', wsTokenRef: 'QQ_W' }, log);
  assert.strictEqual(await r.getHttpToken(), 'http-secret');
  assert.strictEqual(await r.getWsToken(), 'ws-secret');
  assert.strictEqual(r.mode, 'credentials');
});

await t('ref 优先于明文（同时配了时用 ref）', async () => {
  const ctx = mockCtx({ QQ_H: 'from-store' });
  const r = makeTokenResolvers(ctx, { httpTokenRef: 'QQ_H', httpToken: 'plain' }, log);
  assert.strictEqual(await r.getHttpToken(), 'from-store');
});

await t('每次调用都重新解析（不跨操作缓存）', async () => {
  const store = { QQ_H: 'v1' };
  const ctx = mockCtx(store);
  const r = makeTokenResolvers(ctx, { httpTokenRef: 'QQ_H' }, log);
  assert.strictEqual(await r.getHttpToken(), 'v1');
  store.QQ_H = 'v2'; // 模拟凭证被换掉
  assert.strictEqual(await r.getHttpToken(), 'v2', '应该拿到新值，不能缓存');
  assert.strictEqual(ctx.calls.length, 2, '两次调用应该有两次 resolve');
});

await t('ref 未配置 → 返回空串', async () => {
  const ctx = mockCtx({});
  const r = makeTokenResolvers(ctx, { httpTokenRef: 'NOT_SET' }, log);
  assert.strictEqual(await r.getHttpToken(), '');
});

await t('resolve 抛错 → 不崩；环境变量也没有时返回空串并记日志', async () => {
  // 2026-11-26 改：抛错后会再试环境变量（见「环境变量回落」组），
  // 所以这里必须先确保环境变量不存在，才是「真的取不到」。
  delete process.env.QQ_H;
  logs.length = 0;
  const ctx = mockCtx({}, { throwOn: true });
  const r = makeTokenResolvers(ctx, { httpTokenRef: 'QQ_H' }, log);
  assert.strictEqual(await r.getHttpToken(), '');
  assert.ok(logs.some((l) => l.includes('失败')));
});

console.log('\n=== 降级与边界 ===');

await t('credentials 服务未就绪且无环境变量 → 空串 + 提示（不报 error）', async () => {
  // ⚠️ 2026-11-26 行为变更：服务未就绪时会**先回落环境变量**。
  // 这是修「WS 一直握手失败」的核心 —— 原来只看 credentials，
  // 拿不到就空串，transport 再拿空串去撞服务端（1006 无限重连）。
  delete process.env.QQ_H;
  logs.length = 0;
  const ctx = mockCtx({}, { noService: true });
  const r = makeTokenResolvers(ctx, { httpTokenRef: 'QQ_H' }, log);
  assert.strictEqual(await r.getHttpToken(), '');
  assert.ok(logs.some((l) => l.includes('还没就绪')), `日志: ${logs.join(' | ')}`);
});

await t('什么都没配 → mode = none', async () => {
  const ctx = mockCtx();
  const r = makeTokenResolvers(ctx, {}, log);
  assert.strictEqual(r.mode, 'none');
  assert.strictEqual(await r.getHttpToken(), '');
});

await t('两个 ref 分开解析，互不影响', async () => {
  const ctx = mockCtx({ A: 'a-val' });
  const r = makeTokenResolvers(ctx, { httpTokenRef: 'A', wsTokenRef: 'B' }, log);
  assert.strictEqual(await r.getHttpToken(), 'a-val');
  assert.strictEqual(await r.getWsToken(), '', 'B 没配就是空，不能拿 A 的值');
});

await t('空白 ref 视为没配', async () => {
  const ctx = mockCtx({});
  const r = makeTokenResolvers(ctx, { httpTokenRef: '   ', httpToken: 'plain' }, log);
  assert.strictEqual(await r.getHttpToken(), 'plain');
});

console.log('\n=== 安全：不把真值写进日志 ===');

await t('日志里不出现 token 值', async () => {
  logs.length = 0;
  const ctx = mockCtx({ QQ_H: 'SUPER-SECRET-VALUE' });
  const r = makeTokenResolvers(ctx, { httpTokenRef: 'QQ_H' }, log);
  await r.getHttpToken();
  const joined = logs.join('\n');
  assert.ok(!joined.includes('SUPER-SECRET-VALUE'), '真值不该出现在日志里');
});


console.log('\n=== 环境变量回落（2026-11-26 修 WS 握手失败）===');

const ENV_KEY = 'QQ_BRIDGE_TEST_TOKEN_X';

await t('**服务没就绪 → 回落到环境变量**（核心修复）', async () => {
  process.env[ENV_KEY] = 'from-env';
  logs.length = 0;
  const ctx = mockCtx({}, { noService: true });
  const r = makeTokenResolvers(ctx, { wsTokenRef: ENV_KEY }, log);
  const v = await r.getWsToken();
  delete process.env[ENV_KEY];
  assert.strictEqual(v, 'from-env', '没回落到环境变量 = WS 又会拿空 token 去撞');
  assert.ok(logs.some((l) => l.includes('环境变量')), '要记下「从哪来的」');
  assert.ok(!logs.some((l) => l.includes('from-env')), '**绝不打印 token 值**');
});

await t('服务在但该键为空 → 也回落环境变量', async () => {
  process.env[ENV_KEY] = 'from-env';
  const ctx = mockCtx({ resolve: async () => ({ value: '' }) });
  const r = makeTokenResolvers(ctx, { wsTokenRef: ENV_KEY }, log);
  const v = await r.getWsToken();
  delete process.env[ENV_KEY];
  assert.strictEqual(v, 'from-env');
});

await t('服务返回值优先于环境变量（不覆盖显式配置）', async () => {
  process.env[ENV_KEY] = 'from-env';
  const ctx = mockCtx({ [ENV_KEY]: 'from-svc' });
  const r = makeTokenResolvers(ctx, { wsTokenRef: ENV_KEY }, log);
  const v = await r.getWsToken();
  delete process.env[ENV_KEY];
  assert.strictEqual(v, 'from-svc');
});

console.log('\n=== 空 token 时不要发起握手（2026-11-26 修）===');

/** 装一个假 WebSocket，记录构造次数 */
async function withFakeWS(fn) {
  const real = globalThis.WebSocket;
  const created = [];
  class FakeWS {
    constructor(url, opts) { created.push({ url, opts }); }
    addEventListener() {}
    close() {}
  }
  globalThis.WebSocket = FakeWS;
  try { return await fn(created); } finally { globalThis.WebSocket = real; }
}

await t('**configured 但取不到 token → 不 new WebSocket**（改为排队重连）', async () => {
  await withFakeWS(async (created) => {
    const tlogs = [];
    const tr = new SnowLumaTransport(
      { wsUrl: 'ws://127.0.0.1:1', wsConfigured: true, getWsToken: async () => '' },
      (m) => tlogs.push(String(m)),
    );
    await tr.connect();
    tr._closed = true; // 阻止重连定时器真的跑
    assert.strictEqual(created.length, 0, '不该发起无 auth 的握手（会 1006 无限重连）');
    assert.ok(tlogs.some((l) => l.includes('本轮不发起握手')), `日志: ${tlogs.join(' | ')}`);
  });
});

await t('没配 wsToken（wsConfigured=false）→ 仍然尝试连（有些部署没有鉴权）', async () => {
  await withFakeWS(async (created) => {
    const tr = new SnowLumaTransport(
      { wsUrl: 'ws://127.0.0.1:1', wsConfigured: false, getWsToken: async () => '' },
      () => {},
    );
    await tr.connect();
    tr._closed = true;
    assert.strictEqual(created.length, 1);
  });
});

await t('token 正常 → 带 Authorization: Bearer', async () => {
  await withFakeWS(async (created) => {
    const tr = new SnowLumaTransport(
      { wsUrl: 'ws://127.0.0.1:1', wsConfigured: true, getWsToken: async () => 'tk-123' },
      () => {},
    );
    await tr.connect();
    tr._closed = true;
    assert.strictEqual(created[0].opts.headers.Authorization, 'Bearer tk-123');
  });
});
console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
