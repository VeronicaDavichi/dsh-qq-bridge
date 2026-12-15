// 会话 key 与白名单判定。
//
// ⚠️ 2026-11-25 改动：运行范围从全局移到**账号级**。
//   原来是 `runtime.groupAllow` / `runtime.privateAllow` 一套管所有账号，
//   现在每个账号有自己的 `groups` / `privateAllow` ——
//   因为多账号场景下，「A 号接这三个群、B 号接那两个群」才是常态。

/**
 * 会话 key：`<QQ>:<group|private>:<目标>`
 *
 * @param {{qq: string}} account
 * @param {object} msg
 * @returns {string}
 */
export function sessionKeyOf(account, msg) {
  const scope = msg?.scope === 'private' ? 'private' : 'group';
  const target = scope === 'private' ? msg?.senderId : msg?.targetId;
  return `${account.qq}:${scope}:${target}`;
}

/**
 * 会话 id：`<prefix><QQ>-<g|p>-<目标>`
 *
 * @param {string} key    sessionKeyOf 的结果
 * @param {string} [prefix='qqb-']
 * @returns {string}
 */
export function encodeSessionId(key, prefix = 'qqb-') {
  const parts = String(key ?? '').split(':');
  if (parts.length < 3) return `${prefix}invalid`;
  const [qq, scope, id] = parts;
  return `${prefix}${qq}-${scope === 'group' ? 'g' : 'p'}-${id}`;
}

/**
 * 这个账号的私聊白名单。
 *
 * 只有 `privateAllow` 一个来源 —— 旧的 `runtime.ownerQQ` 和
 * 全局 `runtime.privateAllow` 都已删除（2026-11-25 移到账号级）。
 *
 * @param {{privateAllow?: string[]}} account
 * @returns {string[]}
 */
export function privateAllowList(account) {
  const raw = account?.privateAllow;
  const out = [];
  for (const v of Array.isArray(raw) ? raw : []) {
    const s = String(v ?? '').trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

/**
 * 这个账号的群白名单。
 * @param {{groups?: string[]}} account
 * @returns {string[]}
 */
export function groupAllowList(account) {
  const raw = account?.groups;
  const out = [];
  for (const v of Array.isArray(raw) ? raw : []) {
    const s = String(v ?? '').trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

/**
 * 该账号是否接管这个会话。
 *
 * @param {{qq: string, groups?: string[], privateAllow?: string[]}} account
 * @param {object} msg
 * @param {object} [_config]  保留参数位（历史调用方会传），现在不用了
 * @returns {boolean}
 */
export function isAllowedFor(account, msg, _config) {
  if (msg?.scope === 'private') {
    const allow = privateAllowList(account);
    // ⚠️ 空 = 全部拒绝（安全默认），不是「谁都回」
    if (allow.length === 0) return false;
    return allow.includes(String(msg.senderId));
  }

  const allow = groupAllowList(account);
  if (allow.length === 0) return false;
  return allow.includes(String(msg.targetId));
}

/**
 * 紧急联系人私聊会话的 sessionId（2026-12-15）。
 *
 * 由配置拼出来：`encodeSessionId(账号qq + ':private:' + emergency.contactQQ, 账号的 sessionPrefix)`。
 * 工具的「紧急联系人全量工具」、敏感输出的「紧急联系人放行」都按这个 sessionId 判断，
 * 不按发送目标的 QQ 号临时判断（目标号相同但不在这个会话里，也不放行）。
 *
 * @param {{qq?: string, sessionPrefix?: string}} account
 * @param {string} contactQQ  config.emergency.contactQQ
 * @returns {string} 拼不出来时返回空串（= 没有紧急联系人会话）
 */
export function emergencySessionId(account, contactQQ) {
  const qq = String(account?.qq ?? '').trim();
  const contact = String(contactQQ ?? '').trim();
  if (!qq || !contact) return '';
  return encodeSessionId(`${qq}:private:${contact}`, account?.sessionPrefix || 'qqb-');
}

/**
 * 紧急联系人会话的工具模式命令解析（2026-12-15）：
 *   `/完全工具` → 'full'；`/零工具` → 'config'；其他 → ''。
 * 兼容全角斜杠、首尾空白。
 * @param {string} text
 * @returns {''|'full'|'config'}
 */
export function toolModeCommand(text) {
  const s = String(text ?? '').trim().replace(/^／/, '/');
  if (s === '/完全工具') return 'full';
  if (s === '/零工具') return 'config';
  return '';
}
