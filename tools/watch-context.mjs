// 实时监控 QQ 会话的上下文增长。
//
// 用法：
//   node tools/watch-context.mjs                 # 监控默认测试会话
//   node tools/watch-context.mjs <session目录>    # 指定
//   node tools/watch-context.mjs --interval 3000
//
// 观察点：每轮的**总输入 token** = inputTokens + cacheReadTokens
// （DeepSeek 的 usage 把缓存命中的部分单独计，两者相加才是真实上下文长度）
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const DEFAULT_DIR =
  'C:/Users/EDY/.dsh/sessions/--E-NodeProjects-dsh-qq-bridge-workspaces-2751722562--/qqtest-g-914841492';

const args = process.argv.slice(2);
let dir = DEFAULT_DIR;
let interval = 3000;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--interval') interval = Number(args[++i]) || 3000;
  else dir = args[i];
}

const file = path.join(dir, 'session.v4.jsonl.zstd');

function readUsage() {
  if (!fs.existsSync(file)) return null;
  let text;
  try {
    text = zlib.zstdDecompressSync(fs.readFileSync(file)).toString('utf8');
  } catch {
    return null; // 正在写入，下次再读
  }
  const rows = [];
  let msgCount = 0;
  let surfaceNodes = 0;
  for (const line of text.split(/\r?\n/).filter(Boolean)) {
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    if (ev.type === 'user/message' || ev.type === 'assistant/message') msgCount++;
    if (ev.type === 'assistant/message' && ev.data?.usage) {
      const u = ev.data.usage;
      rows.push({
        seq: ev.seq,
        turn: ev.data?.turn,
        step: ev.data?.step,
        input: u.inputTokens ?? 0,
        cache: u.cacheReadTokens ?? 0,
        out: u.outputTokens ?? 0,
        total: (u.inputTokens ?? 0) + (u.cacheReadTokens ?? 0),
      });
    }
  }
  return { rows, msgCount, bytes: fs.statSync(file).size };
}

const t0 = Date.now();
let lastLen = -1;
console.log(`监控: ${file}`);
console.log(`间隔: ${interval}ms    （Ctrl+C 退出）`);
console.log('');

const timer = setInterval(() => {
  const u = readUsage();
  if (!u) return;
  if (u.rows.length === lastLen) return; // 没有新数据，不刷屏
  lastLen = u.rows.length;

  const last = u.rows[u.rows.length - 1];
  if (!last) return;

  const sec = ((Date.now() - t0) / 1000).toFixed(0);
  const cachePct = last.total ? Math.round((last.cache / last.total) * 100) : 0;
  console.log(
    `[+${String(sec).padStart(4)}s] turn=${String(last.turn).padStart(3)} ` +
    `上下文=${String(last.total).padStart(7)} tok ` +
    `(新 ${String(last.input).padStart(5)} + 缓存 ${String(last.cache).padStart(7)} = ${cachePct}%) ` +
    `输出=${last.out} 消息数=${u.msgCount} 文件=${u.bytes}B`,
  );
}, interval);

process.on('SIGINT', () => {
  clearInterval(timer);
  const u = readUsage();
  if (u?.rows.length) {
    const max = u.rows.reduce((a, b) => (b.total > a.total ? b : a), u.rows[0]);
    console.log('');
    console.log(`峰值上下文: ${max.total} tok（turn=${max.turn}）`);
  }
  process.exit(0);
});
