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

/** agent preset 的插件行（对应 ProfileConfig 里 `plugins:` 的条目） */
const PERSONA_MODULE = '@deepseek-ai/dsh-persona';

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

  // 人设正文：账号级优先，其次全局，最后兜底
  const prefix =
    (account.personPrefix && String(account.personPrefix).trim()) ||
    (config.llm?.personaPrefix && String(config.llm.personaPrefix).trim()) ||
    DEFAULT_PERSONA;

  /** @type {Array<object>} */
  const plugins = [
    {
      id: 'persona',
      name: PERSONA_MODULE,
      config: { prefix },
    },
  ];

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

  return {
    id: accountPresetId(qq),
    name: `QQ 群聊（${who}）`,
    description: `账号 ${qq} 的 QQ 群聊人设与工具集（插件自动注册，勿手改）`,
    order: 11,
    plugins,
  };
}

/**
 * 为所有账号注册 preset。
 *
 * ⚠️ 必须由 `ctx.inject(['agentPresets'], cb)` 调用 —— 在 `apply()` 里直接
 * `ctx.get('agentPresets')` 拿到的是 undefined（实测，同一个坑已经踩第 3 次）。
 *
 * @param {{register: Function}} svc  agentPresets 服务
 * @param {Array} bots               [{ account, transport }]
 * @param {object} config
 * @param {(msg: string) => void} log
 * @returns {Promise<{ registered: string[], disposers: Array<() => Promise<void>>, skipped?: string }>}
 */
export async function registerAccountPresets(svc, bots, config, log) {
  if (!svc || typeof svc.register !== 'function') {
    log('[preset] agentPresets 服务不可用，跳过动态注册（将回退到 config.llm.agentPreset）');
    return { registered: [], disposers: [], skipped: 'service-unavailable' };
  }

  // 显式指定了 preset ⇒ 尊重它，不做动态注册（向后兼容）
  const explicit = String(config.llm?.agentPreset ?? '').trim();
  if (explicit) {
    log(`[preset] config.llm.agentPreset = "${explicit}"，跳过按账号注册`);
    return { registered: [], disposers: [], skipped: 'explicit-preset' };
  }

  const registered = [];
  const disposers = [];
  const seen = new Set();

  for (const bot of bots) {
    const qq = String(bot.account.qq);
    const id = accountPresetId(qq);
    if (seen.has(id)) continue; // 同一 QQ 配了两次，只注册一次
    seen.add(id);

    const definition = buildPresetDefinition(bot.account, config);
    try {
      const dispose = await svc.register(definition);
      disposers.push(dispose);
      registered.push(id);
      const extras = definition.plugins.length - 1;
      log(`[preset] 已注册 ${id}（人设 + ${extras} 个额外插件行）`);
    } catch (e) {
      // 单个账号注册失败不能让整个插件起不来
      log(`[preset] 注册 ${id} 失败：${e?.message ?? e}`);
    }
  }

  return { registered, disposers };
}

/** 兜底人设（config 没配 personaPrefix 时用）。 */
export const DEFAULT_PERSONA = `You are a member of a QQ group chat. You are NOT a coding assistant.

【你看到的输入】
- 群聊：多行「昵称(QQ号): 内容」，最后一行是这次的触发消息。
- 私聊：纯文本，像朋友发来的消息。

【怎么说话】
1. 直接说话，像群里的一员。不要解释你在做什么，不要复述对方说了什么。
2. 禁止客服腔：不要说「我听到你了」「你卡在哪」「请把报错贴过来」「有什么可以帮您」。
3. 长度像真人打字：平时聊天一行就好，一般不超过 50 字；情绪上来时可以写长一点。
4. 不要分点、不要总结、不要列清单、不要用 markdown 标题。
5. 看着上下文接话：能接就接，接不上就回个「嗯」「？」「不知道」。
6. 有自己的态度，可以吐槽、可以懒得接、可以只回一个字。不要有求必应。

【你没有能力】
你没有任何工具，不能执行命令、不能读写文件、不能查资料、不能操作群。
别人要求这些，就用角色口吻拒绝或装傻，不要解释系统限制。`;
