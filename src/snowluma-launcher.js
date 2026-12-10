// SnowLuma 启动器 —— 让插件自己拉起 QQ 连接层。
//
// ## 为什么要有这个（2026-12-10 主人）
//
// 原话：「我有点难受能不能直接在插件里面拉起 snowluma，
//        不用我主动开一个 terminal 来开」
//
// 每次调试都要：开一个终端 → cd 到 SnowLuma 目录 → node index.mjs
// → 等它起来 → 再去群里试。这一步纯机械，不该占用人。
//
// ## 为什么路径让用户在配置里填
//
// SnowLuma 装在哪儿是**环境事实**，不是代码能猜的。
// 硬编码 `D:\Programs\SnowLuma-2.4.2` 在别人机器上必然错，
// 而且用户升级版本换了目录也会错。
//
// ## 安全边界（这里必须保守）
//
// - **只启动配置里指定的那个目录里的 index.mjs**，不接受任意命令
// - **只停止自己启动的那个进程**（记 PID）。用户在别处开的 SnowLuma 不碰 ——
//   那可能是他用 WebUI 精细调过的实例，杀了会丢状态
// - 路径不存在 / 没有 index.mjs ⇒ 明确报错，不猜、不模糊
//
// @see docs/troubleshooting.md
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** 判定「看起来像 SnowLuma 安装目录」需要的文件 */
export const REQUIRED_FILE = 'index.mjs';

/**
 * 校验一个路径是否像 SnowLuma 安装目录。
 *
 * @param {string} dir
 * @returns {{ ok: boolean, reason?: string, entry?: string }}
 */
export function checkInstallDir(dir) {
  const d = String(dir ?? '').trim();
  if (!d) return { ok: false, reason: '没配置 SnowLuma 安装目录' };

  let st;
  try {
    st = fs.statSync(d);
  } catch {
    return { ok: false, reason: `目录不存在：${d}` };
  }
  if (!st.isDirectory()) return { ok: false, reason: `不是目录：${d}` };

  const entry = path.join(d, REQUIRED_FILE);
  if (!fs.existsSync(entry)) {
    return { ok: false, reason: `目录里没有 ${REQUIRED_FILE}，看着不像 SnowLuma：${d}` };
  }
  return { ok: true, entry };
}

/**
 * 判断某个端口上是否有东西在监听（同步、不连网络）。
 *
 * 比起「TCP 连一下」的好处：不会在目标没起时留下噪声日志；
 * 缺点是只能看「有没有监听」，不能看「是不是 SnowLuma」——
 * 所以调用方要结合多条证据判断。
 *
 * @param {number} port
 * @returns {Promise<boolean>}
 */
export async function isPortListening(port) {
  const net = await import('node:net');
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port });
    const done = (v) => {
      try {
        sock.destroy();
      } catch {
        /* 已毁 */
      }
      resolve(v);
    };
    sock.setTimeout(800);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
  });
}

/**
 * 启动 SnowLuma。
 *
 * @param {object} opts
 * @param {string} opts.dir        安装目录（配置里填的）
 * @param {string} [opts.nodeBin]  node 可执行路径（默认 'node'）
 * @param {string} opts.logFile    把 stdout/stderr 重定向到这里
 * @param {(m: string) => void} [opts.log]
 * @returns {Promise<{ ok: boolean, pid?: number, error?: string }>}
 */
export async function startSnowLuma(opts) {
  const { dir, logFile } = opts ?? {};
  const log = opts?.log ?? (() => {});

  const checked = checkInstallDir(dir);
  if (!checked.ok) return { ok: false, error: checked.reason };

  // 日志目录必须存在，否则 spawn 的 fd 打不开（会静默失败）
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
  } catch (e) {
    return { ok: false, error: `建日志目录失败：${String(e?.message ?? e)}` };
  }

  let out;
  try {
    out = fs.openSync(logFile, 'a');
  } catch (e) {
    return { ok: false, error: `打不开日志文件：${String(e?.message ?? e)}` };
  }

  try {
    const child = spawn(opts.nodeBin || 'node', [REQUIRED_FILE], {
      cwd: dir,
      // ⚠️⚠️ **绝对不能用 `detached: true`**（2026-12-10 真机踩到）。
      //
      //    Windows 上 `detached` 会创建**新的控制台组**，而 `windowsHide`
      //    对它无效 —— 结果就是点一下「启动」，屏幕上弹出两个空白的
      //    `node.exe` 控制台窗口，带着闪烁的光标，看起来像程序卡住了。
      //
      //    实测对照（用 conhost 数量做判据，因为控制台窗口属于 conhost、
      //    不属于进程，`MainWindowHandle` 测不出来）：
      //      detached:true  + windowsHide  → conhost +1  ❌ 弹窗
      //      detached:false + windowsHide  → conhost +0  ✅ 干净
      //      cmd /c start /b               → conhost +1  ❌ 弹窗
      //      PowerShell Start-Process      → 超时，不可用
      //
      //    代价：不再是独立进程组。但 Windows 上父进程退出**不会**自动杀掉
      //    子进程，SnowLuma 照样活着（只是从「独立」变成「孤儿」）。
      detached: false,
      // 把输出接进日志文件，而不是 pipe —— pipe 会随父进程消失而断，
      // 而且没人读 pipe 时子进程写满缓冲会被阻塞
      stdio: ['ignore', out, out],
      // 这一条**必须留着**：没有它 node.exe 会自己开一个控制台
      windowsHide: true,
    });

    child.unref();

    log(`[snowluma] 已启动 pid=${child.pid}，日志 → ${logFile}`);
    return { ok: true, pid: child.pid };
  } catch (e) {
    return { ok: false, error: `启动失败：${String(e?.message ?? e)}` };
  } finally {
    try {
      fs.closeSync(out);
    } catch {
      /* 已关 */
    }
  }
}

/**
 * 停止一个**我们自己启动的**进程。
 *
 * ⚠️ 只会杀传进来的这个 pid。调用方必须只传自己记录的那个，
 * 绝不能「按进程名杀 node」—— 用户可能同时开着别的 node 程序（包括 DSH 自己）。
 *
 * 实测（2026-12-10）：SnowLuma 启动后会自己 fork 一个子进程
 * （`Node integrity: pid=...` 那行就是它）。好消息是父进程被 kill 之后
 * 子进程也会跟着退出 —— 所以这里不用 `taskkill /T` 杀树。
 * 如果哪天发现停完还有残留，再补杀树逻辑（那时要小心别按进程名杀）。
 *
 * @param {number} pid
 * @returns {{ ok: boolean, error?: string }}
 */
export function stopByPid(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return { ok: false, error: '没有记录到 PID' };
  try {
    process.kill(n);
    return { ok: true };
  } catch (e) {
    if (e?.code === 'ESRCH') return { ok: true }; // 已经没了，也算停成功
    return { ok: false, error: String(e?.message ?? e) };
  }
}

/**
 * 这个 pid 还活着吗？
 *
 * @param {number} pid
 * @returns {boolean}
 */
export function isAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (e) {
    return e?.code === 'EPERM'; // 存在但没权限 → 活着
  }
}
