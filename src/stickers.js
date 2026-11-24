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
    for (const tag of row?.tags ?? []) {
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
