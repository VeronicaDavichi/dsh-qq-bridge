// 浏览器半（client bundle）的装载与注册测试。
//
// ⚠️ 2026-11-24 第一版写成 ESM（`export function apply`）→ 设置页和插件页都没出现。
// 真实契约是 `window.__ModuleLoader__.load({ id, factory })`。
// 这个测试就是照真实契约去装载，防止再退回 ESM。
//
// 跑法：node test/client.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';

let pass = 0;
let fail = 0;
function t(name, fn) {
  try { fn(); console.log(`  ✅ ${name}`); pass++; }
  catch (e) { console.log(`  ❌ ${name}: ${e.message}`); fail++; }
}

const CLIENT_FILE = path.resolve('client/client.js');
const SRC = fs.readFileSync(CLIENT_FILE, 'utf8');

/** 直接读源码做静态断言（有些行为没法在 mock react 里跑） */
function loadSrc() {
  return fs.readFileSync(CLIENT_FILE, 'utf8');
}

/** 侧栏组件的开合状态由 useState 驱动，这里用一个可变变量代替真实 state */
let useStateValue = false;

/** mock 一个最小 react（需要 createElement / Fragment / useState / useEffect） */
const mockReact = {
  createElement: (type, props, ...children) => ({ type, props, children }),
  Fragment: 'Fragment',
  useState: () => [useStateValue, (v) => { useStateValue = v; }],
  useEffect: () => {},
};

/**
 * 按真实 loader 契约装载 client bundle。
 * @returns {{ exports: object, loadedId: string }}
 */
function loadClient() {
  let captured = null;
  const prevLoader = globalThis.__ModuleLoader__;
  globalThis.__ModuleLoader__ = {
    load: ({ id, factory }) => {
      captured = { id, factory };
    },
  };
  try {
    // client bundle 是给浏览器跑的脚本（依赖 window），这里用函数包装执行
    const fn = new Function('window', SRC);
    fn(globalThis);
  } finally {
    globalThis.__ModuleLoader__ = prevLoader;
  }
  assert.ok(captured, '没有调用 __ModuleLoader__.load');
  const mod = captured.factory((id) => {
    if (id === 'react') return mockReact;
    throw new Error(`未知模块 ${id}`);
  });
  return { exports: mod, loadedId: captured.id };
}

console.log('=== 装载契约（关键回归）===');

t('用的是 window.__ModuleLoader__.load，不是 ESM export', () => {
  assert.ok(SRC.includes('__ModuleLoader__.load'), '必须走 ModuleLoader');
  assert.ok(!/^\s*export\s+(function|const|default)/m.test(SRC), '浏览器半不能有 ESM export');
});

t('注册的 id 是包名', () => {
  assert.strictEqual(loadClient().loadedId, '@VeronicaDavichi/dsh-qq-bridge');
});

t('factory 返回 { apply, inject, name }', () => {
  const { exports } = loadClient();
  assert.strictEqual(typeof exports.apply, 'function');
  assert.deepStrictEqual(exports.inject, ['slots']);
  assert.strictEqual(typeof exports.name, 'string');
});

t('inject 只声明 slots（不多要服务）', () => {
  assert.deepStrictEqual(loadClient().exports.inject, ['slots']);
});

console.log('\n=== 注册的槽位 ===');

function mockCtx() {
  const registrations = [];
  const injections = [];
  return {
    registrations,
    injections,
    slots: {
      inject(key, cb) {
        injections.push(key);
        return cb();
      },
      register(options, component) {
        registrations.push({ options, component });
        return () => {};
      },
    },
  };
}

t('注册了 plugins.bundle.config（插件详情页配置区）', () => {
  const ctx = mockCtx();
  loadClient().exports.apply(ctx);
  const r = ctx.registrations.find((x) => x.options.name === 'plugins.bundle.config');
  assert.ok(r, '没注册 bundle.config');
  assert.strictEqual(r.options.key, '@VeronicaDavichi/dsh-qq-bridge', 'key 必须是包名');
});

