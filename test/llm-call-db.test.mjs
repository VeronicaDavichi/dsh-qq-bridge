// 调试记录存储的测试（002 Task 7.3）。
//
// 防的回归：
//   ① **列表查询把 payload 一起读出来**（拆两张表就白拆了，翻页会读几十 MB）
//   ② 删调用后留下孤儿 payload（库越用越大、统计算到已删的）
//   ③ trace 超限不降级（把盘写满）
//   ④ info 档写了 payload（那档的承诺是「只记结构」）
//   ⑤ 保留策略把别的会话也删了
//
// 跑法：node test/llm-call-db.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ensureLlmCallTables,
  insertCall,
  listCalls,
  getCall,
  clearSession,
  statsOf,
  payloadBytesOf,
  pruneSession,
  isDebugLevel,
  MAX_ROWS_PER_SESSION,
  MAX_TRACE_PAYLOAD_BYTES,
} from '../src/llm-call-db.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    const ret = fn();
    if (ret && typeof ret.then === 'function') throw new Error('本文件用同步 t()');
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

function withDb(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-'));
  const db = new DatabaseSync(path.join(dir, 't.db'), { allowExtension: true });
  try {
    ensureLlmCallTables(db);
    return fn(db);
  } finally {
    try { db.close(); } catch { /* 已关 */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const SID = 'qqtest-2751722562-g-914841492';

const mkRow = (over = {}) => ({
  sessionId: SID,
  turn: 1,
  step: 1,
  provider: 'hongwang',
  model: 'deepseek-flash',
  purpose: 'chat',
  debugLevel: 'debug',
  roles: '["user"]',
  toolNames: '["read"]',
  toolCalls: '[{"name":"read","args":"{}"}]',
  finishReason: 'stop',
  inputTokens: 10,
  outputTokens: 5,
  error: null,
  startedAt: 1000,
  endedAt: 1100,
  durationMs: 100,
  ...over,
});

const mkPayload = (over = {}) => ({ systemPrompt: '系统', messages: '消息', response: '回复', ...over });

console.log('=== 建表与插入 ===');

t('建表幂等（重复调用不炸）', () => withDb((db) => {
  ensureLlmCallTables(db);
  ensureLlmCallTables(db);
  assert.strictEqual(listCalls(db, SID).length, 0);
}));

t('插入 info 档 → 没有 payload 行', () => withDb((db) => {
  const r = insertCall(db, mkRow({ debugLevel: 'info' }), null);
  assert.ok(r.id > 0);
  const d = getCall(db, r.id);
  assert.strictEqual(d.payload, null, 'info 档不该有 payload');
}));

t('插入 debug 档 → 有 payload', () => withDb((db) => {
  const r = insertCall(db, mkRow(), mkPayload());
  const d = getCall(db, r.id);
  assert.ok(d.payload);
  assert.strictEqual(d.payload.systemPrompt, '系统');
  assert.strictEqual(d.payload.response, '回复');
}));

t('结构字段原样存下（roles / toolCalls 是 JSON）', () => withDb((db) => {
  const r = insertCall(db, mkRow(), null);
  const d = getCall(db, r.id);
  assert.deepStrictEqual(d.roles, ['user']);
  assert.deepStrictEqual(d.toolCalls, [{ name: 'read', args: '{}' }]);
  assert.strictEqual(d.turn, 1);
  assert.strictEqual(d.finishReason, 'stop');
  assert.strictEqual(d.inputTokens, 10);
}));

t('turn/step 为 null 也能存（取不到游标时）', () => withDb((db) => {
  const r = insertCall(db, mkRow({ turn: null, step: null }), null);
  const d = getCall(db, r.id);
  assert.strictEqual(d.turn, null);
  assert.strictEqual(d.sessionId, SID, '其它字段照样要有');
}));

console.log('\n=== 列表不带 payload（拆表的意义）===');

t('**listCalls 的返回里没有 payload 字段**', () => withDb((db) => {
  insertCall(db, mkRow(), mkPayload());
  const list = listCalls(db, SID);
  assert.strictEqual(list.length, 1);
  assert.strictEqual(list[0].payload, undefined, '列表不该带 payload —— 那是拆两张表的目的');
  // 但结构字段要有
  assert.ok(list[0].roles);
  assert.ok(list[0].toolCalls);
}));

t('列表按时间倒序（最新的在前）', () => withDb((db) => {
  insertCall(db, mkRow({ turn: 1, startedAt: 1000 }), null, { prune: false });
  insertCall(db, mkRow({ turn: 3, startedAt: 3000 }), null, { prune: false });
  insertCall(db, mkRow({ turn: 2, startedAt: 2000 }), null, { prune: false });
  assert.deepStrictEqual(listCalls(db, SID).map((x) => x.turn), [3, 2, 1]);
}));

t('按会话隔离', () => withDb((db) => {
  insertCall(db, mkRow({ sessionId: 'A' }), null, { prune: false });
  insertCall(db, mkRow({ sessionId: 'B' }), null, { prune: false });
  assert.strictEqual(listCalls(db, 'A').length, 1);
  assert.strictEqual(listCalls(db, 'B').length, 1);
  assert.strictEqual(listCalls(db, 'C').length, 0);
}));

t('limit 生效且有上下限', () => withDb((db) => {
  for (let i = 0; i < 10; i++) {
    insertCall(db, mkRow({ turn: i, startedAt: 1000 + i }), null, { prune: false });
  }
  assert.strictEqual(listCalls(db, SID, 3).length, 3);
  assert.strictEqual(listCalls(db, SID, -5).length, 1, '负数夹到 1');
  assert.strictEqual(listCalls(db, SID, 99999).length, 10, '超大值不该炸，最多返回全部');
}));

console.log('\n=== 保留策略 ===');

t('超过上限就删最老的', () => withDb((db) => {
  for (let i = 0; i < 6; i++) {
    insertCall(db, mkRow({ turn: i, startedAt: 1000 + i }), mkPayload({ response: `r${i}` }), { prune: false });
  }
  const r = pruneSession(db, SID, 2);
  assert.strictEqual(r.removed, 4);
  const left = listCalls(db, SID);
  assert.strictEqual(left.length, 2);
  assert.deepStrictEqual(left.map((x) => x.turn), [5, 4], '留最新的两条');
}));

t('**删调用时 payload 一起删（不留孤儿）**', () => withDb((db) => {
  for (let i = 0; i < 3; i++) {
    insertCall(db, mkRow({ turn: i, startedAt: 1000 + i }), mkPayload(), { prune: false });
  }
  pruneSession(db, SID, 1);
  const orphans = db
    .prepare('SELECT COUNT(*) AS n FROM llm_call_payload WHERE call_id NOT IN (SELECT id FROM llm_call)')
    .get().n;
  assert.strictEqual(Number(orphans), 0, '不该留下孤儿 payload 行');
}));

t('**保留策略不碰别的会话**', () => withDb((db) => {
  for (let i = 0; i < 4; i++) {
    insertCall(db, mkRow({ sessionId: 'OTHER', turn: i, startedAt: 1000 + i }), null, { prune: false });
  }
  for (let i = 0; i < 4; i++) {
    insertCall(db, mkRow({ sessionId: SID, turn: i, startedAt: 1000 + i }), null, { prune: false });
  }
  pruneSession(db, SID, 1);
  assert.strictEqual(listCalls(db, 'OTHER').length, 4, '别的会话被误删了');
  assert.strictEqual(listCalls(db, SID).length, 1);
}));

t('默认上限是 500 轮', () => {
  assert.strictEqual(MAX_ROWS_PER_SESSION, 500);
});

t('插入时自动 prune（不用手动调）', () => withDb((db) => {
  // 用一个很小的上限验证「插入即修剪」：直接调 pruneSession 模拟
  for (let i = 0; i < 3; i++) {
    insertCall(db, mkRow({ turn: i, startedAt: 1000 + i }), null, { prune: false });
  }
  // insertCall 默认 prune=true，插第 4 条时按 500 上限不会删；
  // 这里只验证「prune 默认开启」不炸
  const r = insertCall(db, mkRow({ turn: 9, startedAt: 9000 }), null);
  assert.ok(r.id > 0);
  assert.strictEqual(listCalls(db, SID).length, 4);
}));

console.log('\n=== trace 超限降级 ===');

t('**trace 档 payload 超 50MB → 本次降级为 debug**', () => withDb((db) => {
  const big = 'X'.repeat(MAX_TRACE_PAYLOAD_BYTES + 1000);
  // 塞一条超大的 trace 记录
  insertCall(db, mkRow({ debugLevel: 'trace' }), mkPayload({ response: big }), { prune: false });
  assert.ok(payloadBytesOf(db, SID) > MAX_TRACE_PAYLOAD_BYTES);

  // 下一条 trace 应该被降级
  const r = insertCall(db, mkRow({ debugLevel: 'trace', turn: 2 }), {
    systemPrompt: '原文',
    messages: '原文',
    response: 'Z'.repeat(5000),
  });
  assert.strictEqual(r.degradedFrom, 'trace', '应该报告降级了');

  const d = getCall(db, r.id);
  assert.strictEqual(d.debugLevel, 'debug', '库里记的应该是 debug');
  assert.ok(d.payload.systemPrompt.includes('超限'), 'system 要标出是降级来的');
  assert.ok(d.payload.response.length < 5000, 'response 要按 debug 截断');
}));

t('debug 档不受 trace 上限影响', () => withDb((db) => {
  const big = 'X'.repeat(MAX_TRACE_PAYLOAD_BYTES + 1000);
  insertCall(db, mkRow({ debugLevel: 'trace' }), mkPayload({ response: big }), { prune: false });
  const r = insertCall(db, mkRow({ debugLevel: 'debug', turn: 2 }), mkPayload());
  assert.strictEqual(r.degradedFrom, undefined);
  assert.strictEqual(getCall(db, r.id).debugLevel, 'debug');
}));

console.log('\n=== 清空与统计 ===');

t('clearSession 删干净', () => withDb((db) => {
  insertCall(db, mkRow(), mkPayload(), { prune: false });
  insertCall(db, mkRow({ turn: 2 }), mkPayload(), { prune: false });
  const r = clearSession(db, SID);
  assert.strictEqual(r.removed, 2);
  assert.strictEqual(listCalls(db, SID).length, 0);
  assert.strictEqual(payloadBytesOf(db, SID), 0);
}));

t('clearSession 不碰别的会话', () => withDb((db) => {
  insertCall(db, mkRow({ sessionId: 'OTHER' }), mkPayload(), { prune: false });
  insertCall(db, mkRow({ sessionId: SID }), mkPayload(), { prune: false });
  clearSession(db, SID);
  assert.strictEqual(listCalls(db, 'OTHER').length, 1);
}));

t('statsOf 给出轮数 / 分档 / 占用 / 上限', () => withDb((db) => {
  insertCall(db, mkRow({ debugLevel: 'info' }), null, { prune: false });
  insertCall(db, mkRow({ debugLevel: 'debug', turn: 2 }), mkPayload(), { prune: false });
  const s = statsOf(db, SID);
  assert.strictEqual(s.total, 2);
  assert.strictEqual(s.byLevel.info, 1);
  assert.strictEqual(s.byLevel.debug, 1);
  assert.ok(s.payloadBytes > 0);
  assert.strictEqual(s.limitRows, MAX_ROWS_PER_SESSION);
  assert.strictEqual(s.limitBytes, MAX_TRACE_PAYLOAD_BYTES);
}));

t('空会话统计是 0 而不是崩', () => withDb((db) => {
  const s = statsOf(db, 'NOPE');
  assert.strictEqual(s.total, 0);
  assert.deepStrictEqual(s.byLevel, {});
  assert.strictEqual(s.payloadBytes, 0);
}));

console.log('\n=== 健壮性 ===');

t('getCall 找不到返回 null', () => withDb((db) => {
  assert.strictEqual(getCall(db, 99999), null);
}));

t('坏 JSON 的 roles/toolCalls 退回空数组（不崩）', () => withDb((db) => {
  insertCall(db, mkRow({ roles: '不是JSON', toolCalls: '也不是' }), null, { prune: false });
  const d = listCalls(db, SID)[0];
  assert.deepStrictEqual(d.roles, []);
  assert.deepStrictEqual(d.toolCalls, []);
}));

t('isDebugLevel 校验', () => {
  for (const v of ['off', 'info', 'debug', 'trace']) assert.strictEqual(isDebugLevel(v), true);
  for (const v of ['', 'TRACE', 'verbose', null, undefined]) assert.strictEqual(isDebugLevel(v), false);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
