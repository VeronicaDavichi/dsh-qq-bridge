// 输出包装（Task 2.5 / REQ-1）。
//
// LLM 只输出一段文本，`assistant/message` 也**不能**被 replace（机制 1），
// 所以「怎么发给 QQ」全部由这里决定：
//   清洗 → 分条 → 硬切 → 套 burstMax → 空输出兜底
//
// 为什么分条要靠代码而不是让模型自己分段：
// 零工具单步下模型看不到「上一条发出去没有」，让它决定分几条必然不稳。

/**
 * 句末标点（中英文都算）。刻意**不含逗号** —— 逗号切会把一句话切碎。
 * 也刻意**不含单个英文句号**：`192.168.0.1`、`v1.5.0`、`1.5 元` 会被误切，
 * 而中文聊天里英文句号本来就少 —— 少切一次只是少分一条，切错一次会把 IP 切断。
 *
 * 用 source 字符串而不是 RegExp 字面量：后面要 `new RegExp(src, 'gu')`，
 * 而 `new RegExp(/re/u, 'gu')` 会抛「不能既给正则又给 flags」。
 */
const SENTENCE_END_SRC = '([。！？!?…]+|\\.{3,}|~{2,})';
const SENTENCE_END = new RegExp(SENTENCE_END_SRC, 'u');

