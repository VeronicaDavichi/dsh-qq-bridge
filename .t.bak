// 薄 Transport 接口 + SnowLuma 实现（006 的 P0：业务代码不直接碰连接层）。
//
// ⚠️ SnowLuma 给 HTTP 和 WS **各发一个不同的 token**：
// - httpToken → POST /send_group_msg 等（发消息）
// - wsToken   → 连 :3001 的 WebSocket 握手（收消息）
// 早期版本靠 homeDir 扫 config/onebot_*.json 自动发现 wsToken，
// 但那个设计极易误解（填错目录就静默失败）。已改成显式配置。
import fs from 'node:fs';
import { normalizeHistoryItem } from '../recap.js';
import path from 'node:path';

/**
 * @typedef {object} InboundMessage
 * @property {'group'|'private'} scope
 * @property {string} targetId     群号或 QQ 号
 * @property {string} senderId     发送者 QQ
 * @property {string} senderName
 * @property {string} text
 * @property {string} messageId
 * @property {boolean} atSelf      消息里是否 @ 了机器人
 * @property {boolean} quoteSelf   是否引用了机器人的消息
 * @property {number} time
 */

/**
 * **只读** OneBot 动作白名单 —— `dryRun` 下只放行这些。
 *
 * ## 为什么是白名单，而不是「发送动作黑名单」
 *
 * 2026-12-01 真事故：演练模式（`dryRun=true`）下机器人真的往群里发了 `🦟🦟🦟`。
 * 根因是「每个发送出口自己判 dryRun」，而发送出口有四个、只在两个上判了。
 *
 * 当天的修法是「把漏的那两个补上」—— 那仍然靠人记得。
 * 真正的根治是**在唯一的咽喉上默认拒绝**：
 *   - 黑名单：将来新增 `set_group_ban` 之类忘了加名单 ⇒ 演练时真的禁言了；
 *   - 白名单：将来新增任何动作都**默认被挡** ⇒ 最坏是「演练时少做一件事」，
 *     而不是「演练时真的动了线上」。
 *
 * 宁可演练时功能少一点，也不能让演练变成真操作。
 *
 * ⚠️ 加新动作前先问：它**只读**吗？会改 QQ 上任何状态就**不能**加进来。
 */
export const READ_ONLY_ACTIONS = new Set([
  // 账号 / 连接
  'get_login_info',
  'get_status',
  'get_version_info',
  // 群与成员（纯查询）
  'get_group_info',
  'get_group_list',
  'get_group_member_info',
  'get_group_member_list',
  'get_group_msg_history',
  // 取单条消息：用来还原「被引用的那句原话」（2026-12-09）
  'get_msg',
  'get_friend_list',
  'get_stranger_info',
  // 收藏表情（只查列表，不改收藏）
  'fetch_custom_face',
  'fetch_custom_face_detail',
]);

export class SnowLumaTransport {
  /**
   * @param {object} opts
   * @param {string} opts.wsUrl
   * @param {string} opts.httpUrl
   * @param {string} opts.httpToken   发消息用
   * @param {string} opts.wsToken     收消息用（WS 握手）
   * @param {string} [opts.selfId]    机器人自己的 QQ 号（用于识别 @ 自己）
   */
  constructor(opts, log) {
    this.opts = opts;
    this.log = log;
    this.ws = null;
    this.selfId = String(opts.selfId ?? '');
    this._closed = false;
    this._reconnectDelay = 1000;
    this._reconnectTimer = null;
    this._handlers = new Set();
    this._onStatus = null;
    this._healthTimer = null;
    /** 最近一次 WS 关闭码（0 = 还没关过）。上层用它给人话提示（007 REQ-4）。 */
    this.lastCloseCode = 0;
    // 演练模式：`_call` 里按只读白名单拦截（见 READ_ONLY_ACTIONS 的注释）
    this.dryRun = opts.dryRun === true;
    /** 演练期间被拦下的动作（诊断/测试用，只留最近 50 条） */
    this.blockedActions = [];
  }

  get connected() {
    return this.ws !== null && this.ws.readyState === 1;
  }

