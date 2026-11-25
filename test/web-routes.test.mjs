// 状态与配置路由（挂在 DSH webServer 上）的测试。
//
// 防的回归：
//   ① 路由从同步变异步后，异常逃出去把进程带崩
//   ② POST /config 不校验 content-type（等于开了个 CSRF 口子）
//   ③ 请求体没有大小上限（本机任何进程都能塞内存炸弹）
//   ④ 业务失败（ok:false）被当成 500 —— 那会让前端分不清「网络挂了」和「配置不对」
//
// 跑法：node test/web-routes.test.mjs
import assert from 'node:assert';
import { mountRoutes } from '../src/web-routes.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/** 收集注册了什么路由 */
function mockWebServer() {
  const routes = [];
  return {
    routes,
    register(route) {
      if (routes.some((r) => r.kind === route.kind && r.path === route.path)) {
        throw new Error(`duplicate route ${route.path}`);
      }
      routes.push(route);
      return () => {
        const i = routes.indexOf(route);
        if (i >= 0) routes.splice(i, 1);
      };
    },
  };
}

/** 最小 res mock */
function mockRes() {
  return {
    status: 0,
    headers: null,
    body: '',
    writeHead(code, headers) {
      this.status = code;
      this.headers = headers;
    },
    end(text) {
      this.body = text;
    },
  };
}

/** 最小 req mock：handler 是异步的，必须等它 settle */
function mockReq({ method = 'GET', headers = {}, body, url = '/' } = {}) {
  const listeners = {};
  const req = {
    method,
    headers,
    // 真实 IncomingMessage 一定有 url（含 query），路由里的 query 解析靠它
    url,
    on(event, fn) {
      (listeners[event] ??= []).push(fn);
      return req;
    },
    destroy() {},
  };
  // 用 setImmediate 模拟流式到达
  setImmediate(() => {
    if (body !== undefined) {
      const buf = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
      for (const fn of listeners.data ?? []) fn(buf);
    }
    for (const fn of listeners.end ?? []) fn();
  });
  return req;
}

/** 调用一个路由并等响应写完 */
async function hit(route, reqOpts) {
  const res = mockRes();
  await route.handler(mockReq(reqOpts), res);
  // handler 内部是 promise 链，等一个宏任务让 .then/.catch 跑完
  await new Promise((r) => setTimeout(r, 10));
  return res;
}

function mount(deps) {
  const ws = mockWebServer();
  const disposers = mountRoutes(ws, { log: () => {}, ...deps });
  return { ws, disposers };
}

const BASE = { health: () => ({}), status: () => ({}) };

console.log('=== 挂载 ===');

await t('没给 readConfig 时只挂两条（向后兼容）', () => {
  const { ws } = mount(BASE);
  assert.strictEqual(ws.routes.length, 2);
});

await t('给了 readConfig 就多挂 /qq-bridge/config', () => {
  const { ws } = mount({ ...BASE, readConfig: () => ({ ok: true }), writeConfig: async () => ({ ok: true }) });
  const paths = ws.routes.map((r) => r.path);
  assert.ok(paths.includes('/qq-bridge/config'));
  assert.strictEqual(ws.routes.length, 3);
});

await t('都是 exact 精确匹配', () => {
  const { ws } = mount({ ...BASE, readConfig: () => ({ ok: true }) });
  assert.ok(ws.routes.every((r) => r.kind === 'exact'));
});

console.log('\n=== health / status ===');

await t('/health 返回健康快照', async () => {
  const { ws } = mount({ ...BASE, health: () => ({ states: { llm: { status: 'down' } }, history: [] }) });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/health'));
  assert.strictEqual(res.status, 200);
  const j = JSON.parse(res.body);
  assert.strictEqual(j.ok, true);
  assert.strictEqual(j.states.llm.status, 'down');
});

await t('/status 返回运行状态', async () => {
  const { ws } = mount({ ...BASE, status: () => ({ account: '2751722562', transportConnected: true }) });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/status'));
  const j = JSON.parse(res.body);
  assert.strictEqual(j.account, '2751722562');
});

await t('provider 抛错 → 500，不影响进程', async () => {
  const logs = [];
  const { ws } = mount({
    health: () => { throw new Error('炸了'); },
    status: () => ({}),
    log: (m) => logs.push(m),
  });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/health'));
  assert.strictEqual(res.status, 500);
  assert.ok(logs.some((l) => l.includes('失败')));
});

await t('响应头禁缓存', async () => {
  const { ws } = mount(BASE);
  const res = await hit(ws.routes[0]);
  assert.strictEqual(res.headers['cache-control'], 'no-store');
});

