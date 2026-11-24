// 固定端口 + token 的本地 HTTP 服务（学 dsh-reverse-proxy-gateway 的思路）。
//
// 为什么需要：DSH 的 Web 端口每次重启都可能变（除非用网关固定），
// 而桥接自己的状态/诊断需要稳定入口。
//
// 设计要点：
// 1. **固定端口**：默认 3100，旧 qq-bridge 也用这个端口，行为一致
// 2. **固定 token**：`?token=xxx` 换 cookie，之后免密
// 3. **默认只监听 127.0.0.1**：局域网可达是安全债，要显式打开
// 4. **不依赖 DSH**：纯 node:http，DSH 挂了它照样能答健康检查
import http from 'node:http';
import crypto from 'node:crypto';

const COOKIE_PREFIX = 'qq-bridge-auth-';

/** 恒定时间比较，避免时序侧信道 */
function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export class BridgeServer {
  /**
   * @param {object} opts
   * @param {string} opts.listen
   * @param {number} opts.port
   * @param {string} [opts.accessToken]
   * @param {number} [opts.cookieDays]
   * @param {(msg: string) => void} opts.log
   */
  constructor(opts) {
    this.opts = opts;
    this.log = opts.log;
    this.server = null;
    this.token = String(opts.accessToken ?? '');
    this.cookieDays = Number(opts.cookieDays ?? 30);
    /** @type {Map<string, number>} cookie 值 → 过期时间戳 */
    this.sessions = new Map();
    /** 由外部注入的数据提供者 */
    this.providers = { health: () => ({}), status: () => ({}) };
  }

  /** 外部注入：健康快照 / 运行状态 */
  setProviders(p) {
    Object.assign(this.providers, p);
  }

  get url() {
    const host = this.opts.listen === '0.0.0.0' ? '127.0.0.1' : this.opts.listen;
    const base = `http://${host}:${this.opts.port}`;
    return this.token ? `${base}/?token=${this.token}` : base;
  }

  // ── 鉴权 ──────────────────────────────────────────────

  _issueCookie() {
    const value = crypto.randomBytes(24).toString('base64url');
    const exp = Date.now() + this.cookieDays * 86400_000;
    this.sessions.set(value, exp);
    // 顺手清理过期
    for (const [k, v] of this.sessions) if (v < Date.now()) this.sessions.delete(k);
    return { value, exp };
  }

  _authenticated(req, url) {
    // 没配 token ⇒ 只允许本机直接访问（回环地址）
    if (!this.token) {
      const addr = req.socket.remoteAddress ?? '';
      return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1'
        ? { via: 'loopback' }
        : null;
    }

    // 配了 token ⇒ **所有来源都要过鉴权**（包括本机）。
    // 否则「配了 token 却本机免密」等于没配 —— 任何本机进程都能读健康信息。
    const q = url.searchParams.get('token');
    if (q && safeEqual(q, this.token)) return { via: 'token' };

    const cookies = parseCookies(req.headers.cookie);
    for (const [k, v] of Object.entries(cookies)) {
      if (!k.startsWith(COOKIE_PREFIX)) continue;
      const exp = this.sessions.get(v);
      if (exp && exp > Date.now()) return { via: 'cookie' };
    }

    return null;
  }

  // ── 路由 ──────────────────────────────────────────────

  _json(res, code, body) {
    const text = JSON.stringify(body, null, 1);
    res.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(text);
  }

  _html(res, code, body) {
    res.writeHead(code, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body);
  }

  async _handle(req, res) {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    // token 换 cookie：只对根路径生效。
    // 早期写成「任意路径带 token 都 303」⇒ `/health?token=xxx` 会被重定向，
    // 监控/脚本拿不到 JSON。
    const qToken = url.searchParams.get('token');
    if (this.token && qToken && safeEqual(qToken, this.token) && url.pathname === '/') {
      const { value, exp } = this._issueCookie();
      res.writeHead(303, {
        'set-cookie': `${COOKIE_PREFIX}session=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Expires=${new Date(exp).toUTCString()}`,
        location: '/',
      });
      res.end();
      return;
    }

    const auth = this._authenticated(req, url);
    if (!auth) {
      this._json(res, 401, { ok: false, error: 'unauthorized', hint: '在 URL 后加 ?token=<你的 token>' });
      return;
    }

    // 路由
    if (url.pathname === '/' ) {
      this._html(res, 200, this._renderHome(auth));
      return;
    }
    if (url.pathname === '/health') {
      this._json(res, 200, { ok: true, ...this.providers.health() });
      return;
    }
    if (url.pathname === '/status') {
      this._json(res, 200, { ok: true, ...this.providers.status() });
      return;
    }
    this._json(res, 404, { ok: false, error: 'not-found', path: url.pathname });
  }

  _renderHome(auth) {
    const health = this.providers.health();
    const rows = Object.entries(health.states ?? {})
      .map(([k, v]) => {
        const mark = v.status === 'ok' ? '✅' : '⚠️';
        return `<tr><td>${mark} ${k}</td><td>${v.status}</td><td>${escapeHtml(v.detail ?? '')}</td></tr>`;
      })
      .join('');
    const history = (health.history ?? [])
      .slice(0, 10)
      .map((h) => `<li>${new Date(h.at).toLocaleString()} · ${h.status === 'ok' ? '恢复' : '故障'} · ${escapeHtml(h.kind)} · ${escapeHtml(h.detail ?? '')}</li>`)
      .join('');

    return `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<title>dsh-qq-bridge</title>
<style>
 body{font:14px/1.6 system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;color:#e6e6e6;background:#1b1b1f}
 h1{font-size:1.2rem} table{border-collapse:collapse;width:100%;margin:1rem 0}
 th,td{text-align:left;padding:.4rem .6rem;border-bottom:1px solid #333}
 code{background:#2a2a30;padding:.1rem .3rem;border-radius:3px}
 .muted{color:#888} ul{padding-left:1.2rem}
</style></head><body>
<h1>🐟 dsh-qq-bridge</h1>
<p class="muted">鉴权方式：<code>${escapeHtml(auth.via)}</code></p>
<h2>健康状态</h2>
<table><tr><th>组件</th><th>状态</th><th>详情</th></tr>${rows || '<tr><td colspan="3" class="muted">暂无数据</td></tr>'}</table>
<h2>最近故障</h2>
<ul>${history || '<li class="muted">无</li>'}</ul>
<p class="muted">接口：<code>/health</code> · <code>/status</code></p>
</body></html>`;
  }

  // ── 生命周期 ──────────────────────────────────────────

  async start() {
    if (this.server) return;
    this.server = http.createServer((req, res) => {
      this._handle(req, res).catch((e) => {
        this.log?.(`[server] 处理请求失败：${e?.message ?? e}`);
        try {
          this._json(res, 500, { ok: false, error: 'internal' });
        } catch {
          /* 已经发过响应了 */
        }
      });
    });

    await new Promise((resolve, reject) => {
      const onError = (e) => {
        this.server?.off('listening', onListening);
        reject(e);
      };
      const onListening = () => {
        this.server?.off('error', onError);
        resolve();
      };
      this.server.once('error', onError);
      this.server.once('listening', onListening);
      this.server.listen(this.opts.port, this.opts.listen);
    });

    this.log?.(`[server] 已监听 ${this.opts.listen}:${this.opts.port}`);
    this.log?.(`[server] 访问地址：${this.url}`);
  }

  async stop() {
    if (!this.server) return;
    const s = this.server;
    this.server = null;
    await new Promise((resolve) => s.close(() => resolve()));
  }
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
