// 表情的**场景检索**（001 Task 5.3 的轻量版，2026-11-27 定稿）。
//
// ## 为什么不用向量库 / 为什么连 embedding 都不用
//
// 主人问「场景精度高，但怎么变成快问快答」。实测过三条路：
//   ① sqlite-vec + vec0.dll —— 装上能用（KNN 0.4ms），但要背一个原生 DLL + 每平台打包
//   ② 让 LLM 直接看 218 条场景 —— 输入约 4000 token/次，太贵
//   ③ **本地字符检索（bigram + IDF）** —— 0.19ms、零成本、零依赖  ← 选这个
//
// 更关键的是：**DSH 的 `llm` 服务只有 `stream()`，没有 embedding 方法**
// （2026-11-27 用 cordis inspect 查过运行时服务清单，`embedding` 服务不存在）。
// 所以「把场景向量化」在当前 DSH 里根本走不通，字符检索是唯一免费的路。
//
// ## 为什么加 IDF
//
// 不加 IDF 时会被高频词带偏：218 条里有 95 条写着「离谱」、73 条写着「无语」，
// 这些词在任何 query 下都会命中一堆图，等于没区分度。
// IDF 让「只出现在少数描述里的词」权重更高 —— 那才是真正在描述场景的词。
//
// ## 定位
//
// 它只是**粗筛**：从 218 条里取 top 8 交给快问快答做最终决断。
// 所以宁可多给几条（召回优先），精度由那次 LLM 调用负责。

/** 从 tags 判断要不要排除（保持和 stickers.js 一致的最小实现，避免循环依赖） */
const isExcluded = (tags) => (Array.isArray(tags) ? tags : []).some((t) => String(t ?? '').trim() === 'excluded');

/** 只保留中英文数字，其余当分隔符 */
const clean = (s) => String(s ?? '').replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '');

/**
 * 切成 bigram。中文用二字滑窗（「离谱」「无语」），英文/数字整词保留。
 * @param {string} s
 * @returns {string[]}
 */
export function bigrams(s) {
  const t = clean(s);
  if (!t) return [];
  if (t.length === 1) return [t];
  const out = [];
  for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
  return out;
}

/**
 * 建索引（对一批表情的场景描述算 TF-IDF 向量）。
 *
 * @param {Array<{id?: string, md5?: string, url?: string, note?: string, tags?: string[]}>} rows
 * @returns {{ items: Array<{row: object, vec: Map<string, number>, norm: number}>, idf: (g: string) => number, count: number }}
 *   空库返回 `count: 0` 的索引（调用方据此跳过发送）
 */