console.log('\n=== config：读 ===');

await t('GET /config 返回 readConfig 的结果', async () => {
  const { ws } = mount({
    ...BASE,
    readConfig: () => ({ ok: true, groups: [{ id: 'wake' }], revision: 7 }),
  });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/config'), { method: 'GET' });
  const j = JSON.parse(res.body);
  assert.strictEqual(j.ok, true);
  assert.strictEqual(j.groups.length, 1);
  assert.strictEqual(j.revision, 7);
});

await t('HEAD 也走读分支', async () => {
  const { ws } = mount({ ...BASE, readConfig: () => ({ ok: true, mark: 'read' }) });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/config'), { method: 'HEAD' });
  assert.strictEqual(JSON.parse(res.body).mark, 'read');
});

console.log('\n=== config：写 ===');

await t('POST 合法 JSON → 调 writeConfig', async () => {
  let got = null;
  const { ws } = mount({
    ...BASE,
    readConfig: () => ({ ok: true }),
    writeConfig: async (body) => { got = body; return { ok: true, revision: 8 }; },
  });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/config'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: { patch: { wake: { probability: 0.05 } }, revision: 7 },
  });
  const j = JSON.parse(res.body);
  assert.strictEqual(j.ok, true);
  assert.strictEqual(j.revision, 8);
  assert.deepStrictEqual(got.patch, { wake: { probability: 0.05 } });
});

await t('**POST 非 JSON content-type 被拒绝**（挡跨站表单提交）', async () => {
  let called = false;
  const { ws } = mount({
    ...BASE,
    readConfig: () => ({ ok: true }),
    writeConfig: async () => { called = true; return { ok: true }; },
  });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/config'), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'patch=1',
  });
  const j = JSON.parse(res.body);
  assert.strictEqual(j.ok, false);
  assert.strictEqual(called, false, '被拒绝的请求不该调到 writeConfig');
  assert.ok(j.error.includes('content-type'));
});

await t('POST 非法 JSON → ok:false 而不是 500', async () => {
  const { ws } = mount({
    ...BASE,
    readConfig: () => ({ ok: true }),
    writeConfig: async () => ({ ok: true }),
  });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/config'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{坏掉的 json',
  });
  // 状态码仍是 200：业务失败用 ok:false 表达，别和「服务挂了」混在一起
  assert.strictEqual(res.status, 200);
  const j = JSON.parse(res.body);
  assert.strictEqual(j.ok, false);
  assert.ok(j.error.includes('JSON'));
});

await t('writeConfig 抛错 → ok:false，不逃出路由', async () => {
  const { ws } = mount({
    ...BASE,
    readConfig: () => ({ ok: true }),
    writeConfig: async () => { throw new Error('revision 冲突'); },
  });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/config'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: { patch: {} },
  });
  const j = JSON.parse(res.body);
  assert.strictEqual(j.ok, false);
  assert.ok(j.error.includes('revision'));
});

await t('不支持的方法 → ok:false 说明只支持 GET/POST', async () => {
  const { ws } = mount({
    ...BASE,
    readConfig: () => ({ ok: true }),
    writeConfig: async () => ({ ok: true }),
  });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/config'), { method: 'DELETE' });
  const j = JSON.parse(res.body);
  assert.strictEqual(j.ok, false);
  assert.ok(j.error.includes('GET'));
});

await t('有 readConfig 但没 writeConfig → POST 明确拒绝', async () => {
  const { ws } = mount({ ...BASE, readConfig: () => ({ ok: true }) });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/config'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: { patch: {} },
  });
  const j = JSON.parse(res.body);
  assert.strictEqual(j.ok, false);
  assert.ok(j.error.includes('没有开放'));
});

console.log('\n=== 冲突容错 ===');

await t('路由已被占用 → 记录日志但不抛错', () => {
  const ws = mockWebServer();
  ws.register({ kind: 'exact', path: '/qq-bridge/health', handler: () => {} });
  const logs2 = [];
  const disposers = mountRoutes(ws, {
    ...BASE,
    log: (m) => logs2.push(m),
  });
  assert.ok(disposers.length >= 1);
  assert.ok(logs2.some((l) => l.includes('失败')));
});

console.log('\n=== 清理 ===');

await t('dispose 后路由被移除', () => {
  const { ws, disposers } = mount({ ...BASE, readConfig: () => ({ ok: true }) });
  assert.strictEqual(ws.routes.length, 3);
  for (const d of disposers) d();
  assert.strictEqual(ws.routes.length, 0);
});

