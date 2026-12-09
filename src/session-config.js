// 会话级配置：字段白名单、三层合并、版本迁移（002 Task 1.1~1.3）。
//
// **纯函数模块**，不碰数据库、不碰 Cordis —— 这样能脱离运行环境单测。
// DB 读写在同目录的 `session-config-db.js`。
//
// 三层继承（design.md）：
//     全局默认（插件 Config）
//       └─ 账号级（accounts[i]）
//            └─ 会话级（本模块，per-session）
//                 effective = session ?? account ?? global
//
// ⚠️ 合并是**逐字段**的，不是整个对象替换。否则「只覆盖了概率」的会话
// 会把账号级的其它字段也一起盖成默认值。

/** 当前 schema 版本。字段增删语义变化时 +1，并在 migrate 里补分支。 */
// v2：004 加了三个 recall 开关（recallOnPrivate / recallOnAddress / recallOnInitiative）
// v3：2026-12-09 加了「观察模式」四个字段（只看不回复 + 攒批写记忆）
// v4：2026-12-09 加了「反思」五个字段（喜恶打分 + 人设自改 + 通知）
export const SCHEMA_VERSION = 4;

/**
 * 字段定义。
 *
 * `say` 是给 UI 用的**人话说明**（007 立下的规矩：每个字段都要说清
 * 「这是什么 / 推荐值 / 改了会怎样」，不允许只写字段名）。
 *
 * @param {string} group   分组（UI 按此分 Section）
 * @param {string} type    'boolean' | 'number' | 'string' | 'enum' | 'string[]' | 'skillMap'
 *   `skillMap` 是 `Record<string,string>`，**三层合并要键级**（见 effective 里的分支）
 * @param {*} def          默认值
 * @param {string} say     人话说明
 * @param {object} [extra] 额外约束（min/max/values/rejectEmpty）
 */
const F = (group, type, def, say, extra = {}) => ({ group, type, default: def, say, ...extra });

/**
 * 会话级可配字段（白名单）。
 *
 * ⚠️ **不在这里的字段一律写不进来**（sanitize 会丢弃）。
 * 连接参数（wsUrl/httpUrl/token）和 LLM 模型（provider/model）刻意排除 ——
 * 那些改错一个整个账号就连不上，不该在「某个群」的页面上出现。
 */
