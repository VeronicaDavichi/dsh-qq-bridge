// Memory recall 的**运行时装配**（004 Phase 2）。
//
// 纯函数在 `src/recall-query.js`；这里只做三件事：
//   ① 判「这一轮该不该查」（`shouldRecall`）—— 纯函数，吃三个开关
//   ② 查一次（`recallOnce`）—— 调 `ctx.tools.execute()`，**fail-open**
//   ③ 查多个库（`recallAll`）—— 逐个查，一个失败不影响其它
//
// ## 三条铁律（都是实测/踩坑得来的）
//
// 1. **fail-open**：查询失败绝不阻塞回合。记忆是增强，不是必需。
// 2. **`isError` 是结果不是异常**：`AbortSignal.timeout` 到点时返回 `isError: true`，
//    不抛错。不显式检查就会把错误文本当记忆注入模型（那就是它开始编故事的起点）。
// 3. **默认沉默**：开关没覆盖的唤醒原因**不查**。否则将来 `evaluateWake` 加一种原因，
//    它会悄悄开始烧 MCP 调用，没人会发现（003 就是被这种「默认生效」坑过）。

import { buildRecallQuery, parseRecallPayload, mergeRecallResults, formatRecallBlock } from './recall-query.js';

/**
 * 记忆类 MCP 的**查询工具**叶子名白名单。
 *
 * 为什么必须精确白名单而不是 `/recall|search/i` 模糊匹配：
 * 模糊匹配会把 `memory_remember`（写）、`delete_entities`（删）这类也卷进来 ——
 * 「查一下记忆」变成「删一批实体」是最糟的 bug 形态。
 *
 *   - amarantine 系：`memory_recall`
 *   - memory 知识图谱系：`search_nodes` / `open_nodes`
 */
export const QUERY_TOOL_LEAVES = new Set(['memory_recall', 'search_nodes', 'open_nodes']);

/**
 * 从一堆工具名里挑出「能用来查记忆」的那些。
 *
 * **纯函数**：只吃字符串数组，不碰运行态，好单测。
 *
 * @param {string[]} toolNames
 * @returns {string[]} 完整工具名（保持入参顺序）
 */
export function pickMemoryTools(toolNames) {
  const out = [];
  for (const raw of Array.isArray(toolNames) ? toolNames : []) {
    const n = String(raw ?? '').trim();
    // 只认 `mcp__<server>__<leaf>` 三段式；叶子名必须在白名单里
    const m = /^mcp__([A-Za-z0-9_-]+)__([A-Za-z0-9_]+)$/.exec(n);
    if (!m) continue;
    if (!QUERY_TOOL_LEAVES.has(m[2])) continue;
    out.push(n);
  }
  // 去重但保序
  return [...new Set(out)];
}

/** 唤醒原因 → 由哪个开关管。表里没有的原因 = 不查（默认沉默）。 */
export const REASON_SWITCH = {
  private: 'recallOnPrivate',
  // 明确在跟我说话
  atMention: 'recallOnAddress',
  nameMention: 'recallOnAddress',
  speaker: 'recallOnAddress',
  // 2026-12-08：`poke`（被拍一拍）是新加的唤醒原因，忘了映射 ⇒ 按「未知原因默认不查」
  // 处理，于是拍它一律查不到记忆。拍一拍是**明确冲着它来**的，归「被叫到」。
  poke: 'recallOnAddress',
  // 关注期里判出来「在说我」也是冲它来的（属于被叫到，不是我自找话）
  attention: 'recallOnAddress',
  // 我自己找话说
  question: 'recallOnInitiative',
  anyMessage: 'recallOnInitiative',
  probability: 'recallOnInitiative',
};

/** 默认节流：同会话 60 秒内只查一次 */
export const DEFAULT_THROTTLE_MS = 60000;

/**
 * 这一轮该不该查记忆。
 *
 * @param {object} opts
 * @param {string} opts.reason             `evaluateWake` 的返回值
 * @param {object} opts.values             会话生效配置（含三个开关）
 * @param {number} [opts.lastRecallAt]     上次查询时间（Unix 毫秒，0/undefined = 没查过）
 * @param {number} [opts.now]
 * @param {number} [opts.throttleMs]
 * @returns {{ recall: boolean, reason: string }}
 *   `reason` 是**给人看的判据**（009 的规矩：每个跳过都要能回答「为什么」）
 */
export function shouldRecall(opts = {}) {
  const reason = String(opts.reason ?? '').trim();
  const values = opts.values && typeof opts.values === 'object' ? opts.values : {};
  const now = Number(opts.now ?? Date.now());
  const throttleMs = Number.isFinite(Number(opts.throttleMs))
    ? Number(opts.throttleMs)
    : DEFAULT_THROTTLE_MS;

  // ① 这个唤醒原因归哪个开关管
  const sw = REASON_SWITCH[reason];
  if (!sw) {
    // ⚠️ 默认沉默：不认识的原因一律不查。
    // 理由：将来加了新唤醒原因，如果默认查，它会悄悄烧 MCP 调用而没人发现。
    return { recall: false, reason: `唤醒原因「${reason || '空'}」没有对应的开关，默认不查` };
  }

  // ② **先查「三个都关了」**（顺序很重要：更具体的判据要先报，
  //   否则全关时只会看到「开关 recallOnPrivate=false」，看不出是全关了）
  const allOff =
    values.recallOnPrivate === false &&
    values.recallOnAddress === false &&
    values.recallOnInitiative === false;
  if (allOff) return { recall: false, reason: '三个记忆开关都关了' };

  // ③ 这个原因对应的开关开着吗
  if (values[sw] === false) {
    return { recall: false, reason: `开关 ${sw}=false` };
  }

  // ④ 节流
  const last = Number(opts.lastRecallAt ?? 0) || 0;
  if (last > 0 && now - last < throttleMs) {
    const wait = Math.round((throttleMs - (now - last)) / 1000);
    return { recall: false, reason: `节流中（${wait}s 后可再查）` };
  }

  return { recall: true, reason: `开关 ${sw}=true` };
}

