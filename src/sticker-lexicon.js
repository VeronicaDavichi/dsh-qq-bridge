// 本地词典：从 note 推断 tags（007 REQ-10 / Task 5.4 的核心）。
//
// 为什么用词典而不是模型：
//   「重建分类」要**毫秒级**完成，而且改词表就要立刻见效。
//   调模型既慢又贵，还看不见是哪个词命中的。
//
// ⚠️ 2026-11-24 主人要求：**分类要按组别分开**。
//   「毕竟每个人的收藏表情习惯不一样」——
//   有人收藏的全是抽象话（典孝急乐），有人全是表情包（开心 / 生气），
//   有人只在工作群用（摸鱼 / 加班）。
//   一套词表套所有人 = 强迫别人用不认识的分类。
//
//   所以这里提供**几套组别**，每套有自己的分类名和关键词，
//   用户在配置里选一套（`sticker.lexiconGroup`）。
//   切组别后标签会失效 —— 需要点一次「重建分类」重算，这是预期行为。

/**
 * 一套组别：一个主题下的一组分类。
 *
 * @typedef {object} LexiconGroup
 * @property {string} name        显示名（配置页下拉里用）
 * @property {string} desc        一句话说明「这套适合谁」
 * @property {Array<{tag: string, words: string[]}>} tags  分类 → 关键词
 */

/** @type {Record<string, LexiconGroup>} */
export const LEXICON_GROUPS = {
  // ── 抽象话：玩梗为王 ─────────────────────────────────
  abstract: {
    name: '抽象话',
    desc: '玩梗为主的群。分类是典孝急乐绷麻草那一套',
    tags: [
      { tag: '典', words: ['典', '果然', '不出所料', '经典', '老一套', '又来了', '熟悉的味道'] },
      { tag: '孝', words: ['孝', '孝顺', '尽孝', '大孝子', '跪'] },
      { tag: '急', words: ['急', '着急', '破防', '绷不住', '抓狂', '气死', '急了'] },
      { tag: '乐', words: ['乐', '搞笑', '好笑', '逗', '哈哈', '笑死', '看热闹', '吃瓜', '围观'] },
      { tag: '绷', words: ['绷', '忍', '憋', '硬撑', '尴尬', '难受'] },
      { tag: '麻', words: ['麻', '无语', '麻了', '没话说', '离谱', '服了', '汗'] },
      { tag: '草', words: ['草', '卧槽', '我靠', '震惊', '离谱他妈', '什么鬼'] },
      { tag: '装死', words: ['装死', '装傻', '装不懂', '装没看见', '沉默', '不接话', '潜水'] },
    ],
  },

  // ── 日常情绪：直白表达心情 ───────────────────────────
  emotion: {
    name: '日常情绪',
    desc: '普通聊天群。分类直接就是心情：开心 / 生气 / 无语…',
    tags: [
      { tag: '开心', words: ['开心', '高兴', '喜悦', '笑', '欢乐', '愉快', '哈哈哈'] },
      { tag: '生气', words: ['生气', '愤怒', '恼火', '气', '怒', '恼', '火大'] },
      { tag: '无语', words: ['无语', '没话说', '离谱', '汗', '沉默', '服了', '无奈'] },
      { tag: '难过', words: ['难过', '伤心', '失落', '哭', '悲', '委屈', '难受'] },
      { tag: '惊讶', words: ['惊讶', '震惊', '吃惊', '意外', '没想到', '居然'] },
      { tag: '害羞', words: ['害羞', '羞', '脸红', '不好意思', '窘', '心动'] },
      { tag: '加油', words: ['加油', '鼓励', '支持', '冲', '打气', '安慰'] },
    ],
  },

  // ── 职场摸鱼：工作群专用 ─────────────────────────────
  work: {
    name: '职场摸鱼',
    desc: '工作群 / 老板也在的群。分类是摸鱼 / 加班 / 背锅这些',
    tags: [
      { tag: '摸鱼', words: ['摸鱼', '划水', '偷懒', '闲', '混', '开小差'] },
      { tag: '加班', words: ['加班', '熬夜', '通宵', '赶工', '996', '忙'] },
      { tag: '开会', words: ['开会', '会议', '群里讨论', '对齐', '同步一下', '复盘'] },
      { tag: '背锅', words: ['背锅', '甩锅', '我的错', '锅', '顶罪', '怪我'] },
      { tag: '收到', words: ['收到', '好的', '明白', '了解', '知道了', '遵命'] },
      { tag: '装死', words: ['装死', '不理', '看不见', '沉默', '已读不回', '潜水'] },
      { tag: '躺平', words: ['躺平', '摆烂', '不想干', '放弃', '开摆', '就这样吧'] },
    ],
  },

  // ── 游戏开黑 ─────────────────────────────────────────
  gaming: {
    name: '游戏开黑',
    desc: '游戏群 / 五黑群。分类围绕输赢和队友',
    tags: [
      { tag: '赢了', words: ['赢了', '赢', '胜利', '拿下', '上分', '碾压'] },
      { tag: '输了', words: ['输了', '输', '失败', '掉分', '翻车', '团灭'] },
      { tag: '队友', words: ['队友', '辅助', '打野', '大哥', '带飞', '抱大腿'] },
      { tag: '对面', words: ['对面', '敌人', '对手', '打他', '集火'] },
      { tag: '嘲讽', words: ['嘲讽', '嘲笑', '菜', '菜狗', '就这', '秀'] },
      { tag: '躺平', words: ['躺平', '摆烂', '挂机', '不想玩', '投降'] },
    ],
  },

  // ── 二次元 ───────────────────────────────────────────
  anime: {
    name: '二次元',
    desc: '追番 / 谷圈群。分类是 awsl / 破防 / 贴贴这些',
    tags: [
      { tag: 'awsl', words: ['awsl', '可爱', '萌', '好可爱', '爱了', '心动了'] },
      { tag: '贴贴', words: ['贴贴', '蹭蹭', '抱抱', '亲亲', '黏', '撒娇'] },
      { tag: '破防', words: ['破防', '泪目', '哭了', '虐', '刀', '刀子', '心疼'] },
      { tag: '怒', words: ['怒', '生气', '气死', '可恶', '讨厌', '受不了'] },
      { tag: '尴尬', words: ['尴尬', '尬', '社死', '暴死', '黑历史'] },
      { tag: '潜水', words: ['潜水', '围观', '偷看', '吃瓜', '看戏'] },
    ],
  },
};

