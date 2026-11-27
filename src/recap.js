// 群聊气氛快照的纯函数层（012 Phase 1）。
//
// 这个文件**不碰网络、不碰 LLM、不碰 DSH** —— 全是纯函数，
// 因为它是整个 Spec 分支最多的地方（时间边界、条数边界、格式跑偏、隐私），
// 放在这里才能一条一条单测，而不是靠真机撞。
//
// 数据流：
//   QQ 原始消息 → normalizeHistoryItem → pickHistory（时间 + 条数裁剪）
//   → buildRecapInput/System → （外部调 LLM）→ parseRecap → formatRecapBlock

/**
 * 各项配置的**硬上限**（与 design.md 的「两个上限都要夹紧」一致）。
 *
 * 为什么要有：主人在 UI 里能拖滑块，但配置是能直接改 YAML 的 ——
 * 有人写 `maxCount: 100000` 时不能真去拉 10 万条。
 */
export const CLAMPS = {
  sleepMinutes: { min: 30, max: 240, def: 30 },
  maxCount: { min: 5, max: 200, def: 50 },
  maxAgeMinutes: { min: 10, max: 360, def: 60 },
  maxTokens: { min: 60, max: 400, def: 200 },
};

/**
 * 模块版本标记（只读诊断用）。
 *
 * 为什么需要：2026-11-27 真机遇到「日志说 90 分钟、注入文本却说刚刚」——
 * 改完代码重启后行为没变，靠猜查不出来。有了这个标记，
 * GET /qq-bridge/recap 会带上它，一眼就能确认运行中的进程到底加载了哪个版本。
 */
export const RECAP_MODULE_VERSION = '2026-11-27T11:31-humanDuration-guard';

/** 历史条数少于这个数就不值得总结 */
export const MIN_HISTORY = 2;

/** 总结调用的超时上限（毫秒） */
export const DEFAULT_TIMEOUT_MS = 3000;

/**
 * 把任意输入夹紧成合法整数。
 * 非数字 / NaN / 超出范围 → 取最近的合法值；完全没法用时用默认值。
 *
 * @param {unknown} value
 * @param {{min: number, max: number, def: number}} spec
 * @returns {number}
 */
export function clampInt(value, spec) {
  // ⚠️ `null` / `undefined` / 空串 都算「没配」，要走默认值。
  // 不能只靠 Number()：`Number(null)===0`、`Number('')===0`，
  // 那样 `maxCount: null` 会被夹成 5 而不是默认 50 —— 静默改语义。
  if (value === null || value === undefined || String(value).trim() === '') return spec.def;
  const n = Number(value);
  if (!Number.isFinite(n)) return spec.def;
  const i = Math.trunc(n);
  if (i < spec.min) return spec.min;
  if (i > spec.max) return spec.max;
  return i;
}

/** 按 key 取夹紧后的配置值 */
export function clampByKey(key, value) {
  const spec = CLAMPS[key];
  if (!spec) throw new Error(`未知的配置项：${key}`);
  return clampInt(value, spec);
}

/**
 * QQ 原始历史项 → 归一化项。**拿不到可用文本就返回 null**（调用方过滤掉）。
 *
 * 实测形状（见 notes.md 0.1）：
 *   { time: 秒, user_id, message: [{type,data}], sender: {nickname, card} }
 *
 * @param {object} raw
 * @returns {{time: number, userId: string, name: string, text: string} | null}
 */
export function normalizeHistoryItem(raw) {
  if (!raw || typeof raw !== 'object') return null;

  // time 是**秒**，统一成毫秒（全项目其余地方都是毫秒）
  const sec = Number(raw.time);
  const time = Number.isFinite(sec) && sec > 0 ? sec * 1000 : 0;

  const segs = Array.isArray(raw.message) ? raw.message : [];
  let text = '';
  for (const seg of segs) {
    if (!seg || typeof seg !== 'object') continue;
    if (seg.type === 'text') text += String(seg.data?.text ?? '');
    else if (seg.type === 'image') text += '[图片]';
    else if (seg.type === 'face') text += '[表情]';
  }
  text = text.trim();
  if (!text) return null; // 纯转发/纯 at 之类，没有可读内容

  // 群名片比昵称更有辨识度（实测 sender.card 是「苏维埃…球」这种）
  const name = String(raw.sender?.card ?? '').trim() || String(raw.sender?.nickname ?? '').trim() || '某人';

  return { time, userId: String(raw.user_id ?? ''), name, text };
}

