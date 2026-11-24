// 配置预检的回归测试（007 REQ-3 / Task 1.2）。
//
// 防的回归：
//   ① 配置「合法但不完整」时插件静默退出，用户查不出原因
//   ② 两个 tokenRef 填成同值 —— 文档反复强调却没人真去检测
//   ③ 「永不唤醒」组合（@ 关 + 概率 0 + 无关键词）配出来自己不知道
//   ④ 降级信息泄漏到 QQ 群（必须只进日志和 /health）
//
// 跑法：node test/preflight.test.mjs
import assert from 'node:assert';
import { preflight } from '../src/preflight.js';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try {
    const ret = fn();
    if (ret && typeof ret.then === 'function') {
      throw new Error('本文件用同步 t()，回调不能是 async');
    }
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/** 一份「配置正确」的基线，各用例只改自己关心的字段 */
const BASE = () => ({
  enabled: true,
  accounts: [
    { qq: '2751722562', httpTokenRef: 'QQ_BRIDGE_HTTP_TOKEN', wsTokenRef: 'QQ_BRIDGE_WS_TOKEN' },
  ],
  wake: { atMention: true, probability: 0.01, keywords: [] },
  send: { burstMax: 2, minGapMs: 300 },
  runtime: { groupAllow: ['914841492'], privateAllow: ['505456846'] },
});

const find = (r, path) => r.issues.find((i) => i.path === path);
const levels = (r) => r.issues.map((i) => i.level);

console.log('=== 基线：配置正确时不该有 error/warn ===');

t('健康配置 → blocked=false 且无 error', () => {
  const r = preflight(BASE());
  assert.strictEqual(r.blocked, false);
  assert.strictEqual(r.summary.error, 0);
});

t('健康配置 → 无 warn', () => {
  const r = preflight(BASE());
  assert.strictEqual(r.summary.warn, 0, `多余的警告：${JSON.stringify(r.issues)}`);
});

console.log('\n=== 错误级：按当前配置无法工作 ===');

t('没有账号 → error + blocked', () => {
  const r = preflight({ ...BASE(), accounts: [] });
  assert.strictEqual(r.blocked, true);
  const i = find(r, 'accounts');
  assert.ok(i && i.level === 'error');
});

t('账号没填 qq → error', () => {
  const cfg = BASE();
  cfg.accounts = [{ httpTokenRef: 'H', wsTokenRef: 'W' }];
  const r = preflight(cfg);
  assert.strictEqual(r.blocked, true);
  assert.ok(find(r, 'accounts[0].qq'));
});

t('**两个 tokenRef 填成同值 → error**（SnowLuma 的经典坑）', () => {
  const cfg = BASE();
  cfg.accounts = [{ qq: '123', httpTokenRef: 'SAME_TOKEN', wsTokenRef: 'SAME_TOKEN' }];
  const r = preflight(cfg);
  assert.strictEqual(r.blocked, true);
  const i = find(r, 'accounts[0].wsTokenRef');
  assert.ok(i && i.level === 'error');
  assert.ok(i.what.includes('同一个值'), '文案要直接说破');
  assert.ok(i.fix.includes('两个不同'), '修复建议要说清是两个不同 token');
});

t('两个明文 token 填成同值 → 也报 error', () => {
  const cfg = BASE();
  cfg.accounts = [{ qq: '123', httpToken: 'SAME', wsToken: 'SAME' }];
  assert.strictEqual(preflight(cfg).blocked, true);
});

t('账号一个 token 都没有 → error', () => {
  const cfg = BASE();
  cfg.accounts = [{ qq: '123' }];
  const r = preflight(cfg);
  assert.strictEqual(r.blocked, true);
  assert.ok(find(r, 'accounts[0].httpTokenRef'));
});

t('**永不唤醒组合 → error**（@ 关 + 概率 0 + 无关键词）', () => {
  const cfg = BASE();
  cfg.wake = { atMention: false, probability: 0, keywords: [] };
  const r = preflight(cfg);
  assert.strictEqual(r.blocked, true);
  const i = find(r, 'wake');
  assert.ok(i && i.level === 'error');
  assert.ok(i.what.includes('永远不会说话'));
});

console.log('\n=== 警告级：能跑但大概率不是你想要的 ===');

t('群白名单空 → warn（最常见的「机器人不理人」）', () => {
  const cfg = BASE();
  cfg.runtime = { groupAllow: [], privateAllow: ['505456846'] };
  cfg.accounts[0].groups = [];
  const r = preflight(cfg);
  assert.strictEqual(r.blocked, false, '不该阻断');
  const i = find(r, 'runtime.groupAllow');
  assert.ok(i && i.level === 'warn');
  assert.ok(i.what.includes('一个群都不会接管'));
});

t('账号级 groups 有值 → 不再警告群白名单', () => {
  const cfg = BASE();
  cfg.runtime = { groupAllow: [], privateAllow: ['505456846'] };
  cfg.accounts[0].groups = ['914841492'];
  assert.strictEqual(find(preflight(cfg), 'runtime.groupAllow'), undefined);
});

t('没填私聊白名单 → warn（私聊全拒）', () => {
  const cfg = BASE();
  cfg.runtime.privateAllow = [];
  const i = find(preflight(cfg), 'runtime.privateAllow');
  assert.ok(i && i.level === 'warn');
  assert.ok(i.what.includes('私聊'));
});

t('只配 HTTP token → warn「发得出收不到」', () => {
  const cfg = BASE();
  cfg.accounts = [{ qq: '123', httpTokenRef: 'H' }];
  const r = preflight(cfg);
  assert.strictEqual(r.blocked, false);
  const i = find(r, 'accounts[0].wsTokenRef');
  assert.ok(i && i.level === 'warn');
  assert.ok(i.what.includes('收不到'), `文案要说清缺哪一半：${i.what}`);
});

t('只配 WS token → warn「收得到发不出」', () => {
  const cfg = BASE();
  cfg.accounts = [{ qq: '123', wsTokenRef: 'W' }];
  const i = find(preflight(cfg), 'accounts[0].httpTokenRef');
  assert.ok(i && i.level === 'warn');
  assert.ok(i.what.includes('发不出去'), `文案要说清缺哪一半：${i.what}`);
});

t('复读频率 100% → warn「会变复读机」', () => {
  const cfg = BASE();
  cfg.repeat = { enabled: true, rate: 1 };
  const i = find(preflight(cfg), 'repeat.rate');
  assert.ok(i && i.level === 'warn');
});

t('复读开着但 rate 正常 → 不警告', () => {
  const cfg = BASE();
  cfg.repeat = { enabled: true, rate: 0.15 };
  assert.strictEqual(find(preflight(cfg), 'repeat.rate'), undefined);
});

t('burstMax 大 + 间隔小 → warn「像刷屏」', () => {
  const cfg = BASE();
  cfg.send = { burstMax: 4, minGapMs: 50 };
  const i = find(preflight(cfg), 'send.minGapMs');
  assert.ok(i && i.level === 'warn');
});

t('burstMax 大但间隔够 → 不警告', () => {
  const cfg = BASE();
  cfg.send = { burstMax: 4, minGapMs: 800 };
  assert.strictEqual(find(preflight(cfg), 'send.minGapMs'), undefined);
});

console.log('\n=== 提示级：只是让你知道 ===');

t('用明文 token → info 提示泄露风险', () => {
  const cfg = BASE();
  cfg.accounts = [{ qq: '123', httpToken: 'H', wsToken: 'W' }];
  const i = find(preflight(cfg), 'accounts[0].httpToken');
  assert.ok(i && i.level === 'info');
});

t('强制指定 provider → info 说明不跟 DSH 设置走', () => {
  const cfg = BASE();
  cfg.llm = { provider: 'hongwang', model: 'deepseek-flash' };
  const i = find(preflight(cfg), 'llm.provider');
  assert.ok(i && i.level === 'info');
});

t('llm 留空 → 不提示（这是推荐做法）', () => {
  const cfg = BASE();
  cfg.llm = { provider: '', model: '' };
  assert.strictEqual(find(preflight(cfg), 'llm.provider'), undefined);
});

t('表情开着但没配标注模型 → info（会用聊天模型）', () => {
  const cfg = BASE();
  cfg.sticker = { enabled: true };
  const i = find(preflight(cfg), 'sticker.visionModel');
  assert.ok(i && i.level === 'info');
});

console.log('\n=== 健壮性 ===');

t('空对象不崩', () => {
  const r = preflight({});
  assert.ok(Array.isArray(r.issues));
  assert.strictEqual(r.blocked, true);
});

t('null / undefined 不崩', () => {
  assert.ok(Array.isArray(preflight(null).issues));
  assert.ok(Array.isArray(preflight(undefined).issues));
});

t('每条 issue 都有一句话说明 + 怎么修', () => {
  const r = preflight({});
  for (const i of r.issues) {
    assert.ok(i.what && i.what.length > 5, `what 太短：${i.path}`);
    assert.ok(i.fix && i.fix.length > 5, `fix 太短：${i.path}`);
    assert.ok(['error', 'warn', 'info'].includes(i.level), `非法 level：${i.level}`);
  }
});

t('summary 三项之和等于 issues 总数', () => {
  const r = preflight({});
  const { error, warn, info } = r.summary;
  assert.strictEqual(error + warn + info, r.issues.length);
});

t('多账号：只报有问题的那个', () => {
  const cfg = BASE();
  cfg.accounts = [
    { qq: '111', httpTokenRef: 'H', wsTokenRef: 'W' },
    { qq: '222', httpTokenRef: 'SAME', wsTokenRef: 'SAME' },
  ];
  const r = preflight(cfg);
  assert.ok(find(r, 'accounts[1].wsTokenRef'), '第二个账号该报错');
  assert.strictEqual(find(r, 'accounts[0].wsTokenRef'), undefined, '第一个账号没问题');
});

console.log('\n=== 故障不上公屏（REQ-3 硬约束）===');

t('preflight 是纯函数：不改传入的配置', () => {
  const cfg = BASE();
  const snapshot = JSON.stringify(cfg);
  preflight(cfg);
  assert.strictEqual(JSON.stringify(cfg), snapshot, '预检不该修改配置');
});

t('preflight 不抛错（任何输入都返回对象）', () => {
  const weird = [{}, [], 0, '', true, { accounts: 'not-array' }, { accounts: [null] }];
  for (const w of weird) {
    const r = preflight(w);
    assert.ok(r && Array.isArray(r.issues), `输入 ${JSON.stringify(w)} 没返回合法结果`);
  }
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
