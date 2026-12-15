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
    /**
     * 009：会话 → 当前生效的故障种类集合。
     *
     * 为什么要聚合而不是直接 setWarn(true)：
     *   一个会话可能同时有 llm + db 两种故障。如果各自直接调 setWarn，
     *   「llm 恢复了」就会把「db 还挂着」的 ⚠️ 也去掉 —— 那是假恢复。
     *   所以这里记着**每一种**故障，只有集合**彻底清空**才去掉前缀。
     *
     * @type {Map<string, Set<string>>}
     */
    this.faultKinds = new Map();

    /** @type {Map<string, ReturnType<typeof setTimeout>>} 待触发的尾沿改名 */
    this._pending = new Map();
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

  /**
   * 009：某个会话又出现了一种故障。
   *
   * **只在集合从空变非空时**才动标题 —— 已有的 `⚠️` 不用重复加，
   * 也顺手满足了「同一状态 5s 内只改一次」的节流（改名走 `_apply(force=false)`）。
   *
   * @param {object} session
   * @param {string} kind  故障种类（llm / db / memory / embedding …）
   * @returns {number} 当前该会话生效的故障种类数
   */
  markFaultDown(session, kind) {
    const id = String(session.id);
    const k = String(kind ?? '').trim() || 'unknown';
    let set = this.faultKinds.get(id);
    if (!set) {
      set = new Set();
      this.faultKinds.set(id, set);
    }
    const wasEmpty = set.size === 0;
    set.add(k);
    if (wasEmpty) this.setWarn(session, true);
    return set.size;
  }

  /**
   * 009：某个会话的某种故障恢复了。
   *
   * **只有集合彻底清空**才去掉 `⚠️` —— 否则「llm 好了但 db 还坏着」会假恢复。
   *
   * @param {object} session
   * @param {string} kind
   * @returns {number} 剩余故障种类数
   */
  markFaultUp(session, kind) {
    const id = String(session.id);
    const set = this.faultKinds.get(id);
    if (!set) {
      // 本进程没记录过这个故障（刚重启 / 会话在 GUI 里恢复）——
      // 标题上可能还挂着上一进程写的 ⚠️，仍要清一次。
      this.clearStaleWarn(session);
      return 0;
    }
    set.delete(String(kind ?? '').trim() || 'unknown');
    if (set.size === 0) {
      this.faultKinds.delete(id);
      this.setWarn(session, false);
      // setWarn 在「内存里 warn 已经 false」时会直接 return（重启后正是这样），
      // 但 DSH 的 session/title 上可能还留着旧前缀 —— 按真实标题再对一次。
      this.clearStaleWarn(session);
      return 0;
    }
    return set.size;
  }

  /**
   * 清掉遗留在 DSH 标题上的 `⚠️ ` 前缀（2026-12-15 主人报）。
   *
   * 为什么会残留：`⚠️ ` 是持久化的 `session/title` 事件。进程重启后内存里的
   * faultKinds 已清空，但标题上的前缀还在；如果会话是在 GUI 里恢复的
   * （不经过桥接），markFaultUp 也不会被调用。这里直接读 DSH 当前标题，
   * 把不属于当前故障的 `⚠️ ` 摘掉。
   *
   * 只有当前确实没挂任何已登记故障时才清。
   *
   * @param {object} session  live Session（必须是 sessions 服务里那个对象）
   * @returns {boolean} 是否真的改过名
   */
  clearStaleWarn(session) {
    const id = String(session?.id ?? '');
    if (!id) return false;
    if (this.faultKinds.get(id)?.size) return false;
    let snapshot;
    try {
      snapshot = this.service.get?.(session);
    } catch (e) {
      this.log(`[title] ${id} 读标题失败：${e?.message ?? e}`);
      return false;
    }
    const current = String(typeof snapshot === 'string' ? snapshot : snapshot?.title ?? '').trim();
    if (!current.startsWith(WARN_PREFIX)) return false;
    const base = current.slice(WARN_PREFIX.length).trim();
    if (!base) return false;

    // 把真实标题记成基础标题 —— 之后 setBase/expected 都以它为准
    this.base.set(id, base);
    const st = this._stateOf(id);
    st.warn = false;
    st.lastAt = Date.now();
    try {
      this.service.rename(session, base);
      this.log(`[title] ${id} 清理残留告警 → ${base}`);
      return true;
    } catch (e) {
      this.log(`[title] ${id} 改名失败：${e?.message ?? e}`);
      return false;
    }
  }

  /** 读某会话当前挂着哪些故障种类（给测试和排查用） */
  faultKindsOf(sessionId) {
    const set = this.faultKinds.get(String(sessionId ?? ''));
    return set ? [...set] : [];
  }

  _apply(session, warn, force) {
    const id = String(session.id);
    const base = this.base.get(id);
    if (!base) return; // 还没基础标题，等 setBase 再来

    const st = this._stateOf(id);
    const now = Date.now();
    if (!force && now - st.lastAt < this.throttleMs) {
      this.log(`[title] ${id} 改名被节流（${this.throttleMs}ms 内只改一次）`);
      // ⚠️ 2026-11-26 修：原来节流后**什么都不做** —— 如果故障恰好发生在
      //    setBase 之后的 5 秒内，这个 ⚠️ 就永远上不了标题（状态记着 warn=true，
      //    标题却没改，除非之后又发生一次状态变化）。
      //    现在补一次「尾沿改名」：窗口一到，按**当前真实状态**再改一次。
      //    这样既保住节流（连续抖动最多 2 次改名），又不会丢告警。
      this._scheduleTrailing(session, id);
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

  /**
   * 排一次「尾沿改名」：节流窗口结束后，按那时的真实状态改一次。
   *
   * 同一个会话只排一个，避免抖动时堆一堆定时器。
   * `unref` 掉是为了不让一个待触发的定时器拖住进程退出。
   */
  _scheduleTrailing(session, id) {
    if (this._pending.has(id)) return;
    const st = this._stateOf(id);
    const wait = Math.max(0, this.throttleMs - (Date.now() - st.lastAt));
    const timer = setTimeout(() => {
      this._pending.delete(id);
      // 用**当前**状态重新取一次，而不是闭包里的旧值 —— 抖动时以最后一次为准
      this._apply(session, this._stateOf(id).warn, true);
    }, wait);
    if (typeof timer.unref === 'function') timer.unref();
    this._pending.set(id, timer);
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
