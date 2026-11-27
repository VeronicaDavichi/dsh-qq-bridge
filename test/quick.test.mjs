// 三层判定的单测（2026-11-24）。
//
//   ① 群里已经在复读（纯规则，0 成本）→ 代码直接复读
//   ② 快问快答（maxTokens=1）→ 复读 / **直接选表情分类** / 正常回
//   ③ 正常回复（完整 turn）
//
// 跑法：node test/quick.test.mjs
import assert from 'node:assert';
import {
  buildQuickInput,
  buildQuickSystem,
  parseQuickVerdict,
  quickDecide,
  DEFAULT_CATEGORIES,
  VERDICTS,
} from '../src/quick.js';
import { detectGroupEcho } from '../src/repeat.js';
import { stickerCategoriesFor, stickerCountFor } from '../src/stickers.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try { await fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const mk = (text, senderId = '1', name = '群友') => ({ text, senderId, name });

console.log('=== ① detectGroupEcho：群里已经在复读 ===');

await t('两条一样 → 在复读', () => {
  const r = detectGroupEcho([mk('人类的本质是复读机', '1'), mk('人类的本质是复读机', '2')], { selfQQ: '999' });
  assert.strictEqual(r.echoing, true);
  assert.strictEqual(r.text, '人类的本质是复读机');
});

await t('只有一条 → 不算复读', () => {
  assert.strictEqual(detectGroupEcho([mk('人类的本质是复读机')], { selfQQ: '999' }).echoing, false);
});

await t('**自己说的话绝不参与计数**', () => {
  assert.strictEqual(detectGroupEcho([mk('我说话', '999'), mk('我说话', '999')], { selfQQ: '999' }).echoing, false);
});

await t('别人说一次 + 自己说一次 → 也不算', () => {
  assert.strictEqual(detectGroupEcho([mk('同一句', '1'), mk('同一句', '999')], { selfQQ: '999' }).echoing, false);
});

await t('纯图片占位两条 → 不算', () => {
  assert.strictEqual(detectGroupEcho([mk('[图片]', '1'), mk('[图片]', '2')], { selfQQ: '999' }).echoing, false);
});

await t('标点/空白差异仍算同一句', () => {
  assert.strictEqual(detectGroupEcho([mk('好耶！', '1'), mk('好耶', '2')], { selfQQ: '999' }).echoing, true);
});

await t('取「最靠后」那一组（最近正在刷的）', () => {
  const r = detectGroupEcho([mk('旧梗', '1'), mk('旧梗', '2'), mk('新梗', '3'), mk('新梗', '4')], {
    selfQQ: '999',
  });
  assert.strictEqual(r.text, '新梗');
});

console.log('\n=== ② 表情分类：只认「有图」的分类（2026-11-24 姐姐纠正）===');

await t('空库 → 没有任何分类', async () => {
  assert.deepStrictEqual(await stickerCategoriesFor('2751722562'), []);
});

await t('空库 → 数量为 0', async () => {
  assert.strictEqual(await stickerCountFor('2751722562'), 0);
});

await t('有库 → 按 tags 聚合出分类', async () => {
  const rows = [
    { tags: ['乐', '装傻'] },
    { tags: ['乐'] },
    { tags: ['草'] },
  ];
  const cats = await stickerCategoriesFor('111', { listStickers: async () => rows });
  assert.deepStrictEqual(cats, ['乐', '草', '装傻'], '按出现次数降序，同频按字典序');
});

await t('**不同账号分类不同**（各读各的库）', async () => {
  const lib = {
    '111': [{ tags: ['乐'] }],
    '222': [{ tags: ['草'] }, { tags: ['草'] }],
  };
  const deps = { listStickers: async (qq) => lib[qq] ?? [] };
  assert.deepStrictEqual(await stickerCategoriesFor('111', deps), ['乐']);
  assert.deepStrictEqual(await stickerCategoriesFor('222', deps), ['草']);
});

await t('没有 tags 的图不贡献分类', async () => {
  const cats = await stickerCategoriesFor('111', { listStickers: async () => [{ tags: [] }, {}] });
  assert.deepStrictEqual(cats, []);
});

