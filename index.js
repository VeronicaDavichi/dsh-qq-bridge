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
      const promptText = buildPrompt(msg, reason);
      const message = {
        id: `qq-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        role: 'user',
        content: [{ type: 'text', text: promptText }],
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
 * 组装本轮 user 文本。
 * P0 是单层；001 机 1 的双层（append 空 + replace）在 P0.1 升级。
 */
function buildPrompt(msg, reason) {
  const lines = [];
  lines.push(`【群聊消息】${msg.senderName || msg.senderId}：${msg.text}`);
  if (reason === 'atMention') lines.push('【现在】有人 @ 了你或引用了你的消息');
  else if (reason === 'private') lines.push('【现在】私聊消息');
  else if (reason.startsWith('keyword:')) lines.push(`【现在】提到了关键词「${reason.slice(8)}」`);
  else lines.push('【现在】群里在聊，你可以选择接一句');
  lines.push('直接说话，不要解释你在做什么。');
  return lines.join('\n');
}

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
