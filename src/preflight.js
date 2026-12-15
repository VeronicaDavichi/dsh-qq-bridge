// 配置预检（007 REQ-3 / Task 1.2）。
//
// 目标：**配置有问题时不让插件崩，也不让它「静静地什么都不做」。**
//
// 分工要说清楚：
//   - **类型错**（`probability` 填了字符串）由 DSH 的 schemastery 校验拦在插件之前，
//     插件根本没机会运行，谈不上崩 —— 所以这里不重复做类型校验。
//   - 这里管的是**「合法但不完整」**：字段类型都对，但组合起来就是跑不起来，
//     或者能跑但不是用户想要的。这类问题 schemastery 管不了，只能我们自己查。
//
// 输出是给人看的：每条都带「发生了什么 + 为什么 + 怎么修」。

import { parseMemoryTool } from './memory-tool.js';

/**
 * @typedef {object} PreflightIssue
 * @property {'error'|'warn'|'info'} level
 * @property {string} path   字段路径，方便用户定位
 * @property {string} what   发生了什么（人话）
 * @property {string} fix    怎么修
 */

/**
 * 检查配置。**纯函数**，不抛错、不改配置。
 *
 * @param {object} config  已 unwrap 的配置
 * @returns {{ issues: PreflightIssue[], blocked: boolean, summary: object }}
 *   `blocked: true` 表示按当前配置插件无法工作（调用方应提前 return）
 */
