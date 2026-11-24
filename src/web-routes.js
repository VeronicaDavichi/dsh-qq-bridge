// 把桥接的只读状态挂到 DSH 自己的 Web 服务上。
//
// 为什么不在插件里自起 HTTP 服务 + token：
//   我们是 **DSH 内部的插件**，不是外部的反代网关。
//   DSH 的 webServer 已经有一整套鉴权（cookie / peer / principal），
//   再自建一套端口和 token 是重复造轮子，而且：
//   - 多一个端口 = 多一个攻击面
//   - 多一个 token = 多一份要保管的密钥
//   - 端口还可能和别的服务撞（实测撞了旧 qq-bridge 的 3100）
//
// 所以只注册两条只读路由，鉴权交给 DSH。
//
// 参考对照：dsh-reverse-proxy-gateway 之所以需要 port + accessToken，
// 是因为它要把 DSH **从外面**反代出去；我们在里面，不需要。

/**
 * @param {{register: Function}} webServer   ctx.webServer
 * @param {object} deps
 * @param {() => object} deps.health         返回健康快照
 * @param {() => object} deps.status         返回运行状态
 * @param {(msg: string) => void} deps.log
 * @returns {Array<() => void>} 清理函数列表
 */
export function mountRoutes(webServer, deps) {
  const disposers = [];
  const json = (res, code, body) => {
    const text = JSON.stringify(body, null, 1);
    res.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(text);
  };

  const routes = [
    {
      path: '/qq-bridge/health',
      build: () => ({ ok: true, ...deps.health() }),
    },
    {
      path: '/qq-bridge/status',
      build: () => ({ ok: true, ...deps.status() }),
    },
  ];

  for (const r of routes) {
    try {
      const dispose = webServer.register({
        kind: 'exact',
        path: r.path,
        handler: (_req, res) => {
          try {
            json(res, 200, r.build());
          } catch (e) {
            deps.log?.(`[web] ${r.path} 失败：${e?.message ?? e}`);
            json(res, 500, { ok: false, error: 'internal' });
          }
        },
      });
      disposers.push(dispose);
      deps.log?.(`[web] 已挂载 ${r.path}`);
    } catch (e) {
      // 路由冲突不该让插件起不来
      deps.log?.(`[web] 挂载 ${r.path} 失败：${e?.message ?? e}`);
    }
  }

  return disposers;
}