console.log('\n=== sticker 路由（007 REQ-10）===');

await t('给了 stickerAction 就多挂 /qq-bridge/sticker', () => {
  const { ws } = mount({
    ...BASE,
    stickerAction: async () => ({ ok: true }),
  });
  const paths = ws.routes.map((r) => r.path);
  assert.ok(paths.includes('/qq-bridge/sticker'));
});

await t('GET /sticker → 走 op:status', async () => {
  let got = null;
  const { ws } = mount({
    ...BASE,
    stickerAction: async (body) => { got = body; return { ok: true, total: 0 }; },
  });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/sticker'), { method: 'GET' });
  assert.strictEqual(JSON.parse(res.body).ok, true);
  assert.deepStrictEqual(got, { op: 'status' });
});

await t('POST op:sync / retag / redesc 原样透传', async () => {
  const seen = [];
  const { ws } = mount({
    ...BASE,
    stickerAction: async (body) => { seen.push(body); return { ok: true }; },
  });
  const route = ws.routes.find((r) => r.path === '/qq-bridge/sticker');
  for (const body of [
    { op: 'sync' },
    { op: 'retag', account: '111' },
    { op: 'redesc', force: true },
  ]) {
    await hit(route, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
  }
  assert.deepStrictEqual(seen, [
    { op: 'sync' },
    { op: 'retag', account: '111' },
    { op: 'redesc', force: true },
  ]);
});

await t('POST 非 JSON content-type → 拒绝，不调 stickerAction', async () => {
  let called = false;
  const { ws } = mount({
    ...BASE,
    stickerAction: async () => { called = true; return { ok: true }; },
  });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/sticker'), {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: 'x',
  });
  assert.strictEqual(JSON.parse(res.body).ok, false);
  assert.strictEqual(called, false);
});

await t('不支持的方法 → ok:false', async () => {
  const { ws } = mount({ ...BASE, stickerAction: async () => ({ ok: true }) });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/sticker'), { method: 'DELETE' });
  const j = JSON.parse(res.body);
  assert.strictEqual(j.ok, false);
  assert.ok(j.error.includes('GET'));
});

await t('stickerAction 抛错 → ok:false 不 500', async () => {
  const { ws } = mount({
    ...BASE,
    stickerAction: async () => { throw new Error('库坏了'); },
  });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/sticker'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: { op: 'sync' },
  });
  assert.strictEqual(res.status, 200);
  assert.ok(JSON.parse(res.body).error.includes('库坏了'));
});

console.log('\n=== restart 路由（007 REQ-8）===');

await t('给了 restartBridges 就多挂 /qq-bridge/restart', () => {
  const { ws } = mount({ ...BASE, restartBridges: async () => ({ ok: true, results: [] }) });
  assert.ok(ws.routes.map((r) => r.path).includes('/qq-bridge/restart'));
});

await t('GET /restart → 只回「可重启」，不真的重启', async () => {
  let called = false;
  const { ws } = mount({
    ...BASE,
    restartBridges: async () => { called = true; return { ok: true }; },
  });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/restart'), { method: 'GET' });
  const j = JSON.parse(res.body);
  assert.strictEqual(j.ok, true);
  assert.strictEqual(j.restartable, true);
  assert.strictEqual(called, false, 'GET 不该真的去重启');
});

await t('POST /restart → 真的调用 restartBridges', async () => {
  const seen = [];
  const { ws } = mount({
    ...BASE,
    restartBridges: async (o) => { seen.push(o); return { ok: true, results: [{ account: '1', ok: true, connected: true }], ms: 12 }; },
  });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/restart'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: {},
  });
  const j = JSON.parse(res.body);
  assert.strictEqual(j.ok, true);
  assert.strictEqual(j.results.length, 1);
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0].account, '', '空 body = 重启全部');
});

await t('POST 带 account → 只重启那个', async () => {
  const seen = [];
  const { ws } = mount({
    ...BASE,
    restartBridges: async (o) => { seen.push(o); return { ok: true, results: [] }; },
  });
  await hit(ws.routes.find((r) => r.path === '/qq-bridge/restart'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: { account: '2751722562' },
  });
  assert.strictEqual(seen[0].account, '2751722562');
});

await t('**POST 空 body 也不崩**（前端可能不带 content-type）', async () => {
  let called = false;
  const { ws } = mount({
    ...BASE,
    restartBridges: async () => { called = true; return { ok: true, results: [] }; },
  });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/restart'), { method: 'POST' });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(called, true, '空 body 当「重启全部」');
});