await t('读库失败 → 空分类（不崩）', async () => {
  const cats = await stickerCategoriesFor('111', {
    listStickers: async () => { throw new Error('库坏了'); },
  });
  assert.deepStrictEqual(cats, []);
});

await t('分类最多 9 个（快问快答要一位数字编号）', async () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ tags: [`t${i}`] }));
  const cats = await stickerCategoriesFor('111', { listStickers: async () => many });
  assert.strictEqual(cats.length, 9);
});

console.log('\n=== ② 提示词：没有分类就不该出现表情选项 ===');

await t('空分类 → 提示词里没有表情选项，只有 R / 0', () => {
  const sys = buildQuickSystem([]);
  assert.ok(sys.includes('R ='));
  assert.ok(sys.includes('0 ='));
  assert.ok(!sys.includes('表情包'), '空库时不许提示表情');
});

await t('有分类 → 提示词里列出带序号的分类', () => {
  const sys = buildQuickSystem(['乐', '草']);
  assert.ok(sys.includes('1=乐'));
  assert.ok(sys.includes('2=草'));
});

await t('默认分类常量是七类（仅作参考语义，不作为实际选项）', () => {
  assert.deepStrictEqual(DEFAULT_CATEGORIES, ['典', '孝', '急', '乐', '绷', '麻', '草']);
});

console.log('\n=== ② 解析：容忍模型不听话 ===');

await t('R / r → 复读', () => {
  assert.strictEqual(parseQuickVerdict('R').verdict, VERDICTS.repeat);
  assert.strictEqual(parseQuickVerdict('r').verdict, VERDICTS.repeat);
});

await t('0 → 正常回复', () => {
  assert.strictEqual(parseQuickVerdict('0').verdict, VERDICTS.reply);
});

await t('数字 → 对应分类', () => {
  assert.deepStrictEqual(parseQuickVerdict('1', ['乐', '草']), { verdict: 'sticker', category: '乐' });
  assert.deepStrictEqual(parseQuickVerdict('2', ['乐', '草']), { verdict: 'sticker', category: '草' });
});

await t('**没有分类时数字不会变成表情**（不能拉起空分类）', () => {
  assert.strictEqual(parseQuickVerdict('1', []).verdict, null);
  assert.strictEqual(parseQuickVerdict('7', []).verdict, null);
});

await t('超出分类数量的数字 → null', () => {
  assert.strictEqual(parseQuickVerdict('9', ['乐', '草']).verdict, null);
});

await t('直接吐分类名也认', () => {
  assert.deepStrictEqual(parseQuickVerdict('乐', ['乐', '草']), { verdict: 'sticker', category: '乐' });
});

await t('容忍中文词（复读 / 正常 / 表情）', () => {
  assert.strictEqual(parseQuickVerdict('复读').verdict, VERDICTS.repeat);
  assert.strictEqual(parseQuickVerdict('正常').verdict, VERDICTS.reply);
  assert.strictEqual(parseQuickVerdict('表情', ['乐']).category, '乐');
});

await t('垃圾输出 → null', () => {
  assert.strictEqual(parseQuickVerdict('').verdict, null);
  assert.strictEqual(parseQuickVerdict('我不知道').verdict, null);
});

await t('输入只带最近几条，且以「只输出」结尾', () => {
  const input = buildQuickInput([mk('甲'), mk('乙'), mk('丙')], 2);
  assert.ok(input.includes('乙') && input.includes('丙'));
  assert.ok(!input.includes('甲'));
  assert.ok(input.includes('只输出'));
});

console.log('\n=== ② quickDecide：调用形态与容错 ===');

function fakeStream(text, opts = {}) {
  const calls = [];
  const fn = (options) => {
    calls.push(options);
    return (async function* () {
      if (opts.throwOn) throw new Error('炸了');
      if (opts.hang) await new Promise((r) => setTimeout(r, opts.hang));
      for (const ch of text) yield { type: 'text-delta', index: 0, text: ch };
      yield { type: 'finish', reason: { kind: 'stop' } };
    })();
  };
  fn.calls = calls;
  return fn;
}

