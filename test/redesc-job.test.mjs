// 后台任务登记表的回归测试（2026-11-27 表情「重建描述」后台化）。
//
// 防的回归：
//   ① 同账号并发跑两个 redesc → 视觉调用按图计费，双开等于花两倍钱
//   ② 进度算错（重试过的被重复计数 / 失败数虚高）→ 用户看进度以为全废了
//   ③ 跑完不能重跑（一个账号只能跑一次）→ 新增表情后没法再标
//   ④ 对外给的是内部对象 → 调用方改一下就把任务状态改坏了
//   ⑤ 错误原因无上限 → 218 张全挂时把 status 响应撑爆
//
// 跑法：node test/redesc-job.test.mjs
import assert from 'node:assert';
import { createRedescJobs, JOB_RUNNING, JOB_DONE, JOB_FAILED } from '../src/redesc-job.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`);
    pass++;
  } catch (e) {
    console.log(`  ❌ ${name}: ${e.message}`);
    fail++;
  }
}

/** 造一张可注入时间源的任务表（避免测试等真实时间） */
function mkJobs(opts = {}) {
  let clock = 1000;
  const logs = [];
  const jobs = createRedescJobs({
    now: () => clock,
    log: (...a) => logs.push(a.join(' ')),
    ...opts,
  });
  return { jobs, logs, tick: (ms = 100) => (clock += ms) };
}

const ACC = '505456846';

console.log('=== start / 并发保护 ===');

