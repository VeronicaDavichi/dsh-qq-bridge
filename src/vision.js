// 视觉能力探测（007 REQ-10 / Task 5.5）。
//
// 「重建描述」要不要显示，取决于**两件事同时成立**，缺一不可：
//   ① 指定的模型能看图（`inputModalities` 含 'image'）
//   ② `attachments` 服务可用（有地方存图）
//
// ⚠️ 为什么两个都要查：
//   DSH 内部（`dsh-llm-deepseek/lib/index.js:1490`）的检查是
//     `if (model?.inputModalities?.includes('image') !== true || attachments === void 0)
//        throw new LlmError('...requires a vision model and attachment service', 'UNSUPPORTED_CONTENT')`
//   只查其中一个，用户点了「重建描述」才会在发图时炸 —— 那是更差的体验。
//
// ⚠️ 为什么「探测失败」也当「没有视觉」：
//   自定义 provider（hongwang / pi-ai）未必填 inputModalities。
//   直接判死会冤枉能看图的模型，所以 UI 上留一个「我的模型能看图」手动覆盖
//   （默认关）。强开后真不支持，会捕获 UNSUPPORTED_CONTENT 给人话提示。

/**
 * 解析「这次该用哪个模型」：配置里单独指定的优先，留空回退聊天模型。
 *
 * @param {object} config
 * @returns {{ provider: string, model: string, scoped: boolean }}
 *   `scoped` 表示用的是 sticker 专属模型（而不是聊天模型）
 */
export function resolveVisionTarget(config) {
  const sticker = config?.sticker ?? {};
  const llm = config?.llm ?? {};
  const ownProvider = String(sticker.visionProvider ?? '').trim();
  const ownModel = String(sticker.visionModel ?? '').trim();

  const provider = ownProvider || String(llm.provider ?? '').trim();
  const model = ownModel || String(llm.model ?? '').trim();
  return { provider, model, scoped: Boolean(ownProvider || ownModel) };
}

/**
 * 探测视觉能力。
 *
 * **永不抛错** —— 探测失败只是「这个功能现在不能用」，不该让配置页整页失败。
 *
 * @param {object} deps
 * @param {object} deps.ctx           Cordis ctx（用来 get('llm') / get('attachments')）
 * @param {object} deps.config        已 unwrap 的配置
 * @param {boolean} [deps.force]      手动覆盖：「我的模型能看图」（默认关）
 * @returns {Promise<{
 *   ready: boolean,
 *   canSee: boolean,
 *   hasAttachments: boolean,
 *   target: { provider: string, model: string, scoped: boolean },
 *   code: string,
 *   reason: string,
 * }>}
 *   `code` 取值：ok / no-vision / no-attachments / llm-unavailable / probe-failed
 */
export async function probeVision({ ctx, config, force = false }) {
  const target = resolveVisionTarget(config);
  const fail = (code, reason, extra = {}) => ({
    ready: false,
    canSee: false,
    hasAttachments: false,
    target,
    code,
    reason,
    ...extra,
  });

  // ── ① attachments 服务（这一步不依赖模型，先查更省事）──
  let attachments = null;
  try {
    attachments = ctx?.get?.('attachments') ?? null;
  } catch {
    attachments = null;
  }
  const hasAttachments = Boolean(attachments);

  // ── ② llm 服务 ──
  let llm = null;
  try {
    llm = ctx?.get?.('llm') ?? null;
  } catch {
    llm = null;
  }
  if (!llm || typeof llm.resolveModelInfo !== 'function') {
    return fail(
      'llm-unavailable',
      'LLM 服务还没就绪，暂时判断不了模型能不能看图',
      { hasAttachments },
    );
  }

  // ── ③ 模型能力 ──
  const provider = target.provider;
  const model = target.model;
  if (!provider || !model) {
    // 留空 = 跟 DSH 默认走。这时没法只靠 provider/model 查能力，
    // 只能认为「不知道」—— 交给手动覆盖。
    return fail(
      'probe-failed',
      '没指定 provider / model（跟 DSH 默认走），无法判断视觉能力',
      { hasAttachments },
    );
  }

  let canSee = false;
  try {
    const info = await llm.resolveModelInfo(provider, model);
    const modalities = info?.inputModalities;
    canSee = Array.isArray(modalities) && modalities.includes('image');
  } catch (e) {
    // 模型不存在 / 查不到 —— 也是「不知道」
    return fail(
      'probe-failed',
      `查不到模型「${provider} / ${model}」的能力：${String(e?.message ?? e).slice(0, 60)}`,
      { hasAttachments },
    );
  }

  // 手动覆盖：模型声明没视觉，但用户说它有
  if (!canSee && force) {
    return {
      ready: hasAttachments,
      canSee: true,
      hasAttachments,
      target,
      code: hasAttachments ? 'ok' : 'no-attachments',
      reason: hasAttachments
        ? '按手动覆盖认为模型能看图'
        : '模型可能能看图，但 attachments 服务不可用（没地方存图）',
    };
  }

  if (!canSee) {
    return fail(
      'no-vision',
      `模型「${provider} / ${model}」没有声明支持图片`,
      { hasAttachments },
    );
  }

  if (!hasAttachments) {
    return fail('no-attachments', '模型能看图，但 attachments 服务不可用（没地方存图）', {
      hasAttachments,
    });
  }

  return {
    ready: true,
    canSee: true,
    hasAttachments: true,
    target,
    code: 'ok',
    reason: '模型支持图片，attachments 可用',
  };
}

/**
 * 列出可选模型（给配置页的下拉用），每项标注能不能看图。
 *
 * @param {object} deps
 * @param {object} deps.ctx
 * @returns {Promise<{ providers: Array, modelsByProvider: object, models: Array }>}
 */
export async function listVisionChoices({ ctx }) {
  let llm = null;
  try {
    llm = ctx?.get?.('llm') ?? null;
  } catch {
    llm = null;
  }
  if (!llm || typeof llm.listProviders !== 'function') {
    return { providers: [], modelsByProvider: {}, models: [] };
  }

  try {
    const provs = llm.listProviders() ?? [];
    const providers = provs.map((p) => ({ value: p.id, label: p.name || p.id }));
    /** @type {Record<string, Array<{value: string, label: string, canSeeImage: boolean}>>} */
    const modelsByProvider = {};
    /** @type {Array<{value: string, label: string}>} */
    const models = [];

    for (const p of provs) {
      try {
        const list = (await llm.listModels(p.id)) ?? [];
        const mine = list.map((m) => {
          const sees = Array.isArray(m.inputModalities) && m.inputModalities.includes('image');
          return {
            value: m.id,
            label: `${m.name || m.id} · ${sees ? '支持图片' : '不支持图片'}`,
            canSeeImage: sees,
          };
        });
        modelsByProvider[p.id] = mine;
        for (const m of mine) {
          models.push({ value: m.value, label: `${m.label} · ${p.name || p.id}` });
        }
      } catch {
        /* 单个 provider 失败不影响其它 */
      }
    }
    return { providers, modelsByProvider, models };
  } catch {
    return { providers: [], modelsByProvider: {}, models: [] };
  }
}