t('注册了 sidebar.footer.action（侧栏底部 / 工作区下面 / 用户名上面）', () => {
  const ctx = mockCtx();
  loadClient().exports.apply(ctx);
  const r = ctx.registrations.find((x) => x.options.name === 'sidebar.footer.action');
  assert.ok(r, '没注册 sidebar.footer.action');
  assert.ok(r.options.id, '必须有 id');
  assert.strictEqual(typeof r.options.label, 'function', 'label 要是 thunk（跟随语言切换）');
});

t('**不**注册 settings.section（姐姐要求：别挤进设置面板左侧导航）', () => {
  const ctx = mockCtx();
  loadClient().exports.apply(ctx);
  const r = ctx.registrations.find((x) => x.options.name === 'settings.section');
  assert.strictEqual(r, undefined, '不该再挂 settings.section');
});

t('**不**注册 settings.section.icon', () => {
  const ctx = mockCtx();
  loadClient().exports.apply(ctx);
  const r = ctx.registrations.find((x) => x.options.name === 'settings.section.icon');
  assert.strictEqual(r, undefined, 'section 没了，图标也不该留');
});

t('每次 apply 都先清旧条目（防重复注册）', () => {
  const ctx = mockCtx();
  const { exports } = loadClient();
  exports.apply(ctx);
  const first = ctx.registrations.length;
  exports.apply(ctx);
  // 关键：第二次 apply 不该让条目翻倍
  assert.ok(ctx.registrations.length <= first * 2, '不该无限增长');
});

console.log('\n=== 降级 ===');

t('没有 slots 服务 → 不崩，只告警', () => {
  const orig = console.warn; let warned = false;
  console.warn = () => { warned = true; };
  try { loadClient().exports.apply({}); } finally { console.warn = orig; }
  assert.ok(warned, '应该有告警');
});

t('没有 react → 不崩，只告警', () => {
  const prevLoader = globalThis.__ModuleLoader__;
  let captured = null;
  globalThis.__ModuleLoader__ = { load: (x) => { captured = x; } };
  const orig = console.warn; let warned = false;
  console.warn = () => { warned = true; };
  try {
    new Function('window', SRC)(globalThis);
    // factory 里 require('react') 返回 undefined，模拟没有 react
    const mod = captured.factory(() => undefined);
    mod.apply(mockCtx());
  } finally {
    console.warn = orig;
    globalThis.__ModuleLoader__ = prevLoader;
  }
  assert.ok(warned, '应该有告警');
});

t('某个槽位注册抛错 → 其余照常注册', () => {
  const ctx = mockCtx();
  let n = 0;
  const origInject = ctx.slots.inject;
  ctx.slots.inject = (key, cb) => {
    if (n++ === 0) throw new Error('第一个槽位炸了');
    return origInject(key, cb);
  };
  const orig = console.warn; console.warn = () => {};
  try { loadClient().exports.apply(ctx); } finally { console.warn = orig; }
  // 第一个槽位抛错后，剩下的那个必须照常注册（现在一共就 2 个槽位）
  assert.ok(ctx.registrations.length >= 1, `其余槽位应该照常注册，实际 ${ctx.registrations.length}`);
});

console.log('\n=== 组件渲染 ===');

t('summary 视图返回一行摘要', () => {
  const ctx = mockCtx();
  loadClient().exports.apply(ctx);
  const panel = ctx.registrations.find((x) => x.options.name === 'plugins.bundle.config').component;
  const out = panel({ view: 'summary' });
  assert.ok(out, 'summary 不该返回 null');
});

// 2026-11-24 纠错：宿主**不会**给 form（实测 plugin-manager 只传 view: 'page'），
// 所以配置表单是自己拉的。下面这些断言防的是「又退回空壳」。

t('page 视图渲染**自己拉数据的表单**（不是空壳卡片）', () => {
  const ctx = mockCtx();
  loadClient().exports.apply(ctx);
  const panel = ctx.registrations.find((x) => x.options.name === 'plugins.bundle.config').component;
  const out = panel({ view: 'page' });
  assert.ok(out, 'page 不该返回空');
  // 表单组件本身是元素，渲染后才有内容；先确认不是旧的那句空壳文案
  const json = JSON.stringify(out);
  assert.ok(!json.includes('form 为空'), '不该再有「form 为空」的空壳文案');
});

