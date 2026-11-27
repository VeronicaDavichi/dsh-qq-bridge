// 人设卡的「初选」与「加载优先级」（010 Task 1.3）。
//
// **纯函数**，不读文件、不碰 DSH —— 这样五层优先级和「多张没选」这类
// 最容易出错的决策能一条条单测，而不是靠真机撞。
//
// 五层（design.md）：
//   ① accounts[].personaCard    账号级指定
//   ② persona.defaultName       全局默认
//   ③ 目录里**恰好 1 张** → 自动用它
//   ④ llm.personaPrefix         手写临时兜底
//   ⑤ 内置 DEFAULT_PERSONA      最终兜底
//
// ⚠️ 本 Spec 最重要的决策：**多张但没选 = 不猜**。
// 偷偷用第一张的后果是「它说话语气不对」，用户极难排查；
// 宁可退回中性内置人设，并明确报 warn 让 UI 标红。

/** 一张卡片的元信息（listCards 的输出形状的最小契约） */
const nameOf = (c) => String((typeof c === 'string' ? c : c?.name) ?? '').trim();

/**
 * 选出「该用哪张卡」。
 *
 * @param {object} opts
 * @param {{personaCard?: string, personaCards?: string[]}} [opts.account]
 * @param {{persona?: {defaultName?: string}}} [opts.config]
 * @param {Array<string|{name: string}>} [opts.cards]  目录里现有的卡
 * @returns {{ name: string|null, source: string, warn?: string, cardCount: number }}
 *   `source` ∈ `account` / `global-default` / `only-one` / `none`
 *   `warn` ∈ `multi-no-default` / `chosen-missing`
 */
export function pickPersonaName(opts = {}) {
  const account = opts.account ?? {};
  const config = opts.config ?? {};
  const cards = Array.isArray(opts.cards) ? opts.cards : [];
  const names = cards.map(nameOf).filter(Boolean);
  const cardCount = names.length;

  // ① 账号级指定（`accounts[].personaCard`，单值）
  //
  // ⚠️ **不**在这里处理 `accounts[].personaCards`（多值拼接）——
  // 那是 001 时期的既有功能，语义是「语气 + 禁忌 各一张拼起来」，
  // 不是「五层里的第①层」。它由 `personaTextFor` 单独当一个分支处理。
  // （2026-11-27 我一度把两者混在一起，直接跑挂了 3 条已有测试。）
  //
  // 这里也**不校验存在性** —— 选了但文件被删也要如实返回名字，
  // 由 decidePersona 统一降级，避免两处逻辑不一致。
  const fromAccount = String(account.personaCard ?? '').trim();
  if (fromAccount) {
    const exists = names.includes(fromAccount);
    return {
      name: fromAccount,
      source: 'account',
      cardCount,
      ...(exists ? {} : { warn: 'chosen-missing' }),
    };
  }

  // ② 全局默认
  const globalDefault = String(config?.persona?.defaultName ?? '').trim();
  if (globalDefault) {
    const exists = names.includes(globalDefault);
    return {
      name: globalDefault,
      source: 'global-default',
      cardCount,
      ...(exists ? {} : { warn: 'chosen-missing' }),
    };
  }

  // ③ 目录里恰好 1 张 → 自动用它（逼用户再点一次「设为默认」是多余的）
  if (cardCount === 1) return { name: names[0], source: 'only-one', cardCount };

  // 多于一张**不猜**：退回兜底 + warn
  if (cardCount > 1) {
    return { name: null, source: 'none', cardCount, warn: 'multi-no-default' };
  }

  // 0 张：走 ④ / ⑤
  return { name: null, source: 'none', cardCount: 0 };
}

/**
 * 决定最终用哪段人设正文 —— **只做「该读哪个」的判断**，不真读文件。
 *
 * 拆成「决策」和「IO」两步的原因：IO 要注入（读盘/读 DSH），
 * 而决策全是纯逻辑，混在一起就没法单测七种组合。
 *
 * @param {object} opts
 * @param {{personaCard?: string, personaCards?: string[]}} [opts.account]
 * @param {{persona?: {defaultName?: string}, llm?: {personaPrefix?: string}}} [opts.config]
 * @param {Array<string|{name: string}>} [opts.cards]
 * @param {string} [opts.fallback]  内置兜底（⑤）
 * @returns {{ name: string|null, source: string, warn?: string, cardCount: number, prefix: string }}
 *   `source` 比 pickPersonaName 多一个 `global-prefix` / `builtin`
 *   `prefix` 是 `llm.personaPrefix`（仅在退回 ④ 时有值，供调用方直接用）
 */
export function decidePersona(opts = {}) {
  const picked = pickPersonaName(opts);
  const config = opts.config ?? {};

  // ① / ② / ③ 命中 → 用卡片（读文件的事交给调用方）
  //
  // ⚠️ 但 `chosen-missing`（选了却不存在）**不能继续用它** ——
  // 那会让调用方去读一个必定读不到的文件。要当作「没选」往下落到 ④ / ⑤，
  // 同时把 warn 带出去让 UI 标红。这个分支 2026-11-27 写测试时才发现漏了。
  if (picked.name && picked.warn !== 'chosen-missing') return { ...picked, prefix: '' };

  // ④ 全局手写前缀
  const prefix = String(config?.llm?.personaPrefix ?? '').trim();
  if (prefix) return { ...picked, name: null, source: 'global-prefix', prefix };

  // ⑤ 内置兜底
  return { ...picked, name: null, source: 'builtin', prefix: '' };
}

/**
 * 「多张但没选」时给用户的提示文案（UI 和 /health 共用）。
 *
 * @param {number} cardCount
 * @returns {string} 没有问题时返回空串
 */
export function multiNoDefaultHint(cardCount) {
  const n = Number(cardCount) || 0;
  if (n <= 1) return '';
  return `有 ${n} 张人设卡，但还没选默认 —— 当前用的是内置中性人设，说话语气会比较平`;
}

/**
 * 「选了但文件不在了」的提示。
 * @param {string} name
 * @returns {string}
 */
export function chosenMissingHint(name) {
  const s = String(name ?? '').trim();
  if (!s) return '';
  return `指定的人设卡「${s}」不存在（可能被删了），当前退回兜底人设`;
}
