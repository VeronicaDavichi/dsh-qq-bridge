// dsh-qq-bridge：把 QQ 群聊接进 DeepSeek Harness。
//
// 设计要点（详见 specs/）：
//   - 代码做决策：唤醒判定 / 冷却 / 白名单全在代码里，LLM 只负责说话
//   - 零工具：agent/created 时 restrict({allow:[]})，模型看不到任何工具
//   - 一句话：单轮、低频、不刷屏
//
// P0 范围：单账号 + 单群 + 纯文字。表情/记忆/双层隐藏消息是后续阶段。
import { Config } from './src/config.js';
import { SnowLumaTransport } from './src/transport/snowluma.js';
import { evaluateWake } from './src/wake.js';
import {
  buildVisibleMessage,
  hasSystemHead,
  injectHiddenContext,
  buildPromptHint,
  buildSelfNote,
} from './src/hidden.js';
import { buildRecap } from './src/recap-runner.js';
import { shouldRecall, recallAll, pickMemoryTools, REASON_SWITCH } from './src/recall.js';
import { shouldRecap, RECAP_MODULE_VERSION } from './src/recap.js';
import {
  sessionKeyOf,
  encodeSessionId,
  isAllowedFor,
  emergencySessionId,
  toolModeCommand,
} from './src/accounts.js';
import { FaultReporter, faultsForUi } from './src/faults.js';
import { TitleManager, groupTitle, privateTitle } from './src/title.js';
import { ensureAccountWorkspace } from './src/workspace.js';
import { maybeCompact } from './src/compact.js';
import { BridgeServer } from './src/server.js';
import { makeTokenResolvers } from './src/secrets.js';
import { buildOutgoing } from './src/output.js';
import {
  collectKnownSecrets,
  guardOutgoingText,
  sanitizeSensitiveStream,
} from './src/sensitive-output.js';
import {
  parseMemoryTool,
  memoryToolAllow,
  isSkillAvailable,
} from './src/memory-tool.js';
import { resolveSkillDependencies } from './src/skill-deps.js';
import { registerAccountPresets, accountPresetId } from './src/preset.js';
import { installPersona, DEFAULT_PERSONA } from './src/persona.js';
import {
  planRepeat,
  looksLikeRepeat,
  looksLikeSelfRepeat,
  ownTextsFrom,
  detectGroupEcho,
} from './src/repeat.js';
import { shouldQuoteReply } from './src/quote.js';
import { quickDecide } from './src/quick.js';
import { preflight, logPreflight } from './src/preflight.js';
import { buildForm } from './src/config-form.js';
import { listLexiconGroups } from './src/sticker-lexicon.js';
import { stickerCategoriesFor } from './src/stickers.js';
import { createSceneIndexCache } from './src/sticker-retrieve.js';
import { createSkillGuideProvider } from './src/mcp-skill-runtime.js';
import { visibleMcpServers, renderSkillGuide, defaultSkillFor } from './src/mcp-skill.js';
import { mcpServersOf } from './src/tool-filter.js';
import { candidateMcpServers } from './src/mcp-visible.js';
import { makeTextSender } from './src/send-guard.js';
import {
  shouldJudgeAttention,
  DEFAULT_WINDOW_MS,
  DEFAULT_BATCH_MS,
  DEFAULT_BATCH_COUNT,
  DEFAULT_CONTEXT,
} from './src/attention.js';
import { judgeAttention } from './src/attention-judge.js';
import {
  shouldFlushObserve,
  buildObserveDigest,
  parseObserveItems,
  pickMemoryWriteTools,
  OBSERVE_SYSTEM,
  DEFAULT_EVERY_MS as OBSERVE_EVERY_MS,
  DEFAULT_MAX_MESSAGES as OBSERVE_MAX_MESSAGES,
  DEFAULT_MAX_ITEMS as OBSERVE_MAX_ITEMS,
} from './src/observe.js';
import { collectOnce } from './src/llm-once.js';
import {
  checkInstallDir,
  isPortListening,
  startSnowLuma,
  stopByPid,
  isAlive,
} from './src/snowluma-launcher.js';
import {
  shouldReflect,
  parseReflect,
  attentionFromScore,
  personaDiff,
  REFLECT_SYSTEM,
  DEFAULT_EVERY_MS as REFLECT_EVERY_MS,
  DEFAULT_MAX_MESSAGES as REFLECT_MAX_MESSAGES,
  DEFAULT_MAX_ITEMS as REFLECT_MAX_ITEMS,
} from './src/affinity.js';
import { createRedescJobs, JOB_RUNNING } from './src/redesc-job.js';
import {
  Cursor,
  createAccumulator,
  tapStream,
  redactRequest,
  buildCallRow,
  buildPayload,
} from './src/llm-tap.js';
import {
  ensureLlmCallTables,
  insertCall,
  listCalls,
  getCall,
  clearSession as clearCallSession,
  statsOf as callStatsOf,
  isDebugLevel,
} from './src/llm-call-db.js';
import { mountRoutes } from './src/web-routes.js';
import path from 'node:path';

export const name = 'dsh-qq-bridge';
// ⚠️ 2026-11-30：加 `tools`。
//
// 003 需要读「这个账号真实注册了哪些 MCP 工具」（`tools.getAll(agent)`）来算可见集合。
// 踩过两次：
//   ① 直接 `ctx.tools` ⇒ 抛 `cannot get property "tools" without inject`
//   ② 改用 `ctx.get('tools')` ⇒ 返回 undefined（未 inject 的服务在 Cordis 里看不见）
// 而 `agent.ctx.tools` 是好的（agent 运行时注入了），所以这个坑很隐蔽 ——
// 只有从插件自己的 ctx 访问时才炸。
//
// `tools` 是 DSH 核心服务（dsh-base 提供），加进 inject 是安全的。
export const inject = ['agents', 'sessions', 'tools'];
export { Config };

/**
 * 解包 schemastery 的 volatile 引用。
 *
 * ⚠️ 坑：带 `.extra('volatile', true)` 的字段，DSH 传进来时**不是原始值**，
 * 而是 `{ get: fn, [Symbol(cosmokit.volatile.write)]: fn }` 这样的引用对象。
 * 直接 `if (!config.enabled)` 判断会永远为真（对象是 truthy），
 * 必须 `.get()` 才能拿到真正的值。
 *
 * 解包后所有字段都是普通值，业务代码里不要再出现 `.get()`。
 */
function unwrap(value) {
  if (value == null) return value;
  if (typeof value.get === 'function') return unwrap(value.get());
  if (Array.isArray(value)) return value.map(unwrap);
  if (typeof value === 'object') {
    const plain = {};
    for (const [k, v] of Object.entries(value)) plain[k] = unwrap(v);
    return plain;
  }
  return value;
}

