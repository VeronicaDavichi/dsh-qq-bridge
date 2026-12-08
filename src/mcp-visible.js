// 「这个群里能写说明的 MCP」候选计算 —— 纯函数，便于单测。
//
// ## 为什么要单独抽出来（2026-12-08）
//
// 原来的逻辑埋在 `index.js` 的插件闭包里：
//
// ```js
// const known = mcpVisibleBySession.get(sessionId);
// const all = known ?? mcpServersOf(config.tools.enabled ? config.tools.allow : []);
// return visibleMcpServers(all, { allow: values.mcpAllow, deny: values.mcpDeny });
// ```
//
// 它只认「**已注册**」的 MCP —— 而注册发生在 `agent/created`，
// 也就是群里必须先有人说过话、agent 建出来了，工具名才存在。
//
// 后果（主人实测）：在群配置页填了 `mcpAllow: ['amarantine']`，
// 界面仍然显示「当前没有可见的 MCP —— 先在账号配置里开启工具并加载 MCP」，
// **一行说明都写不了**。
//
// 抽成纯函数之后：能直接测并集语义，不再依赖「服务恰好跑到某个状态」。
//
// @see specs/003-mcp-skill-hints

/**
 * 算出「可以给哪些 MCP 写一句话说明」。
 *
 * 候选来源三个，取并集（都代表「用户确实想用它」）：
 *   1. `known`        —— 已经真的加载的（`agent/created` 时记录）
 *   2. `declared`     —— 插件全局配置里声明的（`tools.allow`）
 *   3. `sessionAllow` —— 这个会话手工填的 `mcpAllow`
 *
 * 为什么要并集而不是只取「已加载」：**提前写说明是合理的**。
 * 用户可能先配好「这个群该拿 amarantine 做什么」，之后再让工具上线。
 * 「是否已加载」是另一回事，用返回值里的 `loaded` 标出来给 UI 打「未加载」，
 * 而不是干脆不让他写。
 *
 * 合并完仍然走 `visibleMcpServers`（allow/deny 过滤，deny 优先）—— 保持一致语义。
 *
 * @param {object} opts
 * @param {string[]} [opts.known]         已加载的 server 名
 * @param {string[]} [opts.declared]      全局声明的 server 名
 * @param {string[]} [opts.sessionAllow]  会话 mcpAllow
 * @param {string[]} [opts.allow]         会话 mcpAllow（过滤用；通常 = sessionAllow）
 * @param {string[]} [opts.deny]          会话 mcpDeny
 * @param {(list: string[], filter: object) => string[]} filterFn  `visibleMcpServers`
 * @returns {{ visible: string[], loaded: string[] }}
 */
export function candidateMcpServers(opts = {}, filterFn) {
  const { known, declared, sessionAllow, allow, deny } = opts;

  const asList = (v) => (Array.isArray(v) ? v.map((s) => String(s ?? '').trim()).filter(Boolean) : []);

  const knownList = asList(known);
  const declaredList = asList(declared);
  const sessionList = asList(sessionAllow);

  // 去重但保持顺序：已加载的在前（用户最可能想先配已经在用的）
  const candidates = [...new Set([...knownList, ...declaredList, ...sessionList])];

  if (typeof filterFn !== 'function') {
    // 没给过滤器时只做 allow/deny 的朴素处理（便于单测单独调）
    const denySet = new Set(asList(deny));
    const allowSet = new Set(asList(allow));
    const visible = candidates.filter((n) => {
      if (denySet.has(n)) return false;
      if (allowSet.size > 0 && !allowSet.has(n)) return false;
      return true;
    });
    return { visible, loaded: knownList };
  }

  return {
    visible: filterFn(candidates, { allow, deny }),
    loaded: knownList,
  };
}
