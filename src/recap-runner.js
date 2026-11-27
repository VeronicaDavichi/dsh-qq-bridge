// 回顾编排器（012 Phase 4.3）。
//
// 把纯函数层串成一条流水线：
//   拉历史 → 裁剪 → 拼提示词 → 小调用 → 解析 → 注入文本
//
// ⚠️ **永不抛**。任何一步失败都返回 null，让调用方静默跳过 ——
// 回顾是锦上添花，不能因为它影响回复（008 的降级原则）。
//
// 单独成文件而不是塞进 index.js 的原因：这里要能脱离 DSH 用假 transport/假 LLM 单测，
// 而 index.js 是 apply() 里的一大坨闭包，测不了。
import {
  MIN_HISTORY,
  DEFAULT_TIMEOUT_MS,
  clampByKey,
  pickHistory,
  buildRecapSystem,
  buildRecapInput,
  parseRecap,
  formatRecapBlock,
} from './recap.js';

/**
 * 跑一次回顾。**任何失败都返回 `{ok:false, ...}`，不抛。**
 *
 * @param {object} opts
 * @param {string} opts.groupId
 * @param {number} opts.sleepMs            睡了多久（来自 shouldRecap）
 * @param {object} opts.values             会话级生效配置（effective().values）
 * @param {(groupId: string, o: object) => Promise<Array>} opts.fetchHistory
 * @param {(args: object) => AsyncIterable} opts.stream   llm.stream
 * @param {(s: string) => void} [opts.log]
 * @param {number} [opts.now]
 * @returns {Promise<{ok: boolean, block?: string, recap?: object, tookMs: number,
 *   fetched?: number, kept?: number, reason?: string, finishKind?: string}>}
 */
export async function buildRecap(opts = {}) {
  const t0 = Date.now();
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const values = opts.values ?? {};
  const done = (extra) => ({ ...extra, tookMs: Date.now() - t0 });

  // ① 开关
  if (values.recapEnabled === false) {
    return done({ ok: false, reason: '回顾已关闭（recapEnabled=false）' });
  }

  // ② 配置夹紧（防御式：即使上层没夹，这里也不会拉 10 万条）
  const maxCount = clampByKey('maxCount', values.recapMaxCount);
  const maxAgeMinutes = clampByKey('maxAgeMinutes', values.recapMaxAgeMinutes);
  const maxTokens = clampByKey('maxTokens', values.recapMaxTokens);

  // ③ 拉历史
  let raw = [];
  try {
    raw = await opts.fetchHistory(String(opts.groupId ?? ''), { count: maxCount, timeoutMs: 2000 });
  } catch (e) {
    return done({ ok: false, reason: `拉历史抛错：${String(e?.message ?? e).slice(0, 120)}` });
  }
  if (!Array.isArray(raw)) {
    return done({ ok: false, reason: `拉历史返回的不是数组（${typeof raw}）` });
  }

  // ④ 裁剪
  const kept = pickHistory(raw, {
    maxAgeMs: maxAgeMinutes * 60000,
    maxCount,
    now: opts.now ?? Date.now(),
  });
  if (kept.length < MIN_HISTORY) {
    return done({
      ok: false,
      fetched: raw.length,
      kept: kept.length,
      reason: `可用历史只有 ${kept.length} 条（< ${MIN_HISTORY}），不值得总结`,
    });
  }

  // ⑤ 小调用（无人设 + 小 maxTokens + 超时赛跑）
  const controller = new AbortController();
  let rawText = '';
  let finish = null;
  let timedOut = false;
  let timer = null;

  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      try {
        controller.abort();
      } catch {
        /* 已 abort */
      }
      reject(new Error('timeout'));
    }, DEFAULT_TIMEOUT_MS);
  });

  const collect = (async () => {
    const stream = opts.stream({
      system: buildRecapSystem(),
      messages: [{ role: 'user', content: [{ type: 'text', text: buildRecapInput(kept) }] }],
      maxTokens,
      temperature: 0,
      signal: controller.signal,
      // ⚠️ 不传 `stop`：当前 provider（llm-pi-ai）不支持 GenerateOptions.stop，
      //    带上会直接 finish{kind:'error',UNSUPPORTED_OPTION}（2026-11-27 实测）。
    });
    for await (const chunk of stream) {
      if (chunk?.type === 'text-delta') rawText += chunk.text ?? '';
      if (chunk?.type === 'finish') {
        finish = chunk.reason ?? null;
        break;
      }
    }
  })();

  try {
    await Promise.race([collect, timeoutPromise]);
  } catch (e) {
    return done({
      ok: false,
      fetched: raw.length,
      kept: kept.length,
      reason: timedOut ? `总结调用超时（${DEFAULT_TIMEOUT_MS}ms）` : `总结调用失败：${String(e?.message ?? e).slice(0, 120)}`,
    });
  } finally {
    if (timer) clearTimeout(timer);
  }

  const finishKind = finish && typeof finish === 'object' ? String(finish.kind ?? '') : '';
  if (finishKind === 'error') {
    const fail = finish.failure ?? {};
    return done({
      ok: false,
      fetched: raw.length,
      kept: kept.length,
      finishKind,
      reason: `模型报了错：${[fail.code, String(fail.message ?? '').slice(0, 80)].filter(Boolean).join(' / ')}`,
    });
  }

  // ⑥ 解析
  const recap = parseRecap(rawText);
  if (!recap) {
    return done({
      ok: false,
      fetched: raw.length,
      kept: kept.length,
      finishKind,
      reason: `解析不出结构（原始输出前 80 字：「${rawText.replace(/\s+/g, ' ').trim().slice(0, 80)}」）`,
    });
  }

  // ⑦ 组装注入文本
  const block = formatRecapBlock({ ...recap, sleepMs: opts.sleepMs ?? 0 });
  if (!block) {
    return done({ ok: false, fetched: raw.length, kept: kept.length, reason: '注入文本为空（mood 缺失）' });
  }

  return done({ ok: true, block, recap, fetched: raw.length, kept: kept.length, finishKind });
}
