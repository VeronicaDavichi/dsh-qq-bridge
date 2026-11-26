// 会话标题管理：基础名 + 异常装饰（001 机制 6 + 009）。
//
// 标题形如：
//   健康：苏维埃社会主义共和国联盟（914841492）
//   降级：⚠️ 苏维埃社会主义共和国联盟（914841492）
//
// ⚠️ 只在「状态变化」时改名，并且节流 —— `sessionTitle.rename()` 会写
// `session/title` 事件，每轮都改等于日志膨胀 + 无谓写放大。

const WARN_PREFIX = '⚠️ ';
const DEFAULT_THROTTLE_MS = 5000;

export class TitleManager {
  /**
   * @param {object} opts
   * @param {{rename: Function, get: Function}} opts.sessionTitle  DSH 标题服务
   * @param {(msg: string) => void} opts.log
   * @param {number} [opts.throttleMs]
   */
  constructor(opts) {
    this.service = opts.sessionTitle;
    this.log = opts.log;
    this.throttleMs = opts.throttleMs ?? DEFAULT_THROTTLE_MS;

    /** @type {Map<string, string>} sessionId → 基础标题（无装饰） */
    this.base = new Map();
    /** @type {Map<string, {warn: boolean, lastAt: number}>} */
    this.state = new Map();
  }

  _stateOf(sessionId) {
    let st = this.state.get(sessionId);
    if (!st) {
      st = { warn: false, lastAt: 0 };
      this.state.set(sessionId, st);
    }
    return st;
  }

  /**
   * 设置基础标题（群名（群号） / 昵称（QQ号））。
   * 若当前有告警，会保留 ⚠️ 前缀。
   */
  setBase(session, baseTitle) {
    const id = String(session.id);
    const clean = String(baseTitle ?? '').trim();
    if (!clean) return;

    const changed = this.base.get(id) !== clean;
    this.base.set(id, clean);
    if (changed) {
      this._apply(session, this._stateOf(id).warn, true);
    }
  }

  /** 标记/取消告警。只有状态真的变了才动标题。 */
  setWarn(session, warn) {
    const id = String(session.id);
    const st = this._stateOf(id);
    if (st.warn === warn) return; // 状态没变，什么都不做
    st.warn = warn;
    this._apply(session, warn, false);
  }

  _apply(session, warn, force) {
    const id = String(session.id);
    const base = this.base.get(id);
    if (!base) return; // 还没基础标题，等 setBase 再来

    const st = this._stateOf(id);
    const now = Date.now();
    if (!force && now - st.lastAt < this.throttleMs) {
      this.log(`[title] ${id} 改名被节流（${this.throttleMs}ms 内只改一次）`);
      return;
    }

    const next = warn ? WARN_PREFIX + base : base;
    try {
      st.lastAt = now;
      this.service.rename(session, next);
      this.log(`[title] ${id} → ${next}`);
    } catch (e) {
      this.log(`[title] ${id} 改名失败：${e?.message ?? e}`);
    }
  }

  /** 读当前应该显示的标题（给测试用） */
  expected(sessionId) {
    const id = String(sessionId);
    const base = this.base.get(id);
    if (!base) return '';
    return this._stateOf(id).warn ? WARN_PREFIX + base : base;
  }
}

/** 基础标题：群名（群号） */
export function groupTitle(groupName, groupId) {
  const name = String(groupName ?? '').trim();
  const id = String(groupId ?? '').trim();
  if (!name) return `群 ${id}`;
  if (!id) return name;
  return `${name}（${id}）`;
}

/**
 * 基础标题：私聊「昵称（QQ号）」。
 *
 * ⚠️ 2026-11-26 补：原来**只给群**设标题，私聊完全没有基础标题，
 * 于是 DSH 自己的自动命名（按首条消息生成，如「继续接上之前的任务」）
 * 就成了会话标题 —— 主人看到的是一堆看不懂的话题名，认不出是哪个 QQ 好友。
 *
 * 拿不到昵称时要**退化成 `QQ 123456`**，不能返回空串：
 * 空串会让 `setBase` 直接 return，等于什么都没设，又退回自动命名。
 */
export function privateTitle(nickname, qq) {
  const name = String(nickname ?? '').trim();
  const id = String(qq ?? '').trim();
  if (!name && !id) return '';
  if (!name) return `QQ ${id}`;
  if (!id) return name;
  return `${name}（${id}）`;
}