/** 默认组别 */
export const DEFAULT_GROUP = 'abstract';

/** 取某套组别；不认识的 id 回退默认（不抛错） */
export function getLexiconGroup(groupId) {
  const id = String(groupId ?? '').trim();
  return LEXICON_GROUPS[id] ?? LEXICON_GROUPS[DEFAULT_GROUP];
}

/** 列出所有组别（配置页下拉用） */
export function listLexiconGroups() {
  return Object.entries(LEXICON_GROUPS).map(([id, g]) => ({
    value: id,
    label: g.name,
    desc: g.desc,
    tags: g.tags.map((t) => t.tag),
  }));
}

/**
 * 某套组别支持哪些分类（给快问快答的选项用）。
 * @param {string} groupId
 * @returns {string[]}
 */
export function tagsOfGroup(groupId) {
  return getLexiconGroup(groupId).tags.map((t) => t.tag);
}

/**
 * 向后兼容：默认组别的词表。
 * @deprecated 新代码用 `getLexiconGroup(id).tags`
 */
export const DEFAULT_LEXICON = LEXICON_GROUPS[DEFAULT_GROUP].tags;

/**
 * 从 note 推断 tags。
 *
 * **纯函数、零依赖、确定性** —— 同样的 note + 同样的组别永远得到同样的 tags
 * （否则「重建分类」跑两次结果不同，用户会以为坏了）。
 *
 * @param {string} note 场景描述
 * @param {Array<{tag: string, words: string[]}>|string} [lexiconOrGroup]
 *        传词表数组（兼容旧调用）或组别 id（推荐）
 * @param {number} [maxTags=3] 最多给几个 tag（太多反而没法用）
 * @returns {string[]}
 */
export function deriveTagsFromNote(note, lexiconOrGroup = DEFAULT_GROUP, maxTags = 3) {
  const text = String(note ?? '');
  if (!text.trim()) return [];

  // 兼容两种传法：数组词表 / 组别 id
  const lexicon = Array.isArray(lexiconOrGroup)
    ? lexiconOrGroup
    : getLexiconGroup(lexiconOrGroup).tags;

  const hits = [];
  for (const { tag, words } of lexicon) {
    if (!tag) continue;
    // 任一关键词出现就命中（不做分词 —— 中文短词直接 includes 更稳）
    if (Array.isArray(words) && words.some((w) => w && text.includes(w))) hits.push(tag);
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
