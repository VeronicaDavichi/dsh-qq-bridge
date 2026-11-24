import fs from 'node:fs';

const cfg = JSON.parse(fs.readFileSync('E:/NodeProjects/qq-bridge/config.json', 'utf8'));
const token = cfg.snowluma.accessToken;

async function call(action, params) {
  const r = await fetch(`http://127.0.0.1:3000/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(10000),
  });
  return r.json();
}

const gid = 914841492;

console.log('=== 群信息 ===');
const info = await call('get_group_info', { group_id: gid });
console.log(JSON.stringify(info.data ?? info, null, 1).slice(0, 400));

console.log('\n=== 群成员 ===');
const members = await call('get_group_member_list', { group_id: gid });
const list = members.data ?? [];
console.log(`共 ${list.length} 人`);
for (const m of list) {
  console.log(`  ${m.user_id}  ${m.card || m.nickname}  role=${m.role ?? 'member'}`);
}

console.log('\n=== 机器人自己 ===');
const login = await call('get_login_info', {});
console.log(`  ${login.data?.user_id}  ${login.data?.nickname}`);
