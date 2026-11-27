// 表情分类的**唯一来源**：该账号实际有的表情（2026-11-24 姐姐纠正）。
//
// 姐姐的原话：
//   「表情包分类不同人不一样，分类下没有图的不应该被拉起来」
//
// 所以分类**不能**写死：
//   ① 每个账号的表情库不同 ⇒ 能选的分类不同；
//   ② 分类下**一张图都没有就不该出现在选项里** —— 否则快问快答会选一个空分类，
//      然后发出「什么都没发」或者报错。
//
// ⚠️ 2026-11-24 追加：分类还按**组别**组织（见 src/sticker-lexicon.js）。
//   每个人收藏表情的习惯不一样 —— 有人玩梗，有人只发表情包，有人只在工作群用。
//   所以最终候选 = **组别定义的分类 ∩ 库里实际有图的分类**：
//   组别决定「叫什么叫」，库决定「有没有货」。两者都满足才给。

import { getLexiconGroup } from './sticker-lexicon.js';

/**
 * **用途标记**（不是「表情分类」）。
 *
 * 为什么必须和分类分开：2026-11-27 主人人工标了 105 张之后，暴露出几类
 * **现有 8 个分类装不下**的东西 —— 它们描述的是「这图拿来干嘛」，
 * 不是「这图什么情绪」：
 *
 *   excluded  主人说「我自己都不用」→ **永久排除出候选池**，永不发送
 *   冒泡       无意义图，纯刷存在感（「无意义冒泡图」）
 *   催更       催大佬创作 / 请大佬创作
 *   管理       群管场景（「管理控制局面图，配合本群开始戒严使用」）
 *   梗         需要背景知识才懂（政治梗、特定圈子梗）
 *
 * ⚠️ 这几个**绝不能出现在快问快答的候选分类里** —— 否则模型会选「excluded」
 * 当分类，语义完全不对。`stickerCategoriesFor` 会把它们过滤掉。
 */
export const META_TAGS = ['excluded', '冒泡', '催更', '管理', '梗'];

/** 从 tags 里挑出「真分类」（去掉用途标记） */
export function realTags(tags) {
  return (Array.isArray(tags) ? tags : []).filter((t) => !META_TAGS.includes(String(t ?? '').trim()));
}

/** 这张图是否被人工排除（永不发送） */
export function isExcluded(tags) {
  return (Array.isArray(tags) ? tags : []).some((t) => String(t ?? '').trim() === 'excluded');
}

/**
 * 该账号**实际可用的**表情分类列表。
 *
 * @param {string} accountQQ
 * @param {object} [deps]
 * @param {(qq: string) => Promise<Array<{tags?: string[]}>>} [deps.listStickers]
 *        注入「读该账号表情库」的实现；不传就是空库（返回空数组）
 * @param {string} [deps.lexiconGroup] 分类组别 id（默认 abstract）
 * @returns {Promise<string[]>} 按「组别里的定义顺序」排，只含库里有图的
 */
export async function stickerCategoriesFor(accountQQ, deps = {}) {
  // 没有库读取实现 ⇒ 如实返回空（不假装有分类）
  if (typeof deps.listStickers !== 'function') return [];

  let rows = [];
  try {
    rows = await deps.listStickers(String(accountQQ));
  } catch {
    return [];
  }

  // 库里实际出现过的标签（带次数，用于排序兜底）
  /** @type {Map<string, number>} */
  const counter = new Map();
  for (const row of rows ?? []) {
    // ⚠️ 被人工排除的图不参与分类统计（不然「麻」会因为废图而虚高）
    if (isExcluded(row?.tags)) continue;
    // ⚠️ 只统计**真分类**：冒泡/催更/管理/梗 是用途标记，不是分类
    for (const tag of realTags(row?.tags)) {
      const t = String(tag ?? '').trim();
      if (!t) continue;
      counter.set(t, (counter.get(t) ?? 0) + 1);
    }
  }
  if (counter.size === 0) return [];

  // 组别定义的分类顺序 —— 有货的按这个顺序排
  const group = getLexiconGroup(deps.lexiconGroup);
  const ordered = [];
  for (const { tag } of group.tags) {
    if (counter.has(tag)) {
      ordered.push(tag);
      counter.delete(tag);
    }
  }

  // 组别外的标签（比如换了组别但还没重建分类）排在后面，保证不丢能力
  const leftovers = [...counter.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tag]) => tag);

  // 快问快答只接受一位数字编号（1~9）
  return [...ordered, ...leftovers].slice(0, 9);
}

