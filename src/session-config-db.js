// 会话级配置的 SQLite 读写（002 Task 1.4）。
//
// 与 `session-config.js` 的分工：
//   `session-config.js`     纯函数（白名单/合并/迁移），可脱离 DB 单测
//   `session-config-db.js`  这个文件：只管建表与 CRUD
//
// 表结构见 `docs/standards/data.md` 与 design.md：
//   session_config(session_id PK, schema_version, json, revision, updated_at)
//
// 两条与 `sticker-db.js` 一致的约定：
//   - 驱动 `node:sqlite` 的 `DatabaseSync`，必须 `{ allowExtension: true }`
//   - 时间一律存 **Unix 毫秒整数**，不存字符串

import { SCHEMA_VERSION, sanitize } from './session-config.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS session_config (
  session_id     TEXT PRIMARY KEY,
  schema_version INTEGER NOT NULL DEFAULT 1,
  json           TEXT NOT NULL,
  revision       INTEGER NOT NULL DEFAULT 1,
  updated_at     INTEGER NOT NULL
);
`;

/**
 * 会话 id 的合法前缀。
 *
 * 默认 `qqb-`，测试用 `qqtest-`。账号级可以让用户改前缀
 * （`accounts[].sessionPrefix`），所以这里用「受支持的前缀集合」而不是硬编码一个。
 */
export const DEFAULT_SESSION_PREFIX = 'qqb-';

/**
 * 判断是不是 QQ 会话（REQ-1 的 AC3：非 QQ 会话不该出现配置页）。
 *
 * @param {string} sessionId
 * @param {string[]} [prefixes] 额外允许的前缀（来自各账号的 sessionPrefix）
 * @returns {boolean}
 */
export function isQqSession(sessionId, prefixes) {
  const id = String(sessionId ?? '').trim();
  if (!id) return false;
  const list = new Set([DEFAULT_SESSION_PREFIX, 'qqtest-']);
  for (const p of Array.isArray(prefixes) ? prefixes : []) {
    const v = String(p ?? '').trim();
    if (v) list.add(v);
  }
  for (const p of list) {
    if (id.startsWith(p)) return true;
  }
  return false;
}

/**
 * 打开（必要时创建）会话配置库。
 *
 * @param {import('node:sqlite').DatabaseSync} db  已经打开的库（与表情库共用同一个 .db 文件）
 * @returns {import('node:sqlite').DatabaseSync}
 */
export function ensureSessionConfigTable(db) {
  db.exec(SCHEMA);
  return db;
}

/**
 * 读一个会话的覆盖。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} sessionId
 * @returns {{ patch: object, revision: number, schemaVersion: number, updatedAt: number, exists: boolean }}
 */
export function readSessionConfig(db, sessionId) {
  const row = db
    .prepare('SELECT session_id, schema_version, json, revision, updated_at FROM session_config WHERE session_id = ?')
    .get(String(sessionId));

  if (!row) {
    return { patch: {}, revision: 0, schemaVersion: SCHEMA_VERSION, updatedAt: 0, exists: false };
  }

  let patch = {};
  try {
    const parsed = JSON.parse(row.json || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) patch = parsed;
  } catch {
    // 坏数据当空覆盖 —— 但**不能**因此把用户原有配置删掉，
    // 所以这里只影响「这次读」，写的时候会用新 json 覆盖掉坏数据。
    patch = {};
  }

  return {
    patch,
    revision: Number(row.revision ?? 0),
    schemaVersion: Number(row.schema_version ?? 1),
    updatedAt: Number(row.updated_at ?? 0),
    exists: true,
  };
}

/**
 * 保存一个会话的覆盖（整体替换该会话的 patch）。
 *
 * 乐观锁：`expectedRevision` 与库里不一致就抛 `ConflictError`，
 * **且不改库**（UI 提示「已被别处修改」）。
 *
 * `expectedRevision === 0` 表示「我读的时候还没有记录」，此时若库里已经有就冲突。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} sessionId
 * @param {object} patch   已经过 sanitize 的稀疏 patch
 * @param {number} expectedRevision
 * @returns {{ revision: number }}
 * @throws {Error} code === 'conflict' 时是并发冲突
 */
export function writeSessionConfig(db, sessionId, patch, expectedRevision) {
  const id = String(sessionId);
  const cur = readSessionConfig(db, id);
  const expected = Number(expectedRevision ?? 0);

  if (cur.revision !== expected) {
    const err = new Error(
      `这个会话的配置已被别处修改（你基于第 ${expected} 版，现在是第 ${cur.revision} 版），请刷新后重试`,
    );
    err.code = 'conflict';
    throw err;
  }

  const nextRev = cur.revision + 1;
  const now = Date.now();
  const json = JSON.stringify(patch ?? {});

  if (!cur.exists) {
    db.prepare(
      'INSERT INTO session_config (session_id, schema_version, json, revision, updated_at) VALUES (?, ?, ?, ?, ?)',
    ).run(id, SCHEMA_VERSION, json, nextRev, now);
  } else {
    db.prepare(
      'UPDATE session_config SET schema_version = ?, json = ?, revision = ?, updated_at = ? WHERE session_id = ?',
    ).run(SCHEMA_VERSION, json, nextRev, now, id);
  }

  return { revision: nextRev };
}

/**
 * 清除一个会话的所有覆盖（「恢复继承值」）。
 *
 * 幂等：不存在也返回成功（`deleted:false`），避免用户点两次看到报错。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} sessionId
 * @param {number} [expectedRevision] 不传则不做乐观锁检查
 * @returns {{ deleted: boolean }}
 */
export function resetSessionConfig(db, sessionId, expectedRevision) {
  const id = String(sessionId);
  const cur = readSessionConfig(db, id);
  if (!cur.exists) return { deleted: false };

  if (expectedRevision !== undefined && expectedRevision !== null) {
    const expected = Number(expectedRevision);
    if (cur.revision !== expected) {
      const err = new Error(
        `这个会话的配置已被别处修改（你基于第 ${expected} 版，现在是第 ${cur.revision} 版），请刷新后重试`,
      );
      err.code = 'conflict';
      throw err;
    }
  }

  db.prepare('DELETE FROM session_config WHERE session_id = ?').run(id);
  return { deleted: true };
}

/**
 * 列出所有有覆盖的会话（调试/排查用）。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {Array<{ sessionId: string, revision: number, updatedAt: number, keys: string[] }>}
 */
export function listSessionConfigs(db) {
  const rows = db
    .prepare('SELECT session_id, json, revision, updated_at FROM session_config ORDER BY updated_at DESC')
    .all();
  return rows.map((r) => {
    let keys = [];
    try {
      const p = JSON.parse(r.json || '{}');
      if (p && typeof p === 'object') keys = Object.keys(p);
    } catch {
      /* 坏数据当空 */
    }
    return {
      sessionId: String(r.session_id),
      revision: Number(r.revision ?? 0),
      updatedAt: Number(r.updated_at ?? 0),
      keys,
    };
  });
}

/**
 * 便捷封装：sanitize + **合并** + 写库。
 *
 * ⚠️ 2026-11-25 修了一个真 bug：原来是「整体替换」——
 * 库里已有 `{probability:0.5}`，用户只改了 `burstMax`，前端提交 `{burstMax:3}`，
 * 写库时把 json 整个换掉，**probability 的覆盖就丢了**。
 * 现在改成：读出现有 patch → 合成本次改动 → 应用删除标记 → 写回。
 *
 * UI 侧永远走这个，就不会漏掉白名单校验与合并语义。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} sessionId
 * @param {object} rawPatch 用户提交的 patch（可含非法字段；`null` 值表示删除该覆盖）
 * @param {number} expectedRevision
 * @returns {{ revision: number|null, patch: object, merged: object, deletions: string[], dropped: Array, errors: string[] }}
 */
export function saveSessionPatch(db, sessionId, rawPatch, expectedRevision) {
  const { patch, deletions, dropped, errors } = sanitize(rawPatch);
  // 有「必须整包拒绝」的问题时直接返回，不写库
  if (errors.length) return { revision: null, patch, merged: {}, deletions, dropped, errors };

  const cur = readSessionConfig(db, sessionId);
  const merged = { ...cur.patch, ...patch };
  for (const k of deletions) delete merged[k];

  const { revision } = writeSessionConfig(db, sessionId, merged, expectedRevision);
  return { revision, patch, merged, deletions, dropped, errors: [] };
}

/**
 * 把 SQLite 的技术错误翻成人话（002 Task 5.2）。
 *
 * **永不抛错**，拿不到 message 也能返回一句能看的话。
 *
 * 为什么要分类：DB 挂掉时用户只看到「读写失败」会以为整个插件坏了，
 * 实际上聊天链路完全不受影响（`effectiveFor` 会降级为按全局判定）。
 * 分出「打不开 / 只读 / 损坏 / 满 / 锁住」才能告诉他该怎么修。
 *
 * @param {unknown} e
 * @returns {{ message: string, code: string, recoverable: boolean }}
 *   `recoverable` 为真的意思是「聊天照常，只是配置改不了」
 */
export function humanizeDbError(e) {
  const raw = String(e?.message ?? e ?? '').trim();

  if (/SQLITE_CANTOPEN|unable to open|EPERM|EACCES/i.test(raw)) {
    return {
      message: '会话配置库打不开（文件被占用，或进程没有该目录的读写权限）',
      code: 'db-unavailable',
      recoverable: true,
    };
  }
  if (/SQLITE_READONLY|readonly database/i.test(raw)) {
    return {
      message: '会话配置库是只读的（检查 qq-bridge/sticker.db 的文件权限）',
      code: 'db-readonly',
      recoverable: true,
    };
  }
  if (/SQLITE_CORRUPT|malformed|not a database/i.test(raw)) {
    return {
      message:
        '会话配置库损坏了。可以删掉 <profile>/qq-bridge/sticker.db 让它重建，' +
        '但那样表情库和所有会话配置都会丢',
      code: 'db-corrupt',
      recoverable: true,
    };
  }
  if (/SQLITE_FULL|database or disk is full|ENOSPC/i.test(raw)) {
    return { message: '磁盘满了，写不进配置', code: 'db-full', recoverable: true };
  }
  if (/SQLITE_BUSY|database is locked/i.test(raw)) {
    return {
      message: '配置库被别的操作锁住了，稍等一下再试',
      code: 'db-busy',
      recoverable: true,
    };
  }

  return {
    message: raw ? `会话配置读写失败：${raw.slice(0, 160)}` : '会话配置读写失败（原因未知）',
    code: 'db-error',
    recoverable: true,
  };
}