// 「反思」—— AI 给人的喜恶打分，并（可选）自改人设。
//
// ## 需求原话（2026-12-09）
//
// > 「给一个 ai 能否修改自己人设卡的口子，然后给一个给 ai 对用户/事件打喜恶的口子，
// >   喜恶的默认值是 0，最大是 1，最小是 -1，其中如果记忆库需要关注度，
// >   那么关注度 = abs(喜恶+0.25) / 1.25」
//
// 追问后拍板：
// - 触发方式：**后台定期反思**（复用观察/关注那套批量机制）
// - 人设自改：**不备份**；「人确不确认」是一个配置项（可以选自动改）；
//   改完给**紧急联系人**发一条，说明 diff
//
// ## 关注度公式
//
// `attention = abs(clamp(喜恶, -1, 1) + 0.25) / 1.25`
//
// | 喜恶 | 关注度 |
// |-----|-------|
// | -1.0 | 0.60 |
// | -0.5 | 0.20 |
// | -0.25 | 0.00 |
// |  0.0 | 0.20 |
// |  0.5 | 0.60 |
// |  1.0 | 1.00 |
//
// ⚠️ 这条曲线**不是「亲密度」**：喜恶 = -1（极度厌恶）也会得到 0.60 的高关注度。
// 这是刻意的 —— 记忆库的 attention 语义是「情感唤醒强度」，不分正负。
// 你极度厌恶的人，你会记得他做的每件小事。
//
// @see 记忆库 MCP 的 memory_attention(attention: 0..1)

/** 喜恶取值范围 */
export const SCORE_MIN = -1;
export const SCORE_MAX = 1;

/** 反思默认间隔：30 分钟 */
export const DEFAULT_EVERY_MS = 30 * 60 * 1000;

/** 缓冲上限（和观察模式同量级） */
export const DEFAULT_MAX_MESSAGES = 200;

/** 一次最多给几个人打分 */
export const DEFAULT_MAX_ITEMS = 6;

/**
 * 把喜恶值夹到 [-1, 1]。非数字按 0（中性）处理。
 *
 * @param {unknown} v
 * @returns {number}
 */
export function clampScore(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.min(SCORE_MAX, Math.max(SCORE_MIN, n));
}

/**
 * 喜恶 → 记忆库的关注度。
 *
 * `abs(喜恶 + 0.25) / 1.25`，结果恒在 [0, 1]。
 *
 * @param {number} score
 * @returns {number} 0..1（保留 4 位小数，避免浮点尾巴）
 */
export function attentionFromScore(score) {
  const s = clampScore(score);
  const raw = Math.abs(s + 0.25) / 1.25;
  return Math.round(Math.min(1, Math.max(0, raw)) * 10000) / 10000;
}

/**
 * 反思的提示词。
 *
 * 输出格式刻意做成「两段、可分行解析」而不是 JSON ——
 * 模型吐坏一个引号整段就废了，行格式坏一行只丢一行。
 */
export const REFLECT_SYSTEM = [
  '你在翻看一段 QQ 群聊记录。你是这个群里的一员，现在做**事后反思**。',
  '',
  '要做两件事：',
  '',
  '## 一、给相关的人打「喜恶」分',
  '',
  '范围 **-1 到 1**：',
  '- 1 = 很喜欢，愿意多跟他聊',
  '- 0 = 中性（默认，不想判断就别写）',
  '- -1 = 很讨厌，不想理',
  '',
  '只给你**真的形成了印象**的人打分。**中性的人不要写**（默认就是 0，写了等于噪音）。',
  '必须写一句理由。',
  '',
  '## 二、判断要不要修改你自己的人设',
  '',
  '只有在你**确实觉得自己说话方式需要调整**时才写新人设全文；否则写 NOCHANGE。',
  '不要为了「显得有自我意识」而乱改 —— 人设频繁变动会让群里的人觉得你精神不稳定。',
  '',
  '## 输出格式（严格遵守，不要有任何别的内容）',
  '',
  '```',
  '喜恶',
  '- 名字 0.6 因为他总是帮我',
  '- 另一个名字 -0.4 老是阴阳怪气',
  '',
  '人设',
  'NOCHANGE',
  '```',
  '',
  '没有要打分的人时，「喜恶」下面只写 `NONE`。',
  '改人设时把**完整的新人设**写在「人设」下面（不是 diff、不是片段）。',
].join('\n');

/**
 * 解析反思输出。
 *
 * 宽容但**默认沉默**：认不出来的行全丢掉，宁可少打一个分，
 * 也不要把「哈哈」当成名字写进记忆库。
 *
 * @param {string} raw
 * @param {{maxItems?: number}} [opts]
 * @returns {{ ratings: Array<{name: string, score: number, note: string}>, persona: string|null, why: string }}
 */
