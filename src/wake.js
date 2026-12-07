// 唤醒判定：纯代码，短路返回。LLM 没有决定权（001 机制 3）。
//
// ⚠️ 2026-11-25 改签名：从「读全局 `cfg.wake` 段」改成「读**三层合并后的扁平配置**」
// （002 Task 4.1）。依据是 `effective(sessionId).values` —— 一个含 24 个字段的扁平对象。
//
// 为什么必须改：会话级配置如果不作用到判定上，用户改了 `probability` 却没反应，
// 整个 002 就白做了。这次改动让「改完下一条消息就按新值判定」成立。
//
// 判定顺序（命中即返回，从「最确定被叫到」到「最可能误伤」）：
//   1. 私聊               恒唤醒（不需要任何开关）
//   2. @ / 引用自己       受 atMention 控制
//   3. 消息里出现名字      受 nameMention 控制
//   4. 指定成员发言        受 speakerIds 控制
//   5. 被提问（带问号）    受 question 控制
//   ── 以上都算「被明确叫到」，潜水模式下也生效 ──
//   6. 潜水模式            mode=diving 时不主动搭话，到此为止
//   7. 任意消息            anyMessage
//   8. 关键词              过了骰子才回，没中就继续往下
//   9. 概率                普通消息
//   10. null              不唤醒
//
// 2026-12-07 补上的：
//   - `poke`：transport 现在也处理 `notice`（只认 notify/poke）。
//     **默认关闭** —— 一拍就回在群里太吵，要显式打开。
//   - `infinite` / `sleepMs`：潜水可以有期限，到点自动醒。
//     `infinite=true`（默认）仍是「潜到永远」，行为不变。

/**
 * @param {object} msg   { scope, atSelf, quoteSelf, text, senderId, targetId }
 * @param {object} eff   三层合并后的配置（effective().values），含全部会话级字段
 * @param {object} state  会话运行态（同一会话共享），需要 `lastSpokeAt`
 * @param {{ botName?: string }} [opts]  机器人自己的昵称（判 nameMention 用）
 * @returns {string|null} 唤醒原因；null = 不唤醒
 */
export function evaluateWake(msg, eff, state, opts = {}) {
  const cfg = eff ?? {};
  const botName = String(opts.botName ?? '').trim();

  // ① 私聊恒唤醒
  if (msg.scope === 'private') return 'private';

  // ①½ 被拍一拍
  //
  // `poke` **必须显式打开**（=== true）才生效，和 atMention（默认开）不一样。
  // 理由：拍一拍在群里太常见，默认响应会变很吵；而且这是 2026-12-07 新增的行为，
  // 老配置没这个字段，默认沉默才不会突然改变群里的观感。
  //
  // 位置在 @ 之前：拍一拍也是「明确在叫我」，不该被后面的概率/冷却挡。
  if (msg.pokeSelf === true && cfg.poke === true) return 'poke';

  // ② @ / 引用自己
  if ((msg.atSelf || msg.quoteSelf) && cfg.atMention !== false) return 'atMention';

  // ③ 消息里出现它的名字
  //    只在 botName 非空时判，否则每次都要扫一遍文本却没意义
  if (cfg.nameMention !== false && botName && String(msg.text ?? '').includes(botName)) {
    return 'nameMention';
  }

  // ④ 指定成员发言必唤醒
  if (Array.isArray(cfg.speakerIds) && cfg.speakerIds.length) {
    if (cfg.speakerIds.includes(String(msg.senderId))) return 'speaker';
  }

  // ⑤ 被提问（带问号）
  //
  // ⚠️ 2026-11-26 改成概率（原来是个 boolean 开关，一开就 100% 接话）。
  //    主人：「概率里面应当有这两个的概率，独立于普通消息」。
  //    现在 `questionProbability` 是**独立于**普通消息概率的骰子。
  //    没中不直接返回 null —— 和关键词一样**继续往下判**，
  //    否则「提问概率没中」会把普通消息的概率也吃掉。
  const qProb = Number(cfg.questionProbability ?? 0);
  if (qProb > 0 && /[?？]/.test(String(msg.text ?? ''))) {
    if (Math.random() < qProb) return 'question';
  }

  // ⑥ 潜水模式：上面的「明确叫到」都能叫醒，但**不主动搭话**
  //    ⚠️ 默认是 active（见 session-config.js 的说明），所以不配的用户行为不变。
  //
  // 2026-12-07 加上「临时潜水」：
  //   infinite !== false（默认）⇒ 潜到永远，与以前完全一致；
  //   infinite === false ⇒ 潜水 sleepMs 之后自动醒（回到 active 继续往下判）。
  //
  // ⚠️ `divingSince` 是**惰性写入**的（第一次判到 diving 时记下），所以这里会改 state。
  //    state 本来就是「会话运行态」，允许改；为了让这个函数好测，`now` 走 opts.now。
  if (cfg.mode === 'diving') {
    const infinite = cfg.infinite !== false;
    if (infinite) return null;

    const sleepMs = Math.max(0, Number(cfg.sleepMs) || 0);
    // 没设期限（0）⇒ 当成无限期，别让「有限但没填时长」变成「立刻醒」
    if (sleepMs <= 0) return null;

    const now = Number.isFinite(Number(opts.now)) ? Number(opts.now) : Date.now();
    const since = Number(state?.divingSince) || 0;
    if (!since) {
      // 第一次判到：从这一刻开始计时
      if (state) state.divingSince = now;
      return null;
    }
    if (now - since < sleepMs) return null;
    // 睡满了 ⇒ 清掉标记，按 active 继续往下判（本轮就当醒了）
    if (state) state.divingSince = 0;
  }

  // ⑦ 任何消息都随机接话（原来叫 anyMessage 开关，2026-11-26 改成概率）
  //
  //    位置故意留在**冷却检查之前**：拉满 100% 时等于原来的「活跃模式」——
  //    任何消息都接，不受冷却限制。没中则继续往下走冷却与普通概率。
  const anyProb = Number(cfg.anyMessageProbability ?? 0);
  if (anyProb > 0 && Math.random() < anyProb) return 'anyMessage';

  // ⑧ 关键词：命中后再掷一次骰子
  //    没中**继续往下判**，不能把普通消息的概率也吃掉
  const kw = Array.isArray(cfg.keywords) ? cfg.keywords : [];
  if (kw.length) {
    const hit = kw.find((k) => k && String(msg.text ?? '').includes(k));
    if (hit) {
      if (Math.random() < (cfg.keywordProbability ?? 0)) return `keyword:${hit}`;
    }
  }

  // ⑨ 冷却：刚说过话就不再按概率搭腔
  //    （@ / 点名 在上面已经返回了，不受冷却影响）
  const last = state?.lastSpokeAt ?? 0;
  const cooldown = Number(cfg.cooldownMs ?? 0);
  if (cooldown > 0 && Date.now() - last < cooldown) return null;

  // ⑩ 概率
  if (Math.random() < (cfg.probability ?? 0)) return 'probability';

  return null;
}