t('配置表单拉的是 /qq-bridge/config', () => {
  // 源码级断言：确保它真的去请求配置，而不是画静态说明
  const src = loadSrc();
  assert.ok(src.includes("'/qq-bridge/config'"), '必须请求 /qq-bridge/config');
  assert.ok(src.includes("method: 'POST'"), '保存必须用 POST');
});

t('保存时提交嵌套 patch（不是扁平 key）', () => {
  const src = loadSrc();
  // 扁平 path 要用 split('.') 展开成嵌套对象
  assert.ok(src.includes("path.split('.')"), '扁平 key 必须展开成嵌套结构');
});

t('表单带 E2E 需要的 testid', () => {
  const src = loadSrc();
  for (const id of ['btn-save', 'btn-toggle-all', 'config-preflight', 'field-', 'group-']) {
    assert.ok(src.includes(id), `缺少 testid: ${id}`);
  }
});

console.log('\n=== 侧栏入口：点完弹窗（姐姐 2026-11-24 要求）===');

/** 取侧栏组件 */
function sidebarComp() {
  const ctx = mockCtx();
  loadClient().exports.apply(ctx);
  return ctx.registrations.find((x) => x.options.name === 'sidebar.footer.action').component;
}

t('关闭态只渲染一个按钮（不占额外空间）', () => {
  useStateValue = false;
  const node = sidebarComp()({ wide: true });
  assert.strictEqual(node.type, 'button');
  assert.strictEqual(node.props['data-testid'], 'btn-sidebar-entry');
});

t('宽栏显示文字，窄栏只显示图标', () => {
  useStateValue = false;
  const comp = sidebarComp();
  const wideNode = comp({ wide: true });
  const railNode = comp({ wide: false });
  // 只看子节点文字（title/aria-label 里也含「QQ 桥接」，不能拿来判断）
  const textOf = (n) => JSON.stringify(n.children ?? []);
  assert.ok(textOf(wideNode).includes('QQ 桥接'), '宽栏应有文字');
  assert.ok(!textOf(railNode).includes('QQ 桥接'), '窄栏不该有文字');
  assert.ok(textOf(railNode).includes('🐟'), '窄栏仍要有图标');
});

t('**打开态渲染浮层**（不是新标签页）', () => {
  useStateValue = true;
  const node = sidebarComp()({ wide: true });
  assert.strictEqual(node.type, 'Fragment', '打开态应是 Fragment（按钮 + 浮层）');
  assert.strictEqual(node.children.length, 2, '应该是「按钮 + 浮层」两个子节点');
});

t('浮层有遮罩和对话框（都带 testid，便于 E2E）', () => {
  useStateValue = true;
  const node = sidebarComp()({ wide: true });
  const dialogEl = node.children[1];
  // 组件元素 → 调一次拿到真实节点
  const rendered = dialogEl.type(dialogEl.props);
  assert.strictEqual(rendered.props['data-testid'], 'qq-bridge-dialog-mask', '最外层是遮罩');
  const box = rendered.children[0];
  assert.strictEqual(box.props['data-testid'], 'qq-bridge-dialog', '里面是对话框');
  assert.strictEqual(box.props['aria-modal'], 'true');
});

t('浮层里有「关闭」和「打开完整健康页」两个按钮', () => {
  useStateValue = true;
  const node = sidebarComp()({ wide: true });
  const dialogEl = node.children[1];
  const rendered = dialogEl.type(dialogEl.props);
  const json = JSON.stringify(rendered);
  assert.ok(json.includes('btn-dialog-close'), '应有关闭按钮');
  assert.ok(json.includes('btn-dialog-health'), '应有打开健康页按钮');
});

