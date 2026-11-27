// 表情库（SQLite）—— 007 REQ-10 的存储层。
//
// 为什么用 SQLite 而不是 JSON 文件：
//   表情条目有结构（account / note / tags / source），要按账号过滤、按标签聚合。
//   旧版用 JSON 全量读写，文件一大就每次都要解析整个文件。
//
// 为什么 note 和 tags 分开：
//   `note` 是场景描述（主索引，视觉模型或人工写），`tags` 是从 note 用**本地词典**
//   推断出的粗分类。两者来源不同、更新频率不同，混在一起会让「重建分类」
//   意外改掉「重建描述」的成果。
//
// ⚠️ `note_source` 决定「重建描述」能不能覆盖：
//   auto   = 视觉模型生成，可以被下一次重建覆盖
//   manual = 人工手写，**绝不覆盖**（那是用户的作品）
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sticker (
  id          TEXT PRIMARY KEY,
  account     TEXT NOT NULL,
  emoji_id    TEXT NOT NULL,
  res_id      TEXT NOT NULL DEFAULT '',
  url         TEXT NOT NULL DEFAULT '',
  md5         TEXT NOT NULL DEFAULT '',
  qq_desc     TEXT NOT NULL DEFAULT '',
  note        TEXT NOT NULL DEFAULT '',
  note_source TEXT NOT NULL DEFAULT '',
  tags        TEXT NOT NULL DEFAULT '',
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sticker_account ON sticker(account);
`;

/**
 * @typedef {object} StickerRow
 * @property {string} id
 * @property {string} account
 * @property {string} emojiId
 * @property {string} resId
 * @property {string} url
 * @property {string} md5
 * @property {string} qqDesc      QQ 官方备注（只读，同步时更新）
 * @property {string} note        场景描述（主索引）
 * @property {'auto'|'manual'|''} noteSource
 * @property {string[]} tags
 * @property {number} updatedAt
 */

/** 从 DB 行转成对象 */
function rowToSticker(row) {
  let tags = [];
  try {
    const parsed = JSON.parse(row.tags || '[]');
    if (Array.isArray(parsed)) tags = parsed.map(String);
  } catch {
    /* 坏数据当空标签，不崩 */
  }
  return {
    id: row.id,
    account: row.account,
    emojiId: row.emoji_id,
    resId: row.res_id,
    url: row.url,
    md5: row.md5,
    qqDesc: row.qq_desc,
    note: row.note,
    noteSource: row.note_source,
    tags,
    updatedAt: row.updated_at,
  };
}

/**
 * 打开（必要时创建）表情库。
 *
 * @param {string} dbPath
 * @returns {{ db: DatabaseSync, close: () => void }}
 */
export function openStickerDb(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath, { allowExtension: true });
  db.exec(SCHEMA);
  return {
    db,
    close: () => {
      try {
        db.close();
      } catch {
        /* 已关 */
      }
    },
  };
}

/**
 * 同步：把 SnowLuma 拉到的表情**增量合并**进库。
 *
 * 关键规则（每条都对应一次踩坑）：
 *   1. **不动 note / note_source / tags** —— 那是本地积累的认知，同步只更新 QQ 侧字段
 *   2. `complete` 为真时才删「QQ 端已经没有的」；部分结果不能证明别的被删了
 *   3. 空数组 + complete=true 会清空库 —— 所以调用方拿不到合法数组时**不要传 complete**
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} account
 * @param {Array<object>} fetched  SnowLuma 的 `fetch_custom_face_detail.data`
 * @param {{complete?: boolean}} [opts]
 * @returns {{ added: number, updated: number, removed: number, total: number }}
 */
export function syncStickers(db, account, fetched, opts = {}) {
  const complete = opts.complete === true;
  const now = Date.now();
  const acc = String(account);

  const ids = new Set();
  let added = 0;
  let updated = 0;

  const findOne = db.prepare('SELECT id, url, md5, qq_desc FROM sticker WHERE id = ?');
  const insert = db.prepare(
    `INSERT INTO sticker (id, account, emoji_id, res_id, url, md5, qq_desc, note, note_source, tags, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, '', '', '', ?)`,
  );
  const updateQq = db.prepare(
    'UPDATE sticker SET res_id = ?, url = ?, md5 = ?, qq_desc = ?, updated_at = ? WHERE id = ?',
  );

  for (const item of Array.isArray(fetched) ? fetched : []) {
    if (!item || typeof item !== 'object') continue;
    const emojiId = String(item.emoji_id || item.resId || item.id || '').trim();
    if (!emojiId) continue;
    const id = `${acc}_${emojiId}`;
    ids.add(id);

    const resId = String(item.resId || item.emoji_id || id).trim();
    const url = String(item.url || '').trim();
    const md5 = String(item.md5 || '').trim().toUpperCase();
    const desc = String(item.desc ?? '').trim();

    const old = findOne.get(id);
    if (!old) {
      insert.run(id, acc, emojiId, resId, url, md5, desc, now);
      added++;
    } else if (old.url !== url || old.md5 !== md5 || old.qq_desc !== desc) {
      updateQq.run(resId, url, md5, desc, now, id);
      updated++;
    }
  }

  // 只在「完整快照」时清理已删除的，且只清 qq 来源的
  let removed = 0;
  if (complete) {
    const existing = db.prepare('SELECT id FROM sticker WHERE account = ?').all(acc);
    const del = db.prepare('DELETE FROM sticker WHERE id = ?');
    for (const row of existing) {
      if (!ids.has(row.id)) {
        del.run(row.id);
        removed++;
      }
    }
  }

  const total = db.prepare('SELECT COUNT(*) AS n FROM sticker WHERE account = ?').get(acc)?.n ?? 0;
  return { added, updated, removed, total };
}

/**
 * 列出某账号的全部表情。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} account
 * @returns {StickerRow[]}
 */
export function listStickers(db, account) {
  const rows = db
    .prepare('SELECT * FROM sticker WHERE account = ? ORDER BY emoji_id')
    .all(String(account));
  return rows.map(rowToSticker);
}

/** 库里有多少张（给日志/状态页） */
export function countStickers(db, account) {
  const row = db.prepare('SELECT COUNT(*) AS n FROM sticker WHERE account = ?').get(String(account));
  return row?.n ?? 0;
}

/**
 * 重建分类：用**本地词典**从 note 重算 tags。
 *
 * **不调任何模型**，**不改 note** —— 这是它能在毫秒级完成的原因。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} account
 * @param {(note: string) => string[]} deriveTagsFromNote
 * @returns {{ retagged: number, changed: number, total: number }}
 */
export function retagStickers(db, account, deriveTagsFromNote) {
  const acc = String(account);
  const rows = db.prepare('SELECT id, note, tags FROM sticker WHERE account = ?').all(acc);
  const upd = db.prepare('UPDATE sticker SET tags = ? WHERE id = ?');

  let changed = 0;
  for (const row of rows) {
    const next = deriveTagsFromNote(String(row.note ?? '')) ?? [];
    const nextJson = JSON.stringify(next);
    if (nextJson !== String(row.tags ?? '[]')) {
      upd.run(nextJson, row.id);
      changed++;
    }
  }
  return { retagged: rows.length, changed, total: rows.length };
}

/**
 * 取出「可以被重建描述」的条目（只 auto 或空的，manual 必须跳过）。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} account
 * @returns {StickerRow[]}
 */
export function stickersRedescribable(db, account) {
  const rows = db
    .prepare("SELECT * FROM sticker WHERE account = ? AND note_source != 'manual' ORDER BY emoji_id")
    .all(String(account));
  return rows.map(rowToSticker);
}

/**
 * 写入一条 note（带来源标记）。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} id
 * @param {string} note
 * @param {'auto'|'manual'} source
 * @param {string[]|null} [tags]
 *   **模型直接看图给出的分类**。传了就原样写入（不再被词典重算覆盖）；
 *   不传 / null = 老行为，把 tags 清空，等 `retagStickers` 用本地词典推。
 *
 *   为什么加这个口子（2026-11-27）：主人人工标了 105 张后发现
 *   **同一句场景描述会被分到不同分类**（「看到离谱言论→震惊无语」既可能是麻、
 *   也可能是草或绷）—— 分类取决于**图的表情长什么样**，而场景文本里没有这个信息。
 *   所以只能让看图的模型直接给分类，不能再靠「场景→关键词→分类」推。
 * @returns {boolean} 是否真的写了（manual 保护命中时返回 false）
 */
export function setStickerNote(db, id, note, source, tags = null) {
  if (source !== 'manual') {
    // 非人工写入时，绝不覆盖已有的人工 note
    const cur = db.prepare('SELECT note_source FROM sticker WHERE id = ?').get(String(id));
    if (cur?.note_source === 'manual') return false;
  }
  // 模型给了分类就用模型的；没给就清空，交给 retag 重算
  const tagsJson = Array.isArray(tags) ? JSON.stringify(tags.map(String)) : JSON.stringify([]);
  db.prepare('UPDATE sticker SET note = ?, note_source = ?, tags = ?, updated_at = ? WHERE id = ?').run(
    String(note ?? ''),
    source,
    tagsJson,
    Date.now(),
    String(id),
  );
  return true;
}

/**
 * 统计各来源的条数（UI 展示「几张是自动生成、几张是手写」）。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} account
 */
export function noteSourceStats(db, account) {
  const rows = db
    .prepare('SELECT note_source AS src, COUNT(*) AS n FROM sticker WHERE account = ? GROUP BY note_source')
    .all(String(account));
  const out = { auto: 0, manual: 0, none: 0 };
  for (const r of rows) {
    const k = r.src === 'auto' ? 'auto' : r.src === 'manual' ? 'manual' : 'none';
    out[k] += r.n;
  }
  return out;
}
