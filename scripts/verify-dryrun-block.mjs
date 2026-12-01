// 演练闸门的**网络级**验证：起一个本地假 OneBot 服务端，看请求到底有没有出去。
//
// ## 为什么不直接开 qqtest 去真群试
//
// 2026-12-01 刚出过「演练模式真的往群里发消息」的事故。
// 为了验证守卫再把真群接回来，心理成本太高，也没必要 ——
// 真正要证明的是「HTTP 请求有没有离开进程」，那用一个本地假服务端就够了：
//
//   · 请求打到了假服务端 ⇒ 说明闸门没拦住（失败）
//   · 假服务端一个请求都没收到 ⇒ 说明确实什么都没发出去（成功）
//
// 这比「看 QQ 群有没有新消息」还硬 —— 后者可能被 QQ 的缓存/延迟骗。
//
// 用法：node scripts/verify-dryrun-block.mjs

import http from 'node:http';
import { SnowLumaTransport } from '../src/transport/snowluma.js';

const received = [];
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    received.push({ url: req.url, body });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 1 } }));
  });
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const httpUrl = `http://127.0.0.1:${port}`;

function mk(dryRun) {
  return new SnowLumaTransport(
    {
      wsUrl: 'ws://127.0.0.1:1',
      httpUrl,
      selfId: '1',
      dryRun,
      getHttpToken: async () => 'probe-token',
      getWsToken: async () => 'probe-token',
      wsConfigured: true,
    },
    () => {}, // 静音，只要结论
  );
}

let ok = 0;
let bad = 0;
const check = (cond, label, detail) => {
  if (cond) { console.log(`  ✅ ${label}`); ok++; }
  else { console.log(`  ❌ ${label}${detail ? `：${detail}` : ''}`); bad++; }
};

console.log(`\n  假 OneBot 服务端：${httpUrl}\n`);

// ── ① dryRun=true：所有发送动作都不该产生请求 ──
{
  const before = received.length;
  const tr = mk(true);

  await tr.sendText('group', '485490399', '这句绝对不该出去 🦟🦟🦟');
  await tr.sendText('private', '505456846', '私聊也不该出去');
  await tr.sendImage('group', '485490399', 'https://example.com/a.png');
  // 直调 _call 的「未来动作」—— 模拟有人加了新出口但忘了判 dryRun
  await tr._call('set_group_ban', { group_id: '485490399', user_id: '1', duration: 600 });
  await tr._call('some_action_added_next_year', { x: 1 });

  const delta = received.length - before;
  check(delta === 0, 'dryRun 下发送/未知动作**零请求**', `竟然发了 ${delta} 个`);
  check(
    received.every((r) => !/send_|set_group|delete_msg|some_action/.test(r.url)),
    '假服务端没收到任何发送类请求',
    JSON.stringify(received.map((r) => r.url)),
  );
  check(tr.blockedActions.length >= 5, `blockedActions 记录了 ${tr.blockedActions.length} 条`);
}

// ── ② dryRun=true：只读动作照常出去 ──
{
  const before = received.length;
  const tr = mk(true);
  await tr._call('get_group_info', { group_id: '485490399' });
  await tr._call('get_group_msg_history', { group_id: '485490399', count: 10 });
  const delta = received.length - before;
  check(delta === 2, 'dryRun 下**只读动作照常发出**', `只发了 ${delta} 个`);
  check(
    received.slice(-2).every((r) => /get_group/.test(r.url)),
    '发出的是查询类动作',
    JSON.stringify(received.slice(-2).map((r) => r.url)),
  );
}

// ── ③ dryRun=false：发送照常（别把正常模式也挡了）──
{
  const before = received.length;
  const tr = mk(false);
  await tr.sendText('group', '485490399', '正常模式应该发出去');
  const delta = received.length - before;
  check(delta === 1, 'dryRun=false 时**发送照常**', `只发了 ${delta} 个`);
  check(
    received.at(-1)?.url === '/send_group_msg',
    '打到的是 send_group_msg',
    received.at(-1)?.url,
  );
}

server.close();
console.log(`\n  合计: ${ok} pass / ${bad} fail\n`);
process.exit(bad === 0 ? 0 : 1);
