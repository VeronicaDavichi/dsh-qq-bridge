// 错误消息的人话化（007 REQ-4 / Task 1.3）。
//
// 一条错误必须说清三件事，缺一不可：
//   ① what —— 发生了什么（人话，不带错误码）
//   ② why  —— 大概率原因
//   ③ fix  —— 怎么修（能直接照做，不要「请联系管理员」这种废话）
//
// 为什么不直接把原始 message 给用户看：
//   `ECONNREFUSED 127.0.0.1:3001` 对写代码的人很清楚，对配 QQ 机器人的普通用户就是天书。
//   而 `401 Unauthorized` 最容易误导 —— 用户会以为「整个 token 错了」，
//   实际 90% 是 HTTP 和 WS 两个 token 填混了（这是本项目最高频的坑）。

/**
 * @typedef {object} HumanError
 * @property {string} what  发生了什么
 * @property {string} why   大概率原因
 * @property {string} fix   怎么修
 * @property {string} raw   原始信息（保留，方便排查）
 * @property {string} code  匹配到的错误类型（未命中为 'unknown'）
 */

/** 把 Error / 字符串 / 任意值统一取出可搜索的原文 */
function rawOf(error) {
  if (error == null) return '';
  if (typeof error === 'string') return error;
  if (typeof error === 'object') {
    const msg = error.message ?? error.error ?? error.msg;
    const code = error.code ? `[${error.code}] ` : '';
    const name = error.name && error.name !== 'Error' ? `${error.name}: ` : '';
    if (msg) return `${code}${name}${msg}`;
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }
  return String(error);
}

/**
 * 已知错误的映射表。
 *
 * 每条：`test` 是命中判断（对 raw 做正则），`what/why/fix` 是三件套。
 * 顺序有意义 —— 先匹配更具体的。
 */
