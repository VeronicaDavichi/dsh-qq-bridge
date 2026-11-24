// 双层隐藏上下文（001 机制 1）。
//
// 做法：先 append 一条空 content 的 user，再立刻 replace 成真实记录。
// 依据 dsh-session/surface.ts：
//   "Append-origin events are that transcript's durable source material;
//    replacement copies stay model-only."
// ⇒ 屏幕侧保留 append 的空版本，模型侧看到 replace 后的记录。
//
// 两条**必须成对**：只 append 空不 replace，会给模型留下一条空消息（探针实测）。
//
// ⚠️ 致命约束（踩过）：**session 的 `system/message` 必须是第一个 surface 事件**。
// 在第一个 turn 之前注入 `user/message` 会让 session 变成「corrupt」，
// 之后连恢复都失败（`SessionFormatError: system/message requires a protected
// first surface head`）。
//
// 所以注入前必须确认 session 已经有 system/message —— 也就是至少跑过一轮。
// 第一轮用单层（记录和触发合一），之后才用双层。

/**
 * session 是否已经有受保护的 system 头（即至少开始过一个 turn）。
 * @param {{snapshotEvents?: Function}} session
 */
export function hasSystemHead(session) {
  try {
    if (typeof session.snapshotEvents !== 'function') return false;
    return session.snapshotEvents().some((e) => e?.type === 'system/message');
  } catch {
    return false;
  }
}

/**
 * @param {{append: Function}} session  DSH Session（或测试用 mock）
 * @param {string} text                 模型要「看到」的上下文
 */
export function injectHiddenContext(session, text) {
  if (!text) return;
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const placeholder = session.append(
    'user/message',
    {
      id: `qq-hidden-${stamp}`,
      role: 'user',
      source: { kind: 'user' },
      content: [],
    },
    { surfaceOp: 'append' },
  );

  session.append(
    'user/message',
    {
      id: `qq-hidden-${stamp}-real`,
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text }],
    },
    {
      surfaceOp: { op: 'replace', startSeq: placeholder.seq, endSeq: placeholder.seq },
      sourceEventSeqs: [placeholder.seq],
    },
  );
}

/** 隐藏层内容：这次要模型「看到」的聊天记录 */
export function buildHiddenContext(msg) {
  const who = msg.senderName || msg.senderId;
  return `【群聊记录】${who}：${msg.text}`;
}

/** 可见层内容：屏幕上能看到的触发句（短） */
export function buildTrigger(msg, reason) {
  if (reason === 'atMention') return '（有人 @ 了你。直接说话，不要解释。）';
  if (reason === 'private') return '（私聊消息。直接说话。）';
  if (reason.startsWith('keyword:')) return `（提到了「${reason.slice(8)}」。想接就接。）`;
  return '（群里在聊。想接一句就接，不想接就只回一个「嗯」。）';
}