export const SESSION_FIELDS = {
  // ── 触发源：什么样的消息算「叫到了」 ──
  atMention: F('触发', 'boolean', true, '被 @ 时算不算唤起它'),
  nameMention: F('触发', 'boolean', true, '消息里出现它的名字时算不算唤起'),
  // 2026-12-07 接上了：transport 现在处理 notice/notify/poke 并交给 evaluateWake。
  //
  // ⚠️ **默认 false**（和 atMention 默认开相反）。理由：
  //    拍一拍在群里太常见，默认响应会变很吵；而且这是新加的行为，
  //    老配置没这个字段，默认沉默才不会突然改变群里的观感。
  //    要开就是「我心里有数」的主动选择。
  poke: F('触发', 'boolean', false, '被拍一拍时算不算唤起它（默认关：拍一拍太常见，开了会比较吵）'),

  // ── 关键词 ──
  keywords: F('关键词', 'string[]', [], '出现这些词就唤起它'),
  keywordProbability: F('关键词', 'number', 0.02, '关键词命中后真的接话的概率', {
    min: 0,
    max: 1,
    step: 0.01,
  }),

  // ── 概率 ──
  //
  // 2026-11-26 改动（主人要求）：原来「群友在提问时算不算唤起」和
  // 「任何消息都唤起」是**全有全无的开关**，一开就 100% 接话。
  // 主人说「概率里面应当有这两个的概率，独立于普通消息」——
  // 所以它们从 boolean 变成各自的概率，与「普通消息概率」并列。
  //
  // **默认 0 = 关**，所以老配置的行为完全不变（原来两个 boolean 默认也是 false）。
  // 填 1 = 100%，等于原来打开开关的效果。
  probability: F('概率', 'number', 0.01, '普通消息被随机接话的概率', {
    min: 0,
    max: 1,
    step: 0.01,
  }),
  questionProbability: F('概率', 'number', 0, '群友提问时真的接话的概率（消息里带问号才算；0 = 不接）', {
    min: 0,
    max: 1,
    step: 0.01,
  }),
  anyMessageProbability: F('概率', 'number', 0, '任何消息都随机接话的概率（拉满等于活跃模式，很吵）', {
    min: 0,
    max: 1,
    step: 0.01,
  }),

  // ── 成员 ──
  speakerIds: F('成员', 'string[]', [], '这些人的发言必唤起它'),

  // ── 节奏 ──
  // ⚠️ 2026-11-25 核实：消息合并窗口这层目前**没有实现**（连全局配置都没这个字段），
  //    所以它只保存不生效。要做的话得在 transport 收消息那侧加攒批逻辑。
  batchWindowMs: F('节奏', 'number', 15000, '⚠️ 预留：把连续几条消息合并成一轮的窗口（当前版本仅保存）', {
    min: 5000,
    max: 120000,
    step: 1000,
    unit: 'ms',
  }),
  cooldownMs: F('节奏', 'number', 60000, '两次主动发言之间的最小间隔（毫秒）', {
    min: 0,
    max: 3600000,
    step: 1000,
    unit: 'ms',
  }),

  // ── 潜水 ──
  // ⚠️ 默认必须是 `active`：如果默认 `diving`（「不主动搭话」），
  //    那么不配任何东西的用户会**永远不主动说话** —— 那是行为回退。
  //    `diving` 只在用户显式选了才生效。
  mode: F('潜水', 'enum', 'active', '活跃=会按概率主动接话；潜水=只在被叫到时才说话', {
    values: ['diving', 'active'],
  }),
  // 2026-12-07 接上了（`wake.js` 里按 `st.divingSince` 计时）。
  //
  // ⚠️ `infinite` 默认 **true** = 潜到永远 = **与以前行为完全一致**。
  //    只有显式关掉它，`sleepMs` 才会起效（到点自动醒）。
  infinite: F(
    '潜水',
    'boolean',
    true,
    '潜水是否无限期（关掉它才会用下面的时长，到点自动醒）',
  ),
  sleepMs: F(
    '潜水',
    'number',
    3600000,
    '潜水多久后自动醒（只在「无限期」关掉时生效；默认 1 小时）',
    {
    min: 60000,
    max: 86400000,
    step: 60000,
    unit: 'ms',
  }),

  // ── 响应方式 ──
  burstMax: F('响应', 'number', 2, '一次最多连着发几条', { min: 1, max: 8, step: 1 }),
  // 2026-12-07：前两个**已接上发送链路**（之前只看全局 `config.sticker.*`，
  // 群配置页里调了没反应）。第三个（adaptive）仍是真·未实现 —— 保留标注。
  stickerEnabled: F(
    '响应',
    'boolean',
    true,
    '这个群允不允许发表情（关掉 = 这个群一张都不发，别的群不受影响）',
  ),
  stickerRate: F(
    '响应',
    'number',
    0.2,
    '这个群多大概率顺带发一张表情（0 = 只说话不发图）',
    {
      min: 0,
      max: 1,
      step: 0.01,
    },
  ),
  stickerAdaptive: F(
    '响应',
    'boolean',
    false,
    '⚠️ 预留：按对方语气自动挑表情（当前版本仅保存，挑图仍走场景检索）',
  ),
  // ⚠️ 不允许空数组：空了就没兜底话，会绕过「唤醒必说」（见 design.md）
  fallbackReplies: F('响应', 'string[]', ['嗯', '在', '咋了', '？'], '模型说不出话时用它兜底（不能为空）', {
    rejectEmpty: true,
  }),

  // ── 工具（MCP 可见性）──
  mcpAllow: F('工具', 'string[]', [], '只保留这些 MCP（空=不限制）'),
  mcpDeny: F('工具', 'string[]', [], '屏蔽这些 MCP（优先于 allow）'),
  // 003：每个 MCP 一句话「在这个群该拿它做什么」。
  // 键是 MCP server 名，值是一句话（≤80 字符，超出会截）。
  // 空串 = 明确不要这句（不回落内置默认）；没这个键 = 用内置默认。
  mcpSkills: F('工具', 'skillMap', {}, '每个 MCP 一句话：在这个群该拿它做什么（留空=用内置默认）'),

  // ── 观察（2026-12-09 主人要求）──
  //
  // 原话：「加一个群级配置，只看消息不回复，看完的消息自己决定要不要存进记忆库」
  // 追问后拍板：半小时一次、打包看消息、纯静默、用当前记忆库。
  observeOnly: F(
    '观察',
    'boolean',
    false,
    '只看消息不回复（纯静默：不回话 / 不发表情 / 不复读 / 不回顾）',
  ),
  observeEveryMs: F(
    '观察',
    'number',
    1800000,
    '多久把攒的消息打包判一次「有没有值得记的」（默认半小时）',
    {
      min: 60000,
      max: 86400000,
      step: 60000,
      unit: 'ms',
    },
  ),
  observeMaxMessages: F(
    '观察',
    'number',
    200,
    '攒到多少条就提前判一次（防止一小时内堆几千条撑爆输入）',
    {
      min: 10,
      max: 2000,
      step: 10,
    },
  ),
  observeStoreMemory: F(
    '观察',
    'boolean',
    true,
    '判出来值得记的，写进记忆库（关掉 = 只判不写，日志里能看到内容）',
  ),

  // ── 反思（2026-12-09 主人要求）──
  //
  // 原话：「给一个 ai 能否修改自己人设卡的口子，然后给一个给 ai 对用户/事件打喜恶的口子」
  // 拍板：后台定期反思；人设自改的「要不要人确认」是配置项；改完通知紧急联系人并带 diff。
  reflectEnabled: F(
    '反思',
    'boolean',
    false,
    '定期反思：给相关的人打喜恶分，并（可选）改自己的人设',
  ),
  reflectEveryMs: F(
    '反思',
    'number',
    1800000,
    '多久反思一次（默认半小时）',
    { min: 300000, max: 86400000, step: 60000, unit: 'ms' },
  ),
  reflectMaxMessages: F(
    '反思',
    'number',
    200,
    '攒到多少条就提前反思一次',
    { min: 10, max: 2000, step: 10 },
  ),
  reflectSyncAttention: F(
    '反思',
    'boolean',
    true,
    '把喜恶换算成关注度写进记忆库（关注度 = abs(喜恶+0.25)/1.25）',
  ),
  personaAutoApply: F(
    '反思',
    'boolean',
    false,
    '人设自改是否直接生效（关掉 = 只写草稿并通知你，等人确认）',
  ),

  // ── 上下文 ──
  // ⚠️ 2026-11-25 核实：上下文裁剪目前走全局的 context.thresholdRatio / targetRatio
  //    （按 token 比例压缩），和下面这两个字段**语义不同**，也没接过来。
  //    所以它们当前只保存不生效。
  contextMaxBlocks: F('上下文', 'number', 12, '⚠️ 预留：喂给模型的历史消息块数上限（当前版本仅保存）', {
    min: 2,
    max: 100,
    step: 1,
  }),
  contextMaxChars: F('上下文', 'number', 8000, '⚠️ 预留：喂给模型的历史字符数上限（当前版本仅保存）', {
    min: 1000,
    max: 50000,
    step: 500,
  }),

  // ── 调试（002 新增，见 design-debug.md）──
  debugLevel: F('调试', 'enum', 'off', '记录每轮真实 prompt 的详细程度（off 不记录，trace 全量）', {
    values: ['off', 'info', 'debug', 'trace'],
  }),

  // ── 记忆（004 新增，见 specs/004-memory-recall-injection）──
  //
  // 为什么按「谁发起这段对话」分三组、不给 7 个唤醒原因各一个开关：
  // 后者会变成一排没人看得懂的复选框。三组一眼就懂：
  //   「别人问我 → 查」「我自己找话 → 查不查」
  //
  // 默认 true/true/false 的理由：前三类记忆最可能派上用场；
  // 后三类是我自己找话说，翻旧账反而容易突兀。
  recallOnPrivate: F('记忆', 'boolean', true, '私聊时查不查长期记忆'),
  recallOnAddress: F(
    '记忆',
    'boolean',
    true,
    '被 @ / 被叫名字 / 指定成员发言时查不查长期记忆',
  ),
  recallOnInitiative: F(
    '记忆',
    'boolean',
    false,
    '我自己主动插话（提问 / 任意消息 / 概率）时查不查长期记忆',
  ),

  // ── 回顾（012 新增，见 specs/012-group-vibe-recap）──
  //
  // 机器人睡了一觉刚醒时，先花一次极便宜的小调用把「气氛 + 话题」总结出来，
  // 塞进这一轮的**隐藏层**上下文（群友看不到）。
  //
  // 两个上限都是**硬夹紧**的（见 src/recap.js 的 CLAMPS）：
  // 条数 5–200（正好等于 QQ 历史 API 的上限 200），时间 10–360 分钟。
  // 有人直接改 YAML 写 100000 也不会真去拉 10 万条。
  recapEnabled: F('回顾', 'boolean', true, '睡醒后先补一段「刚才群里什么气氛、在聊什么」当背景'),
  recapSleepMinutes: F('回顾', 'number', 30, '多久没活动算「睡了一觉」（分钟，30–240）', {
    min: 30,
    max: 240,
    step: 10,
    unit: '分钟',
  }),
  recapMaxCount: F('回顾', 'number', 50, '最多看多少条历史（5–200；QQ 接口本身上限 200）', {
    min: 5,
    max: 200,
    step: 5,
  }),
  recapMaxAgeMinutes: F('回顾', 'number', 60, '最多往前看多少分钟的历史（10–360）', {
    min: 10,
    max: 360,
    step: 10,
    unit: '分钟',
  }),
  recapMaxTokens: F('回顾', 'number', 200, '总结那一次调用最多生成多少 token（60–400）', {
    min: 60,
    max: 400,
    step: 20,
  }),
};

