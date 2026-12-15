// 每账号动态注册 agent preset（Task 4.4）。
//
// 为什么需要：DSH 的工具「加载」层级由 preset 的 plugins 行决定，而
// `agentPresets.select()` 只允许在 session **首次 turn 之前**选择 —— 一旦定下就固定。
// 所以「不同账号加载不同 MCP」只能在**创建 agent 之前**把 preset 注册好。
//
// 与「会话级工具可见性」的分工：
//   账号级（本文件）     = 加载哪些 MCP        → preset 的 plugins 行
//   会话级（tools.restrict）= 可见哪些工具       → 随时改，立即生效
//
// 参考 001 design.md「机制 6」与 003。

import { memoryToolPresetPlugins } from './memory-tool.js';

/**
 * agent preset 的插件行（对应 ProfileConfig 里 `plugins:` 的条目）。
 *
 * ⚠️ 2026-11-24 两次踩坑记录：
 *   ① 这里曾写 `@deepseek-ai/dsh-persona` —— **这个包不存在**，preset 静默激活失败，
 *      模型用回 DSH 默认编程助手人设，在群里讲解 markdown 语法。
 *   ② 改成 `@deepseek-ai/dsh-system-prompt` —— 服务冲突：
 *      `service "systemPrompt" has been registered at <SystemPrompt>`。
 *
 * 结论：**人设不走 preset**，改由 `src/persona.js` 在 `agent/created` 里调
 * `systemPrompt.section({ complete: true })`（按 agent scope shadow 全局）。
 * preset 现在只负责「每账号额外加载哪些插件行」。
 */

/**
 * 账号 → preset id。带前缀避免和用户手写的 preset 撞名。
 * @param {string} qq
 */
export function accountPresetId(qq) {
  return `qq-bridge-${String(qq)}`;
}

/**
 * 构造某个账号的 preset 定义（纯函数，便于单测）。
 *
 * @param {{qq: string, nickname?: string, personPrefix?: string, plugins?: Array}} account
 * @param {object} config
 * @returns {object} PresetDefinition
 */
export function buildPresetDefinition(account, config) {
  const qq = String(account.qq);
  const who = account.nickname ? `${account.nickname}（${qq}）` : qq;

  /** @type {Array<object>} */
  const plugins = [];

  // 账号级的额外插件行（MCP 客户端等）。
  // 只做形状校验，不解释 config —— 那是 DSH 的职责。
  for (const [i, row] of (account.plugins ?? []).entries()) {
    if (!row || typeof row !== 'object' || !row.name) continue;
    const normalized = { name: String(row.name) };
    if (row.id) normalized.id = String(row.id);
    else normalized.id = `extra-${i}`;
    if (row.config !== undefined) normalized.config = row.config;
    if (row.disabled !== undefined) normalized.disabled = row.disabled;
    plugins.push(normalized);
  }

  // 长期记忆工具选了 DSH skill ⇒ preset 必须带上 skill 发现与 skill 工具，
  // 否则 agent 根本调不到 skill（新会话/重置会话后生效）。
  for (const row of memoryToolPresetPlugins(account)) {
    if (!plugins.some((p) => p.name === row.name)) plugins.push(row);
  }

  // 没有任何额外插件行 ⇒ 不需要 preset（人设由 persona.js 负责）
  if (plugins.length === 0) return null;

  return {
    id: accountPresetId(qq),
    name: `QQ 群聊工具集（${who}）`,
    description: `账号 ${qq} 的 QQ 群聊工具集（插件自动注册，勿手改）。人设不在这里，见 src/persona.js`,
    order: 11,
    plugins,
  };
}

/**
 * 注册后回读验证：`register()` 返回 disposer 只代表「提交了」，
 * 不代表「这个 preset 真的能用」。
 *
 * 2026-11-24 实战教训：`plugins` 里写了一个**不存在的包名**
 * （`@deepseek-ai/dsh-persona`），`register()` 不报错、disposer 也正常返回，
 * 但 `list()` 里那条 preset 带着 `broken` 字段 —— 结果是模型静默地用回
 * DSH 默认的编程助手人设，在群里讲解 markdown 语法。
 *
 * @param {{list?: Function}} svc
 * @param {string} id
 * @returns {Promise<{ ok: boolean, reason?: string }>}
 */
