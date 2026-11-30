// 故障上报与紧急联络（008）。
//
// 三条原则：
//   1. 不在群里公开故障 —— 群友只会看到「正常回」或「不回」
//   2. 能发消息的故障才通知人 —— SnowLuma 断了就发不出去，只能记录
//   3. 记忆类故障静默降级 —— 没记忆也能聊天，不值得打扰
//
// 「Agent 内报错」的落点：插件日志 + 健康快照。**不写 session 事件**
// （会进模型上下文、涨 token、可能被复述出去）。
//
// 2026-11-24（007 REQ-4）：detail 是给写代码的人看的，`hint` 是给用户看的三件套。
// 两者都保留 —— 排查的人需要原始信息，用户需要人话。
import { humanize } from './errors.js';

/**
 * 故障种类注册表。
 * notify=false 的不打扰人，只在日志里留痕。
 *
 * `severity`（009 新增）：数字越小越严重，UI 按它升序排列。
 *   0 = snowluma（特殊：QQ 全断，此时群根本收不到消息，**不参与**会话名前缀）
 *   1 = db（表情与会话配置全废）
 *   2 = llm（回不了话） / preset（能回话但人设跑偏）
 *   3 = embedding（表情不自动发）
 *   4 = memory（没记忆，聊天照常）
 */
const KINDS = {
  snowluma: {
    label: 'SnowLuma 连接',
    impact: 'QQ 完全不可用，所有消息无法收发',
    notify: false,
    severity: 0,
  },
  db: {
    label: '数据库',
    impact: '表情与会话配置失效，文字聊天正常',
    notify: true,
    severity: 1,
  },
  llm: { label: 'LLM 调用', impact: '暂时无法回复消息', notify: true, severity: 2 },
  // 2026-11-24 加：preset 激活失败 ⇒ 模型用的是 DSH 默认编程助手人设，
  // 群里会一本正经地讲 markdown。属于「不报错但明显不对」的静默故障，必须能被看见。
  preset: {
    label: '人设 preset',
    impact: '模型用 DSH 默认编程助手人设，说话完全不像群友',
    notify: true,
    severity: 2,
  },
  embedding: { label: '向量服务', impact: '表情不再自动发送', notify: true, severity: 3 },
  memory: { label: '记忆服务', impact: '没有记忆，但聊天不受影响', notify: false, severity: 4 },
};

/**
 * 009：把 `snapshot()` 变成「给 UI 直接吃」的故障数组。
 *
 * **纯函数**，不碰运行态 —— 这样 UI 的形状可以脱离 DSH 单测。
 *
 * 规则（对应 requirements REQ-3）：
 *   - 只留 `status === 'down'`（ok 的不出现，正常时得到空数组）
 *   - 带上 label / impact / since / detail / severity
 *   - 按 severity 升序；同 severity 按 kind 字典序（保证顺序稳定，避免 UI 抖动）
 *
 * @param {{states?: Record<string, {status?: string, detail?: string, since?: number}>}} snapshot
 * @returns {Array<{kind: string, label: string, impact: string, since: number, detail: string, severity: number}>}
 */
export function faultsForUi(snapshot) {
  const states = snapshot?.states ?? {};
  const out = [];
  for (const [kind, st] of Object.entries(states)) {
    if (!st || st.status !== 'down') continue;
    const spec = KINDS[kind] ?? { label: kind, impact: '', severity: 99 };
    out.push({
      kind,
      label: String(spec.label ?? kind),
      impact: String(spec.impact ?? ''),
      since: Number(st.since ?? 0),
      detail: String(st.detail ?? ''),
      severity: Number(spec.severity ?? 99),
    });
  }
  out.sort((a, b) => a.severity - b.severity || String(a.kind).localeCompare(String(b.kind)));
  return out;
}

export class FaultReporter {
  /**
   * @param {object} opts
   * @param {{sendText: Function, connected: boolean} | (() => {sendText: Function, connected: boolean} | null)} opts.transport
   *        单个 transport，或「返回一个当前可用的 transport」的取值函数（多账号时用后者）
   * @param {(msg: string) => void} opts.log
   * @param {string} [opts.contactQQ]        紧急联络人
   * @param {string[]} [opts.notifyKinds]    哪几类要通知
   *   **默认 `llm` / `db` / `preset`**（与 `config.emergency.notify` 的默认保持一致）。
   *   ⚠️ 不含 `embedding`：当前 DSH 没有向量服务，它没有任何产生点
   *   （见 008 requirements.md REQ-3）。用户仍可显式传它，机制是支持的。
   *   ⚠️ 传 **空数组 = 一类都不通知**（不是回退默认）。
   * @param {number} [opts.cooldownMs]       同类故障通知间隔
   */
  constructor(opts) {
    this._transportSource = typeof opts.transport === 'function' ? opts.transport : () => opts.transport;
    this.log = opts.log;
    this.contactQQ = opts.contactQQ ?? '';
    this.notifyKinds = new Set(opts.notifyKinds ?? ['llm', 'db', 'preset']);
    this.cooldownMs = opts.cooldownMs ?? 300000;

    /** @type {Map<string, {status:'ok'|'down', since:number, detail:string, lastNotifyAt:number}>} */
    this.states = new Map();
    /** 最近 10 条故障，给健康面板用 */
    this.history = [];
  }

  /** 当前用于通知的 transport（多账号时取第一个连着的） */
  get transport() {
    try {
      return this._transportSource();
    } catch {
      return null;
    }
  }

  spec(kind) {
    return KINDS[kind] ?? { label: kind, impact: '', notify: false };
  }