  /**
   * 取 WS token。优先用外部注入的异步解析器（Task 4.5：走 ctx.credentials），
   * 否则回落到配置里的明文字段。
   */
  async _wsToken() {
    if (typeof this.opts.getWsToken === 'function') {
      const t = await this.opts.getWsToken();
      return String(t ?? '');
    }
    return String(this.opts.wsToken ?? '');
  }

  /**
   * 取 HTTP token。**每次调用都重新解析**，不缓存 ——
   * 这样改了凭证不必重启就能作用于下一次请求（DSH credentials 的契约）。
   */
  async _httpToken() {
    if (typeof this.opts.getHttpToken === 'function') {
      const t = await this.opts.getHttpToken();
      return String(t ?? '');
    }
    return String(this.opts.httpToken ?? '');
  }

  onMessage(handler) {
    this._handlers.add(handler);
    return () => this._handlers.delete(handler);
  }

  onStatus(handler) {
    this._onStatus = handler;
  }

  _status() {
    this._onStatus?.({ connected: this.connected, reconnectDelay: this._reconnectDelay });
  }

  async connect() {
    this._closed = false;
    await this._connectOnce();
  }

  /**
   * 账号健康检查。
   *
   * ⚠️ 实测的坑（2026-11-24）：OneBot 的 `online` 和 `good` 是两件事。
   * - `online: true` 只表示登录着、能调 HTTP API
   * - `good: false` 表示**收不到任何消息**（QQ 客户端 hook 断了）
   *
   * 而 SnowLuma 的 hook 是**一次性**的：启动时握手失败就不重试，
   * 3000/3001 根本不会起来。所以「进程活着 + online=true」完全可能是坏的。
   *
   * @returns {Promise<{online: boolean, good: boolean} | null>}
   */
  async getStatus() {
    try {
      const r = await this._call('get_status', {});
      const d = r?.data ?? {};
      return { online: d.online === true, good: d.good === true };
    } catch {
      return null;
    }
  }

  /** 启动健康轮询：good=false 时上报，恢复时消除 */
  startHealthMonitor(intervalMs = 60000) {
    if (this._healthTimer) return;
    const check = async () => {
      if (this._closed) return;
      if (!this.connected) return; // 连接本身断了，由 onStatus 处理
      const st = await this.getStatus();
      if (!st) return;
      this._onStatus?.({
        connected: true,
        good: st.good,
        reason: st.good ? 'healthy' : 'account-not-good',
      });
    };
    this._healthTimer = setInterval(check, intervalMs);
    this._healthTimer.unref?.();
  }

  stopHealthMonitor() {
    if (this._healthTimer) {
      clearInterval(this._healthTimer);
      this._healthTimer = null;
    }
  }