/** UI 分组顺序（保持与 design.md 的 Section 一致） */
export const FIELD_GROUPS = [
  '触发',
  '关键词',
  '概率',
  '成员',
  '节奏',
  '潜水',
  '响应',
  '工具',
  '记忆',
  '观察',
  '上下文',
  '调试',
  '回顾',
  '反思',
];

/** 默认值（扁平） */
export const DEFAULTS = Object.freeze(
  Object.fromEntries(Object.entries(SESSION_FIELDS).map(([k, v]) => [k, v.default])),
);

/** 白名单集合（判定用，避免每次 Object.keys） */
const ALLOWED = new Set(Object.keys(SESSION_FIELDS));

// ────────────────────────────────────────────────────────────
// Task 1.1：sanitize —— 白名单 + 类型 + 范围 + 互斥校验
// ────────────────────────────────────────────────────────────

/**
 * 把一个「用户提交的 patch」洗成合法 patch。
 *
 * 三条规矩（对应 REQ-4）：
 *   1. **白名单外字段直接丢弃**（`wsUrl` / `llm.model` 这类写不进来）
 *   2. 类型不符 → 丢弃该字段并记录（不整包拒绝，避免一个手误全丢）
 *   3. 越界数字 → **夹紧**而不是丢弃（用户拖到 1.5 应该得到 1，不是被无视）
 *
 * **删除语义**：`null` 表示「删掉这个字段的会话覆盖」（恢复继承）。
 * 为什么用 `null` 而不是 `undefined`：JSON 里没有 `undefined`，
 * 前端 `JSON.stringify({a: undefined})` 得到 `"{}"` —— 字段会静默消失，
 * 后端根本看不到「用户想删 a」。用 `null` 才能明确表达意图。
 *
 * @param {object} patch
 * @returns {{ patch: object, deletions: string[], dropped: Array<{key:string,reason:string}>, errors: string[] }}
 *   `errors` 是**必须整包拒绝**的问题（空兜底话术、MCP 重叠）
 */
