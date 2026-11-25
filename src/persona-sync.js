// 人设卡引用同步（spec 010）。
//
// 为什么单独一个模块：
//   这段逻辑原来埋在 `index.js` 的闭包里，只能靠真机验证 ——
//   而真机验证恰好被「配置写在 patch 文件里就改不动」挡住，
//   所以它**从来没被真正测过**。
//
// ⚠️ 2026-11-25 发现的真问题：
//   `renameInAccounts` 用 `settings.update` 写配置。
//   配置在 `cordis.patch.yml` 里时，DSH 会拒绝（patch 优先级最高），
//   异常被 try/catch 吞掉只记日志 —— 于是「删卡片时从所有账号摘掉引用」
//   **静默失败**，账号会指向一张不存在的卡。
//
//   抽成纯函数后至少能测「算得对不对」；写不进去是另一回事（见 index.js 的处理）。

/**
 * 把某个卡片名从账号的 `personaCards` 里去掉。
 *
 * @param {Array<object>} accounts
 * @param {string} name
 * @returns {{ accounts: Array<object>, changed: boolean }}
 */
export function stripCardFromAccounts(accounts, name) {
  const target = String(name ?? '').trim();
  if (!target || !Array.isArray(accounts)) return { accounts, changed: false };

  let changed = false;
  const next = accounts.map((a) => {
    const cards = Array.isArray(a?.personaCards) ? a.personaCards : [];
    if (!cards.includes(target)) return a;
    changed = true;
    return { ...a, personaCards: cards.filter((n) => n !== target) };
  });
  return { accounts: changed ? next : accounts, changed };
}

/**
 * 把账号里对 `from` 的引用改成 `to`；`to` 为空则等同于删除引用。
 *
 * @param {Array<object>} accounts
 * @param {string} from
 * @param {string|null} to
 * @returns {{ accounts: Array<object>, changed: boolean }}
 */
export function renameCardInAccounts(accounts, from, to) {
  const src = String(from ?? '').trim();
  if (!src || !Array.isArray(accounts)) return { accounts, changed: false };

  const dst = String(to ?? '').trim();
  if (!dst) return stripCardFromAccounts(accounts, src);

  let changed = false;
  const next = accounts.map((a) => {
    const cards = Array.isArray(a?.personaCards) ? a.personaCards : [];
    if (!cards.includes(src)) return a;
    changed = true;
    // 去重：本来就有 dst 时不要变成两张
    const replaced = [];
    for (const n of cards) {
      const v = n === src ? dst : n;
      if (!replaced.includes(v)) replaced.push(v);
    }
    return { ...a, personaCards: replaced };
  });
  return { accounts: changed ? next : accounts, changed };
}

/**
 * 统计某张卡被几个账号引用（UI 删除前提示用）。
 *
 * @param {Array<object>} accounts
 * @param {string} name
 * @returns {string[]} 引用了它的账号 QQ 列表
 */
export function accountsUsingCard(accounts, name) {
  const target = String(name ?? '').trim();
  if (!target || !Array.isArray(accounts)) return [];
  const out = [];
  for (const a of accounts) {
    const cards = Array.isArray(a?.personaCards) ? a.personaCards : [];
    if (cards.includes(target)) out.push(String(a?.qq ?? '?'));
  }
  return out;
}
