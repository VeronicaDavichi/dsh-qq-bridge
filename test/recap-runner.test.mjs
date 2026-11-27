// 回顾编排器的测试（012 Phase 4.3）。
//
// 重点不是「成功路径」（那是纯函数层的事），而是 **7 种失败分支都不能抛** ——
// 回顾是锦上添花，任何一步挂了都只能静默跳过，不许影响回复。
//
// 跑法：node test/recap-runner.test.mjs
import assert from 'node:assert';
import { buildRecap } from '../src/recap-runner.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const NOW = 1_800_000_000_000;
const mkItem = (i, ageMin = 1) => ({
  time: NOW - ageMin * 60000 - i,
  userId: String(i),
  name: '甲',
  text: `消息${i}`,
});

/** 造一个会吐指定文本的 stream 函数 */
const streamOf = (text, finishKind = 'stop') => () => ({
  async *[Symbol.asyncIterator]() {
    if (text) yield { type: 'text-delta', text };
    yield { type: 'finish', reason: { kind: finishKind } };
  },
});

/** 一个「什么都正常」的 opts */
function mkOpts(over = {}) {
  const logs = [];
  return {
    logs,
    opts: {
      groupId: '485490399',
      sleepMs: 42 * 60000,
      values: {},
      fetchHistory: async () => [mkItem(1), mkItem(2), mkItem(3)],
      stream: streamOf('气氛: 大家在闲聊\n话题: 天气 / 比赛'),
      log: (m) => logs.push(String(m)),
      now: NOW,
      ...over,
    },
  };
}

console.log('=== 成功路径 ===');

await t('完整链路 → ok + block 含时长/气氛/话题', async () => {
  const { opts } = mkOpts();
  const r = await buildRecap(opts);
  assert.strictEqual(r.ok, true);
  assert.ok(r.block.includes('你刚睡了 42 分钟'), r.block);
  assert.ok(r.block.includes('气氛：大家在闲聊'));
  assert.ok(r.block.includes('话题：天气 / 比赛'));
  assert.ok(r.block.includes('不要提起'));
  assert.strictEqual(r.fetched, 3);
  assert.strictEqual(r.kept, 3);
});

await t('block 里不带「前」字（「你刚睡了 42 分钟前」很别扭）', async () => {
  const { opts } = mkOpts();
  const r = await buildRecap(opts);
  assert.ok(!r.block.includes('分钟前】'), r.block);
});

console.log('\n=== 7 种失败分支（全部不抛）===');

await t('① recapEnabled=false → 连历史都不拉', async () => {
  let fetched = false;
  const { opts } = mkOpts({
    values: { recapEnabled: false },
    fetchHistory: async () => {
      fetched = true;
      return [];
    },
  });
  const r = await buildRecap(opts);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(fetched, false, '关了就不该发请求（常态零开销）');
  assert.ok(r.reason.includes('关闭'));
});

await t('② 拉历史抛错 → ok:false，不抛', async () => {
  const { opts } = mkOpts({
    fetchHistory: async () => {
      throw new Error('boom');
    },
  });
  const r = await buildRecap(opts);
  assert.strictEqual(r.ok, false);
  assert.ok(r.reason.includes('boom'));
});

await t('③ 拉历史返回非数组 → ok:false', async () => {
  const { opts } = mkOpts({ fetchHistory: async () => 'nope' });
  const r = await buildRecap(opts);
  assert.strictEqual(r.ok, false);
  assert.ok(r.reason.includes('不是数组'));
});

await t('**④ 可用历史不足 2 条 → 跳过**（不值得总结）', async () => {
  const { opts } = mkOpts({ fetchHistory: async () => [mkItem(1)] });
  const r = await buildRecap(opts);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.fetched, 1);
  assert.strictEqual(r.kept, 1);
  assert.ok(r.reason.includes('不值得总结'));
});