/**
 * 裁剪历史：**先按时间窗口，再按条数保留尾部**。
 *
 * ⚠️ 为什么保留尾部：实测 `get_group_msg_history` 返回的是
 * **时间升序、末条最新**（见 notes.md 0.1）。所以要的是最后 N 条，不是前 N 条。
 *
 * @param {Array<{time:number,text:string}>} items 归一化后的项（顺序不限）
 * @param {object} opts
 * @param {number} opts.maxAgeMs   往前看多久
 * @param {number} opts.maxCount   最多留几条
 * @param {number} [opts.now]      便于测试注入
 * @returns {Array} 时间升序的裁剪结果
 */
export function pickHistory(items, opts = {}) {
  const now = Number(opts.now ?? Date.now());
  const maxAgeMs = Math.max(0, Number(opts.maxAgeMs ?? 0));
  const maxCount = Math.max(0, Number(opts.maxCount ?? 0));

  const list = (Array.isArray(items) ? items : [])
    .filter((it) => it && typeof it === 'object' && String(it.text ?? '').trim())
    // time=0 的（解析不出时间）不参与时间裁剪，但也不该被当成「很久以前」丢掉
    .filter((it) => {
      const t = Number(it.time);
      if (!maxAgeMs) return true;
      if (!Number.isFinite(t) || t <= 0) return true;
      return now - t <= maxAgeMs;
    })
    .slice()
    .sort((a, b) => Number(a.time || 0) - Number(b.time || 0)); // 升序：老 → 新

  if (!maxCount) return list;
  return list.slice(Math.max(0, list.length - maxCount)); // 保留**尾部**
}

/**
 * 休眠判定（REQ-1）。
 *
 * ⚠️ 用「最后一次**活动**」而不是 `lastSpokeAt`：
 * 机器人可能整晚醒着、一直没说话 —— 那不是「睡了一觉」，不该触发回顾。
 *
 * `lastActivityAt = 0`（进程刚启动）视为「睡过」，返回 eligible=true ——
 * 重启后第一条消息带背景正是想要的行为。
 *
 * @param {object} opts
 * @param {boolean} opts.enabled
 * @param {number} opts.lastActivityAt 毫秒时间戳；0 = 未知/刚启动
 * @param {number} opts.now
 * @param {number} opts.sleepMinutes
 * @returns {{eligible: boolean, sleepMs: number, reason: string}}
 */
export function shouldRecap(opts = {}) {
  const now = Number(opts.now ?? Date.now());
  const sleepMinutes = clampByKey('sleepMinutes', opts.sleepMinutes);
  const needMs = sleepMinutes * 60000;

  if (opts.enabled === false) {
    return { eligible: false, sleepMs: 0, reason: '回顾已关闭（recapEnabled=false）' };
  }

  const last = Number(opts.lastActivityAt ?? 0);
  if (!Number.isFinite(last) || last <= 0) {
    return { eligible: true, sleepMs: Infinity, reason: `进程刚启动，没有上次活动记录 → 视为睡醒（阈值 ${sleepMinutes} 分钟）` };
  }

  const sleepMs = Math.max(0, now - last);
  if (sleepMs >= needMs) {
    return {
      eligible: true,
      sleepMs,
      reason: `距上次活动 ${humanDuration(sleepMs)}，已达 ${sleepMinutes} 分钟阈值`,
    };
  }
  return {
    eligible: false,
    sleepMs,
    reason: `距上次活动仅 ${humanDuration(sleepMs)}，未达 ${sleepMinutes} 分钟`,
  };
}

/**
 * 总结调用的 system。
 *
 * ⚠️ **完全无人设** —— 这是 REQ-3 的硬要求，也是省钱的关键：
 * 不注入 QQ 人设，也不用 `systemPrompt` 服务，只描述输出格式。
 * @returns {string}
 */
export function buildRecapSystem() {
  return [
    '你是群聊观察员。读下面几条群消息，输出这个群**当前的气氛**和**在聊的话题**。',
    '',
    '严格按这两行输出，不要加别的东西、不要解释、不要用 markdown：',
    '气氛: <一句话，不超过 20 字>',
    '话题: <话题1> / <话题2> / 最多三个>',
    '',
    '要求：',
    '- 只描述，不评价、不建议、不输出任何人的昵称或联系方式',
    '- 消息里出现手机号、链接、身份证之类的隐私信息，一律**不要**写出来',
    '- 如果实在看不出话题，话题那一行写「闲聊」',
  ].join('\n');
}