export function preflight(config) {
  /** @type {PreflightIssue[]} */
  const issues = [];
  const add = (level, path, what, fix) => issues.push({ level, path, what, fix });

  const accounts = Array.isArray(config?.accounts) ? config.accounts : [];
  const wake = config?.wake ?? {};
  const send = config?.send ?? {};
  const llm = config?.llm ?? {};

  // ── 1. 账号：没有账号 = 不工作 ─────────────────────────────
  const usable = accounts.filter((a) => a && String(a.qq ?? '').trim());
  if (usable.length === 0) {
    add(
      'error',
      'accounts',
      '没有配置任何机器人账号',
      '在 accounts 里至少填一条：qq（机器人 QQ 号）+ httpTokenRef + wsTokenRef',
    );
  }

  // ── 2. 逐账号检查 ──────────────────────────────────────────
  accounts.forEach((a, i) => {
    const at = `accounts[${i}]`;
    const qq = String(a?.qq ?? '').trim();
    if (!qq) {
      add('error', `${at}.qq`, `第 ${i + 1} 个账号没填 QQ 号`, '填 SnowLuma 里登录的那个机器人号');
      return;
    }

    const httpRef = String(a?.httpTokenRef ?? '').trim();
    const wsRef = String(a?.wsTokenRef ?? '').trim();
    const httpPlain = String(a?.httpToken ?? '').trim();
    const wsPlain = String(a?.wsToken ?? '').trim();

    // ⚠️ 最容易犯的错：两个 tokenRef 填成同一个值。
    // SnowLuma 给 HTTP 和 WS 发的是**两个不同的 token**，填混的后果是握手 1006 且没有明确报错。
    if (httpRef && wsRef && httpRef === wsRef) {
      add(
        'error',
        `${at}.wsTokenRef`,
        `账号 ${qq} 的 httpTokenRef 和 wsTokenRef 填成了同一个值（${httpRef}）`,
        'SnowLuma 的 HTTP token 和 WS token 是两个不同的值，别填混。' +
          '在 SnowLuma 的配置里分别找 OneBot HTTP 和反向 WS 的 token',
      );
    }
    // 明文 token 也同理
    if (httpPlain && wsPlain && httpPlain === wsPlain) {
      add(
        'error',
        `${at}.wsToken`,
        `账号 ${qq} 的 httpToken 和 wsToken 明文填成了同一个值`,
        '两个 token 不同；如果它们看起来一样，说明你复制错了地方',
      );
    }

    // 两个渠道都没配 → 既收不到也发不出
    if (!httpRef && !httpPlain && !wsRef && !wsPlain) {
      add(
        'error',
        `${at}.httpTokenRef`,
        `账号 ${qq} 没有任何 token`,
        '配 httpTokenRef + wsTokenRef（推荐），或直接填 httpToken + wsToken 明文',
      );
    } else {
      // 只配了一半 —— 能收不能发，或能发不能收，都要说清楚是哪一半
      if (!httpRef && !httpPlain) {
        add(
          'warn',
          `${at}.httpTokenRef`,
          `账号 ${qq} 没有 HTTP token：**能收消息但发不出去**`,
          '填 httpTokenRef（推荐 QQ_BRIDGE_HTTP_TOKEN）或 httpToken 明文',
        );
      }
      if (!wsRef && !wsPlain) {
        add(
          'warn',
          `${at}.wsTokenRef`,
          `账号 ${qq} 没有 WS token：**发得出消息但收不到**`,
          '填 wsTokenRef（推荐 QQ_BRIDGE_WS_TOKEN）或 wsToken 明文',
        );
      }
    }

    // 明文 token 泄露风险
    if (httpPlain || wsPlain) {
      add(
        'info',
        `${at}.httpToken`,
        `账号 ${qq} 用了明文 token`,
        '能跑，但明文会留在配置文件里。建议改 httpTokenRef / wsTokenRef，真值放凭证或环境变量',
      );
    }
  });

  // ── 3+4. 逐账号检查运行范围（2026-11-25 移到账号级）────────
  accounts.forEach((a, i) => {
    const qq = String(a?.qq ?? '').trim();
    if (!qq) return; // 已经在上面的 qq 检查里报过
    const at = `accounts[${i}]`;

    const groups = (Array.isArray(a?.groups) ? a.groups : [])
      .map((g) => String(g).trim())
      .filter(Boolean);
    if (groups.length === 0) {
      add(
        'warn',
        `${at}.groups`,
        `账号 ${qq} 的群白名单是空的 —— **这个账号一个群都不接管**`,
        '填要接的群号。配完 token 发现机器人不理人，多半就是这个',
      );
    }

    const priv = (Array.isArray(a?.privateAllow) ? a.privateAllow : [])
      .map((v) => String(v).trim())
      .filter(Boolean);
    if (priv.length === 0) {
      add(
        'warn',
        `${at}.privateAllow`,
        `账号 ${qq} 的私聊允许范围是空的 —— **私聊全部拒绝**`,
        '填你自己的 QQ 号（可填多个）。群聊不受影响',
      );
    }

    // 长期记忆工具（账号级、0~1 个）：静态只能查形状，是否真的加载要运行时才知道
    const mem = parseMemoryTool(a);
    if (!mem.ok) {
      add(
        'warn',
        `${at}.memoryToolName`,
        `账号 ${qq} 的长期记忆工具配置无效：${mem.reason}`,
        '类型填 mcp 或 skill、名字只填一个，或者两项都留空（未加载的名字也可以先配着，加载后生效）',
      );
    }
  });

  // ── 5. 永不唤醒组合：@ 关 + 概率 0 + 无关键词 ──────────────
  const atMention = wake.atMention !== false;
  const probability = Number(wake.probability ?? 0);
  const keywords = (wake.keywords ?? []).map((k) => String(k).trim()).filter(Boolean);
  if (!atMention && probability <= 0 && keywords.length === 0) {
    add(
      'error',
      'wake',
      '唤醒条件全关了 —— **永远不会说话**',
      '@ 唤醒开着，或概率 > 0，或配至少一个关键词（三选一）',
    );
  }

  // ── 6. 复读全开会让它变复读机 ────────────────────────────
  const repeat = config?.repeat ?? {};
  if (repeat.enabled === true && Number(repeat.rate ?? 0) >= 1) {
    add(
      'warn',
      'repeat.rate',
      '复读频率是 100% —— 每条都可能被复读',
      '调到 0.15 左右（约每 7 次给 1 次机会），否则会变成纯复读机',
    );
  }

  // ── 7. 表情系统开着但视觉模型没配 ────────────────────────
  const sticker = config?.sticker ?? {};
  if (sticker.enabled === true && !String(sticker.visionModel ?? '').trim()) {
    add(
      'info',
      'sticker.visionModel',
      '表情系统开着，但没单独指定标注模型 —— 会用聊天模型',
      '没问题；如果聊天模型不能看图，「重建描述」按钮不会出现',
    );
  }

  // ── 8. 发送相关的直觉检查 ─────────────────────────────────
  const burstMax = Number(send.burstMax ?? 1);
  const minGapMs = Number(send.minGapMs ?? 0);
  if (burstMax >= 3 && minGapMs < 200) {
    add(
      'warn',
      'send.minGapMs',
      `一次最多发 ${burstMax} 条且间隔只 ${minGapMs}ms —— 看起来像刷屏`,
      '把间隔调到 300ms 以上，或把 burstMax 降到 2',
    );
  }

  // ── 9. LLM 路由提示（不阻断，只是让用户知道插件没跟 DSH 设置走）──
  if (String(llm.provider ?? '').trim()) {
    add(
      'info',
      'llm.provider',
      `插件会强制用 ${llm.provider}${llm.model ? ` / ${llm.model}` : ''}，不跟 DSH 设置页走`,
      '想跟 DSH 设置保持一致就留空',
    );
  }

  const errors = issues.filter((i) => i.level === 'error');
  const warns = issues.filter((i) => i.level === 'warn');

  return {
    issues,
    // 有 error 级问题 ⇒ 按当前配置无法工作
    blocked: errors.length > 0,
    summary: {
      error: errors.length,
      warn: warns.length,
      info: issues.length - errors.length - warns.length,
    },
  };
}

/**
 * 把预检结果打成日志行。
 *
 * @param {ReturnType<typeof preflight>} result
 * @param {(msg: string) => void} log
 */
export function logPreflight(result, log) {
  for (const i of result.issues) {
    const tag = i.level === 'error' ? '✗' : i.level === 'warn' ? '⚠' : 'ℹ';
    log(`[preflight] ${tag} ${i.path}：${i.what}`);
    if (i.level !== 'info') log(`[preflight]     修复：${i.fix}`);
  }
  const { error, warn } = result.summary;
  if (error === 0 && warn === 0) log('[preflight] 配置检查通过');
  else log(`[preflight] 共 ${error} 个错误 / ${warn} 个警告`);
}
