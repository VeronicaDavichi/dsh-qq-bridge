import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const base = process.argv[2];
const dirs = fs.readdirSync(base).filter((d) => d.startsWith('qqtest'));

for (const d of dirs) {
  const f = path.join(base, d, 'session.v4.jsonl.zstd');
  if (!fs.existsSync(f)) continue;
  const txt = zlib.zstdDecompressSync(fs.readFileSync(f)).toString('utf8');
  const lines = txt.split(/\r?\n/).filter(Boolean);
  console.log('════════', d, '════════');

  for (const line of lines) {
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    if (ev.type !== 'system/message' && ev.type !== 'user/message') continue;
    const m = ev.data?.message ?? ev.data;
    const blocks = (m?.content ?? []).filter((b) => b?.type === 'text');
    const text = blocks.map((b) => b.text).join('\n');
    console.log(`\n── ${ev.type}  seq=${ev.seq}  长度=${text.length} ──`);
    if (ev.type === 'system/message') {
      console.log(text.slice(0, 3000));
    } else {
      console.log(text.slice(0, 400));
    }
  }
  console.log('');
}
