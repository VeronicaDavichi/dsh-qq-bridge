// Workspace 管理（001 机制 6）。
//
// 目标：每个机器人账号一个 Workspace，标题 `QQ:昵称（QQ号）`。
// 会话挂到 Workspace 下，侧栏才不会全堆在「未分组」。
//
// 关键：workspace 是按 **canonical cwd** 索引的 —— agent 创建时必须传
// `meta.cwd` 指向该目录，session 才会归到这个 workspace 下。
import fs from 'node:fs';
import path from 'node:path';

/**
 * @param {object} registry            ctx.workspaceRegistry
 * @param {object} opts
 * @param {string} opts.rootDir        Workspace 根目录（会在其下按账号建子目录）
 * @param {string} opts.accountQQ
 * @param {string} opts.accountName
 * @param {(msg: string) => void} opts.log
 * @returns {Promise<{dir: string, title: string, workspace: object} | null>}
 */
export async function ensureAccountWorkspace(registry, opts) {
  const { rootDir, accountQQ, accountName, log } = opts;
  if (!registry) {
    log?.('[workspace] 没有 workspaceRegistry 服务');
    return null;
  }
  if (!accountQQ) {
    log?.('[workspace] 没有账号 QQ，跳过');
    return null;
  }

  const dir = path.join(rootDir, String(accountQQ));
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (e) {
    log?.(`[workspace] 创建目录失败 ${dir}：${e?.message ?? e}`);
    return null;
  }

  // 标题格式：QQ:昵称（QQ号）
  const name = String(accountName ?? '').trim();
  const title = name ? `QQ:${name}（${accountQQ}）` : `QQ:${accountQQ}`;

  try {
    const ws = await registry.create(dir, title);
    // create 对已存在的目录不会改标题，需要显式 setTitle
    if (ws && typeof ws.setTitle === 'function' && ws.title !== title) {
      await ws.setTitle(title);
    }
    log?.(`[workspace] ${title}  @ ${dir}`);
    return { dir, title, workspace: ws };
  } catch (e) {
    log?.(`[workspace] 创建失败：${e?.message ?? e}`);
    return null;
  }
}