const RULES = [
  {
    code: 'econnrefused',
    test: /ECONNREFUSED/i,
    what: '连不上 SnowLuma',
    why: '本机那个端口上没有服务在监听 —— 要么 SnowLuma 没启动，要么端口配错了',
    fix: '① 确认 SnowLuma 正在运行（它有个窗口，别关）\n' +
      '② 检查端口：wsUrl 默认 3001、httpUrl 默认 3000\n' +
      '③ 端口改了的话，把配置里的 wsUrl / httpUrl 一起改过来',
  },
  {
    // 401 最常见的原因不是「token 错」，而是「两个 token 填混」
    code: 'unauthorized',
    test: /\b401\b|Unauthorized|invalid token|token.*invalid/i,
    what: 'token 不对',
    why: 'HTTP token 和 WS token 是两个不同的值。绝大多数情况是把它们填成了同一个，' +
      '或者把 WS 的填到了 HTTP 那边',
    fix: '① 打开 SnowLuma 的配置，分别找 OneBot HTTP 和反向 WS 两处的 token\n' +
      '② 确认 httpTokenRef 指向 HTTP 那个、wsTokenRef 指向 WS 那个\n' +
      '③ 改完不用重启 DSH，保存配置后下一轮就会用新值',
  },
  {
    code: 'forbidden',
    test: /\b403\b|Forbidden/i,
    what: 'token 是对的，但没权限',
    why: 'QQ 账号可能被限制，或者这个群禁止机器人发言',
    fix: '① 确认机器人在目标群里（不是被踢了）\n' +
      '② 群设置里检查是否允许机器人发言\n' +
      '③ 换个小群试，排除是群的问题',
  },
  {
    code: 'entry-not-found',
    test: /unknown entry id|no such entry|entry.*not found/i,
    what: '找不到配置项',
    why: '插件版本和 DSH 对不上 —— 配置结构变了，但旧配置还在用',
    fix: '① 重启 DSH（设置页的配置结构是启动时读的）\n' +
      '② 还不行就重新安装插件，让配置回到默认',
  },
  {
    code: 'sqlite-corrupt',
    test: /SQLITE_CORRUPT|database disk image is malformed|file is not a database/i,
    what: '本地数据库坏了',
    why: '表情库或会话配置的 SQLite 文件损坏（断电、磁盘满、被别的程序占用过）',
    fix: '① 备份后删除 plugin-data 下的 .db 文件，重启会重建\n' +
      '② ⚠️ 重建会丢表情备注和会话级配置，文字聊天不受影响',
  },
  {
    code: 'ws-1006',
    test: /code[=:]\s*1006|1006/,
    what: 'WebSocket 握手失败',
    why: '90% 是 WS token 不对；也可能是 SnowLuma 还没就绪、或者端口被占',
    fix: '① 先查 wsTokenRef 指向的值是不是 WS 那个 token\n' +
      '② 确认 SnowLuma 的 3001 端口在你填的地址上\n' +
      '③ 插件会自动重连，改对配置后不用手动重启',
  },
  {
    code: 'timeout',
    test: /ETIMEDOUT|timed? ?out|TimeoutError/i,
    what: '请求超时',
    why: '对端没在预期时间内响应 —— 要么它卡住了，要么网络/本机负载高',
    fix: '① 等一下自动重试（插件有超时与重连）\n' +
      '② 持续超时就看 SnowLuma 的窗口有没有卡死\n' +
      '③ 本机 CPU/磁盘打满也会这样',
  },
  {
    code: 'enotfound',
    test: /ENOTFOUND|getaddrinfo/i,
    what: '地址解析不了',
    why: 'wsUrl / httpUrl 里写了不存在的域名，或者 dns 有问题',
    fix: '① 本地 SnowLuma 就用 127.0.0.1，别写机器名\n' +
      '② 远程的话确认域名拼写和网络可达',
  },
  {
    code: 'llm-401',
    test: /LlmError.*401|api.*key.*invalid|Incorrect API key/i,
    what: 'LLM 的 API key 不对',
    why: 'DSH 里配的模型凭证失效或过期了',
    fix: '① 去 DSH 设置 → 模型，重新填 key\n' +
      '② 这不影响收发 QQ 消息，只是暂时回不了话',
  },
  {
    code: 'preset',
    test: /preset.*(not found|broken|unavailable)|服务.*registered at/i,
    what: '人设没生效',
    why: '插件注册的 preset 失败了 —— 模型会用 DSH 默认的编程助手人设，' +
      '在群里一本正经地讲 markdown',
    fix: '① 看日志里 [preset] 那几行，通常有具体原因\n' +
      '② 常见原因是 preset 里引用了不存在的插件包\n' +
      '③ 临时办法：把人设写到 llm.personaPrefix（不依赖 preset）',
  },
];

/**
 * 把任意错误翻译成人话三件套。
 *
 * **永不抛错**（错误处理本身不能成为新的崩溃源）。
 *
 * @param {unknown} error
 * @returns {HumanError}
 */
export function humanize(error) {
  const raw = rawOf(error);

  for (const rule of RULES) {
    if (rule.test.test(raw)) {
      return { what: rule.what, why: rule.why, fix: rule.fix, raw, code: rule.code };
    }
  }

  // 兜底：不猜原因，但把原文原样交出去，方便贴给会看日志的人
  return {
    what: '出了个没见过的错',
    why: '这条不在已知错误表里，所以没法给准确原因 —— 但原文保留在下面',
    fix: `把下面这行连同上下文一起看一眼：\n${raw || '（错误信息是空的）'}`,
    raw,
    code: 'unknown',
  };
}

/**
 * 压成一行（日志用）。
 *
 * @param {unknown} error
 * @returns {string}
 */
export function humanizeOneLine(error) {
  const h = humanize(error);
  return `${h.what} —— ${h.why}`;
}

/**
 * 压成多行文本（通知 / 面板用）。
 *
 * @param {unknown} error
 * @returns {string}
 */
export function humanizeBlock(error) {
  const h = humanize(error);
  return [`出了什么事：${h.what}`, `为什么：${h.why}`, `怎么修：${h.fix}`].join('\n');
}