/**
 * 该账号表情库里有多少张图（用于日志与状态页）。
 * @param {string} accountQQ
 * @param {object} [deps] 同 stickerCategoriesFor
 * @returns {Promise<number>}
 */
export async function stickerCountFor(accountQQ, deps = {}) {
  if (typeof deps.listStickers !== 'function') return 0;
  try {
    const rows = await deps.listStickers(String(accountQQ));
    return Array.isArray(rows) ? rows.length : 0;
  } catch {
    return 0;
  }
}

/**
 * 从库里挑一张属于该分类的表情（001 Task 2.8 的「选完真发出去」）。
 *
 * **纯函数**，随机源可注入 —— 这样才能单测「同一分类多次挑会挑到不同的」
 * 和「分类下没图要如实返回 null」。
 *
 * @param {Array<{id?: string, url?: string, tags?: string[]}>} rows 该账号的库
 * @param {string} category 分类名（必须与 tags 里的一致）
 * @param {object} [opts]
 * @param {() => number} [opts.random] 注入 [0,1) 随机源，默认 Math.random
 * @returns {{id?: string, url: string, tags?: string[]} | null}
 *   **只返回带可用 url 的**（没 url 的发不出去，等于没发）
 */
export function pickStickerForCategory(rows, category, opts = {}) {
  const want = String(category ?? '').trim();
  if (!want) return null;
  // 用途标记不能当分类用（「excluded」不是一种表情）
  if (META_TAGS.includes(want)) return null;

  const pool = (Array.isArray(rows) ? rows : []).filter((r) => {
    if (!r || typeof r !== 'object') return false;
    const url = String(r.url ?? '').trim();
    if (!/^https?:\/\//i.test(url)) return false; // 只认 http(s)，file:// 发不出去
    // ⚠️ 被人工排除（「我自己都不用」）的图永不参与发送
    if (isExcluded(r.tags)) return false;
    return Array.isArray(r.tags) && r.tags.some((t) => String(t ?? '').trim() === want);
  });
  if (pool.length === 0) return null;

  const rnd = typeof opts.random === 'function' ? opts.random : Math.random;
  // 夹一下，防注入的随机源给出 1.0 或负数导致越界
  const x = Number(rnd());
  const idx = Math.min(pool.length - 1, Math.max(0, Math.floor((Number.isFinite(x) ? x : 0) * pool.length)));
  return pool[idx];
}

/**
 * 表情的「发送判定」：这一轮到底发不发（001 REQ-9）。
 *
 * 三个因子一起决定，**任一不满足就不发**：
 *   ① 总开关 `sticker.enabled`
 *   ② 频率 `sticker.rate`（掷骰子）
 *   ③ 冷却：距上次发表情不足 `cooldownMs` 就不发（防止连着刷图）
 *
 * @param {object} opts
 * @param {boolean} [opts.enabled]
 * @param {number} [opts.rate]      0~1
 * @param {number} [opts.now]
 * @param {number} [opts.lastStickerAt] 上次发表情的时间戳（0 = 从没发过）
 * @param {number} [opts.cooldownMs]
 * @param {() => number} [opts.random]
 * @returns {{send: boolean, reason: string}}
 */
export function shouldSendSticker(opts = {}) {
  const { enabled, rate, now, lastStickerAt, cooldownMs } = opts;

  if (enabled === false) return { send: false, reason: '表情总开关关闭（sticker.enabled=false）' };

  const r = Number(rate);
  if (!Number.isFinite(r) || r <= 0) return { send: false, reason: `频率为 0（rate=${rate}），从不发` };

  const cd = Math.max(0, Number(cooldownMs) || 0);
  const last = Number(lastStickerAt) || 0;
  const t = Number(now ?? Date.now());
  if (cd > 0 && last > 0) {
    const gap = t - last;
    if (gap < cd) {
      return { send: false, reason: `冷却中（距上次 ${Math.round(gap / 1000)}s < ${Math.round(cd / 1000)}s）` };
    }
  }

  const rnd = typeof opts.random === 'function' ? opts.random : Math.random;
  const x = Number(rnd());
  const dice = Number.isFinite(x) ? x : 0;
  if (dice >= Math.min(1, r)) return { send: false, reason: `掷骰子没中（rate=${r}，掷出 ${dice.toFixed(3)}）` };

  return { send: true, reason: `掷骰子中了（rate=${r}，掷出 ${dice.toFixed(3)}）` };
}
