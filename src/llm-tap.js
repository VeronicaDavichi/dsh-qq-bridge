// `llm/stream` 旁路捕获器（002 Task 7.1 + 7.2）。
//
// 目的：把**每一轮真实发给模型的请求**和**模型实际返回**记下来，供调试栏查看。
// 数据来源是 DSH 的 waterfall 事件：
//
//   'llm/stream'(this: LlmRuntime, options: GenerateOptions, next) => AsyncIterable<StreamChunk>
//
// `options` 里有 `messages` / `system` / `tools` / `sessionId` / `purpose`。
//
// ⚠️ 三条硬要求（设计文档里写死的，每条都对应一个真实风险）：
//   1. **原样透传**每个 chunk —— 中间改内容会污染模型输出
//   2. **记录失败绝不影响 LLM 调用** —— 写库异常自己吞掉，只记日志
//   3. **不缓冲整条流** —— yield 立即发生，积累只用于事后落库
//
// ⚠️ 请求对象是 deep-frozen 的（DSH 原文：listeners read it, never rewrite it），
//   所以这里只读不写。

/** 四档调试级别（会话级 `debugLevel`） */
export const DEBUG_LEVELS = ['off', 'info', 'debug', 'trace'];

/** debug 档下，文本类字段截断到这个长度 */
export const DEBUG_TEXT_LIMIT = 500;

/**
 * 同一会话里「第几轮 / 第几步」的内存游标。
 *
 * `llm/stream` 的 options **不含** turn/step（那是 agent 层的事），
 * 所以由外部（index.js 监听 `agent/pre-step`）维护，这里只读。
 * 取不到就记 null，**不能因此丢掉整条记录**。
 */
export class Cursor {
  constructor() {
    /** @type {Map<string, { turn: number, step: number }>} */
    this.bySession = new Map();
  }

  set(sessionId, turn, step) {
    const k = String(sessionId ?? '');
    if (!k) return;
    this.bySession.set(k, { turn: Number(turn) || 0, step: Number(step) || 0 });
  }

  get(sessionId) {
    const v = this.bySession.get(String(sessionId ?? ''));
    return v ? { turn: v.turn, step: v.step } : { turn: null, step: null };
  }

  clear(sessionId) {
    this.bySession.delete(String(sessionId ?? ''));
  }
}

/** 一段 content 里的纯文本（给 roles / 摘要用） */
function textOfContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  let out = '';
  for (const b of content) {
    if (b?.type === 'text' && typeof b.text === 'string') out += b.text;
  }
  return out;
}

/** 把 system prompt 变成「可核对的摘要」（debug 档不让它白占地方） */
function digestText(text) {
  const s = String(text ?? '');
  if (!s) return '';
  // 这里不用 crypto：只要「能对上就行」，不需要密码学强度，
  // 而且同步算 hash 不引入 async 复杂度。用长度 + 首尾片段。
  const head = s.slice(0, 24).replace(/\s+/g, ' ');
  const tail = s.slice(-24).replace(/\s+/g, ' ');
  return `len=${s.length} head="${head}" tail="${tail}"`;
}

/** 按级别截断文本 */
function clip(text, level) {
  const s = String(text ?? '');
  if (level === 'trace') return s;
  // debug：截断但**要能看出被截断过**，不然会以为是原文就这点
  if (s.length <= DEBUG_TEXT_LIMIT) return s;
  return `${s.slice(0, DEBUG_TEXT_LIMIT)}…[truncated ${s.length - DEBUG_TEXT_LIMIT} chars]`;
}

/**
 * 从 options 里取出「这个请求的 system prompt」。
 *
 * ⚠️ 2026-11-26 真机发现：DSH 的 system prompt 走 `systemPrompt.section()`
 * 机制时，最终是作为 **`messages[0]` 的 role:'system' 消息**发出去的，
 * `options.system` 是**空串**。
 *
 * 真机证据（qq-bridge 的 QQ 人设就是这么注入的）：
 * ```
 * messages[0] = { role:'system', content:[{ type:'text', text:'You are a member of a QQ group chat…' }] }
 * options.system = ''
 * ```
 *
 * 所以只读 `options.system` 会让调试栏的「system」一栏永远是空的 ——
 * 用户得自己去 messages 里翻，那不叫「方便调试」。
 *
 * @param {object} options
 * @returns {string}
 */
function systemOf(options) {
  const direct = String(options?.system ?? '');
  if (direct) return direct;
  const messages = Array.isArray(options?.messages) ? options.messages : [];
  const first = messages[0];
  if (first?.role === 'system') return textOfContent(first.content);
  return '';
}

/**
 * 按调试级别整理「请求侧」要落库的内容。
 *
 * **纯函数**，给定 (options, level) 永远同样结果 —— 方便断言每档到底记了什么。
 *
 * @param {object} options `GenerateOptions`
 * @param {'off'|'info'|'debug'|'trace'} level
 * @returns {{ roles: string[], toolNames: string[], systemPrompt: string, messages: string }}
 *   `info` 档下 `systemPrompt` / `messages` 都是空串（只记结构）
 */
export function redactRequest(options, level) {
  const messages = Array.isArray(options?.messages) ? options.messages : [];
  const roles = messages.map((m) => String(m?.role ?? '?'));
  const toolNames = Array.isArray(options?.tools) ? options.tools.map((t) => String(t?.name ?? '?')) : [];

  if (level === 'info') return { roles, toolNames, systemPrompt: '', messages: '' };

  // system 可能藏在 messages[0]（见 systemOf 的说明）
  const system = systemOf(options);
  const systemPrompt = level === 'trace' ? system : digestText(system);

  // messages：trace 存完整 JSON；debug 存「角色 + 截断正文」
  let msgText;
  if (level === 'trace') {
    msgText = JSON.stringify(
      messages.map((m) => ({ role: m?.role, content: m?.content })),
      null,
      0,
    );
  } else {
    msgText = messages
      .map((m) => {
        const t = textOfContent(m?.content);
        return `[${m?.role}] ${clip(t, level)}`;
      })
      .join('\n');
  }

  return { roles, toolNames, systemPrompt, messages: msgText };
}