await t('⑤ 总结调用抛错 → ok:false', async () => {
  const { opts } = mkOpts({
    stream: () => ({
      async *[Symbol.asyncIterator]() {
        throw new Error('llm down');
      },
    }),
  });
  const r = await buildRecap(opts);
  assert.strictEqual(r.ok, false);
  assert.ok(r.reason.includes('llm down'));
});

await t('**⑥ finish=error → ok:false，且把 failure 带进 reason**', async () => {
  const { opts } = mkOpts({
    stream: () => ({
      async *[Symbol.asyncIterator]() {
        yield {
          type: 'finish',
          reason: { kind: 'error', failure: { code: 'UNSUPPORTED_OPTION', message: 'no stop' } },
        };
      },
    }),
  });
  const r = await buildRecap(opts);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.finishKind, 'error');
  assert.ok(r.reason.includes('UNSUPPORTED_OPTION'), r.reason);
});

await t('**⑦ 解析不出结构 → ok:false，reason 带原始输出片段**', async () => {
  const { opts } = mkOpts({ stream: streamOf('我觉得这个群挺好玩的，没什么可说的') });
  const r = await buildRecap(opts);
  assert.strictEqual(r.ok, false);
  assert.ok(r.reason.includes('解析不出结构'));
  assert.ok(r.reason.includes('我觉得这个群'), '要带原文片段，否则没法排查');
});

console.log('\n=== 防御性夹紧（配置被写坏也不炸）===');

await t('maxCount 100000 → 实际只请求 200 条', async () => {
  let asked = null;
  const { opts } = mkOpts({
    values: { recapMaxCount: 100000 },
    fetchHistory: async (g, o) => {
      asked = o.count;
      return [mkItem(1), mkItem(2)];
    },
  });
  await buildRecap(opts);
  assert.strictEqual(asked, 200);
});

await t('maxTokens 99999 → 实际只给 400', async () => {
  let got = null;
  const { opts } = mkOpts({
    values: { recapMaxTokens: 99999 },
    stream: (args) => {
      got = args.maxTokens;
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      };
    },
  });
  await buildRecap(opts);
  assert.strictEqual(got, 400);
});

await t('**调用参数里不带 stop**（llm-pi-ai 不支持，带上必失败）', async () => {
  let got = null;
  const { opts } = mkOpts({
    stream: (args) => {
      got = args;
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: 'text-delta', text: '气氛: x\n话题: y' };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      };
    },
  });
  await buildRecap(opts);
  assert.strictEqual(got.stop, undefined);
});

await t('**system 是无人设的**（走 buildRecapSystem）', async () => {
  let got = null;
  const { opts } = mkOpts({
    stream: (args) => {
      got = args;
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: 'text-delta', text: '气氛: x\n话题: y' };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      };
    },
  });
  await buildRecap(opts);
  assert.ok(got.system.includes('气氛'));
  assert.ok(!/女仆|大肥鱼|人设/.test(got.system));
});

await t('超龄历史被时间窗口裁掉', async () => {
  const { opts } = mkOpts({
    values: { recapMaxAgeMinutes: 10 },
    fetchHistory: async () => [mkItem(1, 60), mkItem(2, 60), mkItem(3, 1), mkItem(4, 1)],
  });
  const r = await buildRecap(opts);
  assert.strictEqual(r.fetched, 4);
  assert.strictEqual(r.kept, 2, '只有 2 条在 10 分钟内');
});

console.log('\n=== 超时（不阻塞）===');

await t('**总结调用卡住 → 超时后返回 ok:false**，不无限等', async () => {
  const { opts } = mkOpts({
    stream: () => ({
      async *[Symbol.asyncIterator]() {
        // 永远不结束，直到被 abort
        await new Promise((resolve) => setTimeout(resolve, 10000));
        yield { type: 'finish', reason: { kind: 'stop' } };
      },
    }),
  });
  const t0 = Date.now();
  const r = await buildRecap(opts);
  const took = Date.now() - t0;
  assert.strictEqual(r.ok, false);
  assert.ok(r.reason.includes('超时'), r.reason);
  assert.ok(took < 5000, `超时用了 ${took}ms，太久`);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
