// 「关注期」—— 被叫到之后，继续盯着群聊，判断到在说自己才接话。
//
// ## 为什么要有这个（2026-12-08 主人要求）
//
// 原话：「唤醒之后应该要一直关注群里的事情，在判断到是自己的时候接话，
//        这个判断是否和自己有关可以走快问快答（带上文5句）」
//
// 改之前：每条消息**独立**判定（@ / 名字 / 关键词 / 概率），命中就回、没中就完全不管。
// 表现是「它只在自己被叫到的那一秒存在」，之后别人聊到它、回复它，它一律不知道。
//
// ## 两个参数（主人拍的板）
//
// - **关注期 10 分钟**：从「最后一次被叫到 / 自己说话」起算。超时自动退出。
// - **批量判断：每 30 秒 或 5 句，先到先触发** —— 不是每条都问。
//
// 为什么必须批量：群里一分钟几十条，逐条问会把钱烧穿。
// 批量之后上限是 **2 次/分钟**，10 分钟窗口最多 20 次，成本可预期。
//
// ## 这个模块只做纯计算
//
// 「什么时候该问」「问了怎么解析」都是纯函数，能直接测；
// 真正调 LLM 的地方在 index.js。
//
// @see specs/001-dsh-qq-bridge-plugin

/** 关注期默认多长（10 分钟） */
export const DEFAULT_WINDOW_MS = 10 * 60 * 1000;

/** 批量判断的时间阈值（30 秒） */
export const DEFAULT_BATCH_MS = 30 * 1000;

/** 批量判断的条数阈值（5 句） */
export const DEFAULT_BATCH_COUNT = 5;

/** 判断时带多少条上文（主人指定 5 句） */
export const DEFAULT_CONTEXT = 5;

/**
 * 判断器提示词。
 *
 * ⚠️ 这里**不能**写「你是机器人/助手」—— 一写它就开始旁白式分析。
 * 要写成「群里的一个普通成员」，跟 persona 的口径一致。
 */
export const ATTENTION_SYSTEM = [
  '你在看一个 QQ 群的聊天记录。你是这个群里的一个普通成员（不是客服、不是助手）。',
  '',
  '判断：最近这几条里，**有没有在说你**？',
  '- 有人问「你」、回复你、提到你的名字或外号（比如「鱼」「鱼鱼」）',
  '- 有人在聊你之前说过的话、或者明显是冲着你来的',
  '- 有人在问一个你刚好能接、不接会显得很奇怪的话',
  '',
  '只输出**一个字符**，不要任何别的东西：',
  'Y = 在说你，应该接话',
  'N = 和你无关，不用管',
].join('\n');

/**
 * 要不要现在跑一次判断。
 *
 * 规则（主人原话「每半分钟或 5 句，哪个先出现就走哪个」）：
 * 1. 不在关注期 ⇒ 不问
 * 2. 没有新消息 ⇒ 不问
 * 3. 攒够 `batchCount` 句 ⇒ 问（count 先到）
 * 4. 距上次判断 ≥ `batchMs` ⇒ 问（时间先到）
 * 5. 其它 ⇒ 继续攒
 *
 * @param {object} opts
 * @param {number} opts.now
 * @param {number} opts.engagedUntil   关注期截止时间戳（0 = 没在关注期）
 * @param {number} opts.lastJudgeAt    上次判断时间戳
 * @param {number} opts.pendingCount   还没被判断过的新消息数
 * @param {number} [opts.batchMs]
 * @param {number} [opts.batchCount]
 * @returns {{ judge: boolean, reason: string }}
 */
export function shouldJudgeAttention(opts = {}) {
  const {
    now,
    engagedUntil,
    lastJudgeAt,
    pendingCount,
    batchMs = DEFAULT_BATCH_MS,
    batchCount = DEFAULT_BATCH_COUNT,
  } = opts;

  if (!Number.isFinite(Number(engagedUntil)) || Number(engagedUntil) <= 0) {
    return { judge: false, reason: 'not-engaged' };
  }
  if (Number(now) >= Number(engagedUntil)) {
    return { judge: false, reason: 'expired' };
  }
  const pending = Math.max(0, Number(pendingCount) || 0);
  if (pending <= 0) return { judge: false, reason: 'nothing-new' };

  // 条数先到（憋太久没判断，先问一次）
  if (pending >= Math.max(1, Number(batchCount) || DEFAULT_BATCH_COUNT)) {
    return { judge: true, reason: 'count' };
  }

  // 时间先到
  const since = Number(now) - Number(lastJudgeAt || 0);
  const gap = Math.max(0, Number(batchMs) || DEFAULT_BATCH_MS);
  if (!Number.isFinite(since) || since >= gap) return { judge: true, reason: 'time' };

  return { judge: false, reason: 'waiting' };
}

/**
 * 解析判断结果。
 *
 * **默认沉默**：认不出来的一律当「无关」。
 * 宁可漏接一句，也不要因为模型吐了个奇怪的东西就往群里发话。
 *
 * @param {string} raw
 * @returns {'related'|'unrelated'}
 */
export function parseAttentionVerdict(raw) {
  const s = String(raw ?? '').trim().toUpperCase();
  if (!s) return 'unrelated';
  // 取第一个有意义的字符：容忍模型多吐了标点
  const c = s.replace(/^[^A-Z\u4e00-\u9fa5]+/, '').charAt(0);
  if (c === 'Y' || c === '是') return 'related';
  return 'unrelated';
}

/**
 * 拼判断器的输入：最近 N 条消息。
 *
 * @param {Array<{name?: string, id?: string, text?: string}>} messages
 * @param {number} [window]
 * @returns {string}
 */
export function buildAttentionInput(messages, window = DEFAULT_CONTEXT) {
  const list = Array.isArray(messages) ? messages : [];
  const shown = list.slice(-Math.max(1, Number(window) || DEFAULT_CONTEXT));
  return shown
    .map((m) => {
      const who = m?.name || m?.id || '某人';
      const id = m?.id ? `(${m.id})` : '';
      return `${who}${id}: ${String(m?.text ?? '')}`;
    })
    .join('\n');
}
