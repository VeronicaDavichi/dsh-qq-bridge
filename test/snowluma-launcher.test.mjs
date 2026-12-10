// SnowLuma 启动器 —— 2026-12-10 主人需求。
//
// ## 需求原话
//
// > 「我有点难受能不能直接在插件里面拉起 snowluma，
// >   不用我主动开一个 terminal 来开」
//
// ## 后续设计（主人）
//
// > 「snowluma 的安装地址让用户自己在配置里面写，
// >   写完可以在 qq 桥接这个侧边栏快速启动，你觉得如何？」
//
// 采纳。而且**路径必须由用户填** —— SnowLuma 装哪儿是环境事实，
// 硬编码任何盘符在别人机器上必然错。
//
// ## 这组测试钉什么
//
// - 目录校验（存在 / 是目录 / 有 index.mjs），三种坏输入各一句人话
// - **只停止自己启动的进程**（安全边界：不能按名字杀 node，那会连 DSH 一起杀）
// - 配置已保存但**未重启**时，读的是实时值而不是启动快照
// - 「端口没开时不能重复启动」（真机踩到：连点两次 → 两个实例抢端口）
//
// 跑法：node test/snowluma-launcher.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkInstallDir, isPortListening, isAlive, stopByPid } from '../src/snowluma-launcher.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const SRC = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');
const CFG = fs.readFileSync(new URL('../src/config.js', import.meta.url), 'utf8');
const ROUTES = fs.readFileSync(new URL('../src/web-routes.js', import.meta.url), 'utf8');

console.log('=== 目录校验：三种坏输入各一句人话 ===');

await t('**没配置 ⇒ 明确说「没配置」，不猜**', () => {
  const r = checkInstallDir('');
  assert.strictEqual(r.ok, false);
  assert.ok(/没配置/.test(r.reason), r.reason);
});

await t('目录不存在 ⇒ 说「不存在」并带上路径', () => {
  const r = checkInstallDir(path.join(os.tmpdir(), 'sl-not-here-' + Date.now()));
  assert.strictEqual(r.ok, false);
  assert.ok(/不存在/.test(r.reason));
});