export function apply(ctx, rawConfig) {
  const config = unwrap(rawConfig);
  const log = (...a) => {
    // 结构化前缀，方便 grep
    console.log('[qq-bridge]', ...a);
  };

  // 没有「插件总开关」—— 装了就是接管（2026-11-24 主人要求删掉那个字段）。
  // 不想接某个群就把群从白名单拿掉；想彻底停就禁用插件本身。

  // 配置预检（007 REQ-3）：抓「合法但不完整」的配置。
  // 类型错由 DSH 的 schemastery 拦在插件之前，这里管的是
  // 「字段类型都对，但组合起来就是跑不起来 / 不是你要的」。
  const pre = preflight(config);
  logPreflight(pre, log);

  // ⚠️ 2026-11-25 修一个死锁：
  //   配置清空后 preflight 会 blocked，如果这时就 `return`，
  //   `/qq-bridge/config` 路由也不会挂载 —— 用户就**没有任何办法把配置填回来**。
  //   所以：blocked 时**不接管消息**（accounts 为空 ⇒ 没有 transport ⇒ 本来也收不到），
  //   但**照样挂状态与配置路由**，让用户能去修。
  if (pre.blocked) {
    log('[preflight] 有错误级问题，暂不接管消息（配置页与状态页仍然可用，去那里修）');
  }

  const accountList = (config.accounts ?? []).filter((a) => a?.qq);
  if (accountList.length === 0) {
    // ⚠️ 同样不能直接 return —— 否则配置页挂不上，用户填不了账号。
    log('没有配置账号（accounts[].qq 全为空）—— 状态与配置页仍会挂载，去那里填');
  }

  /** 每个账号一套 { account, transport } */
  const bots = [];

  // 故障上报（008）：多账号共享一份健康视图，通知时取一个连着的通道。
  // SnowLuma 全断时发不出去，所以它只会记录不会通知。
  const faults = new FaultReporter({
    transport: () => bots.find((b) => b.transport.connected)?.transport ?? null,
    log,
    contactQQ: config.emergency?.contactQQ ?? '',
    // 通知范围由用户配（008 REQ-1 / Task 1.2）。
    //
    // ⚠️ **空数组就是「一类都不通知」**，不能回退默认 ——
    // 用户把三类全去掉，意思是「别烦我」，不是「用默认值」。
    // 只有字段缺失（undefined）才退回 FaultReporter 自己的默认。
    notifyKinds: Array.isArray(config.emergency?.notify) ? config.emergency.notify : undefined,
    cooldownMs: config.emergency?.cooldownMs ?? 300000,
  });

  for (const account of accountList) {
    const secrets = makeTokenResolvers(ctx, account, log);

    const transport = new SnowLumaTransport(
      {
        wsUrl: account.wsUrl,
        httpUrl: account.httpUrl,
        // 两个 token 都走异步解析器：配置里只放「变量名」，真值在 credentials / 环境变量
        getHttpToken: secrets.getHttpToken,
        getWsToken: secrets.getWsToken,
        wsConfigured: secrets.wsConfigured,
        selfId: account.qq,
        // 2026-12-01：演练闸门下移到 transport 的 `_call`。
        // 业务层那些 dryRun 判断**保留**（多一层保险 + 给人话日志），
        // 但真正兜底的是这里 —— 有它之后任何新出口都漏不出去。
        dryRun: account.dryRun === true,
      },
      // 日志加账号前缀，多账号时能分清是谁
      (...a) => log(`[${account.qq}]`, ...a),
    );

    // 连接状态变化 → 故障/恢复（多账号时任一不健康就报）
    transport.onStatus(({ connected, good }) => {
      if (!connected) {
        // 带上关闭码：1006 = 握手被拒（多半是 token 或端口），
        // 纯文字「未连接」humanize 认不出来，用户就得不到修复建议。
        const code = transport.lastCloseCode || 0;
        faults.report(
          'snowluma',
          `${account.qq} 的 WS 未连接（code=${code || '未知'}），重连中`,
          code ? `code=${code}` : undefined,
        );
        return;
      }
      if (good === false) {
        faults.report(
          'snowluma',
          `${account.qq} 账号状态不健康（good=false）：能调 API 但收不到消息。` +
            '通常是 QQ 客户端 hook 失效，需要重启 QQ 再重启 SnowLuma。',
        );
        return;
      }
      // 所有账号都健康才算恢复
      const allHealthy = bots.every((b) => !b.transport.connected || b.transport._lastGood !== false);
      if (allHealthy) faults.recover('snowluma');
    });

    bots.push({ account, transport, secrets });
  }

  // 发送前敏感守卫（2026-12-15）：非紧急联系人会话一律不许看到 LLM 模板 / API key / 已知密钥。
  // 紧急联系人会话 = 用配置拼出来的 sessionId（不是按目标 QQ 号判断）。
  const emergencySessionIdOf = (account) => emergencySessionId(account, config.emergency?.contactQQ);
  /**
   * 紧急联系人会话的「完全权限」（2026-12-15 主人要求）：
   * 调权限预设服务切到 danger-full-access（sandbox=danger-full-access + approval=never），
   * 这样 pwsh/文件工具不再触发审批/沙箱拒绝，也不用用户手点。
   * 按 sessionId 设置，只影响这一个会话；重启后 agent/created 会重新 ensure。
   */
  const ensureEmergencyFullPermission = (sessionId) => {
    try {
      const sessions = ctx.get('sessions') ?? ctx.sessions;
      const sess = typeof sessions?.get === 'function' ? sessions.get(sessionId) : undefined;
      if (!sess) {
        log(`[permission] ${sessionId} 拿不到 session，跳过完全权限`);
        return false;
      }
      const svc = ctx.get('permissionPresets');
      if (!svc || typeof svc.set !== 'function') {
        log(`[permission] ${sessionId} permissionPresets 服务不可用，无法设完全权限`);
        return false;
      }
      svc.set(sess, 'danger-full-access');
      return true;
    } catch (e) {
      log(`[permission] ${sessionId} 设置完全权限失败：${String(e?.message ?? e).slice(0, 120)}`);
      return false;
    }
  };
  const knownSecrets = collectKnownSecrets(process.env);
  // 2026-12-15 主人要求：所有 QQ 会话都允许只读联网（web_search / web_fetch），
  // 其他工具（pwsh / 文件 / 长期记忆等）仍按原规则收紧。
  const READONLY_WEB_TOOLS = ['web_search', 'web_fetch'];
  for (const b of bots) {
    for (const field of ['httpToken', 'wsToken']) {
      const v = String(b.account?.[field] ?? '').trim();
      if (v.length >= 8) knownSecrets.push(v);
    }
  }
  /**
   * 生成某账号的发送前守卫；异步补齐 SnowLuma 两个 token（从 credentials/环境变量解析）
   * 也加入「已知密钥」列表，避免原始长 token 被模型背出来。
   */
  const makeOutgoingGuard = (bot, key) => {
    const secrets = bot?.secrets;
    let extraSecrets = null;
    return async ({ scope, targetId, text, why }) => {
      // 敏感内容一律拦截：即使是紧急联系人会话也不放行（模板/密钥绝不能出现在 QQ）
      if (extraSecrets === null) {
        extraSecrets = [];
        try {
          const h = await secrets?.getHttpToken?.();
          if (typeof h === 'string' && h.trim().length >= 8) extraSecrets.push(h.trim());
        } catch {
          /* 取不到就不加 */
        }
        try {
          const w = await secrets?.getWsToken?.();
          if (typeof w === 'string' && w.trim().length >= 8) extraSecrets.push(w.trim());
        } catch {
          /* 取不到就不加 */
        }
      }
      const verdict = guardOutgoingText({
        text,
        secrets: [...knownSecrets, ...extraSecrets],
      });
      if (verdict.blocked) {
        log(
          `[${key}] ⛔ 已拦截敏感内容，未发送到 ${scope}:${targetId}（${verdict.reason}` +
            `${why ? `，${why}` : ''}）`,
        );
      }
      return verdict;
    };
  };

  // 会话标题管理（001 机制 6 + 009）：基础名「群名（群号）」+ 故障时 ⚠️ 前缀
  // ⚠️ 不能在 apply 时取服务：那时 sessionTitle 还没就绪（实测拿到 undefined）。
  // 延迟到第一次真的要用时再取。
  let titles;
  const getTitles = () => {
    if (titles !== undefined) return titles || null;
    const svc = ctx.get('sessionTitle');
    if (!svc) return null; // 还没就绪，下次再试
    titles = new TitleManager({ sessionTitle: svc, log });
    log('[title] 标题管理已就绪');
    return titles;
  };

  /**
   * 清理「已经正常但仍残留 ⚠️」的标题（2026-12-15 主人报）。
   *
   * `⚠️ ` 是持久化的 `session/title` 事件：上一进程挂的告警前缀，在重启后的
   * 新进程里 faultKinds 是空的，没人会再去改它 —— 于是侧栏一直挂着 ⚠️。
   * 启动 / 配置变更建会话之后，主动按真实标题摘一次。
   *
   * sessionTitle 服务可能比建会话晚就绪，所以最多重试约 10 秒。
   * @param {string[]} sessionIds
   */
  const clearStaleTitleWarnings = (sessionIds) => {
    const ids = [...new Set((sessionIds ?? []).map(String).filter(Boolean))];
    if (!ids.length) return;
    let tries = 0;
    const tick = () => {
      const tm = getTitles();
      if (!tm) {
        if (++tries < 20) {
          const timer = setTimeout(tick, 500);
          if (typeof timer.unref === 'function') timer.unref();
        }
        return;
      }
      const sessions = ctx.get('sessions') ?? ctx.sessions;
      for (const sid of ids) {
        try {
          const sess = typeof sessions?.get === 'function' ? sessions.get(sid) : undefined;
          if (sess) tm.clearStaleWarn(sess);
        } catch {
          /* 单个会话失败不影响其它 */
        }
      }
    };
    tick();
  };

  /**
   * 取某个 agent 真实可见的工具名（DSH 的 API 是 `tools.getAll(agent)`）。
   *
   * ⚠️ 2026-12-15：原来到处写 `tools.schemas()` —— 这个 DSH 版本**根本没有该方法**，
   * 一直静默返回空，导致：
   *   - `resolveToolAllow` 拿不到 available，未加载的 `amarantine` 原样传给
   *     `tools.restrict()` 抛错 → 整段收紧失败，模型反而看到全部工具；
   *   - 记忆工具、MCP 可见集也全是空（误报「工具未加载」）。
   * 保留 `schemas()` 兜底只为兼容不同版本。
   *
   * @param {object|null} svc  tools 服务（`agent.ctx.get('tools')`）
   * @param {object} [agent]
   * @returns {string[]}
   */
  const toolNamesOf = (svc, agent) => {
    if (!svc) return [];
    let defs;
    if (typeof svc.getAll === 'function') {
      try {
        defs = svc.getAll(agent);
      } catch {
        try {
          defs = svc.getAll();
        } catch {
          defs = undefined;
        }
      }
    }
    if (!Array.isArray(defs) && typeof svc.schemas === 'function') {
      try {
        defs = svc.schemas();
      } catch {
        defs = undefined;
      }
    }
    if (!Array.isArray(defs)) return [];
    return defs
      .map((x) => (typeof x === 'string' ? x : String(x?.name ?? '')))
      .filter(Boolean);
  };

  /**
   * 扫一个 skill 的依赖 MCP / skill（需要活 agent 的 skills / tools 作用域）。
   *
   * - 显式 frontmatter `depends-on` 优先，正文启发式兜底；
   * - 依赖的 skill 递归扫（防环）；
   * - 读不到原始文件（虚拟 skill）就退回 description + content 扫描。
   *
   * @param {object} agent
   * @param {string[]} tools  该 agent 的真实已加载工具名
   * @param {string} rootName
   */
  const scanSkillDepsForAgent = async (agent, tools, rootName) => {
    const skillsSvc = agent?.ctx?.get?.('skills') ?? ctx.get('skills') ?? null;
    let list = [];
    try {
      list =
        typeof skillsSvc?.list === 'function'
          ? (await skillsSvc.list({ scope: agent })) ?? []
          : [];
    } catch {
      list = [];
    }
    const skillNames = (Array.isArray(list) ? list : [])
      .map((s) => (typeof s === 'string' ? s : String(s?.name ?? '')))
      .filter(Boolean);
    const cache = new Map();
    const loadSkill = async (name) => {
      if (cache.has(name)) return cache.get(name);
      let def;
      try {
        def = await skillsSvc?.get?.(name, { scope: agent });
      } catch {
        def = undefined;
      }
      let text;
      if (def) {
        if (def.path) {
          try {
            const fsp = await import('node:fs/promises');
            text = await fsp.readFile(def.path, 'utf8');
          } catch {
            text = undefined;
          }
        }
        if (!text) {
          text = [def.description, def.whenToUse, def.content].filter(Boolean).join('\n') || undefined;
        }
      }
      cache.set(name, text);
      return text;
    };
    return resolveSkillDependencies(rootName, { loadSkill, skillNames, tools });
  };

  /** 群名缓存：避免每次都调 get_group_info */
  const groupNames = new Map();

  /**
   * 009：`/qq-bridge/health` 的统一返回体。
   *
   * 在 008 的 `snapshot()` 之上加两块给人和 UI 看的东西：
   *   `faults` ← 只含 down 的故障，带 label/impact/since/detail/severity，按严重度排序
   *   `why`    ← 「当前为什么没生效」的人话（REQ-8）
   *
   * ⚠️ `states` / `history` / `config` **保持原样**：002 的 E2E 和既有排查习惯都在用，
   * 不能因为加字段把它们改名或删掉。
   */
  const healthPayload = () => {
    let snap = { states: {}, history: [] };
    try {
      snap = faults.snapshot();
    } catch {
      /* 快照挂了也要能返回结构 */
    }
    let why = [];
    try {
      why = whyNotEffective();
    } catch (e) {
      why = [{ topic: 'why', reason: `生成说明时出错：${String(e?.message ?? e).slice(0, 120)}` }];
    }
    return { ...snap, faults: faultsForUi(snap), why, config: pre };
  };

  /**
   * 009 / REQ-8：把「当前为什么没生效」逐条说清，**带判断依据的具体值**。
   *
   * 反面教材（改之前）：一句 `[quick] 该账号没有可用表情分类（库为空 / 分类下没图 / 表情系统关闭）`
   * 把三种修法完全不同的原因混在一起 —— 排查时只能自己去翻配置猜。
   *
   * 这里只读现成的 config / 缓存，不做任何写操作；读不到就少说一条，不抛。
   */
  const whyNotEffective = () => {
    const out = [];

    // ① 表情系统：三种原因分开列（开关 / 库空 / 未分类）
    const st = config.sticker ?? {};
    if (!st.enabled) {
      out.push({
        topic: 'sticker',
        reason: '表情总开关关闭，所以不会自动发表情',
        evidence: 'sticker.enabled=false',
        fix: '去配置页把「响应 → 表情」打开',
      });
    } else {
      try {
        // 这里只能同步拿缓存里的统计；没同步过就不妄下结论
        const accs = bots.map((b) => String(b.account.qq));
        out.push({
          topic: 'sticker',
          reason: '表情总开关已开；具体为什么没发看 quick 日志里的分类数',
          evidence: `sticker.enabled=true, accounts=${accs.length}`,
          fix: '若仍不发，去表情页点「同步表情」或「重建分类」',
        });
      } catch {
        /* 忽略 */
      }
    }

    // ② 工具：开了就是白名单，没开就是零工具
    //    ⚠️ 这里只报**真实存在的字段**（tools.enabled / tools.allow）。
    //    2026-11-26 我一开始写了个 `config.persona.enabled` —— 那个组压根不存在
    //    （人设是走 systemPrompt 服务注入的，没有开关），等于在 why 里撒谎。
    //    REQ-8 要求「带判断依据的具体值」，编出来的依据比不写更糟。
    try {
      const t = config.tools ?? {};
      if (!t.enabled) {
        out.push({
          topic: 'tools',
          reason: '工具全关（零工具），模型无法调用任何工具',
          evidence: 'tools.enabled=false',
          fix: '若希望它能查资料/读写文件，去配置页打开工具并填白名单',
        });
      } else {
        const allow = Array.isArray(t.allow) ? t.allow : [];
        out.push({
          topic: 'tools',
          reason: allow.length ? `工具已开，白名单 ${allow.length} 项` : '工具已开但白名单为空 ⇒ 实际还是零工具',
          evidence: `tools.enabled=true, allow.length=${allow.length}`,
          fix: allow.length ? '无需处理' : '去配置页把要用的工具名加进白名单',
        });
      }
    } catch {
      /* 忽略 */
    }

    // ③ 快问快答：关掉不会错，但会多花 token
    try {
      if (config.quick && config.quick.enabled === false) {
        out.push({
          topic: 'quick',
          reason: '快问快答关闭，每条消息都走完整 LLM turn（更慢更贵，但回复质量更高）',
          evidence: 'quick.enabled=false',
          fix: '若想省 token，去配置页打开快问快答',
        });
      }
    } catch {
      /* 忽略 */
    }

    // ③ LLM 路由：没指定 provider/model 时会走 DSH 默认，可能与预期不同
    if (!config.llm?.provider) {
      out.push({
        topic: 'llm',
        reason: '没有显式指定 provider，会用 preflight 里的强制路由',
        evidence: `llm.provider=${JSON.stringify(config.llm?.provider ?? null)}`,
        fix: '通常无需改；想固定就走配置页选 provider/model',
      });
    }

    // ④ 回顾（012）：说清「会不会补背景」。
    //
    // ⚠️ 只报**真实存在**的字段。插件 Config 里**没有 recap 组**
    // （回顾的 5 个配置项是会话级的，走 002 的三层继承），
    // 所以不能编一个 `config.recap.enabled` 出来 —— 那和 009 修过的坑一样，
    // 等于在「为什么没生效」里撒谎。
    out.push({
      topic: 'recap',
      reason:
        '回顾是会话级配置：默认「距上次活动 30 分钟以上」才在睡醒后补一段群聊背景；' +
        '具体某个群此刻会不会注入，用 /qq-bridge/recap?sessionId= 查',
      evidence: 'recap 的 5 个字段在会话配置的「回顾」分组里',
      fix: '想关掉就在该群的会话配置里把「回顾」关掉',
    });

    // ⑤ 当前有故障时，直接说「所以什么功能不可用」
    try {
      for (const f of faultsForUi(faults.snapshot())) {
        if (f.kind === 'snowluma') continue; // 已经全断了，没必要再解释
        out.push({
          topic: `fault:${f.kind}`,
          reason: f.impact,
          evidence: `${f.label} down：${f.detail || '无详情'}`,
          fix: '看 /qq-bridge/health 的 history，或重启连接后重试',
        });
      }
    } catch {
      /* 忽略 */
    }

    return out;
  };

  /**
   * 009：给某个会话记上一种故障 ⇒ 标题加 `⚠️`（按种类聚合，集合清空才去掉）。
   *
   * 为什么要走 `TitleManager.markFaultDown` 而不是直接 `setWarn(true)`：
   * 一个会话可能同时有 llm + db 两种故障，各自直接 setWarn 的话，
   * 「llm 恢复」会把「db 还挂着」的 ⚠️ 一起去掉 —— 假恢复。
   *
   * @param {object} session
   * @param {string} kind  db / llm / memory / embedding
   */
  const markSessionFaultDown = (session, kind) => {
    try {
      getTitles()?.markFaultDown(session, kind);
    } catch (e) {
      log(`[fault] 标记会话故障失败（不影响主流程）：${e?.message ?? e}`);
    }
  };

  /** 009：某种故障恢复（集合清空才真的去掉 ⚠️） */
  const markSessionFaultUp = (session, kind) => {
    try {
      getTitles()?.markFaultUp(session, kind);
    } catch (e) {
      log(`[fault] 清除会话故障失败（不影响主流程）：${e?.message ?? e}`);
    }
  };

  /**
   * 009：按 sessionId 标记（HTTP 路由里只有 id，没有 session 对象）。
   * 拿不到 session 就静默跳过 —— 标题装饰是锦上添花，不能因为它让接口报错。
   */
  const markSessionFaultById = (sessionId, kind) => {
    try {
      const sid = String(sessionId ?? '').trim();
      if (!sid) return;
      const sessions = ctx.get('sessions') ?? ctx.sessions;
      const sess = typeof sessions?.get === 'function' ? sessions.get(sid) : undefined;
      if (sess) markSessionFaultDown(sess, kind);
    } catch {
      /* 忽略 */
    }
  };

  /**
   * 009：db 读写成功 ⇒ 认为 db 恢复。
   *
   * 注意这里 `faults.recover('db')` 是**进程级**的（db 就一个），
   * 但会话名的 ⚠️ 是**会话级**的 —— 所以两个都要做：
   * 全局恢复让 `/health` 的告警区消失，会话级恢复让那个群的 `⚠️` 去掉。
   */
  const dbOk = (sessionId) => {
    try {
      faults.recover('db');
    } catch {
      /* 忽略 */
    }
    clearSessionFaultById(sessionId, 'db');
  };
  const clearSessionFaultById = (sessionId, kind) => {
    try {
      const sid = String(sessionId ?? '').trim();
      if (!sid) return;
      const sessions = ctx.get('sessions') ?? ctx.sessions;
      const sess = typeof sessions?.get === 'function' ? sessions.get(sid) : undefined;
      if (sess) markSessionFaultUp(sess, kind);
    } catch {
      /* 忽略 */
    }
  };

  /**
   * 每个会话的「自上次触发以来的新消息」队列（001 的增量设计）。
   *
   * 语义不是「最近 N 条」，而是：**上一轮触发句之后 → 本轮触发句** 的全部消息。
   * 中间那些没触发唤醒的消息（概率没中 / 冷却中）会攒着，下次触发一起给模型看。
   *
   * @type {Map<string, {list: Array<{name:string,id:string,text:string}>, shown: number}>}
   */
  const pendingMessages = new Map();
  const MAX_PENDING = 50;

  /**
   * 取「上次触发之后」的新消息（含当前这条，最后一条就是本次触发句），
   * 并推进游标。
   */
  /**
   * 从近期消息里建「QQ号 → 昵称」表，给 `@号码` 补名字用。
   *
   * 为什么只查近期：@ 的对象绝大多数是刚刚说过话的人（引用/回复场景），
   * 为了一次渲染去调群成员列表（几百人）不划算。查不到就保持 `@号码`。
   *
   * @param {Array<{name?: string, id?: string}>} messages
   * @returns {Record<string, string>}
   */
  function nameMapFrom(messages) {
    /** @type {Record<string, string>} */
    const out = {};
    for (const m of Array.isArray(messages) ? messages : []) {
      const id = String(m?.id ?? '').trim();
      const name = String(m?.name ?? '').trim();
      // 名字为空或等于号码时不必记（补了也无信息量）
      if (id && name && name !== id) out[id] = name;
    }
    return out;
  }

  function takeIncrement(key, msg) {
    let st = pendingMessages.get(key);
    if (!st) {
      st = { list: [], shown: 0 };
      pendingMessages.set(key, st);
    }

    // 2026-12-07：notice（拍一拍）**不进增量**。
    //
    // 它不是聊天消息，进增量会污染四个下游：
    //   ① 复读判定（两人连拍 ⇒ 以为在刷同一句 ⇒ 真的把这句话发出去）
    //   ② 表情场景检索（拿它当语境去查图）
    //   ③ recall 查询词（拿它去查记忆）
    //   ④ 群聊记录（模型看到一串「拍了拍你」，占用名额）
    //
    // 只把「已展示水位」推到队尾，避免下一轮真的消息把陈年增量一起带出来。
    if (msg.notice === true) {
      st.shown = st.list.length;
      return [];
    }

    st.list.push({
      name: msg.senderName || msg.senderId,
      id: msg.senderId,
      text: msg.text,
    });

    // 裁剪：保留最近 MAX_PENDING 条，游标同比前移
    if (st.list.length > MAX_PENDING) {
      const drop = st.list.length - MAX_PENDING;
      st.list.splice(0, drop);
      st.shown = Math.max(0, st.shown - drop);
    }

    const fresh = st.list.slice(st.shown);
    st.shown = st.list.length; // 本轮已经「展示」到队尾
    return fresh;
  }

  /**
   * 某账号的 Workspace（001 机制 6）：标题 `QQ:昵称（QQ号）`。
   * agent 创建时传 cwd 到这里，会话才会归到该 workspace 下，而不是「未分组」。
   * 延迟初始化：需要 transport 连着才能拿账号昵称。
   *
   * @param {{account: object, transport: SnowLumaTransport}} bot
   */
  const workspaces = new Map(); // qq → {dir,title,workspace} | null
  async function getAccountWorkspace(bot) {
    const { account, transport } = bot;
    const qq = String(account.qq);
    if (workspaces.has(qq)) return workspaces.get(qq);

    const registry = ctx.get('workspaceRegistry');
    if (!registry) {
      log('[workspace] workspaceRegistry 还没就绪，稍后再试');
      return null; // 不缓存失败，下次再试
    }

    const login = await transport.getLoginInfo();
    const rootDir = account.workspaceRoot || path.join(process.cwd(), 'workspaces');
    const ws = await ensureAccountWorkspace(registry, {
      rootDir,
      accountQQ: login?.qq || qq,
      accountName: login?.name || account.nickname || '',
      log,
    });
    workspaces.set(qq, ws);
    return ws;
  }

  /** 每个会话的运行态（内存，丢了就丢了 —— 不落盘是刻意的，重启即失忆） */
  // 表情场景索引缓存：按账号存，「条数 + 最大 updatedAt」变了才重建
  // （218 张建一次约 8ms，每轮都建就浪费；但长期不建又会在同步后用旧数据）
  const sceneIndexFor = createSceneIndexCache();

  const state = new Map();
  const stateOf = (key) => {
    if (!state.has(key)) {
      state.set(key, {
        lastSpokeAt: 0,
    // ── 关注期（2026-12-08）──
    // 被叫到之后到这里为止一直「盯着」群聊，见 src/attention.js 的设计说明。
    engagedUntil: 0,
    lastJudgeAt: 0,
    /** 还没被判断过的新消息（判断时取尾部 N 条） */
    pendingJudge: [],
    // ── 观察模式（2026-12-09）──
    /** 只看不回复时攒的消息 */
    observeBuf: [],
    /** 上次打包判断的时间（0 = 还没判过） */
    lastObserveFlushAt: 0,
    // ── 反思（2026-12-09）──
    /** 攒着等反思的消息 */
    reflectBuf: [],
    /** 上次反思时间（0 = 还没反思过） */
    lastReflectAt: 0,
        busy: false,
        lastCompactedUsage: 0,
        // 012：最后一次**活动**（收到并处理消息）的时间。
        // 注意与 lastSpokeAt 的区别：那个记的是「发言」——
        // 机器人整晚醒着但没说话时 lastSpokeAt 很旧，那会误判成休眠。
        lastActivityAt: 0,
        // 012：本轮回顾的中间结果（给诊断接口用，不落盘）
        lastRecap: null,
        // 001 Task 2.8：上一次**发表情**的时间（冷却用）。
        // 和 lastSpokeAt 不同 —— 发言不算发表情，两者各算各的。
        lastStickerAt: 0,
    // 004：上次查记忆的时间（Unix 毫秒，0 = 没查过）。节流用，也是诊断接口要看的。
    lastRecallAt: 0,
    // 004：上一次 recall 的结果摘要（内存态，重启即失忆）—— 诊断接口用
    lastRecall: null,
      });
    }
    return state.get(key);
  };

  // 2026-12-15：会话级工具模式覆盖（仅紧急联系人私聊会话的命令会改它）。
  // 值：'full'（全量工具）| 'config'（跟随账号配置，默认即零工具）。
  // 内存态：重启后紧急联系人会话回到默认 full；其他会话永远走配置。
  const sessionToolMode = new Map();

  /**
   * 本会话确实没有任何工具时，在消息旁再明确提示一次（2026-12-15）。
   * 真机：`/零工具` 重载后模型仍从历史里看见以前成功调用过 pwsh，误以为“工具持续可用”，
   * 又输出 DSML 模板。通用规则不够直接，这里针对零工具会话补一句「本轮没有任何工具」。
   */
  const zeroToolsHintFor = (sessionId, bot) => {
    try {
      const account = bot?.account ?? {};
      const emergency = sessionId === emergencySessionIdOf(account);
      const mode = emergency ? sessionToolMode.get(sessionId) ?? 'full' : 'config';
      if (mode === 'full') return '';
      const mem = parseMemoryTool(account);
      const baseAllow = config.tools?.enabled ? config.tools.allow ?? [] : [];
      if (baseAllow.length > 0 || mem.configured) return '';
      return (
        '（本轮除工具列表里可能提供的只读联网工具 web_search / web_fetch 外，' +
        '没有任何其他工具可用。历史里以前调用过 pwsh 或任何其他工具，不代表本轮还有；' +
        '被要求执行命令、curl、读写文件或加载 skill 时直接说做不到，' +
        '绝对禁止输出 DSML、tool_call、invoke 等工具调用模板。）'
      );
    } catch {
      return '';
    }
  };

  // 每个受限会话的当前工具限制（用于 web 工具就绪后重算 allow）。
  // 值：{ agent, baseAllow: string[], web: string[], dispose: () => void }
  const sessionRestrictions = new Map();

  /**
   * 工具重算（2026-12-15）：web_search / web_fetch 是按「路由就绪」异步加进 agent 的
   * （dsh-tool-web 的 addWhenRouteReady）。启动时它们可能还没对 agent 可见，
   * 首次 restrict 的 allow 里就没有它们；等 web 提供方/凭据就绪后这里重新 restrict，
   * 把已可见的只读联网工具补进 allow（baseAllow 仍是原配置 + 长期记忆工具）。
   */
  const refreshSessionTools = (sessionId) => {
    const sid = String(sessionId ?? '');
    const info = sessionRestrictions.get(sid);
    if (!info) return false;
    try {
      const tsvc = info.agent.ctx.get?.('tools') ?? info.agent.ctx.tools ?? null;
      const registered = toolNamesOf(tsvc, info.agent);
      const web = READONLY_WEB_TOOLS.filter((n) => registered.includes(n));
      const same = web.length === info.web.length && web.every((n, i) => n === info.web[i]);
      if (same) return false;
      try {
        info.dispose?.();
      } catch {
        /* 旧限制已释放 */
      }
      const nextAllow = [...new Set([...info.baseAllow, ...web])];
      const dispose = info.agent.ctx.tools.restrict({ allow: nextAllow });
      info.web = web;
      info.dispose = dispose;
      log(`[agent] ${sid} 工具重算：${nextAllow.length ? nextAllow.join(',') : '零工具'}`);
      return true;
    } catch (e) {
      log(`[agent] ${sid} 工具重算失败（忽略）：${String(e?.message ?? e).slice(0, 120)}`);
      return false;
    }
  };
  const refreshAllSessionTools = () => {
    for (const sid of [...sessionRestrictions.keys()]) refreshSessionTools(sid);
  };

  // ── 零工具：每个 QQ agent 创建时立刻收紧可见工具 ─────────────
  // 必须在 agent/created（serial + awaited）里做，保证第一个 turn 之前生效。
  // 注意：restrict 只能在 agent.ctx 上调用，插件 ctx 会抛 "requires a scoped context"。
  // 人设卡目录所在的 profile 根（2026-11-25）。
  // 只解析一次并缓存：DSH_PROFILE_DIR 在进程生命周期内不变，
  // 解析失败（理论上不该）就退回 null，人设会降级到全局/内置。
  let cachedProfileDir = null;
  const getProfileDir = async () => {
    if (cachedProfileDir) return cachedProfileDir;
    try {
      const { resolveProfileDir } = await import('./src/persona-cards.js');
      cachedProfileDir = await resolveProfileDir({ ctx });
      return cachedProfileDir;
    } catch (e) {
      log(`[persona] 解析 profile 目录失败（人设卡不可用，降级）：${e?.message ?? e}`);
      return null;
    }
  };

  /** 各账号自定义的会话前缀（给 isQqSession 用，避免写死 qqb-） */
  const sessionPrefixes = () => {
    const out = [];
    for (const b of bots) {
      const p = String(b.account.sessionPrefix ?? '').trim();
      if (p) out.push(p);
    }
    return out;
  };

  /** 同步版前缀判断（避免每次 await 动态 import） */
  const isQqSessionSync = (sid) => {
    const id = String(sid ?? '').trim();
    if (!id) return false;
    const list = new Set(['qqb-', 'qqtest-', ...sessionPrefixes()]);
    for (const p of list) if (id.startsWith(p)) return true;
    return false;
  };

  ctx.on('agent/created', async ({ agent }) => {
    const id = String(agent.id ?? '');
    // ⚠️ 2026-12-15：这里原来写死只认 qqb- / qqtest-，账号把 sessionPrefix
    //    改成 qq2- 之后，新建的 QQ agent 全被跳过 —— 人设、硬约束、工具收紧
    //    **全都没生效**，模型退回 DSH 默认的「编程助手」人设，开始写小作文。
    //    必须和会话级配置/诊断链路一样用「账号前缀 + 默认前缀」判断。
    if (!isQqSessionSync(id)) return; // 只看 QQ 会话

    // ① 注入 QQ 人设（2026-11-24 重做：走 systemPrompt.section + complete=true）
    //    必须在 restrict 之前/之后都行，但必须在第一个 turn 之前 ——
    //    agent/created 是 serial + awaited 的，正好满足。
    const bot = bots.find((b) => id.startsWith(`${b.account.sessionPrefix || 'qqb-'}${b.account.qq}-`)) ?? bots[0];
    if (bot) {
      try {
        // 003：会话级工具指引。
        //
        // `serversOf` 取「该账号**真的加载了**的 MCP server」。
        //
        // ⚠️ 关键在于取**交集**，不能只看配置：
        //   `config.tools.allow` 是**意图**（用户填了想用哪些），
        //   但 MCP 可能启动失败 / 没装 / 名字写错 —— 那时工具实际不存在。
        //   只按意图注入，会出现「模型看到『你可以用 memory 查过去』，
        //   但真去调的时候工具不存在」——比不注入更糟。
        //
        // 所以：`registered`（tools.getAll(agent) 的真实注册结果）∩ `config.tools.allow`。
        // `tools.getAll(agent)` 是**同步**的（不需要 await），可以在 text() 里每轮调。
        // 零工具时两边都是空 → 自然没有指引（不是 bug）。
        const skillGuideFor = createSkillGuideProvider({
          serversOf: () => {
            const base = config.tools?.enabled ? config.tools.allow ?? [] : [];
            if (!base.length) return [];
            let registered;
            try {
              // 用 optional 访问，理由同上（inject 里没有 tools 时 `agent.ctx.tools` 会抛）
              const svc = agent.ctx.get?.('tools') ?? agent.ctx.tools ?? null;
              registered = svc ? new Set(toolNamesOf(svc, agent)) : null;
            } catch {
              registered = null;
            }
            // 取不到真实注册就退回「只看配置」—— 宁可多注入一句，也别让功能消失
            if (!registered) return mcpServersOf(base);
            return mcpServersOf(base.filter((n) => registered.has(String(n))));
          },
          log,
        });
        const r = await installPersona(agent.ctx, bot.account, config, DEFAULT_PERSONA, log, {
          profileDir: (await getProfileDir()) ?? undefined,
          ctx,
          // ⚠️ 必须**同步**读缓存：这个函数在每次 assemble 时被调用（每轮/每步），
          // 不能 await `effectiveFor`（异步）。
          // 缓存由 `sessionConfigCache` 提供，保存时会被换成新对象。
          getSkillGuide: () => {
            const hit = sessionConfigCache.get(id);
            if (!hit?.values) return '';
            return skillGuideFor(hit.values);
          },
        });
        if (r.installed) {
          ctx.effect(() => () => {
            for (const d of r.disposers) {
              try {
                d();
              } catch {
                /* 已释放 */
              }
            }
          });
        } else {
          log(`[agent] ⚠️ ${id} 人设未装上（${r.reason}），模型会用编程助手口气`);
        }
      } catch (e) {
        log(`[agent] ⚠️ ${id} 注入人设异常：${e?.message ?? e}`);
      }
    }


    const isEmergencySession = Boolean(bot) && id === emergencySessionIdOf(bot.account);
    if (isEmergencySession) {
      // 完全权限：sandbox=danger-full-access + approval=never，免审批/免沙箱（UAC 不用点）
      ensureEmergencyFullPermission(id);
    }

    try {
      const mode = isEmergencySession ? sessionToolMode.get(id) ?? 'full' : 'config';
      const fullToolSession = isEmergencySession && mode !== 'config';
      if (fullToolSession) {
        // 2026-12-15：紧急联系人私聊会话（sessionId 由配置拼出）且没被 /零工具 关掉时，
        // 跳过 tools.restrict，给全量已加载工具（curl/网页/文件等）；其他会话仍走下面的收紧逻辑。
        try {
          const tsvc = agent.ctx.get?.('tools') ?? agent.ctx.tools ?? null;
          const allTools = toolNamesOf(tsvc, agent);
          lastKnownToolNames = allTools;
          mcpVisibleBySession.set(String(id), mcpServersOf(allTools));
        } catch {
          /* 只是诊断缓存，失败无妨 */
        }
        log(
          `[agent] ${id} 紧急联系人会话：完全工具（跳过收紧，全量 ${lastKnownToolNames.length} 个已加载工具：` +
            `${lastKnownToolNames.join(', ')}）`,
        );
      } else {
        if (isEmergencySession) {
          log(`[agent] ${id} 紧急联系人会话：/零工具 → 工具状态跟随账号配置`);
        }
      // 工具可见性 = 账号/全局的上限 ∩ 会话级的收窄（002 Task 4.2）。
      //
      // ⚠️ 会话级**只能收窄不能放宽**：`baseAllow` 是空数组（零工具）时，
      // 不管会话级配什么都不会凭空变出工具 —— 否则一个群就能把整账号的工具撬开。
      // 想给某会话加工具，得先在**账号级**加载对应 MCP（preset 的 plugins 行）。
      const baseAllow = config.tools?.enabled ? config.tools.allow ?? [] : [];
      const { resolveToolAllow } = await import('./src/tool-filter.js');
      // ⚠️ 依赖顺序：`effectiveFor` 定义在本文件靠后（Phase 2 加的），
      //    这里能用的前提是「agent/created 回调在 apply 执行完之后才触发」——
      //    agent 是消息驱动的，apply 期间不会有消息，所以成立。
      //    以后若把这段挪到 apply 期间执行的路径上，会变成 TDZ 报错（ReferenceError）。
      const effTools = await effectiveFor(id);

      // ⚠️ 2026-12-08 真 bug：原来没把 `available` 传进去，于是 `baseAllow` 里的
      //    **MCP server 名**（配置页里填的 `amarantine`）被原样塞给 `tools.restrict()`，
      //    而 restrict 要的是**工具名**（`mcp__amarantine__memory_recall`）⇒ 整段抛错：
      //
      //      restrict 失败：tools.restrict() names unknown global tool "amarantine"
      //
      //    后果不是「少点工具」，而是**工具收紧整个没生效**（零工具契约破了）+ 日志噪音。
      //
      //    现在先把真实工具名读出来传进去，由 resolveToolAllow 把 server 名展开成
      //    该 server 的全部工具；展开不出来的一律丢掉（restrict 收到未知名字会抛）。
      let registeredTools = [];
      try {
        const tsvc = agent.ctx.get?.('tools') ?? agent.ctx.tools ?? null;
        registeredTools = toolNamesOf(tsvc, agent);
      } catch (e) {
        log(`[agent] ${id} 读工具清单失败（按不过滤处理）：${String(e?.message ?? e).slice(0, 80)}`);
      }

      // 长期记忆工具（账号级、0~1 个）：独立于旧 tools.* 扩展放行。
      // 只认**已加载**的：mcp 展开成该 server 的真实工具名，skill 放行 `skill` 工具；
      // 未加载/配置无效一律忽略并记日志，不影响其余收紧。
      const memSpec = parseMemoryTool(bot?.account);
      if (bot && !memSpec.ok) {
        log(`[agent] ⚠️ ${id} 长期记忆工具配置无效：${memSpec.reason}（已忽略）`);
      }
      let memAllow = [];
      if (memSpec.configured) {
        if (memSpec.kind === 'mcp') {
          memAllow = memoryToolAllow(memSpec, registeredTools);
          if (!memAllow.length) {
            log(`[agent] ${id} ℹ 长期记忆工具 mcp:${memSpec.name} 尚未加载（配置保留；加载后生效）`);
          }
        } else if (memSpec.kind === 'skill') {
          const skillsSvc = agent.ctx.get?.('skills') ?? ctx.get('skills') ?? null;
          let skills = [];
          try {
            skills =
              typeof skillsSvc?.list === 'function'
                ? (await skillsSvc.list({ scope: agent })) ?? []
                : [];
          } catch (e) {
            log(`[agent] ${id} 读 skill 清单失败：${String(e?.message ?? e).slice(0, 80)}`);
          }
          const listed = isSkillAvailable(skills, memSpec.name);
          if (!listed) {
            log(`[agent] ${id} ℹ 长期记忆工具 skill:${memSpec.name} 尚未加载（配置保留；加载后即可用）`);
          }
          const hasSkillTool = registeredTools.includes('skill');
          if (!hasSkillTool) {
            log(
              `[agent] ${id} ⚠️ 长期记忆工具 skill:${memSpec.name} 需要 skill 工具，` +
                `但当前会话没加载它（已有会话的 preset 已固定，重置/新建会话后才会生效）`,
            );
          }
          if (listed) {
            // 通过 skill 扫它的依赖 MCP / skill：MCP 依赖放行该 server 的全部已加载工具，
            // skill 依赖靠同一个 `skill` 工具加载（递归扫描，防环）。
            const deps = await scanSkillDepsForAgent(agent, registeredTools, memSpec.name);
            if (deps?.ok) {
              log(
                `[agent] ${id} 长期记忆工具 skill:${memSpec.name} 依赖扫描：` +
                  `MCP=[${deps.mcp.map((m) => m.name).join(', ')}] ` +
                  `skill=[${deps.skills.map((s) => s.name).join(', ')}]` +
                  (deps.unresolved.length
                    ? ` 未解析=[${deps.unresolved.map((u) => `${u.kind}:${u.name}`).join(', ')}]`
                    : ''),
              );
              if (hasSkillTool) {
                const depTools = deps.mcp.flatMap((m) => m.tools ?? []);
                memAllow = [...new Set(['skill', ...depTools])];
              }
            } else {
              if (hasSkillTool) memAllow = ['skill'];
              log(
                `[agent] ${id} ⚠️ 长期记忆工具 skill:${memSpec.name} 依赖扫描失败：` +
                  `${deps?.reason ?? '未知原因'}`,
              );
            }
          } else if (hasSkillTool) {
            memAllow = ['skill'];
          }
        }
      }

      const filtered = resolveToolAllow(effTools.values, baseAllow, registeredTools);
      const baseFinalAllow = [...new Set([...filtered.allow, ...memAllow])];
      // 只读联网工具对所有 QQ 会话默认放行。
      // ⚠️ web_search / web_fetch 的「本 agent 可见」是异步判定的（dsh-tool-web 按路由就绪），
      //    agent/created 这一刻 registeredTools 里可能还没有它们；但根注册表已经加载，
      //    所以这里用「agent 可见 ∪ 根注册表已加载」来判断并在 allow 里先放行，
      //    等路由就绪后工具就会自然出现（不再需要事后重算也兜着 refreshSessionTools）。
      let rootToolNames = new Set();
      try {
        const all = ctx.tools?.getAll?.() ?? [];
        rootToolNames = new Set(
          all.map((x) => (typeof x === 'string' ? x : x?.name)).filter(Boolean),
        );
      } catch {
        rootToolNames = new Set();
      }
      const baselineWebAllow = READONLY_WEB_TOOLS.filter(
        (n) => registeredTools.includes(n) || rootToolNames.has(n),
      );
      const finalAllow = [...new Set([...baseFinalAllow, ...baselineWebAllow])];
      let dispose;
      let infoBase = baseFinalAllow;
      let infoWeb = baselineWebAllow;
      try {
        dispose = agent.ctx.tools.restrict({ allow: finalAllow });
      } catch (e) {
        // 白名单里混进了未知/未加载的工具名 —— 绝不能因此放开全部工具。
        // 退回「零工具」收紧，并把错误说清楚。
        log(`[agent] ${id} ⚠️ 工具白名单含未加载项，收紧失败：${e?.message ?? e}；退回零工具`);
        dispose = agent.ctx.tools.restrict({ allow: [] });
        infoBase = [];
        infoWeb = [];
      }
      sessionRestrictions.set(String(id), {
        agent,
        baseAllow: infoBase,
        web: infoWeb,
        dispose,
      });
      ctx.effect(() => () => {
        const cur = sessionRestrictions.get(String(id));
        if (cur?.dispose) {
          try {
            cur.dispose();
          } catch {
            /* 已释放 */
          }
        }
        sessionRestrictions.delete(String(id));
      });
      // web 工具就绪是异步的：创建时没看到就晚点再重算几次（QQ 回合开始时也会再算）
      for (const delay of [600, 2000, 5000]) {
        const t = setTimeout(() => refreshSessionTools(String(id)), delay);
        if (typeof t.unref === 'function') t.unref();
      }
      // 003：把「这个会话真实可见的 MCP」记下来，供 UI 与预览用。
      // （插件自己的 ctx 看不到 tools，只有 agent.ctx 能 —— 见 mcpVisibleFor 的注释）
      try {
        const registered = new Set(
          toolNamesOf(agent.ctx.get?.('tools') ?? agent.ctx.tools ?? null, agent),
        );
        mcpVisibleBySession.set(String(id), mcpServersOf([...registered].filter((x) => finalAllow.includes(x))));
        // 004：记一份工具名，供没有活 agent 时诊断接口兜底
        lastKnownToolNames = [...registered];
      } catch (e) {
        log(`[mcp-skill] 记可见 MCP 失败（UI 会退回按配置推算）：${String(e?.message ?? e).slice(0, 80)}`);
      }
      log(
        `[agent] ${id} 工具已收紧：${finalAllow.length ? finalAllow.join(',') : '零工具'}` +
          (memSpec.configured && memAllow.length
            ? `（含长期记忆工具 ${memSpec.kind}:${memSpec.name}）`
            : '') +
          (filtered.deniedServers.length ? `（会话级屏蔽 ${filtered.deniedServers.join(',')}）` : ''),
      );
      // 配置里点名要、但实际没加载的工具/MCP —— 明确告知，别让用户以为配了就行
      const configuredMissing = [];
      const configured = [
        ...baseAllow,
        ...(Array.isArray(effTools.values?.mcpAllow) ? effTools.values.mcpAllow : []),
      ];
      for (const raw of configured) {
        const n = String(raw ?? '').trim();
        if (!n || configuredMissing.includes(n)) continue;
        if (registeredTools.includes(n)) continue;
        if (registeredTools.some((t) => t.startsWith(`mcp__${n}__`))) continue;
        configuredMissing.push(n);
      }
      if (configuredMissing.length) {
        log(
          `[agent] ${id} ⚠️ 工具未加载（已从白名单忽略）：${configuredMissing.join(', ')} —— ` +
            `要生效请先在账号配置/preset 里加载对应 MCP；不用的话从 tools.allow / 会话 mcpAllow 去掉`,
        );
      } else if (filtered.notLoadedServers.length) {
        log(
          `[agent] ${id} ⚠️ 会话级想用 ${filtered.notLoadedServers.join(', ')}，` +
            `但账号没加载这些 MCP —— 请先在账号配置里加载`,
        );
      }
      }
    } catch (e) {
      log(`[agent] ${id} restrict 失败：${e?.message ?? e}`);
    }

    // turn 内部的错误会被 agent loop 吞掉（kick() 里 catch 后继续），
    // 所以必须自己监听，否则「没有回复」永远查不出原因。
    try {
      agent.ctx.on('agent/error', (payload) => {
        const err = payload?.error;
        log(`[agent/error] ${id} turn=${payload?.turn} step=${payload?.step}：${err?.message ?? err}`);
      });
    } catch (e) {
      log(`[agent] ${id} 注册 agent/error 失败：${e?.message ?? e}`);
    }

    // 2026-12-15：成功的轮次（哪怕是在 GUI 里直接跑的、不经过桥接）也要把
    // 该会话的 llm 告警摘掉，并清掉标题上残留的 `⚠️ ` —— 否则会话已经
    // 恢复正常，侧栏还一直挂着警告。
    try {
      agent.ctx.on('session/event', (sess, ev) => {
        if (ev?.type !== 'turn/end') return;
        if (ev?.data?.reason?.kind !== 'completed') return;
        if (String(sess?.id ?? '') !== id) return;
        markSessionFaultUp(sess, 'llm');
      });
    } catch (e) {
      log(`[agent] ${id} 注册 turn 完成清理失败：${e?.message ?? e}`);
    }
  });

  // web 提供方/凭据变更后，tool-web 会异步重估每个 agent 可见的 web 工具；
  // 隔一小会儿再重算一次我们的 restrict allow（把只读联网工具补进来）。
  for (const evName of [
    'web/providers-changed',
    'credentials/reference-updated',
    'credentials/record-updated',
  ]) {
    try {
      ctx.on(evName, () => {
        const t = setTimeout(refreshAllSessionTools, 120);
        if (typeof t.unref === 'function') t.unref();
      });
    } catch {
      /* 事件不存在也无妨 */
    }
  }

  // ── 收消息（每个账号独立绑定）─────────────────────────────
  for (const bot of bots) {
    bot.transport.onMessage((msg) => {
      void handleInbound(bot, msg).catch((e) => log(`处理消息异常：${e?.stack ?? e}`));
    });
  }

  /**
   * @param {{account: object, transport: SnowLumaTransport}} bot
   * @param {object} msg
   */
  /**
   * 关注期「等安静时自己醒」用的定时器 + tick 标记（2026-12-09 修）。
   *
   * ## 之前为什么明明在接它上一句却不回
   *
   * 批量触发条件（每 30 秒 或 5 句）**只在「下一条消息进来」时才会被检查**。
   * 群里说完一句就安静 ⇒ 30 秒那条永远走不到 ⇒ 消息卡在队列里，直到下次有人说话。
   *
   * 真机症状（主人报的）：发「白天给你解除禁言了」之后，日志只有
   *
   *     未触发唤醒（…，关注期剩 576s）
   *
   * 然后什么都没有。
   *
   * 现在：入队后若当下不该判，就按「还差多久到 30 秒」挂一个定时器，到点自己跑一次。
   */
  const attentionTimers = new Map();

  /**
   * 观察模式的定时器（2026-12-09「只看不回复」）。
   *
   * 和 attentionTimers 一样按会话 key 去重；到点把 `st.observeBuf` 打包判一次。
   */
  const observeTimers = new Map();

  /** 反思的定时器（按会话 key 去重） */
  const reflectTimers = new Map();
  /** 这次 handleInbound 是定时器触发的（不是真消息） */
  const attentionTickKeys = new Set();

  async function handleInbound(bot, msg) {
    const { account, transport } = bot;
    const who = account.qq;

    // 诊断日志：先确认「收到了」，再判断「为什么不处理」
    // 拍一拍没有文本，光看 `""` 完全不知道发生了什么 —— 单独标出来。
log(
  msg.notice === true
    ? `[in] ${who} ${msg.scope}:${msg.targetId} from ${msg.senderId} notice=poke ` +
      `pokeSelf=${msg.pokeSelf === true}${msg.pokeSelf === true ? '' : '（拍的不是我，忽略）'}`
    : `[in] ${who} ${msg.scope}:${msg.targetId} from ${msg.senderId} at=${msg.atSelf} "${msg.text.slice(0, 30)}"`,
);

    // 纯表情/纯转发（既没文字也没图片）才跳过。
    // ⚠️ 2026-11-25 修：原来写的是 `if (!msg.text) return` ——
    // 一旦某条消息只有图片段、transport 又没拼 `[图片]` 占位符，图就被直接丢了。
    // 有图就必须放行，否则模型永远看不到图。
    //
    // ⚠️ 2026-12-08 修：**拍一拍（notice）也在这里被误杀过**。
    //   poke 的 `text` 是空串、`images` 是空数组 ⇒ 被当成「纯媒体」直接 return，
    //   于是 `cfg.poke=true` 也永远不理人（主人报的「打开开关拍一拍不理」就是这个）。
    //   notice 必须放行到唤醒判定。
    // ⚠️ 2026-12-09 又发现第三种被误杀：**只 @ 它、不写字**。
    //   `toInbound` 会把「@ 自己」那段吃掉（它不进正文），于是 text 变成空串、
    //   images 也是空 ⇒ 被当成「纯媒体」直接丢掉。
    //   真机：`[in] … from 505456846 at=true ""` 之后再无任何日志。
    //
    //   判据改成：**只要是被 @ 到或引用了它，就必须放行** —— 这本身就是一句话。
    const mentionsMe = msg.notice !== true && (msg.atSelf === true || msg.quoteSelf === true);
    if (
      msg.notice !== true &&
      !mentionsMe &&
      !msg.text &&
      !(Array.isArray(msg.images) && msg.images.length)
    ) {
      return;
    }
    // 群里任何一次拍一拍都会作为 notice 送过来，**包括拍别人**。
    // 拍别人时直接结束并说明原因 —— 否则日志里像「收到了一条但什么都没发生」。
    if (msg.notice === true && msg.pokeSelf !== true) return;
    if (!isAllowedFor(account, msg, config)) {
      // 诊断日志要能回答「为什么这条没被处理」：
      // 2026-11-25 起白名单在账号级，所以要打这个账号自己的名单
      const scope = msg.scope === 'private' ? '私聊白名单' : '群白名单';
      const allow = msg.scope === 'private' ? account.privateAllow : account.groups;
      log(`[in] ${who} 不在${scope}，忽略（这个账号的${scope}：${JSON.stringify(allow ?? [])}）`);
      return;
    }

    const key = sessionKeyOf(account, msg);
    const st = stateOf(key);

    // 这次是「关注定时器」重入，还是真的收到了一条消息？
    // ⚠️ 必须在最前面消费掉标记 —— 后面 in 增量、入队两处都要用它。
    const isAttentionTick = attentionTickKeys.delete(key);

    // 同一会话串行，避免两个 turn 打架
    if (st.busy) {
      log(`[${key}] 忙，丢弃本条`);
      return;
    }

    // 2026-12-15：紧急联系人私聊会话的两个工具模式命令（/完全工具、/零工具）。
    // 只认「配置拼出来的紧急联系人私聊会话」，不按 QQ 号泛化到群聊/其他私聊。
    const cmdMode = toolModeCommand(msg.text);
    if (cmdMode) {
      const emergencyKey = `${account.qq}:private:${String(config.emergency?.contactQQ ?? '').trim()}`;
      if (msg.scope === 'private' && key === emergencyKey) {
        await handleToolModeCommand(bot, key, st, cmdMode);
        return;
      }
    }

    // ═══ 先纠正「引用到底是不是在引用我」══════════════════════════════
    //
    // ⚠️ 2026-12-09 真 bug：`toInbound` 对**任何** reply 段都置 `quoteSelf = true`（P0 的粗放做法）。
    //    而 `evaluateWake` 的判据是 `msg.atSelf || msg.quoteSelf` ⇒
    //    **群里任何人引用任何人的消息，它都会被唤醒。**
    //
    //    热闹的群里互相引用很频繁，那等于每几条就空唤醒一次（真金白银）。
    //
    //    现在：既然已经能 `getMsg` 拿到被引用消息的 senderId，就一比定真假。
    //    ⚠️ 取不到时**保持 true**（宁可多醒一次，也别漏掉真正在回它的话），并记日志。
    /** 被引用的原话（拿不到为 null） */
    let quotedMsg = null;
    if (msg.replyToId) {
      try {
        quotedMsg = await transport.getMsg(msg.replyToId, { timeoutMs: 2500 });
      } catch {
        /* getMsg 内部已记日志，永不抛 */
      }
      if (quotedMsg?.senderId) {
        const mine = String(quotedMsg.senderId) === String(account.qq);
        if (mine !== msg.quoteSelf) {
          log(
            `[${key}] 引用判定纠正：被引用的是 ${quotedMsg.senderName || quotedMsg.senderId}` +
              `(${quotedMsg.senderId}) ⇒ ${mine ? '是在回我' : '不是回我（不唤醒）'}`,
          );
        }
        msg.quoteSelf = mine;
      } else {
        // 取不到原话：保持 toInbound 的保守判断（true）
        log(`[${key}] 被引用消息取不到（${msg.replyToId}），按「可能是在回我」处理`);
      }
    }

    // 唤醒判定读**三层合并后的配置**（002 Task 4.1）。
    // ⚠️ 这里必须用 effectiveFor，不能再用全局 config ——
    // 否则会话级改的 probability / keywords / mode 一点效果都没有。
    const evalSessionId = encodeSessionId(key, account.sessionPrefix || 'qqb-');
    const effWake = await effectiveFor(evalSessionId);

    // ═══ 观察模式（2026-12-09 主人要求）═══════════════════════════════
    //
    // 「只看消息不回复，看完的消息自己决定要不要存进记忆库」
    //
    // 纯静默：不进快路径（复读/表情）、不建 agent、不跑 turn、不做回顾。
    // 只往缓冲里塞一条，攒够半小时（或攒满）打包判一次「有没有值得记的」。
    //
    // ⚠️ 位置必须在 effectiveFor 之后（要读会话级开关）、
    //    在唤醒判定之前（否则会白跑一次快路径和一次 LLM）。
    // ═══ 反思缓冲（2026-12-09）═══════════════════════════════════════
    //
    // 放在观察分支**之前**：观察模式也要能反思（那个群只看不回，但照样该记住人）。
    // 反思是「给相关的人打喜恶分 + 可选改人设」，和观察模式的「存事实」是两条线。
    if (effWake.values.reflectEnabled === true) {
      reflectPush(bot, key, st, msg, effWake.values);
    }

    if (effWake.values.observeOnly === true) {
      observePush(key, st, msg, effWake.values);
      return;
    }
    let reason = evaluateWake(msg, effWake.values, st, { botName: account.nickname });

    // ═══ 关注期（2026-12-08 主人要求）═══════════════════════════════════
    //
    // 原话：「唤醒之后应该要一直关注群里的事情，在判断到是自己的时候接话，
    //        这个判断是否和自己有关可以走快问快答（带上文5句）」
    //
    // 改之前：每条消息**独立**判定，它只在自己被 @ 的那一秒存在。
    // 现在：被叫到之后进入 10 分钟关注期，期间按「每 30 秒 或 5 句」批量问
    //       「这几条在说我吗」，是就接话。
    //
    // ⚠️ 批量是硬要求：群里一分钟几十条，逐条问会把钱烧穿。批量后上限 2 次/分钟。
    const attnCfg = config.attention ?? {};
    const attnOn = attnCfg.enabled !== false;
    const nowTs = Date.now();

    if (reason) {
      // 被明确叫到 ⇒ 进入/续期关注期，并清空待判队列（已经要回了）
      if (attnOn) {
        st.engagedUntil = nowTs + (Number(attnCfg.windowMs) || DEFAULT_WINDOW_MS);
        st.lastJudgeAt = nowTs;
        st.pendingJudge = [];
      }
      log(`[${key}] 唤醒原因：${reason}`);
    } else if (attnOn && st.engagedUntil > nowTs) {
      if (!isAttentionTick) {
        // 在关注期里、但没被叫到 ⇒ 先攒着，够条件了才问一次
        st.pendingJudge.push({
          name: msg.senderName || msg.senderId,
          id: msg.senderId,
          text: msg.text,
        });
        if (st.pendingJudge.length > 30) {
          st.pendingJudge.splice(0, st.pendingJudge.length - 30);
        }
      }

      const pendingCount = st.pendingJudge.length;
      const gate = shouldJudgeAttention({
        now: nowTs,
        engagedUntil: st.engagedUntil,
        lastJudgeAt: st.lastJudgeAt,
        pendingCount,
        batchMs: Number(attnCfg.batchMs) || DEFAULT_BATCH_MS,
        batchCount: Number(attnCfg.batchCount) || DEFAULT_BATCH_COUNT,
      });

      if (gate.judge) {
        const llm = ctx.get('llm');
        const judged = await judgeAttention({
          stream: (o) => llm.stream(o),
          provider: config.llm?.provider || undefined,
          model: config.llm?.model || undefined,
          messages: st.pendingJudge,
          context: Number(attnCfg.context) || DEFAULT_CONTEXT,
          timeoutMs: Number(attnCfg.timeoutMs) || 4000,
        });
        st.lastJudgeAt = Date.now();
        st.pendingJudge = [];
        log(
          `[${key}] 关注判断（${gate.reason}，${pendingCount} 条，${judged.ms}ms）` +
            `→ ${judged.verdict}「${String(judged.raw).trim().slice(0, 6)}」` +
            (judged.error ? `（${judged.error}）` : ''),
        );
        if (judged.verdict === 'related') {
          reason = 'attention';
          st.engagedUntil = nowTs + (Number(attnCfg.windowMs) || DEFAULT_WINDOW_MS);
          log(`[${key}] 关注判断：在说我 → 接话`);
        }
      } else if (!isAttentionTick) {
        // 当下不该判 —— 但群里可能就此安静，**不会再有下一条消息来触发检查**。
        // 按「还差多久到 batchMs」挂定时器，到点自己跑一次。
        // ⚠️ 不挂的话单条消息会永远卡在队列里（2026-12-09 主人报的症状）。
        const prev = attentionTimers.get(key);
        if (prev) clearTimeout(prev);
        const remain = Math.max(
          0,
          (Number(attnCfg.batchMs) || DEFAULT_BATCH_MS) - (Date.now() - st.lastJudgeAt),
        );
        const timer = setTimeout(() => {
          attentionTimers.delete(key);
          // 到期再确认：关注期没结束、还有待判、没在忙
          if (!st.engagedUntil || Date.now() >= st.engagedUntil) return;
          if (!st.pendingJudge.length) return;
          if (st.busy) return;
          attentionTickKeys.add(key);
          handleInbound(bot, msg).catch((e) => {
            log(`[${key}] 关注定时器重入失败（已忽略）：${String(e?.message ?? e).slice(0, 80)}`);
          });
        }, remain + 60);
        if (typeof timer.unref === 'function') timer.unref();
        attentionTimers.set(key, timer);
      }
    }

    if (!reason) {
      log(
        `[${key}] 未触发唤醒（模式 ${effWake.values.mode}，概率 ${effWake.values.probability}，` +
          `冷却 ${effWake.values.cooldownMs}ms` +
          (st.engagedUntil > nowTs
            ? `，关注期剩 ${Math.round((st.engagedUntil - nowTs) / 1000)}s`
            : '') +
          `）`,
      );
      return;
    }

    st.busy = true;

    // ⚠️ 2026-12-08 真 bug：`session` 原来是在 try 内部 `const` 声明的，
    //    但 catch 里用 `if (session) markSessionFaultDown(session, 'llm')` ——
    //    一旦失败发生在拿 session 之前（比如 agent 创建/首轮就挂了），
    //    catch 里访问未声明的 `session` 会抛：
    //
    //      ReferenceError: session is not defined
    //
    //    后果很严重：**真正的错误被这个 ReferenceError 顶掉**，日志里只剩一句
    //    「处理消息异常」，排查时完全看不出原始原因（这次就是这样被误导的）。
    //
    //    修法：提到 try 之外声明，catch 里安全判断。
    // 「正常回复」这条出口用同一个守卫（见 src/send-guard.js）。
    // ⚠️ 必须和 tryFastPath 里那个**同源**，否则 dryRun 的保护会分叉。
    const sendTextGuarded = makeTextSender({
      transport,
      dryRun: account.dryRun,
      key,
      log,
      guard: makeOutgoingGuard(bot, key),
    });

    /** @type {any} */
    let session = null;

    try {
      // ── 三层判定（2026-11-24）：从快到慢，命中就短路，省掉整个 LLM turn ──
      // ① 群里已经在复读（纯规则、0 成本）→ 代码直接跟读
      // ② 快问快答（maxTokens=1 的 LLM 调用）→ 复读 / 表情包 / 正常回
      // ③ 什么都没命中 → 走完整回复
      // 012：**每条被处理的消息**都刷新活动时间（不论最终是否发言）。
      // 放在 takeIncrement 之前，保证「进程活着但群里一直没人说话」不会被误判成休眠。
      // 012：先存**原始**上一次活动时间（0 = 首次见到这个会话）。
      // ⚠️ 不能存「差值」：差值 0 分不清「刚启动」和「同一毫秒刚活动过」，
      //    那会让 shouldRecap 把「刚活动过」误判成「睡醒了」。
      const prevActivityAt = st.lastActivityAt;
      st.lastActivityAt = Date.now();
      st.lastActivityAt = Date.now();

      // ⚠️ 定时器重入时这条消息已经在增量里了，重复计入会让模型看到同一句两次。
      const fresh = isAttentionTick ? [] : takeIncrement(key, msg);

      // 拍一拍**不走快路径**：它没有文本，复读 / 关键词 / 表情场景检索全都无从判断，
      // 白跑一次 `quickDecide` 只会多花钱。直接进正式 turn，让模型说一句反应。
      let fast = { handled: false, why: '' };
      if (msg.notice !== true) {
        // 把**会话生效配置**传进快路径：表情开关/频率要按这个群自己的设置走。
        fast = await tryFastPath(bot, msg, fresh, key, st, effWake.values);
      }
      if (fast.handled) {
        log(`[${key}] 快路径：${fast.why}`);
        return;
      }

      // ⚠️ 2026-12-08 真坑：会话目录存在但**里面是空的**（之前的 session-reset 删了
      //   `session.v4.jsonl.zstd` 却留下空目录）时，DSH 会认为会话「已存在」，
      //   于是 `agents.create()` 成功、但 turn 在 step=0 抛：
      //
      //     session "…" is already owned by an active write handle
      //
      //   表现是「群里一片安静、日志只有一句错误」，而且**重发也不会好**
      //   —— 因为坏目录一直在。这里在创建前把这些空目录清掉。
      await healEmptySessionDir(bot, key);
      const agent = await getOrCreateAgent(bot, key);
      // web 工具可能在上次 restrict 之后才就绪：跑 turn 前补一次重算
      refreshSessionTools(agent.id);
      session = ctx.sessions.get(agent.id);
      if (!session) throw new Error('拿不到会话');

      // 拍一张「本轮开始前，我自己说过什么」的快照。
      // ⚠️ 必须在 runTurn 之前拍：turn 结束后 deriveMessages() 的最后一条 assistant
      // 就是本轮回复本身，那时再取会「永远等于自己」。
      const ownBefore = ownTextsFrom(session.deriveMessages());

      // 首次见到这个会话 → 取名字 → 会话标题「名字（号码）」
      //
      // ⚠️ 2026-11-26 补私聊：原来只给群设标题，私聊没有基础标题，
      // 于是被 DSH 的自动命名（按首条消息生成话题名）占坑，
      // 主人看到的是「继续接上之前的任务」这种，根本认不出是哪个好友。
      const tm = getTitles();
      if (tm && !tm.base.has(String(session.id))) {
        if (msg.scope === 'group') {
          let name = groupNames.get(msg.targetId);
          if (!name) {
            const info = await transport.getGroupInfo(msg.targetId);
            name = info?.name || '';
            if (name) groupNames.set(msg.targetId, name);
          }
          tm.setBase(session, groupTitle(name, msg.targetId));
        } else {
          // 私聊：优先用消息里免费带的 senderName，拿不到再问一次 API
          // （问 API 只为昵称，不碰它的手机号/邮箱等其它字段）
          let name = String(msg.senderName ?? '').trim();
          if (!name) {
            const info = await transport.getStrangerInfo(msg.targetId);
            name = String(info?.name ?? '').trim();
          }
          tm.setBase(session, privateTitle(name, msg.targetId));
        }
      }

      // 两层分工（2026-11-24 修正）：
      //   可见层 = 对方说的话（屏幕像正常聊天，模型也看到）
      //   隐藏层 = 给模型的提示词（屏幕看不到，只有模型看到）
      //
      // 早期把两者搞反了：屏幕显示「（私聊消息。直接说话。）」，模型看「【群聊记录】…」。
      //
      // ⚠️ 隐藏层只能在 session 已有 system 头时注入 —— 首轮塞 user/message
      //    会让 session corrupt（SessionFormatError: system/message requires
      //    a protected first surface head）。
      // 两层分工（2026-11-24 定稿）：
      //   可见层 = 聊天记录（人看的，屏幕上就该看到这些）
      //   「该不该说话」由 ① system prompt 的 QQ 人设 ② 代码的唤醒判定 共同决定，
      //   不再往 user 层塞提示词 —— 那会污染屏幕，而且首轮根本藏不住。
      // 增量已经在上面（快路径判定要用）算过了
      // 可见层：私聊=原文；群聊=增量消息（最后一条用空行分隔）
      //
      // ⚠️ 2026-12-09 补两样东西（主人反馈「@xxx 识别不出来、被名字干扰」）：
      //   ① **被引用的原话** —— 之前只记了个 quoteSelf 布尔，模型不知道在接哪一句，
      //      于是硬编（真事：回了「乐完了记得去睡」，而上下文里没有「睡」的线索）。
      //   ② **@号码补名字** —— QQ 的 at 段只有号码，模型不知道 @3599604450 是谁。
      // 被引用原话已经在进入 handleInbound 时取好了（见上面的「引用判定纠正」）。

      const triggerText = buildVisibleMessage(msg, fresh, 10, {
        quote: quotedMsg,
        nameOf: nameMapFrom(fresh),
      });

      // 复读（2026-11-24）：代码掷骰子决定「给不给机会」，模型判断「是不是真逆天」。
      // 提示优先走**隐藏层**（模型看得到、UI 看不到）；首轮没有 system 头时只能并进可见文本。
      const repeatPlan = planRepeat(config, msg, account.qq);
      const layered = hasSystemHead(session);
      if (repeatPlan.offer) {
        log(`[${key}] 本轮给复读机会（rate=${config.repeat?.rate}）`);
        if (layered) {
          injectHiddenContext(session, repeatPlan.hint);
        } else {
          // 首轮：没有 system 头不能注入隐藏层（会把 session 搞 corrupt）
          log(`[${key}] 首轮，复读提示并进可见文本`);
        }
      }
      // ── 004：替模型去查长期记忆（代码查，模型不用自己调工具）──
      //
      // 顺序上**在回顾之前**：recall 更依赖「这一句在问什么」，
      // 回顾更依赖「群最近在聊什么」。两者互不依赖，都失败也互不影响。
      //
      // ⚠️ 四条硬约束（少一条就出事）：
      //   ① **只进隐藏层** —— 群友必须零感知，所以 `layered === false` 直接跳过，
      //      绝不降级进可见层（那会在屏幕上冒出一段「相关记忆」）。
      //   ② **失败不抛** —— recallAll 内部全兜住，这里再包一层 try 是双保险。
      //   ③ **不碰 sendText** —— 记忆只进 prompt，一个字都不往 QQ 发。
      //   ④ 开关没覆盖的唤醒原因**不查**（默认沉默，见 recall.js 的 REASON_SWITCH）。
      try {
        const gate = shouldRecall({
          reason,
          values: effWake.values,
          lastRecallAt: st.lastRecallAt,
        });
        if (!gate.recall) {
          // 常态就走这条（概率唤醒/节流/开关关）—— 打日志会把日志刷爆，只在**非默认**时留一句
          if (!String(gate.reason).includes('recallOnInitiativ')) {
            log(`[${key}] 记忆不查：${gate.reason}`);
          }
        } else if (!layered) {
          log(`[${key}] 记忆跳过：首轮无 system 头，不能注入隐藏层（不降级到可见层）`);
        } else {
          // 工具名从 agent 取（插件自己的 ctx 看不到 MCP 工具，见 mcpVisibleFor 的注释）；
          // 挑选逻辑是纯函数（在 src/recall.js），好单测。
          let allToolNames = [];
          try {
            const tsvc = agent?.ctx?.get?.('tools') ?? agent?.ctx?.tools ?? null;
            allToolNames = toolNamesOf(tsvc, agent);
          } catch {
            allToolNames = [];
          }
          const memoryTools = pickMemoryTools(allToolNames);
          if (memoryTools.length === 0) {
            log(`[${key}] 记忆不查：没有可用的记忆类 MCP 工具（mcpAllow/tools.enabled 检查过）`);
          } else {
            const rr = await recallAll({
              tools: memoryTools,
              messages: fresh,
              execute: (input) => ctx.tools.execute(input),
              log,
              // 记忆不可用要能被看见 —— 008 REQ-3 承诺的产生点
              reportFault: (kind, detail) => faults.report(kind, detail),
            });
            st.lastRecallAt = Date.now();
            st.lastRecall = {
              at: st.lastRecallAt,
              query: rr.query,
              ok: !!rr.block,
              items: rr.items.length,
              tookMs: rr.ms,
              attempts: rr.attempts,
            };
            if (rr.block) {
              injectHiddenContext(session, rr.block);
              log(
                `[${key}] 记忆已注入（${rr.items.length} 条，${rr.ms}ms）` +
                  ` 查询「${String(rr.query).slice(0, 30)}」`,
              );
              // 成功才 recover：失败时不能把故障刷成「已恢复」（会掩盖真故障）
              faults.recover('memory');
            } else {
              log(`[${key}] 记忆跳过：没有可用结果（${rr.ms}ms）`);
            }
          }
        }
      } catch (e) {
        // 记忆是增强，绝不能影响本轮回复
        log(`[${key}] 记忆流程异常（本轮照常回）：${String(e?.message ?? e).slice(0, 120)}`);
      }

      // ── 012：睡醒后补一段「气氛 + 话题」当背景 ──
      //
      // ⚠️ 三条硬约束（少一条就会出事）：
      //   ① **只进隐藏层** —— 群友必须零感知（008）。所以 `layered === false`（首轮无
      //      system 头）时**直接跳过**，不降级进可见层 —— 那会在屏幕上冒出一段 AI 摘要。
      //   ② 非休眠时**一次调用都不发**（evaluated 在 shouldRecap 里先做判断）。
      //   ③ 整段包在 try 里：回顾失败绝不能影响回复（唤醒必说）。
      if (msg.scope === 'group') {
        try {
          // 复用上面唤醒判定已经算过的 evalSessionId（同一个 key，不用重算）
          const effValues = effWake.values;
          const gate = shouldRecap({
            enabled: effValues.recapEnabled !== false,
            lastActivityAt: prevActivityAt,
            now: Date.now(),
            sleepMinutes: effValues.recapSleepMinutes,
          });
          if (!gate.eligible) {
            // 常态就走这一条：不打日志（否则每轮一条，日志会被刷爆）
          } else if (!layered) {
            log(`[${key}] 回顾跳过：首轮无 system 头，不能注入隐藏层（不降级到可见层）`);
          } else {
            const rc = await buildRecap({
              groupId: msg.targetId,
              sleepMs: gate.sleepMs,
              values: effValues,
              fetchHistory: (gid, o) => transport.getGroupHistory(gid, o),
              // ⚠️ `llm` 不是外层变量（2026-11-27 真机踩过：直接写 `llm.stream`
              //    会抛 `llm is not defined`，而且被 catch 吞成一句「总结调用失败」）。
              //    provider/model 也必须传 —— 不传会 `NO_ADAPTER / provider "undefined"`
              //    （同一个坑：quickDecide 那边也是这么处理的）。
              stream: (args) =>
                ctx.get('llm').stream({
                  ...args,
                  provider: config.llm?.provider || undefined,
                  model: config.llm?.model || undefined,
                }),
              log,
            });
            st.lastRecap = {
              at: Date.now(),
              ok: rc.ok,
              reason: rc.reason ?? '',
              tookMs: rc.tookMs,
              kept: rc.kept ?? 0,
              // 排查用：把「收到多少 sleepMs」和「生成的第一行」都留下。
              // 2026-11-27 就是靠这个才能看出「日志说 90 分钟、文本却说刚刚」的错位。
              sleepMs: Number.isFinite(gate.sleepMs) ? gate.sleepMs : null,
              blockHead: rc.ok ? String(rc.block).split('\n')[0] : '',
            };
            if (rc.ok) {
              injectHiddenContext(session, rc.block);
              // ⚠️ `gate.sleepMs` 在「进程刚启动（lastActivityAt=0）」时是 Infinity，
              //    直接取整会打出「睡了 Infinity 分钟」（2026-11-27 真机踩到）。
              const sleptText = Number.isFinite(gate.sleepMs)
                ? `睡了 ${Math.round(gate.sleepMs / 60000)} 分钟`
                : '刚启动（没有上次活动记录）';
              log(`[${key}] 回顾已注入（${sleptText}，看了 ${rc.kept} 条，${rc.tookMs}ms）`);
            } else {
              log(`[${key}] 回顾跳过：${rc.reason}`);
            }
          }
        } catch (e) {
          // 绝不因为回顾失败影响本轮回复
          log(`[${key}] 回顾异常（已忽略）：${String(e?.message ?? e).slice(0, 120)}`);
        }
      }

      const finalText =
        repeatPlan.offer && !layered ? `${triggerText}\n\n${repeatPlan.hint}` : triggerText;

      // ── 图片：下载 → 存附件 → 塞进 message.content（2026-11-25 修）──
      //
      // 修之前的表现：群里发图，机器人回「除了图啥也没有啊 / 我瞎，天生的」
      // —— 因为 transport 只拼了 `[图片]` 占位文字，图片本体从未交给模型。
      //
      // 两个前提缺一不可（与 src/vision.js 的判定一致）：
      //   ① 模型声明支持图片（inputModalities 含 image）
      //   ② attachments 服务可用（有地方存图）
      // 任一不满足就退回「只发文字」，并在日志里说清原因，别让用户以为模型瞎。
      const imageBlocks = [];
      const imageUrls = Array.isArray(msg.images) ? msg.images.map((x) => x?.url).filter(Boolean) : [];
      if (imageUrls.length) {
        try {
          const attachments = ctx.get('attachments');
          if (!attachments) {
            log(`[${key}] 收到 ${imageUrls.length} 张图，但 attachments 服务不可用 —— 只能当文字处理`);
          } else {
            const { probeVision } = await import('./src/vision.js');
            const probe = await probeVision({ ctx, config });
            if (!probe.ready) {
              log(
                `[${key}] 收到 ${imageUrls.length} 张图，但当前模型看不了图（${probe.code}：${probe.reason}）` +
                  ` —— 只能当文字处理。想让它看图：在配置里选一个支持图片的模型`,
              );
            } else {
              const { makeDownloader, makeImageSaver } = await import('./src/sticker-adapter.js');
              const download = makeDownloader({});
              const saveImage = makeImageSaver(attachments);
              // 最多 4 张：防有人一次甩 20 张把上下文和钱包打穿
              for (const url of imageUrls.slice(0, 4)) {
                try {
                  const dl = await download(url);
                  const ref = await saveImage(dl);
                  imageBlocks.push({ type: 'image', attachment: ref });
                } catch (e) {
                  // 单张失败不影响其它张，也不影响文字
                  log(`[${key}] 图片下载/存附件失败（跳过这张）：${String(e?.message ?? e).slice(0, 120)}`);
                }
              }
              if (imageBlocks.length) {
                log(`[${key}] 已把 ${imageBlocks.length} 张图交给模型（模型 ${probe.target?.model ?? '?'}）`);
              }
            }
          }
        } catch (e) {
          log(`[${key}] 图片处理链路异常（退回纯文字）：${String(e?.message ?? e).slice(0, 120)}`);
        }
      }

      const message = {
        id: `qq-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        role: 'user',
        // 图片在文本**之前**：多数模型的惯例是「先看图再读要求」
        content: [
          ...imageBlocks,
          {
            type: 'text',
            // 空文本时的占位要**说准**：只 @ 不说话 ≠ 发了一张图。
            // 2026-12-09 之前这里一律写「[发来一张图片]」，模型会以为对方发了图。
            text:
              finalText ||
              (imageBlocks.length
                ? '[发来一张图片]'
                : msg.atSelf === true
                  ? '（你被圈了，没说别的）'
                  : '（引用/提到了你，但没写文字）'),
          },
        ],
        source: { kind: 'user' },
      };

      // ⚠️ 2026-12-08：把「现在轮到你说话了」这句提示**真正注入**进去。
      //
      // `buildPromptHint()` 从 001 就写好了，但**生产代码一次都没调用过**
      // （只在单测里用）—— 所以模型从来没见过「有人 @ 你，直接说话」这句。
      // 后果实测：它把群聊记录当成**要分析的素材**，回了
      //
      //   「看起来他就是随口开个玩笑，意思是自己的鱼（或者自己）心里有太多想说的话…」
      //
      // 主人原话：「她怎么连分析都往上放啊我不行了」。
      //
      // 为什么放在 followup 之前、而不是和记忆一起注入：
      //   记忆/回顾是**可能跳过**的（首轮 / 无结果 / 节流），而这句提示每轮都必须有。
      // 首轮注入不了（`system/message` 还没落地，注入会让 session corrupt）——
      //   这种情况下靠 persona 里的「不许分析」条款兜底。
      try {
        if (hasSystemHead(session)) {
          // 两句一起注入：
          //   ① 「轮到你说话了，别分析」
          //   ② 「记录里你自己是哪个号码」—— 人设里虽有完整版，但贴着消息说更有效
          const hiddenNote = [
            buildPromptHint(msg, reason),
            buildSelfNote(account),
            zeroToolsHintFor(evalSessionId, bot),
          ]
            .filter(Boolean)
            .join('\n');
          injectHiddenContext(session, hiddenNote);
        }
      } catch (e) {
        log(`[${key}] 提示词注入失败（不影响本轮）：${String(e?.message ?? e).slice(0, 100)}`);
      }

      log(`[${key}] 唤醒（${reason}）→ followup`);
      const before = session.seq;
      const t0 = Date.now();

      // 不能只靠 whenIdle：实测它会秒回（1ms），turn 根本没跑完。
      // 改成等 session/event 的 turn/end —— 这是可靠的「本轮结束」信号。
      const endReason = await runTurn(ctx, agent, session, message, log);
      const elapsed = Date.now() - t0;
      const after = session.seq;
      log(`[${key}] turn 结束：${endReason?.kind ?? '?'}，耗时 ${elapsed}ms，session.seq ${before} → ${after}`);
      if (endReason?.kind === 'error') {
        log(`[${key}] turn 出错：${endReason.error?.message ?? JSON.stringify(endReason.error)}`);
      }

      // ⚠️ 2026-11-26：**必须等 turn 结束再挂 workspace**。
      //
      // 实测（`/qq-bridge/diag-workspace` 的 before/after 对比）：
      // 紧跟在 `agents.create()` 之后调 `attachSession` 会**不报错但也不生效**
      // —— 那时会话还没写进 sessionPersistence，attach 静默落空，
      // 结果会话一直躺在侧栏「未分组」里。
      // 等这一轮结束（会话头已落盘）再挂，一次就成。
      //
      // 用 `attachedOnce` 记住成功的，失败的下一条消息会再试，直到挂上。
      void ensureAttached(bot, agent.id).catch(() => {});

      const reply = readLastAssistant(ctx, agent, log);

      // 输出包装（Task 2.5）：清洗 → 分条 → 空输出兜底。
      // 唤醒即必说：就算模型没吐有效内容，也要发兜底话术，不能装死。
      // 会话级 burstMax / 兜底话术优先（002 Task 4.1 + 4.3）
      const { parts, usedFallback } = buildOutgoing(reply, config, effWake.values);
      if (usedFallback) log(`[${key}] 输出为空/无效，改用兜底话术`);

      // 「绝不复读自己」（2026-11-24 姐姐定的规矩）：
      // 模型能看见自己前几轮的回复，有可能把自己的话又念一遍 —— 那不是跟风，是卡带。
      // 一旦发现直接把这条回复**干掉**（不发），由代码兜住。
      if (looksLikeSelfRepeat(parts.join(''), ownBefore)) {
        log(`[${key}] ⛔ 复读了自己（「${parts.join('').slice(0, 20)}」），本条直接丢弃`);
        return;
      }

      // 演练模式：走完整个流程但不动真格 —— 用于和旧桥接并存时验证
      if (account.dryRun) {
        log(`[${key}] [dryRun] 本应发 ${parts.length} 条：${parts.map((p) => p.slice(0, 40)).join(' | ')}`);
        st.lastSpokeAt = Date.now();
        return;
      }

      // 引用策略（2026-11-24）：
      //   群聊被 @ / 引用 → 引用（让人看清在回谁）
      //   群聊突然插话聊大家在聊的 → **不引用**（那是参与话题，不是回复某人）
      //   私聊 / 复读 / 表情包 → 不引用
      //
      // ⚠️ 复读判定必须比对**本轮增量里所有消息**，不能只看触发句 ——
      // 实测模型会复读两轮前的那句（你搁这开机呢），只看触发句就漏判了。
      const isRepeatEcho = looksLikeRepeat(
        parts.join(''),
        msg,
        fresh.map((m) => m.text),
      );
      const quoteDecision = shouldQuoteReply({
        scope: msg.scope,
        reason,
        isRepeat: isRepeatEcho,
        messageId: msg.messageId,
        mode: config.send?.quoteMode,
      });
      const quote = quoteDecision.quote;
      if (isRepeatEcho) log(`[${key}] 判定为复读，不引用`);
      else if (quote) log(`[${key}] 引用回复 ${msg.messageId}（${quoteDecision.why}）`);
      else log(`[${key}] 不引用（${quoteDecision.why}）`);

      // 敏感内容整条拦截（2026-12-15）：先合并所有分条一起检查，避免前几条已发出、
      // 后一条才发现含 LLM 模板 / API key。只有私聊紧急联系人可以收到这类内容。
      const sensitiveCheck = await makeOutgoingGuard(bot, key)({
        scope: msg.scope,
        targetId: msg.targetId,
        text: parts.join(''),
        why: '正常回复',
      });
      if (sensitiveCheck.blocked) return;

      const gap = Math.max(0, Number(config.send?.minGapMs ?? 300));
      for (const [i, part] of parts.entries()) {
        if (i > 0 && gap > 0) await sleep(gap);
        // 只在第一条上带引用，后续分条自然接在后面
        await sendTextGuarded(
          msg.scope,
          msg.targetId,
          part,
          { replyTo: quote && i === 0 ? msg.messageId : undefined },
          '正常回复',
        );
      }
      st.lastSpokeAt = Date.now();
      faults.recover('llm'); // 能发出回复 ⇒ LLM 通路正常
      // 009：只摘掉 llm 这一种；这个会话如果还有 db/memory 故障，⚠️ 要留着
      markSessionFaultUp(session, 'llm');
      // ⚠️ 2026-12-11：这里原来只记「几条 / 多少字」，**不记内容**。
      //
      //    结果主人看到 QQ 里是「画中是一位棕发蓝眼的女子，侧身回望。…」，
      //    想核对「到底发了什么」在 DSH 里看不到 —— 因为 GUI 显示的是会话里的
      //    assistant 消息（**模型原文、几百字**），而实际发到 QQ 的是经 `splitReply`
      //    重新分条 / 合并后的版本。两者不是一回事，这个缺口很难受。
      //
      //    现在把**真正发出去的每一条**都记进日志，health 页能直接看到。
      log(
        `[${key}] 已回复 ${parts.length} 条 / ${parts.reduce((n, p) => n + p.length, 0)} 字` +
          `${usedFallback ? '（兜底）' : ''}：` +
          parts.map((p) => `「${p}」`).join('｜'),
      );
      // 每轮结束后检查是否需要压缩（001 机制 4）
      // 放在发送之后：压缩失败也不能影响这一轮的回复
      try {
        const r = maybeCompact(session, {
          thresholdRatio: config.context?.thresholdRatio,
          targetRatio: config.context?.targetRatio,
          thresholdTokensOverride: config.context?.thresholdTokensOverride,
          lastCompactedUsage: st.lastCompactedUsage ?? 0,
          log,
        });
        if (r) {
          // 记住这次压的 usage：同一 usage 不重复压（否则会把摘要再压一遍）
          st.lastCompactedUsage = r.before;
          log(`[${key}] 压缩：${r.before} → 约 ${r.after} tok（压了 ${r.compressed} 条，目标 ${r.target}）`);
        }
      } catch (e) {
        log(`[${key}] 压缩失败（不影响回复）：${e?.message ?? e}`);
      }
    } catch (e) {
      // 不当众出丑（008）：错误只进日志，不发到 QQ
      const detail = String(e?.message ?? e);
      log(`[${key}] 本轮失败：${detail}`);

      // 只在「疑似 LLM 通路故障」时上报 —— 单条消息发送失败不算系统故障
      if (/turn 超时|llm|model|模型|provider/i.test(detail)) {
        // 第三个参数把原始错误交出去，faults 内部会算人话三件套（007 REQ-4）
        faults.report('llm', `${key}: ${detail}`, e);
        // 009：会话名加 ⚠️ 前缀（主人扫一眼就能发现这个群出问题）
        if (session) markSessionFaultDown(session, 'llm');
      }
    } finally {
      st.busy = false;
    }
  }

  /**
   * 三层判定的前两层（2026-11-24）。
   *
   * 命中就**完全跳过 LLM turn**（不建 agent、不写 session、不花 token），
   * 直接把一句代码决定的话发出去。返回 { handled: true } 表示这轮已经处理完。
   *
   * @param {{account: object, transport: SnowLumaTransport}} bot
   * @param {object} msg
   * @param {Array} fresh  本轮增量
   * @param {string} key
   * @param {object} st
   * @returns {Promise<{handled: boolean, why?: string}>}
   */
  /**
   * 三层判定里的「快路径」。
   *
   * @param {object} bot
   * @param {object} msg
   * @param {Array} fresh
   * @param {string} key
   * @param {object} st
   * @param {object} [values]  **会话生效配置**（三层合并后的）。
   *   2026-12-07 加这个参数，是为了让 `stickerEnabled` / `stickerRate` 真正生效 ——
   *   之前表情判定只看全局 `config.sticker.*`，于是群配置页里那两个开关
   *   **能调但不生效**（用户调到 0 也照样发）。
   *   不传时退回全局（向后兼容，旧调用点与单测不用改）。
   */
  async function tryFastPath(bot, msg, fresh, key, st, values) {
    const { account, transport } = bot;

    // ── ① 群里已经在复读 → 立即跟读（纯规则，0 成本）────────────
    // 姐姐的原话：「如果大家在复读，就立即复读」。
    // 这是最真实的一条路径：群友已经在刷同一句，跟上就是了，不需要任何判断。
    // ⚠️ 2026-12-01 真事故：`repetition` 分支直接调 `transport.sendText`，
    // **完全绕过 dryRun** —— 演练模式下真的往群里发了一句 `🦟🦟🦟`（SnowLuma 日志可见）。
    //
    // 根因不是「漏写一个 if」，而是**发送有很多出口**（正常回复 / 跟读 / 快问快答复读 / 表情），
    // dryRun 只在其中一个出口上判了。这种结构下漏判是必然的。
    //
    // 修法：把所有**纯文本**发送收进这一个函数，此后新增出口默认就是安全的。
    // （表情那条有自己更细的日志与返回语义，但它内部同样判定 dryRun；
    //   边界由 test/dryrun-guard.test.mjs 静态扫住。）
    // 2026-12-08：这里原来内联定义了一个 `sendTextGuarded`，但「正常回复」那条出口
    //   在 `handleInbound` 里 —— **看不到**这个局部函数，于是真机上抛
    //   `sendTextGuarded is not defined`，一条都发不出去。
    //   现在统一由 `src/send-guard.js` 的 `makeTextSender()` 提供（模块层，作用域不会错）。
    const sendTextGuarded = makeTextSender({
      transport,
      dryRun: account.dryRun,
      key,
      log,
      guard: makeOutgoingGuard(bot, key),
    });

    if (config.repeat?.enabled && config.repeat?.followEcho !== false) {
      const echo = detectGroupEcho(fresh, {
        window: config.repeat?.echoWindow,
        minCount: config.repeat?.echoMinCount,
        selfQQ: account.qq,
      });
      if (echo.echoing) {
        // 复读永远不引用（跟风就该干巴巴甩一句）
        const sent = await sendTextGuarded(msg.scope, msg.targetId, echo.text, undefined, '跟读');
        st.lastSpokeAt = Date.now();
        faults.recover('llm');
        return {
          handled: true,
          why: sent
            ? `跟读「${echo.text.slice(0, 20)}」×${echo.count}`
            : `[dryRun] 跟读「${echo.text.slice(0, 20)}」×${echo.count}`,
        };
      }
    }

    // ── ② 快问快答：1 个 token 判断走哪条路 ────────────────────
    if (config.quick?.enabled) {
      const llm = ctx.get('llm');
      if (!llm || typeof llm.stream !== 'function') {
        log('[quick] llm 服务不可用，跳过快问快答');
      } else {
        // 分类只能来自**该账号实际有的表情**（分类下没图就不该被拉起来）。
        //
        // ⚠️ 2026-11-25：这里原来只传 account.qq、不传 deps，所以永远拿到 []，
        // 快问快答的表情选项从来没生效过。现在把真实 db 与组别接进来。
        //
        // ⚠️ 2026-11-25 再改：日志按**原因分句**。原来三种原因混成一句
        // `（库为空 / 分类下没图 / 表情系统关闭）`，实测库里有 16 张却天天打这句，
        // 排查时只能自己去翻配置猜是哪一种 —— 日志等于没写。
        // 见 specs/009-fault-visibility：诊断日志必须能直接回答「为什么」。
        let cats = [];
        // 场景候选（2026-11-27）：主人确认「场景描述比分类精度高」，
        // 所以主路径改成**场景检索**，分类只留作兜底。
        //
        // 为什么不直接上向量：DSH 的 llm 服务只有 stream()，**没有 embedding**
        // （cordis inspect 查过运行时服务清单）。字符 bigram + IDF 是唯一免费的路，
        // 实测 218 张检索 1ms、建索引 8ms（有缓存）。
        let scenes = [];
        // ⚠️ 用**会话生效值**（三层合并：本群 ?? 账号 ?? 全局）。
        // 直接读 `config.sticker.enabled` 会让群配置页那个开关变成装饰品。
        const stickerOn = (values?.stickerEnabled ?? config.sticker?.enabled) !== false;
        if (!stickerOn) {
          log(
            `[quick] 表情关着（本群 stickerEnabled=false），跳过表情判定 —— 想用就打开「这个群允许发表情」`,
          );
        } else {
          try {
            const db = await getStickerDb();
            const { listStickers } = await import('./src/sticker-db.js');
            const { retrieveScenes } = await import('./src/sticker-retrieve.js');

            const rows = listStickers(db, account.qq);

            if (rows.length === 0) {
              log('[quick] 表情库是空的，跳过表情判定 —— 去配置页点「同步表情」');
            } else {
              // 用「最近几条消息」当检索语境（不是只用触发那句 ——
              // 群聊一来一回的，只看最后一句容易丢上下文）
              const query = (fresh ?? []).slice(-5).map((m) => String(m?.text ?? '')).join(' ');
              const idx = sceneIndexFor(account.qq, rows);
              scenes = retrieveScenes(idx, query, { topK: 8 });
              // 留一句可查的日志：真机排查「为什么没发表情」时，
              // 一眼能看出是「没候选」还是「有候选但模型选了不发」
              const top1 = scenes[0];
              log(
                `[sticker] 场景检索：库 ${rows.length} 张 → 命中 ${scenes.length} 条` +
                  (top1 ? `（top1 ${top1.score.toFixed(3)}「${String(top1.row?.note ?? '').slice(0, 24)}」）` : '') +
                  ` 语境「${query.replace(/\s+/g, ' ').slice(0, 30)}」`,
              );

              if (scenes.length === 0) {
                // 场景检索没命中 → 退回分类（老行为），别让整轮直接失去发表情的能力
                cats = await stickerCategoriesFor(account.qq, {
                  listStickers: async (acc) => listStickers(db, acc),
                  lexiconGroup: String(config.sticker?.lexiconGroup ?? 'abstract'),
                });
                if (cats.length === 0) {
                  const tagged = rows.filter((r) => Array.isArray(r.tags) && r.tags.length).length;
                  log(
                    `[quick] 场景检索无命中，且 ${rows.length} 张里只有 ${tagged} 张归上了类、` +
                      `当前组别下没有可用分类 —— 本轮只判 复读/回复`,
                  );
                }
              }
            }
          } catch (e) {
            // 读库失败不该让整轮消息挂掉
            log(`[quick] 读表情库失败（本轮只判 复读/回复）：${e?.message ?? e}`);
          }
        }

        const q = await quickDecide({
          stream: (o) => llm.stream(o),
          // 与 agentOptions 保持一致：留空要转 undefined，让 DSH 用默认路由。
          // 传空字符串会让 llm.stream 找不到 adapter（直接抛错）。
          provider: config.llm?.provider || undefined,
          model: config.llm?.model || undefined,
          messages: fresh,
          categories: cats,
          // 有场景候选就走场景模式（数字=第几张），否则退回分类模式
          scenes: scenes.map((x) => ({ note: String(x.row?.note ?? '') })),
          maxTokens: config.quick?.maxTokens,
          timeoutMs: config.quick?.timeoutMs,
          window: config.quick?.window,
        });
        log(
          `[quick] ${q.verdict ?? '未知'}${q.category ? `/${q.category}` : ''}` +
            `${q.stickerIndex !== undefined ? ` (候选 ${q.stickerIndex + 1}/${scenes.length})` : ''}` +
            `（${q.ms}ms，原始「${q.raw.replace(/\s+/g, ' ').trim().slice(0, 12)}」` +
            `${q.finishKind ? `，finish=${q.finishKind}${q.finishDetail ? `(${q.finishDetail})` : ''}` : ''}` +
            `${q.error ? `，error=${q.error}` : ''}）`,
        );

        if (q.verdict === 'repetition') {
          // 快问快答说「在复读」，但规则没抓到重复 —— 那就跟读触发句
          //
          // ⚠️ 2026-12-01 真事故就在这一行：原来直接 `transport.sendText`，
          //    **绕过 dryRun** ⇒ 演练模式下真的往群里发了一句 `🦟🦟🦟`。
          //    现在统一走 `sendTextGuarded`（本函数顶部定义）。
          const text = String(msg.text ?? '').trim();
          if (text) {
            const sent = await sendTextGuarded(msg.scope, msg.targetId, text, undefined, '快问快答复读');
            st.lastSpokeAt = Date.now();
            faults.recover('llm');
            return {
              handled: true,
              why: sent ? '快问快答判为复读' : '[dryRun] 快问快答判为复读（没真发）',
            };
          }
        }

        if (q.verdict === 'sticker' && (q.stickerIndex !== undefined || q.category)) {
          // 001 Task 2.8：选出来了 → 真发出去。
          //
          // 两条来源，**优先场景**：
          //   场景模式（2026-11-27 起主路径）：`q.stickerIndex` 是候选下标，
          //     直接用粗筛时已经拿到的那一行，**不再查库**
          //   分类模式（兜底）：`q.category`，按 tag 从库里挑一张
          //
          // 三层防呆，任何一层不过都**退回正常回复**（不要假装发了表情）：
          //   ① 挑到的那张有没有可用 url
          //   ② 频率 / 冷却判定（shouldSendSticker）
          //   ③ 发送本身失败（网络/OneBot 报错）
          try {
            const { shouldSendSticker } = await import('./src/stickers.js');

            /** @type {any} */
            let pick = null;
            let from = '';

            if (q.stickerIndex !== undefined) {
              pick = scenes[q.stickerIndex]?.row ?? null;
              from = `场景${q.stickerIndex + 1}`;
              if (!pick) {
                // 序号对不上（库正好被别人改了）—— 宁可跳过也不乱发
                log(`[sticker] 候选 ${q.stickerIndex + 1} 已经不存在了，本轮改正常回复`);
              }
            } else {
              const db2 = await getStickerDb();
              const { listStickers: ls } = await import('./src/sticker-db.js');
              const { pickStickerForCategory } = await import('./src/stickers.js');
              pick = pickStickerForCategory(ls(db2, account.qq), q.category);
              from = `分类${q.category}`;
              if (!pick) {
                log(`[sticker] 分类「${q.category}」下没有可发的图，本轮改正常回复`);
              }
            }

            if (pick) {
              const gate = shouldSendSticker({
                // 同样用会话生效值：本群可以把频率调低甚至调到 0，不影响别的群
                enabled: (values?.stickerEnabled ?? config.sticker?.enabled) !== false,
                rate: values?.stickerRate ?? config.sticker?.rate,
                now: Date.now(),
                lastStickerAt: st.lastStickerAt ?? 0,
                cooldownMs: config.sticker?.cooldownMs,
              });
              if (!gate.send) {
                log(`[sticker] 选中了（${from}）但不发：${gate.reason}`);
              } else if (account.dryRun) {
                // ⚠️ 2026-11-27 补的真缺口：`dryRun` 原来**只挡发文本**（见本文件
                // 发文本那段），`sendImage` 完全没保护 —— 演练模式下打开表情总开关
                // 会真的往群里发图。演练就应该是「什么都不发出去」。
                log(
                  `[sticker] [dryRun] 本应发一张表情（${from}，${gate.reason}）` +
                    ` 场景「${String(pick.note ?? '').slice(0, 30)}」`,
                );
                st.lastStickerAt = Date.now();
                st.lastSpokeAt = Date.now();
                return { handled: true, why: `[dryRun] 演练：没有真发表情（${from}）` };
              } else {
                await transport.sendImage(msg.scope, msg.targetId, pick.url, { summary: from });
                st.lastStickerAt = Date.now();
                st.lastSpokeAt = Date.now();
                // ⚠️ 这里**不能** faults.recover('embedding')：
                // 当前匹配靠本地字符检索，压根不依赖任何向量服务。
                // 发图成功说明不了 embedding 好了 —— 那样会清掉真实故障。
                log(
                  `[sticker] 已发（${from}，id=${String(pick.id ?? '').slice(0, 20)}，${gate.reason}）` +
                    ` 场景「${String(pick.note ?? '').slice(0, 30)}」`,
                );
                return { handled: true, why: `快问快答发了一张表情（${from}）` };
              }
            }
          } catch (e) {
            // 发图失败不该让整轮挂掉 —— 落回正常回复
            log(`[sticker] 发图失败（改正常回复）：${String(e?.message ?? e).slice(0, 120)}`);
          }
        }
      }
    }

    return { handled: false };
  }

  /**
   * 确保某个会话挂在它账号的 workspace 下（否则侧栏显示「未分组」）。
   *
   * ⚠️ 2026-11-26 的教训：**时机决定成败**。
   * `attachSession` 在会话「还没写进 sessionPersistence」时调用，
   * 会**不报错也不生效**（实测 before/after 完全一样）。所以只能在
   * turn 结束之后调用 —— 那时会话头已经落盘了。
   *
   * 幂等且带重试：
   *   - 已经包含在 `sessionIds` 里 → 记进 `attachedOnce`，以后不再查
   *   - 不包含 → attach 一次；成功就记住，失败就等下一次消息再试
   *
   * @param {{account: object, transport: SnowLumaTransport}} bot
   * @param {string} sessionId
   * @returns {Promise<boolean>} 是否已确认挂上
   */
  const attachedOnce = new Set();

  /**
   * 会话 id → AgentHandle。
   *
   * 「删除会话」时必须先 dispose 掉活着的 agent，否则文件删了、
   * agent 还持着写句柄，下一条消息会写进一个已经不存在的位置。
   */
  const agentHandles = new Map();

  async function ensureAttached(bot, sessionId) {
    const id = String(sessionId ?? '');
    if (!id) return false;
    if (attachedOnce.has(id)) return true;

    const ws = await getAccountWorkspace(bot);
    const w = ws?.workspace;
    if (!w || typeof w.attachSession !== 'function') return false;

    const idsOf = () => (Array.isArray(w.sessionIds) ? w.sessionIds.map(String) : []);
    if (idsOf().includes(id)) {
      attachedOnce.add(id);
      return true;
    }

    try {
      await w.attachSession(id);
    } catch (e) {
      log(`[workspace] attach ${id} 抛错（下条消息再试）：${String(e?.message ?? e).slice(0, 120)}`);
      return false;
    }

    // attach 可能「不抛错也不生效」（时机不对时就是这样），所以必须复查
    if (idsOf().includes(id)) {
      attachedOnce.add(id);
      log(`[workspace] 已把 ${id} 挂到 ${w.title}`);
      return true;
    }
    log(`[workspace] attach ${id} 未生效（会话还没持久化？下条消息再试）`);
    return false;
  }

  /**
   * 清掉「空壳会话目录」（逻辑在 `src/session-heal.js`，可单测）。
   *
   * ⚠️ 2026-12-08 真坑：`session-reset` 删了会话文件却留下空目录 ⇒
   *   DSH 认为会话还在 ⇒ create 成功、turn 在 step=0 抛「already owned」⇒
   *   **群里一片安静，而且重发也不会好**（坏目录一直在）。
   */

  async function healEmptySessionDir(bot, key) {
    try {
      const sessionId = encodeSessionId(key, bot.account.sessionPrefix || 'qqb-');
      const { homedir } = await import('node:os');
      const { healEmptySessionDirs } = await import('./src/session-heal.js');
      healEmptySessionDirs({
        sessionsRoot: `${homedir()}/.dsh/sessions`,
        sessionId,
        log,
      });
    } catch (e) {
      // 自检失败不能挡住正常流程
      log(`[heal] 自检异常（忽略）：${e?.message ?? e}`);
    }
  }

  async function getOrCreateAgent(bot, key) {
    const { account } = bot;
    const sessionId = encodeSessionId(key, account.sessionPrefix || 'qqb-');
    const live = ctx.agents.get(sessionId);
    if (live) {
      // 活着的 agent 也确认一次 workspace 归属 —— 上次可能没挂上（见 ensureAttached）
      void ensureAttached(bot, live.id).catch(() => {});
      return live;
    }

    const agentOptions = {
      provider: config.llm?.provider || undefined,
      model: config.llm?.model || undefined,
      reasoningEffort: config.llm?.reasoningEffort || undefined,
    };

    // cwd 决定 session 归到哪个 Workspace；拿不到就退回「未分组」
    const ws = await getAccountWorkspace(bot);

    // preset 决定人设与「加载哪些 MCP」：
    //   1. config.llm.agentPreset 显式指定 → 全账号共用它（向后兼容）
    //   2. 否则用该账号动态注册的 preset（每账号工具集不同）
    //   3. 都没成功 → 不传 agentPreset，用 DSH 默认（会像编程助手，但至少能跑）
    if (presetReady) {
      try {
        await presetReady;
      } catch {
        /* 已在内部记日志 */
      }
    }
    const explicitPreset = String(config.llm?.agentPreset ?? '').trim();
    const ownPreset = accountPresetId(account.qq);
    const presetId = explicitPreset || (registeredPresets.has(ownPreset) ? ownPreset : '');

    const meta = {
      ...(ws?.dir ? { cwd: ws.dir } : {}),
      ...(presetId ? { agentPreset: presetId } : {}),
    };
    if (!presetId) log(`[${key}] ⚠️ 没有可用 preset，将用 DSH 默认人设`);

    // 先尝试 create；如果 session 已存在（上一次运行留下 / 别的实例建过），
    // 改用 resume 接管，而不是直接失败。
    let handle;
    try {
      handle = await ctx.agents.create({ sessionId, agentOptions, meta });
      log(
        `[${key}] 新建 agent ${sessionId}` +
          `${ws ? ` @ ${ws.title}` : ''}` +
          `${presetId ? `，preset=${presetId}` : '，无 preset'}`,
      );
    } catch (e) {
      const msg = String(e?.message ?? e);

      // ── 情况 A：session 已存在（上次运行留下）⇒ resume 接管 ──
      if (msg.includes('already exists')) {
        handle = await ctx.agents.resume({ resumeSessionId: sessionId, agentOptions });
        // 已存在的 session 保持它原来的 preset（DSH 契约：preset 在首轮前固定）
        log(`${key.includes(':') ? `[${key}] ` : ''}接管已有 agent ${sessionId}（沿用原 preset）`);
      } else if (/already owned by an active write handle/i.test(msg)) {
        // ── 情况 B：session 存在**且**正被另一个写者持有 ──
        //
        // 2026-12-08 真事：主人在 GUI 里开着「大肥鱼乐园」那个会话（QQ 配置页），
        // 同时在 QQ 里 @ 了机器人 —— 于是日志只有一句含糊的「本轮失败」，聊天里一片安静。
        //
        // DSH 的 session 是**单写者**的：GUI 打开会话就持有写句柄，
        // 桥接这边既 create 不出新 agent、resume 也拿不到，只能失败。
        //
        // 这不是能自动绕过的（硬抢会破坏持久化），所以把原因说清楚，
        // 让人知道该关掉 GUI 那个标签，而不是对着「没反应」瞎猜。
        const hint =
          `session 「${sessionId}」的写权已被占用 —— ` +
          `DSH 的会话持久化是单写者（session-persistence 的 writers map），` +
          `**在 GUI 里打开这个会话就会占住它**。` +
          `先切到别的会话（或新建一个会话）再在群里 @ 它。`;
        log(`[${key}] ⛔ ${hint}`);
        const err = new Error(hint);
        err.code = 'session-busy';
        throw err;
      } else {
        throw e;
      }
    }

    // ⚠️ ctx.effect(callback) 会**执行** callback，callback 的返回值才是清理函数。
    // 写成 `ctx.effect(() => handle.dispose())` 会在创建后立刻 dispose ——
    // 表现为 followup 的消息进 inbox 后马上 outcome:"canceled"，turn 永远不启动。
    ctx.effect(() => () => handle.dispose());
    // 记下来：会话重置时要能主动停掉这个 agent，
    // 否则文件删了、活着的 agent 还拿着写句柄，下一条消息会写到虚空里。
    agentHandles.set(String(sessionId), handle);

    // ⚠️ 2026-11-26：**这里不再 attach**。
    //
    // 曾经在这里紧跟 `agents.create()` 调 `ws.workspace.attachSession()`，
    // 用 `/qq-bridge/diag-workspace` 看到的事实是：
    //   before = [session-49a5…, qqtest-…-g-914841492]
    //   attach 之后 after 一模一样 —— **不报错，也没生效**
    // 因为那一刻会话还没写进 sessionPersistence，attach 静默落空。
    //
    // 同一个会话等它持久化之后再 attach，一次就成（landed: true）。
    // 所以统一挪到 turn 结束后（见 ensureAttached 的调用点）。

    return handle.agent;
  }

  /**
   * 紧急联系人会话的两个工具模式命令（2026-12-15 主人要求）：
   *   /完全工具 → 该会话全量已加载工具 + 完全权限（danger-full-access）
   *   /零工具   → 该会话工具状态跟随账号配置（默认即零工具）；权限仍保持完全权限
   * 只在「配置拼出来的紧急联系人私聊会话」里生效；群聊/其他私聊不响应。
   * 切换后重载该会话 agent（保留会话记录，不丢历史）。
   */
  async function handleToolModeCommand(bot, key, st, cmdMode) {
    const account = bot.account;
    const prefix = account.sessionPrefix || 'qqb-';
    const sessionId = encodeSessionId(key, prefix);
    const targetId = key.split(':')[2] ?? '';
    const sender = makeTextSender({
      transport: bot.transport,
      dryRun: account.dryRun,
      key,
      log,
      guard: makeOutgoingGuard(bot, key),
    });
    const mode = cmdMode === 'full' ? 'full' : 'config';
    const cmd = mode === 'full' ? '/完全工具' : '/零工具';
    st.busy = true;
    try {
      sessionToolMode.set(sessionId, mode);
      const handle = agentHandles.get(sessionId);
      if (handle && typeof handle.dispose === 'function') {
        try {
          await handle.dispose();
        } catch (e) {
          log(`[${key}] 工具模式命令 dispose 失败（继续重建）：${String(e?.message ?? e).slice(0, 100)}`);
        }
      }
      agentHandles.delete(sessionId);
      await getOrCreateAgent(bot, key);
      const reply =
        mode === 'full'
          ? '已切到【完全工具】：全量工具 + 完全权限（danger-full-access）。'
          : '已切到【零工具】：该会话工具状态跟随账号配置（只读联网搜索/读网页仍可用）。';
      await sender('private', targetId, reply, undefined, '工具模式命令');
      log(`[${key}] 工具模式命令 ${cmd} → ${mode}（已重载 agent，保留会话）`);
    } catch (e) {
      const msg = String(e?.message ?? e).slice(0, 120);
      log(`[${key}] 工具模式命令 ${cmd} 失败：${msg}`);
      try {
        await sender('private', targetId, `工具模式切换失败：${msg}`, undefined, '工具模式命令');
      } catch {
        /* 回执失败不再抛 */
      }
    } finally {
      st.busy = false;
    }
  }

  // ── 每账号 preset 注册（Task 4.4）─────────────────────────
  // 必须在任何 agent 创建之前完成：`agentPresets.select()` 只在 session 首次 turn 前有效。
  // ⚠️ 用 ctx.inject 等 service 就绪 —— `apply()` 里 `ctx.get('agentPresets')` 是 undefined。
  /** 已成功注册的 preset id */
  const registeredPresets = new Set();
  /** 注册完成信号（永不 reject） */
  let presetReady = null;

  /**
   * 等根作用域的工具插件都挂载完（2026-12-15）。
   *
   * 真机启动顺序：本插件先 materializeSessions 建 agent，之后 profile 里排在后面的
   * tool-pwsh / tool-web / tool-fs 等才加载 ⇒ 开局 agent 只看到 17 个工具（没有 pwsh/web），
   * 要等一次 agent 重载才变成 26 个。这里轮询根注册表，等工具清单连续两次不再变化
   *（且非空）再建会话；超时 6s 兜底。
   */
  const waitForRootToolsStable = async (maxMs = 6000) => {
    const t0 = Date.now();
    let prev = null;
    let stable = 0;
    let names = [];
    while (Date.now() - t0 < maxMs) {
      try {
        const all = ctx.tools?.getAll?.() ?? [];
        names = [
          ...new Set(
            all.map((x) => (typeof x === 'string' ? x : x?.name)).filter(Boolean),
          ),
        ].sort();
      } catch {
        names = [];
      }
      const sig = names.join(',');
      if (sig && sig === prev) {
        stable += 1;
        if (stable >= 2) break;
      } else {
        stable = 0;
      }
      prev = sig;
      await new Promise((r) => {
        const t = setTimeout(r, 200);
        if (typeof t.unref === 'function') t.unref();
      });
    }
    return names;
  };

  // ═══ 启动时把「已配置但还没会话」的群/私聊建成会话（2026-12-09）═════════
  //
  // 主人：「一旦群/账号被加入了，就应该立即生成一个会话，
  //        因为没有会话没法配置该群的配置」
  //
  // 会话级配置存在会话上，而会话原本是「第一条消息才懒创建」——
  // 于是刚加进接管的群在配置页里根本不存在，无法打开观察模式。
  ctx.inject(['agents'], (scoped) => {
    scoped.effect(() => {
      let cancelled = false;
      void (async () => {
        // 等 preset 注册完（它决定人设）；拿不到 preset 也要建，只是人设走兜底
        try {
          if (presetReady) await presetReady;
        } catch {
          /* 内部已记日志 */
        }
        if (cancelled) return;
        try {
          const rootTools = await waitForRootToolsStable();
          if (cancelled) return;
          log(
            `[materialize] 根工具就绪：${rootTools.length} 个（${rootTools.join(', ')}）`,
          );
          await materializeSessions('启动');
          // web 工具按路由就绪异步出现：晚一点再重算几次受限会话的 allow
          for (const delay of [800, 2500, 6000, 12000]) {
            const t = setTimeout(refreshAllSessionTools, delay);
            if (typeof t.unref === 'function') t.unref();
          }
        } catch (e) {
          log(`[materialize] 启动建会话异常（不影响桥接）：${String(e?.message ?? e).slice(0, 120)}`);
        }
      })();
      return () => {
        cancelled = true;
      };
    });
  });

  ctx.inject(['agentPresets'], (scoped) => {
    scoped.effect(() => {
      let disposers = [];
      presetReady = registerAccountPresets(scoped.agentPresets, bots, config, log, faults)
        .then((r) => {
          for (const id of r.registered) registeredPresets.add(id);
          disposers = r.disposers ?? [];
          if (r.skipped) log(`[preset] 动态注册跳过：${r.skipped}`);
        })
        .catch((e) => {
          log(`[preset] 注册异常（不影响桥接）：${e?.message ?? e}`);
        });
      return () => {
        for (const d of disposers) {
          try {
            void d();
          } catch {
            /* 已经释放 */
          }
        }
      };
    });
  });

  // ── 生命周期（每个账号独立连接）──────────────────────────────
  for (const bot of bots) {
    const { account, transport } = bot;
    ctx.effect(() => {
      transport.startHealthMonitor(60000);
      transport.connect().catch((e) => log(`[${account.qq}] 连接失败：${e?.message ?? e}`));
      return () => {
        transport.stopHealthMonitor();
        void transport.disconnect();
      };
    });
  }

  // 健康快照挂到插件 ctx 上，未来的配置页 / 诊断命令通过它读
  // （008 的「Agent 内报错」可视化落点）
  try {
    ctx.provide?.('qqBridgeHealth', () => faults.snapshot());
    ctx.set?.('qqBridgeHealth', () => faults.snapshot());
  } catch {
    /* 拿不到就算了，日志里也有 */
  }

  // ── 状态路由：挂到 DSH 自己的 webServer ────────────────────
  // 不自建端口/token —— 我们是 DSH 内部插件，DSH 已经鉴权了。
  // 见 src/web-routes.js 顶部的说明。
  //
  // ⚠️ 不能在 apply 里直接 ctx.get('webServer')：那时它还没就绪（实测拿到 undefined）。
  // 用 ctx.inject 注册依赖，Cordis 会在 service 可用时才执行这个回调。
  const statusProvider = () => ({
    accounts: bots.map((b) => ({
      qq: b.account.qq,
      connected: b.transport.connected,
      groups: b.account.groups ?? [],
      // 每个账号自己的演练模式
      dryRun: !!b.account.dryRun,
      // 只暴露「凭证从哪来」，绝不含真值
      tokenMode: b.secrets?.mode ?? 'unknown',
      // 会话 id 前缀：客户端靠它判断「某个会话是不是本插件管的」，
      // 决定要不要在右键菜单里显示「删除 QQ 会话」。
      sessionPrefix: String(b.account.sessionPrefix ?? '').trim() || 'qqb-',
      preset: registeredPresets.has(accountPresetId(b.account.qq))
        ? accountPresetId(b.account.qq)
        : String(config.llm?.agentPreset ?? '').trim() || null,
    })),
    // ⚠️ dryRun 现在是**账号级**的（2026-11-25 从全局移到账号里），
    // 这里只在「所有账号都是演练模式」时为 true，方便一眼判断整体姿势。
    // 单个账号的真实值在上面的 accounts[].dryRun。
    dryRun: bots.length > 0 && bots.every((b) => !!b.account.dryRun),
    sessions: state.size,
  });

  // 「自动生成配置页」的尝试（007 REQ-6）。
  //
  // ⚠️ 2026-11-24 实测：**这条路在 Desktop 这个版本上无效**。保留代码只为将来版本变化时
  //   自动受益，**不是待办**。三条路都验过，全不通：
  //     ① `plugins.bundle.config` 槽位不传 `form`（`renderSlot(...{ view: 'page' }...)`
  //        只给 view；`ConfigPageForm` 在 Desktop 包里只存在于文档字符串）；
  //     ② `settings.configure({ auto: true })` 不报错，但设置页左侧导航没出现本插件；
  //     ③ 「内置插件」标签页列的是 DSH 自带的，不是用户装的。
  //
  // ✅ **2026-12-07 更正**：这里原来写着「配置只能靠插件自己画表单…待重做」，**已过时**。
  //   007 早已 complete —— 配置页通过 `GET/POST /qq-bridge/config`（`src/web-routes.js`）
  //   加 Client 自绘控件实现，走的是「插件自己画」那条路，不是这条。
  //   所以下面这段代码是**纯冗余**，但保留无害（它只是尝试让 DSH 生成页面）。
  //   别再以为「配置页还没做」—— 它就在那儿。
  ctx.inject(['settings'], (scoped) => {
    scoped.effect(() => {
      try {
        const dispose = scoped.settings.configure({ auto: true });
        log('[settings] 已请求自动配置页（⚠️ 实测本版本不生成可见页面，见代码注释）');
        return dispose;
      } catch (e) {
        // 已注册过、或宿主版本不认这个策略 —— 都不该让插件起不来
        log(`[settings] 自动配置页注册失败（不影响收发消息）：${e?.message ?? e}`);
        return () => {};
      }
    });
  });

  // 配置读写：Client 通过 HTTP 路由调（见 src/web-routes.js 的注释说明为什么不用 Remote）。
  //
  // 这一对函数是 007 REQ-6 的真正落点 —— 配置界面自己画，数据从 settings 服务来。
  const CONFIG_ENTRY_ID = 'qq-bridge';

  /** 找到本插件在 settings 里的那一条 */
  const findSettingsEntry = (settings) => {
    const all = settings.describe({ redactSecrets: true }) ?? [];
    const id = CONFIG_ENTRY_ID;
    return (
      all.find((d) => String(d?.ns ?? '').trim() === id) ??
      all.find((d) => String(d?.ns ?? '').includes(id)) ??
      null
    );
  };

  /**
   * 下拉框的候选值（provider / model）。
   *
   * 为什么要从 Host 拿：模型列表在 DSH 的 LLM 服务里，前端不该让人手打
   * （手打拼错一个字就静默失效，那正是 007 要消灭的体验）。
   *
   * ⚠️ model 的 id 在不同 provider 下**会重名**（deepseek-flash 三个 provider 都有）。
   * 所以这里按 provider 分组返回（`modelsByProvider`），由 buildForm 根据
   * 同组已选的 provider 过滤 —— 否则下拉里会出现三个一模一样的「deepseek-flash」，
   * 选了也分不清是哪个。
   *
   * `inputModalities` 含 'image' 的标「支持图片」—— 决定「重建描述」能不能出现。
   */
  const buildChoices = async () => {
    const llm = ctx.get('llm');
    // 分类组别是静态的，不依赖服务，先放进来
    const lexiconGroups = listLexiconGroups().map((g) => ({
      value: g.value,
      label: `${g.label}（${g.tags.join('/')}）`,
    }));
    if (!llm) return { providers: [], modelsByProvider: {}, models: [], lexiconGroups };
    try {
      const provs = llm.listProviders?.() ?? [];
      const providers = provs.map((p) => ({ value: p.id, label: p.name || p.id }));
      /** @type {Record<string, Array<{value: string, label: string, canSeeImage: boolean}>>} */
      const modelsByProvider = {};
      /** @type {Array<{value: string, label: string}>} */
      const models = [];
      for (const p of provs) {
        try {
          const list = await llm.listModels(p.id);
          const mine = (list ?? []).map((m) => {
            const sees = Array.isArray(m.inputModalities) && m.inputModalities.includes('image');
            return {
              value: m.id,
              label: `${m.name || m.id} · ${sees ? '支持图片' : '不支持图片'}`,
              canSeeImage: sees,
            };
          });
          modelsByProvider[p.id] = mine;
          for (const m of mine) {
            models.push({ value: m.value, label: `${m.label} · ${p.name || p.id}` });
          }
        } catch {
          /* 某个 provider 拿不到模型列表不该拖垮整个配置页 */
        }
      }
      return { providers, modelsByProvider, models, lexiconGroups };
    } catch {
      return { providers: [], modelsByProvider: {}, models: [], lexiconGroups };
    }
  };

  // ── 人设卡 CRUD（spec 010）──────────────────────────────────
  //
  // 卡片是 profile 目录下的 markdown 文件，路径见 src/persona-cards.js。
  // 所有错误都翻成人话（用户看不懂 ENOENT / EACCES）。

  /** 拿 profile 目录；失败时给人话错误 */
  const needProfileDir = async () => {
    const dir = await getProfileDir();
    if (!dir) throw new Error('定位不到 profile 目录，人设卡功能不可用');
    return dir;
  };

  /** 包一层：Not Found 之类的技术错误翻成人话 */
  const humanizeFsError = (e) => {
    const msg = String(e?.message ?? e);
    if (/EACCES|EPERM/i.test(msg)) return '没人设目录的写权限，检查一下文件权限';
    if (/ENOSPC/i.test(msg)) return '磁盘满了，写不进去';
    if (/ENOENT/i.test(msg)) return '人设目录不存在（第一次用会自动创建）';
    return msg;
  };

  /** GET /qq-bridge/personas → 列表 */
  const listPersonas = async () => {
    try {
      const { listCards } = await import('./src/persona-cards.js');
      const dir = await needProfileDir();
      const cards = await listCards(dir);
      // 附带「哪些卡当前被账号用着」，UI 可以直接打标记
      const inUse = new Set();
      for (const b of bots) {
        for (const n of b.account.personaCards ?? []) inUse.add(String(n));
      }
      return {
        ok: true,
        personas: cards.map((c) => ({ ...c, inUse: inUse.has(c.name) })),
        dir: path.join(dir, 'qq-bridge', 'personas'),
      };
    } catch (e) {
      return { ok: false, error: humanizeFsError(e) };
    }
  };

  /** POST { op:'read' } → 一张卡的正文 */
  const readPersona = async (name) => {
    if (!name) return { ok: false, error: '没指定要看哪张人设' };
    try {
      const { readCard } = await import('./src/persona-cards.js');
      const dir = await needProfileDir();
      const content = await readCard(dir, name);
      return { ok: true, name, content };
    } catch (e) {
      return { ok: false, error: humanizeFsError(e) };
    }
  };

  /** POST { op:'write' } → 保存（新建或改名） */
  const writePersona = async ({ name, content, renameFrom, overwrite }) => {
    if (!name) return { ok: false, error: '人设名字不能为空' };
    try {
      const { writeCard } = await import('./src/persona-cards.js');
      const dir = await needProfileDir();
      const r = await writeCard(dir, name, content, { renameFrom, overwrite });
      log(`[persona] 已保存人设卡「${r.name}」（${r.bytes} 字节）`);

      // 改名时要同步更新所有账号里引用的旧名字，否则账号会指向一张不存在的卡
      const from = String(renameFrom ?? '').trim();
      let sync = null;
      if (from && from !== r.name) {
        sync = await renameInAccounts(from, r.name);
      }
      return {
        ok: true,
        name: r.name,
        bytes: r.bytes,
        // 同步失败时把 warn 一起给前端（否则用户完全不知道配置没跟上）
        ...(sync && !sync.synced ? { warn: sync.message, stillUsed: sync.stillUsed } : {}),
      };
    } catch (e) {
      return { ok: false, error: humanizeFsError(e) };
    }
  };

  /** POST { op:'delete' } → 删一张卡 */
  const deletePersona = async (name) => {
    if (!name) return { ok: false, error: '没指定要删哪张人设' };
    try {
      const { deleteCard } = await import('./src/persona-cards.js');
      const dir = await needProfileDir();
      const r = await deleteCard(dir, name);
      if (r.deleted) {
        log(`[persona] 已删除人设卡「${name}」`);
      }
      // ⚠️ 不管文件在不在，都要清引用。
      // 2026-11-25 实测：文件早就不存在了（用户手工删过），
      // 但 patch 里还引用着它 —— 那种「指向不存在的卡」本身就该被清掉。
      const sync = await renameInAccounts(name, null);
      return {
        ok: true,
        deleted: r.deleted,
        // 同步失败时把 warn 一起给前端
        ...(sync && !sync.synced ? { warn: sync.message, stillUsed: sync.stillUsed } : {}),
      };
    } catch (e) {
      return { ok: false, error: humanizeFsError(e) };
    }
  };

  /**
   * 把账号配置里引用的卡片名从 `from` 改成 `to`（to 为 null 则删掉）。
   *
   * ⚠️ 2026-11-25 发现的真问题：配置在 `cordis.patch.yml` 里时，
   * `settings.update` 会被 DSH 拒绝（patch 优先级最高）。异常被吞掉只记日志，
   * 于是「删卡片时从所有账号摘掉引用」会**静默失败**，账号指向一张不存在的卡。
   *
   * 所以这里失败时必须留下**可操作的提示**（不是默默吞掉）：
   * 告诉用户哪些账号还引用着这张卡，让他手工去 patch 里删。
   */
  const renameInAccounts = async (from, to) => {
    const settings = ctx.get('settings');
    if (!settings) return { synced: false, reason: 'settings 服务不可用' };
    try {
      const mine = findSettingsEntry(settings);
      if (!mine) return { synced: false, reason: '找不到插件的配置项' };
      const accounts = Array.isArray(mine.value?.accounts) ? mine.value.accounts : [];

      const { renameCardInAccounts, stripCardFromAccounts, accountsUsingCard } = await import(
        './src/persona-sync.js'
      );
      const r = to
        ? renameCardInAccounts(accounts, from, to)
        : stripCardFromAccounts(accounts, from);
      if (!r.changed) return { synced: true, changed: false };

      await settings.update('qq-bridge', { accounts: r.accounts }, mine.revision);
      log(`[persona] 账号配置里引用的「${from}」已${to ? `改为「${to}」` : '移除'}`);
      return { synced: true, changed: true };
    } catch (e) {
      const msg = String(e?.message ?? e);
      // patch 覆盖是**最常见**的情况 —— 这时必须把「还有谁在引用」告诉用户，
      // 因为他得手工去 patch 文件里删（2026-11-25 实测：默认只记日志，用户完全不知道）
      const isPatchOverridden = /overridden by a home patch|patch/i.test(msg);
      let stillUsed = [];
      try {
        const mine = findSettingsEntry(settings);
        const accounts = Array.isArray(mine?.value?.accounts) ? mine.value.accounts : [];
        const { accountsUsingCard } = await import('./src/persona-sync.js');
        stillUsed = accountsUsingCard(accounts, from);
      } catch {
        /* 查不到就算了 */
      }

      if (isPatchOverridden) {
        log(
          `[persona] ⚠️ 配置写在 cordis.patch.yml 里改不动 —— ` +
            `账号 ${stillUsed.join(', ') || '（未知）'} 仍引用着「${from}」，需要手工去 patch 里删`,
        );
        return {
          synced: false,
          reason: 'patch-overridden',
          stillUsed,
          message:
            `卡片文件已${to ? '改名' : '删除'}，但**配置写在 cordis.patch.yml 里改不动**。\n` +
            `账号 ${stillUsed.join(', ') || '（未知）'} 的 personaCards 里还引用着「${from}」。\n` +
            `请手工编辑 patch 文件把它删掉，否则这个账号会退回到内置兜底人设。`,
        };
      }
      log(`[persona] ⚠️ 同步账号引用失败：${msg}`);
      return { synced: false, reason: 'error', stillUsed, message: `同步账号引用失败：${msg}` };
    }
  };

  // ── 调试记录（002 Phase 7）────────────────────────────────
  //
  // 数据来源：`llm/stream` waterfall —— 能拿到每一轮**真实发给模型**的
  // options（messages / system / tools / sessionId）和完整返回流。
  //
  // 关键限制：listener 必须**同步返回 AsyncIterable**，不能 await。
  // 所以用一张 Map 缓存「每个会话的 debugLevel」，由 effectiveFor 顺手刷新，
  // listener 只读缓存。

  /** @type {Map<string, 'off'|'info'|'debug'|'trace'>} */
  const debugLevelCache = new Map();

  /** turn/step 游标（**当前未启用**，见下面的说明；保留是为了以后补上） */
  const tapCursor = new Cursor();

  /** 规范化级别（未知值一律当 off —— 宁可少记，不要乱记） */
  const normLevel = (v) => {
    const s = String(v ?? '').trim();
    return isDebugLevel(s) ? s : 'off';
  };

  /** 只在有 sessionId 且级别非 off 时才记录 */
  const levelOf = (sessionId) => {
    const k = String(sessionId ?? '');
    if (!k) return 'off';
    return debugLevelCache.get(k) ?? 'off';
  };

  /** 调试记录库（与 session config / 表情库共用同一个 .db 文件） */
  let debugDbReady = false;
  const getDebugDb = async () => {
    const db = await getSessionConfigDb();
    if (!debugDbReady) {
      ensureLlmCallTables(db);
      debugDbReady = true;
    }
    return db;
  };

  // ① turn/step 的来源
  //
  // ⚠️ 2026-11-25 决定**不监听** `agent/pre-step` 来维护游标。
  //    它是 waterfall 事件（签名 `(payload, next) => Promise<PreStepDecision>`），
  //    listener 不调 `next()` 或返回错的东西，可能**掐断 agent loop** ——
  //    那会变成「机器人不回话」这种最糟糕的故障，为了一个调试字段不值。
  //
  //    所以 turn/step 先记 null（design-debug.md 允许：「取不到就记 null，
  //    不丢整条记录」）。调试栏用「第 N 次调用」而不是「第 N 轮」表述。
  //    以后要补的话，先在 dev 环境验证 `agent/pre-step` 的 waterfall 契约。

  // ② 旁路捕获
  ctx.on('llm/stream', (options, next) => {
    let level = 'off';
    try {
      level = levelOf(options?.sessionId);
    } catch {
      level = 'off';
    }
    // 2026-12-15 主人要求：连 DSH 界面都不出现工具调用模板/敏感信息。
    // QQ 会话的模型流在这里先过敏感清洗（text/reasoning 块缓冲到 block-end 再检测改写）；
    // 非 QQ 会话原样透传（off 档仍不做调试 tap 包装）。
    const raw = next();
    let sid = '';
    try {
      sid = String(options?.sessionId ?? '').trim();
    } catch {
      sid = '';
    }
    const stream =
      sid && isQqSessionSync(sid)
        ? sanitizeSensitiveStream(raw, { secrets: knownSecrets })
        : raw;
    if (level === 'off') return stream;

    const acc = createAccumulator();
    const startedAt = Date.now();
    const tick = tapCursor.get(options?.sessionId);
    const request = redactRequest(options, level);

    return tapStream(stream, acc, (outcome) => {
      // ⚠️ 这里是流结束时的**同步**回调，写库必须 fire-and-forget，
      //    绝不能 await（会拖住流的收尾）。
      void (async () => {
        try {
          const db = await getDebugDb();
          const row = buildCallRow({
            request,
            outcome,
            level,
            options,
            cursor: tick,
            startedAt,
            endedAt: Date.now(),
          });
          const payload = buildPayload({ request, outcome, level });
          const r = insertCall(db, row, payload);
          if (r?.degradedFrom) {
            log(`[debug] session ${row.sessionId} 的 trace 记录超限，已降级为 debug`);
          }
        } catch (e) {
          // 硬要求 2：记录失败绝不影响 LLM 调用
          log(`[debug] 写调试记录失败（不影响对话）：${String(e?.message ?? e).slice(0, 120)}`);
        }
      })();
    });
  });

  // ── 会话级配置（002）────────────────────────────────────
  //
  // 三层继承：会话 > 账号 > 全局。存储用插件 SQLite 的 session_config 表。
  // 纯函数（白名单/合并/迁移）在 src/session-config.js，SQL 在 session-config-db.js。

  /**
   * 会话级配置的内存缓存（Task 2.2）。
   *
   * 为什么必须缓存：判定链路每收一条消息都要读配置（唤醒/复读/表情/工具…），
   * 每次都查 SQLite 就是每条消息若干次 IO。
   *
   * 失效策略：
   *   - 写库成功 → 同步刷新该条目（不等下次读）
   *   - 不设 TTL —— 我们的进程是唯一的写入方，别人改库不存在
   *     （`revision` 乐观锁兜住「另一个 UI 标签页」的情况）
   *
   * @type {Map<string, {patch: object, values: object, sources: object, revision: number}>}
   */
  const sessionConfigCache = new Map();

  /** 拿会话配置库（与表情库共用同一个 .db 文件） */
  const getSessionConfigDb = async () => {
    const db = await getStickerDb();
    const { ensureSessionConfigTable } = await import('./src/session-config-db.js');
    return ensureSessionConfigTable(db);
  };

  /**
   * 取某个会话的**生效配置**（三层合并后的结果）。
   *
   * 这是判定链路唯一该用的入口（REQ-3 的 AC4）。
   *
   * @param {string} sessionId
   * @returns {Promise<{values: object, sources: object, revision: number, readOnly: boolean, isQq: boolean}>}
   */
  const effectiveFor = async (sessionId) => {
    const sid = String(sessionId ?? '').trim();
    const isQq = isQqSessionSync(sid);
    if (!isQq) {
      // 非 QQ 会话：不查库、不做合并，直接用全局
      const { effective } = await import('./src/session-config.js');
      const r = effective({}, null, config.wake ? globalForSession(config) : undefined);
      return { ...r, revision: 0, readOnly: false, isQq: false };
    }

    const key = sid;
    const hit = sessionConfigCache.get(key);
    if (hit) {
      // 顺手刷新调试级别缓存（llm/stream 的 listener 是同步的，只能读缓存）
      debugLevelCache.set(sid, normLevel(hit.values?.debugLevel));
      return { ...hit, readOnly: false, isQq: true };
    }

    try {
      const db = await getSessionConfigDb();
      const { readSessionConfig } = await import('./src/session-config-db.js');
      const { effective, migrate, sanitize } = await import('./src/session-config.js');

      const row = readSessionConfig(db, sid);

      // ⚠️ 关键：传给 effective 的必须是**稀疏的覆盖**，不是补齐后的完整值。
      // 2026-11-25 真机踩过：直接用 `migrate().values`（它把缺失字段都填了默认值）
      // 会让所有字段都被标成「来源=session」，UI 上每个字段都显示「本会话」，
      // 「继承自账号/全局」永远不出现 —— 来源标注彻底失效。
      //
      // 所以顺序是：先 sanitize 洗出干净的**稀疏** patch，再拿它做三层合并；
      // migrate 只用来拿 readOnly/warnings（那些是版本层面的信息）。
      const { patch: cleanPatch } = sanitize(row.patch);
      const mig = migrate(row.patch, row.schemaVersion);
      const merged = effective(cleanPatch, null, globalForSession(config));

      const entry = {
        patch: cleanPatch,
        values: merged.values,
        sources: merged.sources,
        revision: row.revision,
      };
      sessionConfigCache.set(key, entry);
      // ⚠️ 关键：llm/stream 的 listener 是同步的，不能 await 读配置，
      // 所以必须在这里（异步上下文里）把级别缓存好。
      debugLevelCache.set(sid, normLevel(merged.values?.debugLevel));
      return { ...entry, readOnly: mig.readOnly, isQq: true };
    } catch (e) {
      // 库打不开不该让消息链路挂掉（降级：按全局判定）
      log(`[session-config] 读会话配置失败（按全局判定）：${String(e?.message ?? e).slice(0, 120)}`);
      const { effective } = await import('./src/session-config.js');
      const r = effective({}, null, globalForSession(config));
      return { ...r, revision: 0, readOnly: false, isQq };
    }
  };


  /**
   * 003：算出「这个会话**真的可见**的 MCP server」——给 UI 画输入框 + 算预览用。
   *
   * 取「配置 ∩ 真实注册」，理由同 agent/created 里的 serversOf：
   * 只按配置会出现「模型看到可用，真去调时工具不存在」。
   *
   * @param {object} values  会话生效配置（取 mcpAllow / mcpDeny）
   * @returns {string[]}
   */
  /**
   * 诊断：当前**真实注册**的 MCP server（不受 allow/deny 影响）。
   *
   * 为什么需要：`mcpVisible` 为空时有三种完全不同的原因 ——
   *   ① tools.enabled=false（零工具）
   *   ② 配置了但 MCP 没加载 / 加载失败
   *   ③ 被 mcpAllow/mcpDeny 挡住了
   * 光看 `mcpVisible=[]` 分不出来，排查只能靠猜。
   */
  // ⚠️ 2026-11-30 真机踩到的真 bug：本插件的 `inject` 只有 `agents`/`sessions`，
  // **没有 `tools`** —— 所以 `ctx.tools` 直接抛
  //   `cannot get property "tools" without inject`。
  // 而它在 try/catch 里，于是被静默吞掉 ⇒ `mcpVisible` 永远是空 ⇒
  // 整个 003 功能**静默地永远不生效**（UI 只显示"没有可见的 MCP"，看不出是 bug）。
  //
  // 正确写法与 `ctx.get('sessions') ?? ctx.sessions` 同款：用 **optional** 访问。
  // ⚠️ 2026-11-30 真机踩了两次才搞清：
  //
  //   `toolNamesOf(agent.ctx.get('tools'), agent)`（内部走 tools.getAll(agent)）✅ 能看到 MCP 工具
  //   插件自己的 `ctx.tools` / `ctx.get("tools")` ❌ 都拿不到（即便 inject 了）
  //
  // 而 UI（HTTP action）里没有 agent。所以改成：
  //   **在 agent/created 时把「该会话真实可见的 MCP」记进一个 Map**，
  //   HTTP 侧直接查这个 Map。
  //
  // 这也是更正确的语义：UI 显示的应该是「这个会话的 agent 实际能看到什么」，
  // 而不是「插件进程全局注册了什么」。
  /**
   * 004：**上次见到的全部工具名**。
   *
   * 为什么需要缓存：`tools.getAll(agent)` 要一个 agent 作用域，而 agent 是**按需创建**的
   * ——服务刚重启、这个会话还没人说话时，`ctx.agents.get()` 是 null，接口就拿不到工具名。
   * 诊断接口因此会误报「没有可用的记忆工具」。
   *
   * 所以在 `agent/created` 时顺手记一份，诊断接口在没有活 agent 时用它兜底。
   */
  let lastKnownToolNames = [];

  /** @type {Map<string, string[]>} sessionId → 可见 MCP server 名 */
  const mcpVisibleBySession = new Map();

  const mcpRegisteredFor = () => [...new Set([...mcpVisibleBySession.values()].flat())];

  /**
   * 该会话可见的 MCP server（供 UI 画输入框 + 算预览）。
   *
   * 优先用 agent/created 记下的**真实**可见集合；没有（agent 还没建过）时
   * 退回「按配置推算」—— 这样刚装好、还没人说过话的会话也能先配上。
   *
   * @param {string} sessionId
   * @param {object} values 会话生效配置（取 mcpAllow / mcpDeny）
   * @returns {string[]}
   */
  // 候选 = 已注册 ∪ 全局声明 ∪ 会话手填（**提前写说明是合理的**）。
  //
  // ⚠️ 2026-12-08 修：原来只认「已注册」——而注册发生在 `agent/created`，
  //    要等群里先有人说话。于是填了 `mcpAllow:['amarantine']` 仍显示
  //    「当前没有可见的 MCP」，**一行说明都写不了**。
  //
  // 并集逻辑抽到 `src/mcp-visible.js`（纯函数，可单测），这里只负责取输入。
  const mcpVisibleFor = (sessionId, values) =>
    candidateMcpServers(
      {
        known: mcpVisibleBySession.get(String(sessionId ?? '')),
        declared: mcpServersOf(config.tools?.enabled ? config.tools.allow ?? [] : []),
        sessionAllow: values?.mcpAllow,
        allow: values?.mcpAllow,
        deny: values?.mcpDeny,
      },
      visibleMcpServers,
    ).visible;

  /** 已经**真的加载**的 MCP server（供 UI 标「未加载」）。 */
  const mcpLoadedFor = (sessionId) => mcpVisibleBySession.get(String(sessionId ?? '')) ?? [];

  /**
   * 从插件 Config 里抽出「会话级同名字段」的全局默认值。
   *
   * 注意：插件 Config 的字段名与本模块不完全一致（比如配置里是
   * `wake.probability`，会话级是 `probability`），所以这里做一次映射。
   */
  const globalForSession = (cfg) => {
    const w = cfg.wake ?? {};
    const st = cfg.sticker ?? {};
    const snd = cfg.send ?? {};
    return {
      atMention: w.atMention,
      nameMention: w.nameMention,
      poke: w.poke,
      // 2026-11-26：question / anyMessage 两个 boolean 改成各自的概率（见 session-config.js）。
      // 全局 Config 里还没有这两个字段，所以这里映射出来是 undefined → 落到 DEFAULTS（0 = 关）。
      questionProbability: w.questionProbability,
      anyMessageProbability: w.anyMessageProbability,
      keywords: w.keywords,
      keywordProbability: w.keywordProbability,
      probability: w.probability,
      speakerIds: w.speakerIds,
      batchWindowMs: w.batchWindowMs,
      cooldownMs: w.cooldownMs,
      burstMax: snd.burstMax,
      stickerEnabled: st.enabled,
      stickerRate: st.rate,
    };
  };

  /** 统一入口：GET/POST /qq-bridge/session-config */
  const sessionConfigAction = async (query, body) => {
    const { SCHEMA_VERSION, migrate, effective, formFields } = await import(
      './src/session-config.js'
    );
    const op = String(body?.op ?? '').trim();
    const sessionId = String(body?.sessionId ?? query?.sessionId ?? '').trim();

    // op=schema：拿字段定义画表单（不需要 sessionId）
    if (op === 'schema') {
      return { ok: true, groups: formFields(), schemaVersion: SCHEMA_VERSION };
    }

    if (!sessionId) return { ok: false, error: '没指定会话（sessionId 缺失）' };

    // 非 QQ 会话：不提供配置（REQ-1 的 AC3）
    if (!isQqSessionSync(sessionId)) {
      return {
        ok: false,
        isQq: false,
        error: '这不是 QQ 会话，没有可配的项',
      };
    }

    try {
      if (!op || op === 'get') {
        const db = await getSessionConfigDb();
        const { readSessionConfig } = await import('./src/session-config-db.js');
        const { sanitize: clean } = await import('./src/session-config.js');
        const row = readSessionConfig(db, sessionId);
        // 同 effectiveFor：合并用的必须是**稀疏**覆盖，否则来源标注全变 session
        const { patch: cleanPatch } = clean(row.patch);
        const mig = migrate(row.patch, row.schemaVersion);
        const merged = effective(cleanPatch, null, globalForSession(config));
        const overridden = Object.keys(cleanPatch);
        // 009：读成功 ⇒ db 恢复（否则 ⚠️ 会一直挂着）
        dbOk(sessionId);
        // 003：UI 要画「每个可见 MCP 一个输入框」+ 实时预览，
        // 这两个都是运行态信息（客户端不知道加载了哪些 MCP），所以由服务端算。
        const mcpVisible = mcpVisibleFor(sessionId, merged.values);
        const skillPreview =
          renderSkillGuide({ skills: merged.values.mcpSkills ?? {}, visibleMcps: mcpVisible }) ?? '';
        return {
          ok: true,
          isQq: true,
          sessionId,
          values: merged.values,
          sources: merged.sources,
          overridden,
          revision: row.revision,
          schemaVersion: mig.version,
          readOnly: mig.readOnly,
          mcpVisible,
          // 其中哪些**真的加载了** —— UI 用它给没加载的打「未加载」标
          mcpLoaded: mcpLoadedFor(sessionId),
          // 诊断：真实注册的 MCP（不受 allow/deny 影响）+ 总开关状态
          mcpRegistered: mcpRegisteredFor(),
          toolsEnabled: !!config.tools?.enabled,
          skillPreview,
          // 每个 server 的内置默认文本 —— UI 拿它当输入框的 placeholder
          skillDefaults: Object.fromEntries(mcpVisible.map((sv) => [sv, defaultSkillFor(sv)])),
          ...(mig.readOnly ? { reason: mig.reason } : {}),
          ...(mig.warnings.length ? { warnings: mig.warnings } : {}),
        };
      }

      // 003 Task 3.2：编辑时实时预览（**不落库**，纯计算）。
      //
      // 为什么放服务端算：渲染规则（截断/去重/默认回落/头尾标记）只有一份，
      // 放客户端会立刻变成两份实现，两边对不上时用户会以为「保存了但没生效」。
      if (op === 'skill-preview') {
        const draft = body?.mcpSkills;
        if (draft !== undefined && (draft === null || typeof draft !== 'object' || Array.isArray(draft))) {
          return { ok: false, error: 'mcpSkills 应该是「MCP 名 → 一句话」的对象' };
        }
        const db2 = await getSessionConfigDb();
        const { readSessionConfig: read2 } = await import('./src/session-config-db.js');
        const { effective: eff2, sanitize: clean2 } = await import('./src/session-config.js');
        const row2 = read2(db2, sessionId);
        const { patch: cp2 } = clean2(row2.patch);
        const eff2r = eff2(cp2, null, globalForSession(config));
        const merged2 = {
          ...eff2r.values,
          mcpSkills: draft !== undefined ? draft : eff2r.values.mcpSkills,
        };
        const vis2 = mcpVisibleFor(sessionId, merged2);
        return {
          ok: true,
          mcpVisible: vis2,
          mcpLoaded: mcpLoadedFor(sessionId),
          skillPreview: renderSkillGuide({ skills: merged2.mcpSkills ?? {}, visibleMcps: vis2 }) ?? '',
          skillDefaults: Object.fromEntries(vis2.map((sv) => [sv, defaultSkillFor(sv)])),
        };
      }

      if (op === 'save') {
        const db = await getSessionConfigDb();
        const { saveSessionPatch } = await import('./src/session-config-db.js');
        const r = saveSessionPatch(db, sessionId, body?.patch ?? {}, body?.revision ?? 0);
        if (r.errors.length) {
          return { ok: false, error: r.errors.join('；'), errors: r.errors };
        }
        // 写成功 → 刷新缓存（Task 2.2 的关键：不等下次读）
        sessionConfigCache.delete(sessionId);
        debugLevelCache.delete(sessionId);
        // ⚠️ 2026-11-25：必须**主动预热**一次。
        //    llm/stream 的 listener 是同步的、只能读 debugLevelCache；
        //    如果这里不预热，用户刚把 debugLevel 从 off 改成 trace，
        //    下一条消息仍按 off 处理 —— 表现为「设了 trace 却一条记录都没有」。
        void effectiveFor(sessionId).catch(() => {});
        dbOk(sessionId); // 009：写成功 ⇒ db 恢复
        log(
          `[session-config] ${sessionId} 已保存（revision ${r.revision}）` +
            (r.deletions.length ? `，恢复继承 ${r.deletions.length} 项` : '') +
            (r.dropped.length ? `，丢弃 ${r.dropped.length} 个非法字段` : ''),
        );
        return {
          ok: true,
          revision: r.revision,
          ...(r.deletions.length ? { deletions: r.deletions } : {}),
          ...(r.dropped.length ? { dropped: r.dropped } : {}),
        };
      }

      if (op === 'reset') {
        const db = await getSessionConfigDb();
        const { resetSessionConfig } = await import('./src/session-config-db.js');
        const r = resetSessionConfig(db, sessionId, body?.revision);
        sessionConfigCache.delete(sessionId);
        // 恢复继承后 debugLevel 回落到全局（可能从 trace 变回 off）—— 同样要预热
        debugLevelCache.delete(sessionId);
        void effectiveFor(sessionId).catch(() => {});
        dbOk(sessionId); // 009：reset 也是 db 操作成功
        log(`[session-config] ${sessionId} 已恢复继承（${r.deleted ? '删除记录' : '本来就没有'}）`);
        return { ok: true, deleted: r.deleted };
      }

      return { ok: false, error: `未知操作「${op}」（只支持 get / save / reset / schema）` };
    } catch (e) {
      // 冲突单独标出来，UI 要显示「刷新后重试」
      if (e?.code === 'conflict') {
        return { ok: false, code: 'conflict', error: String(e.message ?? e) };
      }
      // DB 类错误翻成人话并标成「可恢复」—— 聊天链路不受影响，
      // 用户需要知道这一点，否则会以为整个插件坏了（002 Task 5.2）
      const { humanizeDbError } = await import('./src/session-config-db.js');
      const h = humanizeDbError(e);
      log(`[session-config] 读写失败（${h.code}，聊天不受影响）：${h.message}`);
      // 009：db 故障要能被看见 —— 全局上报（/health 的 faults）+ 这个会话加 ⚠️
      faults.report('db', h.message, e);
      markSessionFaultById(sessionId, 'db');
      return {
        ok: false,
        code: h.code,
        error: h.message,
        recoverable: h.recoverable,
      };
    }
  };

  // ── 表情维护（007 REQ-10）──────────────────────────────────
  //
  // 三个动作代价差 1000 倍，所以分开：
  //   sync    秒级  拉 QQ 收藏列表，增量增删；不动 note/tags
  //   retag   毫秒级 本地词典从 note 重算 tags；不动 note
  //   redesc  300s+ 视觉模型重算 note；**后台跑**，立刻返回，进度看 status 的 job
  //
  // db 懒打开：没人用表情功能就一个文件都不建。

  let stickerDb = null;

  // 后台「重建描述」任务表（2026-11-27）。
  //
  // 为什么要有它：218 张 × 1.45 秒 ≈ 315 秒（真机实测），同步跑完才返回的话
  // HTTP 客户端 60 秒就断了 —— 用户只看到「失败」，库里其实还在标。
  // 现在改成「立刻登记 + 后台跑 + 轮询 status」，并发保护 / 进度 / 重试都在
  // `src/redesc-job.js` 里（那部分有单元测试，见 test/redesc-job.test.mjs）。
  const stickerJobs = createRedescJobs({ log });

  /**
   * 拿喜恶库（必要时打开）。
   *
   * 原始分数（-1..1）+ 理由存在本地；关注度是算出来再同步给记忆库的。
   * 之所以不只有记忆库：`memory_attention` 只收 0..1，**存不下原始喜恶和理由**。
   */
  let affinityDbCache = null;
  const getAffinityDb = async () => {
    if (affinityDbCache) return affinityDbCache.db;
    const dir = await needProfileDir();
    const { openAffinityDb } = await import('./src/affinity-db.js');
    // ⚠️ `openAffinityDb` 直接返回 DatabaseSync（不像 `openStickerDb` 返回 `{db}`）。
    //    照抄表情库那行 `return cache.db` 会拿到 undefined，然后在 `prepare` 上炸：
    //    `Cannot read properties of undefined (reading 'prepare')`
    //    （2026-12-09 真机踩到，喜恶没存下来但关注度照样同步了 —— 所以只报了一行错）。
    affinityDbCache = openAffinityDb(path.join(dir, 'qq-bridge', 'affinity.db'));
    return affinityDbCache;
  };

  /** 拿表情库（必要时打开） */
  const getStickerDb = async () => {
    if (stickerDb) return stickerDb.db;
    const dir = await needProfileDir();
    const { openStickerDb } = await import('./src/sticker-db.js');
    stickerDb = openStickerDb(path.join(dir, 'qq-bridge', 'sticker.db'));
    return stickerDb.db;
  };

  /**
   * 单账号的表情概览。
   *
   * ⚠️ 2026-11-25 抽出：原来 status 只取 bots[0]，多账号时
   * 用户只能看到第一个账号的表情库，其它账号完全没法管。
   */
  const stickerOverviewFor = async (bot, db) => {
    const { listStickers, noteSourceStats, countStickers } = await import('./src/sticker-db.js');
    const { coverage } = await import('./src/sticker-lexicon.js');
    const acc = String(bot.account.qq);
    const groupId = String(config.sticker?.lexiconGroup ?? 'abstract');
    const rows = listStickers(db, acc);
    return {
      account: acc,
      nickname: String(bot.account.nickname ?? ''),
      connected: Boolean(bot.transport?.connected),
      total: countStickers(db, acc),
      source: noteSourceStats(db, acc),
      coverage: coverage(rows),
      // 后台「重建描述」任务快照（没跑过就是 null）：前端据此显示进度 / 轮询
      job: stickerJobs.view(acc),
      categories: await stickerCategoriesFor(acc, {
        listStickers: async (a) => listStickers(db, a),
        lexiconGroup: groupId,
      }),
    };
  };

  /**
   * 表情库概览（**多账号**：每个账号一份，单个失败不影响其他）。
   *
   * vision / lexiconGroup 是全局的（sticker 是全局配置组），提到顶层；
   * 库数据按账号隔离，放 accounts[]。
   */
  const stickerStatus = async () => {
    const groupId = String(config.sticker?.lexiconGroup ?? 'abstract');
    const { tagsOfGroup } = await import('./src/sticker-lexicon.js');

    // 视觉能力是全局的，先探（UI 据此决定「重建描述」要不要显示）
    let probe = null;
    try {
      const { probeVision } = await import('./src/vision.js');
      probe = await probeVision({ ctx, config });
    } catch (e) {
      probe = { ready: false, code: 'probe-failed', reason: String(e?.message ?? e), target: {} };
    }

    const base = {
      ok: true,
      enabled: config.sticker?.enabled === true,
      lexiconGroup: groupId,
      groupTags: tagsOfGroup(groupId),
      vision: {
        ready: probe?.ready === true,
        code: probe?.code ?? 'probe-failed',
        reason: probe?.reason ?? '',
        model: probe?.target ?? null,
      },
    };

    // 一个账号都没有 —— 仍然返回可用的结构，UI 显示「去配置账号」
    if (bots.length === 0) return { ...base, accounts: [] };

    let db;
    try {
      db = await getStickerDb();
    } catch (e) {
      return { ...base, accounts: [], error: `表情库打不开：${e?.message ?? e}` };
    }

    const accounts = [];
    for (const bot of bots) {
      try {
        accounts.push(await stickerOverviewFor(bot, db));
      } catch (e) {
        // 单个账号读失败（库损坏 / 权限）不该让整页空白
        accounts.push({
          account: String(bot.account.qq),
          nickname: String(bot.account.nickname ?? ''),
          connected: Boolean(bot.transport?.connected),
          error: String(e?.message ?? e),
        });
      }
    }
    return { ...base, accounts };
  };



  /**
   * 哪些账号要处理。
   *
   * - 传了 account → 只处理它（找不到就报错，不静默回落到第一个）
   * - 没传 → **全部账号**（sync/retag 便宜，批量才有用）
   *
   * ⚠️ 2026-11-25 改：原来没传时取 bots[0]，多账号场景下等于
   * 「点同步永远只同步第一个账号，其它账号没人管」。
   *
   * @param {string} qq
   * @param {{requireOne?: boolean}} [opts] requireOne=true 时不允许批量（redesc 太贵）
   * @returns {Array<object>}
   */
  const targetBots = (qq, opts = {}) => {
    const want = String(qq ?? '').trim();
    if (bots.length === 0) {
      throw new Error('还没有配置账号，先去配置页填一个');
    }
    if (want) {
      const bot = bots.find((b) => String(b.account.qq) === want);
      if (!bot) {
        throw new Error(`找不到账号「${want}」（当前有 ${bots.map((b) => b.account.qq).join(', ')}）`);
      }
      return [bot];
    }
    if (opts.requireOne && bots.length > 1) {
      throw new Error('这个动作太贵，必须明确指定一个账号（不能批量跑）');
    }
    return bots;
  };

  /** op=sync：拉 QQ 收藏表情，增量合并（支持批量） */
  const stickerSync = async (qq) => {
    const targets = targetBots(qq);
    const db = await getStickerDb();
    const { fetchStickerList } = await import('./src/sticker-adapter.js');
    const { syncStickers } = await import('./src/sticker-db.js');

    const results = [];
    for (const bot of targets) {
      const acc = String(bot.account.qq);
      try {
        const list = await fetchStickerList(bot.transport, 500);
        const r = syncStickers(db, acc, list.items, { complete: list.complete });
        log(
          `[sticker] ${acc} 同步完成：新增 ${r.added} / 更新 ${r.updated} / 移除 ${r.removed}，共 ${r.total} 张` +
            `（${list.complete ? '完整快照' : '部分结果，未删任何记录'}）`,
        );
        results.push({
          account: acc,
          ok: true,
          ...r,
          complete: list.complete,
          ...(list.complete
            ? {}
            : { warn: '拿到的条数达到上限，本次未删除任何记录（可能还有更多表情没拉到）' }),
        });
      } catch (e) {
        // 一个账号失败不该让其它账号的同步也失败
        log(`[sticker] ${acc} 同步失败：${e?.message ?? e}`);
        results.push({ account: acc, ok: false, error: String(e?.message ?? e) });
      }
    }

    const totals = results.reduce(
      (a, r) => ({
        added: a.added + (r.added ?? 0),
        updated: a.updated + (r.updated ?? 0),
        removed: a.removed + (r.removed ?? 0),
      }),
      { added: 0, updated: 0, removed: 0 },
    );
    // 单账号时把数值平铺到顶层（兼容只关心一个账号的调用方 / 旧 UI）
    const flat = results.length === 1 && results[0].ok ? results[0] : {};
    return { ok: results.every((r) => r.ok), results, totals, ...flat };
  };

  /** op=retag：本地词典重算分类（毫秒级，支持批量） */
  const stickerRetag = async (qq) => {
    const targets = targetBots(qq);
    const db = await getStickerDb();
    const { retagStickers } = await import('./src/sticker-db.js');
    const { deriveTagsFromNote, getLexiconGroup } = await import('./src/sticker-lexicon.js');

    const groupId = String(config.sticker?.lexiconGroup ?? 'abstract');
    const group = getLexiconGroup(groupId);
    const derive = (note) => deriveTagsFromNote(note, group.tags);

    const results = [];
    for (const bot of targets) {
      const acc = String(bot.account.qq);
      try {
        const r = retagStickers(db, acc, derive);
        log(`[sticker] ${acc} 重建分类：${r.total} 张里 ${r.changed} 张有变化（组别 ${group.name}）`);
        results.push({ account: acc, ok: true, ...r });
      } catch (e) {
        log(`[sticker] ${acc} 重建分类失败：${e?.message ?? e}`);
        results.push({ account: acc, ok: false, error: String(e?.message ?? e) });
      }
    }
    const flat = results.length === 1 && results[0].ok ? results[0] : {};
    return {
      ok: results.every((r) => r.ok),
      results,
      lexiconGroup: groupId,
      groupName: group.name,
      ...flat,
    };
  };

  /**
   * op=redesc：**启动后台**重建描述（慢且贵，**必须指定单个账号**）。
   *
   * 为什么必须后台化（2026-11-27 真机实测，不是猜的）：
   *   505456846 待标 218 张，原实现 `for` 循环跑完才返回，实测 **315 秒**；
   *   60 秒超时的 HTTP 客户端在 60.1s 就断了 —— 界面只看到「失败」，
   *   库里其实一直在标（客户端断开后仍标到 218/218）。
   *   所以这里改成：立刻返回 `{ok:true, started:true, job}`，
   *   进度靠 `op:"status"` 的 `accounts[].job` 轮询（redesc-job.js 提供）。
   *
   * 三条硬约束：
   *   ① 同账号不许并发 —— 视觉调用按图计费，双开等于花双倍钱
   *   ② 失败项不写库（note 仍为空）→ 下次一跑就接着标；同一次运行里也会再试一遍
   *   ③ 任务状态只存内存 —— 进程重启丢状态，但库里已标的是真的，重跑接着来
   */
  /**
   * 只读诊断：给一段「群聊语境」，返回场景检索的候选（001 Task 5.3 验证用）。
   *
   * 和真实链路走**同一条**检索：同一个索引缓存、同一批过滤规则
   *（排除 excluded / 无 url / 无描述）。所以这里看到什么，运行时就是什么。
   */
  const stickerProbe = async (qq, query) => {
    const targets = targetBots(qq, { requireOne: true });
    const acc = String(targets[0].account.qq);
    const db = await getStickerDb();
    const { listStickers } = await import('./src/sticker-db.js');
    const { retrieveScenes } = await import('./src/sticker-retrieve.js');
    const { buildQuickSystem } = await import('./src/quick.js');

    const rows = listStickers(db, acc);
    const idx = sceneIndexFor(acc, rows);
    const top = retrieveScenes(idx, query, { topK: 8 });
    const scenes = top.map((x) => ({ note: String(x.row?.note ?? '') }));

    return {
      ok: true,
      account: acc,
      query,
      library: rows.length,
      indexed: idx.count,
      hit: top.length,
      candidates: top.map((x, i) => ({
        no: i + 1,
        score: Number(x.score.toFixed(4)),
        note: String(x.row?.note ?? ''),
        tags: Array.isArray(x.row?.tags) ? x.row.tags : [],
        url: String(x.row?.url ?? ''),
      })),
      // 把「模型这次会看到什么」原样给出来，省得再猜
      systemPreview: buildQuickSystem([], scenes),
    };
  };

  const stickerRedesc = async (qq, { force = false } = {}) => {
    // 这个动作按图计费、一张要 1 秒多 —— 多账号时不允许「不小心批量跑了」
    const targets = targetBots(qq, { requireOne: true });
    const acc = String(targets[0].account.qq);

    // ① 并发保护放最前面：上一轮还在跑就立刻拒掉，连探测都省下来
    const running = stickerJobs.view(acc);
    if (running && running.state === JOB_RUNNING) {
      return {
        ok: false,
        started: false,
        busy: true,
        account: acc,
        job: running,
        error: `${acc} 已经在后台重建描述（${running.processed}/${running.total}），等它跑完再来`,
      };
    }

    const db = await getStickerDb();
    const { probeVision } = await import('./src/vision.js');
    const { stickersRedescribable } = await import('./src/sticker-db.js');

    // ② 探测：模型能看图 + attachments 可用（缺一不可）
    const probe = await probeVision({ ctx, config, force });
    if (!probe.ready) {
      return { ok: false, account: acc, code: probe.code, error: probe.reason, probe };
    }

    // ③ 一张可处理的都没有（例如空库）就别开任务，否则用户看到「跑完了 0 张」会以为坏了
    //    ⚠️ 注意：已经全标过的库**不会**走到这里 —— `stickersRedescribable` 只排除 manual，
    //    auto 的都会被重标，所以「再点一次」= 再花一遍视觉调用（2026-11-27 实测 218 次）。
    //    要「只补空」得加 onlyEmpty 选项，这是产品决定，没擅自改。
    const pending = stickersRedescribable(db, acc).length;
    if (pending === 0) {
      return {
        ok: true,
        started: false,
        account: acc,
        pending: 0,
        message: '这个账号没有待标注的表情（都已经标过了）',
        job: stickerJobs.view(acc),
      };
    }

    // ④ 登记任务（同账号并发会在这里被挡住 —— 前面那次 view 只是快速失败）
    const begun = stickerJobs.start(acc, {
      total: pending,
      model: `${probe.target.provider} / ${probe.target.model}`,
    });
    if (!begun.ok) return { ...begun, account: acc };

    // ⑤ 后台跑：**故意不 await**，立刻把响应还给用户
    const task = async () => {
      const { redecorateStickers } = await import('./src/sticker-describe.js');
      const { makeDownloader, makeImageSaver, makeDescriber } = await import('./src/sticker-adapter.js');
      const { deriveTagsFromNote, getLexiconGroup } = await import('./src/sticker-lexicon.js');

      const attachments = ctx.get('attachments');
      const llm = ctx.get('llm');
      const groupId = String(config.sticker?.lexiconGroup ?? 'abstract');
      const group = getLexiconGroup(groupId);

      return redecorateStickers({
        db,
        account: acc,
        deps: {
          download: makeDownloader({}),
          saveImage: makeImageSaver(attachments),
          describe: makeDescriber({
            llm,
            provider: probe.target.provider,
            model: probe.target.model,
          }),
          deriveTagsFromNote: (note) => deriveTagsFromNote(note, group.tags),
        },
        // 网络抖一下不该让那张永远没描述：同一次运行里再试一遍
        maxRetries: 1,
        onItem: (x) => stickerJobs.record(acc, x),
        onProgress: (done, total) => {
          if (done === 1 || done === total || done % 20 === 0) {
            log(`[sticker] ${acc} 重建描述 ${done}/${total}…`);
          }
        },
      });
    };

    // 任务失败不能变成 unhandled rejection（那会把整个插件进程吓一跳）
    void task()
      .then((r) => {
        stickerJobs.finish(acc, r);
        if (r.failed > 0) {
          const sample = (r.errors ?? [])
            .slice(0, 3)
            .map((e) => `${e.id}：${e.reason}`)
            .join('；');
          log(`[sticker] ${acc} 重建描述有 ${r.failed} 张失败：${sample}`);
        }
      })
      .catch((e) => {
        stickerJobs.fail(acc, e);
        log(`[sticker] ${acc} 重建描述整批失败：${e?.message ?? e}`);
      });

    return {
      ok: true,
      started: true,
      account: acc,
      pending,
      model: `${probe.target.provider} / ${probe.target.model}`,
      job: stickerJobs.view(acc),
    };
  };

  // ── 重启桥接（007 REQ-8 / Task 4.1）──────────────────────
  //
  // 为什么需要它：改完「要重启才生效」的配置（端口、token、server 段）后，
  // 用户不该为了重连 SnowLuma 而重启整个 DSH —— 那会踢掉他正在用的页面、
  // 丢掉所有会话。这里只断开并重建 WS 连接。
  //
  // ⚠️ 不碰 DSH 进程、不重建 agent、不动 SQLite。

  let restarting = false;

  /**
   * 断开并重建所有账号的 SnowLuma 连接。
   *
   * @param {{account?: string}} [opts] 只重启某个账号；不传 = 全部
   * @returns {Promise<{ok: boolean, results: Array, ms: number}>}
   */
  /**
   * 把 settings 里**最新的**账号配置同步到运行中的 bot。
   *
   * ## 为什么需要（2026-12-09 主人报的）
   *
   * 「我现在更新了接管的群号，点了重启桥接，没生效」
   *
   * 原因：`bots[].account` 是插件启动时从 config 拷的**快照**，
   * 而 `restartBridges` 只是断线重连，**从不重读配置**。
   * 于是改了群号必须重启整个 DSH —— 这对「点一下重启桥接」的预期来说是错的。
   *
   * ## 同步哪些字段
   *
   * 只同步「每条消息现读」的：`groups` / `privateAllow` / `dryRun` /
   * `sessionPrefix` / `nickname` / `personaCard` / `personaCards`。
   *
   * ⚠️ 连接参数（`wsUrl` / `httpUrl` / token）**不同步** ——
   *   它们被 `SnowLumaTransport` 构造时固化了，改了必须重建 transport，
   *   也就是重启 DSH。这种情况如实返回 `needFullRestart`，不假装已生效。
   *
   * @param {Array} targets
   */
  const applyFreshAccountConfig = async (targets) => {
    const settings = ctx.get('settings');
    if (!settings) return { ok: false, reason: 'settings 服务未就绪' };

    let fresh = null;
    try {
      fresh = findSettingsEntry(settings)?.value ?? null;
    } catch (e) {
      return { ok: false, reason: `读配置失败：${String(e?.message ?? e).slice(0, 80)}` };
    }
    if (!fresh || !Array.isArray(fresh.accounts)) {
      return { ok: false, reason: '配置里没有 accounts' };
    }

    const applied = [];
    const needFullRestart = [];

    for (const bot of targets) {
      const qq = String(bot.account.qq);
      const src = fresh.accounts.find((a) => String(a?.qq ?? '') === qq);
      if (!src) continue; // 配置里已经删掉这个账号 —— 交给上层提示重启

      // 连接参数变了 ⇒ 只能重启 DSH（transport 内部已固化）
      const connChanged =
        String(src.wsUrl ?? '') !== String(bot.account.wsUrl ?? '') ||
        String(src.httpUrl ?? '') !== String(bot.account.httpUrl ?? '');
      if (connChanged) {
        needFullRestart.push({ account: qq, fields: ['wsUrl', 'httpUrl'], why: '连接地址改了' });
      }

      const beforeGroups = [...(bot.account.groups ?? [])].map(String);
      const beforeDry = bot.account.dryRun === true;

      bot.account.groups = Array.isArray(src.groups) ? src.groups.map(String) : [];
      bot.account.privateAllow = Array.isArray(src.privateAllow)
        ? src.privateAllow.map(String)
        : [];
      bot.account.dryRun = src.dryRun === true;
      if (src.sessionPrefix !== undefined) {
        bot.account.sessionPrefix = String(src.sessionPrefix || 'qqb-');
      }
      if (src.nickname !== undefined) bot.account.nickname = String(src.nickname || '');
      if (src.personaCard !== undefined) bot.account.personaCard = String(src.personaCard || '');
      if (Array.isArray(src.personaCards)) {
        bot.account.personaCards = src.personaCards.map(String);
      }
      // 长期记忆工具（2026-12-15）：账号级两栏，也要跟着最新配置走
      if (src.memoryToolKind !== undefined) {
        bot.account.memoryToolKind = String(src.memoryToolKind || '');
      }
      if (src.memoryToolName !== undefined) {
        bot.account.memoryToolName = String(src.memoryToolName || '');
      }

      // ⚠️ transport 的演练闸门是**构造时固化**的（`this.dryRun`），
      //    光改 account.dryRun 会让「界面显示真发、实际还被挡」。必须一起同步。
      bot.transport.dryRun = bot.account.dryRun === true;

      const groupsChanged =
        beforeGroups.length !== bot.account.groups.length ||
        beforeGroups.some((g, i) => g !== bot.account.groups[i]);
      if (groupsChanged) {
        log(
          `[restart] ${qq} 群白名单已更新：${JSON.stringify(beforeGroups)} → ` +
            `${JSON.stringify(bot.account.groups)}`,
        );
      }
      if (beforeDry !== bot.account.dryRun) {
        log(`[restart] ${qq} 演练模式：${beforeDry} → ${bot.account.dryRun}`);
      }

      applied.push({
        account: qq,
        groups: bot.account.groups,
        dryRun: bot.account.dryRun,
        groupsChanged,
      });
    }

    // 配置里有、但运行中没有的账号 ⇒ 需要重启 DSH 才能建出来
    const runningQq = new Set(bots.map((b) => String(b.account.qq)));
    for (const a of fresh.accounts) {
      const q = String(a?.qq ?? '').trim();
      if (q && !runningQq.has(q)) {
        needFullRestart.push({ account: q, fields: ['新增账号'], why: '运行中还没有这个账号' });
      }
    }

    return { ok: true, applied, needFullRestart };
  };

  /**
   * 观察模式：把攒的消息打包，判一次「有没有值得记的」，需要就写记忆库。
   *
   * ## 需求（2026-12-09 主人）
   *
   * 「只看消息不回复，看完的消息自己决定要不要存进记忆库」
   * 拍板：半小时一次、打包看、纯静默、写当前库。
   *
   * ## 为什么「自己决定」要交给模型
   *
   * 群聊里 99% 是寒暄和情绪，写进记忆库就是污染。判断「哪句是长期事实」
   * 需要语义理解，规则写不出来 —— 所以让模型挑，代码只负责**兜住成本**
   * （攒批）和**兜住质量**（解析时默认不记、太短的丢掉）。
   *
   * ⚠️ 永不抛错：观察是旁路，失败只记日志。
   *
   * @param {string} key
   * @param {object} st
   * @param {object} values  会话生效配置
   */
  /**
   * 反思：给相关的人打喜恶分 +（可选）改自己的人设。
   *
   * ## 需求（2026-12-09 主人）
   *
   * 「给一个 ai 能否修改自己人设卡的口子，然后给一个给 ai 对用户/事件打喜恶的口子」
   * 拍板：后台定期反思；人设「要不要人确认」是配置项；改完通知紧急联系人并带 diff。
   *
   * ## 三件事
   *
   * ① 喜恶存本地（`affinity.db`）—— 记忆库的 attention 只收 0..1，存不下 -1..1 和理由
   * ② 关注度 = abs(喜恶+0.25)/1.25，按配置同步给记忆库的 `memory_attention`
   * ③ 人设：`personaAutoApply` 为真就直接写卡；为假只写 `.draft` 草稿。
   *    两种情况都给紧急联系人发一条带 diff 的消息。
   *
   * ⚠️ 永不抛错：反思是旁路，失败只记日志。
   */
  async function flushReflect(bot, key, st, values) {
    const buf = Array.isArray(st.reflectBuf) ? st.reflectBuf : [];
    if (!buf.length) return;

    const digest = buildObserveDigest(buf, { maxChars: 6000 });
    const count = buf.length;
    st.reflectBuf = [];
    st.lastReflectAt = Date.now();
    if (!digest.trim()) return;

    const account = bot.account;
    const qq = String(account.qq);

    try {
      const llm = ctx.get('llm');
      if (!llm || typeof llm.stream !== 'function') {
        log(`[${key}] 反思：llm 不可用，这批 ${count} 条丢弃`);
        return;
      }

      // 当前人设一起给它 —— 否则它没法判断「要不要改」
      let currentPersona = '';
      try {
        const { personaTextFor } = await import('./src/persona.js');
        const { DEFAULT_PERSONA } = await import('./src/persona.js');
        const r = await personaTextFor(account, config, DEFAULT_PERSONA, { ctx, log });
        currentPersona = String(r?.text ?? '');
      } catch (e) {
        log(`[${key}] 反思：读当前人设失败（按空处理）：${String(e?.message ?? e).slice(0, 80)}`);
      }

      const userText =
        (currentPersona ? `【当前人设】\n${currentPersona.slice(0, 2000)}\n\n` : '') +
        `【这段时间的群聊】\n${digest}`;

      const out = await collectOnce({
        stream: (o) => llm.stream(o),
        provider: config.llm?.provider || undefined,
        model: config.llm?.model || undefined,
        system: REFLECT_SYSTEM,
        userText,
        maxTokens: 900,
        timeoutMs: 20000,
      });

      if (out.error) {
        log(`[${key}] 反思失败（${count} 条丢弃）：${out.error}`);
        return;
      }

      const parsed = parseReflect(out.text, { maxItems: REFLECT_MAX_ITEMS });
      log(
        `[${key}] 反思（${count} 条，${out.ms}ms）→ 喜恶 ${parsed.ratings.length} 人` +
          `${parsed.persona ? '，建议改人设' : `，人设不动（${parsed.why}）`}`,
      );

      // ── ① 喜恶落库 + 同步关注度 ──
      if (parsed.ratings.length) {
        const db = await getAffinityDb();
        const { upsertAffinity } = await import('./src/affinity-db.js');

        // 关注度工具：优先真实工具名，退回按配置推导（会话可能是提前建的，没跑过 turn）
        let attnTools = (lastKnownToolNames ?? []).filter((n) =>
          /^mcp__[A-Za-z0-9_-]+__memory_attention$/.test(String(n)),
        );
        if (!attnTools.length) {
          const servers = mcpServersOf(config.tools?.enabled ? config.tools.allow ?? [] : []);
          attnTools = servers.map((s) => `mcp__${s}__memory_attention`);
        }

        for (const r of parsed.ratings) {
          try {
            upsertAffinity(db, qq, r.name, r.score, r.note);
          } catch (e) {
            log(`[${key}] 反思：存喜恶失败（${r.name}）：${String(e?.message ?? e).slice(0, 60)}`);
          }

          const attn = attentionFromScore(r.score);
          log(`[${key}] 反思：${r.name} 喜恶 ${r.score} ⇒ 关注度 ${attn}` + (r.note ? `（${r.note}）` : ''));

          if (values?.reflectSyncAttention === false) continue;
          if (!attnTools.length) continue;
          try {
            await ctx.tools.execute({
              name: attnTools[0],
              arguments: {
                name: r.name,
                attention: attn,
                // 记忆库要求写依据 —— 把模型给的理由带上，别编
                note: `反思：喜恶 ${r.score}${r.note ? `，${r.note}` : ''}`,
              },
            });
          } catch (e) {
            log(`[${key}] 反思：同步关注度失败（${r.name}）：${String(e?.message ?? e).slice(0, 80)}`);
          }
        }
      }

      // ── ② 人设自改 ──
      if (parsed.persona) {
        await applyPersonaSelfEdit(bot, key, currentPersona, parsed.persona, values);
      }
    } catch (e) {
      log(`[${key}] 反思异常（已忽略）：${String(e?.message ?? e).slice(0, 120)}`);
    }
  }

  /**
   * 人设自改：按 `personaAutoApply` 直接写卡，或只写草稿；两种情况都通知紧急联系人。
   *
   * ⚠️ 主人明确说过**不用备份**，但要求：改完发紧急联系人、说明 diff。
   *    （所以这里不做 .bak，只靠 diff 留在消息里 + 日志里可追溯。）
   */
  async function applyPersonaSelfEdit(bot, key, before, after, values) {
    const account = bot.account;
    const qq = String(account.qq);
    const auto = values?.personaAutoApply === true;

    const cardName = String(
      account.personaCard || config.persona?.defaultName || 'self',
    ).trim();
    const diff = personaDiff(before, after, { maxLines: 30 });

    try {
      const { resolveProfileDir, writeCard } = await import('./src/persona-cards.js');
      const profileDir = await resolveProfileDir({ ctx });
      const writeName = auto ? cardName : `${cardName}.draft`;
      await writeCard(profileDir, writeName, after, { overwrite: true });
      log(
        `[${key}] 人设自改：${auto ? '已生效' : '只写草稿'} → personas/${writeName}.md` +
          (account.personaCard ? '' : `（注意：账号没指定人设卡，默认用「${cardName}」）`),
      );
    } catch (e) {
      log(`[${key}] 人设自改写文件失败：${String(e?.message ?? e).slice(0, 100)}`);
      return;
    }

    // 通知紧急联系人（带 diff）
    const contact = String(config.emergency?.contactQQ ?? '').trim();
    if (!contact) {
      log(`[${key}] 人设自改：没配紧急联系人，跳过通知`);
      return;
    }
    const t =
      `[${qq}] 我改了人设（${auto ? '已自动生效' : '草稿，等你确认'}）\n` +
      `卡名：${cardName}\n\n${diff}`;
    try {
      const tr = bots.find((b) => String(b.account.qq) === qq)?.transport ?? null;
      if (tr && typeof tr.sendText === 'function') {
        await tr.sendText('private', contact, t.slice(0, 1500));
        log(`[${key}] 人设自改：已通知紧急联系人 ${contact}`);
      }
    } catch (e) {
      log(`[${key}] 人设自改：通知紧急联系人失败：${String(e?.message ?? e).slice(0, 100)}`);
    }
  }

  /** 反思：收一条消息进缓冲，并按需挂定时器（和观察同构） */
  function reflectPush(bot, key, st, msg, values) {
    st.reflectBuf.push({
      name: msg.senderName || msg.senderId,
      id: msg.senderId,
      text: msg.text,
    });
    const cap = Math.max(10, Number(values?.reflectMaxMessages) || REFLECT_MAX_MESSAGES);
    if (st.reflectBuf.length > cap) {
      st.reflectBuf.splice(0, st.reflectBuf.length - cap);
    }

    const everyMs = Math.max(300000, Number(values?.reflectEveryMs) || REFLECT_EVERY_MS);
    // 起钟：否则 first push 时 now-0 极大 ⇒ 立刻反思（观察模式踩过同一个坑）
    if (!st.lastReflectAt) st.lastReflectAt = Date.now();

    // 攒的时候打一条（否则外面看起来像「开了反思但什么都没发生」）
    const leftMs = Math.max(0, everyMs - (Date.now() - st.lastReflectAt));
    const leftText =
      leftMs >= 60000 ? `${Math.ceil(leftMs / 60000)} 分钟` : `${Math.ceil(leftMs / 1000)} 秒`;
    log(`[${key}] 反思中：已攒 ${st.reflectBuf.length}/${cap} 条，约 ${leftText}后反思`);

    const gate = shouldReflect({
      now: Date.now(),
      lastAt: st.lastReflectAt,
      pendingCount: st.reflectBuf.length,
      everyMs,
      maxMessages: cap,
    });

    if (gate.flush) {
      void flushReflect(bot, key, st, values);
      return;
    }

    if (reflectTimers.has(key)) return;
    const remain = Math.max(0, everyMs - (Date.now() - st.lastReflectAt));
    const timer = setTimeout(() => {
      reflectTimers.delete(key);
      if (!st.reflectBuf.length) return;
      void flushReflect(bot, key, st, values);
    }, remain + 200);
    if (typeof timer.unref === 'function') timer.unref();
    reflectTimers.set(key, timer);
  }

  async function flushObserve(key, st, values) {
    const buf = Array.isArray(st.observeBuf) ? st.observeBuf : [];
    if (!buf.length) return;

    const digest = buildObserveDigest(buf, { maxChars: 6000 });
    const count = buf.length;
    // 先清空再判 —— 判断期间新来的消息进**新一轮**缓冲，不丢也不混
    st.observeBuf = [];
    st.lastObserveFlushAt = Date.now();

    if (!digest.trim()) return;

    try {
      const llm = ctx.get('llm');
      if (!llm || typeof llm.stream !== 'function') {
        log(`[${key}] 观察：llm 服务不可用，这批 ${count} 条丢弃`);
        return;
      }

      const out = await collectOnce({
        stream: (o) => llm.stream(o),
        provider: config.llm?.provider || undefined,
        model: config.llm?.model || undefined,
        system: OBSERVE_SYSTEM,
        userText: digest,
        // 最多 5 条、每条 40 字 —— 给它 400 token 足够，超了就是跑偏
        maxTokens: 400,
        timeoutMs: 15000,
      });

      if (out.error) {
        log(`[${key}] 观察判断失败（${count} 条丢弃，不影响聊天）：${out.error}`);
        return;
      }

      const items = parseObserveItems(out.text, { maxItems: OBSERVE_MAX_ITEMS });
      if (!items.length) {
        log(`[${key}] 观察打包（${count} 条，${out.ms}ms）→ 没有值得记的`);
        return;
      }

      log(`[${key}] 观察打包（${count} 条，${out.ms}ms）→ 值得记 ${items.length} 条：${items.join(' / ')}`);

      // 关掉「只判不写」时，到这儿就停（日志里已经能看到内容）
      if (values?.observeStoreMemory === false) {
        log(`[${key}] 观察：写了「只判不写」，不落库`);
        return;
      }

      // 找写记忆的工具：优先用 agent 报过的真实名字，退回按 server 名推
      // ⚠️ 观察模式**从不创建 agent**，所以 `lastKnownToolNames` 可能一直是空的。
      //    这时按配置里声明的 MCP server 名推导：`amarantine` ⇒
      //    `mcp__amarantine__memory_remember`。
      //    推错了也无妨 —— execute 会报「unknown tool」，日志里看得见，不会假装成功。
      let writeTools = pickMemoryWriteTools(lastKnownToolNames);
      if (!writeTools.length) {
        const servers = mcpServersOf(config.tools?.enabled ? config.tools.allow ?? [] : []);
        writeTools = servers.map((s) => `mcp__${s}__memory_remember`);
        if (writeTools.length) {
          log(`[${key}] 观察：按配置推导记忆写入工具 ${writeTools.join(', ')}`);
        }
      }
      if (!writeTools.length) {
        log(
          `[${key}] 观察：没有任何记忆写入工具（tools.enabled 关了？），` +
            `这批 ${items.length} 条只记日志、不落库`,
        );
        return;
      }

      const tool = writeTools[0];
      let okCount = 0;
      for (const summary of items) {
        try {
          await ctx.tools.execute({
            name: tool,
            arguments: { summary, context: 'QQ 群聊观察' },
          });
          okCount += 1;
        } catch (e) {
          log(`[${key}] 观察：写记忆失败（「${summary.slice(0, 20)}」）：${String(e?.message ?? e).slice(0, 80)}`);
        }
      }
      log(`[${key}] 观察：写入记忆库 ${okCount}/${items.length} 条`);
    } catch (e) {
      // 观察是旁路，绝不能影响聊天
      log(`[${key}] 观察打包异常（已忽略）：${String(e?.message ?? e).slice(0, 100)}`);
    }
  }

  /**
   * 观察模式：收一条消息进缓冲，并按需挂定时器。
   *
   * 定时器是必须的：批量条件只在「下一条消息进来」时才检查，
   * 群里安静下来就永远到不了半小时那个点（和关注期同一个坑）。
   */
  function observePush(key, st, msg, values) {
    st.observeBuf.push({
      name: msg.senderName || msg.senderId,
      id: msg.senderId,
      text: msg.text,
    });
    // 缓冲上限：只留最近 N 条，别让半小时的群聊撑爆内存/输入
    const cap = Math.max(10, Number(values?.observeMaxMessages) || OBSERVE_MAX_MESSAGES);
    if (st.observeBuf.length > cap) {
      st.observeBuf.splice(0, st.observeBuf.length - cap);
    }

    const everyMs = Math.max(60000, Number(values?.observeEveryMs) || OBSERVE_EVERY_MS);

    // ⚠️ 2026-12-09 真 bug：`lastObserveFlushAt` 初值是 0，于是 `now - 0` 极大，
    //    **第一条消息就立刻触发打包**（本该等半小时）—— 实测 1649ms 就判了一次。
    //    先起钟：第一条消息只是开始计时，不是立刻判。
    // ⚠️ 必须放在下面那条日志**之前** —— 否则第一条消息会算出「约 0 分钟」。
    if (!st.lastObserveFlushAt) st.lastObserveFlushAt = Date.now();

    // 攒的时候打一条（否则「观察模式」在外面看起来像「收到消息但什么都没做」）
    const n = st.observeBuf.length;
    const leftMs = Math.max(0, everyMs - (Date.now() - st.lastObserveFlushAt));
    const leftText =
      leftMs >= 60000 ? `${Math.ceil(leftMs / 60000)} 分钟` : `${Math.ceil(leftMs / 1000)} 秒`;
    log(`[${key}] 观察中（只看不回）：已攒 ${n}/${cap} 条，约 ${leftText}后打包判断`);

    const gate = shouldFlushObserve({
      now: Date.now(),
      lastFlushAt: st.lastObserveFlushAt,
      pendingCount: st.observeBuf.length,
      everyMs,
      maxMessages: cap,
    });

    if (gate.flush) {
      void flushObserve(key, st, values);
      return;
    }

    // 没到点 ⇒ 挂个定时器，到点自己醒（不依赖下一条消息）
    if (observeTimers.has(key)) return;
    const remain = Math.max(0, everyMs - (Date.now() - st.lastObserveFlushAt));
    const timer = setTimeout(() => {
      observeTimers.delete(key);
      if (!st.observeBuf.length) return;
      void flushObserve(key, st, values);
    }, remain + 200);
    if (typeof timer.unref === 'function') timer.unref();
    observeTimers.set(key, timer);
  }

  /** 我们自己启动的 SnowLuma 进程（跨调用记住，供「停止」用） */
  const launchedSnowLuma = { pid: 0, at: 0, logFile: '' };

  /**
   * SnowLuma 的启停动作（2026-12-10 主人要求）。
   *
   * ## 需求
   *
   * 「我有点难受能不能直接在插件里面拉起 snowluma，
   *   不用我主动开一个 terminal 来开」
   *
   * ## 三条硬规矩
   *
   * ① **只启动配置里指定的那个目录**，不接受任意命令（这是注入面）
   * ② **只停止自己启动的那个 PID**。用户在别处开的实例不碰 ——
   *    那可能是他用 WebUI 精细调过的，杀了会丢状态
   * ③ 端口已经在监听 ⇒ 直接说「已在运行」，不重复启动（会抢端口）
   *
   * @param {{op?: string}} body
   */
  const snowlumaAction = async (body = {}) => {
    const op = String(body?.op ?? 'status').trim();

    // ⚠️ `config` 是 `apply(ctx, rawConfig)` 传进来的**启动快照** ——
    //    刚在配置页填完路径、不重启就读不到。所以这里优先读**实时值**。
    const settings = ctx.get('settings');
    let live = config.snowluma ?? {};
    try {
      const v = settings ? findSettingsEntry(settings)?.value : null;
      if (v && typeof v === 'object' && v.snowluma && typeof v.snowluma === 'object') {
        live = v.snowluma;
      }
    } catch {
      /* 读不到就用快照 */
    }
    const cfg = live;
    const dir = String(cfg.path ?? '').trim();

    // 端口是「有没有在跑」的客观依据（比我们自己的 PID 记录更可靠 ——
    // 用户可能在我们启动之外也开了一个）
    const httpUp = await isPortListening(3000);
    const wsUp = await isPortListening(3001);
    const ours = launchedSnowLuma.pid > 0 && isAlive(launchedSnowLuma.pid);

    // WebUI 端口：默认 5099，被占就顺延（实测会退到 5100）。
    // 前端拿它拼「打开控制台」的地址 —— 写死 5099 在被占时打不开。
    let webuiPort = 0;
    for (const p of [5099, 5100, 5101, 5102, 5103]) {
      if (await isPortListening(p)) {
        webuiPort = p;
        break;
      }
    }

    // ⚠️ 「在跑」不能只看端口：端口没开（QQ 还没登录）时，
    //    进程其实已经在跑。只看端口会让「再点一次启动」反复拉起新进程、抢端口。
    //    （2026-12-10 实测踩到：连点两次 → 两个 SnowLuma 抢 5099。）
    const running = httpUp || wsUp || ours;

    const checked = checkInstallDir(dir);

    if (op === 'status') {
      return {
        ok: true,
        configured: checked.ok,
        dir,
        reason: checked.ok ? '' : checked.reason,
        running,
        // 三个端口分开报 —— 拿来排障最直观（HTTP 起了 WS 没起 ≠ 同一个毛病）
        httpUp,
        wsUp,
        // WebUI 端口（0 = 没探测到）。前端拼「打开控制台」用。
        webuiPort,
        // 是不是我们拉起的（决定「停止」按钮能不能用）
        launchedByUs: ours,
        pid: ours ? launchedSnowLuma.pid : 0,
        logFile: launchedSnowLuma.logFile,
      };
    }

    if (op === 'start') {
      if (!checked.ok) return { ok: false, error: checked.reason };
      if (running) {
        return {
          ok: true,
          already: true,
          pid: ours ? launchedSnowLuma.pid : 0,
          note: ours
            ? httpUp || wsUp
              ? 'SnowLuma 已经在本插件启动下跑着了，没重复启动'
              : '进程已经在跑（本插件启动的），但端口没开 —— 去 WebUI 确认 QQ 是否登录'
            : 'SnowLuma 已经在这个端口上跑着了（不是本插件启动的），没重复启动',
          httpUp,
          wsUp,
        };
      }

      const logFile = path.join(await needProfileDir(), 'qq-bridge', 'snowluma.log');
      const r = await startSnowLuma({
        dir,
        nodeBin: String(cfg.nodeBin ?? '').trim() || undefined,
        logFile,
        log,
      });
      if (!r.ok) return { ok: false, error: r.error };

      launchedSnowLuma.pid = Number(r.pid) || 0;
      launchedSnowLuma.at = Date.now();
      launchedSnowLuma.logFile = logFile;

      // 等它把端口起来（最多 20 秒）—— 不 await 的话前端会看到「启动成功但没连上」
      let upHttp = false;
      let upWs = false;
      for (let i = 0; i < 20; i += 1) {
        await new Promise((res) => {
          const t = setTimeout(res, 1000);
          if (typeof t.unref === 'function') t.unref();
        });
        upHttp = await isPortListening(3000);
        upWs = await isPortListening(3001);
        if (upHttp || upWs) break;
      }

      // 启动后再探一次 WebUI 端口（它比 OneBot 端口先起来）
      let upWebui = 0;
      for (const p of [5099, 5100, 5101, 5102, 5103]) {
        if (await isPortListening(p)) {
          upWebui = p;
          break;
        }
      }

      return {
        ok: true,
        pid: launchedSnowLuma.pid,
        logFile,
        httpUp: upHttp,
        wsUp: upWs,
        webuiPort: upWebui,
        // 端口通了不代表账号登录了 —— 这点必须说清楚，
        // 否则用户会以为「启动成功」就该能收到消息
        note:
          upHttp || upWs
            ? '已启动，端口已通。如果还是收不到消息，去 SnowLuma 的 WebUI 确认 QQ 已登录。'
            : '进程起来了但端口没开 —— 多半是 QQ 没登录。打开 SnowLuma 的 WebUI 登录一下。',
      };
    }

    if (op === 'stop') {
      if (!ours) {
        return {
          ok: false,
          error: running
            ? '这个 SnowLuma 不是本插件启动的，不去动它（怕杀掉你用 WebUI 调好的实例）'
            : '本插件没有记录到在跑的 SnowLuma',
        };
      }
      const r = stopByPid(launchedSnowLuma.pid);
      if (r.ok) {
        log(`[snowluma] 已停止 pid=${launchedSnowLuma.pid}`);
        launchedSnowLuma.pid = 0;
      }
      return r.ok ? { ok: true } : { ok: false, error: r.error };
    }

    return { ok: false, error: `未知操作「${op}」（支持 status / start / stop）` };
  };

  /**
   * 给「已配置但还没有会话」的群 / 私聊**立刻建出会话**。
   *
   * ## 为什么需要（2026-12-09 主人的设计判断）
   *
   * 原话：「一旦群/账号被加入了，就应该立即生成一个会话，
   *        因为没有会话没法配置该群的配置」
   *
   * 会话级配置（观察模式、poke、记忆开关…）都存在**会话**上，
   * 而会话是「第一条消息来了才懒创建」的。
   * ⇒ 刚加进接管列表的群，在侧栏里根本不存在 ⇒ 配置页找不到它 ⇒ 没法开观察模式。
   * 这是个死循环：要配置得先有会话，要有会话得先有人说话。
   *
   * 所以：配置里出现的每个群 / 私聊，都主动把会话建出来（不跑 turn，不花 token）。
   *
   * ## 顺带解决另一个问题
   *
   * `lastKnownToolNames` 只在 `agent/created` 时才有值。
   * 观察模式从不跑 turn，之前就拿不到记忆写入的工具名 ——
   * 现在会话提前建好，工具名也就有了。
   *
   * @param {string} reason  日志里说明触发原因（启动 / 配置变更）
   * @returns {Promise<{created: string[], existed: string[], failed: Array}>}
   */
  async function materializeSessions(reason) {
    const created = [];
    const existed = [];
    const failed = [];

    for (const bot of bots) {
      const qq = String(bot.account?.qq ?? '');
      if (!qq) continue;
      const prefix = bot.account.sessionPrefix || 'qqb-';

      const groups = (Array.isArray(bot.account.groups) ? bot.account.groups : [])
        .map(String)
        .filter(Boolean);
      const privates = (Array.isArray(bot.account.privateAllow) ? bot.account.privateAllow : [])
        .map(String)
        .filter(Boolean);

      const keys = [
        ...groups.map((g) => `${qq}:group:${g}`),
        ...privates.map((p) => `${qq}:private:${p}`),
      ];

      // ⚠️ 先把 workspace 解析出来再建会话，否则会话会落到 `_no-cwd` 分组里
      //    （侧栏看不到它，等于还是配不了）。
      //    启动早期 `workspaceRegistry` 可能还没就绪 —— 它不缓存失败，多试几次就好。
      for (let i = 0; i < 8; i += 1) {
        let ws = null;
        try {
          ws = await getAccountWorkspace(bot);
        } catch {
          /* 拿不到继续重试 */
        }
        if (ws) break;
        if (i === 7) log(`[materialize] ${qq} workspace 一直没就绪，会话会落到「未分组」`);
        await new Promise((r) => {
          const t = setTimeout(r, 500);
          if (typeof t.unref === 'function') t.unref();
        });
      }

      for (const key of keys) {
        const sessionId = encodeSessionId(key, prefix);
        // 已经有活 agent ⇒ 跳过（不要重复 create）
        try {
          if (ctx.agents.get(sessionId)) {
            existed.push(sessionId);
            continue;
          }
        } catch {
          /* get 拿不到就当没有 */
        }

        // ⚠️ 启动时机：`ctx.inject(['agents'])` 只保证 agents 服务在，
        //    不代表 **agent-loop 插件**已经注册了工厂。
        //    真机：前两个群报 `no agent factory registered (load an agent-loop plugin)`，
        //    后面几个又好了 —— 典型的「跑得太早」。
        //    只对这一种错误重试；其它（比如会话被 GUI 占着）重试也没用。
        let lastErr = null;
        for (let attempt = 0; attempt < 4; attempt += 1) {
          try {
            await getOrCreateAgent(bot, key);
            lastErr = null;
            created.push(sessionId);
            break;
          } catch (e) {
            lastErr = e;
            const msg = String(e?.message ?? e);
            if (!/no agent factory/i.test(msg)) break;
            await new Promise((r) => {
              const t = setTimeout(r, 1200 * (attempt + 1));
              if (typeof t.unref === 'function') t.unref();
            });
          }
        }
        if (lastErr) {
          // 单个失败不能拖累其它群（典型：那个会话正被 GUI 占着）
          failed.push({ sessionId, error: String(lastErr?.message ?? lastErr).slice(0, 120) });
        }
      }
    }

    const total = created.length + existed.length + failed.length;
    if (total > 0) {
      log(
        `[materialize] ${reason}：共 ${total} 个会话（新建 ${created.length}，已有 ${existed.length}` +
          `${failed.length ? `，失败 ${failed.length}` : ''}）`,
      );
    }
    for (const f of failed) {
      log(`[materialize] ⚠️ ${f.sessionId} 建会话失败：${f.error}`);
    }
    // 上一进程残留的 ⚠️ 前缀顺手摘掉（当前进程里没登记过故障）
    clearStaleTitleWarnings([...created, ...existed]);
    return { created, existed, failed };
  }

  const restartBridges = async (opts = {}) => {
    // 防连点：前端也会 disable，但后端这一层是硬保证
    if (restarting) {
      return { ok: false, error: '正在重启中，稍等', busy: true, results: [] };
    }
    const targets = (() => {
      const want = String(opts.account ?? '').trim();
      if (!want) return bots;
      const bot = bots.find((b) => String(b.account.qq) === want);
      return bot ? [bot] : [];
    })();
    if (targets.length === 0) {
      return {
        ok: false,
        error: bots.length === 0 ? '还没有配置账号' : `找不到账号「${opts.account}」`,
        results: [],
      };
    }

    restarting = true;
    const t0 = Date.now();
    const results = [];

    // ⚠️ 先同步最新配置再重连 —— 否则「改了群号点重启桥接」不会生效
    //    （2026-12-09 主人报的问题：改完群号点重启，新群还是不理）。
    const sync = await applyFreshAccountConfig(targets);
    if (sync.ok === false) {
      log(`[restart] ⚠️ 同步配置失败（继续重连）：${sync.reason}`);
    }

    log(`[restart] 开始重启 ${targets.length} 个连接…`);

    for (const bot of targets) {
      const acc = String(bot.account.qq);
      try {
        // ① 断开。disconnect() 会置 _closed=true 并清掉重连定时器，
        //    所以断开后不会自己又连回来。
        await bot.transport.disconnect();

        // ② 等 socket 真的关掉。
        //    不等待的话可能在这个半死的连接上立刻重连，测出来还是「连上了但收不到」。
        await new Promise((r) => setTimeout(r, 300));

        // ③ 重连
        await bot.transport.connect();

        // ④ 复查真实状态（connect() 不抛错 ≠ 真连上了）
        const st = await bot.transport.getStatus().catch(() => null);
        const connected = Boolean(st?.connected ?? bot.transport.connected);
        results.push({ account: acc, ok: connected, connected });
        if (!connected) {
          faults.report('snowluma', `${acc} 重启后仍未连上（check SnowLuma 是否在跑 / token 是否正确）`);
        }
      } catch (e) {
        // 单账号失败不拖累其它账号，也不让整个插件崩
        const msg = String(e?.message ?? e);
        faults.report('snowluma', `${acc} 重启连接失败：${msg}`, e);
        results.push({ account: acc, ok: false, connected: false, error: msg });
        log(`[restart] ${acc} 失败：${msg}`);
      }
    }

    restarting = false;
    const ms = Date.now() - t0;
    const ok = results.every((r) => r.ok);
    log(
      `[restart] 完成（${ms}ms）：` +
        results.map((r) => `${r.account}=${r.ok ? '已连接' : '失败'}`).join(' / '),
    );
    return {
      ok,
      results,
      ms,
      // 配置同步的结果：`applied` 是已生效的账号字段，
      // `needFullRestart` 非空表示「有些改动重启桥接搞不定，得重启 DSH」。
      configSync: sync.ok === false ? { ok: false, error: sync.reason } : sync,
    };
  };

  /** 找一个该账号当前活着的 agent（用于 skill 依赖扫描 / 状态展示） */
  const liveAgentForAccount = (bot) => {
    const qq = String(bot?.account?.qq ?? '');
    if (!qq) return null;
    const prefix = String(bot?.account?.sessionPrefix || 'qqb-');
    const keys = [
      ...(Array.isArray(bot?.account?.groups) ? bot.account.groups : []).map((g) => `${qq}:group:${g}`),
      ...(Array.isArray(bot?.account?.privateAllow) ? bot.account.privateAllow : []).map((p) => `${qq}:private:${p}`),
    ];
    for (const key of keys) {
      try {
        const sessionId = encodeSessionId(key, prefix);
        const agent = ctx.agents?.get?.(sessionId);
        if (agent) return { agent, sessionId };
      } catch {
        /* 换下一个 */
      }
    }
    return null;
  };

  /**
   * 重载某账号的 agent（**保留会话记录**）：dispose 活 agent → 再 getOrCreateAgent（走 resume）。
   * 作用：重新跑 agent/created（人设注入、工具放行、长期记忆工具依赖扫描），不用重启 DSH。
   * 正在回复中的会话跳过，避免打断这一轮。
   */
  const reloadAgentsForAccount = async (opts = {}) => {
    const qq = String(opts.account ?? '').trim();
    const targets = qq ? bots.filter((b) => String(b.account.qq) === qq) : bots;
    if (targets.length === 0) {
      return { ok: false, error: qq ? `没找到账号 ${qq}` : '还没有配置账号', results: [] };
    }
    try {
      const sync = await applyFreshAccountConfig(targets);
      if (sync?.ok === false) log(`[reload-agents] ⚠️ 同步配置失败（继续重载）：${sync.reason}`);
    } catch {
      /* 同步失败不挡重载 */
    }

    const t0 = Date.now();
    const results = [];
    for (const bot of targets) {
      const acc = bot.account;
      const q = String(acc.qq);
      const prefix = acc.sessionPrefix || 'qqb-';
      const keys = [
        ...(Array.isArray(acc.groups) ? acc.groups : []).map((g) => `${q}:group:${g}`),
        ...(Array.isArray(acc.privateAllow) ? acc.privateAllow : []).map((p) => `${q}:private:${p}`),
      ];
      for (const key of keys) {
        const sessionId = encodeSessionId(key, prefix);
        const busy = state.get(sessionIdKeyOfAgent(sessionId))?.busy;
        if (busy) {
          results.push({ sessionId, ok: false, skipped: true, error: '正在回复中，等它说完再加载' });
          continue;
        }
        try {
          const handle = agentHandles.get(sessionId);
          if (handle && typeof handle.dispose === 'function') {
            try {
              await handle.dispose();
            } catch (e) {
              log(`[reload-agents] dispose ${sessionId} 失败（继续重建）：${String(e?.message ?? e).slice(0, 100)}`);
            }
          }
          agentHandles.delete(sessionId);
          // 保留会话记录：getOrCreateAgent 会先 create → 已存在则 resume
          await getOrCreateAgent(bot, key);
          results.push({ sessionId, ok: true });
        } catch (e) {
          results.push({ sessionId, ok: false, error: String(e?.message ?? e).slice(0, 160) });
        }
      }
    }
    const ms = Date.now() - t0;
    const okCount = results.filter((r) => r.ok).length;
    log(`[reload-agents] ${qq || '全部账号'}：重载 ${okCount}/${results.length} 个会话（保留会话记录，${ms}ms）`);
    return { ok: results.every((r) => r.ok || r.skipped), results, ms };
  };

  /**
   * GET/POST /qq-bridge/skill-deps
   * 扫描账号长期记忆 skill 的依赖 MCP / skill（显式 depends-on + 正文启发式，递归防环）。
   * @param {object} query
   * @param {object} body
   */
  const skillDepsAction = async (query, body) => {
    const account = String(body?.account ?? query?.account ?? '').trim();
    const nameOverride = String(body?.name ?? query?.name ?? '').trim();
    const targets = account ? bots.filter((b) => String(b.account.qq) === account) : bots;
    const results = [];
    for (const bot of targets) {
      const qq = String(bot.account.qq);
      const mem = parseMemoryTool(bot.account);
      const rootName = nameOverride || (mem.configured && mem.kind === 'skill' ? mem.name : '');
      if (!rootName) {
        results.push({ account: qq, configured: false, ok: false, reason: '未配置长期记忆 skill（类型=skill + 名字）' });
        continue;
      }
      const live = liveAgentForAccount(bot);
      if (!live) {
        results.push({
          account: qq,
          configured: true,
          kind: 'skill',
          name: rootName,
          ok: false,
          reason: '该账号还没有活动会话（agent 未创建）',
        });
        continue;
      }
      const tools = toolNamesOf(live.agent.ctx?.get?.('tools') ?? live.agent.ctx?.tools ?? null, live.agent);
      let scan;
      try {
        scan = await scanSkillDepsForAgent(live.agent, tools, rootName);
      } catch (e) {
        scan = {
          ok: false,
          root: rootName,
          reason: String(e?.message ?? e),
          mcp: [],
          skills: [],
          unresolved: [],
          scanned: [],
          cycles: [],
        };
      }
      results.push({
        account: qq,
        configured: true,
        kind: 'skill',
        name: rootName,
        sessionId: live.sessionId,
        ...scan,
      });
    }
    return { ok: true, accounts: results };
  };

  /** 统一入口：GET/POST /qq-bridge/sticker */
  const stickerAction = async (body) => {
    const op = String(body?.op ?? '').trim();
    const qq = String(body?.account ?? '').trim();
    try {
      if (op === 'status') return await stickerStatus();
      if (op === 'sync') return await stickerSync(qq);
      if (op === 'retag') return await stickerRetag(qq);
      if (op === 'redesc') return await stickerRedesc(qq, { force: body?.force === true });
      // 只读诊断：拿一段话当「群聊语境」，看场景检索会给出哪几张候选。
      //
      // 为什么需要：2026-11-27 真机验「群聊→快问快答→发图」时，日志只有
      // `[quick] reply（原始「0」）` —— 看不出是「没检索到候选」还是
      // 「有候选但模型选了不发」，只能干等群消息重试。有了它，随便一句话
      // 都能立刻验证检索链路。
      if (op === 'probe') return await stickerProbe(qq, String(body?.query ?? ''));
      return {
        ok: false,
        error: `未知操作「${op}」（只支持 status / sync / retag / redesc / probe）`,
      };
    } catch (e) {
      // 参数类错误（没账号 / 找不到账号 / 不支持批量）在这里统一翻成 ok:false
      return { ok: false, error: String(e?.message ?? e) };
    }
  };



  /**
   * 只读诊断：当前 workspace 注册表里的真实状态（GET /qq-bridge/diag-workspace）。
   *
   * 为什么需要它：2026-11-26 排查「会话进了未分组」时，
   * 从外部完全看不到 `workspace.sessionIds` 里到底有什么 ——
   * 只能靠猜 cwd、猜 attachSession。这个接口把事实直接摊开。
   */
  /**
   * 012：回顾的只读诊断 + 测试钩子（GET/POST /qq-bridge/recap?sessionId=）。
   *
   * 为什么必须有它：
   *   休眠是**时间条件**，E2E 不可能等 30 分钟；而「真机验证」又要等白名单群有人说话。
   *   有了这个接口，就能随时回答「此刻会不会注入、为什么不会」——
   *   Phase 4 那个没验完的缺口，靠它补。
   *
   * 测试钩子的边界（刻意收得很紧）：
   *   - op=rewind 只在 dryRun=true 或 recap.debugForce=true 时生效
   *   - 只回拨**内存里**的 lastActivityAt：不写库、不改配置、不影响别的会话
   *   - 不做类似 /health?inject=... 的通用后门（那种会跟着上生产）
   */
  /**
   * 004：记忆 recall 的只读诊断 + 测试钩子（GET/POST /qq-bridge/recall?sessionId=）。
   *
   * ## 为什么必须有它
   *
   * recall 的触发条件是「被 @ / 被叫名 / 指定成员发言 / 私聊」——
   * E2E 造不出这些事件，真机验证又要等白名单群刚好有人说话。
   * 有了这个接口就能随时回答「此刻会不会查、为什么不会」。
   *
   * ## 为什么给 `byReason` 一次列全 7 个原因
   *
   * 排查时最常问的是「为什么我改了开关它还是不查」。
   * 一次列出所有原因的判定结果，比来回试 7 次强得多。
   *
   * ## op=probe 的边界（刻意收得很紧）
   *
   * - 只跑 **记忆类查询工具**（`pickMemoryTools` 的白名单），不是任意工具
   * - 只读：`memory_recall` / `search_nodes` / `open_nodes` 都不写记忆
   * - 仍然走 `recallAll` 同一条链路，所以看到什么就是运行时会发生什么
   */
  const recallAction = async (query, body) => {
    const op = String(body?.op ?? query?.op ?? 'status').trim();
    const sessionId = String(body?.sessionId ?? query?.sessionId ?? '').trim();
    if (!sessionId) return { ok: false, error: '没指定会话（sessionId 缺失）' };
    if (!isQqSessionSync(sessionId)) {
      return { ok: false, isQq: false, error: '这不是 QQ 会话，没有记忆可看' };
    }

    // 找运行态（state 按 account:scope:id 存）
    let key = '';
    for (const [k] of state) {
      if (stateKeyMatchesId(k, sessionId)) {
        key = k;
        break;
      }
    }
    const st = key ? state.get(key) : undefined;

    const eff = await effectiveFor(sessionId);
    const values = eff.values;
    const enabled = {
      private: values.recallOnPrivate !== false,
      address: values.recallOnAddress !== false,
      initiative: values.recallOnInitiative === true,
    };

    // 记忆工具：从这个会话的 agent 拿（插件自己的 ctx 看不到 MCP 工具，见 003 notes）。
    // ⚠️ 用 `ctx.agents.get(sessionId)` —— 与 `getOrCreateAgent` 同一个入口；
    //    别去 state 上找 `st.agent`（那里根本没存 agent，第一版就写错了）。
    let anyAgent = null;
    try {
      anyAgent = ctx.agents?.get?.(sessionId) ?? null;
    } catch {
      anyAgent = null;
    }
    let allToolNames = [];
    try {
      const tsvc = anyAgent?.ctx?.get?.('tools') ?? anyAgent?.ctx?.tools ?? null;
      allToolNames = toolNamesOf(tsvc, anyAgent);
    } catch {
      allToolNames = [];
    }
    // 没有活 agent（服务刚重启 / 这会话还没人说话）⇒ 用 `agent/created` 时记下的兜底，
    // 否则诊断会误报「没有可用的记忆工具」
    const toolsFromAgent = allToolNames.length > 0;
    if (!toolsFromAgent) allToolNames = lastKnownToolNames;
    const memoryTools = pickMemoryTools(allToolNames);

    // 首轮（session 还没有 system 头）时不能注入隐藏层
    let willInject = null;
    try {
      const sessions = ctx.get('sessions') ?? ctx.sessions;
      const sess = typeof sessions?.get === 'function' ? sessions.get(sessionId) : undefined;
      if (sess) willInject = hasSystemHead(sess);
    } catch {
      willInject = null;
    }

    // 7 个原因**一次列全** —— 排查「改了开关怎么还不查」时最有用
    const byReason = {};
    for (const r of Object.keys(REASON_SWITCH)) {
      byReason[r] = shouldRecall({
        reason: r,
        values,
        lastRecallAt: st?.lastRecallAt ?? 0,
      });
    }

    if (op === 'status') {
      const askReason = String(query?.reason ?? body?.reason ?? 'atMention').trim();
      const one = shouldRecall({
        reason: askReason,
        values,
        lastRecallAt: st?.lastRecallAt ?? 0,
      });
      return {
        ok: true,
        isQq: true,
        sessionId,
        enabled,
        wouldRecall: one.recall,
        reason: one.reason,
        byReason,
        lastRecallAt: st?.lastRecallAt ?? 0,
        lastRecallAgoSec: st?.lastRecallAt ? Math.round((Date.now() - st.lastRecallAt) / 1000) : null,
        last: st?.lastRecall ?? null,
        memoryTools,
        // true = 从当前活 agent 读的；false = 用缓存兜底（agent 还没建）
        toolsFromAgent,
        // null = 判断不了（session 还没建）
        willInject,
      };
    }

    if (op === 'probe') {
      const q = String(body?.query ?? query?.query ?? '').trim();
      if (!q) return { ok: false, error: 'probe 需要 query' };
      if (memoryTools.length === 0) {
        return { ok: true, sessionId, memoryTools, note: '没有可用的记忆类 MCP 工具，什么都没查' };
      }
      const rr = await recallAll({
        tools: memoryTools,
        query: q,
        execute: (input) => ctx.tools.execute(input),
        log,
        reportFault: (kind, detail) => faults.report(kind, detail),
      });
      return {
        ok: true,
        sessionId,
        query: rr.query,
        tookMs: rr.ms,
        items: rr.items.length,
        attempts: rr.attempts,
        block: rr.block,
        memoryTools,
      };
    }

    return { ok: false, error: `未知操作「${op}」（只支持 status / probe）` };
  };

  const recapAction = async (query, body) => {
    const op = String(body?.op ?? query?.op ?? 'status').trim();
    const sessionId = String(body?.sessionId ?? query?.sessionId ?? '').trim();
    if (!sessionId) return { ok: false, error: '没指定会话（sessionId 缺失）' };
    if (!isQqSessionSync(sessionId)) {
      return { ok: false, isQq: false, error: '这不是 QQ 会话，没有回顾可看' };
    }

    // 找到这个 sessionId 对应的运行态 key（state 是按 account:scope:id 存的）
    let key = '';
    for (const [k] of state) {
      if (stateKeyMatchesId(k, sessionId)) {
        key = k;
        break;
      }
    }
    const st = key ? state.get(key) : null;

    const eff = await effectiveFor(sessionId);
    const values = eff.values ?? {};

    // ── 测试钩子：把 lastActivityAt 回拨到过去 ──
    if (op === 'rewind') {
      const dryRunAll = bots.every((b) => !!b.account.dryRun);
      const allowed = dryRunAll || values.recapDebugForce === true || config.recap?.debugForce === true;
      if (!allowed) {
        return {
          ok: false,
          error: '回拨钩子未启用：需要 dryRun=true 或 recap.debugForce=true（生产不开放）',
        };
      }
      if (!st) return { ok: false, error: '找不到运行态（这个会话还没收到过消息）' };
      const minutes = Math.max(1, Number(body?.minutes ?? 60) || 60);
      st.lastActivityAt = Date.now() - minutes * 60000;
      return {
        ok: true,
        rewound: minutes,
        lastActivityAt: st.lastActivityAt,
        hint: '接下来给这个群发一条消息，就会走「睡醒」分支',
      };
    }

    // ── 默认：报状态 ──
    const gate = shouldRecap({
      enabled: values.recapEnabled !== false,
      lastActivityAt: st?.lastActivityAt ?? 0,
      now: Date.now(),
      sleepMinutes: values.recapSleepMinutes,
    });

    // 「会不会真的注入」还要看有没有 system 头（首轮不行）——
    // 拿不到 session 就报 null，不猜
    let willInject = false;
    if (gate.eligible) {
      willInject = null;
      try {
        const sessions = ctx.get('sessions') ?? ctx.sessions;
        const sess = typeof sessions?.get === 'function' ? sessions.get(sessionId) : undefined;
        if (sess) willInject = hasSystemHead(sess);
      } catch {
        willInject = null;
      }
    }

    return {
      ok: true,
      isQq: true,
      sessionId,
      enabled: values.recapEnabled !== false,
      sleepMinutes: Number(values.recapSleepMinutes),
      sleepMs: Number.isFinite(gate.sleepMs) ? gate.sleepMs : null,
      eligible: gate.eligible,
      reason: gate.reason,
      willInject,
      config: {
        maxCount: Number(values.recapMaxCount),
        maxAgeMinutes: Number(values.recapMaxAgeMinutes),
        maxTokens: Number(values.recapMaxTokens),
      },
      // 模块版本标记：确认运行中的进程到底加载了哪版 recap.js
      version: RECAP_MODULE_VERSION,
      // Phase 4 那次回顾的中间结果（内存态，重启即失忆）
      last: st?.lastRecap ?? null,
    };
  };

  const diagWorkspaceAction = async (query, body) => {
    const registry = ctx.get('workspaceRegistry');
    if (!registry) return { ok: false, error: 'workspaceRegistry 未就绪' };

    const op = String(body?.op ?? query?.op ?? 'list').trim();

    // 补挂：把一个已经存在的会话重新挂到它 cwd 对应的 workspace。
    // 排查用，也是「会话莫名进了未分组」的修复手段。
    if (op === 'attach') {
      const sessionId = String(body?.sessionId ?? query?.sessionId ?? '').trim();
      const wsPath = String(body?.path ?? query?.path ?? '').trim();
      if (!sessionId || !wsPath) return { ok: false, error: '需要 sessionId 和 path' };
      try {
        const ws = await registry.resolveByPath(wsPath);
        if (!ws) return { ok: false, error: `没有 workspace 拥有这个路径：${wsPath}` };
        const before = Array.isArray(ws.sessionIds) ? ws.sessionIds.map(String) : [];
        await ws.attachSession(sessionId);
        const after = Array.isArray(ws.sessionIds) ? ws.sessionIds.map(String) : [];
        return {
          ok: true,
          workspace: { id: String(ws.id), title: ws.title, path: ws.path },
          before,
          after,
          landed: after.includes(sessionId),
        };
      } catch (e) {
        return { ok: false, error: `attach 失败：${String(e?.message ?? e).slice(0, 200)}` };
      }
    }

    try {
      const all = registry.list().map((w) => ({
        id: String(w.id),
        title: w.title,
        path: w.path,
        sessions: Array.isArray(w.sessionIds) ? w.sessionIds.map(String) : [],
      }));
      // 顺便报出每个账号「我们以为的目录」和「注册表里的真实路径」是否一致
      const perAccount = [];
      for (const [qq, ws] of workspaces) {
        perAccount.push({
          qq,
          ourDir: ws?.dir ?? null,
          wsTitle: ws?.title ?? null,
          registryPath: ws?.workspace?.path ?? null,
          samePath: ws?.dir && ws?.workspace?.path ? ws.dir === ws.workspace.path : null,
        });
      }
      return { ok: true, workspaces: all, accounts: perAccount };
    } catch (e) {
      return { ok: false, error: `读取失败：${String(e?.message ?? e).slice(0, 160)}` };
    }
  };

  /**
   * 删除一个 QQ 会话（彻底重置，让下一条消息从零开始）。
   *
   * ⚠️ 为什么不直接用「归档会话」：DSH 的归档会进「durable archive set」，
   * 而那个集合正是 `agent/pre-step` 的闸门 —— 归档后这个会话**再也唤不醒**，
   * 对 QQ 桥来说等于把那个群/好友永久静音。所以要真删。
   *
   * ⚠️ 为什么不只删我们自己的表：主人要的是「侧栏里这个会话没了、下次从零开始」，
   * 光清 `session_config` 不动 DSH 会话，聊天记录还在，等于没重置。
   *
   * 安全边界（三道）：
   *   ① 只处理本插件的会话（`isQqSessionSync`）——别人的会话一律不碰
   *   ② 必须显式 `confirm: true`，防止误点
   *   ③ 删除路径必须**来自** `sessionPersistence.stat().location`（不是自己拼），
   *      并且路径里必须包含该 sessionId，否则拒绝 —— 防「算错路径删掉别的会话」
   */
  const sessionResetAction = async (query, body) => {
    const sessionId = String(body?.sessionId ?? query?.sessionId ?? '').trim();
    if (!sessionId) return { ok: false, error: '没指定会话（sessionId 缺失）' };
    if (!isQqSessionSync(sessionId)) {
      return { ok: false, error: '这看起来不是 QQ 桥的会话，本插件不会删别的会话' };
    }
    if (body?.confirm !== true) {
      return { ok: false, error: '需要 confirm:true 才执行（会物理删除会话记录）', needConfirm: true };
    }

    // ⚠️ 2026-12-08 真事：主人在 turn 跑到一半时点了「重置会话」，
    //    会话文件被删掉 ⇒ turn 永远等不到 assistant 消息 ⇒ 卡满 90 秒超时，
    //    而且这期间所有新消息都被「忙，丢弃」。
    //
    //    重置本身是对的操作，但**不能在它正在说话的时候做**。直接拒绝，
    //    比事后让用户对着「没反应」猜要好得多。
    const busyState = state.get(sessionIdKeyOfAgent(sessionId));
    if (busyState?.busy) {
      return {
        ok: false,
        error: '这个会话正在回复中，等它说完再重置（现在删会把这一轮打断，还会卡 90 秒超时）',
        busy: true,
      };
    }

    const result = { agentStopped: false, path: null, filesRemoved: false, configRemoved: 0, callsRemoved: 0, cacheRemoved: false };

    // ① 先停掉活着的 agent（按 id 找我们自己的 handle）
    const handle = agentHandles.get(sessionId);
    if (handle && typeof handle.dispose === 'function') {
      try {
        await handle.dispose();
        result.agentStopped = true;
      } catch (e) {
        log(`[session-reset] dispose ${sessionId} 失败（继续删文件）：${String(e?.message ?? e).slice(0, 120)}`);
      }
    }
    agentHandles.delete(sessionId);
    attachedOnce.delete(sessionId);
    sessionConfigCache.delete(sessionId);
    debugLevelCache.delete(sessionId);
    state.delete(sessionIdKeyOfAgent(sessionId));

    // ② 问 DSH「这个会话在磁盘哪儿」——绝不自拼路径
    let locPath = null;
    try {
      const sp = ctx.get('sessionPersistence');
      if (sp && typeof sp.stat === 'function') {
        const snap = await sp.stat(sessionId);
        locPath = snap?.location?.path ? String(snap.location.path) : null;
      }
    } catch (e) {
      log(`[session-reset] stat ${sessionId} 失败：${String(e?.message ?? e).slice(0, 120)}`);
    }

    if (locPath) {
      result.path = locPath;
      // ③ 安全校验：路径里必须含 sessionId
      if (!locPath.includes(sessionId)) {
        return { ok: false, error: `拒删：解析出的路径不含会话 id（${locPath}）`, ...result };
      }
      try {
        const fs = await import('node:fs');
        const pathMod = await import('node:path');
        // ⚠️ 2026-11-26 踩过：`location.path` 指向的是**文件**
        // （`<sessionId>/session.v4.jsonl.zstd`），只删这个文件会留下一个空目录，
        // 侧栏里那个会话看起来「还在」。所以文件删完要把同名的父目录一起收掉。
        fs.rmSync(locPath, { recursive: true, force: true });
        const parent = pathMod.dirname(locPath);
        if (pathMod.basename(parent) === sessionId && fs.existsSync(parent)) {
          const left = fs.readdirSync(parent);
          if (left.length === 0) {
            fs.rmdirSync(parent);
            log(`[session-reset] 顺带删掉空目录 ${parent}`);
          } else {
            log(`[session-reset] 目录里还有 ${left.length} 个文件，保留（${left.slice(0, 3).join(', ')}）`);
          }
        }
        result.filesRemoved = !fs.existsSync(locPath) && !fs.existsSync(parent);
      } catch (e) {
        return { ok: false, error: `删文件失败：${String(e?.message ?? e).slice(0, 160)}`, ...result };
      }
    }

    // ⑤ 把标题改成「🗑 已删除」
    //
    // ⚠️ 2026-11-26：DSH **没有删除会话的 API**（`sessionPersistence` 只有
    // create/open/stat/list，没有 delete）。文件删掉之后，宿主进程内存里
    // 仍然留着这个会话，侧栏那一行**必须等 DSH 重启才会消失**
    // —— 刷新、切会话都没用（实测过）。
    //
    // 所以这里做两件事：
    //   ① 把标题改掉，让主人一眼看出哪几行是死的（否则来回测试会找不到内容）
    //   ② 在返回值里带 `needRestart`，前端如实告知
    try {
      // ctx.get('sessions') 与 ctx.sessions 在 Cordis 里等价，但写法都兼容一下
      const sessions = ctx.get('sessions') ?? ctx.sessions;
      const sess = typeof sessions?.get === 'function' ? sessions.get(sessionId) : undefined;
      const tm = getTitles();
      if (sess && tm) {
        tm.setBase(sess, '🗑 已删除');
        result.renamed = true;
        log(`[session-reset] 已把 ${sessionId} 的标题改成「🗑 已删除」`);
      }
    } catch (e) {
      log(`[session-reset] 改标题失败（不影响删数据）：${String(e?.message ?? e).slice(0, 120)}`);
    }

    // ④ 投影缓存（DSH 自己的缓存，留着会显示幽灵条目）
    try {
      const fs = await import('node:fs');
      const path = await import('node:path');
      const os = await import('node:os');
      const cacheFile = path.join(
        os.homedir(),
        '.dsh',
        'storages',
        'session_projcache',
        'sessions',
        `${sessionId}.json`,
      );
      if (fs.existsSync(cacheFile)) {
        fs.rmSync(cacheFile, { force: true });
        result.cacheRemoved = true;
      }
    } catch (e) {
      log(`[session-reset] 清投影缓存失败（不影响）：${String(e?.message ?? e).slice(0, 120)}`);
    }

    // ⑤ 清我们自己的表
    try {
      const db = await getDebugDb();
      const ids = db.prepare('SELECT id FROM llm_call WHERE session_id = ?').all(sessionId).map((r) => Number(r.id));
      for (const id of ids) {
        try {
          db.prepare('DELETE FROM llm_call_payload WHERE call_id = ?').run(id);
        } catch {
          /* 没有 payload 行 */
        }
      }
      result.callsRemoved = Number(db.prepare('DELETE FROM llm_call WHERE session_id = ?').run(sessionId).changes ?? 0);
      result.configRemoved = Number(db.prepare('DELETE FROM session_config WHERE session_id = ?').run(sessionId).changes ?? 0);
    } catch (e) {
      log(`[session-reset] 清插件表失败：${String(e?.message ?? e).slice(0, 120)}`);
    }

    log(
      `[session-reset] 已删除会话 ${sessionId}（文件=${result.filesRemoved ? '是' : '否'}` +
        `，配置 ${result.configRemoved} 行，调试记录 ${result.callsRemoved} 行` +
        `${result.agentStopped ? '，已停 agent' : ''}）`,
    );
    // needRestart: 数据已删，但侧栏那一行要 DSH 重启才消失（宿主没有删除 API）
    return { ok: true, needRestart: true, ...result };
  };

  /** 从 agent 的 sessionId 反推运行态 key（state 是按 key 存的） */
  function sessionIdKeyOfAgent(sessionId) {
    for (const [k] of state) {
      // state 的 key 形如 `2751722562:group:914841492`，对应 id 由 encodeSessionId 生成
      if (stateKeyMatchesId(k, sessionId)) return k;
    }
    return sessionId;
  }

  /** state 的 key（account:scope:id）编码后是否等于 sessionId */
  function stateKeyMatchesId(key, sessionId) {
    try {
      const parts = String(key).split(':');
      if (parts.length < 3) return false;
      const [, , id] = parts;
      return String(sessionId).endsWith(`-${id}`);
    } catch {
      return false;
    }
  }

  /** 统一入口：GET/POST /qq-bridge/llm-calls（002 Phase 7 调试栏） */
  const llmCallsAction = async (query, body) => {
    const op = String(body?.op ?? 'list').trim();
    const sessionId = String(body?.sessionId ?? query?.sessionId ?? '').trim();

    if (op === 'clear') {
      if (!sessionId) return { ok: false, error: '没指定会话' };
      try {
        const db = await getDebugDb();
        const r = clearCallSession(db, sessionId);
        log(`[debug] 已清空 ${sessionId} 的调试记录（${r.removed} 条）`);
        return { ok: true, removed: r.removed };
      } catch (e) {
        return { ok: false, error: `清空失败：${String(e?.message ?? e).slice(0, 160)}` };
      }
    }

    if (!sessionId) return { ok: false, error: '没指定会话（sessionId 缺失）' };
    if (!isQqSessionSync(sessionId)) {
      return { ok: false, isQq: false, error: '这不是 QQ 会话，没有调试记录' };
    }

    try {
      const db = await getDebugDb();

      if (op === 'detail') {
        const id = Number(body?.id ?? query?.id ?? 0);
        const row = getCall(db, id);
        if (!row) return { ok: false, error: `找不到记录 ${id}` };
        // 详情必须校验归属，别让 A 会话读到 B 会话的内容
        if (row.sessionId !== sessionId) {
          return { ok: false, error: '这条记录不属于当前会话' };
        }
        return { ok: true, call: row };
      }

      // 默认 list
      const limit = Number(body?.limit ?? query?.limit ?? 50);
      const rows = listCalls(db, sessionId, limit);
      return {
        ok: true,
        isQq: true,
        sessionId,
        calls: rows,
        stats: callStatsOf(db, sessionId),
        currentLevel: normLevel((await effectiveFor(sessionId)).values?.debugLevel),
      };
    } catch (e) {
      // 009：调试记录也是插件 SQLite，读挂了同样算 db 故障
      faults.report('db', String(e?.message ?? e).slice(0, 160), e);
      markSessionFaultById(sessionId, 'db');
      return {
        ok: false,
        error: `调试记录读取失败：${String(e?.message ?? e).slice(0, 160)}`,
        recoverable: true,
      };
    }
  };

  /** GET /qq-bridge/config → 表单字段 + 当前值 + revision */
  const readConfig = async () => {
    const settings = ctx.get('settings');
    if (!settings) return { ok: false, error: 'settings 服务还没就绪，稍后重试' };
    try {
      const mine = findSettingsEntry(settings);
      if (!mine) {
        return {
          ok: false,
          error: `在 settings 里找不到 entry「${CONFIG_ENTRY_ID}」，可能 profile 里的 id 不一致`,
        };
      }
      // ⚠️ 用**活的 Config**（本地 schemastery 对象）解析字段，
      // 而不是 settings.describe() 的 schema —— 后者是 schemastery 的序列化形式
      // `{uid, refs}`，不是 JSON Schema。实测按 JSON Schema 解析会得到 0 组。
      // settings 那边只取 value（当前生效值）和 revision（并发保护）。
      const choices = await buildChoices();
      const groups = buildForm(Config, mine.value, { choices });
      if (groups.length === 0) {
        if (!readConfig._diagLogged) {
          readConfig._diagLogged = true;
          log(`[config] 表单解析出 0 组（异常）。Config.dict 键数=${Object.keys(Config.dict ?? {}).length}`);
        }
      }

      // ⚠️ prepareDocument() 是 **async**（返回 Promise），
      // 当同步用会拿到 Promise 对象、序列化后变成空串（实测踩过）。
      let patchPath = null;
      try {
        const doc = settings.prepareDocument?.();
        patchPath = doc && typeof doc.then === 'function' ? await doc : doc ?? null;
      } catch {
        patchPath = null;
      }

      return {
        ok: true,
        groups,
        revision: mine.revision,
        // 配置写在 patch 文件里时，界面改不动（DSH 硬约束）——
        // 提前把文件路径给前端，让用户一开始就知道该改哪。
        patchPath: typeof patchPath === 'string' && patchPath ? patchPath : null,
        // 预检结果一起给：配置页顶部要显示「还缺什么」
        preflight: preflight(config),
      };
    } catch (e) {
      return { ok: false, error: String(e?.message ?? e) };
    }
  };

  /** POST /qq-bridge/config → 保存 */
  const writeConfig = async (body) => {
    const settings = ctx.get('settings');
    if (!settings) return { ok: false, error: 'settings 服务还没就绪' };

    const patch = body?.patch ?? {};
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return { ok: false, error: '提交的配置格式不对（应该是嵌套对象）' };
    }
    const keys = Object.keys(patch);
    if (keys.length === 0) return { ok: false, error: '没有任何改动' };

    try {
      // 用 update（合并）而不是 replace（重置后覆盖）：
      // replace 会把没提交的字段恢复默认，那是灾难。
      await settings.update(CONFIG_ENTRY_ID, patch, body?.revision);
    } catch (e) {
      const msg = String(e?.message ?? e);

      // ⚠️ DSH 的硬约束：patch 文件里的值优先级最高，settings.update 改不动。
      // 我们的配置就在 cordis.patch.yml 里（home patch），所以这条必然命中。
      // 这不是 bug，是「配置在文件里就只能改文件」。
      if (/overridden by a home patch|overlay|patch/i.test(msg)) {
        return {
          ok: false,
          code: 'patch-overridden',
          error:
            '这个配置是写在 cordis.patch.yml（patch 文件）里的，DSH 不允许从界面覆盖它 —— ' +
            'patch 的优先级最高。要改只能编辑那个文件，然后重启 DSH。',
          patchPath: (() => {
            try {
              return settings.prepareDocument?.() ?? null;
            } catch {
              return null;
            }
          })(),
        };
      }

      return {
        ok: false,
        error: /revision|conflict|stale/i.test(msg)
          ? `配置在别处被改过了（revision 对不上）。刷新页面后重试。原始信息：${msg}`
          : msg,
      };
    }

    log(`[config] 已保存：${keys.join(', ')}`);

    // 配置里可能加了新群 —— 立刻把它们的会话建出来，否则配置页看不到那个群。
    // 不 await：保存本身不该因为建会话慢而卡住（建不出来下条消息也会补建）。
    if (patch.accounts !== undefined) {
      void applyFreshAccountConfig(bots)
        .then(() => materializeSessions('配置变更'))
        .catch((e) => log(`[materialize] 配置变更后建会话失败：${String(e?.message ?? e).slice(0, 100)}`));
    }
    // 回读新 revision，方便前端连续保存
    try {
      const mine = findSettingsEntry(settings);
      return { ok: true, revision: mine?.revision };
    } catch {
      return { ok: true };
    }
  };

  ctx.inject(['webServer'], (scoped) => {
    scoped.effect(() => {
      const disposers = mountRoutes(scoped.webServer, {
        // 健康快照 = 故障视图 + 配置预检（REQ-3：降级信息要能被看到，
        // 但绝不发进 QQ 群 —— 这里是 HTTP 只读路由，群里看不到）
        health: () => healthPayload(),
        status: statusProvider,
        readConfig,
        writeConfig,
        // 人设卡 CRUD（spec 010）—— 文件在 <profileDir>/qq-bridge/personas/
        listPersonas,
        readPersona,
        writePersona,
        deletePersona,
        // 表情维护（007 REQ-10）：status / sync / retag / redesc
        stickerAction,
        // 重启桥接（007 REQ-8）：只重建 WS，不重启 DSH
        restartBridges,
        // 重载 agent（保留会话）：点了「加载」后重新走 agent/created 让工具生效
        reloadAgents: reloadAgentsForAccount,
        // 长期记忆 skill 依赖扫描（MCP / skill）
        skillDepsAction,
        // SnowLuma 启停（2026-12-10）：status / start / stop
        snowlumaAction,
        // 会话级配置（002）：get / save / reset / schema
        sessionConfigAction,
        // 调试记录（002 Phase 7）：list / detail / clear
        llmCallsAction,
        diagWorkspaceAction,
        recapAction,
        recallAction,
        sessionResetAction,
        log,
      });
      return () => {
        for (const d of disposers) {
          try {
            d();
          } catch {
            /* 已经释放 */
          }
        }
      };
    });
  });

  // ── 可选：独立端口（只有真的需要外部监控时才开）───────────────
  // 默认关。开了它就是「像 gateway 那样对外暴露一份」，要自己管 token。
  let bridgeServer = null;
  if (config.server?.enabled) {
    bridgeServer = new BridgeServer({
      listen: config.server?.listen ?? '127.0.0.1',
      port: config.server?.port ?? 3101,
      accessToken: config.server?.accessToken ?? '',
      cookieDays: config.server?.cookieDays ?? 30,
      log,
    });
    bridgeServer.setProviders({
      health: () => healthPayload(),
      status: statusProvider,
    });
    ctx.effect(() => {
      bridgeServer.start().catch((e) => {
        log(`[server] 启动失败（不影响桥接）：${e?.message ?? e}`);
      });
      return () => {
        void bridgeServer.stop();
      };
    });
  }

  const emergencyOn = config.emergency?.contactQQ ? `已配置（${config.emergency.contactQQ}）` : '未配置';
  // 每个账号自己的群白名单（2026-11-25 从全局移到账号级），这里只是汇总打一行日志
  const groupsByAccount = bots.map((b) => `${b.account.qq}→${JSON.stringify(b.account.groups ?? [])}`);
  log(
    `已启动：${bots.length} 个账号（${bots.map((b) => `${b.account.qq}/${b.secrets?.mode ?? '?'}`).join(', ')}），` +
      `接管的群 ${groupsByAccount.join(' / ')}，` +
      `紧急联络人 ${emergencyOn}`,
  );

  // 给测试用的内部句柄。
  // 为什么返回而不是藏起来：曾因为 `getOrCreateAgent` 里漏解构 `account`
  // 导致整条消息链路抛 ReferenceError，而单元测试完全测不到 ——
  // 有了这个句柄，test/plugin-boot.test.mjs 能直接把创建 agent 的路径跑一遍。
  return {
    bots,
    faults,
    state,
    internals: {
      handleInbound,
      getOrCreateAgent,
      getAccountWorkspace,
      takeIncrement,
      registeredPresets,
    },
  };
}

/**
 * 双层隐藏上下文（001 机制 1）。
 *
 * 做法：先 append 一条空 content 的 user，再立刻 replace 成真实记录。
 * 依据 dsh-session/surface.ts：
 *   "Append-origin events are that transcript's durable source material;
 *    replacement copies stay model-only."
 * ⇒ 屏幕侧保留 append 的空版本，模型侧看到 replace 后的记录。
 *
 * 两条必须成对：只 append 空不 replace，会给模型留下一条空消息（探针实测）。
 *
 * 注意：会话跑久了隐藏层会累积 —— 压缩是 P1（机制 4），P0 先不管。
 */
/**
 * 推一轮并等它真正结束。
 *
 * 踩过两个坑：
 *   ① `agent.whenIdle()` 实测 1ms 就返回，turn 根本没跑完
 *   ② 在插件 ctx 上监听 `session/event` 也收不到（scope 过滤）
 *
 * 所以用最笨但最可靠的办法：轮询 session —— 等 assistant 消息出现，
 * 并且 seq 连续两次不变（说明不再有新事件写入）。
 *
 * 单步零工具场景下，assistant 出现即代表这轮说完了。
 */
async function runTurn(ctx, agent, session, message, log) {
  const deadline = Date.now() + 90000;
  const startSeq = Number(session.seq);

  agent.followup(message);

  let lastSeq = startSeq;
  let stable = 0;
  while (Date.now() < deadline) {
    await sleep(150);

    // ⚠️ 2026-12-09 真 bug：这里原来**只**等「最后一条是 assistant」。
    //    一旦 turn 以错误结束（比如 provider 拒绝参数），永远不会有 assistant ⇒
    //    白等整整 90 秒，日志只写「turn 超时」，把真正原因埋掉。
    //
    //    真机：配置 reasoningEffort=max，而 deepseek-flash 不支持 ——
    //    每轮都在 step=0 就 error，但日志看起来像「模型不说话」。
    const ended = findTurnEndAfter(session, startSeq);
    if (ended) {
      const kind = String(ended?.reason?.kind ?? '');
      if (kind === 'error') {
        throw new Error(humanizeTurnError(ended.reason.error ?? {}));
      }
      if (kind === 'aborted' || kind === 'interrupted') {
        throw new Error(`本轮被中断（${kind}）`);
      }
      // completed / max-tokens：继续走下面的收敛判定（等 assistant 落地）
    }

    const seq = Number(session.seq);
    const msgs = safeMessages(session);

    // ⚠️ 收敛条件必须是「**最后一条消息**是 assistant」，不能是「历史上出现过 assistant」。
    // 早期写成 some(role==='assistant') ⇒ 上一轮有 assistant 就立刻判定完成，
    // 于是读到的是**上一轮的回复**，QQ 里显示的回复和 DSH 错位（差一轮）。
    //
    // ⚠️ 2026-12-15 真 bug（多步工具调用整轮回复丢失、QQ 只收到兜底「嗯」）：
    //    只判断「末条是 assistant + seq 连续两次不变」还不够 ——
    //    第 1 步 assistant(tool-call) 落地后工具要执行，seq 会稳定 300ms+，
    //    旧逻辑据此误判 turn 结束，readLastAssistant 读到没有 text 的 tool-call 消息 ⇒ 空 ⇒ 兜底。
    //    真正的最终 assistant 文本在后续 step（实测 11 秒后才到）。
    //    修复：必须以「startSeq 之后出现 turn/end」为收敛前提；ended=null 时绝不算完成。
    const last = msgs[msgs.length - 1];
    const replied = last?.role === 'assistant';

    if (ended && replied && seq === lastSeq) {
      stable += 1;
      if (stable >= 2) {
        log?.(`[turn] 收敛：seq=${seq} 消息=${msgs.length} 末条=${last.role}（已见 turn/end）`);
        return { kind: 'completed' };
      }
    } else {
      stable = 0;
    }
    lastSeq = seq;
  }
  throw new Error('turn 超时（90s 内没等到本轮 assistant 消息）');
}

/** 找 startSeq **之后**的最后一个 `turn/end` 事件（拿不到返回 null） */
function findTurnEndAfter(session, afterSeq) {
  try {
    const evs = session.snapshotEvents?.() ?? [];
    for (let i = evs.length - 1; i >= 0; i--) {
      const e = evs[i];
      if (e?.type === 'turn/end' && Number(e.seq) > Number(afterSeq)) return e;
    }
  } catch {
    /* 拿不到就当没结束 */
  }
  return null;
}

/**
 * 把 turn 错误翻成**能照着做**的话。
 *
 * 2026-12-09 真事：`reasoningEffort=max` 而 `deepseek-flash` 不支持，
 * 只回一句 `UNSUPPORTED_REASONING_EFFORT`，用户完全不知道要改哪里。
 */
function humanizeTurnError(e) {
  const msg = String(e?.message ?? '模型调用失败');
  const code = String(e?.code ?? '');
  if (code === 'UNSUPPORTED_REASONING_EFFORT' || /reasoning effort/i.test(msg)) {
    return (
      `${msg} ⇒ 把「推理强度」改成 off（群里聊天本来也不需要），或换成支持该档位的模型`
    );
  }
  if (/NO_ADAPTER|not found|unknown provider/i.test(`${code} ${msg}`)) {
    return `${msg} ⇒ 检查「模型选择」里的提供商 / 模型名是否可用`;
  }
  return code ? `${msg}（${code}）` : msg;
}

function safeMessages(session) {
  try {
    return session.deriveMessages();
  } catch {
    return [];
  }
}

function sleep(ms) {
  return new Promise((r) => {
    const t = setTimeout(r, ms);
    t.unref?.();
  });
}

/** 从 session 里取最后一条 assistant 文本 */
function readLastAssistant(ctx, agent, log) {
  try {
    const session = ctx.sessions.get(agent.id);
    if (!session) {
      log?.('[read] 拿不到 session');
      return '';
    }
    const msgs = session.deriveMessages();
    const roles = msgs.map((m) => m?.role).join(',');
    log?.(`[read] deriveMessages=${msgs.length} roles=[${roles}]`);

    // 只认「最后一条就是 assistant」。否则说明本轮还没落地，
    // 这时宁可返回空（不发消息），也不要读到上一轮的回复发出去（会错位一轮）。
    const last = msgs[msgs.length - 1];
    if (last?.role !== 'assistant') {
      log?.(`[read] 末条是 ${last?.role ?? '空'}，本轮回复尚未落地，放弃发送`);
      return '';
    }

    const text = (last.content ?? [])
      .filter((b) => b?.type === 'text')
      .map((b) => b.text)
      .join('')
      .trim();
    return text;
  } catch (e) {
    log?.(`[read] 读取失败：${e?.message ?? e}`);
  }
  return '';
}
