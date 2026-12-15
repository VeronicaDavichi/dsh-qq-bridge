// 会话标题管理（001 机制 6 + 009）的单测。
// 跑法：node test/title.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import { TitleManager, groupTitle, privateTitle } from '../src/title.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

function make(opts = {}) {
  const renamed = [];
  const logs = [];
  const mgr = new TitleManager({
    sessionTitle: {
      rename: (session, title) => {
        renamed.push({ id: String(session.id), title });
        return { title };
      },
      get: () => undefined,
    },
    log: (x) => logs.push(x),
    throttleMs: opts.throttleMs ?? 0,
  });
  return { mgr, renamed, logs };
}

const sess = (id) => ({ id });

console.log('=== groupTitle ===');

t('群名 + 群号', () => assert.strictEqual(groupTitle('测试群', '123'), '测试群（123）'));
t('只有群号', () => assert.strictEqual(groupTitle('', '123'), '群 123'));
t('只有群名', () => assert.strictEqual(groupTitle('测试群', ''), '测试群'));
t('都没有', () => assert.strictEqual(groupTitle('', ''), '群 '));

console.log('\n=== 基础标题 ===');

t('setBase 会改名', () => {
  const { mgr, renamed } = make();
  mgr.setBase(sess('s1'), '测试群（123）');
  assert.strictEqual(renamed.length, 1);
  assert.strictEqual(renamed[0].title, '测试群（123）');
});

t('同标题重复 setBase 不改名', () => {
  const { mgr, renamed } = make();
  mgr.setBase(sess('s1'), '测试群（123）');
  mgr.setBase(sess('s1'), '测试群（123）');
  assert.strictEqual(renamed.length, 1, '标题没变不该重复写事件');
});

t('空标题忽略', () => {
  const { mgr, renamed } = make();
  mgr.setBase(sess('s1'), '');
  mgr.setBase(sess('s1'), '   ');
  assert.strictEqual(renamed.length, 0);
});

console.log('\n=== 告警装饰 ===');

t('setWarn(true) 加 ⚠️ 前缀', () => {
  const { mgr, renamed } = make();
  mgr.setBase(sess('s1'), '测试群（123）');
  mgr.setWarn(sess('s1'), true);
  assert.strictEqual(renamed.length, 2);
  assert.ok(renamed[1].title.startsWith('⚠️ '), `实际: ${renamed[1].title}`);
  assert.strictEqual(renamed[1].title, '⚠️ 测试群（123）');
});

t('setWarn(false) 去掉前缀', () => {
  const { mgr, renamed } = make();
  mgr.setBase(sess('s1'), '测试群（123）');
  mgr.setWarn(sess('s1'), true);
  mgr.setWarn(sess('s1'), false);
  assert.strictEqual(renamed[renamed.length - 1].title, '测试群（123）');
});

t('重复 setWarn(true) 不改名（状态没变）', () => {
  const { mgr, renamed } = make();
  mgr.setBase(sess('s1'), '测试群（123）');
  mgr.setWarn(sess('s1'), true);
  const n = renamed.length;
  mgr.setWarn(sess('s1'), true);
  mgr.setWarn(sess('s1'), true);
  assert.strictEqual(renamed.length, n, '状态没变不该重复改名');
});

t('没有基础标题时 setWarn 不报错也不改名', () => {
  const { mgr, renamed } = make();
  mgr.setWarn(sess('s1'), true);
  assert.strictEqual(renamed.length, 0);
});

t('先 warn 再 setBase → 保留 ⚠️', () => {
  const { mgr, renamed } = make();
  mgr.setWarn(sess('s1'), true); // 此时无基础标题，不改名
  mgr.setBase(sess('s1'), '测试群（123）');
  assert.strictEqual(renamed.length, 1);
  assert.strictEqual(renamed[0].title, '⚠️ 测试群（123）', '有告警时设置基础标题应带前缀');
});

console.log('\n=== 残留 ⚠️ 清理（2026-12-15 主人报）===');

/** 带「真实标题」的假 sessionTitle 服务：可以验证 clearStaleWarn 读到的标题 */
function makeWithTitle(initial) {
  let current = initial;
  const renamed = [];
  const mgr = new TitleManager({
    sessionTitle: {
      get: () => (current == null ? undefined : { title: current }),
      rename: (session, title) => {
        current = title;
        renamed.push({ id: String(session.id), title });
        return { title };
      },
    },
    log: () => {},
    throttleMs: 0,
  });
  return {
    mgr,
    renamed,
    title: () => current,
  };
}

t('**重启后残留的 ⚠️ 会被清掉**（无登记故障 + 真实标题带前缀）', () => {
  const h = makeWithTitle('⚠️ 大肥鱼乐园（485490399）');
  const ok = h.mgr.clearStaleWarn(sess('s1'));
  assert.strictEqual(ok, true);
  assert.strictEqual(h.renamed.at(-1).title, '大肥鱼乐园（485490399）');
  assert.strictEqual(h.title(), '大肥鱼乐园（485490399）');
  assert.strictEqual(h.mgr.expected('s1'), '大肥鱼乐园（485490399）');
});

t('有登记故障时**不能**清 ⚠️（真故障还在）', () => {
  const h = makeWithTitle('⚠️ 群A（1）');
  h.mgr.markFaultDown(sess('s1'), 'llm');
  const before = h.renamed.length;
  assert.strictEqual(h.mgr.clearStaleWarn(sess('s1')), false);
  assert.strictEqual(h.renamed.length, before, '有故障不该改名');
  assert.strictEqual(h.title(), '⚠️ 群A（1）');
});

