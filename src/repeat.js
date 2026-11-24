// 复读（2026-11-24 新增）。
//
// 需求原话：「允许 ai 在发现前文过于逆天的时候直接复读」。
//
// 决策分工（姐姐拍板的）：
//   - **代码**决定「要不要给这次机会」—— 按 `repeat.rate` 掷骰子（`是否复读` 是总开关）
//   - **模型**决定「这次到底复不复读」—— 提示里告诉它「这条很逆天，可以原样复读」
//   - 复读内容**只取触发句**（那个 @ 你 / 引用了你的人说的话），不复读别人的接话，
//     也不会复读到 bot 自己身上
//
// 为什么不干脆让代码直接复读（那样 0 token）：
//   姐姐要的是「发现前文过于逆天」，这是**内容判断**，概率替代不了。
//   所以代码只负责「递机会」，判断权留给模型。

/** 触发句最长复读多少字符（太长就不给机会，QQ 里复读长文很怪） */
const MAX_REPEAT_CHARS = 60;

/**
 * 该不该给这次复读机会。
 *
 * @param {object} config
 * @param {() => number} [random]  注入随机源，便于测试
 * @returns {boolean}
 */
export function shouldOfferRepeat(config, random = Math.random) {
  if (!config?.repeat?.enabled) return false;
  const rate = Number(config.repeat.rate ?? 0);
  if (!Number.isFinite(rate) || rate <= 0) return false;
  if (rate >= 1) return true;
  return random() < rate;
}

/**
 * 这条触发句适不适合复读。
 *
 * 不适合的情形：
 * - 太短（「嗯」「？」这种复读没意义）
 * - 太长（超过 60 字）
 * - 纯图片/表情占位
 * - 是 bot 自己说的话（senderId === 自己）
 *
 * @param {object} msg
 * @param {string} selfQQ
 * @returns {{ ok: boolean, reason?: string }}
 */
export function isRepeatable(msg, selfQQ) {
  const text = String(msg?.text ?? '').trim();
  if (!text) return { ok: false, reason: 'empty' };
  if (String(msg?.senderId ?? '') === String(selfQQ ?? '')) return { ok: false, reason: 'self' };
  // 纯图片/表情占位（transport 把非文本段渲染成 [图片] / [表情]）
  if (/^(?:\[(?:图片|表情|语音|视频|文件|转发消息)\])+$/u.test(text)) {
    return { ok: false, reason: 'media' };
  }
  if (text.length < 2) return { ok: false, reason: 'too-short' };
  if (text.length > MAX_REPEAT_CHARS) return { ok: false, reason: 'too-long' };
  return { ok: true };
}

/**
 * 给模型的复读提示。
 *
 * 三个版本，记录演进：
 *   v1「想复读就原样照抄…不想复读就正常接话」
 *      → 给了现成台阶，实测**从不复读**。
 *   v2「【复读轮】…你就是复读机…太逆天…也不要反问」
 *      → 实测一次通过，但措辞太冲（测试期用的）。
 *   v3（当前）去掉戏剧化措辞，**只保留起作用的那三个不变量**：
 *      ① 不留退路（不出现「不想复读就…」这类台阶）
 *      ② 明确禁止加引号/解释/改字
 *      ③ 目标原文放**最后一行**（就近原则：续写时最近的内容影响最大）
 *
 * 换句话说：v3 是 v1 的礼貌 + v2 的硬约束。
 *
 * @param {object} msg
 * @returns {string}
 */
export function buildRepeatHint(msg) {
  const text = String(msg?.text ?? '').trim();
  const who = msg?.senderName || msg?.senderId || '对方';
  return [
    `【复读】这一轮把 ${who} 刚说的那句原样发出去。`,
    '不加引号、不加解释、不改字，也不要补别的话。',
    text,
  ].join('\n');
}

/**
 * 这次回复是不是「复读」。
 *
 * 用途：**复读不引用**。真人群里复读就是干巴巴甩一句一样的话，
 * 带个引用框反而像在「回复某人」，破坏复读的跟风感。
 *
 * ⚠️ 2026-11-24 实战修正：一开始只跟**触发句**比，结果漏判。
 * 实测对话：
 *   user: 那你有本事复读我啊
 *   bot : 你搁这开机呢        ← 复读的是**两轮前**那句，不是触发句
 * 所以必须跟「这一轮模型看到的全部新消息」比较，不能只看触发句。
 *
 * 比对做归一化：去首尾空白、压空白、去外层引号、去掉句末多余标点。
 *
 * @param {string} reply          模型输出的整段文本
 * @param {object|string} msg     触发消息（或直接给触发句文本）
 * @param {string[]} [recentTexts] 本轮增量里其它消息的文本
 * @returns {boolean}
 */
