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
import { injectHiddenContext, buildHiddenContext, buildTrigger } from './src/hidden.js';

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
    if (!id.startsWith('qqb-')) return; // 只看 QQ 会话
    try {
      const allow = config.tools?.enabled ? config.tools.allow ?? [] : [];
      const dispose = agent.ctx.tools.restrict({ allow });
      ctx.effect(() => dispose);
      log(`[agent] ${id} 工具已收紧：${allow.length ? allow.join(',') : '零工具'}`);
    } catch (e) {
      log(`[agent] ${id} restrict 失败：${e?.message ?? e}`);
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

      // ① 先造隐藏层：append 空 → replace 成真实记录
      //    UI 看到的是那条「空」的，模型看到 replace 后的完整记录（001 机制 1）
      injectHiddenContext(session, buildHiddenContext(msg));

      // ② 再推一条干净的触发消息（这条两边都看得到）
      const message = {
        id: `qq-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        role: 'user',
        content: [{ type: 'text', text: buildTrigger(msg, reason) }],
        source: { kind: 'user' },
      };

      log(`[${key}] 唤醒（${reason}）→ followup`);
      agent.followup(message);
      await agent.whenIdle();

      const reply = readLastAssistant(ctx, agent);
      if (!reply) {
        log(`[${key}] 没有产出回复`);
        return;
      }
      await transport.sendText(msg.scope, msg.targetId, reply);
      st.lastSpokeAt = Date.now();
      log(`[${key}] 已回复 ${reply.length} 字`);
    } catch (e) {
      // 不当众出丑（008）：错误只进日志，不发到 QQ
      log(`[${key}] 本轮失败：${e?.message ?? e}`);
    } finally {
      st.busy = false;
    }
  }

  async function getOrCreateAgent(key) {
    const sessionId = encodeSessionId(key);
    const live = ctx.agents.get(sessionId);
    if (live) return live;

    const handle = await ctx.agents.create({
      sessionId,
      agentOptions: {
        provider: config.llm?.provider || undefined,
        model: config.llm?.model || undefined,
        reasoningEffort: config.llm?.reasoningEffort || undefined,
      },
    });
    ctx.effect(() => handle.dispose());
    log(`[${key}] 新建 agent ${sessionId}`);
    return handle.agent;
  }

  // ── 生命周期 ──────────────────────────────────────────────
  ctx.effect(() => {
    transport.connect().catch((e) => log(`连接失败：${e?.message ?? e}`));
    return () => {
      void transport.disconnect();
    };
  });

  log(`已启动：账号 ${account.qq}，允许群 ${JSON.stringify(config.runtime?.groupAllow ?? [])}`);
}

/** group:123 → qqb-g-123（001 的会话 id 契约，MCP 工具靠它绑定） */
function encodeSessionId(key) {
  const [scope, id] = key.split(':');
  return `qqb-${scope === 'group' ? 'g' : 'p'}-${id}`;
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
/** 从 session 里取最后一条 assistant 文本 */
function readLastAssistant(ctx, agent) {
  try {
    const session = ctx.sessions.get(agent.id);
    if (!session) return '';
    const msgs = session.deriveMessages();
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
  } catch {
    /* 读不到就当没回复 */
  }
  return '';
}
