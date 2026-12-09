// 「调一次模型，收一段文本」—— 关注判断和观察打包判断共用的底层。
//
// ## 为什么抽出来
//
// `quick.js` 的收流里有三条血泪教训（都写在那边了）：
//   ① 不能只指望 `signal` —— 有些实现不理会，会卡死，必须再跟超时 Promise 赛跑
//   ② **不能传 `stop`** —— `llm-pi-ai` 不支持，会返回 UNSUPPORTED_OPTION + 空输出
//   ③ 必须记下 `finish.reason` —— 否则「模型报错」和「模型没说话」长得一样
//
// `attention-judge.js` 已经照抄了一遍。再给「观察打包」抄第二遍就会变成
// `mergeSkills` 那种两份实现 —— 改一份另一份腐坏。所以抽到这里。
//
// @see src/quick.js 的 quickDecide（原始出处）

/**
 * 调一次模型并收集文本。**永不抛错。**
 *
 * @param {object} opts
 * @param {(o: object) => AsyncIterable} opts.stream  `llm.stream`
 * @param {string} [opts.provider]
 * @param {string} [opts.model]
 * @param {string} opts.system
 * @param {string} opts.userText
 * @param {number} [opts.maxTokens]
 * @param {number} [opts.timeoutMs]
 * @returns {Promise<{ text: string, ms: number, error?: string }>}
 */
export async function collectOnce(opts = {}) {
  const t0 = Date.now();
  const timeoutMs = Math.max(500, Number(opts.timeoutMs) || 4000);
  const userText = String(opts.userText ?? '');
  if (!userText.trim()) return { text: '', ms: 0, error: 'empty-input' };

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
      system: opts.system,
      messages: [{ role: 'user', content: [{ type: 'text', text: userText }] }],
      maxTokens: Math.max(1, Number(opts.maxTokens) || 2),
      temperature: 0,
      // ⚠️ 不传 stop（llm-pi-ai 不支持，见 quick.js 的注释）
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
      text: raw,
      ms: Date.now() - t0,
      error: timedOut ? 'timeout' : String(e?.message ?? e).slice(0, 80),
    };
  } finally {
    if (timer) clearTimeout(timer);
    // collect 可能还在跑，吞掉后续 rejection，避免 unhandledRejection
    collect.catch(() => {});
  }

  const finishKind = finish && typeof finish === 'object' ? String(finish.kind ?? '') : '';
  const fail = finish && typeof finish === 'object' ? finish.failure ?? null : null;
  const blank = !String(raw).trim();

  // 空输出 + 非 stop ⇒ 算失败（别把「模型报错」当成「模型没话说」）
  if (blank && finishKind && finishKind !== 'stop') {
    const detail = fail ? [fail.code, String(fail.message ?? '').slice(0, 60)].filter(Boolean).join(' / ') : '';
    return { text: '', ms: Date.now() - t0, error: `finish:${finishKind}${detail ? `(${detail})` : ''}` };
  }

  return { text: raw, ms: Date.now() - t0 };
}