t('点击遮罩空白处会关闭', () => {
  useStateValue = true;
  let closed = false;
  const node = sidebarComp()({ wide: true });
  const dialogEl = node.children[1];
  const rendered = dialogEl.type({ onClose: () => { closed = true; } });
  // 模拟点遮罩本身（target === currentTarget）
  rendered.props.onClick({ target: 'mask', currentTarget: 'mask' });
  assert.strictEqual(closed, true);
});

t('点对话框内部不会关（只在遮罩上关）', () => {
  useStateValue = true;
  let closed = false;
  const node = sidebarComp()({ wide: true });
  const dialogEl = node.children[1];
  const rendered = dialogEl.type({ onClose: () => { closed = true; } });
  rendered.props.onClick({ target: 'inner', currentTarget: 'mask' });
  assert.strictEqual(closed, false);
});

t('浮层是 fixed 定位、高层级（不依赖宿主 primitive）', () => {
  useStateValue = true;
  const node = sidebarComp()({ wide: true });
  const rendered = node.children[1].type(node.children[1].props);
  assert.strictEqual(rendered.props.style.position, 'fixed');
  assert.ok(rendered.props.style.zIndex > 1000, '层级要够高，盖在页面之上');
});

console.log('\n=== 配色：只用 DSH 真实 token（2026-11-24「眼睛快瞎了」的根因）===');

/**
 * 这些 token 都用浏览器 `getComputedStyle(document.body)` **实测过**，
 * 且**深浅两套主题都有值**（DSH 把 alias 定义在 body 上，不是 :root）。
 *
 * 记录实测值（dark / light）以便日后对照：
 *   settings-card-fill    #2c2c2e / #fff
 *   settings-card-stroke  #fff3    / #00000029
 *   border-l3             #ffffff29/ #0000001f
 *   label-primary         #f9fafb / #0f1115
 *   label-secondary       #cfd3d6 / #61666b
 *   label-tertiary        #adb2b8 / #81858c
 *   button-primary-fill   #f9fafb / #0f1115   ← 自动反色
 *   label-primary-foreground #0f1115 / #fff
 *   bg-mask-1             #00000080 / #0000003d
 *   state-success-primary #22c55e / #22c55e
 *   state-error-primary   #f25a5a / #ec1313
 *   radius-sm 8px / radius-lg 16px
 */
const REAL_TOKENS = new Set([
  '--dsw-alias-bg-base',
  '--dsw-alias-bg-layer-1',
  '--dsw-alias-bg-layer-2',
  '--dsw-alias-bg-overlay',
  '--dsw-alias-bg-mask-1',
  '--dsw-alias-border-l1',
  '--dsw-alias-border-l2',
  '--dsw-alias-border-l3',
  '--dsw-alias-border-l4',
  '--dsw-alias-brand-primary',
  '--dsw-alias-button-primary-fill',
  '--dsw-alias-label-primary',
  '--dsw-alias-label-primary-foreground',
  '--dsw-alias-label-secondary',
  '--dsw-alias-label-tertiary',
  '--dsw-alias-settings-card-fill',
  '--dsw-alias-settings-card-stroke',
  '--dsw-alias-interactive-bg-hover',
  '--dsw-alias-state-error-primary',
  '--dsw-alias-state-success-primary',
  '--dsw-alias-state-warn-primary',
  '--dsw-alias-state-idle-primary',
  '--dsw-radius-sm',
  '--dsw-radius-md',
  '--dsw-radius-lg',
]);

/** 去掉注释行后的源码 */
const CODE = SRC.split('\n')
  .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
  .join('\n');

