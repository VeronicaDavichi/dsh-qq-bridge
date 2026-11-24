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

/** 发给视觉模型的提示词 */
export const DESCRIBE_PROMPT = [
  '这是一张 QQ 群聊里会用到的表情/梗图。',
  '请用**一句中文**描述：什么场景下发它合适（比如「有人说了离谱的话，表示无语」）。',
  '要求：不超过 40 字，不要加引号，不要解释你在做什么，不要分行，直接给那一句。',
].join('\n');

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
 * @param {boolean} [opts.force=false]     忽略「没有视觉能力」的前置检查（由调用方判断）
 * @returns {Promise<{ done: number, skipped: number, failed: number, ms: number, errors: Array }>}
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

  const targets = stickersRedescribable(db, String(account));
  const total = targets.length;
  let done = 0;
  let skipped = 0;
  let failed = 0;
  /** @type {Array<{ id: string, reason: string }>} */
  const errors = [];

  for (let i = 0; i < targets.length; i++) {
    const s = targets[i];
    const id = s.id;

    // ① url 检查
    const chk = checkImageUrl(s.url);
    if (!chk.ok) {
      failed++;
      errors.push({ id, reason: chk.reason });
      opts.onProgress?.(i + 1, total, id);
      continue;
    }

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
      const note = cleanSceneNote(raw);

      if (!note) {
        // 模型说不出有效内容 → 不改库（留着原来的 note 更好）
        skipped++;
        errors.push({ id, reason: '模型没给出有效描述' });
      } else {
        // ⑤ 写库（manual 会被 setStickerNote 拒绝）
        const wrote = setStickerNote(db, id, note, source);
        if (wrote) {
          done++;
          // 顺手把这个 note 的 tags 也算出来，省得用户再点一次「重建分类」
          if (typeof deps.deriveTagsFromNote === 'function') {
            try {
              retagStickers(db, String(account), deps.deriveTagsFromNote);
            } catch {
              /* 分类失败不影响描述已写入 */
            }
          }
        } else {
          skipped++;
          errors.push({ id, reason: '这条是人工标注，已跳过' });
        }
      }
    } catch (e) {
      failed++;
      errors.push({ id, reason: String(e?.message ?? e).slice(0, 120) });
    } finally {
      if (timer) clearTimeout(timer);
      opts.onProgress?.(i + 1, total, id);
    }
  }

  return { done, skipped, failed, ms: Date.now() - t0, errors };
}
