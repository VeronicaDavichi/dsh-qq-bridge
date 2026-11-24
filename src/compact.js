// 上下文压缩（001 机制 4）。
//
// 触发：用量 > contextWindow × thresholdRatio（默认 0.75）
// 目标：压到 contextWindow × targetRatio（默认 0.3）
//
// 为什么压到 30%：压缩本身要重建历史（一次全量 cacheMiss + 摘要成本），
// 压一次就要管很久才划算。压到 50% 意味着刚压完不久又要压 —— 频繁压缩比不压更贵。
//
// ⚠️ 只能**单节点逐个 replace**：range replace 会跨过 assistant 节点，
// 而 assistant 不能 replace（SessionFormatError: embeds its source stream）。

/** 隐藏层节点的 id 前缀（见 hidden.js） */
const HIDDEN_PREFIX = 'qq-hidden-';

/**
 * 读当前上下文用量。
 * @param {object} session
 * @returns {{used: number, window: number} | null}
 */
/**
 * 读当前上下文用量。
 *
 * @param {object} session
 * @param {(msg: string) => void} [log]  诊断输出（读不到原因时会说清楚）
 * @returns {{used: number, window: number} | null}
 */
export function readUsage(session, log) {
  const say = log ?? (() => {});
  let window = 0;
  try {
    const ctx = session.requestContext?.();
    window = Number(ctx?.contextWindow ?? 0);
    if (!window) {
      const hasMethod = typeof session.requestContext === 'function';
      say(
        `[compact] 读不到 contextWindow：requestContext ${hasMethod ? '存在' : '不存在'}，` +
          `返回值 ${ctx === undefined ? 'undefined' : JSON.stringify(ctx).slice(0, 160)}`,
      );
      return null;
    }
  } catch (e) {
    say(`[compact] requestContext 抛错：${e?.message ?? e}`);
    return null;
  }

  // 最近一次 assistant/message 的 usage 才是「真实上下文长度」
  let used = 0;
  try {
    const events = session.snapshotEvents();
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i];
      if (ev?.type !== 'assistant/message') continue;
      const u = ev.data?.usage;
      if (!u) continue;
      used = (u.inputTokens ?? 0) + (u.cacheReadTokens ?? 0);
      break;
    }
  } catch (e) {
    say(`[compact] snapshotEvents 抛错：${e?.message ?? e}`);
    return null;
  }

  if (used <= 0) {
    say(`[compact] 窗口 ${window} 但还没有 assistant usage`);
    return null;
  }
  return { used, window };
}

/**
 * 找出可压缩的隐藏层节点（从最旧到最新）。
 *
 * 只压 `qq-hidden-` 开头的 user 节点 —— 那是桥接自己注入的聊天记录，
 * 换掉不影响真实对话。用户自己发的消息、assistant 回复都不动。
 *
 * @param {object} session
 * @returns {Array<number>} 节点 seq 列表（旧 → 新）
 */
export function collectHiddenNodes(session) {
  const out = [];
  try {
    for (const seq of session.surface.nodes) {
      const ev = session.eventAt?.(seq);
      if (!ev) continue;
      if (ev.type !== 'user/message') continue;
      const id = String(ev.data?.id ?? '');
      if (!id.startsWith(HIDDEN_PREFIX)) continue;
      out.push({ seq, chars: estimateChars(ev.data) });
    }
  } catch {
    return [];
  }
  return out;
}

function estimateChars(data) {
  let n = 0;
  for (const block of data?.content ?? []) {
    if (block?.type === 'text') n += String(block.text ?? '').length;
  }
  return n;
}

/**
 * 把一条隐藏层节点替换成一行摘要。
 * @param {object} session
 * @param {number} seq
 * @param {string} summary
 */
export function replaceWithSummary(session, seq, summary) {
  session.append(
    'user/message',
    {
      id: `${HIDDEN_PREFIX}summary-${seq}-${Date.now()}`,
      role: 'user',
      source: { kind: 'user' },
      content: [{ type: 'text', text: summary }],
    },
    {
      surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq },
      sourceEventSeqs: [seq],
    },
  );
}

