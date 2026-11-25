// 调试记录的建表与读写（002 Task 7.3）。
//
// 拆两张表的理由（design-debug.md）：
//   列表要显示「第 N 轮 · 3 条消息 · 调了 search · 2.1s」—— 全在 llm_call 里
//   点开某一行才需要 system/messages/response 全文
//   不拆的话，翻页会把几十 MB 的 payload 一起读出来
//
// 保留策略：
//   - 每会话最近 500 轮
//   - `trace` 档单会话 payload 累计超 50MB → 自动降到 `debug` 并在调试栏提示
//     （防「开了 trace 忘关把盘写满」）

import { DEBUG_LEVELS } from './llm-tap.js';

/** 每会话保留多少轮 */
export const MAX_ROWS_PER_SESSION = 500;

/** trace 档单会话 payload 上限（字节） */
export const MAX_TRACE_PAYLOAD_BYTES = 50 * 1024 * 1024;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS llm_call (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id    TEXT NOT NULL,
  turn          INTEGER,
  step          INTEGER,
  provider      TEXT NOT NULL DEFAULT '',
  model         TEXT NOT NULL DEFAULT '',
  purpose       TEXT NOT NULL DEFAULT '',
  debug_level   TEXT NOT NULL,
  roles         TEXT NOT NULL DEFAULT '[]',
  tool_names    TEXT NOT NULL DEFAULT '[]',
  tool_calls    TEXT NOT NULL DEFAULT '[]',
  finish_reason TEXT,
  input_tokens  INTEGER,
  output_tokens INTEGER,
  error         TEXT,
  started_at    INTEGER NOT NULL,
  ended_at      INTEGER NOT NULL,
  duration_ms   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_llm_call_session ON llm_call(session_id, started_at DESC);

CREATE TABLE IF NOT EXISTS llm_call_payload (
  call_id       INTEGER PRIMARY KEY,
  system_prompt TEXT NOT NULL DEFAULT '',
  messages      TEXT NOT NULL DEFAULT '',
  response      TEXT NOT NULL DEFAULT ''
);
`;

/**
 * 建表（幂等）。
 *
 * ⚠️ `PRAGMA foreign_keys = ON` 必须开：`llm_call_payload` 靠外键级联删除。
 * node:sqlite 默认不开，不开的话删 llm_call 会留下孤儿 payload 行，
 * 库会越用越大且统计 payload 体积时算到已删除的调用上。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function ensureLlmCallTables(db) {
  // 每次连接都要设（PRAGMA 是连接级的，不是库级的）
  try {
    db.exec('PRAGMA foreign_keys = ON');
  } catch {
    /* 老版本可能不支持，退化成手动删 payload */
  }
  db.exec(SCHEMA);
  return db;
}

/**
 * 算某个会话的 payload 总量（字节）。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} sessionId
 */
export function payloadBytesOf(db, sessionId) {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(LENGTH(p.system_prompt) + LENGTH(p.messages) + LENGTH(p.response)), 0) AS n
       FROM llm_call_payload p
       JOIN llm_call c ON c.id = p.call_id
       WHERE c.session_id = ?`,
    )
    .get(String(sessionId));
  return Number(row?.n ?? 0);
}

/**
 * 写一条调用记录。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {object} row      buildCallRow() 的结果
 * @param {object|null} payload  buildPayload() 的结果（info 档是 null）
 * @param {{prune?: boolean}} [opts] `prune:false` 可跳过保留策略（批量导入时用）
 * @returns {{ id: number, degradedFrom?: string }}
 *   `degradedFrom` 有值时表示「因为超限，这次从 trace 降级了」
 */