await t('maxTokens 默认 1、temperature 0', async () => {
  const stream = fakeStream('0');
  await quickDecide({ stream, provider: 'p', model: 'm', messages: [mk('在吗')] });
  const opts = stream.calls[0];
  assert.strictEqual(opts.maxTokens, 1);
  assert.strictEqual(opts.temperature, 0);
});

await t('**请求里不能带 stop**（llm-pi-ai 不支持，带上必然失败）', async () => {
  // 2026-11-27 真机：`stop:['\n']` 让 provider 直接返回
  // finish{kind:'error', failure:{code:'UNSUPPORTED_OPTION'}}，
  // 表现为「0ms、空输出」。实测 160 次快问快答调用无一成功。
  const stream = fakeStream('0');
  await quickDecide({ stream, provider: 'p', model: 'm', messages: [mk('在吗')] });
  assert.strictEqual(stream.calls[0].stop, undefined, '带上 stop 就会一直失败');
});

await t('模型吐多行时只看第一行（替代 stop 的单字符保证）', async () => {
  const r = await quickDecide({
    stream: fakeStream('R\n我觉得群里在复读'),
    provider: 'p',
    model: 'm',
    messages: [mk('啊')],
  });
  assert.strictEqual(r.verdict, VERDICTS.repeat);
});

await t('**finish=error 要被记下来**（否则「失败」和「没说话」分不清）', async () => {
  // stream 必须是**函数**（quickDecide 里是 opts.stream({...})），不是异步可迭代对象
  const stream = () => ({
    async *[Symbol.asyncIterator]() {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'UNSUPPORTED_OPTION', message: 'llm-pi-ai does not support x' } } };
    },
  });
  const r = await quickDecide({ stream, provider: 'p', model: 'm', messages: [mk('在吗')] });
  assert.strictEqual(r.finishKind, 'error');
  assert.ok(String(r.finishDetail).includes('UNSUPPORTED_OPTION'), '要带上 failure.code');
  assert.strictEqual(r.error, undefined, '这不是抛错，是 finish 里的 error');
});

await t('吐 R → 复读', async () => {
  const r = await quickDecide({ stream: fakeStream('R'), provider: 'p', model: 'm', messages: [mk('啊')] });
  assert.strictEqual(r.verdict, VERDICTS.repeat);
});

await t('吐分类序号 + 有分类 → 带 category', async () => {
  const r = await quickDecide({
    stream: fakeStream('2'),
    provider: 'p',
    model: 'm',
    messages: [mk('啊')],
    categories: ['乐', '草'],
  });
  assert.strictEqual(r.verdict, VERDICTS.sticker);
  assert.strictEqual(r.category, '草');
});

await t('没有分类时吐数字 → verdict=null（不会假装发图）', async () => {
  const r = await quickDecide({ stream: fakeStream('2'), provider: 'p', model: 'm', messages: [mk('啊')] });
  assert.strictEqual(r.verdict, null);
});

await t('抛错 → verdict=null + error', async () => {
  const r = await quickDecide({
    stream: fakeStream('R', { throwOn: true }),
    provider: 'p',
    model: 'm',
    messages: [mk('啊')],
  });
  assert.strictEqual(r.verdict, null);
  assert.ok(r.error.includes('炸了'));
});

await t('超时 → verdict=null + error=timeout（绝不卡住）', async () => {
  const r = await quickDecide({
    stream: fakeStream('R', { hang: 500 }),
    provider: 'p',
    model: 'm',
    messages: [mk('啊')],
    timeoutMs: 50,
  });
  assert.strictEqual(r.verdict, null);
  assert.strictEqual(r.error, 'timeout');
});

await t('返回里带耗时 ms', async () => {
  const r = await quickDecide({ stream: fakeStream('0'), provider: 'p', model: 'm', messages: [mk('a')] });
  assert.ok(typeof r.ms === 'number' && r.ms >= 0);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
