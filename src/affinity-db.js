// 喜恶评分的本地存储（SQLite）。
//
// ## 为什么要本地存
//
// 记忆库那边只有 `memory_attention`（关注度 0..1），**存不下 -1..1 的原始喜恶**。
// 而「为什么给这个人 0.6」需要能回看 —— 否则过一阵没人知道这个分数怎么来的。
//
// 所以：**原始分数 + 理由存在本地**，关注度按公式算出来再同步给记忆库。
//
// ## 为什么按 (account, subject) 做主键
//
// 同一个人在不同账号眼里应该可以是不同分数（不同群、不同交集）。
// 而且「重打分」应该是覆盖而不是追加 —— 分数是**当前状态**，不是流水账。
// 历史流水看 `updated_at` + 日志即可（不单独建流水表，避免无限膨胀）。
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS affinity (
  account    TEXT NOT NULL,
  subject    TEXT NOT NULL,
  score      REAL NOT NULL DEFAULT 0,
  note       TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (account, subject)
);
CREATE INDEX IF NOT EXISTS idx_affinity_account ON affinity(account);
`;

/** 打开（必要时建表）。传入已有连接则直接补 schema。 */
export function ensureAffinitySchema(db) {
  db.exec(SCHEMA);
  return db;
}

/** 打开一个独立的喜恶库文件（测试/工具用；插件里复用主库连接） */
export function openAffinityDb(file) {
  const db = new DatabaseSync(file);
  ensureAffinitySchema(db);
  return db;
}

/**
 * 写入/覆盖一条喜恶。
 *
 * @param {DatabaseSync} db
 * @param {string} account
 * @param {string} subject
 * @param {number} score    -1..1
 * @param {string} [note]
 * @returns {void}
 */
export function upsertAffinity(db, account, subject, score, note = '') {
  const a = String(account ?? '').trim();
  const s = String(subject ?? '').trim();
  if (!a || !s) return;
  const n = Number(score);
  const v = Number.isFinite(n) ? Math.min(1, Math.max(-1, n)) : 0;
  db.prepare(
    `INSERT INTO affinity (account, subject, score, note, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(account, subject) DO UPDATE SET
       score = excluded.score,
       note = excluded.note,
       updated_at = excluded.updated_at`,
  ).run(a, s, v, String(note ?? '').slice(0, 200), Date.now());
}

/**
 * 读某个账号的全部喜恶（按分数绝对值降序 —— 印象深的排前面）。
 *
 * @param {DatabaseSync} db
 * @param {string} account
 * @returns {Array<{subject: string, score: number, note: string, updatedAt: number}>}
 */
export function listAffinity(db, account) {
  const a = String(account ?? '').trim();
  if (!a) return [];
  const rows = db
    .prepare(
      `SELECT subject, score, note, updated_at FROM affinity
       WHERE account = ? ORDER BY ABS(score) DESC, updated_at DESC`,
    )
    .all(a);
  return rows.map((r) => ({
    subject: String(r.subject ?? ''),
    score: Number(r.score ?? 0),
    note: String(r.note ?? ''),
    updatedAt: Number(r.updated_at ?? 0),
  }));
}

/**
 * 读单个对象的喜恶（没有则返回 null）。
 *
 * @param {DatabaseSync} db
 * @param {string} account
 * @param {string} subject
 */
export function getAffinity(db, account, subject) {
  const a = String(account ?? '').trim();
  const s = String(subject ?? '').trim();
  if (!a || !s) return null;
  const r = db
    .prepare(`SELECT subject, score, note, updated_at FROM affinity WHERE account = ? AND subject = ?`)
    .get(a, s);
  if (!r) return null;
  return {
    subject: String(r.subject ?? ''),
    score: Number(r.score ?? 0),
    note: String(r.note ?? ''),
    updatedAt: Number(r.updated_at ?? 0),
  };
}
