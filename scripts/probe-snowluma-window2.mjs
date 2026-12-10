// 用「检查 conhost 数量」来判定有没有弹控制台窗口。
//
// ## 为什么上一个探针失败
//
// 第一版用 `Get-Process -Id <pid>` 的 `MainWindowHandle` 判断，
// 三种方案全部报「无窗口」—— 但主人截图里明明弹了两个窗口。
//
// 原因：**控制台窗口不属于进程本身，属于 conhost.exe**。
// 控制台进程的 MainWindowHandle 常常是 0，所以那个指标根本测不出弹窗。
//
// 现在的判据：**数 conhost.exe 的增量**。每多一个控制台窗口就多一个 conhost。
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DIR = 'D:/Programs/SnowLuma-2.4.2';
const NODE_BIN = process.execPath;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-probe2-'));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function countConsoles() {
  try {
    const out = execFileSync(
      'powershell',
      ['-NoProfile', '-Command', "(Get-Process conhost -ErrorAction SilentlyContinue | Measure-Object).Count"],
      { encoding: 'utf8', windowsHide: true, timeout: 8000 },
    ).trim();
    return Number(out) || 0;
  } catch {
    return -1;
  }
}

function killAll() {
  try {
    execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'index\\.mjs' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 10000 },
    );
  } catch {
    /* ignore */
  }
}

const plans = [
  {
    name: 'A 当前实现：detached + windowsHide + stdio 文件',
    run() {
      const log = fs.openSync(path.join(TMP, 'a.log'), 'a');
      const c = spawn(NODE_BIN, ['index.mjs'], {
        cwd: DIR,
        detached: true,
        stdio: ['ignore', log, log],
        windowsHide: true,
      });
      c.unref();
      return c.pid;
    },
  },
  {
    name: 'B PowerShell Start-Process -WindowStyle Hidden',
    run() {
      const out = path.join(TMP, 'b.out');
      const err = path.join(TMP, 'b.err');
      const ps = [
        `$p = Start-Process -FilePath '${NODE_BIN.replace(/'/g, "''")}'`,
        `-ArgumentList 'index.mjs'`,
        `-WorkingDirectory '${DIR.replace(/'/g, "''")}'`,
        `-WindowStyle Hidden`,
        `-RedirectStandardOutput '${out.replace(/'/g, "''")}'`,
        `-RedirectStandardError '${err.replace(/'/g, "''")}'`,
        '-PassThru',
        '-ErrorAction Stop;',
        'Write-Output $p.Id',
      ].join(' ');
      const r = execFileSync('powershell', ['-NoProfile', '-Command', ps], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 15000,
      }).trim();
      return Number(r) || 0;
    },
  },
  {
    name: 'D 不 detached + windowsHide + stdio 文件',
    run() {
      const log = fs.openSync(path.join(TMP, 'd.log'), 'a');
      const c = spawn(NODE_BIN, ['index.mjs'], {
        cwd: DIR,
        // ⚠️ 关键：不 detached。Windows 上 detached 会创建新控制台组，
        //    windowsHide 对它无效（实测 conhost +1）。
        detached: false,
        stdio: ['ignore', log, log],
        windowsHide: true,
      });
      c.unref();
      return c.pid;
    },
  },
  {
    name: 'C cmd /c start "" /b（显式不建窗口）',
    run() {
      const c = spawn(
        'cmd.exe',
        ['/c', 'start', '""', '/b', NODE_BIN, 'index.mjs'],
        { cwd: DIR, detached: true, stdio: 'ignore', windowsHide: true },
      );
      c.unref();
      return c.pid;
    },
  },
];

console.log('  基线 conhost 数：' + countConsoles());

const results = [];
for (const p of plans) {
  killAll();
  await wait(1500);
  const before = countConsoles();

  let pid = 0;
  let err = '';
  try {
    pid = p.run();
  } catch (e) {
    err = String(e?.message ?? e).slice(0, 100);
  }
  await wait(7000);

  const after = countConsoles();
  const delta = after - before;
  results.push({ name: p.name, pid, delta, err, before, after });
  console.log(`\n  【${p.name}】pid=${pid}`);
  console.log(`    conhost: ${before} → ${after}  Δ=${delta}  ${err ? '错误: ' + err : ''}`);
  console.log(`    ${err ? '⚠️ 启动失败' : delta > 0 ? '❌ 弹了控制台窗口' : '✅ 没弹窗口'}`);
}

killAll();
console.log('\n=== 结论 ===');
for (const r of results) {
  const verdict = r.err ? '⚠️ 失败' : r.delta > 0 ? `❌ 弹窗（+${r.delta}）` : '✅ 干净';
  console.log(`  ${verdict}  ${r.name}`);
}

fs.rmSync(TMP, { recursive: true, force: true });
