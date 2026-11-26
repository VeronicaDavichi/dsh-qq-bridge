// 凭证解析（Task 4.5）：把 SnowLuma 的两个 token 从「明文配置」迁到 `ctx.credentials`。
//
// 两套 key space（见 DSH credentials 服务）：
//   CredentialRef  ——「这个环境变量名下是什么」，先从 provider 存储读，再回落到环境变量/.env
//   CredentialKey  ——「这个插件为某个 id 持有什么」，只能显式读写
//
// 我们用的是 **CredentialRef**：配置里只写「变量名」，真值放 credentials 存储或环境变量。
//
// ⚠️ 重要：resolve 是**每次操作都重新解析**的，不能跨操作缓存 ——
// 这样改了凭证不需要重启就能作用于下一次操作。所以这里返回的是**函数**而不是值。

/**
 * @param {object} ctx       插件 ctx
 * @param {object} account   账号配置
 * @param {(msg: string) => void} log
 * @returns {{ getHttpToken: () => Promise<string>, getWsToken: () => Promise<string>, mode: string }}
 */
export function makeTokenResolvers(ctx, account, log) {
  const httpRef = String(account.httpTokenRef ?? '').trim();
  const wsRef = String(account.wsTokenRef ?? '').trim();
  const httpPlain = String(account.httpToken ?? '').trim();
  const wsPlain = String(account.wsToken ?? '').trim();

  // 明文配置时提示一次（按账号只提示一次，避免刷屏）
  let warned = false;
  const warnPlain = () => {
    if (warned || httpRef || wsRef) return;
    if (!httpPlain && !wsPlain) return;
    warned = true;
    log(
      '[secret] ⚠️ 正在使用配置里的明文 token。建议改成 httpTokenRef / wsTokenRef，' +
        '真值放 DSH 凭证存储或环境变量。',
    );
  };

  const getSvc = () => {
    try {
      return ctx.get('credentials') ?? null;
    } catch {
      return null;
    }
  };

  /**
   * 解析一个 CredentialRef。
   *
   * 解析顺序（与 DSH CredentialRef 的语义一致：**先 provider 存储，再回落环境变量**）：
   *   ① `credentials.resolve(ref)` —— 正常路径
   *   ② 服务没就绪 / 返回空 → 回落 `process.env[ref]`
   *
   * ⚠️ 2026-11-26 修的真 bug：原来**只**走 ①。
   *    启动早期 `ctx.get('credentials')` 是 undefined，于是返回空串，
   *    而 transport 拿到空串后**照样去连** —— SnowLuma 无 token 直接 1006 踢掉，
   *    然后无限重连。表现就是「WS 一直握手失败」，但手工用同一个 token 却能连上。
   *    服务端一直好好的，是插件自己把 token 弄丢了。
   *
   * 只记「从哪来的」，**绝不打印值**。
   */
  const resolveRef = async (ref) => {
    if (!ref) return '';
    const svc = getSvc();
    if (svc) {
      try {
        const r = await svc.resolve(ref);
        const v = String(r?.value ?? '');
        if (v) return v;
      } catch (e) {
        log(`[secret] 解析 ${ref} 失败（继续试环境变量）：${e?.message ?? e}`);
      }
    }
    // 回落到环境变量：启动早期服务没就绪时的正常路径
    const fromEnv = String(process.env?.[ref] ?? '').trim();
    if (fromEnv) {
      log(`[secret] ${ref} 取自环境变量（credentials 服务${svc ? '未配置该键' : '未就绪'}）`);
      return fromEnv;
    }
    log(`[secret] credentials 服务${svc ? '未配置' : '还没就绪'}，${ref} 本次取不到（稍后重试）`);
    return '';
  };

  const getHttpToken = async () => {
    if (httpRef) return resolveRef(httpRef);
    warnPlain();
    return httpPlain;
  };

  const getWsToken = async () => {
    if (wsRef) return resolveRef(wsRef);
    warnPlain();
    return wsPlain;
  };

  const mode = httpRef || wsRef ? 'credentials' : httpPlain || wsPlain ? 'plain' : 'none';

  return {
    getHttpToken,
    getWsToken,
    mode,
    // 「有没有配」和「现在能不能取到」是两件事：
    // 服务未就绪时取到空串，但那是暂时的，不能当成「没配」去报警。
    httpConfigured: Boolean(httpRef || httpPlain),
    wsConfigured: Boolean(wsRef || wsPlain),
  };
}

/**
 * 汇总所有账号的凭证模式，给 `/qq-bridge/status` 与启动日志用（**不输出真值**）。
 * @returns {{ qq: string, mode: string }[]}
 */
export function describeTokenModes(resolvers) {
  return resolvers.map(({ qq, mode }) => ({ qq, mode }));
}
