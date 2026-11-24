import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const dir = process.argv[2];
const f = path.join(dir, 'session.v4.jsonl.zstd');
const text = zlib.zstdDecompressSync(fs.readFileSync(f)).toString('utf8');

let hidden = 0;
let hiddenSummary = 0;
let userReal = 0;
let assistant = 0;
const rows = [];

for (const line of text.split(/\r?\n/).filter(Boolean)) {
  let ev;
  try { ev = JSON.parse(line); } catch { continue; }
  if (ev.type !== 'user/message') continue;
  const id = String(ev.data?.id ?? '');
  const isHidden = id.startsWith('qq-hidden-');
  const isSummary = id.startsWith('qq-hidden-summary-');
  if (isSummary) hiddenSummary++;
  else if (isHidden) hidden++;
  else userReal++;
  rows.push({ seq: ev.seq, id: id.slice(0, 32), kind: isSummary ? 'summary' : isHidden ? 'hidden' : 'real' });
}

console.log('=== user/message 节点 ===');
for (const r of rows) console.log(`  seq=${String(r.seq).padStart(3)}  ${r.kind.padEnd(8)} ${r.id}`);
console.log('');
console.log(`隐藏层(未压): ${hidden}`);
console.log(`已压成摘要:  ${hiddenSummary}`);
console.log(`真实用户消息: ${userReal}`);