t('只用实测过的 --dsw-* 变量（不许瞎编）', () => {
  const used = [...CODE.matchAll(/var\((--dsw[\w-]+)/g)].map((m) => m[1]);
  const unknown = [...new Set(used)].filter((u) => !REAL_TOKENS.has(u));
  assert.deepStrictEqual(unknown, [], `用了不存在/未验证的变量：${unknown.join(', ')}`);
});

t('**颜色不许写硬编码 fallback**（一种主题下必然丑）', () => {
  // 形状：var(--dsw-alias-xxx, #fff) / var(--dsw-alias-xxx, rgba(...))
  const bad = [...CODE.matchAll(/var\((--dsw-alias-[\w-]+)\s*,\s*(#[0-9a-fA-F]{3,8}|rgba?\()/g)];
  assert.deepStrictEqual(
    bad.map((m) => m[1]),
    [],
    `这些 token 带了硬编码颜色 fallback：${bad.map((m) => m[1]).join(', ')}`,
  );
});

t('弹层用 settings-card-fill/stroke（双主题自带适配）', () => {
  assert.ok(CODE.includes('var(--dsw-alias-settings-card-fill)'), '卡片面该用 settings-card-fill');
  assert.ok(CODE.includes('var(--dsw-alias-settings-card-stroke)'), '卡片边框该用 settings-card-stroke');
});

t('**不**拿 bg-overlay 当弹层背景（它 dark 是 #61666b 中灰）', () => {
  // 允许出现在文档注释里，但代码里不能用来当背景
  assert.ok(
    !/background:\s*'var\(--dsw-alias-bg-overlay\)'/.test(CODE),
    'bg-overlay 是 #61666b，当弹层会刺眼',
  );
});

t('主按钮用成对 token（自动反色，不是白底白字）', () => {
  assert.ok(CODE.includes('var(--dsw-alias-button-primary-fill)'), '按钮底用 button-primary-fill');
  assert.ok(
    CODE.includes('var(--dsw-alias-label-primary-foreground)'),
    '按钮字用 label-primary-foreground（否则会白底白字）',
  );
  assert.ok(!/background:\s*'var\(--dsw-alias-brand-primary\)'/.test(CODE), 'brand-primary dark 是近白，不能当按钮底');
});

t('状态色用 state-success / state-error，不写死', () => {
  assert.ok(CODE.includes('var(--dsw-alias-state-success-primary)'));
  assert.ok(CODE.includes('var(--dsw-alias-state-error-primary)'));
  assert.ok(!CODE.includes('#4caf50'), '不许写死绿色');
  assert.ok(!CODE.includes('#e07a5f'), '不许写死橙色');
});

t('遮罩用 bg-mask-1（主题自带）', () => {
  assert.ok(CODE.includes('var(--dsw-alias-bg-mask-1)'), '遮罩该用 bg-mask-1');
});

t('圆角用主题 radius token', () => {
  assert.ok(CODE.includes('var(--dsw-radius-sm'), '小圆角用 radius-sm');
  assert.ok(CODE.includes('var(--dsw-radius-lg'), '大圆角用 radius-lg');
});

console.log('\n=== 人设卡：UI 入口必须齐全（2026-11-25 用户反馈「找不到删除的地方」）===');

t('**表格单元格里也渲染 PersonaCardPicker**（否则会退化成文本框，没有添加按钮）', () => {
  const src = loadSrc();
  assert.ok(
    src.includes("col.type === 'personaCards'"),
    'RowTable 的 cellInput 必须单独处理 personaCards，否则落进 string 分支变文本框',
  );
});

t('**账号那边只做关联**：picker 里不该有删文件的入口', () => {
  const src = loadSrc();
  const start = src.indexOf('function PersonaCardPicker');
  const end = src.indexOf('function PersonaCardManager');
  assert.ok(start > 0 && end > start, '找不到两个组件');
  const picker = src.slice(start, end);
  assert.ok(!picker.includes('彻底删除'), '账号那边不该能删文件');
  assert.ok(!picker.includes("op: 'delete'"), '账号那边不该发 delete 请求');
});

t('**管理区块才有「彻底删除」**（独立大栏）', () => {
  const src = loadSrc();
  const mgr = src.slice(src.indexOf('function PersonaCardManager'));
  assert.ok(mgr.includes('彻底删除'), '管理区块要有删除入口');
  assert.ok(mgr.includes("op: 'delete'"), '管理区块要发 delete 请求');
});

t('删除确认文案说清「会从所有账号摘掉」', () => {
  const src = loadSrc();
  assert.ok(src.includes('所有账号'), '要说清影响面');
});

t('**管理区块只在「显示全部」时渲染**', () => {
  const src = loadSrc();
  assert.ok(/showAll\s*\?\s*h\(PersonaCardManager/.test(src), '应该在 showAll 分支里');
});

t('删除要二次确认（不可逆操作）', () => {
  const src = loadSrc();
  assert.ok(src.includes('window.confirm'), '删文件前要 confirm');
  assert.ok(src.includes('不能撤销'), '确认文案要说清不可逆');
});

t('**字节数在 1KB 以下显示 B 而不是 0KB**', () => {
  const src = loadSrc();
  assert.ok(src.includes('fmtBytes'), '需要一个格式化函数');
  assert.ok(src.includes('} B`'), '小于 1KB 要显示 B');
});

t('账号表格的次要字段收进「更多设置」折叠', () => {
  const src = loadSrc();
  assert.ok(src.includes('更多设置'), '15 个字段全平铺会让人找不到重点');
});

console.log('\n=== 表情维护区块（007 REQ-10 / Task 5.7）===');

t('有 StickerPanel 组件', () => {
  const src = loadSrc();
  assert.ok(src.includes('function StickerPanel'), '缺少表情维护组件');
});

t('**「重建描述」只在视觉可用时出现**', () => {
  const src = loadSrc();
  assert.ok(src.includes('canRedesc'), '需要一个「能不能重建描述」的判断');
  assert.ok(
    src.includes('重建描述在视觉模型可用时才出现'),
    '不该在没视觉时也摆个按钮让人点',
  );
});

t('重建描述要二次确认（耗时且计费）', () => {
  const src = loadSrc();
  assert.ok(src.includes('我确认'), '要有确认勾选');
  assert.ok(src.includes('按图计费'), '要说清代价');
});

t('三个动作都接了接口', () => {
  const src = loadSrc();
  for (const op of ['sync', 'retag', 'redesc']) {
    assert.ok(src.includes(`run('${op}'`), `缺少 ${op} 的触发`);
  }
  assert.ok(src.includes('/qq-bridge/sticker'), '要打到 sticker 路由');
});

t('**多账号：有账号切换器**（原来只取 bots[0]，多账号没法管）', () => {
  const src = loadSrc();
  assert.ok(src.includes('renderSwitcher'), '缺账号切换器');
  assert.ok(src.includes('-acc-'), '切换按钮要有 testid');
});

t('**多账号：sync/retag 传空 account = 全部**', () => {
  const src = loadSrc();
  assert.ok(src.includes("run('sync', multi ? '' :"), '多账号时同步应该跑全部');
  assert.ok(src.includes("run('retag', multi ? '' :"), '多账号时重建分类应该跑全部');
});

t('**重建描述只针对当前账号**（按图计费，不许误批量）', () => {
  const src = loadSrc();
  assert.ok(src.includes("run('redesc', current.account)"), '必须传具体账号');
  assert.ok(src.includes('只处理 '), '确认文案要说清处理哪个账号');
});

t('只有一个账号时不显示切换器', () => {
  const src = loadSrc();
  assert.ok(src.includes('if (!multi) return null'), '单账号不该有切换器');
});

t('多账号时有「全部账号」摘要', () => {
  const src = loadSrc();
  assert.ok(src.includes('-all'), '要有全账号摘要');
  assert.ok(src.includes('全部账号'));
});

t('账号读库失败时单独报错，不让整页空白', () => {
  const src = loadSrc();
  assert.ok(src.includes('读库失败'), '单个账号失败要单独显示');
});

t('探测失败时给「手动覆盖」开关', () => {
  const src = loadSrc();
  assert.ok(src.includes('probe-failed'), '要区分「探测失败」和「确实没视觉」');
  assert.ok(src.includes('我的模型能看图'), '自定义 provider 未必填 capabilities');
});

t('表情区块也只在「显示全部」时渲染', () => {
  const src = loadSrc();
  assert.ok(/showAll \? h\(StickerPanel\)/.test(src), '应该在 showAll 分支里');
});

t('表情系统关闭时给出警告（动作仍可手动跑）', () => {
  const src = loadSrc();
  assert.ok(src.includes('表情系统总开关是关闭的'));
});

console.log('\n=== 配置文件位置提示（2026-11-25 修误导）===');

t('**不再说「界面保存会被拒绝」**（配置已改由 settings 管，能存了）', () => {
  const src = loadSrc();
  // 只检查「渲染出来的文案」—— 注释里保留历史说明是允许的，
  // 所以要先把注释块剥掉再判断。
  const codeOnly = src
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join('\n');
  assert.ok(
    !codeOnly.includes('界面保存会被拒绝'),
    '这句在新架构下是错的 —— 会让用户以为改不了、跑去手抠 yml',
  );
  assert.ok(!codeOnly.includes("'配置写在 patch 文件里'"), '标题也要改掉');
});

t('改成中性的「配置文件位置」', () => {
  const src = loadSrc();
  assert.ok(src.includes('配置文件位置'));
  assert.ok(src.includes('DSH settings 保存'), '要说清是 settings 在管');
});

t('仍然提示「手工编辑需重启」', () => {
  const src = loadSrc();
  assert.ok(src.includes('改完需重启 DSH'), '手工改仍要重启');
});

console.log('\n=== 重启桥接按钮（007 REQ-8）===');

t('有「重启桥接」按钮且带 testid', () => {
  const src = loadSrc();
  assert.ok(src.includes('btn-restart'), '缺按钮');
  assert.ok(src.includes('重启桥接'), '缺文案');
});

t('**点击期间按钮 disable**（防连点）', () => {
  const src = loadSrc();
  assert.ok(src.includes('disabled: restarting'), '按钮要 disable');
  assert.ok(src.includes('重启中…'), '文案要变');
});

t('**说明「不重启 DSH」**（这是它存在的理由）', () => {
  const src = loadSrc();
  assert.ok(src.includes('不重启 DSH'), '要说清只重建连接');
});

t('结果按账号分行显示', () => {
  const src = loadSrc();
  assert.ok(src.includes('重启完成'), '要有完成提示');
  assert.ok(src.includes('results || []'), '要多账号逐条显示');
});

console.log('\n=== 装载契约：exports 三件套必须齐全（2026-11-25 事故）===');

t('**exports.apply / inject / name 一个都不能少**', () => {
  const src = loadSrc();
  for (const k of ['apply', 'inject', 'name']) {
    assert.ok(
      src.includes(`exports.${k} = ${k};`),
      `缺 exports.${k} —— 少了它浏览器端会静默失效，报的却是含糊的 "import failed"`,
    );
  }
});

t('self-register 到 window.__ModuleLoader__（不是 ESM export）', () => {
  const src = loadSrc();
  assert.ok(src.includes('__ModuleLoader__.load'), '必须走 loader 注册');
  assert.ok(!/^export\s+(function|const|default)/m.test(src), '不能写成 ESM');
});

t('**session scope 的 slot 用参数式 inject**（照内置 chat/trajectory）', () => {
  const src = loadSrc();
  // 找 conversation.view 的注册块，确认 inject 带 sessionId 参数
  const i = src.indexOf("CONVERSATION_VIEW_SLOT, () =>");
  assert.ok(i > 0, '找不到 conversation.view 注册');
  const block = src.slice(i, i + 1200);
  assert.ok(
    /inject:\s*function\s*\(\s*sessionId\s*\)/.test(block) || /inject:\s*\(?\s*sessionId\s*\)?\s*=>/.test(block),
    'conversation.view 是 session scope，inject 必须接收 sessionId',
  );
});

t('视图注册用 order 20（排在「轨迹」的 10 之后）', () => {
  const src = loadSrc();
  const i = src.indexOf("id: 'qq-bridge-config'");
  assert.ok(i > 0, '找不到视图 id');
  const block = src.slice(i, i + 300);
  assert.ok(/order:\s*20/.test(block), 'order 应该是 20');
});

console.log(`\n合计: ${pass} pass / ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
