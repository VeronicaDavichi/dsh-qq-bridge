// 后台任务登记表：表情「重建描述」（redesc）的进度与并发保护。
//
// 为什么单独拆一个模块：
//   1. `index.js` 是插件工厂，里面的逻辑要 ctx / config / SnowLuma 全在才能跑，
//      没法单元测试；而「同账号不许并发」「进度要能查」「失败要能重试」正是最该被测的规矩。
//   2. redesc 原来是**同步跑完才返回**：2026-11-27 真机实测 505456846 的 218 张
//      要 315 秒，HTTP 客户端 60 秒就断了 —— 用户只看到「失败」，库里其实还在标。
//      所以要拆成「立刻登记 + 后台跑 + 轮询 status 看进度」。
//
// 三条硬约束（也都写在测试里）：
//   ① 同一个账号不允许同时跑两个 redesc（视觉调用按图计费，双开就是花双倍钱）
//   ② 任务状态只存**内存** —— 进程重启就丢；但库里的 note 是真实的，
//      没标上的（note 仍为空）下次一跑就接着标，所以丢状态不会丢进度
//   ③ 对外只给**快照**（`view`），调用方拿到的对象改不动内部状态

/** 任务正在跑 */
export const JOB_RUNNING = 'running';
/** 任务跑完了（可能里面有若干张失败，整体是完整的） */
export const JOB_DONE = 'done';
/** 整批崩了（探测失败 / 库打不开 / 未捕获异常），一张都没跑完 */
export const JOB_FAILED = 'failed';

/**
 * 建一张任务表。
 *
 * @param {object} [opts]
 * @param {(...a: any[]) => void} [opts.log]      日志回调（index.js 传自己的 log）
 * @param {() => number} [opts.now]               时间源（测试可注入）
 * @param {number} [opts.maxErrors=20]            `view` 里最多带几条失败原因
 */