  /**
   * 记一次故障。只在「从 ok 变 down」时通知，避免刷屏。
   *
   * @param {string} kind
   * @param {string} detail  技术细节（给排查的人看）
   * @param {unknown} [error] 原始错误对象；给了就额外算一份人话三件套（给用户看）
   */
  report(kind, detail, error) {
    const spec = this.spec(kind);
    const st = this.states.get(kind) ?? { status: 'ok', since: 0, detail: '', lastNotifyAt: 0 };
    const wasOk = st.status === 'ok';

    st.status = 'down';
    if (wasOk || !st.since) st.since = Date.now();
    st.detail = String(detail ?? '');
    // 有原始错误时给人话；没有就把 detail 本身交给 humanize 试一下
    // （很多调用点传的 detail 已经是 `401 Unauthorized` 这种原文）
    st.hint = humanize(error ?? st.detail);
    this.states.set(kind, st);

    this.log(`[fault] ${spec.label} 故障：${st.detail}`);
    if (st.hint.code !== 'unknown') {
      // 命中了已知错误才额外打一条人话，避免日志被「没见过」刷满
      this.log(`[fault] ${spec.label} 提示：${st.hint.what} —— ${st.hint.fix.split('\n')[0]}`);
    }
    this._pushHistory('down', kind, st.detail);

    if (wasOk && spec.notify) {
      if (this.notifyKinds.has(kind)) {
        void this._notifyDown(kind, spec, st);
      } else {
        // ⚠️ 2026-11-30 补：原来这里什么都不做，排查时会看不出
        // 「为什么没收到通知」。009 立过规矩 —— 每个跳过分支都留一句日志。
        const scope = [...this.notifyKinds].join('/') || '空';
        this.log(`[fault] ${spec.label} 不在通知范围（emergency.notify=${scope}），只记日志`);
      }
    }
  }

  /** 记一次恢复。 */
  recover(kind) {
    const st = this.states.get(kind);
    if (!st || st.status === 'ok') return;

    const spec = this.spec(kind);
    const downMs = st.since ? Date.now() - st.since : 0;
    st.status = 'ok';
    st.since = 0;
    this.states.set(kind, st);

    this.log(`[fault] ${spec.label} 已恢复（故障持续 ${Math.round(downMs / 1000)}s）`);
    this._pushHistory('ok', kind, `恢复（持续 ${Math.round(downMs / 1000)}s）`);

    if (spec.notify && this.notifyKinds.has(kind)) {
      void this._notifyUp(kind, spec, downMs);
    }
  }

  _pushHistory(status, kind, detail) {
    this.history.unshift({ status, kind, detail, at: Date.now() });
    if (this.history.length > 10) this.history.length = 10;
  }

  /** 健康快照：给配置页 / 诊断命令用 */
  snapshot() {
    const states = {};
    for (const [k, v] of this.states) {
      states[k] = { status: v.status, detail: v.detail, since: v.since };
      // 只在真的要给人看的时候带上（未知错误不必，免得快照臃肿）
      if (v.hint && v.hint.code !== 'unknown') states[k].hint = v.hint;
    }
    return { states, history: [...this.history] };
  }

  // ── 通知（绕过 agent，直接调 transport）────────────────────
  // LLM 挂了的时候 agent 根本跑不起来，告警必须是最低依赖通道。

  _canNotify() {
    if (!this.contactQQ) {
      this.log('[fault] 未配置紧急联络人，跳过通知');
      return false;
    }
    if (!this.transport?.connected) {
      this.log('[fault] 通道不可用，跳过通知');
      return false;
    }
    return true;
  }

  _throttled(kind) {
    const st = this.states.get(kind);
    if (!st) return false;
    const now = Date.now();
    if (now - (st.lastNotifyAt ?? 0) < this.cooldownMs) {
      this.log(`[fault] ${kind} 通知节流中（${Math.round((this.cooldownMs - (now - st.lastNotifyAt)) / 1000)}s 后可再发）`);
      return true;
    }
    st.lastNotifyAt = now;
    return false;
  }

  async _notifyDown(kind, spec, st) {
    if (!this._canNotify()) return;
    if (this._throttled(kind)) return;

    const lines = [
      `[dsh-qq-bridge] ${spec.label} 故障`,
      `影响：${spec.impact}`,
      `详情：${st.detail || '（无）'}`,
    ];
    // 命中已知错误时补上人话 —— 收到通知的人多半不是开发者
    if (st.hint && st.hint.code !== 'unknown') {
      lines.push(`为什么：${st.hint.why}`);
      lines.push(`怎么修：${st.hint.fix}`);
    }
    lines.push(`时间：${new Date().toLocaleString()}`);
    const text = lines.join('\n');

    try {
      await this.transport.sendText('private', this.contactQQ, text);
      this.log('[fault] 已通知紧急联络人');
    } catch (e) {
      this.log(`[fault] 通知失败：${e?.message ?? e}`);
    }
  }

  async _notifyUp(kind, spec, downMs) {
    if (!this._canNotify()) return;
    // 恢复通知**不节流**：一次故障周期只会恢复一次，不会刷屏。
    // 若和故障通知共用冷却，「好了」的消息会被「坏了」的节流挡掉（实测踩过）。
    const text = `[dsh-qq-bridge] ${spec.label} 已恢复（故障持续 ${Math.round(downMs / 1000)}s）`;
    try {
      await this.transport.sendText('private', this.contactQQ, text);
    } catch (e) {
      this.log(`[fault] 恢复通知失败：${e?.message ?? e}`);
    }
  }
}
