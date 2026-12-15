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

/**
 * 可见层内容：屏幕上显示的东西。
 *
 * 格式契约（2026-11-24 定稿）：
 * - **私聊**：只显示原文（`啊啊啊啊`），不要任何前缀
 * - **群聊**：自上次触发以来的**全部新消息**，最后一条用**空行**与历史分隔
 *   ```
 *   张三(123): 你好
 *   李四(456): 在吗
 *
 *   王五(789)：这次的消息
 *   ```
 *
 * 为什么用空行而不是加粗：DSH 的 user message **不渲染 Markdown**，
 * `**...**` 会显示成字面量星号。空行是唯一不依赖渲染的分隔手段。
 *
 * @param {object} msg        当前消息
 * @param {Array} increment   「上次触发之后 → 现在」的消息，最后一条是当前这条
 * @param {number} maxLines   最多显示几行（超出只保留最新的）
 */
/**
 * 可见层内容：屏幕上显示的东西，也是模型唯一能看到的「聊天记录」。
 *
 * ## 2026-12-09 补的两件事（主人反馈 @ 和名字干扰）
 *
 * ### ① 被引用的原话要带上
 *
 * 之前 `toInbound` 对引用段只记 `quoteSelf=true`，**原话丢掉了**。于是：
 *
 *     乌角鲨邀请您加入大群(505456846)：@3599604450 我听过了，非常乐
 *
 * 模型不知道「我听过了」是在接哪一句，硬接出一句「乐完了记得去睡」。
 * 现在会多一行 `↩ 被引用：张三(123): 原话`。
 *
 * ### ② `@数字` 补上名字
 *
 * QQ 的 at 段只有号码（SnowLuma 的 `toSegment` 只输出 `{ qq }`），
 * 模型看到 `@3599604450` 并不知道是谁。如果这个名字在我们近期记录里出现过，
 * 就渲染成 `@名字(3599604450)`。
 *
 * @param {object} msg
 * @param {Array} increment
 * @param {number} maxLines
 * @param {object} [extra]
 * @param {{senderName?: string, senderId?: string, text?: string} | null} [extra.quote] 被引用的原话
 * @param {Record<string, string>} [extra.nameOf]  QQ号 → 昵称（补 @ 用）
 */
export function buildVisibleMessage(msg, increment = [], maxLines = 10, extra = {}) {
  // 拍一拍（notice，不是消息）：没有 text，得给它一句人能看懂的描述。
  //
  // ⚠️ 这句**只在可见层**出现，不进「增量」—— 否则两个人连拍会让复读判定
  //    以为群友在刷同一句，然后真的把这句话发出去（见 toInboundNotice 的注释）。
  if (msg.notice === true) {
    const who = msg.senderName || msg.senderId || '有人';
    return msg.pokeSelf === true ? `（${who} 拍了拍你）` : `（${who} 拍了别人）`;
  }

  // 私聊：干净原文
  if (msg.scope === 'private') return msg.text;

  const who = msg.senderName || msg.senderId;

  // increment 的最后一条就是当前消息 —— 它单独成段，前面用普通行
  const prior = increment.length > 0 ? increment.slice(0, -1) : [];
  const shown = prior.slice(-Math.max(1, maxLines - 1));

  // 引用原文：贴在当前消息**上面**，紧挨着，模型一眼能对上
  const q = extra?.quote;
  const quoteLine =
    q && q.text
      ? `↩ 被引用 ${q.senderName || q.senderId || '某人'}(${q.senderId || '?'}): ${String(q.text).slice(0, 80)}`
      : '';

  // @ 补名字：号码 → 昵称。查不到就保持 `@号码`（不能凭空编）
  const nameOf = extra?.nameOf && typeof extra.nameOf === 'object' ? extra.nameOf : {};
  const withAtNames = (text) =>
    String(text ?? '').replace(/@(\d{3,})/g, (all, qq) => {
      const n = nameOf[qq];
      return n ? `@${n}(${qq})` : all;
    });

  const history = shown.map((m) => `${m.name || m.id}(${m.id}): ${withAtNames(m.text)}`);
  // 空文本时给一句话，别渲染成「名字(号)：」后面空着（模型会当成没说完）
  const shownText = String(msg.text ?? '').trim();
  // 只 @ 不说话时，用「你被圈了」这种口语说明（2026-12-09 主人指定）——
  // 比「@了你，没写别的」更像群里会发生的事，也不容易被模型当成真的说了什么。
  const textForModel =
    shownText ||
    (msg.atSelf === true ? '（你被圈了，没说别的）' : '（引用了你，但没写文字）');
  const current = `${who}(${msg.senderId})：${withAtNames(textForModel)}`;

  const lines = [...history];
  if (quoteLine) lines.push(quoteLine);
  if (!lines.length) return current;
  return `${lines.join('\n')}\n\n${current}`;
}

/**
 * 隐藏层内容：给模型的**提示词**（屏幕不该看到）。
 *
 * 注意分工：
 * - 可见层 = 对方说了什么（人看的）
 * - 隐藏层 = 告诉模型该怎么做（只有模型看）
 */
/**
 * 隐藏层里的「你是谁」提醒 —— 贴着这条消息再说一遍。
 *
 * 人设里已经写了完整版（`persona.js` 的 `selfIdentityBlock`），
 * 但那在 system prompt 里、离对话很远；实测把这条放在**消息旁边**
 * 效果更直接 —— 尤其是「哪几行是自己说的」这种需要就近对照的信息。
 *
 * @param {object} account
 * @returns {string} 拿不到 QQ 号时返回空串（不注入噪音）
 */
export function buildSelfNote(account) {
  const qq = String(account?.qq ?? '').trim();
  if (!qq) return '';
  return `（上面记录里，括号中是「${qq}」的那些行都是**你自己**说过的话，不是别人。）`;
}

export function buildPromptHint(msg, reason) {
  const r = String(reason ?? '');
  // 每一条都带上「不要分析」—— 2026-12-08 实测：不写这句，模型会把群聊记录
  // 当成要分析的素材，回「看起来他是……意思是……」，主人看到直接崩溃。
  // 2026-12-15：模型在零工具下看到 skill 目录后，会把 DSML 工具调用模板当普通文字吐出来。
  // 每一档提示都带上「只能用本轮工具列表里的工具 / 禁止输出工具调用模板」。
  const NO_ANALYZE =
    '不要分析、不要解读别人说的话，只说你自己的那一句。' +
    '如果本轮工具列表里有 web_search / web_fetch，可以联网搜索或读网页；' +
    '只能用本轮工具列表里明确提供的工具；历史里调用过工具不代表本轮还有；' +
    '没有就直说做不到，禁止输出 DSML 等工具调用模板。';
  if (r === 'atMention') {
    return `（有人 @ 了你。直接说话，不要解释、别写小作文；对方只是 @ 你、没写内容时，回一句很短的回应就行。${NO_ANALYZE}）`;
  }
  if (r === 'private') return `（私聊消息。直接说话，不要解释。${NO_ANALYZE}）`;
  if (r === 'poke') return `（有人拍了拍你。${NO_ANALYZE}）`;
  if (r.startsWith('keyword:')) return `（提到了「${r.slice(8)}」。想接就接。${NO_ANALYZE}）`;
  return `（群里在聊。想接一句就接，不想接就只回一个「嗯」。${NO_ANALYZE}）`;
}
