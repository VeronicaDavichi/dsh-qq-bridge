// 006 Task 1.1 —— `SnowLumaTransport.getCustomFaces` 的行为测试。
//
// 这些用例原来在 `test/sticker-adapter.test.mjs` 里（mock 的是私有 `_call`）。
// 006 要求「业务层只经 Transport 公开方法」之后，那三条校验（status / data 是数组 /
// complete 语义）搬进了 transport，所以测试也跟着搬 —— 否则等于**逻辑搬走了但没人测**。
//
// 防的回归（每条都真的会坏事）：
//   ① 少了「data 不是数组就抛错」 → 一次格式异常返回空数组 + complete=true
//      ⇒ 上层认为「拿全了」⇒ **把本地表情库全部删光**
//   ② `complete` 语义写反 → 要么永远不敢删（脏数据累积），要么永远敢删（抖动就清库）
//   ③ count 不夹范围 → 传 9999 让对面吐一堆
//
// 跑法：node test/transport-custom-faces.test.mjs
import assert from 'node:assert';
import { SnowLumaTransport } from '../src/transport/snowluma.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/**
 * 造一个「只替换 _call」的 transport 实例。
 *
 * 为什么直接替换私有方法：`getCustomFaces` 的全部职责就是「RPC + 校验」，
 * 把 RPC 换掉正好只测校验逻辑，不碰网络也不碰 Cordis。
 */
function withCall(res) {
  const tr = new SnowLumaTransport({
    account: { qq: '1' },
    wsUrl: 'ws://127.0.0.1:1',
    httpUrl: 'http://127.0.0.1:1',
    secrets: {},
    log: () => {},
  });
  tr._call = async () => res;
  return tr;
}

console.log('=== getCustomFaces ===');

await t('正常返回 items', async () => {
  const items = [{ emoji_id: '1', url: 'u1' }, { emoji_id: '2', url: 'u2' }];
  const r = await withCall({ status: 'ok', retcode: 0, data: items }).getCustomFaces(100);
  assert.strictEqual(r.items.length, 2);
});

await t('**少于 count → complete=true**（可以删本地多余记录）', async () => {
  const r = await withCall({ status: 'ok', retcode: 0, data: [{}] }).getCustomFaces(100);
  assert.strictEqual(r.complete, true);
});

await t('**拿满 count → complete=false**（不能认为其他已删）', async () => {
  const data = Array.from({ length: 100 }, (_, i) => ({ emoji_id: String(i) }));
  const r = await withCall({ status: 'ok', retcode: 0, data }).getCustomFaces(100);
  assert.strictEqual(r.complete, false);
});

await t('**data 不是数组 → 抛错**（绝不拿空数组去清库）', async () => {
  // 这条最重要：如果返回 [] + complete=true，上层会把本地库删光
  await assert.rejects(
    () => withCall({ status: 'ok', retcode: 0, data: null }).getCustomFaces(),
    /不是数组/,
  );
});

await t('data 是字符串也抛错（不只是 null）', async () => {
  await assert.rejects(
    () => withCall({ status: 'ok', retcode: 0, data: 'oops' }).getCustomFaces(),
    /不是数组/,
  );
});

await t('status 不是 ok → 抛错带原文', async () => {
  await assert.rejects(
    () => withCall({ status: 'failed', retcode: 100, wording: 'token 不对' }).getCustomFaces(),
    /token 不对/,
  );
});

await t('retcode 非 0 也抛错', async () => {
  await assert.rejects(
    () => withCall({ status: 'ok', retcode: 1400, wording: 'file: is required' }).getCustomFaces(),
    /file: is required/,
  );
});

await t('retcode 缺省（undefined）不算错', async () => {
  const r = await withCall({ status: 'ok', data: [{}] }).getCustomFaces();
  assert.strictEqual(r.items.length, 1);
});

await t('count 会被夹在 1..500', async () => {
  const seen = [];
  const mk = (res) => {
    const tr = withCall(res);
    tr._call = async (action, params) => { seen.push(params.count); return res; };
    return tr;
  };
  await mk({ status: 'ok', retcode: 0, data: [] }).getCustomFaces(9999);
  await mk({ status: 'ok', retcode: 0, data: [] }).getCustomFaces(-5);
  await mk({ status: 'ok', retcode: 0, data: [] }).getCustomFaces(0);
  // ⚠️ `0` 变成的是 **100** 不是 1：表达式是 `Number(count) || 100`，
  //    `0` 是 falsy ⇒ 先落到默认值 100，再被 max(1, …) 放过。
  //    这是**原有行为**（老 adapter 就是 `|| 100`），保持一致；
  //    写在这里是为了下次有人看到 `0 → 100` 不要以为是 bug。
  assert.deepStrictEqual(seen, [500, 1, 100]);
});

await t('返回里带 raw（排查用）', async () => {
  const raw = { status: 'ok', retcode: 0, data: [] };
  const r = await withCall(raw).getCustomFaces();
  assert.strictEqual(r.raw, raw);
});

await t('调用的动作名是 fetch_custom_face_detail', async () => {
  let action = '';
  const tr = withCall({ status: 'ok', retcode: 0, data: [] });
  tr._call = async (a) => { action = a; return { status: 'ok', retcode: 0, data: [] }; };
  await tr.getCustomFaces();
  assert.strictEqual(action, 'fetch_custom_face_detail');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
