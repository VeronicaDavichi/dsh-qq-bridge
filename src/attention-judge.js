// 关注期的「这条在说我吗」判断器 —— 实际调 LLM 的那一层。
//
// 纯计算在 `src/attention.js`；这里负责**调模型并保证绝不卡住**。
//
// ## 为什么不直接内联到 index.js
//
// `quick.js` 的收流里有三条血泪教训（都写在那儿了）：
//   ① 不能只指望 `signal` —— 有些实现不理会，会卡死，必须再跟一个超时 Promise 赛跑
//   ② **不能传 `stop`** —— `llm-pi-ai` 不支持，会返回 UNSUPPORTED_OPTION + 空输出
//   ③ 必须记下 `finish.reason` —— 否则「模型报错」和「模型没说话」长得一样
//
// 照抄一遍就等于把这三条重新踩一次。所以做成和 `quickDecide` 同构的一层。
//
// @see src/quick.js 的 quickDecide
import { ATTENTION_SYSTEM, buildAttentionInput, parseAttentionVerdict, DEFAULT_CONTEXT } from './attention.js';

/**
 * 跑一次「在说我吗」判断。
 *
 * **永不抛错**：任何异常都折成 `{ verdict: 'unrelated', error }`。
 * 判断失败就当无关 —— 卡住比漏接一句更糟。
 *
 * @param {object} opts
 * @param {(o: object) => AsyncIterable} opts.stream  `llm.stream`
 * @param {string} [opts.provider]
 * @param {string} [opts.model]
 * @param {Array<{name?: string, id?: string, text?: string}>} opts.messages  待判的消息（取尾部 N 条）
 * @param {number} [opts.context]    带几条上文
 * @param {number} [opts.timeoutMs]
 * @returns {Promise<{ verdict: 'related'|'unrelated', raw: string, ms: number, error?: string }>}
 */
export async function judgeAttention(opts = {}) {
  const t0 = Date.now();
  const timeoutMs = Math.max(500, Number(opts.timeoutMs) || 4000);
  const context = Number(opts.context) || DEFAULT_CONTEXT;

  const input = buildAttentionInput(opts.messages, context);
  if (!input.trim()) {
    return { verdict: 'unrelated', raw: '', ms: 0, error: 'empty-input' };
  }

  const controller = new AbortController();
  let timedOut = false;
  let raw = '';
  let timer = null;
  /** @type {any} */
  let finish = null;

  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      try {
        controller.abort();
      } catch {
        /* 已 abort */
      }
      reject(new Error('timeout'));
    }, timeoutMs);
  });

  const collect = (async () => {
    const stream = opts.stream({
      provider: opts.provider,
      model: opts.model,
      system: ATTENTION_SYSTEM,
      messages: [{ role: 'user', content: [{ type: 'text', text: input }] }],
      // 只需要一个字符；留 2 个 token 余量（见 quick.js 的 maxTokens 注释）
      maxTokens: 2,
      temperature: 0,
      // ⚠️ 不传 stop（llm-pi-ai 不支持）
      signal: controller.signal,
    });
    for await (const chunk of stream) {
      if (chunk?.type === 'text-delta') raw += chunk.text ?? '';
      if (chunk?.type === 'finish') {
        finish = chunk.reason ?? null;
        break;
      }
    }
  })();

  try {
    await Promise.race([collect, timeoutPromise]);
  } catch (e) {
    return {
      verdict: 'unrelated',
      raw,
      ms: Date.now() - t0,
      error: timedOut ? 'timeout' : String(e?.message ?? e).slice(0, 80),
    };
  } finally {
    if (timer) clearTimeout(timer);
    // collect 可能还在跑，吞掉后续 rejection，避免 unhandledRejection
    collect.catch(() => {});
  }

  const verdict = parseAttentionVerdict(raw);
  const finishKind = finish && typeof finish === 'object' ? String(finish.kind ?? '') : '';

  // 空输出 + 非 stop ⇒ 算失败（别把「模型报错」当成「它觉得无关」）
  const blank = !String(raw).trim();
  if (blank && finishKind && finishKind !== 'stop') {
    return { verdict: 'unrelated', raw, ms: Date.now() - t0, error: `finish:${finishKind}` };
  }

  return { verdict, raw, ms: Date.now() - t0 };
}
