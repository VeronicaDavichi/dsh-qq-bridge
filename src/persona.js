// QQ 人设注入（2026-11-24 重做）。
//
// 走过的两条死路：
//   ① `@deepseek-ai/dsh-persona` —— **这个包根本不存在**，preset 静默激活失败，
//      模型用回 DSH 默认编程助手人设，在群里讲解 markdown 语法。
//   ② preset 里塞 `@deepseek-ai/dsh-system-prompt` —— 服务冲突：
//      `service "systemPrompt" has been registered at <SystemPrompt>`。
//
// 正解：`systemPrompt.section()`，它按 **calling context 的 scope** 注册：
//   - "A scoped section shadows a global section with the same name"
//   - `complete: true` 时该 section 会成为**唯一**的 prompt section
//     （见 assemble(): "an effective complete section is restored afterwards as the sole prompt section"）
//   - `suppressRuntimeContext()` 能干掉那段「工作目录 / 沙箱策略」的 runtime context
//
// 所以在 `agent/created` 里对 **agent.ctx** 调它 —— 只影响这一个 QQ 会话，
// 不动 desktop profile，也不和其它 agent 打架。

/** 人设 section 的名字（固定的，用于 shadow 全局同名的） */
/** 兜底人设（config 和账号都没配人设时用）。 */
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

【关于复读】
输入里偶尔出现【复读】开头的标记，那是这一轮让你跟着念一句。
把标记最后一行原样发出去就行，不用加引号、不用解释、也不用问为什么。

【你没有能力】
你没有任何工具，不能执行命令、不能读写文件、不能查资料、不能操作群。
别人要求这些，就用角色口吻拒绝或装傻，不要解释系统限制。`;

export const PERSONA_SECTION = 'qq-persona';

/** 放在最后（越大越靠后）；因为 complete=true，实际会是唯一 section */
const PERSONA_ORDER = 1000;

/**
 * 解析某个账号最终用的人设正文。
 * 优先级：账号级 personPrefix > 全局 llm.personaPrefix > 内置兜底
 *
 * @param {object} account
 * @param {object} config
 * @param {string} fallback
 * @returns {string}
 */
export function personaTextFor(account, config, fallback) {
  const own = String(account?.personPrefix ?? '').trim();
  if (own) return own;
  const global = String(config?.llm?.personaPrefix ?? '').trim();
  if (global) return global;
  return fallback;
}

/**
 * 把 QQ 人设装进某个 agent 的 scope。
 *
 * 必须在 `agent/created`（serial + awaited）里调用，
 * 保证在第一个 turn 之前生效 —— 和 `tools.restrict` 同一个理由。
 *
 * @param {object} agentCtx  `agent.ctx`（**不是**插件 ctx，插件 ctx 会 shadow 到全局）
 * @param {object} account
 * @param {object} config
 * @param {string} fallbackPersona
 * @param {(msg: string) => void} log
 * @returns {{ installed: boolean, reason?: string, disposers: Array<() => void> }}
 */
export function installPersona(agentCtx, account, config, fallbackPersona, log) {
  const svc = (() => {
    try {
      return agentCtx.get('systemPrompt') ?? agentCtx.systemPrompt ?? null;
    } catch {
      return null;
    }
  })();

  if (!svc) {
    log('[persona] ⚠️ 拿不到 systemPrompt 服务，人设没装上（模型会用 DSH 默认编程助手人设）');
    return { installed: false, reason: 'service-unavailable', disposers: [] };
  }

  const text = personaTextFor(account, config, fallbackPersona);
  if (!text) {
    return { installed: false, reason: 'empty-persona', disposers: [] };
  }

  const disposers = [];

  try {
    const dispose = svc.section({
      name: PERSONA_SECTION,
      order: PERSONA_ORDER,
      text,
      // complete: true ⇒ 这段成为**唯一**的 prompt section，
      // 把「You are a coding agent…」那类全局 section 全顶掉
      complete: true,
    });
    if (typeof dispose === 'function') disposers.push(dispose);
    log(`[persona] 已注入人设（${text.length} 字符，complete=唯一 section）`);
  } catch (e) {
    log(`[persona] ⚠️ 注入人设失败：${e?.message ?? e}`);
    return { installed: false, reason: String(e?.message ?? e), disposers };
  }

  // 顺手关掉 runtime context（工作目录 / 沙箱策略）—— 对 QQ 聊天是纯噪音，
  // 还会诱导模型去聊文件路径。
  try {
    if (typeof svc.suppressRuntimeContext === 'function') {
      const d = svc.suppressRuntimeContext();
      if (typeof d === 'function') disposers.push(d);
      log('[persona] 已抑制 runtime context');
    }
  } catch (e) {
    log(`[persona] 抑制 runtime context 失败（不影响人设）：${e?.message ?? e}`);
  }

  return { installed: true, disposers };
}