/**
 * 规则的摘要文案（零成本）。
 * @param {number} count 被合并的条数
 * @param {string} sample 最后一条的片段
 */
export function ruleSummary(count, sample) {
  const tail = String(sample ?? '').trim().slice(0, 40);
  if (!count) return '（更早的闲聊已省略）';
  return tail
    ? `（更早的 ${count} 段已省略；最后一次是「${tail}」）`
    : `（更早的 ${count} 段已省略）`;
}

/**
 * 检查并执行压缩。
 *
 * ⚠️ 重要约束（2026-11-24 实战踩到）：`usage` 来自**最近一次 assistant/message**，
 * 它是「上一次请求的真实 token」。压缩后 surface 变了，但这个 usage 不会立刻变。
 * 如果在同一个 usage 上反复调用，会把已经压成摘要的节点**再压一遍**（无意义但会持续累积摘要）。
 *
 * 所以调用方必须持有 `lastCompactedUsage`：同一个 usage 值只压一次，
 * 等下一轮产生了新的 usage（真实反映压缩结果）才允许再压。
 *
 * @param {object} session
 * @param {object} opts
 * @param {number} [opts.thresholdRatio=0.75]
 * @param {number} [opts.targetRatio=0.3]
 * @param {number} [opts.thresholdTokensOverride=0]  非 0 时用它当绝对阈值（测试用）
 * @param {number} [opts.tokensPerChar=0.84]         估算用（实测 1 万中文 ≈ 8400 tok）
 * @param {number} [opts.lastCompactedUsage=0]       上次压缩时的 usage 值（防重复压）
 * @param {Function} [opts.log]
 * @returns {{compressed: number, before: number, after: number, target: number, trigger: number} | null}
 *          没触发返回 null
 */
export function maybeCompact(session, opts = {}) {
  const log = opts.log ?? (() => {});
  const thresholdRatio = opts.thresholdRatio ?? 0.75;
  const targetRatio = opts.targetRatio ?? 0.3;
  const override = Number(opts.thresholdTokensOverride ?? 0);
  const tokensPerChar = opts.tokensPerChar ?? 0.84;
  const lastCompactedUsage = Number(opts.lastCompactedUsage ?? 0);

  const usage = readUsage(session, log);
  if (!usage) return null;

  const trigger = override > 0 ? override : Math.floor(usage.window * thresholdRatio);
  const target = override > 0
    ? Math.floor(override * (targetRatio / thresholdRatio)) // 覆盖时按比例缩目标
    : Math.floor(usage.window * targetRatio);

  if (usage.used <= trigger) return null;

  // 同一个 usage 已经压过了 ⇒ 说明压缩效果还没体现在真实请求里，等下一轮
  if (lastCompactedUsage > 0 && usage.used === lastCompactedUsage) {
    log(`[compact] usage ${usage.used} 已压过，等下一轮真实数据`);
    return null;
  }

  log(`[compact] 用量 ${usage.used} > 触发线 ${trigger}（窗口 ${usage.window}）→ 压到 ${target}`);

  const nodes = collectHiddenNodes(session);
  if (nodes.length < 2) {
    log(`[compact] 可压节点只有 ${nodes.length} 个，跳过`);
    return null;
  }

  let used = usage.used;
  let compressed = 0;
  // 从最旧的开始压，保留最新的对话
  for (const node of nodes) {
    if (used <= target) break;
    if (compressed >= nodes.length - 1) break; // 至少留一条最新的

    const summary = ruleSummary(1, '');
    try {
      replaceWithSummary(session, node.seq, summary);
      compressed += 1;
      // 估算：原文字数 → token，减去摘要（约 30 字）
      const saved = Math.max(0, Math.round((node.chars - 30) * tokensPerChar));
      used -= saved;
    } catch (e) {
      log(`[compact] 节点 ${node.seq} 替换失败：${e?.message ?? e}`);
      break;
    }
  }

  log(`[compact] 压了 ${compressed} 条，估算剩余 ${used} tok（目标 ${target}）`);
  return { compressed, before: usage.used, after: used, target, trigger };
}
