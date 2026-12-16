// 敏感输出检测（2026-12-15）。
//
// 背景：真机上模型把 DSML 工具调用模板（<｜｜DSML｜｜ calls> ... invoke ...）
// 当普通文本输出，桥接直接发到了 QQ。主人要求：
//   「阻止鱼向非紧急联系人打印 llm模板、apikey 等敏感信息」
// 后续收紧（2026-12-15）：任何 QQ 会话（含紧急联系人）都不许出现这些内容——
// 紧急会话只影响工具/权限，不放行敏感输出。
//
// 本模块不碰 console（日志由调用方打）：
//   - detectSensitiveOutput(text, { secrets }) → 命中 LLM 模板 / API key / 已知密钥值
//   - guardOutgoingText({ text, secrets }) → 发送前兜底：命中即 blocked
//   - sanitizeSensitiveStream(stream, { secrets }) → QQ 模型流清洗：text/reasoning 块
//     缓冲到 block-end 后整块检测，命中就替换成安全文案（block-end 同步改）

/** 常见的 API key 形态 + 密钥字段，避免把整个配置/环境变量贴到 QQ */
const KEY_PATTERNS = [
  [/\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}\b/, 'API key（sk-）'],
  [/\bAIza[0-9A-Za-z_-]{25,}/, 'API key（Google）'],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/, 'GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/, 'GitHub token'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}/, 'Slack token'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key'],
  [
    /\b(?:api[_-]?key|apikey|access[_-]?token|secret[_-]?key|client[_-]?secret|password)\b\s*[:=]\s*["']?[^\s"'`,;]{6,}/i,
    'apiKey/密钥字段',
  ],
  [
    /\b[A-Z][A-Z0-9_]*(?:API_KEY|TOKEN|SECRET|PASSWORD)\b\s*[:=]\s*["']?[^\s"'`,;]{6,}/,
    '环境变量密钥',
  ],
  [/\bAuthorization\s*:\s*Bearer\s+[A-Za-z0-9._~+/=-]{12,}/i, 'Bearer 凭证'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/, 'Bearer 凭证'],
  [/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/, '私钥'],
];

/** LLM 内部模板/特殊 token（DSML 等），以及被整段抄出来的内置人设/硬约束模板 */
const TEMPLATE_PATTERNS = [
  // DeepSeek DSML：<｜｜DSML｜｜ calls> / </｜｜DSML｜｜ invoke> / <｜｜DSML｜｜ parameter ...>
  [/<\/?[｜|]{1,2}\s*DSML\s*[｜|]{1,2}/i, 'DSML 模板'],
  // DeepSeek 特殊 token：<｜begin▁of▁sentence｜> / <｜User｜> / <｜Assistant｜> / <｜tool▁calls▁begin｜> 等
  [
    /<\s*[｜|]{1,2}\s*(?:begin|end|User|Assistant|System|tool|fim|im_start|im_end|sentence)[^>\n]{0,60}[｜|]{1,2}\s*>/i,
    'LLM 特殊 token',
  ],
  // 其他常见 chat template 标记
  [/<\|im_(?:start|end)\|>/i, 'chat template'],
  [/<\|(?:system|user|assistant|tool)\|>/i, 'chat template'],
  [/<<SYS>>|<\/SYS>|\[INST\]|\[\/INST\]/i, 'chat template'],
  [/<\/?(?:tool_call|tool_calls|function_calls)\b/i, 'tool-call 模板'],
  // 内置 QQ 人设/硬约束模板被整段抄出来
  [
    /You are a member of a QQ group chat\. You are NOT a coding assistant\./,
    'QQ 人设模板',
  ],
  [/【硬性约束\s*·\s*系统级/, '系统硬约束模板'],
];

/**
 * 从环境变量里收集「名字像密钥」的值（只用于匹配，不打印）。
 * @param {Record<string,string|undefined>} [env]
 * @returns {string[]}
 */
export function collectKnownSecrets(env = process.env) {
  const out = [];
  const nameRe = /(API[_-]?KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i;
  for (const [k, v] of Object.entries(env ?? {})) {
    if (!nameRe.test(k)) continue;
    if (typeof v !== 'string') continue;
    const s = v.trim();
    if (s.length >= 8) out.push(s);
  }
  return [...new Set(out)];
}

/**
 * 检测一段文本是否含敏感内容。
 * @param {string} text
 * @param {{secrets?: string[]}} [opts]
 * @returns {{sensitive: boolean, kind: string, reason: string}}
 */
export function detectSensitiveOutput(text, opts = {}) {
  const s = String(text ?? '');
  if (!s) return { sensitive: false, kind: '', reason: '' };

  for (const [re, label] of TEMPLATE_PATTERNS) {
    if (re.test(s)) return { sensitive: true, kind: 'llm_template', reason: `LLM 模板（${label}）` };
  }
  for (const [re, label] of KEY_PATTERNS) {
    if (re.test(s)) return { sensitive: true, kind: 'api_key', reason: `API key / 密钥（${label}）` };
  }
  for (const sec of Array.isArray(opts.secrets) ? opts.secrets : []) {
    const v = String(sec ?? '');
    if (v.length >= 8 && s.includes(v)) {
      return { sensitive: true, kind: 'secret', reason: '已知密钥值' };
    }
  }
  return { sensitive: false, kind: '', reason: '' };
}

/**
 * 发送前守卫：**任何 QQ 目标/会话**命中敏感内容一律拦截。
 * 2026-12-15 主人反馈：紧急联系人会话也不许把 DSML 模板发到 QQ（`/零工具` 后模型仍照吐），
 * 所以不再给紧急会话开敏感内容豁免（紧急会话只影响工具/权限，不放行敏感输出）。
 * @param {{text: string, secrets?: string[]}} opts
 * @returns {{blocked: boolean, reason: string}}
 */
export function guardOutgoingText(opts = {}) {
  const hit = detectSensitiveOutput(opts.text, { secrets: opts.secrets });
  if (hit.sensitive) return { blocked: true, reason: hit.reason };
  return { blocked: false, reason: '' };
}

/** 流拦截时的安全替换文案（文本块） */
export const STREAM_TEXT_BLOCKED = '（这条回复包含工具调用模板或敏感信息，已被安全拦截。）';
/** 流拦截时的安全替换文案（推理块） */
export const STREAM_REASONING_BLOCKED = '（推理内容含敏感信息，已过滤）';

/**
 * 模型流清洗器（2026-12-15 主人要求：连 DSH 界面都不出现工具调用模板）。
 *
 * 做法：QQ 会话的 text / reasoning block 的 delta 先按 block 缓冲；
 * 到 block-end 时（或 finish 兜底 flush）用 detectSensitiveOutput 整块检测：
 *   - 命中 LLM 模板 / API key / 已知密钥 → 整块文本替换成安全提示（block-end 的 block 也改）；
 *   - 未命中 → 原样一次性发出缓冲文本 + block-end。
 *
 * 代价：文本块不再是逐 token 流式显示，而是在该 block 结束时一次出现（保安全优先）。
 * 其他 chunk（tool-call、usage、finish、未知类型）原样透传。
 *
 * @param {AsyncIterable} stream
 * @param {{secrets?: string[]}} [opts]
 * @returns {AsyncGenerator}
 */
export async function* sanitizeSensitiveStream(stream, opts = {}) {
  const secrets = Array.isArray(opts.secrets) ? opts.secrets : [];
  /** @type {Map<number, {kind: 'text'|'reasoning', text: string}>} */
  const entries = new Map();
  const deltaTypeOf = (kind) => (kind === 'text' ? 'text-delta' : 'reasoning-delta');
  const safeTextOf = (kind) => (kind === 'text' ? STREAM_TEXT_BLOCKED : STREAM_REASONING_BLOCKED);
  const sanitize = (kind, text) => {
    const s = String(text ?? '');
    const hit = detectSensitiveOutput(s, { secrets });
    return hit.sensitive ? safeTextOf(kind) : s;
  };

  for await (const chunk of stream) {
    if (!chunk || typeof chunk !== 'object') {
      yield chunk;
      continue;
    }
    if (chunk.type === 'block-start') {
      if (chunk.blockType === 'text' || chunk.blockType === 'reasoning') {
        entries.set(chunk.index, { kind: chunk.blockType, text: '' });
      }
      yield chunk;
      continue;
    }
    if (chunk.type === 'text-delta' || chunk.type === 'reasoning-delta') {
      const kind = chunk.type === 'text-delta' ? 'text' : 'reasoning';
      const cur = entries.get(chunk.index) ?? { kind, text: '' };
      cur.text += String(chunk.text ?? '');
      entries.set(chunk.index, cur);
      // 缓冲到 block-end 再统一检测/发出
      continue;
    }
    if (chunk.type === 'block-end') {
      const block = chunk.block;
      const kind =
        block?.type === 'text' ? 'text' : block?.type === 'reasoning' ? 'reasoning' : null;
      if (!kind) {
        entries.delete(chunk.index);
        yield chunk;
        continue;
      }
      const cur = entries.get(chunk.index);
      const original = typeof block.text === 'string' ? block.text : cur?.text ?? '';
      const final = sanitize(kind, original);
      yield { type: deltaTypeOf(kind), index: chunk.index, text: final };
      if (final !== original) {
        yield { ...chunk, block: { ...block, text: final } };
      } else {
        yield chunk;
      }
      entries.delete(chunk.index);
      continue;
    }
    if (chunk.type === 'finish') {
      // 个别 adapter 不发 block-end：在 finish 前把残留缓冲安全吐出
      for (const [index, cur] of [...entries]) {
        yield { type: deltaTypeOf(cur.kind), index, text: sanitize(cur.kind, cur.text) };
      }
      entries.clear();
      yield chunk;
      continue;
    }
    yield chunk;
  }
  // 流结束仍没闭合的块：兜底 flush
  for (const [index, cur] of [...entries]) {
    yield { type: deltaTypeOf(cur.kind), index, text: sanitize(cur.kind, cur.text) };
  }
}
