// 视觉能力探测的回归测试 —— 007 REQ-10 / Task 5.5。
//
// 防的回归：
//   ① 只查模型能力不查 attachments（DSH 内部两个都查，缺一就抛 UNSUPPORTED_CONTENT）
//   ② 探测失败时抛错（那会让配置页整页失败，而它只是「这个功能现在不能用」）
//   ③ 留空 provider/model 时误判成「有视觉」（留空=跟 DSH 默认，能力未知）
//   ④ 手动覆盖开关失效（自定义 provider 未必填 inputModalities，会冤枉能看图的模型）
//
// 跑法：node test/vision.test.mjs
import assert from 'node:assert';
import { probeVision, resolveVisionTarget, listVisionChoices } from '../src/vision.js';

let pass = 0;
let fail = 0;
async function t(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`); pass++;
  } catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

/** mock 一个 Cordis ctx（只实现 get） */
const mkCtx = ({ llm = null, attachments = null } = {}) => ({
  get(key) {
    if (key === 'llm') return llm;
    if (key === 'attachments') return attachments;
    return null;
  },
});

/** mock llm：只实现 resolveModelInfo */
const mkLlm = (map) => ({
  resolveModelInfo: async (provider, model) => {
    const key = `${provider}/${model}`;
    if (!(key in map)) throw new Error(`unknown model ${key}`);
    return { inputModalities: map[key] };
  },
  listProviders: () => [
    { id: 'p1', name: 'Provider One' },
    { id: 'p2', name: 'Provider Two' },
  ],
  listModels: async (provider) => {
    if (provider === 'p1') {
      return [
        { id: 'vision-1', name: 'Vision One', inputModalities: ['text', 'image'] },
        { id: 'text-1', name: 'Text One', inputModalities: ['text'] },
      ];
    }
    if (provider === 'p2') {
      return [{ id: 'vision-1', name: 'Vision One B', inputModalities: ['text', 'image'] }];
    }
    throw new Error('no such provider');
  },
});

const VOICE = mkLlm({ 'p/vision': ['text', 'image'], 'p/textonly': ['text'] });
const baseCfg = (model = 'vision') => ({ llm: { provider: 'p', model } });

console.log('=== resolveVisionTarget：留空回退 ===');

await t('sticker 留空 → 用聊天模型，scoped=false', () => {
  const r = resolveVisionTarget({ llm: { provider: 'p', model: 'm' } });
  assert.deepStrictEqual(r, { provider: 'p', model: 'm', scoped: false });
});

await t('sticker 指定 → 用它，scoped=true', () => {
  const r = resolveVisionTarget({
    llm: { provider: 'p', model: 'm' },
    sticker: { visionProvider: 'vp', visionModel: 'vm' },
  });
  assert.deepStrictEqual(r, { provider: 'vp', model: 'vm', scoped: true });
});

await t('只指定 provider → model 仍回退聊天模型', () => {
  const r = resolveVisionTarget({
    llm: { provider: 'p', model: 'm' },
    sticker: { visionProvider: 'vp' },
  });
  assert.strictEqual(r.provider, 'vp');
  assert.strictEqual(r.model, 'm');
});

console.log('\n=== probeVision：两条件都查 ===');

await t('**有视觉 + 有 attachments → ready**', async () => {
  const r = await probeVision({ ctx: mkCtx({ llm: VOICE, attachments: {} }), config: baseCfg() });
  assert.strictEqual(r.ready, true);
  assert.strictEqual(r.code, 'ok');
  assert.strictEqual(r.canSee, true);
  assert.strictEqual(r.hasAttachments, true);
});

await t('**有视觉但没 attachments → 不 ready**（DSH 内部两个都查）', async () => {
  const r = await probeVision({ ctx: mkCtx({ llm: VOICE, attachments: null }), config: baseCfg() });
  assert.strictEqual(r.ready, false);
  assert.strictEqual(r.code, 'no-attachments');
  assert.ok(r.reason.includes('存图'));
});

await t('模型无视觉 → no-vision', async () => {
  const r = await probeVision({
    ctx: mkCtx({ llm: VOICE, attachments: {} }),
    config: baseCfg('textonly'),
  });
  assert.strictEqual(r.ready, false);
  assert.strictEqual(r.code, 'no-vision');
});

await t('**手动覆盖：模型声明没视觉时也能 ready**', async () => {
  const r = await probeVision({
    ctx: mkCtx({ llm: VOICE, attachments: {} }),
    config: baseCfg('textonly'),
    force: true,
  });
  assert.strictEqual(r.ready, true);
  assert.strictEqual(r.canSee, true);
  assert.ok(r.reason.includes('手动覆盖'));
});

await t('手动覆盖但没 attachments → 仍不 ready', async () => {
  const r = await probeVision({
    ctx: mkCtx({ llm: VOICE, attachments: null }),
    config: baseCfg('textonly'),
    force: true,
  });
  assert.strictEqual(r.ready, false);
  assert.strictEqual(r.code, 'no-attachments');
});

await t('模型不存在 → probe-failed（当「不知道」而不是「没有」）', async () => {
  const r = await probeVision({
    ctx: mkCtx({ llm: VOICE, attachments: {} }),
    config: baseCfg('nope'),
  });
  assert.strictEqual(r.ready, false);
  assert.strictEqual(r.code, 'probe-failed');
});

await t('**留空 provider/model → probe-failed，不能当成有视觉**', async () => {
  const r = await probeVision({ ctx: mkCtx({ llm: VOICE, attachments: {} }), config: {} });
  assert.strictEqual(r.ready, false);
  assert.strictEqual(r.code, 'probe-failed');
});

await t('llm 服务不可用 → llm-unavailable', async () => {
  const r = await probeVision({
    ctx: mkCtx({ llm: null, attachments: {} }),
    config: baseCfg(),
  });
  assert.strictEqual(r.ready, false);
  assert.strictEqual(r.code, 'llm-unavailable');
});

await t('**永不抛错**（任何输入都返回对象）', async () => {
  const weird = [
    { ctx: null, config: null },
    { ctx: {}, config: {} },
    { ctx: mkCtx({ llm: {}, attachments: {} }), config: baseCfg() },
    { ctx: mkCtx({ llm: VOICE, attachments: {} }), config: { sticker: null, llm: null } },
  ];
  for (const w of weird) {
    const r = await probeVision(w);
    assert.ok(r && typeof r.ready === 'boolean', `输入 ${JSON.stringify(w)} 没返回合法结果`);
    assert.ok(typeof r.code === 'string' && r.code.length > 0);
    assert.ok(typeof r.reason === 'string');
  }
});

await t('sticker 单独指定视觉模型时用它探测', async () => {
  const r = await probeVision({
    ctx: mkCtx({ llm: VOICE, attachments: {} }),
    config: {
      llm: { provider: 'p', model: 'textonly' },
      sticker: { visionProvider: 'p', visionModel: 'vision' },
    },
  });
  assert.strictEqual(r.ready, true, '应该用 sticker 指定的 vision 模型');
  assert.strictEqual(r.target.scoped, true);
});

await t('返回里带 target（UI 要显示探测的是哪个模型）', async () => {
  const r = await probeVision({ ctx: mkCtx({ llm: VOICE, attachments: {} }), config: baseCfg() });
  assert.deepStrictEqual(r.target, { provider: 'p', model: 'vision', scoped: false });
});

console.log('\n=== listVisionChoices：给下拉用 ===');

await t('列出 provider 与按 provider 分组的 model', async () => {
  const c = await listVisionChoices({ ctx: mkCtx({ llm: VOICE }) });
  assert.strictEqual(c.providers.length, 2);
  assert.strictEqual(c.modelsByProvider.p1.length, 2);
  assert.strictEqual(c.modelsByProvider.p2.length, 1);
});

await t('每项标注能不能看图', async () => {
  const c = await listVisionChoices({ ctx: mkCtx({ llm: VOICE }) });
  const v = c.modelsByProvider.p1.find((m) => m.value === 'vision-1');
  const tx = c.modelsByProvider.p1.find((m) => m.value === 'text-1');
  assert.strictEqual(v.canSeeImage, true);
  assert.strictEqual(tx.canSeeImage, false);
  assert.ok(v.label.includes('支持图片'));
  assert.ok(tx.label.includes('不支持图片'));
});

await t('扁平列表的 label 带 provider 名（防重名混淆）', async () => {
  const c = await listVisionChoices({ ctx: mkCtx({ llm: VOICE }) });
  const same = c.models.filter((m) => m.value === 'vision-1');
  assert.strictEqual(same.length, 2, '两个 provider 都有 vision-1');
  assert.ok(same[0].label !== same[1].label, 'label 必须能区分');
});

await t('llm 不可用时返回空结构，不抛错', async () => {
  const c = await listVisionChoices({ ctx: mkCtx({ llm: null }) });
  assert.deepStrictEqual(c, { providers: [], modelsByProvider: {}, models: [] });
});

await t('单个 provider 报错不影响其它', async () => {
  const flaky = {
    ...VOICE,
    listModels: async (p) => {
      if (p === 'p1') throw new Error('炸了');
      return [{ id: 'm', name: 'M', inputModalities: ['text'] }];
    },
  };
  const c = await listVisionChoices({ ctx: mkCtx({ llm: flaky }) });
  assert.strictEqual(c.modelsByProvider.p1, undefined);
  assert.strictEqual(c.modelsByProvider.p2.length, 1);
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
