import fs from 'node:fs';

const cfg = JSON.parse(fs.readFileSync('E:/NodeProjects/qq-bridge/config.json', 'utf8'));
const token = cfg.snowluma.accessToken;

async function call(action, params = {}) {
  const r = await fetch(`http://127.0.0.1:3000/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(15000),
  });
  return r.json();
}

const st = await call('get_status');
console.log('=== get_status ===');
console.log(JSON.stringify(st.data ?? st, null, 1));

const login = await call('get_login_info');
console.log('\n=== 账号 ===');
console.log(`${login.data?.user_id}  ${login.data?.nickname}`);

console.log('\n=== 健康判断 ===');
const d = st.data ?? {};
if (d.online === true && d.good === true) console.log('✅ online + good 都正常');
else if (d.online === true && d.good !== true) console.log('⚠️ online 但 good != true（消息通道可能仍异常）');
else console.log('❌ 未在线');
