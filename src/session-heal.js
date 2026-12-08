// 「空壳会话目录」自检 —— 2026-12-08 连续踩两次的真坑。
//
// ## 现象
//
// 群里 @ 了机器人，日志里 `agents.create()` 成功、`turn=1 step=0` 抛：
//
// ```
// session "qqtest-…-g-485490399" is already owned by an active write handle
// ```
//
// **重发也没用**，而且看不出原因。
//
// ## 根因
//
// `/qq-bridge/session-reset` 删掉了 `session.v4.jsonl.zstd`，但**留下空目录**。
// DSH 的 session-persistence 只看目录是否存在：
//
// - `agents.create()` 认为「会话已存在」→ 走已有会话的路径 → 成功
// - 第一次 turn `claimWrite(id)`：`writers` 里已经有这条 id ⇒ 抛 `SessionAlreadyOwnedError`
//
// 于是形成死循环：坏目录在 → create 成功 → turn 失败 → 目录还在 → 下次继续失败。
//
// ## 修法
//
// 创建 agent 之前自检：目录存在但**里面没有任何文件** ⇒ 删掉。
//
// ⚠️ 只删**完全空**的目录。有文件的一律不动 ——
// 宁可让用户看到报错，也不能误删历史。
//
// @see docs/troubleshooting.md
import fs from 'node:fs';
import path from 'node:path';

/**
 * 扫 `sessionsRoot` 下所有工作区目录，删掉 `<workspace>/<sessionId>` 这种**空**目录。
 *
 * @param {object} opts
 * @param {string} opts.sessionsRoot  例如 `~/.dsh/sessions`
 * @param {string} opts.sessionId     例如 `qqtest-2751722562-g-485490399`
 * @param {(msg: string) => void} [opts.log]
 * @returns {{ removed: string[], checked: number, errors: string[] }}
 */
export function healEmptySessionDirs(opts) {
  const { sessionsRoot, sessionId, log } = opts ?? {};
  const removed = [];
  const errors = [];
  let checked = 0;

  if (!sessionsRoot || !sessionId) {
    return { removed, checked, errors: ['sessionsRoot 或 sessionId 为空'] };
  }

  /** @type {import('node:fs').Dirent[]} */
  let workspaces;
  try {
    workspaces = fs.readdirSync(sessionsRoot, { withFileTypes: true });
  } catch {
    // 没有 sessions 根目录（全新环境）—— 不是错误
    return { removed, checked, errors };
  }

  for (const ws of workspaces) {
    if (!ws.isDirectory()) continue;
    const candidate = path.join(sessionsRoot, ws.name, sessionId);
    checked++;

    /** @type {import('node:fs').Dirent[]} */
    let entries;
    try {
      entries = fs.readdirSync(candidate, { withFileTypes: true });
    } catch {
      // 这条路径下没有这个会话 —— 绝大多数情况走这里
      continue;
    }

    const files = entries.filter((e) => e.isFile());
    if (files.length > 0) continue; // 有内容，绝不碰

    try {
      fs.rmSync(candidate, { recursive: true, force: true });
      removed.push(candidate);
      log?.(`[heal] 清掉空壳会话目录 ${candidate}（reset 只删了文件、留下空目录）`);
    } catch (e) {
      errors.push(`${candidate}: ${e?.message ?? e}`);
      log?.(`[heal] 删空目录失败：${e?.message ?? e}`);
    }
  }

  return { removed, checked, errors };
}