export function createRedescJobs(opts = {}) {
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const maxErrors = Math.max(1, Number(opts.maxErrors ?? 20));

  /** @type {Map<string, object>} account → 内部任务对象 */
  const jobs = new Map();

  /** 按「每张图的最终状态」算实时计数（重试过的以最后一次为准） */
  const tally = (job) => {
    let done = 0;
    let skipped = 0;
    let failed = 0;
    for (const st of job.byId.values()) {
      if (st === 'done') done++;
      else if (st === 'skipped') skipped++;
      else failed++;
    }
    return { done, skipped, failed, processed: job.byId.size };
  };

  /** 内部对象 → 对外快照（深拷贝一层，别让调用方拿到内部 Map） */
  const view = (job) => {
    if (!job) return null;
    const live = tally(job);
    // 跑完之后以 `finish` 给的汇总为准（那是流程自己数的，最权威）
    const fin = job.summary;
    const done = fin ? fin.done : live.done;
    const skipped = fin ? fin.skipped : live.skipped;
    const failed = fin ? fin.failed : live.failed;
    const processed = fin ? done + skipped + failed : live.processed;
    // 失败原因：跑完了用 finish 给的；还在跑就用「当前仍失败的条目」
    const errors = job.errors.length
      ? job.errors
      : Array.from(job.reasons, ([id, reason]) => ({ id, reason }));
    return {
      account: job.account,
      state: job.state,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      ms: job.ms,
      total: job.total,
      processed,
      pending: Math.max(0, job.total - processed),
      done,
      skipped,
      failed,
      retried: fin ? fin.retried : job.retried,
      model: job.model,
      error: job.error,
      errorCount: errors.length,
      // 每条都重新造对象：调用方改快照不能改到内部状态
      errors: errors.slice(0, maxErrors).map((e) => ({ id: String(e?.id ?? ''), reason: String(e?.reason ?? '') })),
    };
  };

  return {
    /**
     * 尝试开一个任务。同账号已有 running 的会被拒绝（不覆盖、不排队）。
     *
     * @param {string} account
     * @param {{total?: number, model?: string}} [meta]
     * @returns {{ ok: boolean, started: boolean, busy: boolean, error?: string, job: object|null }}
     */
    start(account, meta = {}) {
      const acc = String(account ?? '').trim();
      if (!acc) {
        return { ok: false, started: false, busy: false, error: '没指定账号', job: null };
      }
      const cur = jobs.get(acc);
      if (cur && cur.state === JOB_RUNNING) {
        const v = view(cur);
        return {
          ok: false,
          started: false,
          busy: true,
          job: v,
          error: `${acc} 已经在后台重建描述（${v.processed}/${v.total}），等它跑完再来`,
        };
      }

      const job = {
        account: acc,
        state: JOB_RUNNING,
        startedAt: now(),
        finishedAt: 0,
        ms: 0,
        total: Math.max(0, Number(meta.total ?? 0) || 0),
        model: String(meta.model ?? ''),
        /** @type {Map<string, 'done'|'skipped'|'failed'>} id → 最终状态 */
        byId: new Map(),
        /** @type {Map<string, string>} id → 失败原因（成功的会被删掉） */
        reasons: new Map(),
        retried: 0,
        errors: [],
        summary: null,
        error: '',
      };
      jobs.set(acc, job);
      log(`[sticker] ${acc} 后台重建描述已启动（待标 ${job.total} 张）`);
      return { ok: true, started: true, busy: false, job: view(job) };
    },

    /**
     * 记一条处理结果（每处理完一张调一次；重试会被再记一次，以最后一次为准）。
     *
     * @param {string} account
     * @param {{id: string, status: string, reason?: string, attempt?: number}} item
     * @returns {object|null} 新的快照（账号不存在 / 任务不在跑时返回 null）
     */
    record(account, item = {}) {
      const acc = String(account ?? '').trim();
      const job = jobs.get(acc);
      if (!job || job.state !== JOB_RUNNING) return null;
      const id = String(item.id ?? '');
      if (!id) return null;

      const status = item.status === 'done' || item.status === 'skipped' ? item.status : 'failed';
      if (Number(item.attempt) > 1) job.retried += 1;
      job.byId.set(id, status);
      if (status === 'failed') {
        job.reasons.set(id, String(item.reason ?? '').slice(0, 120));
      } else {
        // 重试成功了就把之前的失败原因删掉，不然「失败数」和「失败原因」对不上
        job.reasons.delete(id);
      }
      return view(job);
    },

    /**
     * 正常跑完。
     *
     * @param {string} account
     * @param {{done?: number, skipped?: number, failed?: number, retried?: number,
     *          ms?: number, errors?: Array<{id: string, reason: string}>}} [summary]
     * @returns {object|null}
     */
    finish(account, summary = {}) {
      const acc = String(account ?? '').trim();
      const job = jobs.get(acc);
      if (!job) return null;
      const live = tally(job);
      const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

      job.state = JOB_DONE;
      job.finishedAt = now();
      job.ms = num(summary.ms, job.finishedAt - job.startedAt);
      job.summary = {
        done: num(summary.done, live.done),
        skipped: num(summary.skipped, live.skipped),
        failed: num(summary.failed, live.failed),
        retried: num(summary.retried, job.retried),
      };
      job.retried = job.summary.retried;
      job.errors = Array.isArray(summary.errors) ? summary.errors.slice(0, 200).map((e) => ({ ...e })) : [];
      job.error = '';
      const v = view(job);
      log(
        `[sticker] ${acc} 后台重建描述结束：成功 ${v.done} / 跳过 ${v.skipped} / 失败 ${v.failed}` +
          `（重试 ${v.retried} 次，耗时 ${Math.round(v.ms / 1000)}s）`,
      );
      return v;
    },

    /**
     * 整批崩了（未捕获异常 / 探测之后又失败）。
     *
     * @param {string} account
     * @param {any} error
     * @returns {object|null}
     */
    fail(account, error) {
      const acc = String(account ?? '').trim();
      const job = jobs.get(acc);
      if (!job) return null;
      job.state = JOB_FAILED;
      job.finishedAt = now();
      job.ms = job.finishedAt - job.startedAt;
      job.error = String(error?.message ?? error ?? '未知错误').slice(0, 300);
      log(`[sticker] ${acc} 后台重建描述失败：${job.error}`);
      return view(job);
    },

    /**
     * 看某个账号的任务快照（没跑过返回 null）。
     * @param {string} account
     */
    view(account) {
      return view(jobs.get(String(account ?? '').trim()));
    },

    /** 这个账号有没有跑过任务（跑完也算有） */
    has(account) {
      return jobs.has(String(account ?? '').trim());
    },

    /** 是否正在跑 */
    running(account) {
      return jobs.get(String(account ?? '').trim())?.state === JOB_RUNNING;
    },

    /** 忘掉某个账号的任务记录（测试 / 手动清理用） */
    clear(account) {
      return jobs.delete(String(account ?? '').trim());
    },
  };
}