await t('不支持的方法 → ok:false', async () => {
  const { ws } = mount({ ...BASE, restartBridges: async () => ({ ok: true }) });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/restart'), { method: 'PUT' });
  assert.strictEqual(JSON.parse(res.body).ok, false);
});

await t('**重启抛错 → ok:false 而不是 500**（是操作失败，不是服务挂了）', async () => {
  const { ws } = mount({
    ...BASE,
    restartBridges: async () => { throw new Error('端口被占'); },
  });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/restart'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: {},
  });
  assert.strictEqual(res.status, 200);
  assert.ok(JSON.parse(res.body).error.includes('端口被占'));
});

console.log('\n=== session-config 路由（002）===');

await t('给了 sessionConfigAction 就多挂 /qq-bridge/session-config', () => {
  const { ws } = mount({ ...BASE, sessionConfigAction: async () => ({ ok: true }) });
  assert.ok(ws.routes.map((r) => r.path).includes('/qq-bridge/session-config'));
});

await t('GET 带 sessionId → 走 op:get 且 query 解析正确', async () => {
  let got = null;
  const { ws } = mount({
    ...BASE,
    sessionConfigAction: async (query, body) => { got = { query, body }; return { ok: true }; },
  });
  await hit(ws.routes.find((r) => r.path === '/qq-bridge/session-config'), {
    method: 'GET',
    url: '/qq-bridge/session-config?sessionId=qqb-1-g-2',
  });
  assert.ok(got, '没被调用');
  assert.strictEqual(got.query.sessionId, 'qqb-1-g-2');
  assert.strictEqual(got.body.op, 'get', 'GET 应等价于 op:get');
});

await t('POST 四种 op 原样透传', async () => {
  const seen = [];
  const { ws } = mount({
    ...BASE,
    sessionConfigAction: async (_q, body) => { seen.push(body); return { ok: true }; },
  });
  const route = ws.routes.find((r) => r.path === '/qq-bridge/session-config');
  for (const body of [
    { op: 'save', sessionId: 'qqb-1-g-2', patch: {}, revision: 0 },
    { op: 'reset', sessionId: 'qqb-1-g-2', revision: 1 },
    { op: 'schema' },
    { op: 'get', sessionId: 'qqb-x' },
  ]) {
    await hit(route, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  }
  assert.strictEqual(seen.length, 4);
  assert.strictEqual(seen[0].op, 'save');
  assert.strictEqual(seen[2].op, 'schema');
});

await t('POST 非 JSON → 拒绝且不调 sessionConfigAction', async () => {
  let called = false;
  const { ws } = mount({
    ...BASE,
    sessionConfigAction: async () => { called = true; return { ok: true }; },
  });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/session-config'), {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: 'x',
  });
  assert.strictEqual(JSON.parse(res.body).ok, false);
  assert.strictEqual(called, false);
});

await t('unsupported method → ok:false', async () => {
  const { ws } = mount({ ...BASE, sessionConfigAction: async () => ({ ok: true }) });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/session-config'), { method: 'PUT' });
  assert.strictEqual(JSON.parse(res.body).ok, false);
});

await t('**非 QQ 会话 → ok:false 且带 isQq:false**（不 500）', async () => {
  const { ws } = mount({
    ...BASE,
    sessionConfigAction: async () => ({ ok: false, isQq: false, error: '这不是 QQ 会话' }),
  });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/session-config'), {
    method: 'GET',
    url: '/qq-bridge/session-config?sessionId=ordinary-session',
  });
  assert.strictEqual(res.status, 200);
  const j = JSON.parse(res.body);
  assert.strictEqual(j.ok, false);
  assert.strictEqual(j.isQq, false);
});

await t('**冲突 → ok:false + code:conflict**（UI 据此提示刷新）', async () => {
  const { ws } = mount({
    ...BASE,
    sessionConfigAction: async () => ({ ok: false, code: 'conflict', error: '已被别处修改' }),
  });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/session-config'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: { op: 'save', sessionId: 'qqb-1-g-2', patch: {}, revision: 9 },
  });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(JSON.parse(res.body).code, 'conflict');
});

await t('action 抛错 → ok:false 不 500', async () => {
  const { ws } = mount({
    ...BASE,
    sessionConfigAction: async () => { throw new Error('库打不开'); },
  });
  const res = await hit(ws.routes.find((r) => r.path === '/qq-bridge/session-config'), { method: 'GET' });
  assert.strictEqual(res.status, 200);
  assert.ok(JSON.parse(res.body).error.includes('库打不开'));
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