await t('start 建任务：state=running，记住 total 与 model', () => {
  const { jobs } = mkJobs();
  const r = jobs.start(ACC, { total: 218, model: 'hongwang / deepseek-flash' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.started, true);
  assert.strictEqual(r.busy, false);
  assert.strictEqual(r.job.state, JOB_RUNNING);
  assert.strictEqual(r.job.total, 218);
  assert.strictEqual(r.job.processed, 0);
  assert.strictEqual(r.job.pending, 218);
  assert.strictEqual(r.job.model, 'hongwang / deepseek-flash');
});

await t('**同账号第二个 start 被拒**（busy，且不覆盖原任务）', () => {
  const { jobs, tick } = mkJobs();
  const first = jobs.start(ACC, { total: 10 });
  jobs.record(ACC, { id: 'a', status: 'done' });
  tick(500);
  const second = jobs.start(ACC, { total: 10 });
  assert.strictEqual(second.ok, false);
  assert.strictEqual(second.busy, true);
  assert.ok(second.error.includes(ACC), '错误信息要说清是哪个账号');
  assert.ok(second.error.includes('1/10'), '错误信息要带进度');
  // 原任务没被替换：startedAt / 已处理数都还在
  const cur = jobs.view(ACC);
  assert.strictEqual(cur.startedAt, first.job.startedAt);
  assert.strictEqual(cur.done, 1);
});

await t('不同账号可以同时跑（隔离）', () => {
  const { jobs } = mkJobs();
  assert.strictEqual(jobs.start('111', { total: 3 }).ok, true);
  assert.strictEqual(jobs.start('222', { total: 5 }).ok, true);
  assert.strictEqual(jobs.view('111').total, 3);
  assert.strictEqual(jobs.view('222').total, 5);
});

await t('没给账号 → 拒绝（不建一张 account 为空的怪任务）', () => {
  const { jobs } = mkJobs();
  const r = jobs.start('  ', { total: 1 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.started, false);
  assert.strictEqual(jobs.view(''), null);
});

console.log('\n=== record：进度与重试 ===');

await t('三种状态各自累加，processed/pending 跟着走', () => {
  const { jobs } = mkJobs();
  jobs.start(ACC, { total: 5 });
  jobs.record(ACC, { id: 'a', status: 'done' });
  jobs.record(ACC, { id: 'b', status: 'skipped', reason: '模型没给出有效描述' });
  jobs.record(ACC, { id: 'c', status: 'failed', reason: '下载超时' });
  const v = jobs.view(ACC);
  assert.deepStrictEqual(
    [v.done, v.skipped, v.failed, v.processed, v.pending],
    [1, 1, 1, 3, 2],
  );
});

await t('**重试成功要覆盖掉之前的 failed**（否则失败数虚高）', () => {
  const { jobs } = mkJobs();
  jobs.start(ACC, { total: 2 });
  jobs.record(ACC, { id: 'a', status: 'failed', reason: '抖了一下', attempt: 1 });
  assert.deepStrictEqual([jobs.view(ACC).failed, jobs.view(ACC).retried], [1, 0]);
  jobs.record(ACC, { id: 'a', status: 'done', attempt: 2 });
  const v = jobs.view(ACC);
  assert.deepStrictEqual([v.done, v.failed, v.retried, v.processed], [1, 0, 1, 1]);
});

await t('同一张反复重试不会把 processed 算大（按 id 去重）', () => {
  const { jobs } = mkJobs();
  jobs.start(ACC, { total: 1 });
  jobs.record(ACC, { id: 'a', status: 'failed', reason: 'x', attempt: 1 });
  jobs.record(ACC, { id: 'a', status: 'failed', reason: 'y', attempt: 2 });
  const v = jobs.view(ACC);
  assert.strictEqual(v.processed, 1);
  assert.strictEqual(v.retried, 1);
});

await t('record 到不存在的账号 → null，不抛错', () => {
  const { jobs } = mkJobs();
  assert.strictEqual(jobs.record('nobody', { id: 'a', status: 'done' }), null);
});

await t('跑完之后再 record 被忽略（不往完成的任务里塞数据）', () => {
  const { jobs } = mkJobs();
  jobs.start(ACC, { total: 1 });
  jobs.record(ACC, { id: 'a', status: 'done' });
  jobs.finish(ACC, { done: 1 });
  assert.strictEqual(jobs.record(ACC, { id: 'b', status: 'done' }), null);
  assert.strictEqual(jobs.view(ACC).processed, 1);
});

console.log('\n=== finish / fail ===');

await t('finish 用汇总数字收口（state=done，ms 有值，可重跑）', () => {
  const { jobs, tick } = mkJobs();
  jobs.start(ACC, { total: 3 });
  jobs.record(ACC, { id: 'a', status: 'done' });
  tick(315000);
  const v = jobs.finish(ACC, { done: 2, skipped: 1, failed: 0, retried: 3, ms: 315000 });
  assert.strictEqual(v.state, JOB_DONE);
  assert.strictEqual(v.done, 2);
  assert.strictEqual(v.skipped, 1);
  assert.strictEqual(v.failed, 0);
  assert.strictEqual(v.retried, 3);
  assert.strictEqual(v.ms, 315000);
  assert.strictEqual(v.pending, 0);
  // 跑完之后允许再跑（新增表情还得能标）
  assert.strictEqual(jobs.start(ACC, { total: 4 }).ok, true);
});

await t('finish 不给数字时回落到实时计数（不把结果清零）', () => {
  const { jobs, tick } = mkJobs();
  jobs.start(ACC, { total: 2 });
  jobs.record(ACC, { id: 'a', status: 'done' });
  jobs.record(ACC, { id: 'b', status: 'failed', reason: 'x' });
  tick(1200);
  const v = jobs.finish(ACC);
  assert.deepStrictEqual([v.done, v.failed], [1, 1]);
  assert.strictEqual(v.ms, 1200);
});

await t('fail：state=failed + 带错误信息 + 停表', () => {
  const { jobs, tick } = mkJobs();
  jobs.start(ACC, { total: 9 });
  tick(800);
  const v = jobs.fail(ACC, new Error('库打不开了'));
  assert.strictEqual(v.state, JOB_FAILED);
  assert.strictEqual(v.error, '库打不开了');
  assert.strictEqual(v.ms, 800);
});

await t('失败之后也能重跑', () => {
  const { jobs } = mkJobs();
  jobs.start(ACC, { total: 1 });
  jobs.fail(ACC, new Error('x'));
  assert.strictEqual(jobs.start(ACC, { total: 1 }).ok, true);
});

console.log('\n=== 视图安全 ===');

await t('view 是拷贝：改它不影响内部状态', () => {
  const { jobs } = mkJobs();
  jobs.start(ACC, { total: 1 });
  jobs.record(ACC, { id: 'a', status: 'failed', reason: '真实原因' });
  const v = jobs.view(ACC);
  v.failed = 999;
  v.errors[0].reason = '被改了';
  v.errors.push({ id: 'fake', reason: 'fake' });
  const again = jobs.view(ACC);
  assert.strictEqual(again.failed, 1);
  assert.strictEqual(again.errors.length, 1);
  assert.strictEqual(again.errors[0].reason, '真实原因');
});

await t('errors 有上限（218 张全挂也不能把 status 响应撑爆）', () => {
  const { jobs } = mkJobs({ maxErrors: 3 });
  jobs.start(ACC, { total: 5 });
  const errs = [];
  for (let i = 0; i < 5; i++) errs.push({ id: `x${i}`, reason: `原因${i}` });
  const v = jobs.finish(ACC, { done: 0, skipped: 0, failed: 5, errors: errs });
  assert.strictEqual(v.errorCount, 5);
  assert.strictEqual(v.errors.length, 3, '只给前 3 条');
  assert.strictEqual(v.failed, 5, '但失败总数还是 5');
});

await t('has / running / clear', () => {
  const { jobs } = mkJobs();
  assert.strictEqual(jobs.has(ACC), false);
  jobs.start(ACC, { total: 1 });
  assert.strictEqual(jobs.has(ACC), true);
  assert.strictEqual(jobs.running(ACC), true);
  jobs.finish(ACC, { done: 0 });
  assert.strictEqual(jobs.running(ACC), false);
  assert.strictEqual(jobs.clear(ACC), true);
  assert.strictEqual(jobs.view(ACC), null);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