export function sanitize(patch) {
  const out = {};
  /** 要删除的覆盖（本次提交里写了 null 的白名单字段） */
  const deletions = [];
  const dropped = [];
  const errors = [];

  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { patch: out, deletions, dropped, errors: ['提交的 patch 不是对象'] };
  }

  for (const [key, raw] of Object.entries(patch)) {
    // ① 白名单
    if (!ALLOWED.has(key)) {
      dropped.push({ key, reason: '不在会话级白名单里（可能是全局或账号级字段）' });
      continue;
    }
    // ② null = 删掉该字段的覆盖（恢复继承）
    if (raw === null) {
      deletions.push(key);
      continue;
    }
    // ③ 显式 undefined 当没传（兼容旧前端）
    if (raw === undefined) continue;

    const spec = SESSION_FIELDS[key];
    const r = coerce(key, spec, raw);
    if (r.drop) {
      dropped.push({ key, reason: r.reason });
      continue;
    }
    out[key] = r.value;
  }

  // ③ 跨字段校验（必须整包拒绝的那类）
  if (out.fallbackReplies !== undefined) {
    const list = out.fallbackReplies;
    if (!Array.isArray(list) || list.length === 0) {
      errors.push('兜底话术不能为空 —— 空了「唤醒了必说」就失效了');
    }
  }
  if (out.mcpAllow !== undefined && out.mcpDeny !== undefined) {
    const allow = new Set(out.mcpAllow);
    const both = out.mcpDeny.filter((n) => allow.has(n));
    if (both.length) {
      errors.push(`这些 MCP 同时出现在 allow 与 deny 里：${both.join(', ')}（只能选一边）`);
    }
  }

  return { patch: out, deletions, dropped, errors };
}