/**
 * 总结调用的 user 输入：把历史拼成「名字: 内容」的多行。
 * @param {Array<{name:string,text:string}>} items
 * @returns {string}
 */
export function buildRecapInput(items) {
  const list = Array.isArray(items) ? items : [];
  return list
    .map((it) => {
      const text = String(it?.text ?? '').trim();
      if (!text) return '';
      // `'' ?? '某人'` 得到的是 `''`（空串不是 nullish），所以要先 trim 再判空
      const name = String(it?.name ?? '').trim() || '某人';
      return `${name}: ${text}`;
    })
    .filter(Boolean)
    .join('\n');
}

/**
 * 解析模型输出（REQ-3 的 AC3/AC4）。
 *
 * 容忍：前后空白、markdown 代码块包裹、多余的冒号/全角冒号、话题用 `/`、`、`、`，` 分隔。
 * 解析不出 `气氛` 就返回 null（调用方跳过回顾，不要硬塞半截背景）。
 *
 * @param {string} raw
 * @returns {{mood: string, topics: string[]} | null}
 */
export function parseRecap(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return null;
  // 去掉 ``` 包裹
  s = s.replace(/^```[a-zA-Z]*\s*/m, '').replace(/```\s*$/m, '').trim();

  const moodLine = s.split(/\r?\n/).find((l) => /^\s*气氛\s*[:：]/.test(l));
  if (!moodLine) return null;
  const mood = moodLine.replace(/^\s*气氛\s*[:：]\s*/, '').trim();
  if (!mood) return null;

  const topicLine = s.split(/\r?\n/).find((l) => /^\s*话题\s*[:：]/.test(l));
  let topics = [];
  if (topicLine) {
    topics = topicLine
      .replace(/^\s*话题\s*[:：]\s*/, '')
      .split(/[/／、，,]/)
      .map((x) => x.trim())
      .filter(Boolean)
      .slice(0, 3);
  }

  return { mood, topics };
}

/**
 * 注入用的文本块（REQ-4）。
 *
 * 最后那句「不要提起这段背景本身」是**必要**的 —— 不加会看到
 * 「根据群聊背景…」这种 AI 味回复。
 *
 * @param {{mood?: string, topics?: string[], sleepMs?: number}} recap
 * @returns {string}
 */
export function formatRecapBlock(recap = {}) {
  const mood = String(recap.mood ?? '').trim();
  const topics = (Array.isArray(recap.topics) ? recap.topics : []).map((t) => String(t ?? '').trim()).filter(Boolean);
  if (!mood) return '';

  // ⚠️ `sleepMs` 在「进程刚启动」时是 Infinity —— humanDuration(Infinity) 会算出
  //    「NaN 天前」（2026-11-27 真机踩到）。非有限值就说「刚回来」，不编一个时长出来。
  //    另外 `humanDuration` 对 <10s 返回「刚刚」，拼成「刚睡了 刚刚」很别扭 —— 也要排除。
  const ms = Number(recap.sleepMs);
  const human = Number.isFinite(ms) ? humanDuration(ms).replace(/前$/, '') : '';
  const slept = human && human !== '刚刚' ? human : '';
  const head = slept ? `【群聊背景 · 你刚睡了 ${slept}】` : '【群聊背景 · 你刚回来】';

  const lines = [head];
  lines.push(`气氛：${mood}`);
  if (topics.length) lines.push(`话题：${topics.join(' / ')}`);
  // ⚠️「以这段为准」是必要的：`injectHiddenContext` 是 **append-only**，
  //    同一会话里可能累积多段背景（2026-11-27 真机看到过 9 段）。
  //    不加这句，模型会同时看到「你刚睡了 刚刚」和「你刚睡了 1 小时」两份互相矛盾的信息。
  lines.push('（这是给你的背景，正常接话即可，不要提起这段背景本身；更早的背景已过期，以这段为准）');
  return lines.join('\n');
}

/**
 * 人话时长。三档就够，不引依赖。
 * @param {number} ms
 * @returns {string}
 */
export function humanDuration(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '刚刚';
  const sec = Math.floor(n / 1000);
  if (sec < 10) return '刚刚';
  if (sec < 60) return `${sec} 秒前`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  return `${Math.floor(hr / 24)} 天前`;
}
