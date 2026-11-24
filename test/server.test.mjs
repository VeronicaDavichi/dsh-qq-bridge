// BridgeServer 的实机测试：起服务 → 测鉴权 → 关掉。
// 跑法：node test/server.test.mjs
import assert from 'node:assert';
import http from 'node:http';
import { BridgeServer } from '../src/server.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const logs = [];
const log = (m) => logs.push(m);

function get(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'GET', headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () =>
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }),
      );
    });
    req.on('error', reject);
    req.end();
  });
}

const PORT = 31999;
const TOKEN = 'test-token-abc123';

const srv = new BridgeServer({ listen: '127.0.0.1', port: PORT, accessToken: TOKEN, cookieDays: 1, log });
srv.setProviders({
  health: () => ({
    states: {
      snowluma: { status: 'ok', detail: '', since: 0 },
      llm: { status: 'down', detail: '超时', since: Date.now() },
    },
    history: [{ status: 'down', kind: 'llm', detail: '超时', at: Date.now() }],
  }),
  status: () => ({ account: '2751722562', groups: ['914841492'] }),
});

await srv.start();
const base = `http://127.0.0.1:${PORT}`;
const tok = `${base}/?token=${TOKEN}`;

console.log('=== 鉴权（配了 token 就要全量校验）===');

await t('本机无 token → 401（不给本机开后门）', async () => {
  const r = await get(`${base}/health`);
  assert.strictEqual(r.status, 401);
});

await t('错误 token → 401', async () => {
  const r = await get(`${base}/?token=wrong`);
  assert.strictEqual(r.status, 401);
});

await t('正确 token 访问 / → 303 + Set-Cookie', async () => {
  const r = await get(tok);
  assert.strictEqual(r.status, 303);
  assert.ok(String(r.headers['set-cookie'] ?? '').includes('qq-bridge-auth-'), '应下发 cookie');
});

await t('cookie 可复用（不用每次带 token）', async () => {
  const r1 = await get(tok);
  const cookie = String(r1.headers['set-cookie'] ?? '').split(';')[0];
  assert.ok(cookie.includes('='), '拿到了 cookie');
  const r2 = await get(`${base}/health`, { cookie });
  assert.strictEqual(r2.status, 200, '带 cookie 应该能访问');
});

await t('带 token 直接访问 /health 也可以', async () => {
  const r = await get(`${base}/health?token=${TOKEN}`);
  assert.strictEqual(r.status, 200);
});

console.log('\n=== 接口 ===');

await t('/health 返回故障快照', async () => {
  const r = await get(`${base}/health?token=${TOKEN}`);
  const j = JSON.parse(r.body);
  assert.strictEqual(j.ok, true);
  assert.strictEqual(j.states.llm.status, 'down');
});

await t('/status 返回运行状态', async () => {
  const r = await get(`${base}/status?token=${TOKEN}`);
  const j = JSON.parse(r.body);
  assert.strictEqual(j.account, '2751722562');
});

await t('/ 返回 HTML 页面（带 token）', async () => {
  const r1 = await get(tok);
  const cookie = String(r1.headers['set-cookie'] ?? '').split(';')[0];
  const r = await get(`${base}/`, { cookie });
  assert.ok(r.body.includes('dsh-qq-bridge'));
  assert.ok(r.body.includes('健康状态'));
});

await t('未知路径 → 404', async () => {
  const r = await get(`${base}/nope?token=${TOKEN}`);
  assert.strictEqual(r.status, 404);
});

console.log('\n=== 未配 token 时 ===');

await t('没配 token：本机放行', async () => {
  const s = new BridgeServer({ listen: '127.0.0.1', port: PORT + 2, log });
  s.setProviders({ health: () => ({ states: {}, history: [] }), status: () => ({}) });
  await s.start();
  const r = await get(`http://127.0.0.1:${PORT + 2}/health`);
  assert.strictEqual(r.status, 200);
  await s.stop();
});

console.log('\n=== HTML 转义 ===');

await t('故障详情里的 HTML 被转义（防 XSS）', async () => {
  const s2 = new BridgeServer({ listen: '127.0.0.1', port: PORT + 1, accessToken: TOKEN, log });
  s2.setProviders({
    health: () => ({
      states: { x: { status: 'down', detail: '<script>alert(1)</script>', since: 0 } },
      history: [],
    }),
    status: () => ({}),
  });
  await s2.start();
  const r1 = await get(`http://127.0.0.1:${PORT + 1}/?token=${TOKEN}`);
  const cookie = String(r1.headers['set-cookie'] ?? '').split(';')[0];
  const r = await get(`http://127.0.0.1:${PORT + 1}/`, { cookie });
  assert.ok(!r.body.includes('<script>alert'), '不该出现原始 script 标签');
  assert.ok(r.body.includes('&lt;script&gt;'), '应该被转义');
  await s2.stop();
});

console.log('\n=== 生命周期 ===');

await t('stop 后可重新 start', async () => {
  await srv.stop();
  await srv.start();
  const r = await get(`${base}/health?token=${TOKEN}`);
  assert.strictEqual(r.status, 200);
});

await srv.stop();

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