/**
 * 单字段类型/范围归一。
 * @returns {{ value?: *, drop?: boolean, reason?: string }}
 */
function coerce(key, spec, raw) {
  const { type } = spec;
  if (type === 'boolean') {
    if (typeof raw === 'boolean') return { value: raw };
    // 容忍 'true'/'false' 字符串（UI 有时会传）
    if (raw === 'true') return { value: true };
    if (raw === 'false') return { value: false };
    return { drop: true, reason: `应为布尔，收到 ${typeof raw}` };
  }
  if (type === 'number') {
    const n = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(n)) return { drop: true, reason: `应为数字，收到 ${String(raw)}` };
    let v = n;
    if (spec.min !== undefined && v < spec.min) v = spec.min;
    if (spec.max !== undefined && v > spec.max) v = spec.max;
    if (spec.step === 1) v = Math.round(v);
    return { value: v };
  }
  if (type === 'enum') {
    const s = String(raw);
    if (!spec.values.includes(s)) return { drop: true, reason: `只能是 ${spec.values.join(' / ')}，收到「${s}」` };
    return { value: s };
  }
  if (type === 'string') {
    return { value: String(raw) };
  }
  // 003：Record<string,string>。值做清洗（单行化 + 剔控制符 + 截 80），与运行时一致。
  // 这里刻意**不** import mcp-skill.js —— session-config 是纯配置模块，
  // 保持零依赖更好测；清洗规则用最小实现，运行时的 sanitizeSkill 会再过一遍。
  if (type === 'skillMap') {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      return { drop: true, reason: '应为「MCP 名 → 一句话」的对象' };
    }
    /** @type {Record<string,string>} */
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
      const key = String(k ?? '').trim().slice(0, 64);
      if (!key) continue;
      const val = String(v ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
      if (!val) { out[key] = ''; continue; }
      out[key] = val;
    }
    return { value: out };
  }
  if (type === 'string[]') {
    if (!Array.isArray(raw)) return { drop: true, reason: '应为数组' };
    const list = raw.map((x) => String(x ?? '').trim()).filter(Boolean);
    // 去重但保序
    const seen = new Set();
    const uniq = [];
    for (const x of list) {
      if (seen.has(x)) continue;
      seen.add(x);
      uniq.push(x);
    }
    return { value: uniq };
  }
  return { drop: true, reason: `未知类型 ${type}` };
}

// ────────────────────────────────────────────────────────────
// Task 1.2：effective —— 三层逐字段合并
// ────────────────────────────────────────────────────────────

/**
 * 三层合并。
 *
 * @param {object|null} sessionPatch 会话级覆盖（稀疏，只含被覆盖的字段）
 * @param {object|null} accountPatch 账号级覆盖（可选）
 * @param {object|null} global       全局默认（可选，缺省用 DEFAULTS）
 * @returns {{ values: object, sources: Record<string, 'session'|'account'|'global'> }}
 */
export function effective(sessionPatch, accountPatch, global) {
  const s = sessionPatch && typeof sessionPatch === 'object' ? sessionPatch : {};
  const a = accountPatch && typeof accountPatch === 'object' ? accountPatch : {};
  const g = global && typeof global === 'object' ? global : DEFAULTS;

  const values = {};
  const sources = {};

  for (const key of Object.keys(SESSION_FIELDS)) {
    const spec = SESSION_FIELDS[key];

    // ⚠️ `skillMap` 是 Record，要**键级合并**，不能像标量那样「后一层整个盖掉」。
    //
    // 反例（003 Task 1.4 的测试锁住了）：全局配了 3 个 MCP 的指引，
    // 会话只改了其中 1 个 —— 整体替换会让另外 2 个凭空消失。
    // 所以这里从低到高逐层 merge，同名键高层赢。
    if (spec.type === 'skillMap') {
      /** @type {Record<string,string>} */
      const merged = {};
      /** @type {string | undefined} */
      let winner;
      for (const [layer, src] of [['global', g[key]], ['account', a[key]], ['session', s[key]]]) {
        if (src === undefined || src === null || typeof src !== 'object') continue;
        for (const [k, v] of Object.entries(src)) {
          const kk = String(k ?? '').trim();
          if (!kk) continue;
          merged[kk] = String(v ?? '');
          winner = layer;
        }
      }
      // 三层都没有该字段 ⇒ 用默认（空对象）
      values[key] = Object.keys(merged).length || winner ? merged : { ...spec.default };
      sources[key] = winner ?? 'global';
      continue;
    }

    // 其余字段：逐字段，谁先有非 undefined 的值就用谁
    if (s[key] !== undefined) {
      values[key] = s[key];
      sources[key] = 'session';
    } else if (a[key] !== undefined) {
      values[key] = a[key];
      sources[key] = 'account';
    } else if (g[key] !== undefined) {
      values[key] = g[key];
      sources[key] = 'global';
    } else {
      values[key] = spec.default;
      sources[key] = 'global';
    }
  }

  return { values, sources };
}