/**
 * 流式累加器：边收边攒，`finish` 时给出汇总。
 *
 * **不缓冲整条流**的意思是：chunk 原样往下走，这里只是顺手记点摘要。
 * 文本还是要拼起来（否则记不下「模型说了什么」），但那是**必要**的，
 * 而且体积由 `clip()` 控制。
 */
export function createAccumulator() {
  let text = '';
  let reasoning = '';
  /** @type {Map<string, { name: string, args: string }>} */
  const toolCalls = new Map();
  let usage = null;
  let finishReason = null;
  let sawError = null;

  return {
    push(chunk) {
      const c = chunk;
      if (!c || typeof c !== 'object') return;
      if (c.type === 'text-delta') text += c.text ?? '';
      else if (c.type === 'reasoning-delta') reasoning += c.text ?? '';
      else if (c.type === 'tool-call-delta') {
        const id = String(c.id ?? '');
        const cur = toolCalls.get(id) ?? { name: String(c.name ?? ''), args: '' };
        if (c.name) cur.name = String(c.name);
        cur.args += c.argumentsDelta ?? '';
        toolCalls.set(id, cur);
      } else if (c.type === 'block-end') {
        // 工具调用的完整块（比自己拼 delta 更可靠）
        const b = c.block;
        if (b && b.type === 'tool-call') {
          const id = String(b.id ?? '');
          toolCalls.set(id, { name: String(b.name ?? ''), args: String(b.arguments ?? '') });
        }
      } else if (c.type === 'usage') {
        usage = c.usage ?? null;
      } else if (c.type === 'finish') {
        finishReason = c.reason ?? null;
      }
    },
    fail(e) {
      sawError = e;
    },
    result() {
      return {
        text,
        reasoning,
        toolCalls: [...toolCalls.entries()].map(([id, v]) => ({ id, name: v.name, args: v.args })),
        usage,
        finishReason,
        error: sawError,
      };
    },
  };
}

/**
 * 包一层流：**逐 chunk 原样透传**，同时喂给累加器，结束时回调。
 *
 * @param {AsyncIterable} stream  `next()` 返回的原始流
 * @param {ReturnType<createAccumulator>} acc
 * @param {(r: object) => void} onDone
 * @returns {AsyncGenerator} 与入参等价的流
 */
export async function* tapStream(stream, acc, onDone) {
  try {
    for await (const chunk of stream) {
      // 先攒后发？不 —— 先发。攒的动作要快，不能让模型输出等我们。
      acc.push(chunk);
      yield chunk;
    }
  } catch (e) {
    acc.fail(e);
    throw e; // 错误必须继续往上抛，否则上层以为流正常结束
  } finally {
    // 无论正常结束还是抛错/中断，都要落一次库
    try {
      onDone(acc.result());
    } catch {
      // 记录失败绝不能影响 LLM 调用（硬要求 2）
    }
  }
}

/**
 * 组装一次调用的「结构行」（不含 payload）。
 *
 * @param {object} opts
 * @param {object} opts.request  `redactRequest()` 的结果
 * @param {object} opts.outcome  `accumulator.result()` 的结果
 * @param {'info'|'debug'|'trace'} opts.level
 * @param {object} opts.options  `GenerateOptions`（取 provider/model/purpose/sessionId）
 * @param {{turn: number|null, step: number|null}} opts.cursor
 * @param {number} opts.startedAt
 * @param {number} opts.endedAt
 * @returns {object}
 */
export function buildCallRow({ request, outcome, level, options, cursor, startedAt, endedAt }) {
  const finish = outcome.finishReason;
  const finishKind = finish && typeof finish === 'object' ? String(finish.kind ?? '') : '';

  return {
    sessionId: String(options?.sessionId ?? ''),
    turn: cursor?.turn ?? null,
    step: cursor?.step ?? null,
    provider: String(options?.provider ?? ''),
    model: String(options?.model ?? ''),
    purpose: String(options?.purpose ?? ''),
    debugLevel: level,
    roles: JSON.stringify(request.roles),
    toolNames: JSON.stringify(request.toolNames),
    // 「实际发生了哪些工具调用」—— 参数按级别截断，避免 trace 以外也存大块
    toolCalls: JSON.stringify(
      outcome.toolCalls.map((t) => ({
        name: t.name,
        args: level === 'trace' ? t.args : clip(t.args, level),
      })),
    ),
    finishReason: finishKind || null,
    inputTokens: outcome.usage?.inputTokens ?? null,
    outputTokens: outcome.usage?.outputTokens ?? null,
    error: outcome.error ? String(outcome.error?.message ?? outcome.error).slice(0, 300) : null,
    startedAt,
    endedAt,
    durationMs: Math.max(0, endedAt - startedAt),
  };
}

/**
 * 组装 payload 行（大字段）。
 *
 * `info` 档**不写 payload**（返回 null）—— 那档只记结构。
 *
 * @returns {{ systemPrompt: string, messages: string, response: string } | null}
 */
export function buildPayload({ request, outcome, level }) {
  if (level === 'info') return null;
  return {
    systemPrompt: request.systemPrompt,
    messages: request.messages,
    response: clip(outcome.text, level),
  };
}