export function looksLikeRepeat(reply, msg, recentTexts = []) {
  const norm = (s) => String(s ?? '')
    .replace(/\s+/g, '')
    .replace(/^["“「『']+|["”」』']+$/g, '')
    .replace(/[。！？!?…]+$/g, '')
    .trim();

  const a = norm(reply);
  if (!a) return false;

  /** @type {string[]} */
  const candidates = [];
  if (typeof msg === 'string') candidates.push(msg);
  else if (msg?.text) candidates.push(String(msg.text));
  for (const t of recentTexts ?? []) candidates.push(String(t ?? ''));

  return candidates.some((c) => {
    const b = norm(c);
    return Boolean(b) && a === b;
  });
}

/**
 * 从消息列表里取 bot **自己**最近说过的话。
 *
 * 为什么要这个：模型在 session 里能看到自己前几轮的回复，
 * 有可能把**自己说过的话**又复读一遍 —— 那就不是「跟风」，是卡带。
 *
 * @param {Array} messages  session.deriveMessages() 的结果
 * @param {number} [limit=10] 只看最近几条
 * @returns {string[]}
 */
export function ownTextsFrom(messages, limit = 10) {
  const out = [];
  for (const m of messages ?? []) {
    if (m?.role !== 'assistant') continue;
    const text = (m.content ?? [])
      .filter((b) => b?.type === 'text')
      .map((b) => b.text)
      .join('');
    if (text.trim()) out.push(text);
  }
  return out.slice(-Math.max(1, limit));
}

/**
 * 这次回复是不是**复读了 bot 自己**。
 *
 * 归一化与 `looksLikeRepeat` 一致。
 *
 * @param {string} reply
 * @param {string[]} ownTexts
 * @returns {boolean}
 */
export function looksLikeSelfRepeat(reply, ownTexts = []) {
  const norm = (s) => String(s ?? '')
    .replace(/\s+/g, '')
    .replace(/^["“「『']+|["”」』']+$/g, '')
    .replace(/[。！？!?…]+$/g, '')
    .trim();

  const a = norm(reply);
  if (!a) return false;
  return (ownTexts ?? []).some((t) => {
    const b = norm(t);
    return Boolean(b) && a === b;
  });
}

/**
 * ⚡ 毫秒级判定：**群里是不是已经在复读**。
 *
 * 这是最强的复读信号，而且**完全确定、不看相似度、不调模型**：
 * 如果最近几条里出现了两次以上一模一样的话，说明群友已经在刷同一句了，
 * 这时候跟上就是跟风，不需要任何「逆天」判断。
 *
 * 2026-11-24 姐姐的原话：
 *   「如果大家在复读，就立即复读，不然就 llm 判定是否逆天，不看相似度。」
 *
 * @param {Array<{text: string, senderId?: string}>} messages  本轮增量
 * @param {object} [opts]
 * @param {number} [opts.window=6]     只看最近几条
 * @param {number} [opts.minCount=2]   同一句出现几次算「在复读」
 * @param {number} [opts.maxChars=60]  太长的句子不跟（复读长文很怪）
 * @param {string} [opts.selfQQ]       自己的 QQ 号：**自己说过的话绝不参与计数**
 * @returns {{ echoing: boolean, text?: string, count?: number, reason?: string }}
 */
export function detectGroupEcho(messages, opts = {}) {
  const window = Math.max(2, Number(opts.window ?? 6));
  const minCount = Math.max(2, Number(opts.minCount ?? 2));
  const maxChars = Math.max(4, Number(opts.maxChars ?? 60));
  const selfQQ = String(opts.selfQQ ?? '');

  const norm = (s) => String(s ?? '')
    .replace(/\s+/g, '')
    .replace(/^["“「『']+|["”」』']+$/g, '')
    .replace(/[。！？!?…]+$/g, '')
    .trim();

  const list = (messages ?? []).slice(-window);
  /** @type {Map<string, { count: number, raw: string, lastIdx: number }>} */
  const seen = new Map();

  list.forEach((m, idx) => {
    // 「绝不复读自己」：自己说过的话根本不参与计数
    if (selfQQ && String(m?.senderId ?? '') === selfQQ) return;
    const raw = String(m?.text ?? '').trim();
    if (!raw) return;
    // 纯媒体占位不跟（[图片] × 2 不算复读）
    if (/^(?:\[(?:图片|表情|语音|视频|文件|转发消息)\])+$/u.test(raw)) return;
    if (raw.length > maxChars) return;
    const key = norm(raw);
    if (!key) return;
    const cur = seen.get(key);
    if (cur) {
      cur.count += 1;
      cur.raw = raw; // 用最后一次的原文（标点可能不同）
      cur.lastIdx = idx;
    } else {
      seen.set(key, { count: 1, raw, lastIdx: idx });
    }
  });

  /** @type {Array<{ key: string, count: number, raw: string, lastIdx: number }>} */
  let best = null;
  for (const [key, v] of seen) {
    if (v.count < minCount) continue;
    // 取「最靠后」的那一组（最近正在被刷的那句）
    if (!best || v.lastIdx > best.lastIdx) best = { key, ...v };
  }

  if (!best) return { echoing: false, reason: 'no-echo' };
  return { echoing: true, text: best.raw, count: best.count };
}

/**
 * 一次完整的「要不要给机会」判定：开关 → 骰子 → 内容是否可复读。
 *
 * @param {object} config
 * @param {object} msg
 * @param {string} selfQQ
 * @param {() => number} [random]
 * @returns {{ offer: boolean, hint?: string, reason?: string }}
 */
export function planRepeat(config, msg, selfQQ, random = Math.random) {
  if (!config?.repeat?.enabled) return { offer: false, reason: 'disabled' };
  const usable = isRepeatable(msg, selfQQ);
  if (!usable.ok) return { offer: false, reason: usable.reason };
  if (!shouldOfferRepeat(config, random)) return { offer: false, reason: 'dice' };
  return { offer: true, hint: buildRepeatHint(msg) };
}
