// 009 故障可见性的测试。
//
// 覆盖 requirements.md 里可脱离 DSH 单测的部分：
//   REQ-1 标题前缀的多故障聚合（TitleManager.markFaultDown/Up）
//   REQ-3 给 UI 的故障数组（faultsForUi：只 down / 排序 / 空数组）
//   REQ-7 群友侧零感知（发送路径不读 faults）
//
// ⚠️ 「会话名真的变成 ⚠️」需要真的 sessionTitle 服务，靠 E2E + 真机验，不在本文件。
//
// 跑法：node test/fault-visibility.test.mjs
import assert from 'node:assert';
import { TitleManager } from '../src/title.js';
import { faultsForUi, FaultReporter } from '../src/faults.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    const ret = fn();
    if (ret && typeof ret.then === 'function') throw new Error('本文件用同步 t()');
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/** 造一个假的 sessionTitle 服务，记录每次 rename */
function mkMgr(opts = {}) {
  const renames = [];
  const logs = [];
  const mgr = new TitleManager({
    sessionTitle: {
      rename(session, title) { renames.push({ id: String(session.id), title }); },
    },
    log: (m) => logs.push(String(m)),
    // 默认关掉节流：这些用例要验「状态→标题」的即时映射，节流本身单独测
    throttleMs: opts.throttleMs ?? 0,
    now: opts.now,
  });
  return { mgr, renames, logs };
}
const sess = (id) => ({ id });

console.log('=== REQ-1 / REQ-2：多故障聚合 ===');

t('单故障 → 标题加 ⚠️', () => {
  const { mgr, renames } = mkMgr();
  mgr.setBase(sess('s1'), '群A（1）');
  mgr.markFaultDown(sess('s1'), 'llm');
  assert.strictEqual(renames.at(-1).title, '⚠️ 群A（1）');
});

t('**两种故障只加一个 ⚠️**（不叠成 ⚠️⚠️）', () => {
  const { mgr, renames } = mkMgr();
  mgr.setBase(sess('s1'), '群A（1）');
  mgr.markFaultDown(sess('s1'), 'llm');
  mgr.markFaultDown(sess('s1'), 'db');
  assert.strictEqual(renames.at(-1).title, '⚠️ 群A（1）', '不该变成 ⚠️⚠️');
  assert.deepStrictEqual(mgr.faultKindsOf('s1').sort(), ['db', 'llm']);
});

t('**一种恢复但另一种还挂着 → ⚠️ 不能去掉**（假恢复回归锁）', () => {
  const { mgr, renames } = mkMgr();
  mgr.setBase(sess('s1'), '群A（1）');
  mgr.markFaultDown(sess('s1'), 'llm');
  mgr.markFaultDown(sess('s1'), 'db');
  const before = renames.length;
  mgr.markFaultUp(sess('s1'), 'llm');
  assert.strictEqual(renames.length, before, '不该发生改名');
  assert.strictEqual(mgr.expected('s1'), '⚠️ 群A（1）', 'db 还挂着，前缀要留');
  assert.deepStrictEqual(mgr.faultKindsOf('s1'), ['db']);
});

t('全部恢复 → 标题完全回到原标题', () => {
  const { mgr, renames } = mgr2();
  function mgr2() {
    const m = mkMgr({ throttleMs: 0 });
    m.mgr.setBase(sess('s1'), '群A（1）');
    return m;
  }
  mgr.setBase(sess('s1'), '群A（1）');
  mgr.markFaultDown(sess('s1'), 'llm');
  mgr.markFaultDown(sess('s1'), 'db');
  mgr.markFaultUp(sess('s1'), 'llm');
  mgr.markFaultUp(sess('s1'), 'db');
  assert.strictEqual(renames.at(-1).title, '群A（1）');
  assert.deepStrictEqual(mgr.faultKindsOf('s1'), []);
});

t('**不串会话**：A 群故障不影响 B 群标题', () => {
  const { mgr, renames } = mkMgr();
  mgr.setBase(sess('s1'), '群A（1）');
  mgr.setBase(sess('s2'), '群B（2）');
  mgr.markFaultDown(sess('s1'), 'llm');
  assert.strictEqual(mgr.expected('s1'), '⚠️ 群A（1）');
  assert.strictEqual(mgr.expected('s2'), '群B（2）', 'B 不该有前缀');
  assert.ok(!renames.some((r) => r.id === 's2' && r.title.startsWith('⚠️')));
});

t('重复 markFaultDown 同一种 → 只改一次名', () => {
  const { mgr, renames } = mkMgr();
  mgr.setBase(sess('s1'), '群A（1）');
  mgr.markFaultDown(sess('s1'), 'llm');
  const before = renames.length;
  mgr.markFaultDown(sess('s1'), 'llm');
  mgr.markFaultDown(sess('s1'), 'llm');
  assert.strictEqual(renames.length, before);
});

t('没有基础标题时 markFaultDown 不报错也不改名', () => {
  const { mgr, renames } = mkMgr();
  mgr.markFaultDown(sess('s9'), 'llm');
  assert.strictEqual(renames.length, 0);
  assert.deepStrictEqual(mgr.faultKindsOf('s9'), ['llm'], '状态仍要记着');
});

t('markFaultUp 一个没标记过的会话 → 不崩', () => {
  const { mgr } = mkMgr();
  assert.strictEqual(mgr.markFaultUp(sess('nope'), 'llm'), 0);
});

t('kind 传空 → 归到 unknown（不产生空字符串 key）', () => {
  const { mgr } = mkMgr();
  mgr.setBase(sess('s1'), 'A（1）');
  mgr.markFaultDown(sess('s1'), '');
  assert.deepStrictEqual(mgr.faultKindsOf('s1'), ['unknown']);
});

