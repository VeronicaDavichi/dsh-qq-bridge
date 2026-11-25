// 表情维护的「真 adapter」层（007 REQ-10）。
//
// 分工：
//   `sticker-db.js`         纯数据（SQLite）
//   `sticker-describe.js`   纯流程（可注入 deps，全 mock 可测）
//   `sticker-adapter.js`    ← 这个：把真实服务包成 `sticker-describe` 需要的那几个 deps
//
// 为什么单独一层：
//   纯流程要能脱离「有没有网、有没有 SnowLuma、有没有视觉模型」来测；
//   真实调用又要处理超时、大小限制、错误翻译。混在一起两边都写不好。
//
// ⚠️ 安全：表情图的 url 来自 QQ，理论上可被篡改。
//   下载必须过 `checkImageUrl`（拒绝内网/本机/非 http(s)/带账号密码），
//   并且有大小上限与超时 —— 否则等于给了别人一个「让机器人访问内网」的入口。

import { checkImageUrl } from './sticker-describe.js';

/** 单张图大小上限（8MB —— QQ 表情远小于这个数，超了就是有人在搞事） */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/** 下载超时 */
export const DOWNLOAD_TIMEOUT_MS = 15000;

/** 允许的图片 MIME（与附件服务能存的类型对齐） */
const ALLOWED_MEDIA = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/**
 * 从 Content-Type 或 url 后缀猜 mediaType。
 *
 * @param {string} contentType
 * @param {string} url
 * @returns {string}
 */
function guessMediaType(contentType, url) {
  const ct = String(contentType ?? '').split(';')[0].trim().toLowerCase();
  if (ALLOWED_MEDIA.has(ct)) return ct;

  const pathname = (() => {
    try {
      return new URL(url).pathname.toLowerCase();
    } catch {
      return '';
    }
  })();
  if (pathname.endsWith('.png')) return 'image/png';
  if (pathname.endsWith('.jpg') || pathname.endsWith('.jpeg')) return 'image/jpeg';
  if (pathname.endsWith('.webp')) return 'image/webp';
  if (pathname.endsWith('.gif')) return 'image/gif';

  // QQ 的 qpic 图多数是 gif/jpg，但没后缀时只能靠 contentType。
  // 都没有就按 gif 试（附件服务会自己再校验一遍）。
  return ct || 'image/gif';
}

/**
 * 下载一张表情图（带 SSRF 防护 + 大小上限 + 超时）。
 *
 * @param {object} deps
 * @param {typeof fetch} [deps.fetchImpl]
 * @param {number} [deps.maxBytes]
 * @param {number} [deps.timeoutMs]
 * @returns {(url: string, signal?: AbortSignal) => Promise<{ data: Uint8Array, mediaType: string }>}
 */
export function makeDownloader(deps = {}) {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const maxBytes = Math.max(1024, Number(deps.maxBytes ?? MAX_IMAGE_BYTES));
  const timeoutMs = Math.max(1000, Number(deps.timeoutMs ?? DOWNLOAD_TIMEOUT_MS));

  return async function download(url, outerSignal) {
    // ① SSRF 防护 —— 必须在发请求**之前**
    const chk = checkImageUrl(url);
    if (!chk.ok) throw new Error(chk.reason);

    if (typeof fetchImpl !== 'function') throw new Error('当前环境没有 fetch');

    // ② 自己带超时（不指望调用方的 signal 一定触发）
    const controller = new AbortController();
    let timer = null;
    const onAbort = () => {
      try {
        controller.abort();
      } catch {
        /* 已经 abort */
      }
    };
    outerSignal?.addEventListener?.('abort', onAbort, { once: true });

    const timerPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        onAbort();
        reject(new Error(`下载超时（${timeoutMs}ms）`));
      }, timeoutMs);
    });

    const run = (async () => {
      const res = await fetchImpl(String(url), {
        signal: controller.signal,
        redirect: 'follow',
        headers: { accept: 'image/*' },
      });
      if (!res.ok) throw new Error(`下载失败：HTTP ${res.status}`);

      // ③ Content-Length 先挡一道（省得把 8MB 读进内存才发现超）
      const declared = Number(res.headers?.get?.('content-length') ?? 0);
      if (declared > maxBytes) {
        throw new Error(`图片太大（${Math.round(declared / 1024)}KB，上限 ${Math.round(maxBytes / 1024)}KB）`);
      }

      // ④ 流式读，边读边统计（Content-Length 可能撒谎或缺失）
      const chunks = [];
      let total = 0;
      const reader = res.body?.getReader?.();
      if (!reader) {
        // 极端兜底：没有 body 流时整块读
        const buf = new Uint8Array(await res.arrayBuffer());
        if (buf.length > maxBytes) throw new Error('图片太大');
        return { data: buf, mediaType: guessMediaType(res.headers?.get?.('content-type'), url) };
      }
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            /* 已经关了 */
          }
          throw new Error(`图片太大（超过 ${Math.round(maxBytes / 1024)}KB）`);
        }
        chunks.push(value);
      }

      const out = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        out.set(c, off);
        off += c.length;
      }
      if (out.length === 0) throw new Error('下载到 0 字节');
      return { data: out, mediaType: guessMediaType(res.headers?.get?.('content-type'), url) };
    })();

    try {
      return await Promise.race([run, timerPromise]);
    } finally {
      if (timer) clearTimeout(timer);
      outerSignal?.removeEventListener?.('abort', onAbort);
      run.catch(() => {});
    }
  };
}

