// skill 依赖扫描（2026-12-15）：「通过 skill 扫它的依赖 MCP / skill」。
//
// DSH 的 SKILL.md 没有正式的依赖字段（frontmatter 只有 name/description/...），
// 所以这里支持两种来源：
//   ① 显式声明（优先）—— SKILL.md frontmatter 里的 `depends-on`：
//        depends-on:
//          - mcp:apifox
//          - skill:leanspec-apply
//      也认行内写法 `depends-on: [mcp:apifox, skill:leanspec-apply]` 和 `depends_on`。
//   ② 正文启发式（兜底）—— 扫描：
//        - 已加载 MCP 的完整工具名 `mcp__<server>__<tool>`
//        - 已加载 MCP 的 server 名（≥3 个字符，按词边界、不区分大小写）
//        - 已加载 MCP 的工具尾名（≥6 字符且含大写/下划线/连字符，如 getHttpEndpoint）
//        - 已加载 skill 的名字（按 kebab-case 词边界）
//
// 依赖的 skill 会继续递归扫描（BFS，防环，记录来源链 from）；
// 依赖的 MCP 若未加载则进 unresolved（不假装能放行）。
// 扫描结果不碰业务状态，纯数据，方便单测与 UI 展示。

/** 去掉一层引号 */
function unquote(s) {
  const t = String(s ?? '').trim();
  if (
    (t.startsWith('"') && t.endsWith('"')) ||
    (t.startsWith("'") && t.endsWith("'"))
  ) {
    return t.slice(1, -1).trim();
  }
  return t;
}

/**
 * 从 SKILL.md 的 frontmatter 里解析显式 `depends-on` 声明。
 *
 * 返回 [{kind:'mcp'|'skill'|'', name}]；`kind` 为空表示裸名字（交给调用方推断）。
 *
 * @param {string} text  原始 markdown（含 frontmatter）
 * @returns {Array<{kind: string, name: string}>}
 */
export function parseFrontmatterDeps(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  let i = 0;
  // frontmatter 必须从第一行开始（允许上面有 BOM）
  if (lines[0]?.replace(/^\uFEFF/, '').trim() !== '---') return [];
  i = 1;
  const fm = [];
  for (; i < lines.length; i += 1) {
    if (lines[i].trim() === '---') break;
    fm.push(lines[i]);
  }
  if (i >= lines.length) return []; // 没闭合，不当 frontmatter

  const rawItems = [];
  for (let k = 0; k < fm.length; k += 1) {
    const m = /^depends[-_]on\s*:\s*(.*)$/i.exec(fm[k]);
    if (!m) continue;
    const rest = m[1].trim();
    if (!rest) {
      // 块列表：下面的 `- xxx` 行
      for (let j = k + 1; j < fm.length; j += 1) {
        if (/^\S/.test(fm[j])) break; // 下一个顶层 key
        const item = /^\s*-\s*(.+)$/.exec(fm[j]);
        if (item) rawItems.push(item[1].trim());
      }
    } else if (rest.startsWith('[') && rest.endsWith(']')) {
      const inner = rest.slice(1, -1).trim();
      if (inner) {
        for (const part of inner.split(',')) rawItems.push(part.trim());
      }
    } else {
      rawItems.push(rest);
    }
    break;
  }

  const out = [];
  for (const raw of rawItems) {
    const item = unquote(raw);
    if (!item) continue;
    const m = /^(mcp|skill)\s*[:：]\s*(.+)$/i.exec(item);
    if (m) {
      out.push({ kind: m[1].toLowerCase(), name: unquote(m[2]) });
    } else {
      out.push({ kind: '', name: item });
    }
  }
  return out;
}