export function parseReflect(raw, opts = {}) {
  const maxItems = Math.max(1, Number(opts.maxItems) || DEFAULT_MAX_ITEMS);
  const text = String(raw ?? '');
  if (!text.trim()) return { ratings: [], persona: null, why: 'empty' };

  // 按「人设」那一行切开（同时容忍 ### 人设 / 二、人设 之类的装饰）
  // ⚠️ 这里**不能用 `\s`** —— `\s` 包含换行，配合 `m` 会让匹配起点跑到上一行，
  //    于是 `after` 以换行开头、`nl` 变成 0，正文里会混进「人设」这个标题字。
  //    （2026-12-09 实测：NOCHANGE 被误判成「人设太短」）。只用空格/Tab/# 。
  const idx = text.search(/^[#* \t]*人设[#* \t]*$/m);
  const ratingsPart = idx >= 0 ? text.slice(0, idx) : text;
  const personaPart = idx >= 0 ? text.slice(idx).replace(/^[^]*?$/m, '') && text.slice(idx) : '';

  /** @type {Array<{name: string, score: number, note: string}>} */
  const ratings = [];
  const seen = new Set();

  for (const line of ratingsPart.split(/\r?\n/)) {
    const m = /^\s*[-*•]\s+(.+?)\s+(-?\d+(?:\.\d+)?)\s*(.*)$/.exec(line);
    if (!m) continue;
    const name = m[1].trim().replace(/\s+/g, ' ');
    const score = clampScore(m[2]);
    const note = (m[3] ?? '').trim().replace(/^[-—:：\s]+/, '').slice(0, 80);
    if (!name || [...name].length > 20) continue;
    if (/^(none|无|没有)$/i.test(name)) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    ratings.push({ name, score, note });
    if (ratings.length >= maxItems) break;
  }

  // 人设部分：从「人设」那一行之后全部内容
  let persona = null;
  let why = '';
  if (idx >= 0) {
    const after = text.slice(idx);
    const nl = after.indexOf('\n');
    const body = nl >= 0 ? after.slice(nl + 1) : '';
    const trimmed = body.replace(/^[\s#*]+/, '').trim();
    if (!trimmed) {
      why = 'persona-empty';
    } else if (/^NONE\s*CHANGE$/i.test(trimmed) || /^NOCHANGE$/i.test(trimmed) || /^NO\s*CHANGE$/i.test(trimmed)) {
      why = 'nochange';
    } else if (trimmed.length > 4000) {
      why = 'persona-too-long';
    } else if (trimmed.length < 40) {
      why = 'persona-too-short';
    } else {
      persona = trimmed;
    }
  } else {
    why = 'no-persona-section';
  }

  return { ratings, persona, why };
}

/**
 * 该不该跑一次反思。
 *
 * @param {object} opts
 * @param {number} opts.now
 * @param {number} opts.lastAt
 * @param {number} opts.pendingCount
 * @param {number} [opts.everyMs]
 * @param {number} [opts.maxMessages]
 * @returns {{ flush: boolean, reason: string }}
 */
export function shouldReflect(opts = {}) {
  const {
    now,
    lastAt,
    pendingCount,
    everyMs = DEFAULT_EVERY_MS,
    maxMessages = DEFAULT_MAX_MESSAGES,
  } = opts;

  const pending = Math.max(0, Number(pendingCount) || 0);
  if (pending <= 0) return { flush: false, reason: 'nothing-new' };
  if (pending >= Math.max(1, Number(maxMessages) || DEFAULT_MAX_MESSAGES)) {
    return { flush: true, reason: 'full' };
  }
  const since = Number(now) - Number(lastAt || 0);
  const gap = Math.max(60000, Number(everyMs) || DEFAULT_EVERY_MS);
  if (!Number.isFinite(since)) return { flush: false, reason: 'waiting' };
  if (since >= gap) return { flush: true, reason: 'interval' };
  return { flush: false, reason: 'waiting' };
}

/**
 * 给紧急联系人看的 diff 摘要。
 *
 * 不追求精确 diff 算法 —— 只要求「人能看懂改了什么」：
 * 逐行标出新增（+）、删除（-）、以及长度变化。
 *
 * @param {string} before
 * @param {string} after
 * @param {{maxLines?: number}} [opts]
 * @returns {string}
 */
export function personaDiff(before, after, opts = {}) {
  const maxLines = Math.max(4, Number(opts.maxLines) || 40);
  const a = String(before ?? '').split(/\r?\n/);
  const b = String(after ?? '').split(/\r?\n/);

  const setA = new Set(a);
  const setB = new Set(b);
  const out = [];

  for (const line of a) {
    if (!setB.has(line) && line.trim()) out.push(`- ${line.trim()}`);
  }
  for (const line of b) {
    if (!setA.has(line) && line.trim()) out.push(`+ ${line.trim()}`);
  }

  if (!out.length) return '（内容没变）';

  const shown = out.slice(0, maxLines);
  const more = out.length - shown.length;
  return (
    `长度 ${String(before ?? '').length} → ${String(after ?? '').length} 字\n` +
    shown.join('\n') +
    (more > 0 ? `\n…（还有 ${more} 行）` : '')
  );
}
