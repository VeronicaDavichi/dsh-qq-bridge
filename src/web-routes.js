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
 * 读一个 JSON 请求体，带大小上限。
 *
 * 为什么要上限：这是挂在 DSH 自己的 Web 服务上的路由，
 * 不设上限就等于给本机任何进程（以及浏览器里的任何页面）一个内存炸弹。
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {number} [maxBytes=256*1024]
 * @returns {Promise<object>}
 */
function readJsonBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    /** @type {Buffer[]} */
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error(`请求体太大（超过 ${Math.round(maxBytes / 1024)}KB）`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * @param {{register: Function}} webServer   ctx.webServer
 * @param {object} deps
 * @param {() => object} deps.health         返回健康快照
 * @param {() => object} deps.status         返回运行状态
 * @param {() => object} [deps.readConfig]   返回配置表单（schema 展开后的字段）
 * @param {(body: object) => Promise<object>} [deps.writeConfig]  保存配置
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
      handle: async () => ({ ok: true, ...deps.health() }),
    },
    {
      path: '/qq-bridge/status',
      handle: async () => ({ ok: true, ...deps.status() }),
    },
  ];

  // 配置读写（007 REQ-6）。
  //
  // 为什么走 HTTP 而不是 Host `@Remote`：
  //   `@deepseek-ai/dsh-typert-protocol` 在本环境**全局不可用**
  //   （profile 与本地的 @deepseek-ai 下只有 cosmokit + schemastery），
  //   所以 Client 拿不到 rpc 通道。DSH 自己的 webServer 已经有一套鉴权
  //   （cookie / peer / principal），复用它最稳，也不额外开端口。
  if (typeof deps.readConfig === 'function') {
    routes.push({
      path: '/qq-bridge/config',
      handle: async (req) => {
        const method = String(req?.method ?? 'GET').toUpperCase();
        if (method === 'GET' || method === 'HEAD') {
          return deps.readConfig();
        }
        if (method !== 'POST') {
          return { ok: false, error: '只支持 GET（读）和 POST（写）' };
        }
        if (typeof deps.writeConfig !== 'function') {
          return { ok: false, error: '本插件没有开放配置写入' };
        }
        // 只接受 JSON，避免表单式的跨站提交
        const ctype = String(req.headers?.['content-type'] ?? '');
        if (!ctype.includes('application/json')) {
          return { ok: false, error: 'POST 的 content-type 必须是 application/json' };
        }
        try {
          const body = await readJsonBody(req);
          return await deps.writeConfig(body);
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    });
  }

  // 人设卡读写（spec 010）。
  //
  // 为什么用一条 exact 路由 + body 里的 `op`，而不是 RESTful 的
  // `/personas/<name>`：`webServer.register` 只支持 exact / prefix，
  // 用 prefix 要自己解析子路径，还要处理 URL 编码的中文名。
  // 一条路由 + 显式 op 更不容易出错，也更好测。
  if (typeof deps.listPersonas === 'function') {
    routes.push({
      path: '/qq-bridge/personas',
      handle: async (req) => {
        const method = String(req?.method ?? 'GET').toUpperCase();

        // GET → 列表（含当前生效的标记由前端自己算）
        if (method === 'GET' || method === 'HEAD') {
          return deps.listPersonas();
        }
        if (method !== 'POST') {
          return { ok: false, error: '只支持 GET（列表）和 POST（read/write/delete）' };
        }

        // 只接受 JSON，避免表单式跨站提交
        const ctype = String(req.headers?.['content-type'] ?? '');
        if (!ctype.includes('application/json')) {
          return { ok: false, error: 'POST 的 content-type 必须是 application/json' };
        }

        let body;
        try {
          body = await readJsonBody(req);
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }

        const op = String(body?.op ?? '').trim();
        try {
          if (op === 'read') {
            if (typeof deps.readPersona !== 'function') {
              return { ok: false, error: '本插件没有开放人设读取' };
            }
            return await deps.readPersona(String(body?.name ?? ''));
          }
          if (op === 'write') {
            if (typeof deps.writePersona !== 'function') {
              return { ok: false, error: '本插件没有开放人设写入' };
            }
            return await deps.writePersona({
              name: String(body?.name ?? ''),
              content: String(body?.content ?? ''),
              renameFrom: body?.renameFrom ? String(body.renameFrom) : '',
              overwrite: body?.overwrite === true,
            });
          }
          if (op === 'delete') {
            if (typeof deps.deletePersona !== 'function') {
              return { ok: false, error: '本插件没有开放人设删除' };
            }
            return await deps.deletePersona(String(body?.name ?? ''));
          }
          return { ok: false, error: `未知操作「${op}」（只支持 read / write / delete）` };
        } catch (e) {
          // 业务失败用 ok:false 表达，别和「服务挂了」混在一起
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    });
  }

  // 表情维护（007 REQ-10）。
  //
  // 跟 personas 一样用「一条 exact 路由 + body 里的 op」：
  // 四个动作（status/sync/retag/redesc）都是 POST，只有 body 不同。
  if (typeof deps.stickerAction === 'function') {
    routes.push({
      path: '/qq-bridge/sticker',
      handle: async (req) => {
        const method = String(req?.method ?? 'GET').toUpperCase();
        if (method === 'GET' || method === 'HEAD') {
          return deps.stickerAction({ op: 'status' });
        }
        if (method !== 'POST') {
          return { ok: false, error: '只支持 GET（看状态）和 POST（执行动作）' };
        }
        const ctype = String(req.headers?.['content-type'] ?? '');
        if (!ctype.includes('application/json')) {
          return { ok: false, error: 'POST 的 content-type 必须是 application/json' };
        }
        try {
          const body = await readJsonBody(req);
          return await deps.stickerAction(body);
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    });
  }

  // 重启桥接（007 REQ-8）。
  //
  // 只重建 SnowLuma 的 WS 连接，**不重启 DSH 进程** ——
  // 后者会踢掉用户正在用的页面、丢掉所有会话。
  // 用 POST（有副作用）；GET 返回当前是否正在重启，方便前端轮询。
  if (typeof deps.restartBridges === 'function') {
    routes.push({
      path: '/qq-bridge/restart',
      handle: async (req) => {
        const method = String(req?.method ?? 'GET').toUpperCase();
        if (method === 'GET' || method === 'HEAD') {
          return { ok: true, restartable: true };
        }
        if (method !== 'POST') {
          return { ok: false, error: '只支持 GET（看状态）和 POST（执行重启）' };
        }
        // GET 没有 body，POST 允许空 body（不指定账号 = 全部）
        let account = '';
        const ctype = String(req.headers?.['content-type'] ?? '');
        if (ctype.includes('application/json')) {
          try {
            const body = await readJsonBody(req);
            account = String(body?.account ?? '');
          } catch {
            /* 空 body 当「重启全部」 */
          }
        }
        try {
          return await deps.restartBridges({ account });
        } catch (e) {
          // 重启失败不该是 500 —— 它是「操作失败」，用 ok:false 表达
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    });
  }

  // 重载 agent（保留会话记录）：会重新走一遍 agent/created，
  // 让改完的长期记忆工具 / skill 依赖放行立即生效（不用重启 DSH、不删会话）。
  if (typeof deps.reloadAgents === 'function') {
    routes.push({
      path: '/qq-bridge/reload-agents',
      handle: async (req) => {
        const method = String(req?.method ?? 'GET').toUpperCase();
        if (method === 'GET' || method === 'HEAD') {
          return { ok: true, reloadable: true };
        }
        if (method !== 'POST') {
          return { ok: false, error: '只支持 GET（看状态）和 POST（重载）' };
        }
        let account = '';
        const ctype = String(req.headers?.['content-type'] ?? '');
        if (ctype.includes('application/json')) {
          try {
            const body = await readJsonBody(req);
            account = String(body?.account ?? '');
          } catch {
            /* 空 body 当「重载全部账号」 */
          }
        }
        try {
          return await deps.reloadAgents({ account });
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    });
  }

  // 长期记忆 skill 依赖扫描（显式 depends-on + 正文启发式，递归防环）。
  if (typeof deps.skillDepsAction === 'function') {
    routes.push({
      path: '/qq-bridge/skill-deps',
      handle: async (req) => {
        const query = (() => {
          try {
            const u = new URL(String(req?.url ?? '/'), 'http://localhost');
            const o = {};
            for (const [k, v] of u.searchParams) o[k] = v;
            return o;
          } catch {
            return {};
          }
        })();
        const method = String(req?.method ?? 'GET').toUpperCase();
        if (method === 'GET' || method === 'HEAD') {
          return await deps.skillDepsAction(query, {});
        }
        if (method !== 'POST') {
          return { ok: false, error: '只支持 GET 和 POST' };
        }
        let body = {};
        const ctype = String(req.headers?.['content-type'] ?? '');
        if (ctype.includes('application/json')) {
          try {
            body = await readJsonBody(req);
          } catch (e) {
            return { ok: false, error: String(e?.message ?? e) };
          }
        }
        try {
          return await deps.skillDepsAction(query, body);
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    });
  }

  // SnowLuma 启停（2026-12-10）。
  //
  // GET  /qq-bridge/snowluma       → 状态（配置对不对 / 在不在跑 / 是不是我们拉起的）
  // POST /qq-bridge/snowluma {op}  → start / stop / status
  //
  // 为什么放在宿主侧而不是给模型一个工具：启动 QQ 连接层是**宿主行为**，
  // 让 LLM 决定「要不要拉起一个后台进程」是错的。
  if (typeof deps.snowlumaAction === 'function') {
    routes.push({
      path: '/qq-bridge/snowluma',
      handle: async (req) => {
        const method = String(req?.method ?? 'GET').toUpperCase();
        if (method === 'GET' || method === 'HEAD') {
          return await deps.snowlumaAction({ op: 'status' });
        }
        if (method !== 'POST') {
          return { ok: false, error: '只支持 GET（看状态）和 POST（start / stop）' };
        }
        let op = 'status';
        const ctype = String(req.headers?.['content-type'] ?? '');
        if (ctype.includes('application/json')) {
          try {
            const body = await readJsonBody(req);
            op = String(body?.op ?? 'status').trim() || 'status';
          } catch {
            /* 空 body 当 status */
          }
        }
        try {
          return await deps.snowlumaAction({ op });
        } catch (e) {
          // 启动失败不该是 500 —— 它是「操作失败」，用 ok:false 表达
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    });
  }

  // 会话级配置（002 REQ-1/2/4/5）。
  //
  // GET  /qq-bridge/session-config?sessionId=…  → 读 effective（三层合并后的值 + 来源）
  // POST /qq-bridge/session-config              → op: get / save / reset / schema
  //
  // 为什么 GET 带 query 而 POST 带 body：GET 没有 body；sessionId 放 query
  // 便于排查时直接看（它形如 `qqb-<QQ>-g-<群号>`，肉眼可读）。
  if (typeof deps.sessionConfigAction === 'function') {
    routes.push({
      path: '/qq-bridge/session-config',
      handle: async (req) => {
        const method = String(req?.method ?? 'GET').toUpperCase();

        // GET 的 query 手工解析（webServer 给的是 Node IncomingMessage）
        const query = (() => {
          try {
            const u = new URL(String(req?.url ?? '/'), 'http://localhost');
            const o = {};
            for (const [k, v] of u.searchParams) o[k] = v;
            return o;
          } catch {
            return {};
          }
        })();

        if (method === 'GET' || method === 'HEAD') {
          // ⚠️ 必须 await + try/catch：action 抛错时如果让它 reject，
          // 会被上层兜成 500，而「库打不开」是操作结果不是服务挂了。
          try {
            return await deps.sessionConfigAction(query, { op: 'get' });
          } catch (e) {
            return { ok: false, error: String(e?.message ?? e) };
          }
        }
        if (method !== 'POST') {
          return { ok: false, error: '只支持 GET（读配置）和 POST（执行动作）' };
        }
        const ctype = String(req.headers?.['content-type'] ?? '');
        if (!ctype.includes('application/json')) {
          return { ok: false, error: 'POST 的 content-type 必须是 application/json' };
        }
        try {
          const body = await readJsonBody(req);
          return await deps.sessionConfigAction(query, body);
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    });
  }

  // 调试记录（002 Phase 7）：列出本会话的 LLM 调用 / 看单条详情 / 清空。
  // 与 session-config 同样的「一条 exact 路由 + body.op」风格。
  if (typeof deps.llmCallsAction === 'function') {
    routes.push({
      path: '/qq-bridge/llm-calls',
      handle: async (req) => {
        const method = String(req?.method ?? 'GET').toUpperCase();
        const query = (() => {
          try {
            const u = new URL(String(req?.url ?? '/'), 'http://localhost');
            const o = {};
            for (const [k, v] of u.searchParams) o[k] = v;
            return o;
          } catch {
            return {};
          }
        })();

        if (method === 'GET' || method === 'HEAD') {
          try {
            return await deps.llmCallsAction(query, { op: 'list' });
          } catch (e) {
            return { ok: false, error: String(e?.message ?? e) };
          }
        }
        if (method !== 'POST') {
          return { ok: false, error: '只支持 GET（列表）和 POST（detail / clear）' };
        }
        const ctype = String(req.headers?.['content-type'] ?? '');
        if (!ctype.includes('application/json')) {
          return { ok: false, error: 'POST 的 content-type 必须是 application/json' };
        }
        try {
          const body = await readJsonBody(req);
          return await deps.llmCallsAction(query, body);
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    });
  }
  // 只读诊断：workspace 注册表真实状态（排查「会话进了未分组」用）
  if (typeof deps.diagWorkspaceAction === 'function') {
    routes.push({
      path: '/qq-bridge/diag-workspace',
      handle: async (req) => {
        const query = (() => {
          try {
            const u = new URL(String(req?.url ?? '/'), 'http://localhost');
            const o = {};
            for (const [k, v] of u.searchParams) o[k] = v;
            return o;
          } catch {
            return {};
          }
        })();
        const method = String(req?.method ?? 'GET').toUpperCase();
        if (method === 'GET' || method === 'HEAD') return deps.diagWorkspaceAction(query, {});
        try {
          return await deps.diagWorkspaceAction(query, await readJsonBody(req));
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    });
  }
  // 删除 QQ 会话（彻底重置）。POST only，必须带 confirm:true。
  if (typeof deps.sessionResetAction === 'function') {
    routes.push({
      path: '/qq-bridge/session-reset',
      handle: async (req) => {
        const method = String(req?.method ?? 'GET').toUpperCase();
        if (method !== 'POST') return { ok: false, error: '只支持 POST' };
        const query = (() => {
          try {
            const u = new URL(String(req?.url ?? '/'), 'http://localhost');
            const o = {};
            for (const [k, v] of u.searchParams) o[k] = v;
            return o;
          } catch {
            return {};
          }
        })();
        try {
          return await deps.sessionResetAction(query, await readJsonBody(req));
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    });
  }
  // 012：回顾的只读诊断 + 测试钩子。GET 看状态，POST 可 op=rewind 回拨内存时间。
  if (typeof deps.recapAction === "function") {
    routes.push({
      path: "/qq-bridge/recap",
      handle: async (req) => {
        const method = String(req?.method ?? "GET").toUpperCase();
        const query = (() => {
          try {
            const u = new URL(String(req?.url ?? "/"), "http://localhost");
            const o = {};
            for (const [k, v] of u.searchParams) o[k] = v;
            return o;
          } catch {
            return {};
          }
        })();
        if (method === "GET" || method === "HEAD") {
          try {
            return await deps.recapAction(query, {});
          } catch (e) {
            return { ok: false, error: String(e?.message ?? e) };
          }
        }
        if (method !== "POST") return { ok: false, error: "只支持 GET（读状态）和 POST（rewind）" };
        try {
          return await deps.recapAction(query, await readJsonBody(req));
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    });
  }

  // 004：记忆 recall 的只读诊断 + 测试钩子。
  //
  // ⚠️ 路由必须在这里**显式声明** —— 不是从传给 mountRoutes 的 deps 键自动生成的。
  //    2026-11-30 我第一版只往 deps 里加了 `recallAction`，接口直接 404。
  if (typeof deps.recallAction === 'function') {
    routes.push({
      path: '/qq-bridge/recall',
      handle: async (req) => {
        const method = String(req?.method ?? 'GET').toUpperCase();
        const query = (() => {
          try {
            const u = new URL(String(req?.url ?? '/'), 'http://localhost');
            const o = {};
            for (const [k, v] of u.searchParams) o[k] = v;
            return o;
          } catch {
            return {};
          }
        })();
        if (method === 'GET' || method === 'HEAD') {
          try {
            return await deps.recallAction(query, {});
          } catch (e) {
            return { ok: false, error: String(e?.message ?? e) };
          }
        }
        if (method !== 'POST') return { ok: false, error: '只支持 GET（读状态）和 POST（probe）' };
        try {
          return await deps.recallAction(query, await readJsonBody(req));
        } catch (e) {
          return { ok: false, error: String(e?.message ?? e) };
        }
      },
    });
  }

  for (const r of routes) {
    try {
      const dispose = webServer.register({
        kind: 'exact',
        path: r.path,
        handler: (req, res) => {
          // handle 可能是 async；统一 catch，绝不让异常逃出路由
          Promise.resolve()
            .then(() => r.handle(req))
            .then((body) => json(res, 200, body))
            .catch((e) => {
              deps.log?.(`[web] ${r.path} 失败：${e?.message ?? e}`);
              json(res, 500, { ok: false, error: 'internal' });
            });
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
