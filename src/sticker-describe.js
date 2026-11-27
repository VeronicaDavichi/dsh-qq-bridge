// 重建表情描述（007 REQ-10 / Task 5.6）。
//
// 流程（每张图）：
//   ① 下载图片（带 SSRF 防护 + 大小上限）
//   ② attachments.saveImage() → ImageAttachmentRef
//   ③ llm.stream({ messages: [image + 提示词] }) → 模型说出「场景描述」
//   ④ setStickerNote(db, id, note, 'auto')   ← manual 的会被拒，这是硬约束
//
// 三条硬规矩：
//   1. **只覆盖 note_source='auto' 或空**，`manual` 一律跳过（用户的作品）
//   2. **单张失败不影响整批** —— 一张图下载不动不该让 16 张全废
//   3. **不阻塞消息链路** —— 它跑在后台，群里有消息照常处理
//
// ⚠️ 2026-11-27 补两条（真机跑 218 张暴露的）：
//   4. **失败要能重试** —— 网络抖动一次就让那张永远没描述是不可接受的；
//      同一次运行里再试一遍（`maxRetries`，默认 1），确定性失败（url 非法）不重试。
//   5. **要能报实时进度** —— 218 张要 300 多秒，同步等完 HTTP 早断了；
//      所以除了 `onProgress` 还提供 `onItem`（每张的最终状态），后台任务靠它算进度。
//
// ⚠️ 下载必须做 SSRF 防护：表情 url 来自 QQ，但理论上可被篡改；
//   不加防护就等于给了别人一个「让机器人访问内网」的入口。

const IMAGE_MEDIA = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

/** 判断一个 hostname 是不是内网 / 本机（粗判，够用） */
export function isPrivateHost(hostname) {
  const h = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1') return true;
  // IPv6 唯一本地地址 / 链路本地
  if (/^f[cd][0-9a-f]{2}:/i.test(h) || /^fe80:/i.test(h)) return true;
  // IPv4
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false; // 域名，交给下面放行（不解析 DNS，避免 rebinding 复杂度）
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a === 127 || a === 10 || a === 0) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

/**
 * 校验一个图片 url 是否可下载。
 * @param {string} url
 * @returns {{ ok: true, url: URL } | { ok: false, reason: string }}
 */