/**
 * 查一次记忆。
 *
 * **永不抛错**。任何失败都返回 `null`，并把原因写进 `error` 供日志用。
 *
 * @param {object} opts
 * @param {string} opts.tool               完整工具名，如 `mcp__amarantine__memory_recall`
 * @param {string} opts.query
 * @param {(input: object) => Promise<any>} opts.execute  `ctx.tools.execute` 的绑定版
 * @param {number} [opts.timeoutMs=2000]   实测：稳态 260ms，首次 765ms ⇒ 2000 够
 * @param {number} [opts.tokenBudget=800]
 * @param {(kind: string, detail: string) => void} [opts.reportFault]
 * @param {(msg: string) => void} [opts.log]
 * @returns {Promise<{ ok: boolean, materials: object[], ms: number, server: string, error?: string }>}
 */
export async function recallOnce(opts = {}) {
  const tool = String(opts.tool ?? '').trim();
  const query = String(opts.query ?? '').trim();
  const log = opts.log ?? (() => {});
  const reportFault = opts.reportFault ?? (() => {});
  const timeoutMs = Math.max(100, Number(opts.timeoutMs ?? 2000));
  const tokenBudget = Math.max(50, Number(opts.tokenBudget ?? 800));
  const server = (/^mcp__(.+?)__/.exec(tool) ?? [])[1] ?? '';

  const t0 = Date.now();
  const fail = (error) => {
    const ms = Date.now() - t0;
    log(`[recall] ${tool} 失败（${ms}ms）：${error}`);
    // 记忆不可用要能被看见 —— 这是 008 REQ-3 承诺的产生点
    reportFault('memory', `${server || tool}：${error}`);
    return { ok: false, materials: [], ms, server, error };
  };

  if (!tool || !query) return fail('缺工具名或查询词');

  let out;
  try {
    out = await opts.execute({
      calls: [{ type: 'tool-call', id: 'recall-1', name: tool, arguments: JSON.stringify({ query, token_budget: tokenBudget }) }],
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    // 大多数情况下超时不会走到这里（返回 isError），但别的异常可能
    return fail(`调用抛错：${String(e?.message ?? e).slice(0, 120)}`);
  }

  const r0 = out?.results?.[0]?.result;
  const parsed = parseRecallPayload(r0);
  const ms = Date.now() - t0;

  if (!parsed.ok) {
    // `isError` 时**不能** recover —— 调用方只在成功时 recover
    return { ok: false, materials: [], ms, server, error: parsed.reason };
  }
  return { ok: true, materials: parsed.materials, ms, server, degraded: parsed.degraded === true };
}

/**
 * 依次查多个记忆库。
 *
 * 为什么不并发：一个群挂两个记忆库是少数情况，串行的总耗时（~500ms）
 * 仍在预算内（超时闸 2000ms/个），而串行让日志顺序稳定、失败定位更容易。
 *
 * @param {object} opts
 * @param {string[]} opts.tools
 * @param {string} [opts.query]
 * @param {Array<{name?:string, text?:string}>} [opts.messages] 没给 query 时用它构造
 * @param {Set<string>|string[]} [opts.knownEntities]
 * @param {number} [opts.maxItems=6]
 * @returns {Promise<{ block: string|null, sources: object[], items: object[], query: string|null, ms: number, attempts: object[] }>}
 */
export async function recallAll(opts = {}) {
  const t0 = Date.now();
  const log = opts.log ?? (() => {});
  const tools = (Array.isArray(opts.tools) ? opts.tools : []).filter(Boolean);

  const built = opts.query
    ? { query: String(opts.query), usedMessages: 0, reason: '调用方指定' }
    : buildRecallQuery(opts.messages, { knownEntities: opts.knownEntities });

  if (!built) {
    log('[recall] 没有实义实体，本轮不查（分层扩充到上限仍无实体）');
    return { block: null, sources: [], items: [], query: null, ms: 0, attempts: [] };
  }
  if (tools.length === 0) {
    log('[recall] 没有可用的记忆库，本轮不查');
    return { block: null, sources: [], items: [], query: built.query, ms: 0, attempts: [] };
  }

  log(`[recall] 查询「${built.query.slice(0, 40)}」（${built.reason}）→ ${tools.length} 个库`);
  /** @type {Array<{server:string, materials:object[]}>} */
  const sources = [];
  /** @type {object[]} */
  const attempts = [];

  for (const tool of tools) {
    const r = await recallOnce({ ...opts, tool, query: built.query });
    attempts.push({ tool, ok: r.ok, ms: r.ms, count: r.materials.length, error: r.error });
    if (r.ok && r.materials.length) sources.push({ server: r.server, materials: r.materials });
  }

  const items = mergeRecallResults(sources, { maxItems: opts.maxItems });
  const block = formatRecallBlock(items, { maxChars: opts.maxChars, withServer: sources.length > 1 });
  return { block, sources, items, query: built.query, ms: Date.now() - t0, attempts };
}