  async _connectOnce() {
    if (this._closed) return;

    if (typeof WebSocket === 'undefined') {
      this.log('[transport] 当前 Node 没有全局 WebSocket（需要 >= 22）');
      return;
    }

    const token = await this._wsToken();
    if (!token) {
      // 区分「没配」和「配了但暂时取不到」（凭证服务未就绪时的正常现象）
      if (this.opts.wsConfigured === false) {
        this.log('[transport] ⚠️ 没配 wsToken —— 握手大概率被拒（1006）。wsToken 在 wsServers[].accessToken 里，别和 httpToken 填混。');
      } else {
        // ⚠️ 2026-11-26 修：**配了却取不到时不要去连**。
        // 原来照样 new WebSocket(不带 auth) → SnowLuma 直接 1006 踢掉 →
        // 无限重连，日志里就是「WS 一直握手失败」。
        // 但服务端其实是好的，等 token 能解析出来那一次就连上了。
        // 所以这里直接跳过本轮，排一次重连（退避），不发无意义的握手。
        this.log('[transport] wsToken 暂时取不到（凭证服务可能未就绪），**本轮不发起握手**，等重连重试');
        this._scheduleReconnect();
        return;
      }
    }

    this.log(`[transport] 连接 ${this.opts.wsUrl} …`);
    const ws = new WebSocket(this.opts.wsUrl, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    this.ws = ws;

    ws.addEventListener('open', () => {
      this._reconnectDelay = 1000;
      this.log('[transport] WS 已连接');
      this._status();
    });

    ws.addEventListener('message', (ev) => {
      let payload;
      try {
        payload = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
      } catch {
        return;
      }
      this._dispatch(payload);
    });

    ws.addEventListener('close', (ev) => {
      if (this._closed) return;
      // 记下关闭码：上层上报故障时要靠它给出人话提示（1006 = token 或端口问题）
      this.lastCloseCode = ev?.code ?? 0;
      this.log(`[transport] WS 断开（code=${ev?.code}），${Math.round(this._reconnectDelay / 1000)}s 后重连`);
      this._status();
      this._scheduleReconnect();
    });

    ws.addEventListener('error', () => {
      // close 会跟着来，这里只记一笔
      this.log('[transport] WS error');
    });
  }

  _scheduleReconnect() {
    if (this._reconnectTimer) return;
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this._connectOnce().catch((e) => this.log(`[transport] 重连失败：${e?.message ?? e}`));
    }, this._reconnectDelay);
    this._reconnectTimer.unref?.();
    this._reconnectDelay = Math.min(this._reconnectDelay * 2, 30000);
  }

  async disconnect() {
    this._closed = true;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    this.ws = null;
    this._status();
  }

  // ── 发送 ────────────────────────────────────────────────

  /**
   * 分发一条 WS payload（2026-12-07 从监听器里提出来，为了让测试能直接喂数据）。
   *
   * 为什么抽出来：原来这段内联在 `ws.addEventListener('message')` 里，
   * 而 Node 没有内置的 WebSocket **服务端** —— 想测「notice 能不能走到 handler」
   * 就得自己手搓 WS 握手，太脆。抽成方法后可以直接喂 JSON，测的是同一段代码。
   *
   * @param {object} payload 已解析的 OneBot v11 事件
   */
  _dispatch(payload) {
    // `notice` 单独一路（目前只关心拍一拍）。
    //
    // 为什么不能混进 message 分支：notice 没有 `message` 数组、没有文本，
    // 走 `toInbound` 会到 `if (!targetId || !senderId) return null` 被丢掉。
    if (payload?.post_type === 'notice') {
      const n = toInboundNotice(payload, this.selfId);
      if (!n) return;
      for (const h of this._handlers) {
        try {
          h(n);
        } catch (e) {
          this.log(`[transport] notice 处理异常：${e?.message ?? e}`);
        }
      }
      return;
    }

    if (payload?.post_type !== 'message') return;
    if (!this.selfId && payload.self_id) this.selfId = String(payload.self_id);

    const msg = toInbound(payload, this.selfId);
    if (!msg) return;
    for (const h of this._handlers) {
      try {
        h(msg);
      } catch (e) {
        this.log(`[transport] 消息处理异常：${e?.message ?? e}`);
      }
    }
  }

  async _call(action, params, timeoutMs = 10000) {
    // ⚠️ **演练模式的唯一闸门**。
    //
    // 放在 `_call` 而不是各个 `sendXxx` 里，是因为 `_call` 是**所有** OneBot
    // 动作的唯一出口 —— 谁都绕不过去。这样即使将来有人加了第五个发送出口、
    // 完全没判 dryRun，也发不出去。
    if (this.dryRun && !READ_ONLY_ACTIONS.has(action)) {
      this.blockedActions.push({ action, at: Date.now() });
      if (this.blockedActions.length > 50) this.blockedActions.shift();
      this.log(`[dryRun] ⛔ 已拦截 OneBot 动作 ${action}（演练模式只放行只读动作）`);
      // **返回成功而不是抛错**：dryRun 的语义是「走完整个流程但不动真格」，
      // 抛错会把调用方流程打断，演练就变成「半路崩」。
      return { status: 'ok', retcode: 0, data: { dryRun: true, blocked: action } };
    }

    const url = `${this.opts.httpUrl.replace(/\/+$/, '')}/${action}`;
    const headers = { 'content-type': 'application/json' };
    // 每次调用重新取 token（credentials 契约：不跨操作缓存）
    const token = await this._httpToken();
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(params),
      // 默认 10s；「拉历史」这类可选的旁路操作会传更小的值（它慢不起）
      signal: AbortSignal.timeout(Math.max(200, Number(timeoutMs) || 10000)),
    });
    if (!res.ok) throw new Error(`${action} HTTP ${res.status}`);
    const json = await res.json();
    if (json?.status === 'failed' || json?.retcode) {
      throw new Error(`${action} 失败：${json?.message ?? json?.wording ?? JSON.stringify(json)}`);
    }
    return json;
  }

  /** @param {'group'|'private'} scope */
  /**
   * 发文本。
   *
   * @param {'group'|'private'} scope
   * @param {string|number} targetId
   * @param {string} text
   * @param {object} [opts]
   * @param {string|number} [opts.replyTo]  要引用的 message_id（OneBot v11）。
   *   **只有群聊支持**：私聊引用没有意义，而且部分客户端渲染成奇怪的块。
   *   传了但 scope 是 private ⇒ 自动忽略，不报错。
   */
  async sendText(scope, targetId, text, opts = {}) {
    const action = scope === 'group' ? 'send_group_msg' : 'send_private_msg';
    /** @type {Array<object>} */
    const segments = [];
    const replyTo = opts.replyTo == null ? '' : String(opts.replyTo).trim();
    if (replyTo && scope === 'group') {
      segments.push({ type: 'reply', data: { id: replyTo } });
    }
    segments.push({ type: 'text', data: { text } });

    const params = scope === 'group'
      ? { group_id: Number(targetId), message: segments }
      : { user_id: Number(targetId), message: segments };
    return this._call(action, params);
  }

  /**
   * 发一张图片（表情包 / 001 Task 2.8）。
   *
   * OneBot v11 的写法是 `message` 里放一个 `{type:'image', data:{file: url}}` 段。
   * **只接受 http(s) 地址** —— `file://` 和本地路径发不出去（OneBot 侧读不到），
   * 所以在调用方就用 `pickStickerForCategory` 把它们过滤掉了。
   *
   * @param {'group'|'private'} scope
   * @param {string|number} targetId
   * @param {string} url  图片地址（http/https）
   * @param {object} [opts]
   * @param {string} [opts.summary] 图片外显文字（QQ 在图片下方显示的小字，可不传）
   * @param {string|number} [opts.replyTo] 只对群聊有效
   */
  async sendImage(scope, targetId, url, opts = {}) {
    const u = String(url ?? '').trim();
    if (!/^https?:\/\//i.test(u)) throw new Error(`sendImage 只接受 http(s) 地址，收到「${u.slice(0, 40)}」`);

    const action = scope === 'group' ? 'send_group_msg' : 'send_private_msg';
    /** @type {Array<object>} */
    const segments = [];
    const replyTo = opts.replyTo == null ? '' : String(opts.replyTo).trim();
    if (replyTo && scope === 'group') segments.push({ type: 'reply', data: { id: replyTo } });

    const data = { file: u };
    const summary = String(opts.summary ?? '').trim();
    if (summary) data.summary = summary.slice(0, 30);
    segments.push({ type: 'image', data });

    const params = scope === 'group'
      ? { group_id: Number(targetId), message: segments }
      : { user_id: Number(targetId), message: segments };
    return this._call(action, params);
  }

  /**
   * 拿群信息（用于会话标题「群名（群号）」）。
   * 失败返回 null，调用方退回「群 <群号>」。
   */
  async getGroupInfo(groupId) {
    try {
      const r = await this._call('get_group_info', { group_id: Number(groupId) });
      return { name: String(r?.data?.group_name ?? ''), id: String(groupId) };
    } catch {
      return null;
    }
  }

  /** 拿登录账号信息（用于 Workspace / 账号名）。 */
  async getLoginInfo() {
    try {
      const r = await this._call('get_login_info', {});
      return { qq: String(r?.data?.user_id ?? ''), name: String(r?.data?.nickname ?? '') };
    } catch {
      return null;
    }
  }

  /**
   * 拿群历史消息（012 Phase 2）。
   *
   * ⚠️ 三个实测坑（见 specs/012-group-vibe-recap/notes.md 0.1）：
   *   ① 返回是 `data.messages[]` —— **对象里的数组**，不是 `data` 直接是数组
   *   ② `count` 上限 **200**（传 500 也只给 200）
   *   ③ **群不存在 / 没消息时不报错**，返回 `retcode:0 + 空数组`
   *      ⇒ 不能靠 catch 判失败，调用方要自己判 `length`
   *
   * 这是**可选的旁路操作**：慢不起，所以超时 2000ms 且**永不抛**。
   * 拿不到就返回 `[]`，让上层静默跳过回顾（008 的降级原则）。
   *
   * @param {string|number} groupId
   * @param {object} [opts]
   * @param {number} [opts.count=50]      最多要几条（会被夹到 1..200）
   * @param {number} [opts.timeoutMs=2000]
   * @returns {Promise<Array<{time:number, userId:string, name:string, text:string}>>}
   *   已归一化（time 毫秒、name 优先群名片），时间升序
   */
  /**
   * 取单条消息（用来还原「被引用的原话」）。
   *
   * ## 为什么需要（2026-12-09 真事）
   *
   * 主人引用机器人上一条消息，写「@xxx 我听过了，非常乐」。
   * `toInbound` 对引用段只记了 `quoteSelf = true`，**原话没保存** ——
   * 于是模型只知道「有人在回我」，不知道回的是哪一句，
   * 硬接出一句「乐完了记得去睡。」（上下文里根本没有「睡」这个线索）。
   *
   * ⚠️ 永不抛错：拿不到就返回 null，调用方按「引用内容未知」处理。
   *   为了还原一句上下文而让整轮聊天挂掉是不划算的。
   *
   * @param {string|number} messageId
   * @param {{timeoutMs?: number}} [opts]
   * @returns {Promise<{senderId: string, senderName: string, text: string} | null>}
   */
  async getMsg(messageId, opts = {}) {
    const id = String(messageId ?? '').trim();
    // QQ 的消息 id 可以为负 —— 只校验「像整数」，不能要求 > 0
    if (!id || !/^-?\d+$/.test(id)) return null;

    try {
      const r = await this._call('get_msg', { message_id: Number(id) }, opts.timeoutMs ?? 3000);
      const d = r?.data;
      if (!d || typeof d !== 'object') return null;

      const senderId = String(d.sender?.user_id ?? d.user_id ?? '');
      const senderName = String(d.sender?.card || d.sender?.nickname || '');

      // 正文：message 可能是段数组，也可能直接是字符串（不同实现）
      let text = '';
      if (typeof d.message === 'string') {
        text = d.message;
      } else if (Array.isArray(d.message)) {
        for (const seg of d.message) {
          if (seg?.type === 'text') text += seg.data?.text ?? '';
          else if (seg?.type === 'at') text += `@${seg.data?.qq} `;
          else if (seg?.type === 'face') text += '[表情]';
          else if (seg?.type === 'image') text += '[图片]';
        }
      } else if (typeof d.raw_message === 'string') {
        text = d.raw_message;
      }

      text = String(text ?? '').trim();
      if (!text) return null;
      return { senderId, senderName, text };
    } catch (e) {
      // 超时 / 消息不在存储里 / 权限 —— 都只记一条，不影响这一轮
      this.log(`[transport] 取被引用消息失败（按未知处理）：${String(e?.message ?? e).slice(0, 100)}`);
      return null;
    }
  }

  async getGroupHistory(groupId, opts = {}) {
    const gid = String(groupId ?? '').trim();
    if (!gid) return [];
    // ⚠️ 不能用 `Number(opts.count) || 50`：`0` 是 falsy，会被当成「没传」变 50。
    //    显式判 undefined/null/NaN，再把 0 夹到下限 1。
    const rawCount = opts.count;
    const n = rawCount === undefined || rawCount === null ? NaN : Number(rawCount);
    const count = Math.min(200, Math.max(1, Number.isFinite(n) ? Math.trunc(n) : 50));

    try {
      const r = await this._call('get_group_msg_history', { group_id: Number(gid), count }, opts.timeoutMs ?? 2000);
      const list = r?.data?.messages;
      if (!Array.isArray(list)) {
        // 形状不对（可能是别的实现）—— 说清楚，别静默当成「没消息」
        this.log(`[transport] 拉历史：返回里没有 data.messages 数组（拿到 ${typeof list}）`);
        return [];
      }
      const out = [];
      for (const raw of list) {
        const it = normalizeHistoryItem(raw);
        if (it) out.push(it);
      }
      return out;
    } catch (e) {
      // 超时 / 401 / 网络 —— 都只记一条，不抛
      this.log(`[transport] 拉历史失败（跳过回顾）：${String(e?.message ?? e).slice(0, 120)}`);
      return [];
    }
  }

  /**
   * 拿私聊对方的昵称（只为了给会话起标题）。
   *
   * ⚠️ **只取 nickname，其余一概不碰**。
   * 实测 `get_stranger_info` 会返回手机号、邮箱、生日、城市、学校等一堆隐私字段 ——
   * 这里显式地只挑昵称，既不返回给调用方，也不写进任何日志。
   * 插件不需要知道这些，多拿一个字段就是多一份泄露面。
   *
   * @param {string|number} userId
   * @returns {Promise<{qq: string, name: string} | null>}
   */
  async getStrangerInfo(userId) {
    try {
      const r = await this._call('get_stranger_info', { user_id: Number(userId) });
      const d = r?.data ?? {};
      // 备注优先：主人在 QQ 里给好友起的备注通常比原始昵称更有辨识度
      const name = String(d.remark ?? '').trim() || String(d.nickname ?? '').trim();
      return { qq: String(d.user_id ?? userId), name };
    } catch {
      return null;
    }
  }

  /**
   * 拉当前账号的**收藏表情**列表（006 Task 1.1）。
   *
   * ## 为什么要有这个方法（而不是让上层直接 `_call`）
   *
   * 006 REQ-1 要求「业务层只通过 Transport 的公开方法访问连接层」。
   * 之前 `src/sticker-adapter.js` 直接调了 `transport._call('fetch_custom_face_detail')` ——
   * 那是**绕过接口**，不只是「多写一行」的问题：
   *   - 换 adapter（比如将来接官方 API）时这处会静默坏掉
   *   - `_call` 是内部实现细节，它的超时/重试策略一改，表情同步就跟着变
   *   - 单测只能靠 mock 私有方法
   *
   * ## 返回 `complete` 的语义（重要）
   *
   * 只有 `complete === true` 时才允许上层「删掉本地已不存在的表情记录」。
   * 拿不全就当拿不全 —— 否则一次网络抖动会把整个本地表情库删光。
   *
   * @param {number} [count=100]
   * @returns {Promise<{ items: Array, complete: boolean, raw: object }>}
   */
  async getCustomFaces(count = 100) {
    // ⚠️ `|| 100` 让 `count=0` 落到 **100**（不是 1）—— 0 是 falsy。
    // 这是老 adapter 的行为，保持不改为的是「改接口不改行为」。
    const n = Math.min(500, Math.max(1, Number(count) || 100));
    const res = await this._call('fetch_custom_face_detail', { count: n });

    if (!res || res.status !== 'ok' || (res.retcode !== 0 && res.retcode !== undefined)) {
      throw new Error(
        `拉表情列表失败：${res?.wording || res?.message || res?.retcode || '未知错误'}`,
      );
    }

    // ⚠️ **data 不是数组时必须抛错，不能返回空数组**。
    // 因为 `complete: items.length < n` 在空数组时为 true ⇒ 上层会认为「拿全了」
    // ⇒ 把本地表情记录**全部删掉**。一次格式异常就清库，这个代价不能接受。
    // （原实现就是这么防的，收进接口时不能把这个校验丢掉 —— 我第一版就丢了。）
    if (!Array.isArray(res.data)) {
      throw new Error('拉表情列表失败：返回的 data 不是数组，已放弃同步（避免清空本地库）');
    }

    const items = res.data;
    // 拿满了（>= 请求数）就说明可能还有更多，不能认为「其他的都已被删」
    return { items, complete: items.length < n, raw: res };
  }
}

