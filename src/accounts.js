// 多账号支持：每个机器人账号一套连接 + 状态，互相隔离。
//
// 设计要点：
// - session key 带账号前缀（`2751722562:group:914841492`），不同账号的同群互不干扰
// - session id 也带账号（`qqb-2751722562-g-914841492`），Workspace 才能分开
// - 故障上报（FaultReporter）共享一份，健康面板能看到所有账号
// - 群名单（groupAllow）目前是全局的：哪个账号接哪些群，用账号级覆盖

/**
 * 拼会话 key：`<账号QQ>:<group|private>:<目标>`
 * @param {{qq: string}} account
 * @param {{scope: string, targetId: string}} msg
 */
export function sessionKeyOf(account, msg) {
  return `${account.qq}:${msg.scope}:${msg.targetId}`;
}

/**
 * key → DSH session id
 * `2751722562:group:914841492` → `qqb-2751722562-g-914841492`
 *
 * @param {string} key
 * @param {string} [prefix='qqb-']
 */
export function encodeSessionId(key, prefix = 'qqb-') {
  const parts = String(key).split(':');
  if (parts.length !== 3) {
    // 兼容旧格式（没有账号前缀）
    const [scope, id] = parts;
    return `${prefix}${scope === 'group' ? 'g' : 'p'}-${id}`;
  }
  const [qq, scope, id] = parts;
  return `${prefix}${qq}-${scope === 'group' ? 'g' : 'p'}-${id}`;
}

/**
 * 私聊允许范围（多值）。
 *
 * `privateAllow` 是新的权威字段；`ownerQQ` 是旧字段，仍然生效（为了兼容旧配置）。
 * 两者合并去重 —— 用户在任一处填了号都算数。
 *
 * @param {object} config
 * @returns {string[]}
 */
export function privateAllowList(config) {
  const runtime = config?.runtime ?? {};
  const fromArray = Array.isArray(runtime.privateAllow) ? runtime.privateAllow : [];
  const legacy = String(runtime.ownerQQ ?? '').trim();
  const out = [];
  for (const v of [...fromArray, ...(legacy ? [legacy] : [])]) {
    const s = String(v ?? '').trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

/**
 * 该账号是否接管这个会话。
 * @param {{qq: string}} account
 * @param {object} msg
 * @param {object} config
 */
export function isAllowedFor(account, msg, config) {
  // 账号级覆盖优先
  const perAccount = account.groups;
  if (msg.scope === 'private') {
    const allow = privateAllowList(config);
    // ⚠️ 空 = 全部拒绝（安全默认），不是「谁都回」
    if (allow.length === 0) return false;
    return allow.includes(String(msg.senderId));
  }

  const allow = Array.isArray(perAccount) && perAccount.length > 0
    ? perAccount
    : config.runtime?.groupAllow ?? [];
  if (allow.length === 0) return false;
  return allow.map(String).includes(String(msg.targetId));
}
