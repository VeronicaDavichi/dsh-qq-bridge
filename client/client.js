// dsh-qq-bridge — 浏览器半（client bundle）。
//
// ⚠️ 装载契约照抄已安装的真实样例（dsh-reverse-proxy-gateway）：
// 浏览器半**不是 ESM 模块**，必须自注册到 `window.__ModuleLoader__`：
//
//   window.__ModuleLoader__.load({ id: "<包名>", factory: (require) => {
//     var module = { exports: {} }; var exports = module.exports;
//     ...
//     exports.apply = apply; exports.inject = inject; exports.name = name;
//     return module.exports; } });
//
// 2026-11-24 第一版写成 ESM（`export function apply`）→ **设置页和插件页都没出现**，
// 因为没有构建链的浏览器半只能被 loader 认领。这就是「俩地方都看不见」的根因。
//
// 挂载点（参照 @agents-anywhere/dsh-bridge-next v2.1.0）：
//   ① plugins.bundle.config  key=包名   插件详情页「描述与 rows 之间」的配置区
//   ② sidebar.footer.action  id=自定义  侧边栏底部、工作区列表下面、登录用户名上面
//
// ⚠️ 2026-11-24 姐姐要求：**不要**挂 settings.section（设置面板左侧导航）。
// 那里是「账号与余额 / 通用设置 / 模型 / 内置插件 / Agent 预设」的一级列表，
// 我们挤进去像是个二级设置项，位置也不对。`dsh-bridge-next` 同样只用侧栏，没挂 settings.section。
window.__ModuleLoader__.load({
  id: '@local/dsh-qq-bridge',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    const react = require('react');

    const BUNDLE_SLOT = 'plugins.bundle.config';
    // 官方描述：`Optional actions beside Settings at the sidebar foot`
    // —— 就是侧边栏底部、Settings 旁边那排，视觉上位于工作区列表与登录用户之间。
    const SIDEBAR_FOOTER_SLOT = 'sidebar.footer.action';

    /** 与 package.json 的 name 完全一致 —— 这个槽位用包名做 key */
    const PACKAGE = '@local/dsh-qq-bridge';

    /** 自己的 section id（别复用 DSH 自带的 account/general/models/...） */
    const SECTION_ID = 'dsh-qq-bridge';

    // ⚠️ 不要在这里解构 createElement：拿不到 react 时会在模块加载阶段就抛，
    // 整个 client 半挂掉。改成惰性调用，让 apply 里的检查有机会降级。
    const h = function () {
      return react.createElement.apply(react, arguments);
    };

    /**
     * 样式：只用 DSH 自己的 token，**不写任何硬编码颜色**（2026-11-24 浏览器实测）。
     *
     * DSH 有深浅两套，token 定义在 **body** 上（不是 :root）：
     *
     *   token                          dark        light
     *   --dsw-alias-settings-card-fill  #2c2c2e     #fff      ← 卡片面
     *   --dsw-alias-settings-card-stroke #fff3      #00000029 ← 卡片描边
     *   --dsw-alias-border-l3           #ffffff29   #0000001f
     *   --dsw-alias-label-primary       #f9fafb     #0f1115
     *   --dsw-alias-label-secondary     #cfd3d6     #61666b
     *   --dsw-alias-label-tertiary      #adb2b8     #81858c
     *   --dsw-alias-button-primary-fill #f9fafb     #0f1115  ← 主按钮自动反色
     *   --dsw-alias-label-primary-foreground #0f1115 #fff
     *   --dsw-alias-interactive-bg-hover #ffffff14  #2631480f
     *   --dsw-alias-bg-mask-1           #00000080   #0000003d
     *   --dsw-alias-state-success-primary #22c55e   #22c55e
     *   --dsw-alias-state-error-primary  #f25a5a    #ec1313
     *
     * 踩过的坑（姐姐原话：「我眼睛快瞎了」）：
     *   ① 拿 `bg-overlay` 当弹层背景 —— 它 dark 是 #61666b（中灰），弹出来一块亮灰。
     *   ② 拿 `brand-primary` 当按钮底 + `color:#fff` —— 它 dark 是 #f9fafb，白底白字。
     *   ③ 给颜色写硬编码 fallback —— 一种主题下必然丑。**颜色一律不写 fallback**。
     */
    const S = {
      wrap: { display: 'flex', flexDirection: 'column', gap: '10px', width: '100%' },
      hint: {
        color: 'var(--dsw-alias-label-tertiary)',
        fontSize: '12px',
        lineHeight: '1.5',
      },
      row: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' },
      /** 主按钮 = DSH primary：底色/字色成对使用，深浅主题自动反色 */
      button: {
        padding: '5px 12px',
        borderRadius: 'var(--dsw-radius-sm, 8px)',
        border: '1px solid transparent',
        background: 'var(--dsw-alias-button-primary-fill)',
        color: 'var(--dsw-alias-label-primary-foreground)',
        font: 'inherit',
        fontSize: '12px',
        lineHeight: '1.4',
        cursor: 'pointer',
      },
      /** 次按钮：透明底 + 主题描边（两种主题都看得见） */
      ghost: {
        padding: '5px 12px',
        borderRadius: 'var(--dsw-radius-sm, 8px)',
        border: '1px solid var(--dsw-alias-border-l3)',
        background: 'transparent',
        color: 'var(--dsw-alias-label-primary)',
        font: 'inherit',
        fontSize: '12px',
        lineHeight: '1.4',
        cursor: 'pointer',
      },
      /** 图标按钮（关闭 ×）：24px 见方 */
      iconButton: {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: '24px',
        height: '24px',
        padding: 0,
        border: 'none',
        borderRadius: 'var(--dsw-radius-sm, 8px)',
        background: 'transparent',
        color: 'var(--dsw-alias-label-tertiary)',
        cursor: 'pointer',
        fontSize: '16px',
        lineHeight: 1,
      },
      /** 状态小圆点 */
      dot: {
        display: 'inline-block',
        width: '6px',
        height: '6px',
        borderRadius: '999px',
        flex: '0 0 auto',
      },
      /** 药丸徽标 */
      badge: {
        padding: '0 7px',
        borderRadius: '999px',
        border: '1px solid var(--dsw-alias-border-l3)',
        fontSize: '10px',
        lineHeight: '16px',
        color: 'var(--dsw-alias-label-tertiary)',
      },
    };

    /**
     * 配置面板。
     *
     * `view === 'summary'`：只渲染一行摘要。
     * `view === 'page'`：DSH 会通过 `form`（`ConfigPageForm`）给一个现成的配置表单，直接渲染它。
     * 拿不到 form 时退化成「入口卡片」，至少给两个能点的东西，不留白屏。
     */
    function QQBridgeConfigPanel(props) {
      const view = props?.view;
      const form = props?.form;

      if (view === 'summary') {
        return h('span', { style: S.hint }, 'QQ 桥接：账号 / 唤醒 / 发送 / 复读 / 快问快答');
      }

      if (form) {
        let node = null;
        try {
          if (typeof form.render === 'function') node = form.render();
          else if (form.formComponent) node = h(form.formComponent, { form });
          else if (typeof form === 'function') node = h(form, {});
        } catch (e) {
          console.warn('[qq-bridge] 渲染 DSH 配置表单失败：', e);
        }
        if (node) return h('div', { style: S.wrap }, node);
      }

      return h(
        'div',
        { style: S.wrap },
        h(
          'div',
          { style: S.hint },
          '当前宿主没有把配置表单传进来（form 为空）。可以先用下面的入口检查连接状态。',
        ),
        h(
          'div',
          { style: S.row },
          h(
            'button',
            {
              type: 'button',
              'data-testid': 'link-health',
              style: S.button,
              onClick: () => {
                try {
                  window.open('/qq-bridge/health', '_blank', 'noopener');
                } catch {
                  /* 打不开就算了 */
                }
              },
            },
            '查看健康',
          ),
          h(
            'button',
            {
              type: 'button',
              'data-testid': 'btn-status-console',
              style: S.button,
              onClick: () => {
                fetch('/qq-bridge/status')
                  .then((r) => r.json())
                  .then((j) => console.info('[qq-bridge] status', j))
                  .catch(() => {});
              },
            },
            '打印状态到控制台',
          ),
        ),
        h(
          'div',
          { style: S.hint },
          '账号 token 请用 httpTokenRef / wsTokenRef 指向凭证变量，别在配置里写明文。',
        ),
      );
    }

    /**
     * 侧边栏底部的入口按钮。
     *
     * owner 只给 `wide`（是否宽栏）：
     *   wide=true  → 🐟 + 「QQ 桥接」文字
     *   wide=false → 只渲染 🐟（56px 窄栏放不下文字）
     *
     * 点击**弹出浮层**（姐姐 2026-11-24 要求：点完弹窗就行，不要跳新标签页）。
     * 浮层里只读展示账号连接与故障；真正能改的配置在**插件详情页**
     * （`plugins.bundle.config` 那块的 `form`）。
     */
    function QQBridgeSidebarAction(props) {
      const wide = props?.wide !== false;
      // 2026-11-24 姐姐要求：点完**弹窗**就行，不要跳新标签页。
      const openState = react.useState(false);
      const open = openState[0];
      const setOpen = openState[1];

      const trigger = h(
        'button',
        {
          type: 'button',
          'data-testid': 'btn-sidebar-entry',
          title: 'QQ 桥接 — 查看状态',
          'aria-label': 'QQ 桥接',
          'aria-expanded': open ? 'true' : 'false',
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
            padding: wide ? '4px 8px' : '4px',
            border: 'none',
            borderRadius: '6px',
            background: open ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
            color: 'var(--dsw-alias-label-secondary, inherit)',
            cursor: 'pointer',
            fontSize: '13px',
            lineHeight: '1.4',
          },
          onClick: () => setOpen(!open),
        },
        h('span', { 'aria-hidden': 'true', style: { fontSize: '15px' } }, '🐟'),
        wide ? h('span', null, 'QQ 桥接') : null,
      );

      if (!open) return trigger;
      return h(react.Fragment, null, trigger, h(QQBridgeDialog, { onClose: () => setOpen(false) }));
    }

    /**
     * 状态浮层。
     *
     * 只用 `position: fixed` 铺一层，不依赖 DSH 的任何 primitive ——
     * 之前的教训：require 宿主内部包会在升级时炸。
     *
     * 打开时拉 `/qq-bridge/status` 与 `/qq-bridge/health`，展示账号连接与故障历史。
     */
    function QQBridgeDialog(props) {
      const onClose = props?.onClose;
      const stateTuple = react.useState({ loading: true, status: null, health: null, error: null });
      const state = stateTuple[0];
      const setState = stateTuple[1];

      react.useEffect(() => {
        let cancelled = false;
        const load = async () => {
          try {
            const [s, hh] = await Promise.all([
              fetch('/qq-bridge/status').then((r) => r.json()),
              fetch('/qq-bridge/health').then((r) => r.json()),
            ]);
            if (!cancelled) setState({ loading: false, status: s, health: hh, error: null });
          } catch (e) {
            if (!cancelled) {
              setState({ loading: false, status: null, health: null, error: e?.message ?? String(e) });
            }
          }
        };
        load();
        // Esc 关闭
        const onKey = (ev) => {
          if (ev?.key === 'Escape') onClose?.();
        };
        document.addEventListener('keydown', onKey);
        return () => {
          cancelled = true;
          document.removeEventListener('keydown', onKey);
        };
      }, []);

      const accounts = state.status?.accounts ?? [];
      const statesMap = state.health?.states ?? {};
      const history = state.health?.history ?? [];

      /** 分组容器：和 gateway 的 group 一样，用上边框分隔 */
      const groupStyle = {
        display: 'flex',
        flexDirection: 'column',
        gap: '2px',
        paddingTop: '8px',
        borderTop: '1px solid var(--dsw-alias-border-l1)',
      };
      /** 分组小标题 */
      const groupTitleStyle = {
        fontSize: '11px',
        fontWeight: 600,
        letterSpacing: '0.02em',
        color: 'var(--dsw-alias-label-secondary)',
        marginBottom: '4px',
      };
      /** 一行：左标签 右值 */
      const rowStyle = {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '12px',
        padding: '3px 0',
        fontSize: '12px',
      };
      const valueWrap = { display: 'inline-flex', alignItems: 'center', gap: '6px' };

      /** 状态点 + 文字 */
      const statusPill = (ok, okText, badText) =>
        h(
          'span',
          { style: valueWrap },
          h('span', {
            style: {
              ...S.dot,
              background: ok
                ? 'var(--dsw-alias-state-success-primary)'
                : 'var(--dsw-alias-state-error-primary)',
            },
          }),
          h(
            'span',
            { style: { color: 'var(--dsw-alias-label-secondary)' } },
            ok ? okText : badText,
          ),
        );

      return h(
        'div',
        {
          // 遮罩：铺满整屏，点击空白处关闭
          'data-testid': 'qq-bridge-dialog-mask',
          style: {
            position: 'fixed',
            inset: 0,
            zIndex: 2147483000,
            // 遮罩用 DSH 自己的 mask 色（#00000080），别用自己调的 .35
            background: 'var(--dsw-alias-bg-mask-1)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          },
          onClick: (ev) => {
            // 只在点遮罩本身时关闭，点卡片内部不关
            if (ev?.target === ev?.currentTarget) onClose?.();
          },
        },
        h(
          'div',
          {
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': 'QQ 桥接状态',
            'data-testid': 'qq-bridge-dialog',
            style: {
              width: '400px',
              maxWidth: 'calc(100vw - 48px)',
              maxHeight: 'min(70vh, 520px)',
              overflow: 'auto',
              // 面 = DSH 设置卡片的 fill / stroke（双主题自带适配）
              background: 'var(--dsw-alias-settings-card-fill)',
              color: 'var(--dsw-alias-label-primary)',
              border: '1px solid var(--dsw-alias-settings-card-stroke)',
              borderRadius: 'var(--dsw-radius-lg, 16px)',
              // 阴影是**中性黑**，两种主题下都成立（浅色主题靠它把白卡从白底上托起来）
              boxShadow: '0 8px 28px rgba(0, 0, 0, 0.18), 0 2px 6px rgba(0, 0, 0, 0.08)',
              padding: '16px 18px',
              boxSizing: 'border-box',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
              fontSize: '13px',
              lineHeight: '1.5',
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
              h('span', { 'aria-hidden': 'true', style: { fontSize: '16px' } }, '🐟'),
              h('span', { style: { fontSize: '13px', fontWeight: 600 } }, 'QQ 桥接'),
              state.status?.dryRun
                ? h('span', { style: S.badge }, '演练模式')
                : null,
            ),
            h(
              'button',
              {
                type: 'button',
                'data-testid': 'btn-dialog-close',
                'aria-label': '关闭',
                title: '关闭',
                style: S.iconButton,
                onClick: () => onClose?.(),
              },
              '×',
            ),
          ),

          state.loading
            ? h('div', { style: S.hint }, '读取中…')
            : state.error
              ? h(
                  'div',
                  {
                    style: {
                      ...S.hint,
                      color: 'var(--dsw-alias-state-error-primary)',
                    },
                  },
                  '读取失败：' + state.error,
                )
              : h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },

                  // 账号
                  h(
                    'div',
                    { style: groupStyle },
                    h('div', { style: groupTitleStyle }, '账号'),
                    accounts.length === 0
                      ? h('div', { style: S.hint }, '还没配置账号，到插件详情页填写。')
                      : accounts.map((a) =>
                          h(
                            'div',
                            { key: String(a.qq), style: rowStyle },
                            h(
                              'span',
                              { style: valueWrap },
                              h('span', null, a.qq),
                              a.tokenMode
                                ? h('span', { style: S.badge }, a.tokenMode)
                                : null,
                            ),
                            statusPill(a.connected, '已连接', '未连接'),
                          ),
                        ),
                  ),

                  // 故障
                  Object.keys(statesMap).length > 0
                    ? h(
                        'div',
                        { style: groupStyle },
                        h('div', { style: groupTitleStyle }, '组件状态'),
                        Object.keys(statesMap).map((k) =>
                          h(
                            'div',
                            { key: k, style: rowStyle },
                            h('span', null, k),
                            statusPill(
                              statesMap[k]?.status === 'ok',
                              '正常',
                              statesMap[k]?.detail || '异常',
                            ),
                          ),
                        ),
                      )
                    : null,

                  history.length > 0
                    ? h(
                        'div',
                        { style: S.hint },
                        `最近 ${history.length} 条故障记录，详见健康页。`,
                      )
                    : null,
                ),

          // 底部动作
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
                marginTop: '2px',
              },
            },
            h(
              'span',
              { style: S.hint },
              '配置在「插件管理 → 本插件」里改',
            ),
            h(
              'button',
              {
                type: 'button',
                'data-testid': 'btn-dialog-health',
                style: S.ghost,
                onClick: () => {
                  try {
                    window.open('/qq-bridge/health', '_blank', 'noopener');
                  } catch {
                    /* 打不开就算了 */
                  }
                },
              },
              '完整健康页',
            ),
          ),
        ),
      );
    }

    /** 只需要 slots 服务 */
    const inject = ['slots'];

    const name = 'qq-bridge-client';

    /** @type {Array<() => void>} */
    let contributions = [];

    function disposeContributions() {
      const pending = contributions;
      contributions = [];
      for (let i = 0; i < pending.length; i++) {
        try {
          pending[i]();
        } catch (e) {
          console.warn('[qq-bridge] 旧条目卸载失败', e);
        }
      }
    }

    function apply(ctx) {
      if (!react || typeof react.createElement !== 'function') {
        console.warn('[qq-bridge] 客户端没有 react，配置页未注册');
        return;
      }
      if (!ctx || !ctx.slots || typeof ctx.slots.inject !== 'function' || typeof ctx.slots.register !== 'function') {
        console.warn('[qq-bridge] 客户端没有 slots 服务，配置页未注册');
        return;
      }

      disposeContributions();

      const safeRegister = (label, fn) => {
        try {
          const d = fn();
          if (typeof d === 'function') contributions.push(d);
        } catch (e) {
          console.warn('[qq-bridge] 注册 ' + label + ' 失败：', e);
        }
      };

      // ① 插件详情页的配置区（keyed by 包名）
      safeRegister(BUNDLE_SLOT, () =>
        ctx.slots.inject(BUNDLE_SLOT, () =>
          ctx.slots.register(
            {
              name: BUNDLE_SLOT,
              key: PACKAGE,
              inject: function () {
                return {};
              },
            },
            QQBridgeConfigPanel,
          ),
        ),
      );

      // ② 侧边栏底部（工作区列表下面、登录用户名上面）
      //    owner 只给一个 `wide`（是否宽栏），所以组件要能只渲染图标。
      safeRegister(SIDEBAR_FOOTER_SLOT, () =>
        ctx.slots.inject(SIDEBAR_FOOTER_SLOT, () =>
          ctx.slots.register(
            {
              name: SIDEBAR_FOOTER_SLOT,
              id: SECTION_ID,
              order: 60,
              // label 用 thunk：语言切换时会重新求值
              label: function () {
                return 'QQ 桥接';
              },
              inject: function () {
                return {};
              },
            },
            QQBridgeSidebarAction,
          ),
        ),
      );
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.name = name;
    return module.exports;
  },
});
