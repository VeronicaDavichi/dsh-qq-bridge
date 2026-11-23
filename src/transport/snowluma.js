// 薄 Transport 接口 + SnowLuma 实现（006 的 P0：业务代码不直接碰连接层）。
//
// P0 只需要：连上、收消息、发文本。表情/拍一拍等能力先按「SnowLuma 支持」写死，
// 不搞 capability 分支 —— 等真要迁 QQ Bot API 时再加。
import fs from 'node:fs';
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

export class SnowLumaTransport {
  /** @param {{wsUrl:string,httpUrl:string,accessToken:string,homeDir:string,selfId?:string}} opts */
  constructor(opts, log) {
    this.opts = opts;
    this.log = log;
    this.ws = null;
    this.selfId = opts.selfId ?? '';
    this._closed = false;
    this._reconnectDelay = 1000;
    this._reconnectTimer = null;
    this._handlers = new Set();
    this._onStatus = null;
  }

  get connected() {
    return this.ws !== null && this.ws.readyState === 1;
  }

  onMessage(handler) {
    this._handlers.add(handler);
    return () => this._handlers.delete(handler);
  }

  onStatus(handler) {
    this._onStatus = handler;
  }

  /**
   * 从 SnowLuma 的 homeDir/config/onebot_<qq>.json 里读 WS token。
   *
   * 这是旧版的教训：`homeDir` 填错目录 ⇒ 扫不到 config ⇒ token 永远拿不到。
   *
   * ⚠️ 结构有两种，都要兼容（2026-11-23 实测）：
   *   新版：{ networks: { wsServers: [{ accessToken }] } }
   *   旧版：{ wsServers: [{ accessToken }] }
   * 只读旧结构会拿不到 token ⇒ WS 握手 1006。
   */
  static discoverWsToken(homeDir, log) {
    if (!homeDir) return null;
    try {
      const dir = path.join(homeDir, 'config');
      if (!fs.existsSync(dir)) {
        log?.(`[transport] homeDir 下没有 config 目录：${dir}`);
        return null;
      }
      for (const name of fs.readdirSync(dir)) {
        if (!name.startsWith('onebot_') || !name.endsWith('.json')) continue;
        try {
          const cfg = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
          const token =
            cfg?.networks?.wsServers?.[0]?.accessToken ??
            cfg?.wsServers?.[0]?.accessToken;
          if (token) {
            // 账号优先从文件名解析（onebot_<qq>.json），比配置字段可靠
            const qq = name.replace(/^onebot_/, '').replace(/\.json$/, '');
            log?.(`[transport] 从 ${name} 发现 WS token（账号 ${qq}）`);
            return { token, qq, nickname: cfg?.nickname ?? '' };
          }
        } catch {
          /* 单个文件坏了不影响其它 */
        }
      }
      log?.('[transport] config 目录里没找到可用的 WS token');
    } catch (e) {
      log?.(`[transport] 读 homeDir 失败：${e?.message ?? e}`);
    }
    return null;
  }

  _status() {
    this._onStatus?.({ connected: this.connected, reconnectDelay: this._reconnectDelay });
  }

  async connect() {
    this._closed = false;
    await this._connectOnce();
  }

  async _connectOnce() {
    if (this._closed) return;

    // WS token 优先用自动发现的（SnowLuma 里 HTTP/WS 是两个 token，这里要 WS 那个）
    const discovered = SnowLumaTransport.discoverWsToken(this.opts.homeDir, this.log);
    const token = discovered?.token || this.opts.accessToken;
    if (discovered?.qq) this.selfId = String(discovered.qq);

    if (typeof WebSocket === 'undefined') {
      this.log('[transport] 当前 Node 没有全局 WebSocket（需要 >= 22）');
      return;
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
    });

    ws.addEventListener('close', (ev) => {
      if (this._closed) return;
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

  async _call(action, params) {
    const url = `${this.opts.httpUrl.replace(/\/+$/, '')}/${action}`;
    const headers = { 'content-type': 'application/json' };
    if (this.opts.accessToken) headers.authorization = `Bearer ${this.opts.accessToken}`;
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`${action} HTTP ${res.status}`);
    const json = await res.json();
    if (json?.status === 'failed' || json?.retcode) {
      throw new Error(`${action} 失败：${json?.message ?? json?.wording ?? JSON.stringify(json)}`);
    }
    return json;
  }

  /** @param {'group'|'private'} scope */
  async sendText(scope, targetId, text) {
    const action = scope === 'group' ? 'send_group_msg' : 'send_private_msg';
    const params = scope === 'group'
      ? { group_id: Number(targetId), message: [{ type: 'text', data: { text } }] }
      : { user_id: Number(targetId), message: [{ type: 'text', data: { text } }] };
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
}

/**
 * OneBot v11 消息 → 内部结构。
 * 只提取 P0 需要的：文本、@、引用。
 */
function toInbound(payload, selfId) {
  const scope = payload.message_type === 'group' ? 'group' : 'private';
  const targetId = scope === 'group' ? String(payload.group_id ?? '') : String(payload.user_id ?? '');
  const senderId = String(payload.user_id ?? '');
  if (!targetId || !senderId) return null;

  const segments = Array.isArray(payload.message) ? payload.message : [];
  let text = '';
  let atSelf = false;
  let quoteSelf = false;
  for (const seg of segments) {
    if (seg?.type === 'text') text += seg.data?.text ?? '';
    else if (seg?.type === 'at') {
      if (String(seg.data?.qq) === String(selfId)) atSelf = true;
      else text += `@${seg.data?.qq} `;
    } else if (seg?.type === 'reply') {
      // 引用：只能判断"引用了某条"，是否引用了自己需要查历史；P0 先按引用即视为对话
      quoteSelf = true;
    } else if (seg?.type === 'face') {
      text += '[表情]';
    } else if (seg?.type === 'image') {
      text += '[图片]';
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
    time: Number(payload.time ?? Math.floor(Date.now() / 1000)) * 1000,
  };
}
