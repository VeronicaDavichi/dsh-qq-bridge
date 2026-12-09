// 「加入接管就立刻建会话」—— 2026-12-09 主人提出的设计缺口。
//
// ## 需求原话
//
// > 「一旦群/账号被加入了，就应该立即生成一个会话，
// >   因为没有会话没法配置该群的配置」
//
// ## 缺口是什么
//
// 会话级配置（观察模式、poke、记忆开关…）都存在**会话**上，
// 而会话原本是「第一条消息来了才懒创建」的。
//
// ⇒ 刚加进接管列表的群，侧栏里根本没有它 ⇒ 配置页找不到 ⇒ 没法开观察模式。
// 死循环：要配置得先有会话，要有会话得先有人说话。
//
// ## 这组测试钉什么
//
// - `materializeSessions` 真的存在、真的在启动和配置变更时被调用
// - 覆盖 groups **和** privateAllow（不能只管群）
// - 对「agent 工厂还没就绪」有重试（真机踩过）
// - 建会话前先等 workspace 就绪（否则落到 `_no-cwd`，侧栏看不见）
//
// 跑法：node test/materialize.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const SRC = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');

console.log('=== 函数存在且有守卫 ===');

t('`materializeSessions` 存在', () => {
  assert.ok(/async function materializeSessions\(reason\)/.test(SRC));
});

t('**启动时会被调用**', () => {
  assert.ok(/await materializeSessions\('启动'\)/.test(SRC), '启动没建会话 —— 新群还是配不了');
});

t('**配置变更后也会被调用**（加了新群立刻建）', () => {
  assert.ok(/materializeSessions\('配置变更'\)/.test(SRC), '改了配置不建会话');
});

t('配置变更那条是按 `patch.accounts` 触发的（不是每次保存都跑）', () => {
  const i = SRC.indexOf("materializeSessions('配置变更')");
  assert.ok(i > 0);
  const before = SRC.slice(Math.max(0, i - 500), i);
  assert.ok(/patch\.accounts !== undefined/.test(before), '没有 accounts 变更判断');
});

console.log('\n=== 覆盖范围 ===');

t('**同时处理 groups 和 privateAllow**（不能只管群）', () => {
  const i = SRC.indexOf('async function materializeSessions');
  const seg = SRC.slice(i, i + 3000);
  assert.ok(/bot\.account\.groups/.test(seg), '没处理 groups');
  assert.ok(/bot\.account\.privateAllow/.test(seg), '没处理 privateAllow');
  assert.ok(/\$\{qq\}:group:\$\{g\}/.test(seg), '群的 key 拼错了');
  assert.ok(/\$\{qq\}:private:\$\{p\}/.test(seg), '私聊的 key 拼错了');
});

t('用 encodeSessionId + 账号自己的 sessionPrefix（和消息路径一致）', () => {
  const i = SRC.indexOf('async function materializeSessions');
  const seg = SRC.slice(i, i + 3000);
  assert.ok(/encodeSessionId\(key, prefix\)/.test(seg));
  assert.ok(/sessionPrefix \|\| 'qqb-'/.test(seg));
});

console.log('\n=== 两个真机踩过的坑 ===');

t('**对「agent 工厂还没就绪」有重试**', () => {
  // 真机：启动早期 create 报 `no agent factory registered (load an agent-loop plugin)`，
  // 前两个群失败、后面又好了 —— 典型的「跑得太早」。
  const i = SRC.indexOf('async function materializeSessions');
  const seg = SRC.slice(i, i + 4000);
  assert.ok(/no agent factory/i.test(seg), '没有针对这个错误的判断');
  assert.ok(/attempt < 4/.test(seg), '没有重试循环');
});

t('**建会话前先等 workspace 就绪**（否则落到 `_no-cwd`，侧栏看不见）', () => {
  const i = SRC.indexOf('async function materializeSessions');
  const seg = SRC.slice(i, i + 2500);
  assert.ok(/getAccountWorkspace\(bot\)/.test(seg), '没有先解析 workspace');
  const iWs = seg.indexOf('getAccountWorkspace(bot)');
  const iCreate = seg.indexOf('getOrCreateAgent(bot, key)');
  assert.ok(iWs >= 0 && iCreate > iWs, 'workspace 解析在 create 之后 —— 会落错分组');
});

t('单个群失败不拖累其它群（per-key try/catch）', () => {
  const i = SRC.indexOf('async function materializeSessions');
  const seg = SRC.slice(i, i + 4000);
  assert.ok(/failed\.push\(/.test(seg), '没有收集失败');
  assert.ok(/continue;/.test(seg), '没有跳过已存在的');
});

console.log('\n=== 反假绿 ===');

t('已经有 agent 的会跳过（不重复 create）', () => {
  const i = SRC.indexOf('async function materializeSessions');
  const seg = SRC.slice(i, i + 3000);
  assert.ok(/ctx\.agents\.get\(sessionId\)/.test(seg), '没检查已存在');
});

t('有汇总日志（能看出建了几个、失败几个）', () => {
  assert.ok(/\[materialize\] \$\{reason\}：共 \$\{total\} 个会话/.test(SRC), '没有汇总日志');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
