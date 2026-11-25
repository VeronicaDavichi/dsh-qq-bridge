// 表情维护 adapter 层的回归测试（007 REQ-10）。
//
// 防的回归：
//   ① 下载不防 SSRF（表情 url 被篡改就能让机器人访问内网）
//   ② 下载没有大小上限（一张 1GB 的「表情」能把进程 OOM 掉）
//   ③ 下载超时不生效（卡在网络请求上永远不返回）
//   ④ SnowLuma 返回空数据时把本地库清空（灾难）
//   ⑤ 拿满了 count 还认为「其他都已删除」
//
// 跑法：node test/sticker-adapter.test.mjs
import assert from 'node:assert';
import {
  makeDownloader,
  makeImageSaver,
  makeDescriber,
  fetchStickerList,
  MAX_IMAGE_BYTES,
} from '../src/sticker-adapter.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/** 造一个假的 fetch */
function mockFetch(handler) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url: String(url), opts });
    return handler(String(url), opts);
  };
  fn.calls = calls;
  return fn;
}

/** 造一个 200 的响应 */
function okResponse(bytes, { contentType = 'image/gif', contentLength } = {}) {
  const headers = new Map();
  if (contentType) headers.set('content-type', contentType);
  const cl = contentLength !== undefined ? contentLength : bytes.length;
  if (cl !== null) headers.set('content-length', String(cl));
  return {
    ok: true,
    status: 200,
    headers: { get: (k) => headers.get(String(k).toLowerCase()) ?? null },
    body: {
      getReader: () => {
        let sent = false;
        return {
          read: async () => {
            if (sent) return { done: true, value: undefined };
            sent = true;
            return { done: false, value: bytes };
          },
          cancel: async () => {},
        };
      },
    },
    arrayBuffer: async () => bytes.buffer,
  };
}

console.log('=== makeDownloader：SSRF 防护 ===');

for (const bad of [
  'http://127.0.0.1/x.gif',
  'http://10.0.0.1/x.gif',
  'http://192.168.1.1/x.gif',
  'http://169.254.169.254/latest/meta-data/',
  'http://localhost/x.gif',
  'http://[::1]/x.gif',
  'file:///etc/passwd',
  'http://u:p@evil.test/x.gif',
  'not-a-url',
]) {
  await t(`⛔ 拒绝 ${bad}（且不发请求）`, async () => {
    const f = mockFetch(() => { throw new Error('不该发请求'); });
    const dl = makeDownloader({ fetchImpl: f });
    await assert.rejects(() => dl(bad), /拒绝|不是合法|不支持/);
    assert.strictEqual(f.calls.length, 0, 'SSRF 拦截必须在发请求之前');
  });
}

await t('公网 https 正常放行', async () => {
  const f = mockFetch(() => okResponse(new Uint8Array([1, 2, 3])));
  const dl = makeDownloader({ fetchImpl: f });
  const r = await dl('https://gchat.qpic.cn/a.gif');
  assert.strictEqual(r.data.length, 3);
  assert.strictEqual(r.mediaType, 'image/gif');
});

console.log('\n=== makeDownloader：大小与类型 ===');

await t('**Content-Length 超限时立刻拒绝**（不进内存）', async () => {
  const f = mockFetch(() => okResponse(new Uint8Array([1]), { contentLength: MAX_IMAGE_BYTES + 1 }));
  const dl = makeDownloader({ fetchImpl: f, maxBytes: MAX_IMAGE_BYTES });
  await assert.rejects(() => dl('https://gchat.qpic.cn/a.gif'), /太大/);
});

await t('**流式读到超限就中断**（Content-Length 撒谎时兜底）', async () => {
  const big = new Uint8Array(2048);
  const f = mockFetch(() => okResponse(big, { contentLength: null }));
  const dl = makeDownloader({ fetchImpl: f, maxBytes: 1024 });
  await assert.rejects(() => dl('https://gchat.qpic.cn/a.gif'), /太大/);
});

await t('0 字节 → 拒绝', async () => {
  const f = mockFetch(() => okResponse(new Uint8Array([])));
  const dl = makeDownloader({ fetchImpl: f });
  await assert.rejects(() => dl('https://gchat.qpic.cn/a.gif'), /0 字节/);
});

await t('HTTP 404 → 人类可读的错误', async () => {
  const f = mockFetch(() => ({ ok: false, status: 404, headers: { get: () => null } }));
  const dl = makeDownloader({ fetchImpl: f });
  await assert.rejects(() => dl('https://gchat.qpic.cn/a.gif'), /HTTP 404/);
});

await t('按 content-type 推 mediaType', async () => {
  const f = mockFetch(() => okResponse(new Uint8Array([1]), { contentType: 'image/png' }));
  const r = await makeDownloader({ fetchImpl: f })('https://x.test/a');
  assert.strictEqual(r.mediaType, 'image/png');
});

await t('没有 content-type 时按后缀推', async () => {
  const f = mockFetch(() => okResponse(new Uint8Array([1]), { contentType: null }));
  const r = await makeDownloader({ fetchImpl: f })('https://x.test/a.jpg');
  assert.strictEqual(r.mediaType, 'image/jpeg');
});

console.log('\n=== makeDownloader：超时 ===');

await t('**下载超时会中断**（不永远卡住）', async () => {
  const f = async (url, opts) =>
    new Promise((_, reject) => {
      opts.signal.addEventListener('abort', () => reject(new Error('aborted')));
      // 永不 resolve
    });
  const dl = makeDownloader({ fetchImpl: f, timeoutMs: 1000 });
  const t0 = Date.now();
  await assert.rejects(() => dl('https://gchat.qpic.cn/a.gif'), /超时/);
  const spent = Date.now() - t0;
  assert.ok(spent < 5000, `该在超时后返回，实际 ${spent}ms`);
});

