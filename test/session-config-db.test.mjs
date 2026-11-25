// 会话级配置的 SQLite 层测试（002 Task 1.4）。
//
// 防的回归：
//   ① revision 冲突时**改了库**（乐观锁形同虚设）
//   ② 「恢复继承」不幂等（点两次报错）
//   ③ 坏 json 让读出崩
//   ④ saveSessionPatch 跳过白名单校验（非法字段落库）
//   ⑤ sessionId 前缀判断写死（账号改了前缀就认不出 QQ 会话）
//
// 跑法：node test/session-config-db.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ensureSessionConfigTable,
  readSessionConfig,
  writeSessionConfig,
  resetSessionConfig,
  listSessionConfigs,
  saveSessionPatch,
  isQqSession,
  DEFAULT_SESSION_PREFIX,
  humanizeDbError,
} from '../src/session-config-db.js';
import { SCHEMA_VERSION } from '../src/session-config.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    const ret = fn();
    if (ret && typeof ret.then === 'function') throw new Error('本文件用同步 t()');
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/** 每个用例一个干净库 */
function withDb(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-'));
  const db = new DatabaseSync(path.join(dir, 't.db'), { allowExtension: true });
  try {
    ensureSessionConfigTable(db);
    return fn(db);
  } finally {
    try { db.close(); } catch { /* 已关 */ }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const SID = 'qqtest-2751722562-g-914841492';

console.log('=== 建表与读 ===');

t('空库读 → exists:false，patch 是空对象', () => withDb((db) => {
  const r = readSessionConfig(db, SID);
  assert.strictEqual(r.exists, false);
  assert.deepStrictEqual(r.patch, {});
  assert.strictEqual(r.revision, 0);
}));

t('建表是幂等的（重复调用不炸）', () => withDb((db) => {
  ensureSessionConfigTable(db);
  ensureSessionConfigTable(db);
  assert.deepStrictEqual(readSessionConfig(db, SID).patch, {});
}));

console.log('\n=== 写与 revision ===');

t('首次写 → revision 1', () => withDb((db) => {
  const r = writeSessionConfig(db, SID, { probability: 0.3 }, 0);
  assert.strictEqual(r.revision, 1);
  const back = readSessionConfig(db, SID);
  assert.strictEqual(back.exists, true);
  assert.strictEqual(back.patch.probability, 0.3);
  assert.strictEqual(back.revision, 1);
  assert.strictEqual(back.schemaVersion, SCHEMA_VERSION);
}));

t('连续写 → revision 递增', () => withDb((db) => {
  writeSessionConfig(db, SID, { probability: 0.3 }, 0);
  const r2 = writeSessionConfig(db, SID, { probability: 0.5 }, 1);
  assert.strictEqual(r2.revision, 2);
}));

t('**revision 不匹配 → 抛 conflict，且库没变**', () => withDb((db) => {
  writeSessionConfig(db, SID, { probability: 0.3 }, 0);
  const before = readSessionConfig(db, SID);

  assert.throws(
    () => writeSessionConfig(db, SID, { probability: 0.9 }, 99),
    (e) => e.code === 'conflict',
  );

  const after = readSessionConfig(db, SID);
  assert.deepStrictEqual(after.patch, before.patch, '冲突时不该改库');
  assert.strictEqual(after.revision, before.revision, '冲突时 revision 不该变');
}));

t('expectedRevision=0 但库里已有记录 → 冲突（防覆盖别人刚写的新记录）', () => withDb((db) => {
  writeSessionConfig(db, SID, { probability: 0.3 }, 0);
  assert.throws(() => writeSessionConfig(db, SID, { probability: 0.9 }, 0), (e) => e.code === 'conflict');
}));

t('不同会话互不影响', () => withDb((db) => {
  writeSessionConfig(db, SID, { probability: 0.3 }, 0);
  writeSessionConfig(db, 'qqtest-1-g-2', { probability: 0.9 }, 0);
  assert.strictEqual(readSessionConfig(db, SID).patch.probability, 0.3);
  assert.strictEqual(readSessionConfig(db, 'qqtest-1-g-2').patch.probability, 0.9);
}));

t('updated_at 是 Unix 毫秒', () => withDb((db) => {
  const t0 = Date.now();
  writeSessionConfig(db, SID, {}, 0);
  const back = readSessionConfig(db, SID);
  assert.ok(back.updatedAt >= t0, 'updated_at 应该是毫秒时间戳');
  assert.ok(back.updatedAt < t0 + 10000);
}));

console.log('\n=== 恢复继承（reset） ===');

t('reset 删掉记录', () => withDb((db) => {
  writeSessionConfig(db, SID, { probability: 0.3 }, 0);
  assert.deepStrictEqual(resetSessionConfig(db, SID), { deleted: true });
  assert.strictEqual(readSessionConfig(db, SID).exists, false);
}));

t('**reset 幂等**（点两次不报错）', () => withDb((db) => {
  writeSessionConfig(db, SID, { probability: 0.3 }, 0);
  resetSessionConfig(db, SID);
  assert.deepStrictEqual(resetSessionConfig(db, SID), { deleted: false });
}));

t('reset 带 revision 时也校验冲突', () => withDb((db) => {
  writeSessionConfig(db, SID, { probability: 0.3 }, 0);
  assert.throws(() => resetSessionConfig(db, SID, 99), (e) => e.code === 'conflict');
  assert.strictEqual(readSessionConfig(db, SID).exists, true, '冲突时不该删');
}));

t('reset 后可以重新写（revision 从 1 开始）', () => withDb((db) => {
  writeSessionConfig(db, SID, { probability: 0.3 }, 0);
  resetSessionConfig(db, SID);
  const r = writeSessionConfig(db, SID, { probability: 0.7 }, 0);
  assert.strictEqual(r.revision, 1);
}));

console.log('\n=== 坏数据与健壮性 ===');

t('**库里的 json 坏掉时读出不崩**（当空覆盖）', () => withDb((db) => {
  db.prepare(
    'INSERT INTO session_config (session_id, schema_version, json, revision, updated_at) VALUES (?,?,?,?,?)',
  ).run(SID, 1, '{坏掉的', 3, Date.now());
  const r = readSessionConfig(db, SID);
  assert.deepStrictEqual(r.patch, {});
  assert.strictEqual(r.exists, true);
  assert.strictEqual(r.revision, 3);
}));

t('json 是数组时也当空覆盖', () => withDb((db) => {
  db.prepare(
    'INSERT INTO session_config (session_id, schema_version, json, revision, updated_at) VALUES (?,?,?,?,?)',
  ).run(SID, 1, '[1,2,3]', 1, Date.now());
  assert.deepStrictEqual(readSessionConfig(db, SID).patch, {});
}));

t('listSessionConfigs 只列结构（含 keys）', () => withDb((db) => {
  writeSessionConfig(db, SID, { probability: 0.3, burstMax: 3 }, 0);
  const list = listSessionConfigs(db);
  assert.strictEqual(list.length, 1);
  assert.strictEqual(list[0].sessionId, SID);
  assert.deepStrictEqual(list[0].keys.sort(), ['burstMax', 'probability']);
}));

console.log('\n=== saveSessionPatch：白名单 + 冲突 ===');

t('**非法字段被丢弃、不落库**', () => withDb((db) => {
  const r = saveSessionPatch(db, SID, { probability: 0.3, wsUrl: 'ws://evil' }, 0);
  assert.strictEqual(r.revision, 1);
  assert.ok(r.dropped.some((d) => d.key === 'wsUrl'));
  const back = readSessionConfig(db, SID);
  assert.strictEqual(back.patch.wsUrl, undefined, 'wsUrl 不该落库');
  assert.strictEqual(back.patch.probability, 0.3);
}));

t('**有整包错误时不写库**（空兜底话术）', () => withDb((db) => {
  const r = saveSessionPatch(db, SID, { fallbackReplies: [] }, 0);
  assert.strictEqual(r.revision, null);
  assert.ok(r.errors.length > 0);
  assert.strictEqual(readSessionConfig(db, SID).exists, false, '有错误时不该落库');
}));

t('**保存是合并而不是整体替换**（2026-11-25 修的真 bug）', () => withDb((db) => {
  // 库里先有 probability 的覆盖
  writeSessionConfig(db, SID, { probability: 0.5 }, 0);

  // 用户只改了 burstMax，前端只提交这一项
  const r = saveSessionPatch(db, SID, { burstMax: 3 }, 1);
  assert.strictEqual(r.revision, 2);

  const back = readSessionConfig(db, SID);
  assert.strictEqual(back.patch.burstMax, 3, '新改动要进去');
  assert.strictEqual(back.patch.probability, 0.5, '**原有的覆盖被冲掉了** —— 这就是那个 bug');
}));

t('**null 删除单个字段的覆盖**（恢复继承）', () => withDb((db) => {
  writeSessionConfig(db, SID, { probability: 0.5, burstMax: 3 }, 0);
  saveSessionPatch(db, SID, { probability: null }, 1);
  const back = readSessionConfig(db, SID);
  assert.strictEqual(back.patch.probability, undefined, 'probability 的覆盖该被删掉');
  assert.strictEqual(back.patch.burstMax, 3, '别的覆盖要留着');
}));

t('删到空对象时记录还在，但 patch 为空', () => withDb((db) => {
  writeSessionConfig(db, SID, { probability: 0.5 }, 0);
  saveSessionPatch(db, SID, { probability: null }, 1);
  const back = readSessionConfig(db, SID);
  assert.deepStrictEqual(back.patch, {});
  assert.strictEqual(back.exists, true);
}));

t('冲突时 saveSessionPatch 抛错（不吞掉）', () => withDb((db) => {
  writeSessionConfig(db, SID, { probability: 0.3 }, 0);
  assert.throws(() => saveSessionPatch(db, SID, { probability: 0.9 }, 99), (e) => e.code === 'conflict');
}));

console.log('\n=== isQqSession：前缀判断 ===');

t('默认前缀 qqb- 认得', () => {
  assert.strictEqual(isQqSession('qqb-123-g-456'), true);
  assert.strictEqual(DEFAULT_SESSION_PREFIX, 'qqb-');
});

t('测试前缀 qqtest- 认得', () => {
  assert.strictEqual(isQqSession('qqtest-123-p-456'), true);
});

t('**账号自定义前缀也认得**（不能写死）', () => {
  assert.strictEqual(isQqSession('mybot-123-g-456', ['mybot-']), true);
  assert.strictEqual(isQqSession('mybot-123-g-456'), false, '不传前缀时不该认');
});

t('普通会话认不出', () => {
  for (const id of ['abc', '', null, undefined, 'session-1', 'qq-1']) {
    assert.strictEqual(isQqSession(id), false, `${id} 不该被认成 QQ 会话`);
  }
});

console.log('\n=== DB 不可用时的降级（002 Task 5.2）===');

t('**SQLITE_CANTOPEN → 人话说「打不开」**', () => {
  const r = humanizeDbError(new Error('SQLITE_CANTOPEN: unable to open database file'));
  assert.strictEqual(r.code, 'db-unavailable');
  assert.ok(r.message.includes('打不开'));
  assert.strictEqual(r.recoverable, true, '聊天不受影响 = 可恢复');
});

t('权限错误（EPERM/EACCES）也归到「打不开」', () => {
  assert.strictEqual(humanizeDbError(new Error('EPERM: operation not permitted')).code, 'db-unavailable');
  assert.strictEqual(humanizeDbError(new Error('EACCES: permission denied')).code, 'db-unavailable');
});

t('只读库 → 提示检查权限', () => {
  const r = humanizeDbError(new Error('attempt to write a readonly database'));
  assert.strictEqual(r.code, 'db-readonly');
  assert.ok(r.message.includes('权限'));
});

t('损坏 → 提示可以删库重建，并警告会丢数据', () => {
  const r = humanizeDbError(new Error('SQLITE_CORRUPT: database disk image is malformed'));
  assert.strictEqual(r.code, 'db-corrupt');
  assert.ok(r.message.includes('删掉'), '要告诉用户怎么办');
  assert.ok(r.message.includes('丢'), '也要警告代价');
});

t('磁盘满', () => {
  assert.strictEqual(humanizeDbError(new Error('database or disk is full')).code, 'db-full');
  assert.strictEqual(humanizeDbError(new Error('ENOSPC: no space left')).code, 'db-full');
});

t('锁住 → 提示稍后再试（不是坏了）', () => {
  const r = humanizeDbError(new Error('database is locked'));
  assert.strictEqual(r.code, 'db-busy');
  assert.ok(r.message.includes('稍等'));
});

t('**未知错误也给得出人话**（不能空手返回）', () => {
  const r = humanizeDbError(new Error('something weird'));
  assert.strictEqual(r.code, 'db-error');
  assert.ok(r.message.length > 0);
  assert.strictEqual(r.recoverable, true);
});

t('**humanizeDbError 永不抛错**（null / 字符串 / 对象都行）', () => {
  for (const bad of [null, undefined, '', 'plain string', { foo: 1 }, 42]) {
    const r = humanizeDbError(bad);
    assert.ok(typeof r.message === 'string' && r.message.length > 0, '输入 ' + JSON.stringify(bad));
    assert.ok(typeof r.code === 'string');
  }
});

t('**所有 DB 错误都标 recoverable**（聊天永远不受影响）', () => {
  const samples = [
    'SQLITE_CANTOPEN: x', 'readonly database', 'malformed', 'disk is full',
    'database is locked', 'whatever',
  ];
  for (const msg of samples) {
    assert.strictEqual(humanizeDbError(new Error(msg)).recoverable, true, msg);
  }
});

t('**库关掉之后再操作 → 抛出而不是静默返回空**', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-closed-'));
  const db = new DatabaseSync(path.join(dir, 't.db'), { allowExtension: true });
  ensureSessionConfigTable(db);
  writeSessionConfig(db, SID, { probability: 0.3 }, 0);
  db.close();

  // 关闭后再读应该抛（调用方据此降级），而不是返回「空配置」假装正常
  assert.throws(
    () => readSessionConfig(db, SID),
    (e) => {
      const h = humanizeDbError(e);
      assert.ok(h.message.length > 0);
      return true;
    },
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