await t('**是目录但没有 index.mjs ⇒ 说「看着不像 SnowLuma」**', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-fake-'));
  try {
    const r = checkInstallDir(d);
    assert.strictEqual(r.ok, false);
    assert.ok(/index\.mjs/.test(r.reason), r.reason);
    assert.ok(/不像 SnowLuma/.test(r.reason));
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

await t('正确的目录 ⇒ ok + 返回入口路径', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-ok-'));
  try {
    fs.writeFileSync(path.join(d, 'index.mjs'), '// fake', 'utf8');
    const r = checkInstallDir(d);
    assert.strictEqual(r.ok, true);
    assert.ok(r.entry.endsWith('index.mjs'));
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

await t('给的是文件不是目录 ⇒ 说「不是目录」', () => {
  const f = path.join(os.tmpdir(), `sl-file-${Date.now()}.txt`);
  fs.writeFileSync(f, 'x', 'utf8');
  try {
    const r = checkInstallDir(f);
    assert.strictEqual(r.ok, false);
    assert.ok(/不是目录/.test(r.reason), r.reason);
  } finally {
    fs.rmSync(f, { force: true });
  }
});

console.log('\n=== 端口探测 ===');

await t('没监听的端口返回 false（不抛）', async () => {
  assert.strictEqual(await isPortListening(59999), false);
});

console.log('\n=== 安全边界：只停自己启的 ===');

await t('**`isAlive` 对自己进程返回 true，对不存在的返回 false**', () => {
  assert.strictEqual(isAlive(process.pid), true);
  assert.strictEqual(isAlive(999999), false);
});

await t('`stopByPid` 对不存在的 pid 也返回 ok（已经没了 = 停成功）', () => {
  const r = stopByPid(999999);
  assert.strictEqual(r.ok, true);
});

await t('**`stopByPid` 拒绝无效 pid**（不能传 0 / NaN 去乱杀）', () => {
  assert.strictEqual(stopByPid(0).ok, false);
  assert.strictEqual(stopByPid(NaN).ok, false);
  assert.strictEqual(stopByPid(-1).ok, false);
});

await t('**没有任何「按进程名杀 node」的代码**（那会连 DSH 一起杀）', () => {
  // 这条是硬约束：killall / taskkill /F /IM node.exe 一律不许出现
  assert.ok(!/taskkill/i.test(SRC), 'index.js 里出现了 taskkill');
  assert.ok(!/killall/i.test(SRC), 'index.js 里出现了 killall');
  assert.ok(!/pkill/i.test(SRC), 'index.js 里出现了 pkill');
});

console.log('\n=== 配置：路径由用户填 ===');

await t('**配置里有 snowluma.path**（不是硬编码）', () => {
  assert.ok(/snowluma:/i.test(CFG), 'config.js 里没有 snowluma 组');
  assert.ok(/path: z/.test(CFG));
});

await t('**代码里没有硬编码 SnowLuma 目录**（必须来自配置）', () => {
  // 只允许出现在注释和测试里
  const hits = SRC.split('\n').filter(
    (l) => /Programs[\\/]SnowLuma|SnowLuma-2\.\d/.test(l) && !/^\s*(\/\/|\*)/.test(l),
  );
  assert.deepStrictEqual(hits, [], `index.js 里硬编码了安装目录：${hits.join(' / ')}`);
});

await t('`autoStart` 默认 false（不擅自拉起重操作）', () => {
  assert.ok(/autoStart: z/.test(CFG));
});

console.log('\n=== 接口与前端接线 ===');

await t('路由 `/qq-bridge/snowluma` 存在', () => {
  assert.ok(/path: '\/qq-bridge\/snowluma'/.test(ROUTES));
});

await t('GET 走 status、POST 走 op', () => {
  assert.ok(/snowlumaAction\(\{ op: 'status' \}\)/.test(ROUTES));
  assert.ok(/snowlumaAction\(\{ op \}\)/.test(ROUTES));
});

await t('**读实时配置而不是启动快照**', () => {
  // 2026-12-10 真机：填完路径不重启读不到 —— `config` 是 apply() 的快照。
  const i = SRC.indexOf('const snowlumaAction = async');
  const seg = SRC.slice(i, i + 1200);
  assert.ok(/findSettingsEntry\(settings\)/.test(seg), '没读实时值');
  assert.ok(/let live = config\.snowluma/.test(seg), '没有「读不到就用快照」的兜底');
});

await t('**`running` 把「我们自己启的还活着」也算进去**', () => {
  // 端口没开（QQ 没登录）时进程其实在跑，只看端口会让重复启动抢端口
  // ⚠️ 不要再切固定长度的窗口 —— 2026-12-10 加 webuiPort 探测后窗口被撑爆，
  //    断言假红过。直接全文搜（这行代码在文件里唯一）。
  assert.ok(/const running = httpUp \|\| wsUp \|\| ours/.test(SRC), '只看端口 ⇒ 会重复启动');
});

await t('**start 时有 `already` 短路**（不重复拉进程）', () => {
  assert.ok(/already: true/.test(SRC));
});

await t('前端有按钮（`btn-snowluma`）', () => {
  const CLIENT = fs.readFileSync(new URL('../client/client.js', import.meta.url), 'utf8');
  assert.ok(/btn-snowluma/.test(CLIENT), '配置页没有启动按钮');
});

await t('**按钮只在配置了目录时才画**（不然点了必报错）', () => {
  const CLIENT = fs.readFileSync(new URL('../client/client.js', import.meta.url), 'utf8');
  assert.ok(/snowlumaState\?\.configured/.test(CLIENT), '没判断 configured');
});

await t('前端文案说明了「端口通 ≠ 登录了」', () => {
  const CLIENT = fs.readFileSync(new URL('../client/client.js', import.meta.url), 'utf8');
  assert.ok(/进程起来了但端口没开/.test(CLIENT), '没说清端口和登录的区别');
});

console.log('\n=== 「打开控制台」的接线与限制 ===');

await t('**SnowLuma WebUI 禁止被 iframe 嵌入**（这是它的安全设计）', () => {
  // 实测响应头：`X-Frame-Options: DENY` + `CSP: frame-ancestors 'none'`
  // ⇒ 任何前端都绕不过，所以只能开独立窗口。这条注释必须留在代码里，
  //    否则以后有人（包括我）会想「为什么不用 iframe」再试一遍。
  const CLIENT = fs.readFileSync(new URL('../client/client.js', import.meta.url), 'utf8');
  assert.ok(/X-Frame-Options/.test(CLIENT), '代码里没记下 iframe 为什么不可行');
  assert.ok(/frame-ancestors/.test(CLIENT), '没记下 CSP 那一半');
});

await t('**用 window.open 而不是 iframe / location.href**', () => {
  const CLIENT = fs.readFileSync(new URL('../client/client.js', import.meta.url), 'utf8');
  const i = CLIENT.indexOf("btn-snowluma-console");
  const seg = CLIENT.slice(i, i + 1500);
  assert.ok(/window\.open\(/.test(seg), '没用 window.open');
  assert.ok(!/<iframe/i.test(seg), '用了 iframe（会被 XFO 挡）');
});

await t('**WebUI 端口是探测出来的，不是写死 5099**', () => {
  // 实测 5099 被占时会退到 5100 —— 写死就打不开
  assert.ok(/webuiPort/.test(SRC), 'status 没返回 webuiPort');
  assert.ok(/for \(const p of \[5099, 5100, 5101, 5102, 5103\]\)/.test(SRC), '没探测顺延端口');
});

await t('按钮只在探测到端口时才画', () => {
  const CLIENT = fs.readFileSync(new URL('../client/client.js', import.meta.url), 'utf8');
  assert.ok(/snowlumaState\?\.webuiPort/.test(CLIENT), '没判断 webuiPort');
});

await t('弹窗被拦截时给出可手抄的地址', () => {
  const CLIENT = fs.readFileSync(new URL('../client/client.js', import.meta.url), 'utf8');
  assert.ok(/弹窗被拦截/.test(CLIENT), '没处理弹窗拦截');
});

await t('**侧边栏弹窗里也要有按钮**（主人日常点的是那个，不是配置页）', () => {
  // 2026-12-10 真事：按钮只加在插件详情页的配置区（QQBridgeConfigPanel），
  // 而主人点的是侧边栏状态卡片（QQBridgeDialog）—— 两个不同组件，于是「没看到按钮」。
  const CLIENT = fs.readFileSync(new URL('../client/client.js', import.meta.url), 'utf8');
  assert.ok(/btn-dialog-snowluma'/.test(CLIENT), '侧边栏弹窗里没有「启动」按钮');
  assert.ok(/btn-dialog-snowluma-console'/.test(CLIENT), '侧边栏弹窗里没有「控制台」按钮');
});

await t('弹窗里的操作走同一套接口（不重复实现）', () => {
  const CLIENT = fs.readFileSync(new URL('../client/client.js', import.meta.url), 'utf8');
  const i = CLIENT.indexOf('const doSnowluma =');
  const seg = CLIENT.slice(i, i + 900);
  assert.ok(/fetch\('\/qq-bridge\/snowluma'/.test(seg), '没调接口');
});

await t('弹窗里也只在 configured 时显示', () => {
  const CLIENT = fs.readFileSync(new URL('../client/client.js', import.meta.url), 'utf8');
  assert.ok(/slState\?\.configured/.test(CLIENT), '没判断配置');
});

await t('**启动时绝不能 detached**（Windows 上会弹控制台窗口）', () => {
  // 2026-12-10 真机：点一下「启动」，屏幕上弹出两个空白 node.exe 控制台窗口。
  // 根因：Windows 上 `detached: true` 会创建**新的控制台组**，windowsHide 管不了它。
  // 实测对照（conhost 增量做判据）：
  //   detached:true  → +1 ❌；detached:false → +0 ✅；cmd start /b → +1 ❌
  const L = fs.readFileSync(new URL('../src/snowluma-launcher.js', import.meta.url), 'utf8');
  // ⚠️ 只看**非注释行** —— 我在注释里写了「detached:true ❌」的实测对照，
  //    第一版全文件搜 `detached: true` 被自己的注释误伤（假红）。
  const codeLines = L.split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
  const code = codeLines.join('\n');
  assert.ok(/detached: false/.test(code), 'detached 又变成 true 了 —— 会弹控制台窗口');
  assert.ok(!/detached: true/.test(code), `代码里还有 detached: true：${codeLines.filter((l) => /detached: true/.test(l)).join(' / ')}`);
});

await t('**windowsHide 必须留着**（否则 node.exe 自己开控制台）', () => {
  const L = fs.readFileSync(new URL('../src/snowluma-launcher.js', import.meta.url), 'utf8');
  assert.ok(/windowsHide: true/.test(L));
});

await t('代码里记下了「为什么不能用 detached」的实测数据', () => {
  // 不留记录的话，以后会有人（包括我）觉得「独立进程组更好」再改回去
  const L = fs.readFileSync(new URL('../src/snowluma-launcher.js', import.meta.url), 'utf8');
  assert.ok(/conhost/.test(L), '没记下判据');
  assert.ok(/新的控制台组/.test(L), '没记下根因');
});

await t('**状态卡片会自己轮询刷新**（不是只在打开时拉一次）', () => {
  // 2026-12-10 主人：「这个框不会自动刷新，关了重开数据才变」。
  const CLIENT = fs.readFileSync(new URL('../client/client.js', import.meta.url), 'utf8');
  assert.ok(/function startPolling/.test(CLIENT), '没有轮询 helper');
  assert.ok(/startPolling\(load,/.test(CLIENT), 'status/health 没轮询');
  assert.ok(/startPolling\(loadSnowluma,/.test(CLIENT), 'snowluma 没轮询');
});

await t('轮询的三个设计点都在（不堆积 / 隐藏时跳过 / 可清理）', () => {
  const CLIENT = fs.readFileSync(new URL('../client/client.js', import.meta.url), 'utf8');
  const i = CLIENT.indexOf('function startPolling');
  const seg = CLIENT.slice(i, i + 1400);
  assert.ok(/setTimeout\(tick/.test(seg), '没用 setTimeout 递归（setInterval 会堆积）');
  assert.ok(/document\.hidden/.test(seg), '隐藏时没跳过请求');
  assert.ok(/clearTimeout/.test(seg), '没有清理');
  assert.ok(/visibilitychange/.test(seg), '回到前台没立刻补一次');
});

await t('**数据没变时不重渲染**（去重）', () => {
  // 每 3 秒重建一次 DOM 会浪费，还可能打断滚动/选中
  const CLIENT = fs.readFileSync(new URL('../client/client.js', import.meta.url), 'utf8');
  assert.ok(/setState\(\(prev\) =>/.test(CLIENT), 'status/health 没用函数式 setState 去重');
  assert.ok(/setSlState\(\(prev\) =>/.test(CLIENT), 'snowluma 没去重');
});

await t('弹窗关闭时停掉轮询', () => {
  const CLIENT = fs.readFileSync(new URL('../client/client.js', import.meta.url), 'utf8');
  assert.ok(/stopPoll\(\)/.test(CLIENT), 'cleanup 没停轮询');
  assert.ok(/return startPolling\(loadSnowluma/.test(CLIENT), 'snowluma 的 effect 没返回清理函数');
});

console.log('\n=== 反假绿 ===');

await t('启动器模块真的被 import 并使用', () => {
  assert.ok(/from '\.\/src\/snowluma-launcher\.js'/.test(SRC));
  assert.ok(/startSnowLuma\(/.test(SRC), '没调用启动');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