t('真实标题没有 ⚠️ → 不改名', () => {
  const h = makeWithTitle('群A（1）');
  assert.strictEqual(h.mgr.clearStaleWarn(sess('s1')), false);
  assert.strictEqual(h.renamed.length, 0);
});

t('**markFaultUp 没登记过故障时也清残留**（重启/GUI 恢复路径）', () => {
  const h = makeWithTitle('⚠️ 群A（1）');
  assert.strictEqual(h.mgr.markFaultUp(sess('s1'), 'llm'), 0);
  assert.strictEqual(h.title(), '群A（1）');
  assert.strictEqual(h.renamed.at(-1).title, '群A（1）');
});

t('markFaultUp 后真实标题不带 ⚠️（没设过 base 也能清）', () => {
  const h = makeWithTitle('⚠️ 群A（1）');
  h.mgr.markFaultDown(sess('s1'), 'llm'); // faultKinds 有 llm，但 base 没设 → 不改名
  h.mgr.markFaultUp(sess('s1'), 'llm');
  assert.strictEqual(h.title().startsWith('⚠️'), false, `实际: ${h.title()}`);
});

const IDX = fs.readFileSync(new URL('../index.js', import.meta.url), 'utf8');

t('**index.js 启动/配置变更建会话后会清残留标题**', () => {
  assert.ok(
    /clearStaleTitleWarnings\(\[\.\.\.created, \.\.\.existed\]\)/.test(IDX),
    'materialize 后没调用清理',
  );
  assert.ok(/tm\.clearStaleWarn\(sess\)/.test(IDX), '没绑定 TitleManager.clearStaleWarn');
});

t('**成功 turn/end 会清会话告警**（GUI 里直接跑完也算恢复）', () => {
  assert.ok(/agent\.ctx\.on\('session\/event'/.test(IDX), '没监听 session/event');
  assert.ok(/markSessionFaultUp\(sess, 'llm'\)/.test(IDX), 'completed 后没清 llm 告警');
});

console.log('\n=== 节流 ===');

t('节流窗口内改名被跳过', () => {
  const { mgr, renamed, logs } = make({ throttleMs: 5000 });
  mgr.setBase(sess('s1'), 'A（1）');   // force=true，允许
  mgr.setWarn(sess('s1'), true);       // 节流内，被跳过
  assert.strictEqual(renamed.length, 1, `实际改名 ${renamed.length} 次`);
  assert.ok(logs.some((l) => l.includes('节流')));
});

t('expected() 反映真实状态（即使被节流）', () => {
  const { mgr } = make({ throttleMs: 5000 });
  mgr.setBase(sess('s1'), 'A（1）');
  mgr.setWarn(sess('s1'), true); // 改名被节流，但状态记录了
  assert.strictEqual(mgr.expected('s1'), '⚠️ A（1）');
});

console.log('\n=== 多会话隔离 ===');

t('不同会话互不影响', () => {
  const { mgr, renamed } = make();
  mgr.setBase(sess('s1'), '群A（1）');
  mgr.setBase(sess('s2'), '群B（2）');
  mgr.setWarn(sess('s1'), true);
  assert.strictEqual(mgr.expected('s1'), '⚠️ 群A（1）');
  assert.strictEqual(mgr.expected('s2'), '群B（2）');
  assert.strictEqual(renamed.length, 3);
});

console.log('\n=== 容错 ===');

t('rename 抛错不影响状态', () => {
  const logs = [];
  const mgr = new TitleManager({
    sessionTitle: {
      rename: () => { throw new Error('服务已销毁'); },
      get: () => undefined,
    },
    log: (x) => logs.push(x),
    throttleMs: 0,
  });
  mgr.setBase(sess('s1'), '群A（1）');
  assert.ok(logs.some((l) => l.includes('改名失败')));
  assert.strictEqual(mgr.expected('s1'), '群A（1）', '状态仍应记录');
});

console.log('\n=== privateTitle（2026-11-26 补：私聊标题）===');

t('正常：昵称（QQ号）', () => {
  assert.strictEqual(privateTitle('Veronica Davichi', '505456846'), 'Veronica Davichi（505456846）');
});

t('**没昵称也要有标题**（退化成 QQ 号码，不能是空串）', () => {
  // 空串会让 setBase 直接 return → 又退回 DSH 自动命名，
  // 那就等于这个 bug 没修。
  const got = privateTitle('', '505456846');
  assert.strictEqual(got, 'QQ 505456846');
  assert.ok(got.length > 0, '空标题 = 没修');
});

t('没 QQ 号就只用昵称', () => {
  assert.strictEqual(privateTitle('Veronica', ''), 'Veronica');
});

t('都没有 → 空串（调用方 setBase 会跳过）', () => {
  assert.strictEqual(privateTitle('', ''), '');
  assert.strictEqual(privateTitle(null, undefined), '');
});

t('空格被裁掉', () => {
  assert.strictEqual(privateTitle('  Veronica  ', ' 505456846 '), 'Veronica（505456846）');
});

t('括号用全角，与 groupTitle 一致', () => {
  assert.ok(privateTitle('A', '1').includes('（'), '要全角括号');
  assert.ok(groupTitle('A', '1').includes('（'), '两个函数格式要统一');
});

t('**私聊标题和群标题格式一致**（都是「名字（号）」）', () => {
  assert.strictEqual(privateTitle('某人', '123'), '某人（123）');
  assert.strictEqual(groupTitle('某群', '123'), '某群（123）');
});
console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