/**
 * OneBot v11 消息 → 内部结构。
 * 只提取 P0 需要的：文本、@、引用。
 */
/**
 * OneBot v11 `notice` → 内部结构（2026-12-07，目前只认「拍一拍」）。
 *
 * ## SnowLuma 实际发什么（从它的源码里读出来的）
 *
 * ```js
 * // convertGroupPoke
 * { post_type:'notice', notice_type:'notify', sub_type:'poke',
 *   group_id, user_id, target_id, action, suffix, action_img_url }
 * // convertFriendPoke：同理，但没有 group_id，多一个 sender_id
 * ```
 *
 * ## 为什么 `text` 是空串（这点很重要）
 *
 * 拍一拍**不是消息** —— 让 `text` 留空之后，下游会**自动**跳过它：
 *   - `isRepeatable`：`if (!text) return { ok: false }` ⇒ 不会被跟读；
 *   - `detectGroupEcho`：`if (!raw) return` ⇒ 不进复读计数；
 *   - `buildRecallQuery`：只收有文本的消息 ⇒ 不会拿它去查记忆；
 *   - 表情场景检索：`bigrams('')` 是空 ⇒ 不会触发发图。
 *
 * 如果给它编一句假文本（比如「拍了拍你」），上面四条全都会误判 ——
 * 尤其两个人连拍会让复读判定以为「群友在刷同一句」，然后真的把这句话发出去。
 *
 * @param {object} payload
 * @param {string} selfId
 * @returns {object|null}
 */
