import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const base = process.argv[2];
const dirs = fs.readdirSync(base).filter((d) => d.startsWith('qqtest'));

for (const d of dirs) {
  const f = path.join(base, d, 'session.v4.jsonl.zstd');
  if (!fs.existsSync(f)) continue;
  const txt = zlib.zstdDecompressSync(fs.readFileSync(f)).toString('utf8');
  console.log('════════', d, '════════');
  for (const line of txt.split(/\r?\n/).filter(Boolean)) {
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }

    if (ev.type === 'system/message') {
      const m = ev.data?.message ?? ev.data;
      const text = (m?.content ?? []).filter((b) => b?.type === 'text').map((b) => b.text).join('\n');
      console.log(`\n── system/message  (${text.length} 字符) ──`);
      console.log(text);
    }
    if (ev.type === 'user/message') {
      const text = (ev.data?.content ?? []).filter((b) => b?.type === 'text').map((b) => b.text).join('\n');
      console.log(`\n── user/message  (${text.length} 字符) ──`);
      console.log(text.slice(0, 300));
    }
    if (ev.type === 'assistant/message') {
      const m = ev.data?.message ?? ev.data;
      const text = (m?.content ?? []).filter((b) => b?.type === 'text').map((b) => b.text).join('');
      const blocks = (m?.content ?? []).map((b) => b?.type);
      console.log(`\n── assistant/message  (${text.length} 字符) blocks=${JSON.stringify(blocks)} ──`);
      console.log(JSON.stringify(text.slice(0, 500)));
    }
  }
  console.log('');
}
