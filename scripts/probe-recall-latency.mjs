// 004 Task 0.1：量 `memory_recall` 的真实延迟。
//
// ## 为什么要自己的探针
//
// 004 要做的是「代码替模型 recall」，所以必须知道一次 recall 到底多慢。
// README 里的说法是「1~2 秒」，但那是一年前探针的数字，得重测。
//
// ## 为什么不用单次 bash 调用去量
//
// 单次 `wsl ... <<< 请求` 每次都要重新付「WSL 启动 + Python 导入」的固定成本，
// 那**不是** DSH 的真实场景 —— DSH 的 MCP client 是**常驻一个子进程**，
// 启动成本只付一次，之后每次 recall 只算「一次往返」。
//
// 所以这里保持进程活着，先握手，再连续发 N 次 tools/call，逐次计时。
//
// 用法：
//   node scripts/probe-recall-latency.mjs [namespace] [次数]
// 例：
//   node scripts/probe-recall-latency.mjs qq-group-995137175 5

import { spawn } from 'node:child_process';

const NS = process.argv[2] ?? 'qq-test-probe';
const TIMES = Math.max(1, Number(process.argv[3] ?? 5));

const CMD =
  `cd /mnt/e/PycharmProjects/amarantine/back_end && ` +
  `MEMORY_NAMESPACE=${NS} ` +
  `exec .venv-linux/bin/python3 -m memory.entrypoints.mcp_stdio`;

const child = spawn('wsl', ['-d', 'Ubuntu2204', '--exec', 'bash', '-lc', CMD], {
  stdio: ['pipe', 'pipe', 'pipe'],
});

let buf = '';
/** @type {Map<number, (msg:any)=>void>} */
const pending = new Map();
let nextId = 1;

child.stdout.on('data', (d) => {
  buf += d.toString('utf8');
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    const cb = pending.get(msg.id);
    if (cb) { pending.delete(msg.id); cb(msg); }
  }
});

let stderr = '';
child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });

function send(method, params) {
  const id = nextId++;
  const msg = { jsonrpc: '2.0', id, method, params };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`超时 30s：${method}`));
    }, 30000);
    pending.set(id, (m) => { clearTimeout(timer); resolve(m); });
    child.stdin.write(JSON.stringify(msg) + '\n');
  });
}

function notify(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
}

async function callTool(name, args) {
  const t0 = performance.now();
  const r = await send('tools/call', { name, arguments: args });
  const ms = performance.now() - t0;
  return { ms, r };
}

function pct(arr, p) {
  const a = [...arr].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.max(0, Math.ceil((p / 100) * a.length) - 1))];
}

const fail = (m) => { console.error(`  ❌ ${m}`); try { child.kill(); } catch {} process.exit(1); };

try {
  console.log(`\n  namespace = ${NS}   次数 = ${TIMES}\n`);

  // ① 冷启动（含 WSL + Python 导入）
  const tBoot = performance.now();
  const init = await send('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'probe-recall-latency', version: '1' },
  });
  const bootMs = performance.now() - tBoot;
  if (init.error) fail(`initialize 失败：${JSON.stringify(init.error)}`);
  console.log(`  冷启动（首次 initialize）：${bootMs.toFixed(0)} ms`);
  console.log(`  服务端：${JSON.stringify(init.result?.serverInfo)}\n`);
  notify('notifications/initialized');

  // ② 预热一次（第一次 tools/call 常含懒加载）
  const warm = await callTool('memory_recall', { query: '预热', token_budget: 200 });
  console.log(`  预热一次：${warm.ms.toFixed(0)} ms  isError=${!!warm.r.error}`);

  // ③ 正式计时
  const queries = [
    '上次说的那个项目',
    '主人喜欢什么',
    '报告交了吗',
    '之前那个约定',
    '记不记得',
  ];
  const times = [];
  console.log('\n  逐次：');
  for (let i = 0; i < TIMES; i++) {
    const q = queries[i % queries.length];
    const { ms, r } = await callTool('memory_recall', { query: q, token_budget: 800 });
    times.push(ms);
    const err = r.error ? ` error=${JSON.stringify(r.error).slice(0, 60)}` : '';
    const isErr = r.result?.isError ? ' isError=true' : '';
    const len = JSON.stringify(r.result ?? '').length;
    console.log(`    #${i + 1}  ${ms.toFixed(0)} ms  「${q}」  返回 ${len} 字节${err}${isErr}`);
  }

  console.log('\n  统计：');
  console.log(`    P50 = ${pct(times, 50).toFixed(0)} ms`);
  console.log(`    P95 = ${pct(times, 95).toFixed(0)} ms`);
  console.log(`    min = ${Math.min(...times).toFixed(0)} / max = ${Math.max(...times).toFixed(0)} ms`);
  console.log(`    → 建议超时闸（P95 × 2）= ${(pct(times, 95) * 2).toFixed(0)} ms\n`);
} catch (e) {
  fail(String(e?.message ?? e));
} finally {
  if (stderr.trim()) {
    console.log('  --- 服务端 stderr（前 400 字）---');
    console.log('  ' + stderr.trim().slice(0, 400).replace(/\n/g, '\n  '));
  }
  try { child.kill(); } catch {}
}
