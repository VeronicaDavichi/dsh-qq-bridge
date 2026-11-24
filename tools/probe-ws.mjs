// 独立诊断：直接连 SnowLuma WS，看事件到底推了什么。
// 不影响正在跑的桥接实例。
//
// 用法：node tools/probe-ws.mjs
import fs from 'node:fs';
import path from 'node:path';

const HOME = 'D:/Programs/SnowLuma-2.4.2';

function findToken() {
  const dir = path.join(HOME, 'config');
  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith('onebot_') || !name.endsWith('.json')) continue;
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    const token = cfg?.networks?.wsServers?.[0]?.accessToken ?? cfg?.wsServers?.[0]?.accessToken;
    if (token) return { token, file: name };
  }
  return null;
}

const found = findToken();
if (!found) {
  console.error('没找到 WS token');
  process.exit(1);
}
console.log(`token 来源: ${found.file}（长度 ${found.token.length}）`);
console.log('连接 ws://127.0.0.1:3001 …\n');

const ws = new WebSocket('ws://127.0.0.1:3001', {
  headers: { Authorization: `Bearer ${found.token}` },
});

let frames = 0;

ws.addEventListener('open', () => {
  console.log('✅ 已连接，等待事件…（去群里发条消息）\n');
});

ws.addEventListener('message', (ev) => {
  frames++;
  const t = typeof ev.data;
  let preview = '';
  if (t === 'string') preview = ev.data.slice(0, 200);
  else if (ev.data instanceof ArrayBuffer) preview = `<ArrayBuffer ${ev.data.byteLength}B>`;
  else if (Buffer.isBuffer?.(ev.data)) preview = `<Buffer ${ev.data.length}B>`;
  else preview = String(ev.data).slice(0, 100);

  console.log(`[帧 ${frames}] data 类型=${t}  ${preview}`);

  // 尝试解析，看是不是 message 事件
  try {
    const p = JSON.parse(t === 'string' ? ev.data : String(ev.data));
    if (p?.post_type === 'message') {
      const scope = p.message_type;
      const tid = scope === 'group' ? p.group_id : p.user_id;
      console.log(`   ⭐ 消息事件：${scope} ${tid}  from ${p.user_id}`);
      console.log(`   message 类型：${Array.isArray(p.message) ? 'array' : typeof p.message}`);
      if (Array.isArray(p.message)) {
        console.log(`   段数：${p.message.length}  段类型：${p.message.map((s) => s.type).join(',')}`);
      }
    } else if (p?.post_type) {
      console.log(`   （非消息事件：${p.post_type}/${p.notice_type ?? p.meta_event_type ?? ''}）`);
    }
  } catch (e) {
    console.log(`   (解析失败: ${e.message})`);
  }
});

ws.addEventListener('error', () => console.log('❌ WS error'));
ws.addEventListener('close', (ev) => {
  console.log(`\n连接关闭 code=${ev.code}`);
  process.exit(0);
});

// 30 秒后自动退出
setTimeout(() => {
  console.log(`\n--- 30 秒总结：共收到 ${frames} 帧 ---`);
  process.exit(0);
}, 30000);
