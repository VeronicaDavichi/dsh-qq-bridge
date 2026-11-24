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
import { evaluateWake, isAllowed, sessionKey } from './src/wake.js';
import { injectHiddenContext, buildHiddenContext, buildTrigger, hasSystemHead } from './src/hidden.js';
import { FaultReporter } from './src/faults.js';
import { TitleManager, groupTitle } from './src/title.js';
import { ensureAccountWorkspace } from './src/workspace.js';
import path from 'node:path';

export const name = 'dsh-qq-bridge';
export const inject = ['agents', 'sessions'];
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

  if (!config?.enabled) {
    log('未启用（config.enabled=false），不接管任何消息');
    return;
  }

  const account = config.accounts?.[0];
  if (!account?.qq) {
    log('没有配置账号（accounts[0].qq 为空），退出');
    return;
  }

  const transport = new SnowLumaTransport(
    {
      wsUrl: account.wsUrl,
      httpUrl: account.httpUrl,
      accessToken: account.accessToken,
      homeDir: account.homeDir,
    },
    log,
  );

  // 故障上报（008）。SnowLuma 断开时通道不可用，所以它只会记录不会通知。
  const faults = new FaultReporter({
    transport,
    log,
    contactQQ: config.emergency?.contactQQ ?? '',
    cooldownMs: config.emergency?.cooldownMs ?? 300000,
  });

  // 连接状态变化 → 故障/恢复
  transport.onStatus(({ connected }) => {
    if (connected) faults.recover('snowluma');
    else faults.report('snowluma', 'WS 未连接，重连中');
  });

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

  /** 群名缓存：避免每次都调 get_group_info */
  const groupNames = new Map();

  /**
   * 账号的 Workspace（001 机制 6）：标题 `QQ:昵称（QQ号）`。
   * agent 创建时传 cwd 到这里，会话才会归到该 workspace 下，而不是「未分组」。
   * 延迟初始化：需要 transport 连着才能拿账号昵称。
   */
  let accountWorkspace; // undefined=未初始化, null=失败, object=就绪
  async function getAccountWorkspace() {
    if (accountWorkspace !== undefined) return accountWorkspace;
    const registry = ctx.get('workspaceRegistry');
    if (!registry) {
      log('[workspace] workspaceRegistry 还没就绪，稍后再试');
      return null; // 不缓存失败，下次再试
    }

    const login = await transport.getLoginInfo();
    const rootDir = config.runtime?.workspaceRoot || path.join(process.cwd(), 'workspaces');
    accountWorkspace = await ensureAccountWorkspace(registry, {
      rootDir,
      accountQQ: login?.qq || account.qq,
      accountName: login?.name || account.nickname || '',
      log,
    });
    return accountWorkspace;
  }

  /** 每个会话的运行态（内存，丢了就丢了 —— 不落盘是刻意的，重启即失忆） */
  const state = new Map();
  const stateOf = (key) => {
    if (!state.has(key)) state.set(key, { lastSpokeAt: 0, busy: false });
    return state.get(key);
  };

  // ── 零工具：每个 QQ agent 创建时立刻收紧可见工具 ─────────────
  // 必须在 agent/created（serial + awaited）里做，保证第一个 turn 之前生效。
  // 注意：restrict 只能在 agent.ctx 上调用，插件 ctx 会抛 "requires a scoped context"。
  ctx.on('agent/created', async ({ agent }) => {
    const id = String(agent.id ?? '');
    if (!id.startsWith('qqb-') && !id.startsWith('qqtest-')) return; // 只看 QQ 会话
    try {
      const allow = config.tools?.enabled ? config.tools.allow ?? [] : [];
      const dispose = agent.ctx.tools.restrict({ allow });
      ctx.effect(() => dispose);
      log(`[agent] ${id} 工具已收紧：${allow.length ? allow.join(',') : '零工具'}`);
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
  });

  // ── 收消息 ────────────────────────────────────────────────
  transport.onMessage((msg) => {
    void handleInbound(msg).catch((e) => log(`处理消息异常：${e?.stack ?? e}`));
  });

  async function handleInbound(msg) {
    if (!msg.text) return; // 纯图片/表情先不处理（P0）
    if (!isAllowed(msg, config)) return;

    const key = sessionKey(msg);
    const st = stateOf(key);

    // 同一会话串行，避免两个 turn 打架
    if (st.busy) {
      log(`[${key}] 忙，丢弃本条`);
      return;
    }

    const reason = evaluateWake(msg, config, st);
    if (!reason) return;

    st.busy = true;
    try {
      const agent = await getOrCreateAgent(key);
      const session = ctx.sessions.get(agent.id);
      if (!session) throw new Error('拿不到 session');

      // 首次见到这个群 → 取群名 → 会话标题「群名（群号）」
      const tm = getTitles();
      if (tm && msg.scope === 'group' && !tm.base.has(String(session.id))) {
        let name = groupNames.get(msg.targetId);
        if (!name) {
          const info = await transport.getGroupInfo(msg.targetId);
          name = info?.name || '';
          if (name) groupNames.set(msg.targetId, name);
        }
        tm.setBase(session, groupTitle(name, msg.targetId));
      }

      // ① 隐藏层：**只有 session 已经有 system 头时才注入**。
      //    在第一轮（system/message 还没写）注入 user/message 会让 session 变 corrupt，
      //    之后连恢复都失败（SessionFormatError: system/message requires a protected
      //    first surface head）。第一轮就把记录合并进触发句。
      const layered = hasSystemHead(session);
      if (layered) {
        injectHiddenContext(session, buildHiddenContext(msg));
      } else {
        log(`[${key}] 首轮，用单层（不注入隐藏层，避免破坏 session 格式）`);
      }

      // ② 再推触发消息（这条两边都看得到）
      const triggerText = layered
        ? buildTrigger(msg, reason)
        : `${buildHiddenContext(msg)}\n${buildTrigger(msg, reason)}`;

      const message = {
        id: `qq-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        role: 'user',
        content: [{ type: 'text', text: triggerText }],
        source: { kind: 'user' },
      };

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

      const reply = readLastAssistant(ctx, agent, log);
      if (!reply) {
        log(`[${key}] 没有产出回复`);
        return;
      }
      // 演练模式：走完整个流程但不动真格 —— 用于和旧桥接并存时验证
      if (config.runtime?.dryRun) {
        log(`[${key}] [dryRun] 本应发送：${reply.slice(0, 60)}${reply.length > 60 ? '…' : ''}`);
        st.lastSpokeAt = Date.now();
        return;
      }

      await transport.sendText(msg.scope, msg.targetId, reply);
      st.lastSpokeAt = Date.now();
      faults.recover('llm'); // 能发出回复 ⇒ LLM 通路正常
      getTitles()?.setWarn(session, false);
      log(`[${key}] 已回复 ${reply.length} 字`);
    } catch (e) {
      // 不当众出丑（008）：错误只进日志，不发到 QQ
      const detail = String(e?.message ?? e);
      log(`[${key}] 本轮失败：${detail}`);

      // 只在「疑似 LLM 通路故障」时上报 —— 单条消息发送失败不算系统故障
      if (/turn 超时|llm|model|模型|provider/i.test(detail)) {
        faults.report('llm', `${key}: ${detail}`);
        // 009：会话名加 ⚠️ 前缀（主人扫一眼就能发现这个群出问题）
        if (session) getTitles()?.setWarn(session, true);
      }
    } finally {
      st.busy = false;
    }
  }

  async function getOrCreateAgent(key) {
    const sessionId = encodeSessionId(key, config.runtime?.sessionPrefix);
    const live = ctx.agents.get(sessionId);
    if (live) {
      // 活着的 agent 也补一次 attach —— 覆盖「workspace 后建」和「上次没 attach 成功」
      const wsLive = await getAccountWorkspace();
      if (wsLive?.workspace && typeof wsLive.workspace.attachSession === 'function') {
        try {
          await wsLive.workspace.attachSession(live.id);
        } catch {
          /* 已经 attach 过会抛，忽略 */
        }
      }
      return live;
    }

    const agentOptions = {
      provider: config.llm?.provider || undefined,
      model: config.llm?.model || undefined,
      reasoningEffort: config.llm?.reasoningEffort || undefined,
    };

    // cwd 决定 session 归到哪个 Workspace；拿不到就退回「未分组」
    const ws = await getAccountWorkspace();
    const meta = ws?.dir ? { cwd: ws.dir } : {};

    // 先尝试 create；如果 session 已存在（上一次运行留下 / 别的实例建过），
    // 改用 resume 接管，而不是直接失败。
    let handle;
    try {
      handle = await ctx.agents.create({ sessionId, agentOptions, meta });
      log(`[${key}] 新建 agent ${sessionId}${ws ? ` @ ${ws.title}` : ''}`);
    } catch (e) {
      const msg = String(e?.message ?? e);
      if (!msg.includes('already exists')) throw e;
      handle = await ctx.agents.resume({ resumeSessionId: sessionId, agentOptions });
      log(`[${key}] 接管已有 agent ${sessionId}`);
    }

    // ⚠️ ctx.effect(callback) 会**执行** callback，callback 的返回值才是清理函数。
    // 写成 `ctx.effect(() => handle.dispose())` 会在创建后立刻 dispose ——
    // 表现为 followup 的消息进 inbox 后马上 outcome:"canceled"，turn 永远不启动。
    ctx.effect(() => () => handle.dispose());

    // workspace 的 sessionIds 不会因为 cwd 匹配就自动填充（实测为空），
    // 必须显式 attach，会话才会出现在那个分组下而不是「未分组」。
    if (ws?.workspace && typeof ws.workspace.attachSession === 'function') {
      try {
        await ws.workspace.attachSession(handle.agent.id);
      } catch (e) {
        log(`[${key}] attachSession 失败：${e?.message ?? e}`);
      }
    }

    return handle.agent;
  }

  // ── 生命周期 ──────────────────────────────────────────────
  ctx.effect(() => {
    transport.connect().catch((e) => log(`连接失败：${e?.message ?? e}`));
    return () => {
      void transport.disconnect();
    };
  });

  // 健康快照挂到插件 ctx 上，未来的配置页 / 诊断命令通过它读
  // （008 的「Agent 内报错」可视化落点）
  try {
    ctx.provide?.('qqBridgeHealth', () => faults.snapshot());
    ctx.set?.('qqBridgeHealth', () => faults.snapshot());
  } catch {
    /* 拿不到就算了，日志里也有 */
  }

  const emergencyOn = config.emergency?.contactQQ ? `已配置（${config.emergency.contactQQ}）` : '未配置';
  log(
    `已启动：账号 ${account.qq}，允许群 ${JSON.stringify(config.runtime?.groupAllow ?? [])}，` +
      `紧急联络人 ${emergencyOn}，模式 ${config.runtime?.dryRun ? '演练' : '实际发送'}`,
  );
}

/** group:123 → qqb-g-123（001 的会话 id 契约，MCP 工具靠它绑定） */
function encodeSessionId(key, prefix = 'qqb-') {
  const [scope, id] = key.split(':');
  return `${prefix}${scope === 'group' ? 'g' : 'p'}-${id}`;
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
    const seq = Number(session.seq);
    const msgs = safeMessages(session);

    const hasAssistant = msgs.some((m) => m?.role === 'assistant');
    if (hasAssistant && seq === lastSeq) {
      stable += 1;
      if (stable >= 2) {
        log?.(`[turn] 收敛：seq=${seq} 消息=${msgs.length}`);
        return { kind: 'completed' };
      }
    } else {
      stable = 0;
    }
    lastSeq = seq;
  }
  throw new Error('turn 超时（90s 内没等到 assistant 消息）');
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
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m?.role !== 'assistant') continue;
      const text = (m.content ?? [])
        .filter((b) => b?.type === 'text')
        .map((b) => b.text)
        .join('')
        .trim();
      if (text) return text;
    }
  } catch (e) {
    log?.(`[read] 读取失败：${e?.message ?? e}`);
  }
  return '';
}
