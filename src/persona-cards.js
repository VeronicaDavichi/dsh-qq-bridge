// 人设卡：多份命名的 markdown 文件（spec 010）。
//
// 为什么是文件不是数据库：
//   人设是「作品」不是「数据」。用户要能用编辑器直接改、用 git 跟踪、发给别人。
//   塞进 SQLite 就剥夺了这些能力。
//
// 为什么放 profile 目录：
//   插件在 profile 里是 **symlink** 指向开发目录。放插件目录会让
//   qqtest / desktop 两个 profile 共享同一批人设，互相污染。
//   配置本来就写在 profile 里，人设跟着配置走才一致。
import fs from 'node:fs/promises';
import path from 'node:path';

/** 单人设卡正文上限（64KB —— 人设再长也没意义，而且会挤爆上下文） */
export const MAX_CARD_BYTES = 64 * 1024;

/** 卡片名最大长度 */
export const MAX_NAME_CHARS = 64;

/**
 * 人设卡目录。
 * @param {string} profileDir
 * @returns {string}
 */
export function personasDir(profileDir) {
  return path.join(String(profileDir), 'qq-bridge', 'personas');
}

/**
 * 解析当前 DSH profile 的目录。
 *
 * ⚠️ 优先级顺序很关键（2026-11-25 实测踩坑）：
 *   ① `settings.prepareDocument()` —— 它返回**当前运行的 DSH** 的 patch 路径，
 *      这是唯一权威来源。`~/.dsh/profiles/<name>/cordis.patch.yml` 的 dirname
 *      就是 profile 目录。
 *   ② `DSH_PROFILE_DIR` 环境变量 —— **不能优先用它**：
 *      从别的 shell 手动 `dsh --profile qqtest` 启动时，这个变量会继承**外面那个**
 *      shell 的值（实测拿到了 desktop 的路径，人设卡就写到 desktop profile 里去了）。
 *   ③ `~/.dsh/profiles/<DSH_PROFILE>` —— 最后的兜底。
 *   ④ 都没有 → 抛错（调用方降级到内置人设）。
 *
 * @param {object} [deps]
 * @param {object} [deps.ctx]  Cordis ctx（用来 get('settings')）
 * @returns {Promise<string>}
 */
export async function resolveProfileDir(deps = {}) {
  // ① settings.prepareDocument()：最权威
  try {
    const settings = deps.ctx?.get?.('settings');
    if (settings?.prepareDocument) {
      const doc = await settings.prepareDocument();
      if (typeof doc === 'string' && doc.trim()) return path.dirname(doc.trim());
    }
  } catch {
    /* 服务没就绪，继续兜底 */
  }

  // ② 环境变量（可能是继承来的旧值，只作兜底）
  const env = String(process.env.DSH_PROFILE_DIR ?? '').trim();
  if (env) return env;

  // ③ 按 profile 名拼
  const profile = String(process.env.DSH_PROFILE ?? '').trim();
  if (profile) {
    const os = await import('node:os');
    return path.join(os.homedir(), '.dsh', 'profiles', profile);
  }

  throw new Error('定位不到 DSH profile 目录（settings 服务不可用，也没有 DSH_PROFILE_DIR）');
}

/**
 * 把一个用户输入的名字安全化成文件名基。
 *
 * 规则（每条都对应一种真实事故）：
 *   - 去掉路径分隔符与 Windows 非法字符 → 否则 `我的/人设` 会写到子目录里
 *   - 去掉开头的点 → 否则 `.hidden` 变成隐藏文件，列表里看不见
 *   - 合并连续空白 → `a  b` 和 `a b` 不该是两个文件
 *   - 截断到 64 字符 → 否则长名字在 Windows 上会超路径限制
 *   - 结果为空 → 抛错（调用方给人话提示）
 *
 * @param {string} raw
 * @returns {string} 不含 `.md` 的安全基名
 * @throws {Error} 名字为空时
 */
export function safeName(raw) {
  let s = String(raw ?? '').trim();
  // Windows 非法字符 + 路径分隔符
  s = s.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '');
  // 去掉所有的「..」（防目录穿越），再normalize 空白
  s = s.replace(/\.{2,}/g, '.');
  s = s.replace(/\s+/g, ' ').trim();
  // 开头的点会让文件变隐藏
  s = s.replace(/^\.+/, '').trim();
  // 结尾的点在 Windows 上会被吞掉，导致名字对不上
  s = s.replace(/\.+$/, '').trim();
  if (s.length > MAX_NAME_CHARS) s = s.slice(0, MAX_NAME_CHARS).trim();
  if (!s) throw new Error('人设名字不能为空（去掉特殊字符后什么都不剩了）');
  return s;
}

/**
 * 解析一张卡的绝对路径，并**双保险**确认它没跑出 personas 目录。
 *
 * @param {string} profileDir
 * @param {string} name
 * @returns {string}
 */
export function resolveCardPath(profileDir, name) {
  const base = safeName(name);
  const dir = path.resolve(personasDir(profileDir));
  const file = path.resolve(dir, `${base}.md`);
  // safeName 已经去掉了分隔符，这里再确认一次（防御式编程：万一 safeName 有漏）
  if (file !== path.join(dir, `${base}.md`) || !file.startsWith(dir + path.sep)) {
    throw new Error(`人名「${name}」解析出的路径不在 personas 目录内，已拒绝`);
  }
  return file;
}