// ────────────────────────────────────────────────────────────
// Task 1.3：migrate —— 读时补齐（纯内存，不回写）
// ────────────────────────────────────────────────────────────

/**
 * 把库里读出来的 json 补齐成当前版本的形状。
 *
 * 三条策略（design.md「版本迁移」）：
 *   - 缺字段 → 填默认
 *   - **未知字段保留**（不删）—— 便于回滚到旧版本
 *   - 类型不符 → 回退默认 + 记 warning
 *
 * ⚠️ **纯内存**，不回写库。补齐只有在用户点保存时才落盘，
 * 这样「读」不会产生写放大。
 *
 * @param {object|string|null} raw  库里的 json（可以是字符串，自动 parse）
 * @param {number} [storedVersion]  库里的 schema_version
 * @returns {{ values: object, warnings: string[], readOnly: boolean, reason?: string, version: number }}
 */
export function migrate(raw, storedVersion) {
  const warnings = [];
  let obj = {};

  if (typeof raw === 'string' && raw.trim()) {
    try {
      obj = JSON.parse(raw);
    } catch (e) {
      warnings.push(`存的 json 解析失败（当作空配置）：${String(e?.message ?? e).slice(0, 80)}`);
      obj = {};
    }
  } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    obj = raw;
  } else if (raw !== null && raw !== undefined && raw !== '') {
    warnings.push('存的值不是对象，当作空配置');
  }

  const version = Number.isFinite(Number(storedVersion)) ? Number(storedVersion) : SCHEMA_VERSION;

  // 降级场景：库里的版本比代码新 → 只读，别拿旧代码去覆盖新字段
  if (version > SCHEMA_VERSION) {
    return {
      values: { ...DEFAULTS, ...obj },
      warnings,
      readOnly: true,
      reason: `配置版本 ${version} 比当前代码支持的 ${SCHEMA_VERSION} 新，只读展示以免覆盖新字段`,
      version,
    };
  }

  const values = {};
  for (const [key, spec] of Object.entries(SESSION_FIELDS)) {
    const v = obj[key];
    if (v === undefined) {
      values[key] = spec.default; // 缺 → 默认
      continue;
    }
    const r = coerce(key, spec, v);
    if (r.drop) {
      values[key] = spec.default;
      warnings.push(`字段 ${key} 的类型不对，已回退默认值（${r.reason}）`);
    } else {
      values[key] = r.value;
    }
  }

  // 未知字段原样保留（方便回滚）
  const unknown = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!ALLOWED.has(k)) unknown[k] = v;
  }
  if (Object.keys(unknown).length) {
    warnings.push(`保留了 ${Object.keys(unknown).length} 个当前版本不认识的字段：${Object.keys(unknown).join(', ')}`);
  }

  return {
    values: { ...values, ...unknown },
    warnings,
    readOnly: false,
    version,
  };
}

// ────────────────────────────────────────────────────────────
// 辅助：给 UI 画表单用
// ────────────────────────────────────────────────────────────

/**
 * 生成表单字段列表（按 FIELD_GROUPS 分组）。
 * UI 只需按这个结构渲染，不用自己维护字段清单。
 *
 * @returns {Array<{ group: string, fields: Array<object> }>}
 */
export function formFields() {
  return FIELD_GROUPS.map((group) => ({
    group,
    fields: Object.entries(SESSION_FIELDS)
      .filter(([, spec]) => spec.group === group)
      .map(([key, spec]) => ({ key, ...spec })),
  })).filter((g) => g.fields.length > 0);
}