export function insertCall(db, row, payload, opts = {}) {
  let level = String(row.debugLevel ?? 'info');
  let degradedFrom;

  // trace 超限 → 本次降到 debug（不删历史，只是不再往里塞大块）
  if (level === 'trace' && payload) {
    const used = payloadBytesOf(db, row.sessionId);
    if (used >= MAX_TRACE_PAYLOAD_BYTES) {
      degradedFrom = 'trace';
      level = 'debug';
      // 降级后按 debug 的样子存（system 摘要 + 截断）
      payload = {
        systemPrompt: `len=${String(payload.systemPrompt ?? '').length}（trace 超限已降级，原文未存）`,
        messages: clipForDb(String(payload.messages ?? '')),
        response: clipForDb(String(payload.response ?? '')),
      };
    }
  }

  const info = db
    .prepare(
      `INSERT INTO llm_call
        (session_id, turn, step, provider, model, purpose, debug_level,
         roles, tool_names, tool_calls, finish_reason, input_tokens, output_tokens,
         error, started_at, ended_at, duration_ms)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(
      String(row.sessionId ?? ''),
      row.turn ?? null,
      row.step ?? null,
      String(row.provider ?? ''),
      String(row.model ?? ''),
      String(row.purpose ?? ''),
      level,
      String(row.roles ?? '[]'),
      String(row.toolNames ?? '[]'),
      String(row.toolCalls ?? '[]'),
      row.finishReason ?? null,
      row.inputTokens ?? null,
      row.outputTokens ?? null,
      row.error ?? null,
      Number(row.startedAt ?? Date.now()),
      Number(row.endedAt ?? Date.now()),
      Number(row.durationMs ?? 0),
    );

  const id = Number(info.lastInsertRowid);

  if (payload) {
    db.prepare(
      'INSERT INTO llm_call_payload (call_id, system_prompt, messages, response) VALUES (?,?,?,?)',
    ).run(
      id,
      String(payload.systemPrompt ?? ''),
      String(payload.messages ?? ''),
      String(payload.response ?? ''),
    );
  }

  if (opts.prune !== false) pruneSession(db, String(row.sessionId ?? ''));
  return { id, ...(degradedFrom ? { degradedFrom } : {}) };
}

/** debug 档落库前的兜底截断（与 llm-tap 的 clip 同义，但这里不引依赖） */
function clipForDb(text, limit = 500) {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}…[truncated ${text.length - limit} chars]`;
}

/**
 * 保留策略：只留最近 N 轮。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} sessionId
 * @param {number} [keep]
 * @returns {{ removed: number }}
 */
export function pruneSession(db, sessionId, keep = MAX_ROWS_PER_SESSION) {
  const acc = String(sessionId);
  // 找出该保留边界之外的行（按 started_at 倒序，第 keep+1 行之后的全删）
  const rows = db
    .prepare('SELECT id FROM llm_call WHERE session_id = ? ORDER BY started_at DESC, id DESC')
    .all(acc);
  if (rows.length <= keep) return { removed: 0 };

  const victims = rows.slice(keep).map((r) => Number(r.id));
  const delPayload = db.prepare('DELETE FROM llm_call_payload WHERE call_id = ?');
  const delCall = db.prepare('DELETE FROM llm_call WHERE id = ?');
  for (const id of victims) {
    // 手动删 payload：即使 PRAGMA foreign_keys 没生效也不会留孤儿
    try {
      delPayload.run(id);
    } catch {
      /* 没有 payload 行 */
    }
    delCall.run(id);
  }
  return { removed: victims.length };
}

/**
 * 列表（**不 JOIN payload** —— 这是拆表的意义）。
 *
 * @returns {Array<object>}
 */
export function listCalls(db, sessionId, limit = 50) {
  const rows = db
    .prepare(
      `SELECT id, session_id, turn, step, provider, model, purpose, debug_level,
              roles, tool_names, tool_calls, finish_reason, input_tokens, output_tokens,
              error, started_at, ended_at, duration_ms
       FROM llm_call WHERE session_id = ?
       ORDER BY started_at DESC, id DESC LIMIT ?`,
    )
    .all(String(sessionId), Math.max(1, Math.min(500, Number(limit) || 50)));

  return rows.map((r) => ({
    id: Number(r.id),
    sessionId: String(r.session_id),
    turn: r.turn === null ? null : Number(r.turn),
    step: r.step === null ? null : Number(r.step),
    provider: String(r.provider),
    model: String(r.model),
    purpose: String(r.purpose),
    debugLevel: String(r.debug_level),
    roles: safeJson(r.roles, []),
    toolNames: safeJson(r.tool_names, []),
    toolCalls: safeJson(r.tool_calls, []),
    finishReason: r.finish_reason === null ? null : String(r.finish_reason),
    inputTokens: r.input_tokens === null ? null : Number(r.input_tokens),
    outputTokens: r.output_tokens === null ? null : Number(r.output_tokens),
    error: r.error === null ? null : String(r.error),
    startedAt: Number(r.started_at),
    endedAt: Number(r.ended_at),
    durationMs: Number(r.duration_ms),
  }));
}

/**
 * 单条详情（含 payload）。
 *
 * @returns {object|null}
 */
export function getCall(db, id) {
  const r = db
    .prepare(
      `SELECT c.*, p.system_prompt, p.messages, p.response
       FROM llm_call c LEFT JOIN llm_call_payload p ON p.call_id = c.id
       WHERE c.id = ?`,
    )
    .get(Number(id));
  if (!r) return null;

  const base = listCalls(db, String(r.session_id), 500).find((x) => x.id === Number(id));
  return {
    ...(base ?? { id: Number(r.id), sessionId: String(r.session_id) }),
    // payload 可能为 null（info 档 / 已降级）
    payload:
      r.system_prompt === null && r.messages === null && r.response === null
        ? null
        : {
            systemPrompt: String(r.system_prompt ?? ''),
            messages: String(r.messages ?? ''),
            response: String(r.response ?? ''),
          },
  };
}

/** 清空某个会话的全部记录（调试栏的「清空本会话」） */
export function clearSession(db, sessionId) {
  const acc = String(sessionId);
  const ids = db.prepare('SELECT id FROM llm_call WHERE session_id = ?').all(acc).map((r) => Number(r.id));
  const delPayload = db.prepare('DELETE FROM llm_call_payload WHERE call_id = ?');
  const delCall = db.prepare('DELETE FROM llm_call WHERE id = ?');
  for (const id of ids) {
    try {
      delPayload.run(id);
    } catch {
      /* 没有 payload */
    }
    delCall.run(id);
  }
  return { removed: ids.length };
}

/** 统计（调试栏顶部：本会话记了多少轮、占多少空间、当前档位） */
export function statsOf(db, sessionId) {
  const acc = String(sessionId);
  const n = db.prepare('SELECT COUNT(*) AS n FROM llm_call WHERE session_id = ?').get(acc)?.n ?? 0;
  const byLevel = db
    .prepare('SELECT debug_level AS lv, COUNT(*) AS n FROM llm_call WHERE session_id = ? GROUP BY debug_level')
    .all(acc);
  const levels = {};
  for (const r of byLevel) levels[String(r.lv)] = Number(r.n);
  return {
    total: Number(n),
    byLevel: levels,
    payloadBytes: payloadBytesOf(db, acc),
    limitRows: MAX_ROWS_PER_SESSION,
    limitBytes: MAX_TRACE_PAYLOAD_BYTES,
  };
}

/** 合法级别判定（给 UI / 接口做参数校验） */
export function isDebugLevel(v) {
  return DEBUG_LEVELS.includes(String(v));
}

function safeJson(text, fallback) {
  try {
    const v = JSON.parse(text);
    return v ?? fallback;
  } catch {
    return fallback;
  }
}