export function buildSceneIndex(rows) {
  // 过滤：被人工排除的、没 url 的、没描述的 —— 都不能参与（发不出去或没意义）
  const list = (Array.isArray(rows) ? rows : []).filter((r) => {
    if (!r || typeof r !== 'object') return false;
    if (isExcluded(r.tags)) return false;
    if (!/^https?:\/\//i.test(String(r.url ?? '').trim())) return false;
    return clean(r.note).length >= 4;
  });

  // 文档频率
  const df = new Map();
  /** @type {string[][]} */
  const gramsList = [];
  for (const r of list) {
    const gs = bigrams(r.note);
    gramsList.push(gs);
    for (const g of new Set(gs)) df.set(g, (df.get(g) || 0) + 1);
  }
  const N = Math.max(1, list.length);
  const idf = (g) => Math.log((N + 1) / ((df.get(g) || 0) + 1)) + 1;

  const items = list.map((row, i) => {
    const tf = new Map();
    for (const g of gramsList[i]) tf.set(g, (tf.get(g) || 0) + 1);
    let norm = 0;
    const vec = new Map();
    for (const [g, v] of tf) {
      const w = v * idf(g);
      vec.set(g, w);
      norm += w * w;
    }
    return { row, vec, norm: Math.sqrt(norm) || 1 };
  });

  return { items, idf, count: items.length };
}

/** 余弦相似度（稀疏向量） */
function cosine(qv, qnorm, vec, norm) {
  let s = 0;
  const [a, b] = qv.size < vec.size ? [qv, vec] : [vec, qv];
  for (const [g, v] of a) {
    const w = b.get(g);
    if (w) s += v * w;
  }
  return s / (qnorm * norm);
}

/**
 * 检索：给定「当前群聊在说什么」，找出场景最贴切的几张。
 *
 * @param {ReturnType<typeof buildSceneIndex>} index
 * @param {string} query  当前群聊的语境（几条消息拼起来）
 * @param {object} [opts]
 * @param {number} [opts.topK=8]      最多返回几条
 * @param {number} [opts.minScore=0] 低于这个分数丢掉（**零分永远丢掉**，见下）
 *   ⚠️ **默认 0 = 不过滤**。这一步只是粗筛，精度交给后面的快问快答；
 *   而「要不要发」也由模型输出 0 来否决。绝对分数在这里不可靠 ——
 *   实测同一批 218 张，明显相关的一组也只有 0.12（因为 IDF 把高频 bigram 压得很低），
 *   定个 0.1 的阈值会把「吹牛」那组最贴切的图挡在门外。**只看相对排序。**
 * @returns {Array<{row: object, score: number}>} 按分数降序
 */
export function retrieveScenes(index, query, opts = {}) {
  if (!index || !index.count) return [];
  const topK = Math.max(1, Math.min(20, Number(opts.topK ?? 8)));
  const minScore = Number.isFinite(Number(opts.minScore)) ? Number(opts.minScore) : 0;

  const qgs = bigrams(query);
  if (qgs.length === 0) return [];

  const qtf = new Map();
  for (const g of qgs) qtf.set(g, (qtf.get(g) || 0) + 1);
  let qnorm = 0;
  const qv = new Map();
  for (const [g, v] of qtf) {
    const w = v * index.idf(g);
    qv.set(g, w);
    qnorm += w * w;
  }
  qnorm = Math.sqrt(qnorm) || 1;

  const scored = [];
  for (const it of index.items) {
    const score = cosine(qv, qnorm, it.vec, it.norm);
    // ⚠️ 2026-11-27 真机踩到：分数 0 表示「和 query 一个 bigram 都不重叠」，
    // 那不是「相关度低」，是**完全不相关**。原来 minScore=0 让它通过了，
    // 于是返回 8 条随机候选 → 模型看到一堆不相关的场景 → 输出 0 不发。
    // 表现就是「表情永远发不出来」，而且日志看不出问题。
    if (score > 0 && score >= minScore) scored.push({ row: it.row, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}

/**
 * 带失效检测的索引缓存。
 *
 * 为什么需要缓存：`buildSceneIndex` 对 218 条约 2-5ms。每轮消息都建一次浪费；
 * 但缓存久了又会在「刚同步/刚重标」后用旧数据。
 * 这里用「条数 + 最大 updated_at」当签名 —— 增删改都会让签名变。
 */
export function createSceneIndexCache() {
  /** @type {Map<string, {sig: string, index: ReturnType<typeof buildSceneIndex>}>} */
  const cache = new Map();

  /**
   * @param {string} account
   * @param {Array<{updatedAt?: number}>} rows  该账号的库
   * @returns {ReturnType<typeof buildSceneIndex>}
   */
  return function indexFor(account, rows) {
    const key = String(account);
    let maxAt = 0;
    for (const r of rows ?? []) maxAt = Math.max(maxAt, Number(r?.updatedAt) || 0);
    const sig = `${(rows ?? []).length}:${maxAt}`;

    const hit = cache.get(key);
    if (hit && hit.sig === sig) return hit.index;

    const index = buildSceneIndex(rows);
    cache.set(key, { sig, index });
    return index;
  };
}
