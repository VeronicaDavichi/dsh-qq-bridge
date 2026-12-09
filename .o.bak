// 「观察模式」——只看消息不回复，攒够一批后自己判断要不要存进记忆库。
//
// ## 需求原话（2026-12-09）
//
// > 「加一个群级配置，只看消息不回复，看完的消息自己决定要不要存进记忆库」
//
// 追问后主人拍板：
// - **半小时一次**，但要**看打包消息**（不是只看最后一条）
// - 纯静默：不回话 / 不发表情 / 不复读 / 不回顾
// - 用当前记忆库（会混入个人记忆，主人接受）
//
// ## 为什么是「攒批」而不是「逐条」
//
// 群里一小时几百条，逐条问「这句值不值得记」会把钱烧穿。
// 攒半小时一次，判断输入是这半小时的打包文本，成本可预期。
//
// ## 这个模块只做纯计算
//
// 「什么时候该打包」「怎么拼输入」「怎么解析输出」都能直接单测；
// 真正调 LLM 和 MCP 的地方在 index.js。
//
// @see src/llm-once.js  调模型的底层

/** 默认判定间隔：30 分钟 */
export const DEFAULT_EVERY_MS = 30 * 60 * 1000;

/** 缓冲上限：攒到这么多条就提前判一次（防止半小时里堆几千条撑爆输入） */
export const DEFAULT_MAX_MESSAGES = 200;

/** 一次最多写几条记忆（别让模型一口气写 50 条） */
export const DEFAULT_MAX_ITEMS = 5;

/** 打包输入的字数上限（超出只保留最新的） */
export const DEFAULT_MAX_CHARS = 6000;

/**
 * 打包判断的提示词。
 *
 * ⚠️ 这里的口径和 persona 不同：**这里就是要它当分析者**。
 * persona 是「你是群友，直接说话」；这里是「你是记录员，判断什么值得记」。
 * 两套提示词不能混，否则模型会开始往记忆库里写「看起来他很开心」这种废话。
 */
export const OBSERVE_SYSTEM = [
  '你在翻看一段 QQ 群聊记录，任务是**挑出值得长期记住的事实**。',
  '',
  '值得记（长期有效）：',
  '- 某人的稳定偏好、习惯、身份（「小张在上海做后端」）',
  '- 关系与称呼（「他们都叫他老吴」）',
  '- 反复出现的话题、梗、约定（「这伙人管周三叫摸鱼日」）',
  '- 明确的事实性信息（时间、地点、计划）',
  '',
  '**不要记**（会污染记忆库）：',
  '- 一时情绪、寒暄、玩笑、语气词',
  '- 只在当下一轮有意义的对话（「在吗」「哈哈哈哈」）',
  '- 任何人的隐私敏感信息（真要记就抽象掉，别写号码和住址）',
  '- 「他看起来很开心」这种主观推测',
  '',
  '输出规则：',
  '- 每条一行，以 `- ` 开头，写成**一句完整的事实**，不超过 40 字',
  '- 最多 5 条',
  '- **没什么值得记的就只输出 `NONE`**，不要凑数',
].join('\n');

/**
 * 该不该打一次包。
 *
 * @param {object} opts
 * @param {number} opts.now
 * @param {number} opts.lastFlushAt   上次打包时间（0 = 从没打过）
 * @param {number} opts.pendingCount  缓冲里有多少条
 * @param {number} [opts.everyMs]
 * @param {number} [opts.maxMessages]
 * @returns {{ flush: boolean, reason: string }}
 */
export function shouldFlushObserve(opts = {}) {
  const {
    now,
    lastFlushAt,
    pendingCount,
    everyMs = DEFAULT_EVERY_MS,
    maxMessages = DEFAULT_MAX_MESSAGES,
  } = opts;

  const pending = Math.max(0, Number(pendingCount) || 0);
  if (pending <= 0) return { flush: false, reason: 'nothing-new' };

  // 缓冲满了先判 —— 不能等半小时，否则中间的消息会被挤掉
  if (pending >= Math.max(1, Number(maxMessages) || DEFAULT_MAX_MESSAGES)) {
    return { flush: true, reason: 'full' };
  }

  const since = Number(now) - Number(lastFlushAt || 0);
  const gap = Math.max(1000, Number(everyMs) || DEFAULT_EVERY_MS);
  if (!Number.isFinite(since)) return { flush: false, reason: 'waiting' };
  if (since >= gap) return { flush: true, reason: 'interval' };

  return { flush: false, reason: 'waiting' };
}

/**
 * 把缓冲里的消息拼成打包文本。
 *
 * 超出字数上限时**保留最新的**（最近的更重要）。
 *
 * @param {Array<{name?: string, id?: string, text?: string}>} messages
 * @param {{maxChars?: number}} [opts]
 * @returns {string}
 */
export function buildObserveDigest(messages, opts = {}) {
  const maxChars = Math.max(200, Number(opts.maxChars) || DEFAULT_MAX_CHARS);
  const list = (Array.isArray(messages) ? messages : []).filter(
    (m) => String(m?.text ?? '').trim() !== '',
  );

  const lines = list.map((m) => `${m?.name || m?.id || '某人'}(${m?.id ?? '?'}): ${String(m?.text ?? '')}`);

  // 从尾部往上累加，保证「最新的不丢」
  const kept = [];
  let total = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const add = lines[i].length + 1;
    if (total + add > maxChars) break;
    kept.unshift(lines[i]);
    total += add;
  }
  return kept.join('\n');
}

/**
 * 解析模型输出成记忆条目。
 *
 * **默认不记**：认不出来的行全部丢掉。
 * 宁可漏记一条，也不要把「NONE」或客套话写进记忆库。
 *
 * @param {string} raw
 * @param {{maxItems?: number}} [opts]
 * @returns {string[]}
 */
export function parseObserveItems(raw, opts = {}) {
  const maxItems = Math.max(1, Number(opts.maxItems) || DEFAULT_MAX_ITEMS);
  const text = String(raw ?? '').trim();
  if (!text) return [];
  if (/^NONE$/i.test(text)) return [];

  const out = [];
  const seen = new Set();
  for (const line of text.split(/\r?\n/)) {
    // 只认 `- ` 开头的行；模型偶尔用 `*` 或 `1.` 也容忍
    const m = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (!m) continue;
    const item = m[1].trim().replace(/\s+/g, ' ');
    if (!item) continue;
    if (/^none$/i.test(item)) continue;
    // 太短的多半是「好」「是的」，不要
    if ([...item].length < 6) continue;
    if ([...item].length > 120) continue;
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= maxItems) break;
  }
  return out;
}

/**
 * 从工具名里挑出「写记忆」的那些。
 *
 * 和 `recall.js` 的 `pickMemoryTools` 对称：那边挑查的，这边挑写的。
 * 分开写是因为**权限不同** —— 观察模式只该有写的能力，不该顺带去查。
 *
 * @param {string[]} toolNames
 * @returns {string[]}
 */
export function pickMemoryWriteTools(toolNames) {
  const out = [];
  for (const raw of Array.isArray(toolNames) ? toolNames : []) {
    const n = String(raw ?? '').trim();
    const m = /^mcp__([A-Za-z0-9_-]+)__([A-Za-z0-9_]+)$/.exec(n);
    if (!m) continue;
    if (m[2] !== 'memory_remember') continue;
    out.push(n);
  }
  return [...new Set(out)];
}
