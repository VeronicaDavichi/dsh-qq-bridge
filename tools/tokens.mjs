import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const dir = process.argv[2] ?? 'C:/Users/EDY/.dsh/sessions/--E-NodeProjects-dsh-qq-bridge-workspaces-2751722562--/qqtest-g-914841492';
const f = path.join(dir, 'session.v4.jsonl.zstd');
if (!fs.existsSync(f)) {
  console.error('找不到:', f);
  process.exit(1);
}

const text = zlib.zstdDecompressSync(fs.readFileSync(f)).toString('utf8');
const lines = text.split(/\r?\n/).filter(Boolean);
console.log('事件总数:', lines.length);
console.log('');

let totalInput = 0;
let totalOutput = 0;
let turns = 0;
const rows = [];

for (const line of lines) {
  let ev;
  try { ev = JSON.parse(line); } catch { continue; }
  if (ev.type === 'turn/end') turns++;
  if (ev.type !== 'assistant/message') continue;
  const u = ev.data?.usage;
  if (!u) continue;
  totalInput += u.inputTokens ?? 0;
  totalOutput += u.outputTokens ?? 0;
  rows.push({
    seq: ev.seq,
    turn: ev.data?.turn,
    step: ev.data?.step,
    in: u.inputTokens,
    out: u.outputTokens,
    cacheRead: u.cacheReadTokens ?? 0,
    reasoning: u.reasoningTokens ?? 0,
  });
}

console.log('=== 每步 token ===');
for (const r of rows) {
  const cachePct = r.in ? Math.round((r.cacheRead / r.in) * 100) : 0;
  console.log(
    `  turn=${String(r.turn).padStart(2)} step=${String(r.step).padStart(2)}  ` +
    `in=${String(r.in).padStart(6)}  out=${String(r.out).padStart(5)}  ` +
    `cache=${String(r.cacheRead).padStart(6)}(${cachePct}%)  reasoning=${r.reasoning}`,
  );
}

console.log('');
console.log(`轮数: ${turns}  步骤: ${rows.length}`);
console.log(`累计输入: ${totalInput} tok`);
console.log(`累计输出: ${totalOutput} tok`);
if (rows.length) {
  const last = rows[rows.length - 1];
  console.log(`最后一次输入: ${last.in} tok  ← 这就是「上下文长度」`);
}