export function checkImageUrl(url) {
  let u;
  try {
    u = new URL(String(url ?? '').trim());
  } catch {
    return { ok: false, reason: '不是合法的 URL' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { ok: false, reason: `不支持的协议 ${u.protocol}` };
  }
  if (u.username || u.password) {
    return { ok: false, reason: 'URL 里带账号密码，拒绝' };
  }
  if (isPrivateHost(u.hostname)) {
    return { ok: false, reason: `拒绝访问内网地址 ${u.hostname}` };
  }
  return { ok: true, url: u };
}

/**
 * 把模型输出收拾成一句场景描述。
 *
 * 模型经常不听话：加前缀、加引号、解释自己在做什么。这里按「取第一行有意义的」处理。
 *
 * @param {string} raw
 * @param {number} [maxChars=120]
 * @returns {string}
 */
export function cleanSceneNote(raw, maxChars = 120) {
  let s = String(raw ?? '').trim();
  if (!s) return '';
  // 去掉常见的自述前缀
  s = s.replace(/^(场景描述|描述|这张图|图片内容|答案)\s*[:：]\s*/i, '');
  // 去掉整段外层引号
  s = s.replace(/^["“「『']+|["”」』']+$/g, '').trim();
  // 只取第一行（模型偶尔会分行解释）
  s = s.split('\n').map((x) => x.trim()).filter(Boolean)[0] ?? '';
  // 去掉 markdown 强调
  s = s.replace(/[*_~`]/g, '');
  s = s.trim();
  if (s.length > maxChars) s = s.slice(0, maxChars);
  return s;
}

/**
 * 情绪分类的**判定口径**（2026-11-27 按主人的人工标注定稿）。
 *
 * 核心洞察：主人标了 105 张之后发现，**同一句场景描述会落到不同分类** ——
 * 「看到离谱言论→震惊无语」既可能是麻、也可能是草或绷。
 * 区别不在场景，而在**这张图表达的是「我怎么了」**：
 *   麻 = 我被烦到 / 血压上来
 *   典 = 对方太典型，我在嘲讽（气笑了）
 *   绷 = 我忍不住笑 / 破防（跟我没关系）
 *   草 = 纯粹惊讶爆粗
 *   乐 = 我开心 / 纯看好戏
 *   装死 = 我不想理 / 回避
 *   急 = 我着急 / 焦虑
 *   孝 = 讽刺对方舔 / 孝顺
 */
export const MOOD_TAGS = ['麻', '典', '绷', '草', '乐', '装死', '急', '孝'];

/** 发给视觉模型的提示词（场景 + 情绪两行） */
export const DESCRIBE_PROMPT = [
  '这是一张 QQ 群聊里会用到的表情/梗图。看**图上的表情和画面**，只输出两行：',
  '场景: <一句中文，什么场景下发它合适，不超过 40 字>',
  '情绪: <从这些里选 1-3 个，逗号分隔：麻 典 绷 草 乐 装死 急 孝>',
  '',
  '情绪怎么选 —— 看这张图表达的是**发送者自己的什么反应**：',
  '麻 = 被对方烦到、血压上来、服了',
  '典 = 对方太典型太经典，我在嘲讽（气笑了）',
  '绷 = 我忍不住笑、破防、憋不住（跟我没关系，纯看乐子）',
  '草 = 纯粹惊讶、爆句粗口',
  '乐 = 我开心、看好戏',
  '装死 = 我不想理、回避、装没看见',
  '急 = 我着急、焦虑、催',
  '孝 = 讽刺对方舔、孝顺',
  '',
  '只输出这两行，不要解释，不要 markdown。',
].join('\n');

/**
 * 解析视觉模型的输出 → { note, tags }。
 *
 * **容错优先**：模型偶尔不按格式来，这时宁可退回「整段当描述 + tags 为空」
 * （空 tags 会交给本地词典推），也不要因为格式问题把整张图判失败 ——
 * 一张图 1.3 秒 + 一次视觉调用，丢一张都是钱。
 *
 * @param {string} raw
 * @returns {{ note: string, tags: string[], formatted: boolean }}
 *   formatted=true 表示模型确实按「场景/情绪」两行给的
 */
export function parseDescribeOutput(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { note: '', tags: [], formatted: false };

  const lines = text.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);

  // 找「场景: …」和「情绪: …」（全角冒号也认；允许前面有 markdown 强调）
  const sceneLine = lines.find((l) => /^[*_\s]*场\s*景[*_\s]*[:：]/.test(l));
  const moodLine = lines.find((l) => /^[*_\s]*情\s*绪[*_\s]*[:：]/.test(l));

  if (!sceneLine && !moodLine) {
    // 完全没按格式 → 整段当场景描述（老行为）
    return { note: cleanSceneNote(text), tags: [], formatted: false };
  }

  const note = sceneLine
    ? cleanSceneNote(sceneLine.replace(/^[*_\s]*场\s*景[*_\s]*[:：]\s*/, ''))
    : cleanSceneNote(text);

  /** @type {string[]} */
  const tags = [];
  if (moodLine) {
    const rest = moodLine.replace(/^[*_\s]*情\s*绪[*_\s]*[:：]\s*/, '');
    for (const piece of rest.split(/[，,、/／|\s]+/)) {
      const t = piece.trim();
      // 只认白名单里的情绪词，防止模型自创分类污染候选列表
      if (MOOD_TAGS.includes(t) && !tags.includes(t)) tags.push(t);
    }
  }

  return { note, tags: tags.slice(0, 3), formatted: true };
}

/**
 * 重建描述。
 *
 * @param {object} opts
 * @param {import('node:sqlite').DatabaseSync} opts.db
 * @param {string} opts.account
 * @param {object} opts.deps  可注入（测试时全 mock）
 * @param {(url: string, signal?: AbortSignal) => Promise<{ data: Uint8Array, mediaType: string }>} opts.deps.download
 * @param {(img: { data: Uint8Array, mediaType: string }) => Promise<object>} opts.deps.saveImage
 * @param {(args: { attachment: object, prompt: string, signal?: AbortSignal }) => Promise<string>} opts.deps.describe
 * @param {(note: string) => string[]} [opts.deps.deriveTagsFromNote]
 * @param {'auto'|'manual'} [opts.source='auto']
 * @param {number} [opts.timeoutMs=30000]  单张超时
 * @param {(done: number, total: number, id: string) => void} [opts.onProgress]
 * @param {(item: { id: string, status: 'done'|'skipped'|'failed', reason: string, attempt: number }) => void} [opts.onItem]
 *        每处理完一张回调一次（含重试）。后台任务靠它算实时进度；
 *        重试时 attempt=2（onProgress 不会重复报，只报第一轮的序号）
 * @param {number} [opts.maxRetries=1]  可重试失败的额外轮数（0 = 不重试）
 * @param {boolean} [opts.force=false]     忽略「没有视觉能力」的前置检查（由调用方判断）
 * @returns {Promise<{ done: number, skipped: number, failed: number, retried: number, ms: number, errors: Array }>}
 */
export async function redecorateStickers(opts) {
  const { db, account, deps } = opts;
  const {
    stickersRedescribable,
    setStickerNote,
    retagStickers,
  } = await import('./sticker-db.js');

  const t0 = Date.now();
  const timeoutMs = Math.max(1000, Number(opts.timeoutMs ?? 30000));
  const source = opts.source === 'manual' ? 'manual' : 'auto';
  // 失败重试轮数（默认 1：同一次运行里再试一遍）。
  // 只重试「可能是抖动」的失败（网络 / 超时 / 模型临时抽风）；
  // 「url 非法」「内网地址」这种确定性失败重试只会把同样的错再犯一遍，不重试。
  const maxRetries = Math.max(0, Math.min(3, Number(opts.maxRetries ?? 1) || 0));

  const targets = stickersRedescribable(db, String(account));
  const total = targets.length;

  /** @type {Map<string, 'done'|'skipped'|'failed'>} 每张图的**最终**状态 */
  const outcome = new Map();
  /** @type {Map<string, string>} 失败原因（最终态） */
  const reasons = new Map();
  let retried = 0;

  /**
   * 处理一张。
   * @returns {Promise<{ status: 'done'|'skipped'|'failed', reason?: string, retryable?: boolean }>}
   */
  const processOne = async (s) => {
    const id = s.id;

    // ① url 检查（确定性失败 —— 不重试）
    const chk = checkImageUrl(s.url);
    if (!chk.ok) return { status: 'failed', reason: chk.reason, retryable: false };

    const controller = new AbortController();
    let timer = null;
    try {
      // ② 下载
      const dl = await Promise.race([
        deps.download(String(s.url), controller.signal),
        new Promise((_, rej) => {
          timer = setTimeout(() => {
            controller.abort();
            rej(new Error(`下载超时（${timeoutMs}ms）`));
          }, timeoutMs);
        }),
      ]);

      const mediaType = String(dl?.mediaType ?? '').toLowerCase();
      const data = dl?.data;
      if (!data || !data.length) throw new Error('下载到 0 字节');
      if (mediaType && !IMAGE_MEDIA.includes(mediaType)) {
        throw new Error(`不支持的图片类型 ${mediaType}`);
      }

      // ③ 存成附件
      const attachment = await deps.saveImage({ data, mediaType: mediaType || 'image/png' });

      // ④ 问模型
      const raw = await deps.describe({
        attachment,
        prompt: DESCRIBE_PROMPT,
        signal: controller.signal,
      });
      // 解析「场景 + 情绪」两行。模型没按格式来时退回整段当描述（容错优先）
      const parsed = parseDescribeOutput(raw);
      const note = parsed.note;

      if (!note) {
        // 模型说不出有效内容 → 不改库（留着原来的 note 更好）
        return { status: 'skipped', reason: '模型没给出有效描述' };
      }

      // ⑤ 写库（manual 会被 setStickerNote 拒绝）。
      //   把**模型看图给出的分类**一起写进去 —— 分类取决于图的表情，
      //   从场景文本推不出来（这是 105 张人工标注验证出来的结论）。
      const wrote = setStickerNote(db, id, note, source, parsed.tags);
      if (!wrote) return { status: 'skipped', reason: '这条是人工标注，已跳过' };

      // 兜底：模型**没给**分类时才用本地词典推。
      //
      // ⚠️ 有分类时必须跳过 —— retagStickers 是**整个账号**重算，
      // 会把刚写进去的模型判断全部覆盖成词典结果（那就白标了）。
      if (!parsed.tags.length && typeof deps.deriveTagsFromNote === 'function') {
        try {
          retagStickers(db, String(account), deps.deriveTagsFromNote);
        } catch {
          /* 分类失败不影响描述已写入 */
        }
      }

      // 记录「模型有没有按格式来」，方便事后判断 prompt 是否需要再调
      if (!parsed.formatted) return { status: 'done', reason: '格式不符，已退回整段描述' };
      return { status: 'done' };
    } catch (e) {
      // 单张失败不影响整批；这一类的失败重试一次往往就好了
      return { status: 'failed', reason: String(e?.message ?? e).slice(0, 120), retryable: true };
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  /** 记结果 + 通知调用方（观察者出错也不能让整批废掉） */
  const settle = (s, r, attempt) => {
    outcome.set(s.id, r.status);
    if (r.status === 'failed') reasons.set(s.id, r.reason ?? '');
    else reasons.delete(s.id);
    try {
      opts.onItem?.({ id: s.id, status: r.status, reason: r.reason ?? '', attempt });
    } catch {
      /* 观察者出错不影响主流程 */
    }
  };

  // ── 第一轮：全部目标 ──
  /** @type {Array<any>} 可重试的失败（下一轮再试） */
  let pending = [];
  for (let i = 0; i < targets.length; i++) {
    const s = targets[i];
    const r = await processOne(s);
    settle(s, r, 1);
    if (r.status === 'failed' && r.retryable) pending.push(s);
    opts.onProgress?.(i + 1, total, s.id);
  }

  // ── 重试轮：只重试可重试的失败（total 不变，onProgress 不重复报）──
  for (let attempt = 2; attempt <= maxRetries + 1 && pending.length > 0; attempt++) {
    const batch = pending;
    pending = [];
    for (const s of batch) {
      retried++;
      const r = await processOne(s);
      settle(s, r, attempt);
      if (r.status === 'failed' && r.retryable && attempt <= maxRetries) pending.push(s);
    }
  }

  // ── 汇总（以每张图的最终状态为准；重试成功的不会被算成失败）──
  let done = 0;
  let skipped = 0;
  let failed = 0;
  /** @type {Array<{ id: string, reason: string }>} */
  const errors = [];
  for (const [id, st] of outcome) {
    if (st === 'done') done++;
    else if (st === 'skipped') skipped++;
    else {
      failed++;
      errors.push({ id, reason: reasons.get(id) ?? '未知原因' });
    }
  }

  return { done, skipped, failed, retried, ms: Date.now() - t0, errors };
}
