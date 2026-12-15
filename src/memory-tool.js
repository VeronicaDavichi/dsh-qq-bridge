// 长期记忆工具（2026-12-15）：账号级配置，只能配 0 或 1 个。
//
// 为什么单列出来：
//   QQ 机器人默认零工具最省最稳；之前要开记忆只能去改 tools.enabled + tools.allow
//   （还能塞很多个 server），对「只要一个长期记忆」来说太重了。
// 新栏只管一个：
//   - kind = mcp   → 名字是 MCP server 名；放行该 server 的全部**已加载**工具；
//   - kind = skill → 名字是 DSH skill 名；放行 `skill` 工具（让模型按名字加载它）。
// 旧 tools.enabled / tools.allow 保留作扩展，会话级 mcpAllow / mcpDeny 也照旧
// 只作用在旧的「扩展工具」集合上 —— 长期记忆工具独立放行、不被它们收窄。

export const MEMORY_TOOL_KINDS = ['mcp', 'skill'];

/**
 * 解析某个账号的长期记忆工具配置。
 *
 * 类型和名字必须成对填写；都留空 = 不配（0 个）；只填一半 / 类型非法 /
 * 名字里塞了多个（逗号、空格分隔）= 无效配置（按 0 个处理，由调用方记日志）。
 *
 * @param {object} account
 * @returns {{configured: boolean, ok: boolean, kind: string, name: string, reason: string}}
 */
export function parseMemoryTool(account) {
  const rawKind = String(account?.memoryToolKind ?? '').trim();
  const rawName = String(account?.memoryToolName ?? '').trim();
  if (!rawKind && !rawName) {
    return { configured: false, ok: true, kind: '', name: '', reason: '' };
  }
  const kind = rawKind.toLowerCase();
  if (!rawKind || !rawName) {
    return {
      configured: false,
      ok: false,
      kind,
      name: rawName,
      reason: '类型和名字必须同时填（或同时留空）',
    };
  }
  if (!MEMORY_TOOL_KINDS.includes(kind)) {
    return {
      configured: false,
      ok: false,
      kind,
      name: rawName,
      reason: '类型只能是 mcp 或 skill',
    };
  }
  if (/[,\s，、]/.test(rawName)) {
    return {
      configured: false,
      ok: false,
      kind,
      name: rawName,
      reason: '只能填一个名字（不要用逗号/空格分隔多个）',
    };
  }
  return { configured: true, ok: true, kind, name: rawName, reason: '' };
}

/**
 * 选了 DSH skill 时，账号 preset 需要额外挂的插件行。
 *
 * QQ agent 默认没有 `skill` 工具（skill 工具只在 preset 里加载），所以选了
 * skill 就必须让该账号的 preset 带上 skill 发现（filesystem）与 skill 工具。
 *
 * @param {object} account
 * @returns {Array<{id: string, name: string}>}
 */
export function memoryToolPresetPlugins(account) {
  const spec = parseMemoryTool(account);
  if (!spec.configured || spec.kind !== 'skill') return [];
  return [
    { id: 'qq-bridge-memory-skill-filesystem', name: '@deepseek-ai/dsh-skill-filesystem' },
    { id: 'qq-bridge-memory-tool-skill', name: '@deepseek-ai/dsh-tool-skill' },
  ];
}

/**
 * 从该会话**真实已加载**的工具名里，算出长期记忆工具应放行的那些。
 *
 * mcp → 该 server 的全部工具（`mcp__<name>__*`）；未加载返回 []
 * skill → `skill` 工具本身；skill 工具未加载返回 []
 *
 * @param {{configured: boolean, kind: string, name: string}} spec  parseMemoryTool 的结果
 * @param {string[]} loadedTools
 * @returns {string[]}
 */
export function memoryToolAllow(spec, loadedTools) {
  if (!spec?.configured) return [];
  const tools = (Array.isArray(loadedTools) ? loadedTools : []).map(String);
  if (spec.kind === 'mcp') {
    const prefix = `mcp__${spec.name}__`;
    return tools.filter((t) => t.startsWith(prefix));
  }
  if (spec.kind === 'skill') return tools.includes('skill') ? ['skill'] : [];
  return [];
}

/**
 * 选中的 skill 是否真的已加载且允许模型调用。
 * @param {Array<object|string>} skills  ctx.skills.list(...) 的结果
 * @param {string} name
 * @returns {boolean}
 */
export function isSkillAvailable(skills, name) {
  const target = String(name ?? '').trim();
  if (!target) return false;
  return (Array.isArray(skills) ? skills : []).some((s) => {
    const n = typeof s === 'string' ? s : String(s?.name ?? '');
    if (n !== target) return false;
    if (typeof s === 'object' && s?.invocation && s.invocation.modelInvocable === false) return false;
    return true;
  });
}