/** 从工具名列表里建 server → tools 映射，并返回 server 列表 */
function mcpIndex(tools) {
  const map = new Map();
  for (const t of tools) {
    const m = /^mcp__(.+?)__(.+)$/.exec(String(t));
    if (!m) continue;
    const server = m[1];
    if (!map.has(server)) map.set(server, []);
    map.get(server).push(String(t));
  }
  return map;
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 词边界匹配（允许前后是标点/空白/中文；不允许连在字母数字下划线连字符里） */
function hasToken(text, token, { caseInsensitive = false, allowHyphen = false } = {}) {
  const t = String(token ?? '');
  if (!t) return false;
  const cls = allowHyphen ? '[A-Za-z0-9_]' : '[A-Za-z0-9_-]';
  const re = new RegExp(`(?<!${cls})${escapeRe(t)}(?!${cls})`, caseInsensitive ? 'i' : '');
  return re.test(text);
}

/**
 * 正文启发式匹配。返回 [{kind, name, via, server?}]，已去重（按 kind+name）。
 *
 * @param {string} text
 * @param {{skills: string[], tools: string[], self?: string}} opts
 */
export function heuristicDeps(text, opts = {}) {
  const body = String(text ?? '');
  const tools = (Array.isArray(opts.tools) ? opts.tools : []).map(String);
  const skillNames = (Array.isArray(opts.skills) ? opts.skills : []).map(String);
  const self = String(opts.self ?? '');
  const out = [];
  const seen = new Set();
  const add = (kind, name, via) => {
    const key = `${kind}:${name}`;
    if (!name || seen.has(key)) return;
    seen.add(key);
    out.push({ kind, name, via });
  };

  const servers = mcpIndex(tools);

  // ① 完整 MCP 工具名（mcp__server__tool）
  for (const t of tools) {
    const s = /^mcp__(.+?)__(.+)$/.exec(t);
    if (!s) continue;
    if (hasToken(body, t, { allowHyphen: true })) add('mcp', s[1], 'full-tool-name');
  }

  // ② server 名（太短的跳过，避免 "a"/"db" 这种满屏误命中）
  for (const [server, list] of servers) {
    if (server.length < 3) continue;
    if (!/^[A-Za-z0-9_-]+$/.test(server)) continue;
    if (hasToken(body, server, { caseInsensitive: true, allowHyphen: true })) {
      add('mcp', server, 'server-name');
      continue;
    }
    // ③ 工具尾名（特征够强的才认：≥6 字符，且含大写/下划线/连字符）
    for (const full of list) {
      const leaf = full.slice(`mcp__${server}__`.length);
      if (leaf.length < 6) continue;
      if (!/[A-Z_-]/.test(leaf.slice(1))) continue;
      if (hasToken(body, leaf, { allowHyphen: true })) {
        add('mcp', server, 'tool-name');
        break;
      }
    }
  }

  // ④ 其他 skill 名（kebab-case 整词）
  for (const name of skillNames) {
    if (!name || name === self) continue;
    if (name.length < 4) continue;
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(name)) continue;
    if (hasToken(body, name, { caseInsensitive: true, allowHyphen: true })) {
      add('skill', name, 'skill-name');
    }
  }

  return out;
}

/**
 * 递归解析一个 skill 的依赖。
 *
 * @param {string} rootName
 * @param {object} opts
 * @param {(name: string) => Promise<string|undefined>|string|undefined} opts.loadSkill
 *        返回该 skill 的原始 markdown（含 frontmatter；虚拟 skill 可返回拼好的描述+正文）
 * @param {string[]} opts.skillNames  已加载的 skill 名（用于判断依赖的 skill 是否存在）
 * @param {string[]} opts.tools       该会话已加载的工具名（判断 MCP 是否存在 / 启发式匹配）
 * @param {number} [opts.maxDepth=8]
 * @returns {Promise<{
 *   ok: boolean, root: string, reason?: string,
 *   mcp: Array<{name: string, tools: string[], via: string, from: string[]}>,
 *   skills: Array<{name: string, via: string, from: string[]}>,
 *   unresolved: Array<{kind: string, name: string, via: string, from: string[], reason: string}>,
 *   scanned: string[],
 *   cycles: Array<{at: string, from: string[]}>,
 *   maxDepthReached?: boolean
 * }>}
 */
