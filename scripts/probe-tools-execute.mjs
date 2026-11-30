// 004 Phase 0 的验证脚本：Task 0.3（signal 能否中断）+ Task 0.4（execute 是否写 Session 事件）
//
// 跑法：node scripts/probe-tools-execute.mjs
// 前置：qqtest 在 3080，且装了 qqfixture 夹具 MCP（tools.enabled=true）

const BASE = process.env.E2E_BASE_URL || 'http://127.0.0.1:3080';

const call = async (body) => {
  const r = await fetch(`${BASE}/qq-bridge/sticker`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return r.json();
};

const exec = (tool, args, timeoutMs) =>
  call({ op: 'tool-exec', account: '2751722562', tool, args, timeoutMs });

const qqfixture = 'mcp__qqfixture__fixture_echo';

console.log('\n=== Task 0.3：AbortSignal 能不能真中断 MCP 调用 ===\n');

// ① 先确认工具名对（工具不存在时 execute 返回 isError，不抛）
{
  const r = await exec(qqfixture, { text: '你好' }, 5000);
  console.log(`  快工具 ${qqfixture}`);
  console.log(`    ok=${r.ok}  ${r.ms}ms  textLen=${r.textLen}  textHead="${String(r.textHead ?? '').slice(0, 60)}"`);
  console.log(`    threw=${r.threw ?? '无'}  isError=${r.isError}`);
}

// ② 允许非 mcp__ 前缀时的拒绝（安全护栏）
{
  const r = await call({ op: 'tool-exec', account: '2751722562', tool: 'read', args: {} });
  console.log(`\n  非 mcp__ 工具应被拒：ok=${r.ok}  error="${r.error ?? ''}"`);
}

// ③ 关键：让工具睡 10 秒，但 timeout 只给 800ms。
//    如果 signal 生效 ⇒ 约 800ms 就返回（抛错或 isError）
//    如果 signal 不生效 ⇒ 会一直等到 10 秒才返回
{
  console.log('\n  ⏱  慢工具 fixture_slow(10s)，timeout=800ms');
  const t0 = Date.now();
  const r = await exec('mcp__qqfixture__fixture_slow', { seconds: 10 }, 800);
  const wall = Date.now() - t0;
  const verdict = wall < 3000 ? '✅ signal 生效（提前返回）' : '❌ signal 没生效（等满了工具本身）';
  console.log(`    实际墙钟 ${wall}ms  工具自报 ${r.ms}ms`);
  console.log(`    ok=${r.ok}  threw=${r.threw ?? '无'}  isError=${r.isError}`);
  console.log(`    ${verdict}`);
}

console.log('\n=== Task 0.4：execute() 会不会往 Session 写事件 ===\n');
console.log('  说明：这个只能间接看 —— 诊断接口返回 additionalContexts 的数量。');
console.log('  为 0 说明没有额外的 user 消息被塞进历史（README 说「seq 0→0，事件列表为空」）。');

{
  const r = await exec(qqfixture, { text: '事件检查' }, 5000);
  console.log(`    additionalContexts = ${r.additionalContexts}（0 或 null 都算「没有额外注入」）`);
  console.log(`    resultKeys = ${JSON.stringify(r.resultKeys)}`);
}

console.log('');
