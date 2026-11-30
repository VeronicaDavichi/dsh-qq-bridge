// 会话级工具指引的**运行时装配**（003 Phase 2）。
//
// 纯函数在 `src/mcp-skill.js`；这里只负责「把配置和当前可见的 MCP 拼起来并缓存」。
//
// ## 为什么必须有缓存
//
// `systemPrompt.section()` 的 `text` 是函数 ⇒ **每次 `assemble()` 都会调用**
// （每轮模型调用、甚至每步都可能）。
// 如果每次都去查 DB 读 `mcpSkills`，那是白白的一次 SQLite 查询，
// 而且数据库一抖就会让整个 prompt 装配失败。
//
// 所以：**内存缓存 + 保存时失效**。
//
// ## 缓存键为什么是「配置对象本身」
//
// 不用 sessionId：`session_config` 保存后，上层会重新调 `effective()` 拿到**新对象**，
// 用对象身份（WeakMap）当键，旧的自然被 GC 掉，也不用手写 invalidation。
// 这比「记 sessionId + 反过来找谁该失效」简单得多，而且不会漏。

import { renderSkillGuide, visibleMcpServers } from './mcp-skill.js';

/**
 * 建一个指引缓存。
 *
 * @param {object} opts
 * @param {(sessionValues: object) => string[]} opts.serversOf
 *        从会话生效配置里取「该账号已加载的 MCP server 列表」。
 *        由调用方注入 —— 因为「加载了哪些」属于运行态，不属于配置。
 * @param {(msg: string) => void} [opts.log]
 * @param {object} [opts.cfg] 全局配置（`mcpSkills.useDefaults` 等，预留）
 * @returns {(values: object) => string} 返回渲染好的指引（空集合返回空串）
 */
export function createSkillGuideProvider(opts = {}) {
  const log = opts.log ?? (() => {});
  const serversOf = opts.serversOf ?? (() => []);

  // ⚠️ 用 WeakMap 以「会话生效配置对象」为键，好处是**不用手写失效**：
  // 上层（index.js 的 sessionConfigCache）在保存时会换成新对象，
  // 旧键自然被 GC，不会出现「改了配置但还读旧缓存」。
  const cache = new WeakMap();

  return function guideFor(values) {
    if (!values || typeof values !== 'object') return '';

    if (cache.has(values)) return cache.get(values);

    /** @type {string} */
    let out = '';
    try {
      // 该账号已加载的 MCP（运行态）
      const all = serversOf(values);
      // 会话级 allow/deny 过滤（语义与 tool-filter 一致）
      const visible = visibleMcpServers(all, {
        allow: values.mcpAllow,
        deny: values.mcpDeny,
      });

      // 被过滤掉但有指引配置的 —— 要能回答「为什么它的话没出现」
      // （009 立的规矩：每个跳过分支都要留一句）
      const hiddenWithSkill = all.filter((s) => !visible.includes(s) && values.mcpSkills?.[s]);
      if (hiddenWithSkill.length) {
        log(`[mcp-skill] ${hiddenWithSkill.join('/')} 配了指引但当前不可见（被 mcpAllow/mcpDeny 挡住），不注入`);
      }

      const guide = renderSkillGuide({
        skills: values.mcpSkills ?? {},
        visibleMcps: visible,
      });
      out = guide ?? '';
      if (guide) log(`[mcp-skill] 注入指引 ${guide.length} 字（${visible.length} 个可见 MCP）`);
    } catch (e) {
      // 指引是增强，失败绝不能连累人设/聊天
      log(`[mcp-skill] 渲染失败（本会话不注入指引）：${e?.message ?? e}`);
      out = '';
    }

    cache.set(values, out);
    return out;
  };
}
