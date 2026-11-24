// 本地词典：从 note 推断 tags（007 REQ-10 / Task 5.4 的核心）。
//
// 为什么用词典而不是模型：
//   「重建分类」要**毫秒级**完成，而且改词表就要立刻见效。
//   调模型既慢又贵，还看不见是哪个词命中的。
//
// 这套词表来自 005 的实测标注（docs/sticker-scene-labels.md）：
//   16 张真实表情里「装傻/装死」占 37.5%，七字体系覆盖不了 ——
//   所以词表按**场景**组织，而不是按情绪硬分类。

/**
 * 默认词表：tag → 命中它的关键词。
 *
 * 顺序有意义：前面的 tag 优先（一张图同时命中「乐」和「麻」时，先给「乐」）。
 *
 * @type {Array<{ tag: string, words: string[] }>}
 */
export const DEFAULT_LEXICON = [
  {
    tag: '典',
    words: ['典', '果然', '不出所料', '经典', '老一套', '又来了', '熟悉的味道'],
  },
  {
    tag: '孝',
    words: ['孝', '孝顺', '尽孝', '大孝子', '跪'],
  },
  {
    tag: '急',
    words: ['急', '着急', '破防', '绷不住', '抓狂', '气死', '急了'],
  },
  {
    tag: '乐',
    words: ['乐', '搞笑', '好笑', '逗', '哈哈', '笑死', '看热闹', '吃瓜', '围观'],
  },
  {
    tag: '绷',
    words: ['绷', '绷不住', '忍', '憋', '硬撑', '尴尬'],
  },
  {
    tag: '麻',
    words: ['麻', '无语', '麻了', '没话说', '离谱', '服了', '汗'],
  },
  {
    tag: '草',
    words: ['草', '卧槽', '我靠', '离谱', '震惊', '离谱他妈', '什么鬼'],
  },
  // 「装傻 / 装死」是实测最高频的一大类，七字体系装不下，单独给一个 tag
  {
    tag: '装死',
    words: ['装死', '装傻', '装不懂', '装没看见', '沉默', '不接话', '潜水'],
  },
];

/**
 * 从 note 推断 tags。
 *
 * **纯函数、零依赖、确定性** —— 同样的 note 永远得到同样的 tags
 * （否则「重建分类」跑两次结果不同，用户会以为坏了）。
 *
 * @param {string} note 场景描述
 * @param {Array<{tag: string, words: string[]}>} [lexicon]
 * @param {number} [maxTags=3] 最多给几个 tag（太多反而没法用）
 * @returns {string[]}
 */
export function deriveTagsFromNote(note, lexicon = DEFAULT_LEXICON, maxTags = 3) {
  const text = String(note ?? '');
  if (!text.trim()) return [];

  const hits = [];
  for (const { tag, words } of lexicon) {
    if (!tag) continue;
    // 任一关键词出现就命中（不做分词 —— 中文短词直接 includes 更稳）
    if (words.some((w) => w && text.includes(w))) hits.push(tag);
    if (hits.length >= maxTags) break;
  }
  return hits;
}

/**
 * 统计词表覆盖情况（配置页可以显示「多少张还没归上类」）。
 *
 * @param {Array<{tags?: string[]}>} rows
 * @returns {{ tagged: number, untagged: number, total: number }}
 */
export function coverage(rows) {
  const list = Array.isArray(rows) ? rows : [];
  let tagged = 0;
  for (const r of list) if (Array.isArray(r?.tags) && r.tags.length) tagged++;
  return { tagged, untagged: list.length - tagged, total: list.length };
}
