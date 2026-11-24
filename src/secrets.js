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

  /** 解析一个 CredentialRef；服务不可用/未配置时返回空串 */
  const resolveRef = async (ref) => {
    if (!ref) return '';
    const svc = getSvc();
    if (!svc) {
      // 启动早期服务还没就绪是正常的（重连/重试会再来一次），所以这里不报 error
      log(`[secret] credentials 服务还没就绪，${ref} 本次取不到（稍后重试）`);
      return '';
    }
    try {
      const r = await svc.resolve(ref);
      return String(r?.value ?? '');
    } catch (e) {
      log(`[secret] 解析 ${ref} 失败：${e?.message ?? e}`);
      return '';
    }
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