export function toInboundNotice(payload, selfId) {
  if (payload?.notice_type !== 'notify' || payload?.sub_type !== 'poke') return null;

  const groupId = String(payload.group_id ?? '').trim();
  const scope = groupId ? 'group' : 'private';
  // 群：targetId = 群号；私聊：targetId = 对方 QQ
  const targetId = scope === 'group' ? groupId : String(payload.user_id ?? payload.sender_id ?? '').trim();
  const senderId = String(payload.user_id ?? payload.sender_id ?? '').trim();
  if (!targetId || !senderId) return null;

  const target = String(payload.target_id ?? '').trim();
  // 拍的是不是「我」。selfId 还没学到时按「不是」处理（宁可漏一次也不误唤醒）
  const pokeSelf = !!selfId && target === String(selfId);

  return {
    scope,
    targetId,
    senderId,
    // notice 里没有昵称/群名片 —— 留空，可见文本用 QQ 号兜底
    senderName: "",
    // ⚠️ 空串，理由见上面的注释
    text: "",
    messageId: "",
    atSelf: false,
    quoteSelf: false,
    images: [],
    // 这几个标记让上层知道「这是 notice 不是消息」
    notice: true,
    pokeSelf,
  };
}

export function toInbound(payload, selfId) {
  const scope = payload.message_type === 'group' ? 'group' : 'private';
  const targetId = scope === 'group' ? String(payload.group_id ?? '') : String(payload.user_id ?? '');
  const senderId = String(payload.user_id ?? '');
  if (!targetId || !senderId) return null;

  const segments = Array.isArray(payload.message) ? payload.message : [];
  let text = '';
  let atSelf = false;
  let quoteSelf = false;
  // 被引用消息的 id —— 只有它才能还原「原话」（2026-12-09）
  let replyToId = '';
  // 图片 URL 单独收集（2026-11-25 修：原来只拼 '[图片]' 占位文字，
  // 图片本体被丢掉，模型只能说「我看不到图」）
  const images = [];
  for (const seg of segments) {
    if (seg?.type === 'text') text += seg.data?.text ?? '';
    else if (seg?.type === 'at') {
      if (String(seg.data?.qq) === String(selfId)) atSelf = true;
      else text += `@${seg.data?.qq} `;
    } else if (seg?.type === 'reply') {
      // 引用：记下被引用的消息 id，供上层还原原话（transport.getMsg）。
      // 引用**一律**视为「在跟我说话」—— 引用的可能是别人的消息，
      // 但实测按「引用即对话」处理观感是对的（P0 就这么定的）。
      quoteSelf = true;
      replyToId = String(seg.data?.id ?? '').trim();
    } else if (seg?.type === 'face') {
      text += '[表情]';
    } else if (seg?.type === 'image') {
      text += '[图片]';
      // OneBot v11：图片段带 url（部分实现放 file / path）
      const url = String(seg.data?.url ?? seg.data?.file ?? seg.data?.path ?? '').trim();
      if (/^https?:\/\//i.test(url)) images.push({ url });
    }
  }

  return {
    scope,
    targetId,
    senderId,
    senderName: String(payload.sender?.card || payload.sender?.nickname || ''),
    text: text.trim(),
    messageId: String(payload.message_id ?? ''),
    atSelf,
    quoteSelf,
    // 被引用消息的 id（空串 = 不是引用）。上层用它去 transport.getMsg 还原原话。
    replyToId,
    // 空数组表示这条消息没有图片
    images,
    time: Number(payload.time ?? Math.floor(Date.now() / 1000)) * 1000,
  };
}
