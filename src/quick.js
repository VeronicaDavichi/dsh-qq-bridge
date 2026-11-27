// 快问快答：一次极短的 LLM 调用，决定这一轮走哪条路（2026-11-24 姐姐定的）。
//
// 姐姐原话：
//   「复读可以跟是否要发表情一起做，让它快问快答毫秒级判断完后，直接代码复读」
//   「先用 llm、限定 max token、走一个超快的快问快答」
//   「表情需要一点提示词，就是现在有的表情包分类，它直接选一个分类出来」
//
// 三层判定（从快到慢，命中就短路）：
//   ① 群里已经在复读（纯规则，0 成本）→ 代码直接复读
//   ② 快问快答（maxTokens=1）→ 复读 / **直接选表情分类** / 正常回
//   ③ 正常回复（完整 turn）
//
// ⚠️ 为什么不让模型直接说那句复读的话：
//   完整 turn 要带上全部历史 + system prompt，输入就有几千 token。
//   这里只要 **1 个 token**，输入也只有最近几条消息，快一个数量级。
//   而且是「代码复读」—— 保证一字不差，不会被模型顺手加戏。

/** 快问快答的输出约定 */
export const VERDICTS = {
  repeat: 'repetition',
  sticker: 'sticker',
  reply: 'reply',
};

/**
 * 表情分类（默认七类，来自 docs/sticker-scene-labels.md 的实测标注）。
 * 用户可以在配置里改，序号会跟着变。
 */
export const DEFAULT_CATEGORIES = ['典', '孝', '急', '乐', '绷', '麻', '草'];

/**
 * 拼系统提示词。
 *
 * 关键设计：**只用一个字符作答**，且 `R` / `0` / 数字 三组不重叠 ——
 * 这样 maxTokens=1 也不会被截断成歧义输出。
 *
 * @param {string[]} [categories]
 * @returns {string}
 */
export function buildQuickSystem(categories = [], scenes = []) {
  const cats = (categories ?? []).filter(Boolean);
  const list = (Array.isArray(scenes) ? scenes : []).filter((x) => x && x.note);

  // ── 场景模式（2026-11-27）：把「粗筛出来的几张表情的场景描述」给模型挑 ──
  //
  // 为什么用场景而不是分类：主人人工标了 105 张后确认，**场景描述精度更高**，
  // 而 8 个分类太粗（「无语」既可能是麻、典、绷、草）。
  // 为什么只给 8 条：全量 218 条约 4000 token，太贵；本地字符检索先粗筛，
  // 这里只做最终决断，输入约 200 token。
  if (list.length) {
    const lines = list.map((x, i) => `${i + 1}. ${String(x.note).slice(0, 60)}`);
    return [
      '你是 QQ 群聊的表情挑选器。看最近几条消息，只输出**一个字符**，不要别的东西：',
      'R = 群里在复读（大家刷同一句），应该跟着复读',
      '0 = 不回表情（正常回一句话，或者这些表情都不贴切）',
      '1~N = 发下面第 N 张表情（只在**场景真的贴切**时才发，勉强就别发）',
      '',
      '可以发的表情（按相关度从高到低排好了）：',
      ...lines,
      '',
      '只输出那一个字符（R、0 或数字）。',
    ].join('\n');
  }

  // ── 分类模式（旧行为，保留以兼容；只在没有场景候选时用）──
  const catLine = cats.map((c, i) => `${i + 1}=${c}`).join('  ');
  return [
    '你是 QQ 群聊的动作分类器。看最近几条消息，只输出**一个字符**，不要任何别的东西：',
    'R = 群里在复读（大家刷同一句），应该跟着复读',
    '0 = 正常回一句话',
    cats.length ? `${catLine} = 发这个分类的表情包，不配文字` : '',
    '只输出那一个字符（R、0 或数字）。',
  ]
    .filter(Boolean)
    .join('\n');
}

/** 输出解析：数字优先，其次容忍模型输出中文词 */
/**
 * @param {string} raw
 * @param {string[]} [categories]
 * @returns {{ verdict: 'repetition'|'sticker'|'reply'|null, category?: string }}
 */
export function parseQuickVerdict(raw, categories = [], scenes = []) {
  // 只看**第一行**（原来靠 stop:['\n'] 截断，但 provider 不支持 stop）：
  // 模型偶尔会多吐一行解释，取第一行足够，也能保住「单字符」语义。
  const s = (String(raw ?? '').trim().split(/\r?\n/).find((x) => x.trim()) ?? '').trim();
  if (!s) return { verdict: null };
  const cats = (categories ?? []).filter(Boolean);

  // ① 复读：R / 复读 / 重复
  if (/^[Rr]$/.test(s) || /复读|重复|跟读|repetition/i.test(s)) return { verdict: VERDICTS.repeat };

  // ② 表情分类：**直接吐分类名**（最理想，模型有时会照抄词）
  for (const c of cats) {
    if (s === c) return { verdict: VERDICTS.sticker, category: c };
  }

  // ③ 数字
  const digit = /\d+/.exec(s);
  if (digit) {
    const n = Number(digit[0]);
    if (n === 0) return { verdict: VERDICTS.reply };
    // 场景模式下，数字是「第 N 条候选」的下标（1-based）
    const sc = (Array.isArray(scenes) ? scenes : []).filter((x) => x && x.note);
    if (sc.length && n >= 1 && n <= sc.length) {
      return { verdict: VERDICTS.sticker, stickerIndex: n - 1 };
    }
    if (n >= 1 && n <= cats.length) return { verdict: VERDICTS.sticker, category: cats[n - 1] };
  }

  // ④ 兜底词
  if (/正常|回复|reply/i.test(s)) return { verdict: VERDICTS.reply };
  if (/表情|贴图|sticker|emoji/i.test(s)) {
    // ⚠️ 场景模式**不猜第一张**：模型说「该发表情」却没给序号时，
    // 说明它没按格式来，这时宁可当「正常回」也不要随便发一张 ——
    // 发错图（比如在不该发的场合发政治梗）比不发表情糟糕得多。
    if ((Array.isArray(scenes) ? scenes : []).filter((x) => x && x.note).length) {
      return { verdict: VERDICTS.reply };
    }
    // 分类模式（旧行为）：取第一类（模型偶尔会漏）
    return { verdict: VERDICTS.sticker, category: cats[0] };
  }

  return { verdict: null };
}