export async function resolveSkillDependencies(rootName, opts = {}) {
  const root = String(rootName ?? '').trim();
  const loadSkill = opts.loadSkill;
  const skillNames = [...new Set((Array.isArray(opts.skillNames) ? opts.skillNames : []).map(String).filter(Boolean))];
  const tools = (Array.isArray(opts.tools) ? opts.tools : []).map(String);
  const maxDepth = Math.max(1, Number(opts.maxDepth) || 8);
  /** @type {any} */
  const result = {
    ok: false,
    root,
    mcp: [],
    skills: [],
    unresolved: [],
    scanned: [],
    cycles: [],
  };
  if (!root) {
    result.reason = '没有指定 skill 名';
    return result;
  }
  if (typeof loadSkill !== 'function') {
    result.reason = '没有传入 loadSkill';
    return result;
  }

  const servers = mcpIndex(tools);
  const seen = new Set();
  const mcpSeen = new Set();
  const skillSeen = new Set();
  const unresolvedSeen = new Set();

  const queue = [{ name: root, from: [], depth: 0 }];
  let rootMissing = false;

  while (queue.length > 0) {
    const cur = queue.shift();
    if (seen.has(cur.name)) continue;
    seen.add(cur.name);

    let text;
    try {
      text = await loadSkill(cur.name);
    } catch {
      text = undefined;
    }
    if (!text) {
      if (cur.depth === 0) {
        rootMissing = true;
      } else {
        const key = `skill:${cur.name}`;
        if (!unresolvedSeen.has(`${key}@${cur.from.join('>')}`)) {
          unresolvedSeen.add(`${key}@${cur.from.join('>')}`);
          result.unresolved.push({
            kind: 'skill',
            name: cur.name,
            via: 'dependency',
            from: cur.from,
            reason: 'skill 未加载或读不到正文',
          });
        }
      }
      continue;
    }

    result.scanned.push(cur.name);
    const explicit = parseFrontmatterDeps(text);
    const heur = heuristicDeps(text, { skills: skillNames, tools, self: cur.name });

    // 显式声明优先；同一 kind+name 不再重复加入启发式的
    const deps = [];
    const depKeys = new Set();
    for (const raw of explicit) {
      let kind = raw.kind;
      let name = raw.name;
      if (kind !== 'mcp' && kind !== 'skill') {
        if (servers.has(name)) kind = 'mcp';
        else if (skillNames.includes(name)) kind = 'skill';
      }
      if (kind !== 'mcp' && kind !== 'skill') {
        const key = `bad:${name}`;
        if (!unresolvedSeen.has(key)) {
          unresolvedSeen.add(key);
          result.unresolved.push({
            kind: 'unknown',
            name,
            via: 'explicit',
            from: [...cur.from, cur.name],
            reason: '依赖写法无法识别（应为 mcp:<server> 或 skill:<name>）',
          });
        }
        continue;
      }
      const key = `${kind}:${name}`;
      if (depKeys.has(key)) continue;
      depKeys.add(key);
      deps.push({ kind, name, via: 'explicit' });
    }
    for (const h of heur) {
      const key = `${h.kind}:${h.name}`;
      if (depKeys.has(key)) continue;
      depKeys.add(key);
      deps.push(h);
    }

    for (const dep of deps) {
      const from = [...cur.from, cur.name];

      if (dep.kind === 'mcp') {
        const list = servers.get(dep.name);
        if (!list || list.length === 0) {
          const key = `mcp:${dep.name}`;
          if (!unresolvedSeen.has(key)) {
            unresolvedSeen.add(key);
            result.unresolved.push({
              kind: 'mcp',
              name: dep.name,
              via: dep.via,
              from,
              reason: 'MCP 未加载',
            });
          }
          continue;
        }
        if (mcpSeen.has(dep.name)) continue;
        mcpSeen.add(dep.name);
        result.mcp.push({ name: dep.name, tools: [...list], via: dep.via, from });
        continue;
      }

      // kind === 'skill'
      if (!skillNames.includes(dep.name)) {
        const key = `skill:${dep.name}`;
        if (!unresolvedSeen.has(key)) {
          unresolvedSeen.add(key);
          result.unresolved.push({
            kind: 'skill',
            name: dep.name,
            via: dep.via,
            from,
            reason: 'skill 未加载',
          });
        }
        continue;
      }
      if (!skillSeen.has(dep.name)) {
        skillSeen.add(dep.name);
        result.skills.push({ name: dep.name, via: dep.via, from });
      }
      // 防环：依赖指向自身，或已经出现在来的路径上
      if (dep.name === root || from.includes(dep.name)) {
        const cycleKey = [...from, dep.name].join('>');
        if (!result.cycles.some((c) => c.from.join('>') === cycleKey)) {
          result.cycles.push({ at: dep.name, from: [...from, dep.name] });
        }
        continue;
      }
      if (cur.depth + 1 >= maxDepth) {
        result.maxDepthReached = true;
        continue;
      }
      if (!seen.has(dep.name)) {
        queue.push({ name: dep.name, from, depth: cur.depth + 1 });
      }
    }
  }

  if (rootMissing) {
    result.reason = `skill「${root}」未加载或读不到正文`;
    return result;
  }
  result.ok = true;
  return result;
}
