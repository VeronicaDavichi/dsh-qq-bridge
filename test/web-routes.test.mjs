// 状态路由（挂在 DSH webServer 上）的测试。
// 跑法：node test/web-routes.test.mjs
import assert from 'node:assert';
import { mountRoutes } from '../src/web-routes.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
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

/** 造一个最小 res mock */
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

const logs = [];
const log = (m) => logs.push(m);

console.log('=== 挂载 ===');

t('挂了两条路由', () => {
  const ws = mockWebServer();
  const disposers = mountRoutes(ws, {
    health: () => ({ states: {}, history: [] }),
    status: () => ({ account: '1' }),
    log,
  });
  assert.strictEqual(ws.routes.length, 2);
  assert.strictEqual(disposers.length, 2);
});

t('路径是 /qq-bridge/health 和 /qq-bridge/status', () => {
  const ws = mockWebServer();
  mountRoutes(ws, { health: () => ({}), status: () => ({}), log });
  const paths = ws.routes.map((r) => r.path).sort();
  assert.deepStrictEqual(paths, ['/qq-bridge/health', '/qq-bridge/status']);
});

t('都是 exact 精确匹配（不吞别的路径）', () => {
  const ws = mockWebServer();
  mountRoutes(ws, { health: () => ({}), status: () => ({}), log });
  assert.ok(ws.routes.every((r) => r.kind === 'exact'), '必须是 exact，prefix 会吞掉子路径');
});

console.log('\n=== 响应 ===');

t('/health 返回健康快照', () => {
  const ws = mockWebServer();
  mountRoutes(ws, {
    health: () => ({ states: { llm: { status: 'down' } }, history: [] }),
    status: () => ({}),
    log,
  });
  const route = ws.routes.find((r) => r.path === '/qq-bridge/health');
  const res = mockRes();
  route.handler({}, res);
  assert.strictEqual(res.status, 200);
  const j = JSON.parse(res.body);
  assert.strictEqual(j.ok, true);
  assert.strictEqual(j.states.llm.status, 'down');
});

t('/status 返回运行状态', () => {
  const ws = mockWebServer();
  mountRoutes(ws, {
    health: () => ({}),
    status: () => ({ account: '2751722562', transportConnected: true }),
    log,
  });
  const route = ws.routes.find((r) => r.path === '/qq-bridge/status');
  const res = mockRes();
  route.handler({}, res);
  const j = JSON.parse(res.body);
  assert.strictEqual(j.account, '2751722562');
  assert.strictEqual(j.transportConnected, true);
});

t('provider 抛错 → 500，不影响进程', () => {
  const ws = mockWebServer();
  mountRoutes(ws, {
    health: () => { throw new Error('炸了'); },
    status: () => ({}),
    log,
  });
  const route = ws.routes.find((r) => r.path === '/qq-bridge/health');
  const res = mockRes();
  route.handler({}, res);
  assert.strictEqual(res.status, 500);
  assert.ok(logs.some((l) => l.includes('失败')));
});

t('响应头禁缓存', () => {
  const ws = mockWebServer();
  mountRoutes(ws, { health: () => ({}), status: () => ({}), log });
  const res = mockRes();
  ws.routes[0].handler({}, res);
  assert.strictEqual(res.headers['cache-control'], 'no-store');
});

console.log('\n=== 冲突容错 ===');

t('路由已被占用 → 记录日志但不抛错', () => {
  const ws = mockWebServer();
  // 先占掉一个
  ws.register({ kind: 'exact', path: '/qq-bridge/health', handler: () => {} });
  const before = ws.routes.length;
  const logs2 = [];
  const disposers = mountRoutes(ws, {
    health: () => ({}),
    status: () => ({}),
    log: (m) => logs2.push(m),
  });
  // 只有 status 挂上了
  assert.strictEqual(disposers.length, before > 1 ? 2 : 1);
  assert.ok(logs2.some((l) => l.includes('失败')), '应该有失败日志');
});

console.log('\n=== 清理 ===');

t('dispose 后路由被移除', () => {
  const ws = mockWebServer();
  const disposers = mountRoutes(ws, { health: () => ({}), status: () => ({}), log });
  assert.strictEqual(ws.routes.length, 2);
  for (const d of disposers) d();
  assert.strictEqual(ws.routes.length, 0);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