export async function verifyPreset(svc, id) {
  if (!svc || typeof svc.list !== 'function') {
    return { ok: true, reason: '服务不支持 list()，跳过回读（无法验证）' };
  }
  let roster;
  try {
    roster = await svc.list();
  } catch (e) {
    return { ok: false, reason: `list() 抛错：${e?.message ?? e}` };
  }
  const rows = Array.isArray(roster) ? roster : (roster?.presets ?? []);
  const row = rows.find((r) => r?.id === id);
  if (!row) return { ok: false, reason: 'list() 里找不到刚注册的 preset' };
  if (row.broken) return { ok: false, reason: row.broken };
  return { ok: true };
}

/**
 * 为所有账号注册 preset。
 *
 * ⚠️ 必须由 `ctx.inject(['agentPresets'], cb)` 调用 —— 在 `apply()` 里直接
 * `ctx.get('agentPresets')` 拿到的是 undefined（实测，同一个坑已经踩第 3 次）。
 *
 * @param {{register: Function, list?: Function}} svc  agentPresets 服务
 * @param {Array} bots               [{ account, transport }]
 * @param {object} config
 * @param {(msg: string) => void} log
 * @param {{report?: (kind: string, detail: string) => void, recover?: (kind: string) => void}} [faults]
 * @returns {Promise<{ registered: string[], failed: string[], disposers: Array<() => Promise<void>>, skipped?: string }>}
 */
export async function registerAccountPresets(svc, bots, config, log, faults) {
  if (!svc || typeof svc.register !== 'function') {
    log('[preset] agentPresets 服务不可用，跳过动态注册（将回退到 config.llm.agentPreset）');
    return { registered: [], failed: [], disposers: [], skipped: 'service-unavailable' };
  }

  // 显式指定了 preset ⇒ 尊重它，不做动态注册（向后兼容）
  const explicit = String(config.llm?.agentPreset ?? '').trim();
  if (explicit) {
    log(`[preset] config.llm.agentPreset = "${explicit}"，跳过按账号注册`);
    return { registered: [], failed: [], disposers: [], skipped: 'explicit-preset' };
  }

  const registered = [];
  const failed = [];
  const disposers = [];
  const seen = new Set();

  for (const bot of bots) {
    const qq = String(bot.account.qq);
    const id = accountPresetId(qq);
    if (seen.has(id)) continue; // 同一 QQ 配了两次，只注册一次
    seen.add(id);

    const definition = buildPresetDefinition(bot.account, config);
    if (!definition) {
      // 没有额外插件行 ⇒ 不需要 preset。人设走 src/persona.js，不依赖 preset。
      log(`[preset] 账号 ${qq} 没有额外插件行，跳过注册`);
      continue;
    }

    let dispose;
    try {
      dispose = await svc.register(definition);
    } catch (e) {
      // 单个账号注册失败不能让整个插件起不来
      const reason = e?.message ?? String(e);
      failed.push(id);
      log(`[preset] ⚠️ 注册 ${id} 抛错：${reason}`);
      faults?.report?.('preset', `${id} 注册失败：${reason}`);
      continue;
    }

    // 回读验证 —— 这一步是 2026-11-24 那次事故的核心补丁
    const check = await verifyPreset(svc, id);
    if (!check.ok) {
      failed.push(id);
      log(`[preset] ⚠️ ${id} 注册后验证失败：${check.reason}`);
      log(`[preset] ⚠️ 后果：模型会用 DSH 默认编程助手人设，说话完全不像群友`);
      log(`[preset] ⚠️ 请检查 account.plugins 里的模块名是否真实存在`);
      faults?.report?.('preset', `${id} 激活失败：${check.reason}`);
      // 仍然保留 disposer（注册动作本身可能占用了资源）
      if (typeof dispose === 'function') disposers.push(dispose);
      continue;
    }

    registered.push(id);
    if (typeof dispose === 'function') disposers.push(dispose);
    const extras = definition.plugins.length - 1;
    log(`[preset] 已注册 ${id}（人设 + ${extras} 个额外插件行，回读验证通过）`);
    if (check.reason) log(`[preset] ${id} 回读说明：${check.reason}`);
  }

  if (failed.length === 0 && registered.length > 0) faults?.recover?.('preset');
  return { registered, failed, disposers };
}