/** 行首的 markdown 列表/标题/引用标记，**含有序列表 `1.` `2)`** */
const LEADING_MARK = /^\s*(?:#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/u;

/** 行内 markdown 强调符号（保内容去符号） */
const INLINE_MARK = /(\*\*|__|~~|`)/g;

/** 分隔线：`---` `***` `___`（整行） */
const HRULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/u;

/** 表格行：`| a | b |`（含 `|---|---|` 分隔行） */
const TABLE_ROW = /^\s*\|.*\|\s*$/u;

/** 模型常见的「元描述」前缀，必须剥掉，否则会被当成内容发出去 */
const META_PREFIX = /^\s*(?:我(?:的)?回复|回复|答案|输出|说的?|assistant|AI)\s*[:：]\s*/iu;

/** 整段被一对引号/书名号包住 ⇒ 剥掉外层（模型爱把自己要说的话「引用」起来） */
const OUTER_QUOTES = /^["“「『']([\s\S]*)["”」』']$/u;

/**
 * 只用来做**碎片合并**的判据（`sliceBySentence` 里把「剩下的纯标点」粘回上一句）。
 * ⚠️ 它**不是**「空输出」判据 —— 空输出只看 `isBlankReply`。
 */
const ONLY_PUNCT = /^[\s。！？!?….,、；;：:~～—_*#`"'“”‘’「」『』（）()\[\]【】-]*$/u;

/** 模型可能用来表示「不回复」的暗号 */
const SILENT_MARKS = /^\s*(?:\[SILENT\]|【沉默】|（不回复）|\(不回复\))\s*$/iu;

/**
 * 这段是不是「真的没内容」。
 *
 * ⚠️ 2026-11-24 连踩三次，最终结论来自姐姐的原话：
 *   「只有一个标点都是有情绪的，句号也是情绪」
 *
 * 演进史：
 *   v1 「只有标点就是空」        → 模型回 `？` 被误杀，替换成「嗯」
 *   v2 「长度 > 2 才算空」       → `？？？` 又被误杀
 *   v3 「有没有『有意义的标点』」→ 还是把 `。` `、` 判成空
 *   v4 **只有空/纯空白才算空**    → 任何标点都原样发出去
 *
 * 为什么最后这么定：QQ 里「。」「？」「……」都是真人会单独发的东西，
 * 各自带着不同情绪（无语 / 疑问 / 沉默）。代码没有资格替人决定「这个标点不算说话」。
 * 唯一例外是模型主动表示不回复的暗号（`[SILENT]` / `（不回复）`），由 SILENT_MARKS 拦。
 *
 * @param {string} text
 * @returns {boolean}
 */
export function isBlankReply(text) {
  return !String(text ?? '').trim();
}

/**
 * 清洗一段 LLM 输出：去 markdown、去元描述前缀、去整段外层引号。
 * @param {string} raw
 * @returns {string}
 */
export function cleanReply(raw) {
  let s = String(raw ?? '');

  // 统一换行
  s = s.replace(/\r\n?/g, '\n');

  // 逐行去 markdown 符号
  s = s
    .split('\n')
    .filter((line) => !HRULE.test(line) && !TABLE_ROW.test(line))
    .map((line) => line.replace(INLINE_MARK, '').replace(LEADING_MARK, '').trimEnd())
    .join('\n')
    .trim();

  // 剥「我回复：」这类前缀
  s = s.replace(META_PREFIX, '').trim();

  // 整段被一对引号包住 ⇒ 去外层
  const q = OUTER_QUOTES.exec(s);
  if (q) s = q[1].trim();

  // 连续空行压成一个（模型爱用空行分隔段落）
  s = s.replace(/\n{3,}/g, '\n\n');

  return s;
}

/** 按行 + 句末标点切，标点跟在前一句尾巴上 */
function sliceBySentence(text) {
  /** @type {string[]} */
  const pieces = [];
  for (const line of text.split('\n').map((x) => x.trim()).filter(Boolean)) {
    let rest = line;
    while (rest) {
      const m = SENTENCE_END.exec(rest);
      if (!m) {
        pieces.push(rest);
        break;
      }
      const end = m.index + m[0].length;
      pieces.push(rest.slice(0, end));
      rest = rest.slice(end).trimStart();
      // 剩下的只有标点 ⇒ 粘回上一句，别产生碎片
      if (rest && ONLY_PUNCT.test(rest)) {
        pieces[pieces.length - 1] += rest;
        break;
      }
    }
  }
  return pieces;
}

/** 过短的片段并到前一条（避免「嗯」单独占一条后又跟一大段） */
function mergeShort(pieces, minChars) {
  /** @type {string[]} */
  const out = [];
  for (const p of pieces) {
    const t = p.trim();
    if (!t) continue;
    if (out.length > 0 && t.length < minChars) out[out.length - 1] += t;
    else out.push(t);
  }
  return out;
}

/** 单条超长 ⇒ 硬切（尽量在标点处断） */
function hardWrap(text, maxChars) {
  if (text.length <= maxChars) return [text];
  /** @type {string[]} */
  const out = [];
  let rest = text;
  while (rest.length > maxChars) {
    const window = rest.slice(0, maxChars);
    let cut = maxChars;
    const lastEnd = [...window.matchAll(new RegExp(SENTENCE_END_SRC, 'gu'))].pop();
    // 只在后半段找到句末标点时才用它断，否则硬切
    if (lastEnd && lastEnd.index > maxChars * 0.5) cut = lastEnd.index + lastEnd[0].length;
    const head = rest.slice(0, cut).trim();
    if (head) out.push(head);
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * 把多个「已经切好的片段」接成一条。
 *
 * 句子本身带句末标点就直接接；不带标点的（按行切出来的短句）用换行分隔，
 * 避免「第一行」「第二行」被粘成一个词。
 */
function joinParts(parts) {
  let out = '';
  for (const p of parts) {
    const t = String(p ?? '').trim();
    if (!t) continue;
    if (!out) {
      out = t;
      continue;
    }
    out += /[。！？!?…~～；;:：,，、]$/u.test(out) ? t : `\n${t}`;
  }
  return out;
}

/**
 * 把已有片段按字数**尽量均分**成 count 条（不删任何后文）。
 *
 * 贪心按目标长度（剩余总长 / 剩余组数）装片段；当前组至少拿一个，
 * 只有「加入下一个片段能让本组更接近目标」时才继续加。
 * 分隔符（句号直连 / 换行）的微小长度差不影响目标计算。
 *
 * @param {string[]} pieces
 * @param {number} count
 * @param {(parts: string[]) => string} [joinFn]
 * @returns {string[]}
 */
function balanceInto(pieces, count, joinFn = joinParts) {
  const out = [];
  let idx = 0;
  for (let g = 0; g < count; g += 1) {
    const groupsLeft = count - g;
    if (groupsLeft === 1) {
      out.push(joinFn(pieces.slice(idx)));
      break;
    }
    let remain = 0;
    for (let i = idx; i < pieces.length; i += 1) remain += pieces[i].length;
    const target = remain / groupsLeft;
    let cur = '';
    // 必须给后面每组至少留 1 个片段
    const limit = pieces.length - (groupsLeft - 1);
    while (idx < limit) {
      const next = cur ? joinFn([cur, pieces[idx]]) : pieces[idx];
      // 「加入后并不更接近目标」就停（平手时不加，尽量少把两句拼一起）
      if (cur && Math.abs(next.length - target) >= Math.abs(cur.length - target)) break;
      cur = next;
      idx += 1;
      if (cur.length >= target) break;
    }
    out.push(cur);
  }
  return out.filter((x) => x && !isBlankReply(x));
}

/**
 * 把整段输出切成 1~burstMax 条（带诊断信息）。
 *
 * 顺序很重要：**先硬切再套 burstMax**。
 * 反过来会超限——实测「700 字」先合并成 2 条，再硬切成 4 条，违反了 burstMax。
 *
 * 套 burstMax 时**不再截断丢弃后文**（2026-12-15 主人反馈），但**均分只给回车太多的场景**：
 *   - 非空行数 > burstMax（回车太多）→ 按行尽量均分到 burstMax 条；
 *   - 否则（只是同一行里的句子多）→ 前 burstMax-1 条照常，剩余句子并入最后一条，
 *     **不逐句均分**；
 *   - 两种都不丢后文、不追加「…」；单条可能超过 maxChars（保内容优先）。
 *
 * @param {string} raw                 LLM 原始输出
 * @param {object} [opts]
 * @param {number} [opts.burstMax=2]   最多几条
 * @param {number} [opts.maxChars=300] 单条上限（超了硬切）
 * @param {number} [opts.minChars=2]   短于这个的片段并到前一条
 * @returns {{parts: string[], truncated: boolean, merged: boolean, droppedChars: number}}
 */
export function splitReplyInfo(raw, opts = {}) {
  const burstMax = Math.max(1, Number(opts.burstMax ?? 2));
  const maxChars = Math.max(20, Number(opts.maxChars ?? 300));
  const minChars = Math.max(1, Number(opts.minChars ?? 2));

  const cleaned = cleanReply(raw);
  const empty = { parts: [], truncated: false, merged: false, droppedChars: 0 };
  if (SILENT_MARKS.test(cleaned)) return empty;
  if (isBlankReply(cleaned)) return empty;

  // 非空行数（「回车」的判据）
  const lines = cleaned
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean);

  // ① 切句 → ② 并短片段 → ③ 硬切超长
  const merged = mergeShort(sliceBySentence(cleaned), minChars);
  if (merged.length === 0) return empty;
  /** @type {string[]} */
  const wrapped = [];
  for (const p of merged) wrapped.push(...hardWrap(p, maxChars));

  if (wrapped.length <= burstMax) {
    return { parts: wrapped, truncated: false, merged: false, droppedChars: 0 };
  }

  // ④ 只有「回车太多」（非空行数 > burstMax）才按行均分；否则不逐句均分，
  //    前 burstMax-1 条照常，剩余句子全部并入最后一条（不丢后文）。
  if (lines.length > burstMax) {
    const parts = balanceInto(lines, burstMax, (ps) => ps.join('\n'));
    return { parts, truncated: false, merged: true, droppedChars: 0 };
  }
  const head = wrapped.slice(0, burstMax - 1);
  const last = joinParts(wrapped.slice(burstMax - 1));
  const parts = [...head, last].filter((x) => x && !isBlankReply(x));
  return { parts, truncated: false, merged: true, droppedChars: 0 };
}

/**
 * 把整段输出切成 1~burstMax 条。
 * @param {string} raw
 * @param {object} [opts]
 * @returns {string[]} 空数组表示「确实没内容」（调用方走兜底话术）
 */
export function splitReply(raw, opts = {}) {
  return splitReplyInfo(raw, opts).parts;
}

/**
 * 兜底话术：唤醒即必说，模型实在没话说也不能装死。
 * @param {object} config
 * @returns {string}
 */
/**
 * 挑一条兜底话术。
 *
 * ⚠️ 2026-11-25 加 `eff`（002 Task 4.3）：会话级 `fallbackReplies` 是个**数组**，
 * 随机挑一条；没配才退回全局的 `send.fallback`（单串）。
 *
 * 为什么必须有兜底：一旦判定唤醒，本轮**必须**产出至少一条消息
 * （「唤醒即必说」，见 design.md）。模型吐空也得好歹应一声。
 *
 * @param {object} config 插件全局配置
 * @param {object} [eff]  会话级生效配置（effective().values）
 */
export function pickFallback(config, eff) {
  const list = Array.isArray(eff?.fallbackReplies)
    ? eff.fallbackReplies.filter((x) => String(x ?? '').trim())
    : [];
  if (list.length) return String(list[Math.floor(Math.random() * list.length)]);
  const raw = String(config?.send?.fallback ?? '').trim();
  return raw || '嗯';
}

/**
 * 把一条回复整理成「最终要发的数组」。
 * @param {string} raw
 * @param {object} config 插件全局配置
 * @param {object} [eff]  会话级生效配置；`burstMax` / `fallbackReplies` 优先取它
 * @returns {{ parts: string[], usedFallback: boolean, truncated: boolean, merged: boolean, droppedChars: number }}
 */
export function buildOutgoing(raw, config, eff) {
  const info = splitReplyInfo(raw, {
    // 会话级优先：某个群想让机器人少发几条时，不该改全局
    burstMax: eff?.burstMax ?? config?.send?.burstMax,
    maxChars: config?.send?.maxChars,
  });
  if (info.parts.length === 0) {
    return {
      parts: [pickFallback(config, eff)],
      usedFallback: true,
      truncated: false,
      merged: false,
      droppedChars: 0,
    };
  }
  return {
    parts: info.parts,
    usedFallback: false,
    truncated: info.truncated,
    merged: info.merged,
    droppedChars: info.droppedChars,
  };
}