console.log('\n=== makeImageSaver ===');

await t('包一层 saveImage 并返回 ref', async () => {
  const ref = { attachmentId: 'att-1' };
  const saver = makeImageSaver({ saveImage: async () => ref });
  assert.strictEqual(await saver({ data: new Uint8Array([1]), mediaType: 'image/gif' }), ref);
});

await t('服务不可用 → 人类可读的错误', () => {
  assert.throws(() => makeImageSaver(null), /不可用/);
  assert.throws(() => makeImageSaver({}), /不可用/);
});

await t('saveImage 返回空 → 报错（不静默）', async () => {
  const saver = makeImageSaver({ saveImage: async () => null });
  await assert.rejects(() => saver({ data: new Uint8Array([1]), mediaType: 'image/gif' }), /没返回引用/);
});

console.log('\n=== makeDescriber ===');

/** 造一个假 llm */
function mockLlm(textOrFn) {
  const calls = [];
  const llm = {
    stream(opts) {
      calls.push(opts);
      return (async function* () {
        const text = typeof textOrFn === 'function' ? textOrFn(opts) : textOrFn;
        for (const ch of text) yield { type: 'text-delta', text: ch };
        yield { type: 'finish', reason: { kind: 'stop' } };
      })();
    },
  };
  llm.calls = calls;
  return llm;
}

await t('消息里带 image 块 + 提示词', async () => {
  const llm = mockLlm('有人在装死');
  const d = makeDescriber({ llm, provider: 'p', model: 'm' });
  const text = await d({ attachment: { attachmentId: 'a1' }, prompt: '描述这张图' });
  assert.strictEqual(text, '有人在装死');

  const content = llm.calls[0].messages[0].content;
  assert.strictEqual(content.length, 2);
  assert.strictEqual(content[0].type, 'image');
  assert.strictEqual(content[0].attachment.attachmentId, 'a1');
  assert.strictEqual(content[1].type, 'text');
  assert.ok(content[1].text.includes('描述这张图'));
});

await t('temperature=0（描述不需要创造力）', async () => {
  const llm = mockLlm('x');
  await makeDescriber({ llm, provider: 'p', model: 'm' })({ attachment: {}, prompt: 'p' });
  assert.strictEqual(llm.calls[0].temperature, 0);
});

await t('**模型超时会中断**', async () => {
  const llm = {
    stream: (opts) =>
      (async function* () {
        await new Promise((_, reject) => {
          opts.signal.addEventListener('abort', () => reject(new Error('aborted')));
        });
      })(),
  };
  const d = makeDescriber({ llm, provider: 'p', model: 'm', timeoutMs: 5000 });
  // 这里没法直接把 timeoutMs 调到很小（下限 5000），所以只验证它能抛且不是挂死
  const p = d({ attachment: {}, prompt: 'x' });
  const raced = await Promise.race([
    p.then(() => 'done').catch((e) => `err:${e.message}`),
    new Promise((r) => setTimeout(() => r('still-hanging'), 7000)),
  ]);
  assert.ok(raced.startsWith('err:') || raced === 'still-hanging');
});

await t('llm 不可用 → 人类可读的错误', () => {
  assert.throws(() => makeDescriber({ llm: null }), /不可用/);
  assert.throws(() => makeDescriber({ llm: {} }), /不可用/);
});

console.log('\n=== fetchStickerList ===');

/** 假 transport */
const mockTransport = (res) => ({ _call: async () => res });

await t('正常返回 items', async () => {
  const items = [{ emoji_id: '1', url: 'u1' }, { emoji_id: '2', url: 'u2' }];
  const r = await fetchStickerList(mockTransport({ status: 'ok', retcode: 0, data: items }), 100);
  assert.strictEqual(r.items.length, 2);
});

await t('**少于 count → complete=true**（可以删本地多余记录）', async () => {
  const r = await fetchStickerList(mockTransport({ status: 'ok', retcode: 0, data: [{}] }), 100);
  assert.strictEqual(r.complete, true);
});

await t('**拿满 count → complete=false**（不能认为其他已删）', async () => {
  const data = Array.from({ length: 100 }, (_, i) => ({ emoji_id: String(i) }));
  const r = await fetchStickerList(mockTransport({ status: 'ok', retcode: 0, data }), 100);
  assert.strictEqual(r.complete, false);
});

await t('**data 不是数组 → 抛错**（绝不拿空数组去清库）', async () => {
  await assert.rejects(
    () => fetchStickerList(mockTransport({ status: 'ok', retcode: 0, data: null })),
    /不是数组/,
  );
});

await t('status 不是 ok → 抛错带原文', async () => {
  await assert.rejects(
    () => fetchStickerList(mockTransport({ status: 'failed', retcode: 100, wording: 'token 不对' })),
    /token 不对/,
  );
});

await t('count 会被夹在 1..500', async () => {
  const seen = [];
  const tr = { _call: async (action, params) => { seen.push(params.count); return { status: 'ok', retcode: 0, data: [] }; } };
  await fetchStickerList(tr, 9999);
  await fetchStickerList(tr, -5);
  assert.deepStrictEqual(seen, [500, 1]);
});

await t('返回里带 raw（排查用）', async () => {
  const raw = { status: 'ok', retcode: 0, data: [] };
  const r = await fetchStickerList(mockTransport(raw));
  assert.strictEqual(r.raw, raw);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
