// 表情分类的**唯一来源**：该账号实际有的表情（2026-11-24 姐姐纠正）。
//
// 姐姐的原话：
//   「表情包分类不同人不一样，分类下没有图的不应该被拉起来」
//
// 所以分类**不能**写死成 `典孝急乐绷麻草`：
//   ① 每个账号的表情库不同 ⇒ 能选的分类不同；
//   ② 分类下**一张图都没有就不该出现在选项里** —— 否则快问快答会选一个空分类，
//      然后发出「什么都没发」或者报错。
//
// 现在表情系统还是 P1（见 005 / design.md 机制 5），库里是空的，所以这里**如实返回空数组**。
// 快问快答拿到空数组时，提示词里根本不会出现表情选项，也永远不会判出 sticker。
// 宁可少一个能力，也不假装有。

/**
 * 该账号**实际可用的**表情分类列表（只含至少有 1 张图的分类）。
 *
 * @param {string} accountQQ
 * @param {object} [deps]
 * @param {(qq: string) => Promise<Array<{tags?: string[]}>>} [deps.listStickers]
 *        注入「读该账号表情库」的实现；不传就是用当前的空库（P1 未实现）
 * @returns {Promise<string[]>} 按出现次数降序，最多 9 个（快问快答要一位数字编号）
 */
export async function stickerCategoriesFor(accountQQ, deps = {}) {
  // P1（005）实现的入口：从 SQLite 读该账号的 sticker 表，按 tags 聚合。
  // 现在没有库，如实返回空。
  if (typeof deps.listStickers !== 'function') return [];

  let rows = [];
  try {
    rows = await deps.listStickers(String(accountQQ));
  } catch {
    return [];
  }

  /** @type {Map<string, number>} */
  const counter = new Map();
  for (const row of rows ?? []) {
    for (const tag of row?.tags ?? []) {
      const t = String(tag ?? '').trim();
      if (!t) continue;
      counter.set(t, (counter.get(t) ?? 0) + 1);
    }
  }

  return [...counter.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 9)
    .map(([tag]) => tag);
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