/**
 * 从最近的增量消息构造快问快答的 user 输入。
 * 刻意**只带最近几条纯文本**，不带 system prompt、不带人设 —— 越短越快。
 *
 * @param {Array<{name?: string, id?: string, text: string}>} messages
 * @param {number} [window=6]
 * @returns {string}
 */
export function buildQuickInput(messages, window = 6) {
  const list = (messages ?? []).slice(-Math.max(1, window));
  const lines = list.map((m) => {
    const who = m?.name || m?.id || '某人';
    const text = String(m?.text ?? '').replace(/\s+/g, ' ').trim();
    return `${who}: ${text}`;
  });
  lines.push('');
  lines.push('只输出一个字符（R / 0 / 数字）：');
  return lines.join('\n');
}

/**
 * 跑一次快问快答。
 *
 * @param {object} opts
 * @param {(options: object) => AsyncIterable} opts.stream   ctx.llm.stream
 * @param {string} opts.provider
 * @param {string} opts.model
 * @param {Array} opts.messages        本轮增量
 * @param {string[]} [opts.categories] 表情分类
 * @param {number} [opts.maxTokens=1]
 * @param {number} [opts.timeoutMs=4000]
 * @param {number} [opts.window=6]
 * @returns {Promise<{ verdict: string|null, category?: string, raw: string, ms: number, error?: string }>}
 */
export async function quickDecide(opts) {
  const t0 = Date.now();
  const maxTokens = Math.max(1, Number(opts.maxTokens ?? 1));
  const timeoutMs = Math.max(200, Number(opts.timeoutMs ?? 4000));
  // ⚠️ 绝不默认成七类：分类只能来自该账号实际有的表情（姐姐 2026-11-24 纠正）
  const categories = (opts.categories ?? []).filter(Boolean);
  // 场景候选（本地粗筛结果）。有它就走场景模式：数字表示「第几张」而不是「哪个分类」
  const scenes = (Array.isArray(opts.scenes) ? opts.scenes : []).filter((x) => x && x.note);

  const messages = [
    {
      role: 'user',
      content: [{ type: 'text', text: buildQuickInput(opts.messages, opts.window) }],
    },
  ];

  const controller = new AbortController();
  let timedOut = false;
  let raw = '';
  let timer = null;
  /** @type {any} 流结束原因（用于区分「报错」和「没说话」） */
  let finish = null;

  // ⚠️ 不能只指望 stream 尊重 signal（实测假流不理会就卡住），
  // 这里**双保险**：既 abort，又跟一个超时 Promise 赛跑。
  // 「绝不卡住」是硬要求 —— 快问快答只是优化，卡住还不如不做。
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
      system: buildQuickSystem(categories, scenes),
      messages,
      maxTokens,
      temperature: 0,
      // ⚠️ 2026-11-27 **不能传 stop**：当前 provider 适配器（llm-pi-ai）不支持
      //    GenerateOptions.stop，会直接返回
      //    finish{kind:'error', failure:{code:'UNSUPPORTED_OPTION'}}，
      //    表现是「0ms、空输出」。实测快问快答因此 160 次调用无一成功，且查不出来。
      //    单字符语义改由 parseQuickVerdict「只看第一行」来保证。
      signal: controller.signal,
    });
    for await (const chunk of stream) {
      if (chunk?.type === 'text-delta') raw += chunk.text ?? '';
      if (chunk?.type === 'finish') {
        // ⚠️ 2026-11-27：原来这里直接 `break`，把 `finish.reason` 丢了。
        // 于是「模型报错」和「模型正常但没说话」在日志里长得一模一样，
        // 全是 `未知（0ms，原始「」）` —— 实测 160 次调用无一成功，
        // 而且查不出原因。把 reason 记下来，调用方才分得清。
        finish = chunk.reason ?? null;
        break;
      }
    }
  })();

  try {
    await Promise.race([collect, timeoutPromise]);
  } catch (e) {
    return {
      verdict: null,
      raw,
      ms: Date.now() - t0,
      error: timedOut ? 'timeout' : String(e?.message ?? e),
    };
  } finally {
    if (timer) clearTimeout(timer);
    // collect 可能还在跑，吞掉它的后续 rejection，避免 unhandledRejection
    collect.catch(() => {});
  }

  // finishKind：stop = 模型正常说完；error / aborted / max-tokens = 值得报警的情况。
  // 空输出且 finishKind 不是 stop 时，调用方应当把它当失败而不是「模型不想说话」。
  const finishKind = finish && typeof finish === 'object' ? String(finish.kind ?? '') : '';
  // finish=error 时 reason 里带 LlmFailure{message,code,status} —— 不记下来就只知道「失败了」
  const fail = finish && typeof finish === 'object' ? finish.failure ?? null : null;
  const finishDetail = fail
    ? [fail.code, fail.status, String(fail.message ?? '').slice(0, 80)].filter(Boolean).join(' / ')
    : '';
  return { ...parseQuickVerdict(raw, categories, scenes), raw, ms: Date.now() - t0, finishKind, finishDetail };
}