/**
 * 把 `attachments.saveImage` 包成 describe 流程要的形状。
 *
 * @param {object} attachments  ctx.get('attachments')
 * @returns {(img: { data: Uint8Array, mediaType: string }) => Promise<object>}
 */
export function makeImageSaver(attachments) {
  if (!attachments || typeof attachments.saveImage !== 'function') {
    throw new Error('attachments 服务不可用（没地方存图）');
  }
  return async function saveImage({ data, mediaType }) {
    const ref = await attachments.saveImage({ data, mediaType });
    if (!ref) throw new Error('存图失败：附件服务没返回引用');
    return ref;
  };
}

/**
 * 把 `llm.stream` 包成「给一张图 + 一句话，返回模型文本」。
 *
 * @param {object} opts
 * @param {object} opts.llm
 * @param {string} opts.provider
 * @param {string} opts.model
 * @param {number} [opts.maxTokens=200]
 * @param {number} [opts.timeoutMs=45000]
 * @returns {(args: { attachment: object, prompt: string, signal?: AbortSignal }) => Promise<string>}
 */
export function makeDescriber(opts) {
  const llm = opts.llm;
  if (!llm || typeof llm.stream !== 'function') {
    throw new Error('LLM 服务不可用');
  }
  const maxTokens = Math.max(10, Number(opts.maxTokens ?? 200));
  const timeoutMs = Math.max(5000, Number(opts.timeoutMs ?? 45000));

  return async function describe({ attachment, prompt, signal }) {
    const controller = new AbortController();
    let timer = null;
    const onAbort = () => {
      try {
        controller.abort();
      } catch {
        /* 已 abort */
      }
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });

    let text = '';
    const timerPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        onAbort();
        reject(new Error(`模型超时（${timeoutMs}ms）`));
      }, timeoutMs);
    });

    const run = (async () => {
      const stream = llm.stream({
        provider: opts.provider || undefined,
        model: opts.model || undefined,
        // 表情描述要短，不要推理
        temperature: 0,
        maxTokens,
        messages: [
          {
            role: 'user',
            content: [
              // 图片块：DSH 的契约是 { type:'image', attachment: ref }
              { type: 'image', attachment },
              { type: 'text', text: String(prompt ?? '') },
            ],
          },
        ],
        signal: controller.signal,
      });

      for await (const chunk of stream) {
        if (chunk?.type === 'text-delta') text += chunk.text ?? '';
        if (chunk?.type === 'finish') break;
      }
      return text;
    })();

    try {
      return await Promise.race([run, timerPromise]);
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
      run.catch(() => {});
    }
  };
}

/**
 * 从 SnowLuma 拉收藏表情列表。
 *
 * OneBot 动作 `fetch_custom_face_detail`（旧版 qq-bridge 用的就是这个），
 * 返回 `{ status:'ok', retcode:0, data:[{ emoji_id, resId, url, md5, desc }] }`。
 *
 * @param {object} transport  SnowLumaTransport（需要 `_call`）
 * @param {number} [count=100]
 * @returns {Promise<{ items: Array, complete: boolean, raw: object }>}
 *   `complete` 表示「这次拿到的就是全部」—— 只有它为真时才允许删本地记录。
 */
export async function fetchStickerList(transport, count = 100) {
  const n = Math.min(500, Math.max(1, Number(count) || 100));
  const res = await transport._call('fetch_custom_face_detail', { count: n });

  if (!res || res.status !== 'ok' || (res.retcode !== 0 && res.retcode !== undefined)) {
    throw new Error(
      `拉表情列表失败：${res?.wording || res?.message || res?.retcode || '未知错误'}`,
    );
  }
  const data = res.data;
  if (!Array.isArray(data)) {
    // ⚠️ 不能拿空数组去同步 —— 那会把本地库清空
    throw new Error('拉表情列表失败：返回的 data 不是数组，已放弃同步（避免清空本地库）');
  }

  return {
    items: data,
    // 拿满了就说明可能还有更多，不能认为「其他的都已被删」
    complete: data.length < n,
    raw: res,
  };
}
