// 工具可见性过滤（002 Task 4.2）。
//
// **纯函数**，不碰 Cordis —— 这样能脱离运行环境单测。
// 真正调 `agent.ctx.tools.restrict()` 的地方在 index.js。
//
// 为什么用 `tools.restrict` 而不是「不加载」：
//   agent preset 在 session 的首个 turn 后就固定了（DSH 契约：`select` 只能
//   "before a session starts its first turn"）。想按会话换「加载哪些 MCP」
//   就得重建 session（丢上下文）—— 不可接受。
//   所以拆成两级：
//     账号级 → 决定「加载」哪些 MCP（preset 的 plugins 行，session 创建时绑定）
//     会话级 → 决定「可见」哪些 MCP（tools.restrict，随时可改，立即生效）
//
// MCP 工具的名字形如 `mcp__<server>__<tool>`（见 ctx.tools.definitions()），
// 所以会话级配的是 **server 名**，匹配时按 `mcp__<server>__` 前缀。

/** MCP 工具名前缀 */
function mcpPrefix(server) {
  return `mcp__${server}__`;
}

/**
 * 判断某个工具名是否属于某个 MCP server。
 * @param {string} toolName
 * @param {string} server
 */
export function isMcpToolOf(toolName, server) {
  const n = String(toolName ?? '');
  const s = String(server ?? '').trim();
  if (!s) return false;
  return n.startsWith(mcpPrefix(s));
}

/**
 * 算出这次要传给 `tools.restrict({ allow })` 的白名单。
 *
 * 规则的优先级（**deny 永远赢**）：
 *   1. 起点是账号/全局给出的基础上限（`baseAllow`）
 *   2. `mcpAllow` 非空 → 只保留这些 server 的工具（其余剔除）
 *   3. `mcpDeny` 非空 → **无条件剔除**这些 server 的工具，哪怕它也在 mcpAllow 里
 *      （UI 会拦这种重叠，但绕过 UI 直写 YAML 时以 deny 为准）
 *
 * ⚠️ `baseAllow` 为**空数组**表示「零工具」（当前默认），
 * 这时不管会话级配什么都不该凭空变出工具 —— 只能收窄不能放宽。
 * 会话级**不能**引入账号没加载的 MCP：那会「一个群拖累整账号」。
 *
 * @param {{ mcpAllow?: string[], mcpDeny?: string[] }} eff 会话级生效配置
 * @param {string[]} baseAllow 账号/全局允许的工具名（空数组 = 零工具）
 * @param {string[]} [available] 当前实际存在的工具名（用于过滤掉不存在的）
 * @returns {{ allow: string[], allowedServers: string[], deniedServers: string[] }}
 */
export function resolveToolAllow(eff, baseAllow, available) {
  const allowServers = uniq(eff?.mcpAllow);
  const denyServers = uniq(eff?.mcpDeny);

  // 起点：账号/全局的上限。空数组就是零工具，不能放宽。
  let out = uniq(baseAllow);

  // 有 available 时做两件事：
  //
  //   ① **把 server 名展开成工具名** —— 配置页里「只保留这些 MCP」填的是 server 名
  //      （`amarantine`），而 `tools.restrict()` 只认 `mcp__amarantine__*` 这种工具名。
  //      2026-12-08 真 bug：不展开就整段抛错，**工具收紧完全没生效**。
  //   ② 展开不出来的名字一律丢掉 —— restrict 收到未知名字直接抛，
  //      那会把「零工具」契约破掉（本该零工具，结果一个都没收紧）。
  if (Array.isArray(available) && available.length) {
    const avail = available.map(String);
    const set = new Set(avail);
    /** @type {string[]} */
    const expanded = [];
    for (const n of out) {
      if (set.has(n)) {
        // 本来就是合法工具名
        expanded.push(n);
        continue;
      }
      // 当 server 名处理：展开它的所有工具（顺序跟 available 走，保证输出稳定）
      const hits = avail.filter((t) => isMcpToolOf(t, n));
      if (hits.length) expanded.push(...hits);
      // 既不是工具名、也没有同名 server ⇒ 丢弃
    }
    out = uniq(expanded);
  }

  // ② mcpAllow 非空 → 只留这些 server
  if (allowServers.length) {
    out = out.filter((n) => allowServers.some((s) => isMcpToolOf(n, s)));
  }

  // ③ mcpDeny → 无条件剔除（deny 优先）
  if (denyServers.length) {
    out = out.filter((n) => !denyServers.some((s) => isMcpToolOf(n, s)));
  }

  // 会话级想「允许」但账号根本没加载的 server：如实报出来，UI 能提示
  const loadedServers = new Set();
  for (const n of uniq(baseAllow)) {
    const m = /^mcp__(.+?)__/.exec(String(n));
    if (m) loadedServers.add(m[1]);
  }
  const notLoaded = allowServers.filter((s) => !loadedServers.has(s));

  return {
    allow: out,
    allowedServers: allowServers,
    deniedServers: denyServers,
    // 会话级点名要、但账号没加载（UI 应该提示「请先在账号配置里加载」）
    notLoadedServers: notLoaded,
  };
}

/** 去重 + 去空白，保序 */
function uniq(list) {
  const seen = new Set();
  const out = [];
  for (const x of Array.isArray(list) ? list : []) {
    const v = String(x ?? '').trim();
    if (!v || seen.has(v)) continue;
    seen.add(v);
    out.push(v);
  }
  return out;
}

/**
 * 从工具定义列表里抽出 MCP server 名（UI 画选项用）。
 *
 * @param {Array<{name?: string}>} definitions
 * @returns {string[]} 去重后的 server 名，按出现顺序
 */
export function mcpServersOf(definitions) {
  const seen = new Set();
  const out = [];
  for (const d of Array.isArray(definitions) ? definitions : []) {
    // ⚠️ 2026-11-30：同时接受「工具定义对象」和「纯工具名字符串」。
    //
    // 原来只认 `d.name`。003 里我把 `config.tools.allow`（字符串数组）直接传进来，
    // `d?.name` 是 undefined ⇒ 永远返回空 ⇒ 「可见 MCP」永远为空 ⇒
    // 整个工具指引功能静默失效（UI 只显示「没有可见的 MCP」，看不出是 bug）。
    //
    // 这种「静默返回空数组」的接口最容易埋坑，所以两个形状都收，别让调用方猜。
    const name = typeof d === 'string' ? d : d?.name;
    const m = /^mcp__(.+?)__/.exec(String(name ?? ''));
    if (!m) continue;
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    out.push(m[1]);
  }
  return out;
}
