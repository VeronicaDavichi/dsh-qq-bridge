// 「带 dryRun 保护的文本发送」—— 2026-12-01 事故 + 2026-12-08 作用域 bug 的产物。
//
// ## 为什么单独成模块
//
// 2026-12-01：`dryRun` 只挡了「正常回复」一个出口，跟读 / 快问快答复读两个出口裸调
// `transport.sendText` ⇒ 演练模式下真的往群里发了消息。
//
// 当时的修法是把发送收进一个 `sendTextGuarded()`。但我把它定义在了
// `tryFastPath()` **内部**，而「正常回复」那条出口在 `handleInbound()` 里 ——
// 于是 2026-12-08 收到消息时抛：
//
//     sendTextGuarded is not defined
//
// **发送一次都没成功。** 而我的静态测试只断言了「3 个调用点存在」，
// 没断言「它们在作用域里可见」—— 测试全绿，功能全废。
//
// 所以现在把它提到模块层：作用域问题从根上消失，而且能直接单测。
//
// @see test/send-guard.test.mjs

/**
 * 造一个「发文本，自动遵守 dryRun」的函数。
 *
 * @param {object} ctx
 * @param {{ sendText: Function }} ctx.transport
 * @param {boolean} ctx.dryRun      演练模式：true 时只记日志、不发
 * @param {string} ctx.key          日志前缀（`QQ:群号` 之类）
 * @param {(msg: string) => void} [ctx.log]
 * @param {(info: {scope: string, targetId: string, text: string, why?: string}) => Promise<{blocked: boolean, reason?: string}>|{blocked: boolean, reason?: string}} [ctx.guard]
 *        发送前敏感守卫：返回 blocked=true 就不发（异常也按拦截处理）
 * @returns {(scope: string, targetId: string, text: string, opts?: object, why?: string) => Promise<boolean>}
 *   `true` = 真发了；`false` = dryRun 挡下
 */
export function makeTextSender(ctx) {
  const { transport, dryRun, key, log, guard } = ctx ?? {};
  return async function sendTextGuarded(scope, targetId, text, opts, why) {
    if (dryRun) {
      log?.(
        `[${key}] [dryRun] 本应发 1 条（${why || '文本'}）：${String(text).slice(0, 60)}`,
      );
      return false;
    }
    if (typeof guard === 'function') {
      let verdict;
      try {
        verdict = await guard({ scope, targetId, text, why });
      } catch (e) {
        // 敏感检查本身失败时宁可少发一条，也不能把敏感内容漏出去
        log?.(`[${key}] ⛔ 发送前敏感检查失败（已拦截）：${String(e?.message ?? e).slice(0, 120)}`);
        return false;
      }
      if (verdict?.blocked) return false;
    }
    if (!transport || typeof transport.sendText !== 'function') {
      throw new Error('transport.sendText 不可用');
    }
    await transport.sendText(scope, targetId, text, opts);
    return true;
  };
}