/**
 * 列出所有卡片。
 *
 * 目录不存在 → 返回空数组（首次使用的正常情况，不报错）。
 *
 * @param {string} profileDir
 * @returns {Promise<Array<{ name: string, bytes: number, updatedAt: number }>>}
 */
export async function listCards(profileDir) {
  const dir = personasDir(profileDir);
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (e) {
    if (e?.code === 'ENOENT') return [];
    throw new Error(`读人设目录失败：${e?.message ?? e}`);
  }

  const out = [];
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    if (!ent.name.toLowerCase().endsWith('.md')) continue;
    const name = ent.name.slice(0, -3);
    if (!name) continue;
    try {
      const st = await fs.stat(path.join(dir, ent.name));
      out.push({ name, bytes: st.size, updatedAt: st.mtimeMs });
    } catch {
      /* 单个文件读不到（被占用/刚删）不该让整个列表失败 */
    }
  }
  // 按名字排，用户找起来有固定顺序
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/**
 * 读一张卡。
 * @param {string} profileDir
 * @param {string} name
 * @returns {Promise<string>}
 */
export async function readCard(profileDir, name) {
  const file = resolveCardPath(profileDir, name);
  try {
    const text = await fs.readFile(file, 'utf8');
    // 去掉 BOM（Windows 记事本会加）
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  } catch (e) {
    if (e?.code === 'ENOENT') throw new Error(`人设「${safeName(name)}」不存在`);
    throw new Error(`读人设「${safeName(name)}」失败：${e?.message ?? e}`);
  }
}

/**
 * 写一张卡。**原子写**（tmp + rename），防写一半断电留下半个文件。
 *
 * @param {string} profileDir
 * @param {string} name
 * @param {string} content
 * @param {{overwrite?: boolean, renameFrom?: string}} [opts]
 * @returns {Promise<{ name: string, bytes: number }>}
 */
export async function writeCard(profileDir, name, content, opts = {}) {
  const text = String(content ?? '');
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes > MAX_CARD_BYTES) {
    throw new Error(
      `人设内容太大（${Math.round(bytes / 1024)}KB），上限 ${MAX_CARD_BYTES / 1024}KB`,
    );
  }

  const base = safeName(name);
  const dir = personasDir(profileDir);
  await fs.mkdir(dir, { recursive: true });
  const file = resolveCardPath(profileDir, base);

  // 改名场景：记下旧文件，**最后**再删（而不是先 rename 过来）
  //
  // ⚠️ 2026-11-25 实测：先 `rename(旧, 新)` 再 `rename(tmp, 新)`，
  // 第二步在 Windows 上偶发 EPERM（目标文件刚被创建、可能被杀软/索引占用）。
  // 改成「写新 → 删旧」的顺序，两步都只碰不同的文件，稳。
  const from = String(opts.renameFrom ?? '').trim();
  const fromBase = from ? safeName(from) : '';
  const fromFile = fromBase && fromBase !== base ? resolveCardPath(profileDir, fromBase) : '';

  // 新建且不允许覆盖时，先查存在性（改名场景不算新建，跳过）
  if (opts.overwrite !== true && !fromFile) {
    const exists = await fs.access(file).then(() => true).catch(() => false);
    if (exists) {
      throw new Error(`人设「${base}」已存在（换个名字，或从列表里点开编辑）`);
    }
  }

  const tmp = path.join(dir, `.${base}.${process.pid}.${Date.now().toString(36)}.tmp`);
  try {
    await fs.writeFile(tmp, text, 'utf8');
    await fs.rename(tmp, file);
  } catch (e) {
    // 失败时自己清掉临时文件，否则 personas/ 里会永久留着 .tmp
    try {
      await fs.unlink(tmp);
    } catch {
      /* 已经没了 */
    }
    throw new Error(`写人设「${base}」失败：${e?.message ?? e}`);
  }

  // 新文件写好了，再删旧的（失败只记不抛 —— 新内容已经落盘，旧文件留着不算错）
  if (fromFile) {
    try {
      await fs.unlink(fromFile);
    } catch {
      /* 旧文件可能已经不在了 */
    }
  }

  return { name: base, bytes };
}

/**
 * 删一张卡。
 *
 * 不存在不报错（幂等）—— 用户在别处删了再过来说要删，不该给他一个错误。
 *
 * @param {string} profileDir
 * @param {string} name
 * @returns {Promise<{ deleted: boolean }>}
 */
export async function deleteCard(profileDir, name) {
  const file = resolveCardPath(profileDir, name);
  try {
    await fs.unlink(file);
    return { deleted: true };
  } catch (e) {
    if (e?.code === 'ENOENT') return { deleted: false };
    throw new Error(`删人设失败：${e?.message ?? e}`);
  }
}

/**
 * 把多张卡的正文拼成一段人设。
 *
 * 账号级可以挂多张卡（比如「语气」「禁忌」「背景」各一张），按顺序拼。
 * 单张读不出来就跳过（不因为一张坏卡让整个账号没设）。
 *
 * @param {string} profileDir
 * @param {string[]} names
 * @returns {Promise<{ text: string, used: string[], missing: string[] }>}
 */
export async function composeCards(profileDir, names) {
  const list = Array.isArray(names) ? names : [];
  const parts = [];
  const used = [];
  const missing = [];
  for (const raw of list) {
    const name = String(raw ?? '').trim();
    if (!name) continue;
    try {
      const text = await readCard(profileDir, name);
      if (text.trim()) {
        parts.push(text.trim());
        used.push(name);
      }
    } catch {
      missing.push(name);
    }
  }
  return { text: parts.join('\n\n---\n\n'), used, missing };
}
