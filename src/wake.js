// 唤醒判定：纯代码，短路返回。LLM 没有决定权（001 机制 3）。
//
// 判定顺序（命中即返回）：
//   1. 私聊          恒唤醒
//   2. 被 @ / 被引用  必回
//   3. 关键词         过了骰子才回，没中继续往下
//   4. 概率           普通消息
//   5. null          不唤醒

/** 私聊恒定唤醒 */
export function evaluateWake(msg, cfg, state) {
  if (msg.scope === 'private') return 'private';

  if (msg.atSelf || msg.quoteSelf) return 'atMention';

  const kw = cfg.wake?.keywords ?? [];
  if (kw.length) {
    const hit = kw.find((k) => k && msg.text.includes(k));
    if (hit) {
      // 命中关键词后再掷一次 —— 没中就继续往下判，不能把普通消息的概率也吃掉
      if (Math.random() < (cfg.wake?.keywordProbability ?? 0)) return `keyword:${hit}`;
    }
  }

  // 冷却：刚说过话就不再按概率搭腔（@ 例外，上面已经返回了）
  const last = state.lastSpokeAt ?? 0;
  if (cfg.wake?.cooldownMs > 0 && Date.now() - last < cfg.wake.cooldownMs) return null;

  if (Math.random() < (cfg.wake?.probability ?? 0)) return 'probability';

  return null;
}

/** 白名单：只接管明确允许的群（安全默认） */
export function isAllowed(msg, cfg) {
  if (msg.scope === 'private') {
    const allow = cfg.runtime?.groupAllow ?? [];
    // 私聊先不做白名单（P0），但主人 QQ 始终允许
    return msg.senderId === String(cfg.runtime?.ownerQQ ?? '') || allow.includes(msg.targetId) || true;
  }
  const allow = cfg.runtime?.groupAllow ?? [];
  if (allow.length === 0) return false; // 留空 = 一个群都不接管
  return allow.includes(String(msg.targetId));
}

/** 会话 key：group:群号 / private:QQ号 */
export function sessionKey(msg) {
  return `${msg.scope}:${msg.targetId}`;
}