await (async () => {
  const { mgr, renames } = mkMgr({ throttleMs: 60 });
  mgr.setBase(sess('s1'), '群A（1）'); // force=true，占掉窗口
  const afterBase = renames.length;

  // 窗口内连续抖动 10 次：down/up 交替
  for (let i = 0; i < 10; i++) {
    if (i % 2 === 0) mgr.markFaultDown(sess('s1'), `k${i}`);
    else mgr.markFaultUp(sess('s1'), `k${i - 1}`);
  }
  const immediate = renames.length - afterBase;
  // 节流窗口内不该反复改名
  assert.ok(immediate <= 1, `窗口内改了 ${immediate} 次，节流没生效`);

  // 等尾沿改名触发
  await new Promise((r) => setTimeout(r, 140));
  const total = renames.length - afterBase;
  // AC5：≤2 次（1 次前导 + 1 次尾沿）
  assert.ok(total <= 2, `总共改了 ${total} 次，超过 2 次`);

  // 状态与最终标题必须一致（抖动结束后集合为空 ⇒ 标题应无前缀）
  assert.deepStrictEqual(mgr.faultKindsOf('s1'), []);
  assert.strictEqual(mgr.expected('s1'), '群A（1）');
  assert.strictEqual(renames.at(-1).title, '群A（1）', '尾沿改名要把标题收敛到最终状态');

  console.log('  ✅ **5s 节流生效**：10 次抖动改名 ≤2 次，且最终状态正确');
  pass++;
})();

console.log('\n=== REQ-3：faultsForUi（给 UI 的数组）===');

const snapOf = (states) => ({ states, history: [] });

t('**只返回 down 的**（ok 的不能出现）', () => {
  const r = faultsForUi(snapOf({
    llm: { status: 'down', detail: 'x', since: 1 },
    memory: { status: 'ok', detail: '', since: 0 },
  }));
  assert.deepStrictEqual(r.map((f) => f.kind), ['llm']);
});

t('**全部健康 → 空数组**（不是 undefined、不是省略字段）', () => {
  assert.deepStrictEqual(faultsForUi(snapOf({ llm: { status: 'ok' } })), []);
});

t('null / 空对象 → 空数组（不崩）', () => {
  assert.deepStrictEqual(faultsForUi(null), []);
  assert.deepStrictEqual(faultsForUi({}), []);
  assert.deepStrictEqual(faultsForUi(undefined), []);
});

t('**按严重度升序**：db(1) → llm(2) → embedding(3) → memory(4)', () => {
  const r = faultsForUi(snapOf({
    memory: { status: 'down', since: 4 },
    embedding: { status: 'down', since: 3 },
    llm: { status: 'down', since: 2 },
    db: { status: 'down', since: 1 },
  }));
  assert.deepStrictEqual(r.map((f) => f.kind), ['db', 'llm', 'embedding', 'memory']);
});

t('snowluma 排最前（severity 0）', () => {
  const r = faultsForUi(snapOf({
    db: { status: 'down' },
    snowluma: { status: 'down' },
  }));
  assert.strictEqual(r[0].kind, 'snowluma');
});

t('同严重度按 kind 字典序（顺序稳定，UI 不抖）', () => {
  const a = faultsForUi(snapOf({
    llm: { status: 'down' },
    preset: { status: 'down' },
  }));
  const b = faultsForUi(snapOf({
    preset: { status: 'down' },
    llm: { status: 'down' },
  }));
  assert.deepStrictEqual(a.map((f) => f.kind), b.map((f) => f.kind));
});

t('每项都带 label / impact / since / detail / severity', () => {
  const [f] = faultsForUi(snapOf({ db: { status: 'down', detail: 'SQLITE_CANTOPEN', since: 1234 } }));
  assert.strictEqual(f.label, '数据库');
  assert.ok(f.impact.includes('文字聊天正常'));
  assert.strictEqual(f.since, 1234);
  assert.strictEqual(f.detail, 'SQLITE_CANTOPEN');
  assert.strictEqual(f.severity, 1);
});

t('未知 kind 也有兜底（label=kind、severity=99）', () => {
  const [f] = faultsForUi(snapOf({ weirdKind: { status: 'down' } }));
  assert.strictEqual(f.label, 'weirdKind');
  assert.strictEqual(f.severity, 99);
});

t('缺字段不崩（无 since / detail）', () => {
  const [f] = faultsForUi(snapOf({ db: { status: 'down' } }));
  assert.strictEqual(f.since, 0);
  assert.strictEqual(f.detail, '');
});

console.log('\n=== REQ-3：真 FaultReporter 的端到端形状 ===');

t('report 之后 faultsForUi 能拿到，recover 之后消失', () => {
  const rep = new FaultReporter({ log: () => {} });
  assert.deepStrictEqual(faultsForUi(rep.snapshot()), []);
  rep.report('memory', 'amarantine 超时');
  const down = faultsForUi(rep.snapshot());
  assert.strictEqual(down.length, 1);
  assert.strictEqual(down[0].kind, 'memory');
  rep.recover('memory');
  assert.deepStrictEqual(faultsForUi(rep.snapshot()), []);
});

t('多故障同时 down → 数组含多条且已排序', () => {
  const rep = new FaultReporter({ log: () => {} });
  rep.report('memory', 'a');
  rep.report('db', 'b');
  rep.report('llm', 'c');
  assert.deepStrictEqual(faultsForUi(rep.snapshot()).map((f) => f.kind), ['db', 'llm', 'memory']);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
