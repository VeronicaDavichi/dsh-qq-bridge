// 重建描述 & SSRF 防护的回归测试 —— 007 REQ-10 / Task 5.6。
//
// 防的回归：
//   ① 下载不防内网 → 表情 url 被篡改就能让机器人访问内网（RCE 跳板）
//   ② 模型输出没清洗 → note 里混进「场景描述：」前缀和引号
//   ③ 单张失败拖垮整批 → 一张图下载不动让 16 张全废
//   ④ manual 的 note 被覆盖（REQ-10 第 3 条硬约束）
//   ⑤ 超时不生效 → 卡在网络请求上永远不返回
//
// 跑法：node test/sticker-describe.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkImageUrl,
  isPrivateHost,
  cleanSceneNote,
  redecorateStickers,
  DESCRIBE_PROMPT,
} from '../src/sticker-describe.js';
import { openStickerDb, syncStickers, setStickerNote, listStickers } from '../src/sticker-db.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const ACC = '2751722562';
const item = (n, over = {}) => ({
  emoji_id: n,
  url: over.url ?? `https://gchat.qpic.cn/${n}.gif`,
  md5: over.md5 ?? `MD5${n}`,
  desc: over.desc ?? '',
});

async function withDb(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'desc-'));
  const { db, close } = openStickerDb(path.join(dir, 's.db'));
  try {
    // ⚠️ 必须 await：回调是 async 时，不等它跑完就 close 会报
    // 「database is not open」（2026-11-24 真实踩过，11 条测试全红）
    return await fn(db);
  } finally {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

console.log('=== SSRF 防护：checkImageUrl ===');

await t('公网 https 放行', () => {
  assert.strictEqual(checkImageUrl('https://gchat.qpic.cn/a.gif').ok, true);
});

await t('公网 http 也放行', () => {
  assert.strictEqual(checkImageUrl('http://example.com/x.png').ok, true);
});

for (const bad of [
  'http://127.0.0.1/x',
  'http://127.1.2.3/x',
  'http://10.0.0.1/x',
  'http://172.16.0.1/x',
  'http://172.31.255.255/x',
  'http://192.168.1.1/x',
  'http://169.254.169.254/latest/meta-data/',
  'http://localhost/x',
  'http://foo.localhost/x',
  'http://[::1]/x',
  'http://[fd00::1]/x',
  'http://[fe80::1]/x',
]) {
  await t(`⛔ 拒绝内网 ${bad}`, () => {
    assert.strictEqual(checkImageUrl(bad).ok, false, '内网地址必须拒绝');
  });
}

await t('⛔ file:// 拒绝', () => {
  assert.strictEqual(checkImageUrl('file:///etc/passwd').ok, false);
});

await t('⛔ URL 带账号密码拒绝', () => {
  assert.strictEqual(checkImageUrl('http://u:p@example.com/x').ok, false);
});

await t('⛔ 非法 url 拒绝', () => {
  assert.strictEqual(checkImageUrl('不是url').ok, false);
  assert.strictEqual(checkImageUrl('').ok, false);
  assert.strictEqual(checkImageUrl(null).ok, false);
});

await t('172.32.0.1 不在私网段（放行）', () => {
  assert.strictEqual(checkImageUrl('http://172.32.0.1/x').ok, true);
});

await t('isPrivateHost 单独可用', () => {
  assert.strictEqual(isPrivateHost('127.0.0.1'), true);
  assert.strictEqual(isPrivateHost('example.com'), false);
  assert.strictEqual(isPrivateHost(''), true);
  assert.strictEqual(isPrivateHost(null), true);
});

console.log('\n=== cleanSceneNote：模型输出清洗 ===');

await t('去掉「场景描述：」前缀', () => {
  assert.strictEqual(cleanSceneNote('场景描述：有人说了离谱的话'), '有人说了离谱的话');
  assert.strictEqual(cleanSceneNote('描述: 装死'), '装死');
});

await t('去掉外层引号', () => {
  assert.strictEqual(cleanSceneNote('「大家看这个傻子」'), '大家看这个傻子');
  assert.strictEqual(cleanSceneNote('"装死"'), '装死');
});

await t('只取第一行（模型爱分行解释）', () => {
  assert.strictEqual(cleanSceneNote('嘲讽\n因为图里是个表情'), '嘲讽');
});

await t('去掉 markdown 强调', () => {
  assert.strictEqual(cleanSceneNote('**装死**'), '装死');
  assert.strictEqual(cleanSceneNote('`代码`'), '代码');
});

await t('空输入返回空串（调用方据此跳过）', () => {
  assert.strictEqual(cleanSceneNote(''), '');
  assert.strictEqual(cleanSceneNote(null), '');
  assert.strictEqual(cleanSceneNote('   '), '');
});

await t('超长截断到 120 字', () => {
  const long = '啊'.repeat(300);
  assert.strictEqual(cleanSceneNote(long).length, 120);
});

await t('提示词要求一句话、不超过 40 字', () => {
  assert.ok(DESCRIBE_PROMPT.includes('一句'));
  assert.ok(DESCRIBE_PROMPT.includes('40 字'));
});

console.log('\n=== redecorateStickers ===');

/** 造一套 mock 依赖 */
function mkDeps(over = {}) {
  const calls = { download: [], save: [], describe: [] };
  return {
    calls,
    deps: {
      download: async (url) => {
        calls.download.push(url);
        return { data: new Uint8Array([1, 2, 3]), mediaType: 'image/gif' };
      },
      saveImage: async (img) => {
        calls.save.push(img);
        return { attachmentId: `att-${calls.save.length}` };
      },
      describe: async (args) => {
        calls.describe.push(args);
        return '有人说了离谱的话，表示无语';
      },
      deriveTagsFromNote: (n) => (/无语/.test(n) ? ['麻'] : []),
      ...over,
    },
  };
}

await t('正常一张：写 note + note_source=auto + 顺手算 tags', () => withDb(async (db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  const { deps } = mkDeps();
  const r = await redecorateStickers({ db, account: ACC, deps, timeoutMs: 2000 });
  assert.strictEqual(r.done, 1);
  const s = listStickers(db, ACC)[0];
  assert.strictEqual(s.noteSource, 'auto');
  assert.ok(s.note.includes('无语'));
  assert.deepStrictEqual(s.tags, ['麻'], '顺手算了 tags');
}));

await t('**manual 的条目根本不在处理列表里**', () => withDb(async (db) => {
  syncStickers(db, ACC, [item('1'), item('2')], { complete: true });
  setStickerNote(db, `${ACC}_2`, '我手写的', 'manual');
  const { deps, calls } = mkDeps();
  const r = await redecorateStickers({ db, account: ACC, deps, timeoutMs: 2000 });
  assert.strictEqual(r.done, 1);
  assert.strictEqual(calls.download.length, 1, '只该下载非 manual 的那张');
  assert.strictEqual(listStickers(db, ACC).find((s) => s.emojiId === '2').note, '我手写的');
}));

await t('**单张失败不拖垮整批**', () => withDb(async (db) => {
  syncStickers(db, ACC, [item('1'), item('2'), item('3')], { complete: true });
  // ⚠️ 按 url 失败，而不是「第二次调用就失败」：
  //    现在失败会重试一次（maxRetries 默认 1），用调用次序当条件的话
  //    重试那一下会「碰巧成功」，测出来的就不是「一张坏了」了。
  const { deps } = mkDeps({
    download: async (url) => {
      if (String(url).includes('/2.gif')) throw new Error('网络炸了');
      return { data: new Uint8Array([1]), mediaType: 'image/gif' };
    },
    describe: async () => '装死',
  });
  const r = await redecorateStickers({ db, account: ACC, deps, timeoutMs: 2000 });
  assert.strictEqual(r.done, 2);
  assert.strictEqual(r.failed, 1);
  assert.strictEqual(r.errors.length, 1);
}));

await t('内网 url 直接失败（不发起下载）', () => withDb(async (db) => {
  syncStickers(db, ACC, [item('1', { url: 'http://192.168.0.1/x.gif' })], { complete: true });
  const { deps, calls } = mkDeps();
  const r = await redecorateStickers({ db, account: ACC, deps, timeoutMs: 2000 });
  assert.strictEqual(r.failed, 1);
  assert.strictEqual(calls.download.length, 0, '不该真的去下载内网地址');
  assert.ok(r.errors[0].reason.includes('内网'));
}));

await t('模型说不出话 → skipped，不改库', () => withDb(async (db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  setStickerNote(db, `${ACC}_1`, '原来就有', 'auto');
  const { deps } = mkDeps({ describe: async () => '   ' });
  const r = await redecorateStickers({ db, account: ACC, deps, timeoutMs: 2000 });
  assert.strictEqual(r.skipped, 1);
  assert.strictEqual(r.done, 0);
  assert.strictEqual(listStickers(db, ACC)[0].note, '原来就有', '空描述不该冲掉已有的');
}));

await t('下载超时会中断（不永远卡住）', () => withDb(async (db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  const { deps } = mkDeps({
    download: () => new Promise(() => {}), // 永远不 resolve
  });
  const t0 = Date.now();
  // maxRetries=0：这条测的是「超时本身能中断」，不是重试（timeoutMs 有 1s 下限，
  // 带重试会花 2s 以上，那是另一条测试的事）
  const r = await redecorateStickers({ db, account: ACC, deps, timeoutMs: 100, maxRetries: 0 });
  const spent = Date.now() - t0;
  assert.strictEqual(r.failed, 1);
  assert.ok(spent < 2000, `该在超时后返回，实际花了 ${spent}ms`);
  assert.ok(r.errors[0].reason.includes('超时'));
}));

await t('下载 0 字节 → 失败', () => withDb(async (db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  const { deps } = mkDeps({ download: async () => ({ data: new Uint8Array([]), mediaType: 'image/gif' }) });
  const r = await redecorateStickers({ db, account: ACC, deps, timeoutMs: 2000 });
  assert.strictEqual(r.failed, 1);
  assert.ok(r.errors[0].reason.includes('0 字节'));
}));

await t('不支持的图片类型 → 失败', () => withDb(async (db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  const { deps } = mkDeps({ download: async () => ({ data: new Uint8Array([1]), mediaType: 'image/tiff' }) });
  const r = await redecorateStickers({ db, account: ACC, deps, timeoutMs: 2000 });
  assert.strictEqual(r.failed, 1);
}));

await t('进度回调按顺序报', () => withDb(async (db) => {
  syncStickers(db, ACC, [item('1'), item('2')], { complete: true });
  const seen = [];
  const { deps } = mkDeps();
  await redecorateStickers({
    db, account: ACC, deps, timeoutMs: 2000,
    onProgress: (d, total, id) => seen.push(`${d}/${total}:${id.split('_')[1]}`),
  });
  assert.deepStrictEqual(seen, ['1/2:1', '2/2:2']);
}));

await t('空库 → 全是 0，不崩', () => withDb(async (db) => {
  const { deps } = mkDeps();
  const r = await redecorateStickers({ db, account: ACC, deps, timeoutMs: 2000 });
  assert.deepStrictEqual([r.done, r.skipped, r.failed], [0, 0, 0]);
}));

await t('返回里带耗时', () => withDb(async (db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  const { deps } = mkDeps();
  const r = await redecorateStickers({ db, account: ACC, deps, timeoutMs: 2000 });
  assert.ok(typeof r.ms === 'number' && r.ms >= 0);
}));

console.log('\n=== 失败重试 & 逐条进度（2026-11-27 后台化时补）===');

await t('**失败一次 → 重试成功**（一次网络抖动不该让这张永远没描述）', () => withDb(async (db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  let n = 0;
  const { deps } = mkDeps({
    download: async () => {
      n++;
      if (n === 1) throw new Error('网络抖了一下');
      return { data: new Uint8Array([1]), mediaType: 'image/gif' };
    },
  });
  const r = await redecorateStickers({ db, account: ACC, deps, timeoutMs: 2000 });
  assert.strictEqual(r.done, 1, '重试该把它救回来');
  assert.strictEqual(r.failed, 0, '救回来的不该算失败');
  assert.strictEqual(r.retried, 1, '要能看出重试了几次');
  assert.strictEqual(listStickers(db, ACC)[0].noteSource, 'auto');
}));

await t('确定性失败（内网 url）**不重试**', () => withDb(async (db) => {
  syncStickers(db, ACC, [item('1', { url: 'http://10.0.0.9/x.gif' })], { complete: true });
  const { deps, calls } = mkDeps();
  const r = await redecorateStickers({ db, account: ACC, deps, timeoutMs: 2000 });
  assert.strictEqual(r.failed, 1);
  assert.strictEqual(r.retried, 0, 'url 非法重试也是白试');
  assert.strictEqual(calls.download.length, 0);
}));

await t('maxRetries=0 → 完全不重试（可显式关掉）', () => withDb(async (db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  let n = 0;
  const { deps } = mkDeps({
    download: async () => {
      n++;
      throw new Error('一直炸');
    },
  });
  const r = await redecorateStickers({ db, account: ACC, deps, timeoutMs: 2000, maxRetries: 0 });
  assert.strictEqual(r.failed, 1);
  assert.strictEqual(r.retried, 0);
  assert.strictEqual(n, 1, '只该试一次');
}));

await t('重试后仍失败 → 只算**一次**失败，原因保留', () => withDb(async (db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  let n = 0;
  const { deps } = mkDeps({
    download: async () => {
      n++;
      throw new Error('一直炸');
    },
  });
  const r = await redecorateStickers({ db, account: ACC, deps, timeoutMs: 2000 });
  assert.strictEqual(r.failed, 1, '两次失败不能算成两张');
  assert.strictEqual(r.retried, 1);
  assert.strictEqual(r.errors.length, 1);
  assert.strictEqual(r.errors[0].id, `${ACC}_1`);
  assert.ok(r.errors[0].reason.includes('一直炸'));
  assert.strictEqual(n, 2, '默认重试 1 轮 = 一共试 2 次');
}));

await t('onItem 每张都报最终状态（后台进度靠它）', () => withDb(async (db) => {
  syncStickers(db, ACC, [item('1'), item('2', { url: 'http://192.168.0.5/x.gif' })], { complete: true });
  const { deps } = mkDeps();
  const seen = [];
  await redecorateStickers({
    db, account: ACC, deps, timeoutMs: 2000,
    onItem: (x) => seen.push(`${x.id.split('_')[1]}:${x.status}:${x.attempt}`),
  });
  assert.deepStrictEqual(seen, ['1:done:1', '2:failed:1']);
}));

await t('onItem 在重试时报 attempt=2，且成功会覆盖掉之前的 failed', () => withDb(async (db) => {
  syncStickers(db, ACC, [item('1')], { complete: true });
  let n = 0;
  const { deps } = mkDeps({
    download: async () => {
      n++;
      if (n === 1) throw new Error('抖了一下');
      return { data: new Uint8Array([1]), mediaType: 'image/gif' };
    },
  });
  const seen = [];
  const r = await redecorateStickers({
    db, account: ACC, deps, timeoutMs: 2000,
    onItem: (x) => seen.push(`${x.status}:${x.attempt}`),
  });
  assert.deepStrictEqual(seen, ['failed:1', 'done:2']);
  assert.deepStrictEqual([r.done, r.failed, r.skipped], [1, 0, 0]);
}));

await t('onItem 抛错不影响整批（观察者坏了也得把活干完）', () => withDb(async (db) => {
  syncStickers(db, ACC, [item('1'), item('2')], { complete: true });
  const { deps } = mkDeps();
  const r = await redecorateStickers({
    db, account: ACC, deps, timeoutMs: 2000,
    onItem: () => {
      throw new Error('观察者炸了');
    },
  });
  assert.strictEqual(r.done, 2);
}));

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
