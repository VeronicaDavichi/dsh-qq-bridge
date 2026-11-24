// 什么时候该用「引用回复」（2026-11-24）。
//
// 姐姐定的规矩：
//   ① 群聊里**明确在跟它说话**（@ 它 / 引用它）→ 引用，让人看清在回谁
//   ② 群聊里**突然插话聊大家在聊的东西** → 不引用，那是参与话题不是回复某人
//   ③ 私聊 → 不引用（一对一的，引用是多余的）
//   ④ 复读 → 不引用（跟风复读就该干巴巴甩一句）
//   ⑤ 表情包 → 不引用（P1 的表情系统也走这条）
//
// 判断依据是**唤醒原因**，不是「有没有 messageId」：
//   atMention   → 明确找它   → 引用
//   keyword:*   → 参与话题   → 不引用
//   probability → 随机插话   → 不引用
//   private     → 私聊       → 不引用

/**
 * 哪些唤醒原因算「明确在跟它说话」。
 *
 * 以后加新的触发源（名字唤醒 nameMention / 拍一拍 poke）时，
 * 要在这里显式决定它算不算「对着它说」。
 */
const DIRECT_ADDRESS_REASONS = new Set(['atMention']);

/**
 * @param {object} opts
 * @param {'group'|'private'} opts.scope
 * @param {string} opts.reason            evaluateWake 的返回值
 * @param {boolean} opts.isRepeat         是否判定为复读（复读不引用）
 * @param {string} [opts.messageId]       触发消息的 message_id
 * @param {'mention'|'always'|'never'} [opts.mode='mention']
 * @returns {{ quote: boolean, why: string }}
 */
export function shouldQuoteReply({ scope, reason, isRepeat, messageId, mode = 'mention' }) {
  if (mode === 'never') return { quote: false, why: 'mode=never' };
  if (scope !== 'group') return { quote: false, why: 'non-group' };
  if (isRepeat) return { quote: false, why: 'repeat' };
  if (!messageId) return { quote: false, why: 'no-message-id' };

  if (mode === 'always') return { quote: true, why: 'mode=always' };

  // mode === 'mention'（默认）：只有明确在跟它说话才引用
  if (DIRECT_ADDRESS_REASONS.has(reason)) return { quote: true, why: `direct:${reason}` };
  return { quote: false, why: `interject:${reason}` };
}

/** 这个唤醒原因是不是「明确在跟它说话」 */
export function isDirectAddress(reason) {
  return DIRECT_ADDRESS_REASONS.has(reason);
}
