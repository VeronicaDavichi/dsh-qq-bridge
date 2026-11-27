// 本地静态服务：把 docs/ 下的表情打分页托管出来，供**真实浏览器**打开。
//
// 为什么需要它：`present` 出来的 HTML 在 DSH 的预览沙箱里，**脚本被禁用**，
// 打分页的交互（点分类、导 JSON）全都靠 JS，所以在预览里“点不了一点”。
// 2026-11-27 主人反馈的正是这个。
//
// 安全边界（故意收得很紧）：
//   - 只监听 127.0.0.1（不对外）
//   - **只允许访问 docs/ 下以 .html/.json 结尾的文件**，路径穿越一律拒绝
//   - 不提供目录列表以外的写入能力（纯只读静态）
//   - 只读，GET/HEAD
//
// 跑法：node scripts/serve-docs.mjs [port]
//      默认 8899
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.argv[2] || 8899);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', 'docs');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
};

const ALLOW_EXT = new Set(['.html', '.json', '.css', '.png', '.jpg', '.jpeg', '.svg']);

const server = http.createServer((req, res) => {
  const method = String(req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('只支持 GET/HEAD');
    return;
  }

  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(String(req.url ?? '/'), 'http://localhost').pathname);
  } catch {
    res.writeHead(400).end('bad url');
    return;
  }
  if (urlPath === '/' || urlPath === '') {
    // 首页给个清单，方便直接点进去
    const files = fs
      .readdirSync(root)
      .filter((f) => f.endsWith('.html'))
      .sort();
    const links = files.map((f) => `<li><a href="/${f}">${f}</a></li>`).join('');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      `<!doctype html><meta charset="utf-8"><title>docs</title>` +
        `<style>body{font:14px/1.7 system-ui;background:#0d1117;color:#e6edf3;padding:24px}` +
        `a{color:#58a6ff}li{margin:4px 0}</style><h3>docs/ 下的页面</h3><ul>${links}</ul>`,
    );
    return;
  }

  // 路径穿越防护：resolve 之后必须仍在 root 之内
  const target = path.resolve(root, '.' + urlPath);
  if (!target.startsWith(root + path.sep) && target !== root) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('越界了');
    return;
  }
  const ext = path.extname(target).toLowerCase();
  if (!ALLOW_EXT.has(ext)) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`只允许 ${[...ALLOW_EXT].join(' / ')}`);
    return;
  }
  let st;
  try {
    st = fs.statSync(target);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('没有这个文件');
    return;
  }
  if (!st.isFile()) {
    res.writeHead(404).end('不是文件');
    return;
  }

  res.writeHead(200, {
    'content-type': MIME[ext] || 'application/octet-stream',
    'content-length': st.size,
    'cache-control': 'no-store',
  });
  if (method === 'HEAD') {
    res.end();
    return;
  }
  fs.createReadStream(target).pipe(res);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`✅ docs 已托管：http://127.0.0.1:${PORT}/`);
  console.log(`   打分页：http://127.0.0.1:${PORT}/sticker-rating-505456846.html`);
  console.log(`   对照页：http://127.0.0.1:${PORT}/sticker-review-505456846.html`);
  console.log('   只读、只在 127.0.0.1、只放 docs/ 下的页面');
});
