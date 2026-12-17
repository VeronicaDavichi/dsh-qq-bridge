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
  id: '@VeronicaDavichi/dsh-qq-bridge',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' });

    const react = require('react');

    const BUNDLE_SLOT = 'plugins.bundle.config';
    // 官方描述：`Optional actions beside Settings at the sidebar foot`
    // —— 就是侧边栏底部、Settings 旁边那排，视觉上位于工作区列表与登录用户之间。
    const SIDEBAR_FOOTER_SLOT = 'sidebar.footer.action';

    /** 会话视图切换区（002）：list slot，scope=session，一次只渲染一个 */
    const CONVERSATION_VIEW_SLOT = 'conversation.view';
  /** 会话右键菜单的外部条目位置（owner 契约：sessionId + displayTitle + useMenuOpenState） */
  const SESSION_MENU_SLOT = 'sidebar.workspaces.session.menu.item';

    /** 与 package.json 的 name 完全一致 —— 这个槽位用包名做 key */
    const PACKAGE = '@VeronicaDavichi/dsh-qq-bridge';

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
     * 配置面板（007 REQ-6 / Task 2.2）。
     *
     * ⚠️ 2026-11-24 实测纠错：宿主**不会**经 `form` 传现成表单过来
     * （plugin-manager 只 `renderSlot(..., { view: 'page' }, { entryKey })`），
     * 所以这里自己拉 `/qq-bridge/config` 并自绘控件。
     *
     * `view === 'summary'`：只渲染一行摘要（详情页折叠时用）。
     * `view === 'page'`：完整配置表单。
     */
    function QQBridgeConfigPanel(props) {
      const view = props?.view;
      if (view === 'summary') {
        return h('span', { style: S.hint }, 'QQ 桥接：账号 / 唤醒 / 发送 / 复读 / 表情');
      }
      return h(QQBridgeConfigForm, null);
    }

    /** 拉配置数据 */
    function useConfigData() {
      const st = react.useState({ loading: true, data: null, error: null });
      const state = st[0];
      const setState = st[1];

      react.useEffect(() => {
        let cancelled = false;
        fetch('/qq-bridge/config', { headers: { accept: 'application/json' } })
          .then((r) => r.json())
          .then((j) => {
            if (cancelled) return;
            if (j.ok) setState({ loading: false, data: j, error: null });
            else setState({ loading: false, data: null, error: j.error || '读取配置失败' });
          })
          .catch((e) => {
            if (!cancelled) setState({ loading: false, data: null, error: String(e?.message ?? e) });
          });
        return () => {
          cancelled = true;
        };
      }, []);

      return state;
    }

    /**
     * 概率控件：滑块 + **可点击的百分比**（2026-11-26 主人要求）。
     *
     * 为什么百分比要能点：滑块 step=0.01，用高 DPI 鼠标很难精确停在「37%」——
     * 稍微一动就跳到 35 或 39。允许直接输入数字是唯一能精确控制的办法。
     *
     * 交互：
     *   点数字   → 变成输入框并全选
     *   Enter    → 提交
     *   失焦     → 提交（点别处不想白输）
     *   Esc      → 取消
     *   越界     → 夹紧到 0~100（不静默丢弃，否则用户以为没生效）
     *   非数字/空 → 不改（输入框收起，值保持）
     */
    function RatioControl(props) {
      const id = props.id;
      const testid = props.testid;
      const min = Number(props.min ?? 0);
      const max = Number(props.max ?? 1);
      const value = props.value;
      const onChange = props.onChange;

      const editSt = react.useState(false);
      const editing = editSt[0];
      const setEditing = editSt[1];
      const draftSt = react.useState('');
      const draft = draftSt[0];
      const setDraft = draftSt[1];
      const inputRef = react.useRef(null);

      const span = max - min || 1;
      const pct = Math.round(((Number(value ?? min) - min) / span) * 100);

      // 进入编辑态时自动聚焦并全选：用户点数字就是奔着「重打一个」来的
      react.useEffect(function () {
        if (!editing) return;
        const el = inputRef.current;
        if (el) {
          el.focus();
          el.select();
        }
      }, [editing]);

      const begin = function () {
        setDraft(String(pct));
        setEditing(true);
      };

      const commit = function () {
        const raw = String(draft).trim();
        setEditing(false);
        setDraft('');
        if (!raw) return; // 空 = 不改
        let n = Number(raw);
        if (!Number.isFinite(n)) return; // 非数字 = 不改
        if (n < 0) n = 0;
        if (n > 100) n = 100;
        onChange(min + (Math.round(n) / 100) * span);
      };

      const cancel = function () {
        setEditing(false);
        setDraft('');
      };

      const slider = h('input', {
        id: id,
        type: 'range',
        'data-testid': testid,
        min: min,
        max: max,
        step: 0.01,
        value: Number(value ?? min),
        onChange: function (e) {
          onChange(Number(e.target.value));
        },
        style: { width: '180px' },
      });

      const numberPart = editing
        ? h('input', {
            ref: inputRef,
            type: 'number',
            min: 0,
            max: 100,
            step: 1,
            'data-testid': testid + '-num',
            value: draft,
            title: '输入 0-100；Enter 确定 / Esc 取消 / 点别处也会确定',
            onChange: function (e) {
              setDraft(e.target.value);
            },
            onBlur: commit,
            onKeyDown: function (e) {
              if (e.key === 'Enter') {
                e.preventDefault();
                commit();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                cancel();
              }
            },
            style: {
              width: '56px',
              padding: '1px 4px',
              borderRadius: 'var(--dsw-radius-sm, 6px)',
              border: '1px solid var(--dsw-alias-border-l3)',
              background: 'var(--dsw-alias-bg-layer-1)',
              color: 'inherit',
              font: 'inherit',
              fontSize: '11px',
              textAlign: 'right',
            },
          })
        : h(
            'button',
            {
              type: 'button',
              'data-testid': testid + '-pct',
              title: '点一下可以直接输入 0-100 的数字',
              onClick: begin,
              style: {
                minWidth: '42px',
                padding: '1px 4px',
                border: '1px dashed transparent',
                borderRadius: 'var(--dsw-radius-sm, 6px)',
                background: 'transparent',
                color: 'var(--dsw-alias-label-secondary)',
                font: 'inherit',
                fontSize: '11px',
                textAlign: 'right',
                cursor: 'text',
              },
            },
            pct + '%',
          );

      return h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
        slider,
        numberPart,
        editing
          ? h(
              'span',
              // nowrap：三列布局下这一格只有 340px，
              // 「Enter 确定 / Esc 取消」会折成两行把行高撑起来
              { style: { ...S.hint, fontSize: '10px', whiteSpace: 'nowrap' } },
              '↵确定·Esc取消',
            )
          : null,
      );
    }


    /** 把一个字段渲染成控件 */
    function renderField(field, value, onChange, opts) {
      const id = `fld-${field.path.replace(/\./g, '-')}`;
      // testid 允许调用方覆盖：会话配置页要用更有语义的名字
      // （`slider-probability` / `sw-atMention`），那是 requirements.md 登记的控件契约。
      const testid = field.testid || `field-${field.path.replace(/\./g, '-')}`;

      const label = h(
        'label',
        { htmlFor: id, style: { fontSize: '12px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } },
        field.what || field.path,
      );

      const meta = [];
      if (field.recommend) meta.push(`推荐：${field.recommend}`);
      if (field.impact) meta.push(`影响：${field.impact}`);
      const metaLine = meta.length
        ? h(
            'div',
            { style: { ...S.hint, fontSize: '11px', marginTop: '2px' } },
            meta.join('　'),
          )
        : null;

      let control = null;

      if (field.type === 'boolean') {
        control = h('input', {
          id,
          type: 'checkbox',
          'data-testid': testid,
          checked: value === true,
          onChange: (e) => onChange(e.target.checked),
          style: { width: '15px', height: '15px', cursor: 'pointer' },
        });
      } else if (field.type === 'enum') {
        // ⚠️ 2026-11-26 修：这里原来只读 `field.options`，而会话配置页传的是
        // `choices`（与下面 'select' 分支一致的字段名）——
        // 结果下拉框里**一个 option 都没有**，渲染成一个空白框，
        // 主人截图说「这个下拉框爆了」就是这个。
        //
        // 两个名字都认（`options` 是老写法，`choices` 是 select 分支用的）。
        // 与 'select' 分支的区别：enum **不加**「留空」选项 ——
        // 会话配置的枚举是必选项（mode 只有 diving/active），
        // 留空会得到一个非法值，保存时还得靠 sanitize 兜，不如从UI上就不给。
        const enumOpts = field.choices ?? field.options ?? [];
        control = h(
          'select',
          {
            id,
            'data-testid': testid,
            value: String(value ?? ''),
            onChange: (e) => onChange(e.target.value),
            style: {
              padding: '4px 8px',
              borderRadius: 'var(--dsw-radius-sm, 8px)',
              border: '1px solid var(--dsw-alias-border-l3)',
              background: 'transparent',
              color: 'inherit',
              font: 'inherit',
              fontSize: '12px',
              minWidth: '160px',
              maxWidth: '100%',
            },
          },
          enumOpts.map((o) =>
            h('option', { key: String(o.value), value: String(o.value) }, o.label),
          ),
        );
      } else if (field.type === 'number' && field.isRatio) {
        // 概率：滑块 + **可点击改成输入框的百分比**（REQ-2：不出现裸 0.05）
        //
        // 2026-11-26 主人要求：滑块 step=0.01，高 DPI 鼠标很难精确停住，
        // 所以百分比要能点开直接打数字。逻辑全在 RatioControl 里。
        control = h(RatioControl, {
          id: id,
          testid: testid,
          min: field.min ?? 0,
          max: field.max ?? 1,
          value: value,
          onChange: onChange,
        });
      } else if (field.type === 'number') {
        control = h('input', {
          id,
          type: 'number',
          'data-testid': testid,
          min: field.min,
          max: field.max,
          value: value === undefined || value === null ? '' : Number(value),
          onChange: (e) => onChange(e.target.value === '' ? undefined : Number(e.target.value)),
          style: {
            padding: '4px 8px',
            width: '100px',
            borderRadius: 'var(--dsw-radius-sm, 8px)',
            border: '1px solid var(--dsw-alias-border-l3)',
            background: 'transparent',
            color: 'inherit',
            font: 'inherit',
            fontSize: '12px',
          },
        });
      } else if (field.type === 'list') {
        // 一行一个，最直观
        control = h('textarea', {
          id,
          'data-testid': testid,
          rows: 3,
          value: Array.isArray(value) ? value.join('\n') : '',
          onChange: (e) =>
            onChange(
              String(e.target.value)
                .split('\n')
                .map((s) => s.trim())
                .filter(Boolean),
            ),
          placeholder: '一行一个',
          style: {
            width: '100%',
            boxSizing: 'border-box',
            padding: '4px 8px',
            borderRadius: 'var(--dsw-radius-sm, 8px)',
            border: '1px solid var(--dsw-alias-border-l3)',
            background: 'transparent',
            color: 'inherit',
            font: 'inherit',
            fontSize: '12px',
            resize: 'vertical',
          },
        });
      } else if (field.type === 'select') {
        // 下拉选择（provider / model）—— 不许手打，手打拼错就静默失效
        const opts = field.choices;
        if (Array.isArray(opts) && opts.length) {
          control = h(
            'select',
            {
              id,
              'data-testid': testid,
              value: value === undefined || value === null ? '' : String(value),
              onChange: (e) => onChange(e.target.value),
              style: {
                padding: '4px 8px',
                borderRadius: 'var(--dsw-radius-sm, 8px)',
                border: '1px solid var(--dsw-alias-border-l3)',
                background: 'transparent',
                color: 'inherit',
                font: 'inherit',
                fontSize: '12px',
                minWidth: '240px',
                maxWidth: '100%',
              },
            },
            // 空值 = 跟 DSH 默认走
            h('option', { value: '' }, '（留空 = 跟 DSH 默认）'),
            opts.map((o) =>
              h('option', { key: String(o.value), value: String(o.value) }, o.label),
            ),
          );
        } else {
          // 候选拉不到时退化成手填（不能锁死用户）
          control = h('input', {
            id,
            type: 'text',
            'data-testid': testid,
            value: value === undefined || value === null ? '' : String(value),
            onChange: (e) => onChange(e.target.value),
            placeholder: '候选列表拉取失败，可手填',
            style: {
              padding: '4px 8px',
              borderRadius: 'var(--dsw-radius-sm, 8px)',
              border: '1px solid var(--dsw-alias-border-l3)',
              background: 'transparent',
              color: 'inherit',
              font: 'inherit',
              fontSize: '12px',
              minWidth: '240px',
            },
          });
        }
      } else if (field.type === 'tags') {
        // 标签输入：回车 / 失焦生成一个 tag，点 × 删除
        control = h(TagInput, { field, testid, value: Array.isArray(value) ? value : [], onChange });
      } else if (field.type === 'skillMap') {
        // 003：「每个 MCP 一句话」—— 键是动态的，所以由服务端告诉前端有哪些 server
        control = h(SkillMapEditor, { field, testid, value, onChange });
      } else if (field.type === 'personaCards') {
        // 人设卡选择器：tag 列表 + 弹框编辑（spec 010）
        control = h(PersonaCardPicker, {
          field,
          testid,
          value: Array.isArray(value) ? value : [],
          onChange,
        });
      } else if (field.type === 'table') {
        // 可增删行的表格（accounts）
        control = h(RowTable, { field, testid, value: Array.isArray(value) ? value : [], onChange });
      } else if (field.type === 'string') {
        control = h('input', {
          id,
          type: 'text',
          'data-testid': testid,
          value: value === undefined || value === null ? '' : String(value),
          onChange: (e) => onChange(e.target.value),
          style: {
            width: '100%',
            boxSizing: 'border-box',
            padding: '4px 8px',
            borderRadius: 'var(--dsw-radius-sm, 8px)',
            border: '1px solid var(--dsw-alias-border-l3)',
            background: 'transparent',
            color: 'inherit',
            font: 'inherit',
            fontSize: '12px',
          },
        });
      } else {
        // 不支持的类型：只读展示，提示去高级 JSON 改
        control = h(
          'div',
          { style: { ...S.hint, fontSize: '11px' } },
          `（这个字段类型暂不在表单里编辑，值：${JSON.stringify(value)?.slice(0, 60)}）`,
        );
      }

      // bare 模式：只返回控件本体，由调用方决定布局（会话配置页用这个）
      if (opts && opts.bare) return control;

      const isInline = field.type === 'boolean' || field.type === 'number' || field.type === 'enum';

      // 布局策略（2026-11-26 主人要求「打勾移到左边」）：
      //
      //   compact（会话配置页）：[控件] [说明文字]
      //     控件靠左、说明在右。因为说明长短不一，控件固定最左才能扫成一竖排，
      //     不用左右横跳找那个 ✓。
      //
      //   默认（全局配置页）：[说明(固定200px)] [控件]
      //     那里字段少、类型杂（输入框、表格），保持原样更稳。
      const controlFlex = field.compact ? '0 0 auto' : '1 1 auto';

      // ⚠️ 2026-12-08 修「空白太多」：`0 0 200px` 里的 200px 是 **flex-basis**，
      //    它作用于**主轴**。而下面字段行对非 inline 字段用的是 `flexDirection: column`
      //    ⇒ basis 变成**高度** ⇒ 说明文字那一块被撑成 200px 高，下方留一大片空白。
      //    （实测：`用哪个 LLM 提供商` 那一行 267px 高，其中标签块占 200px。）
      //
      //    正确做法：200px 只在**行方向**（inline 控件）时当宽度用；列方向让高度自适应。
      const isRowLayout = isInline;
      const labelStyle = field.compact
        ? { flex: '1 1 auto', minWidth: 0 }
        : isRowLayout
          ? { flex: '0 0 200px', minWidth: 0 }
          : { flex: '0 0 auto', width: '100%', minWidth: 0 };

      const labelNode = h(
        'div',
        { style: labelStyle },
        label,
        field.volatile
          ? h('span', { style: { ...S.badge, marginLeft: '6px' } }, '热改')
          : null,
        // compact 时 metaLine（推荐/影响）跟着说明走，放在文字下面
        field.compact ? metaLine : null,
      );
      const controlNode = h('div', { style: { flex: controlFlex } }, control);

      return h(
        'div',
        {
          key: field.path,
          style: {
            display: 'flex',
            flexDirection: isInline ? 'row' : 'column',
            // compact 时控件顶部对齐：多行说明时 checkbox 不该垂直居中
            alignItems: isInline ? (field.compact ? 'flex-start' : 'center') : 'stretch',
            gap: isInline ? '10px' : '4px',
            padding: '6px 0',
            minWidth: 0,
          },
        },
        // 顺序：compact 且有控件时，控件先（左）
        ...(field.compact && isInline ? [controlNode, labelNode] : [labelNode, controlNode]),
        field.compact ? null : metaLine,
      );
    }

    /**
     * 标签输入：回车或失焦时把输入框内容变成一个标签，点 × 删掉。
     *
     * 为什么不用多行文本：群号、关键词这类「一组短值」用换行编辑时，
     * 用户分不清「我加的空行算不算一个值」，也不好删中间某一个。
     */
    function TagInput(props) {
      const { field, testid, value, onChange } = props;
      const st = react.useState('');
      const text = st[0];
      const setText = st[1];

      const commit = () => {
        const t = String(text ?? '').trim();
        if (!t) return;
        // 支持逗号/顿号/空格分隔一次加多个
        const parts = t.split(/[,，、\s]+/).map((s) => s.trim()).filter(Boolean);
        const next = [...value];
        for (const p of parts) if (!next.includes(p)) next.push(p);
        onChange(next);
        setText('');
      };

      const remove = (tag) => onChange(value.filter((v) => v !== tag));

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '6px', width: '100%' } },
        value.length
          ? h(
              'div',
              { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } },
              value.map((tag) =>
                h(
                  'span',
                  {
                    key: String(tag),
                    'data-testid': `${testid}-tag`,
                    style: {
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      padding: '2px 4px 2px 8px',
                      borderRadius: '999px',
                      border: '1px solid var(--dsw-alias-border-l3)',
                      background: 'var(--dsw-alias-bg-layer-2)',
                      fontSize: '12px',
                      lineHeight: '18px',
                    },
                  },
                  h('span', null, String(tag)),
                  h(
                    'button',
                    {
                      type: 'button',
                      'aria-label': `删除 ${tag}`,
                      style: {
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--dsw-alias-label-tertiary)',
                        cursor: 'pointer',
                        fontSize: '13px',
                        lineHeight: 1,
                        padding: '0 2px',
                      },
                      onClick: () => remove(tag),
                    },
                    '×',
                  ),
                ),
              ),
            )
          : null,
        h('input', {
          type: 'text',
          'data-testid': testid,
          value: text,
          placeholder: '输入后回车添加（逗号/空格可一次加多个）',
          onChange: (e) => setText(e.target.value),
          onBlur: commit,
          onKeyDown: (e) => {
            if (e?.key === 'Enter') {
              e.preventDefault();
              commit();
            } else if (e?.key === 'Backspace' && !text && value.length) {
              // 空输入时退格删最后一个，符合标签输入的直觉
              onChange(value.slice(0, -1));
            }
          },
          style: {
            padding: '4px 8px',
            borderRadius: 'var(--dsw-radius-sm, 8px)',
            border: '1px solid var(--dsw-alias-border-l3)',
            background: 'transparent',
            color: 'inherit',
            font: 'inherit',
            fontSize: '12px',
          },
        }),
      );
    }

    /**
     * 可增删行的表格（账号列表用）。
     *
     * 行内每个格子是一个输入框；布尔是勾选，0~1 数字是数字框（不做滑块，格子太窄）。
     */
    /**
     * 表格单元格里的「标签输入」：胶囊 + 回车添加 + 点 × 删除。
     *
     * 为什么单独写一个而不是直接用 TagInput：
     *   TagInput 是给整行字段用的（占满宽度、字号 12、placeholder 很长），
     *   塞进表格单元格会撑破行高。这里做紧凑版：胶囊更小、输入框同一行内。
     *
     * 关键点：**输入中的文本不写回 value**（只在回车/失焦时才提交）。
     * 这样打字时光标不会跳，也不会把半截值当成一个 tag。
     */
    function CellTagInput(props) {
      const { testid, value, placeholder, onChange } = props;
      const list = Array.isArray(value) ? value : [];
      const draftSt = react.useState('');
      const draft = draftSt[0];
      const setDraft = draftSt[1];

      const commit = () => {
        const parts = String(draft)
          .split(/[,，\s]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        setDraft('');
        if (!parts.length) return;
        const seen = new Set(list);
        const next = [...list];
        for (const p of parts) {
          if (seen.has(p)) continue;
          seen.add(p);
          next.push(p);
        }
        if (next.length !== list.length) onChange(next);
      };
      const remove = (t) => onChange(list.filter((x) => x !== t));

      return h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px' } }, [
        ...list.map((tag) =>
          h(
            'span',
            {
              key: String(tag),
              'data-testid': `${testid}-tag`,
              style: {
                display: 'inline-flex',
                alignItems: 'center',
                gap: '2px',
                padding: '1px 2px 1px 6px',
                borderRadius: '999px',
                border: '1px solid var(--dsw-alias-border-l3)',
                background: 'var(--dsw-alias-bg-layer-2)',
                fontSize: '11px',
                lineHeight: '16px',
                maxWidth: '100%',
              },
            },
            h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, String(tag)),
            h(
              'button',
              {
                type: 'button',
                'data-testid': `${testid}-tag-remove`,
                'aria-label': `删除 ${tag}`,
                style: {
                  border: 'none',
                  background: 'transparent',
                  color: 'var(--dsw-alias-label-tertiary)',
                  cursor: 'pointer',
                  fontSize: '12px',
                  lineHeight: 1,
                  padding: '0 2px',
                },
                onClick: () => remove(tag),
              },
              '×',
            ),
          ),
        ),
        h('input', {
          type: 'text',
          'data-testid': testid,
          value: draft,
          placeholder,
          onChange: (e) => setDraft(e.target.value),
          onBlur: commit,
          onKeyDown: (e) => {
            if (e?.key === 'Enter') {
              e.preventDefault();
              commit();
            }
            // 空输入时按退格删最后一个（跟 TagInput 一样的手感）
            if (e?.key === 'Backspace' && !draft && list.length) {
              e.preventDefault();
              remove(list[list.length - 1]);
            }
          },
          style: {
            flex: '1 1 80px',
            minWidth: '80px',
            boxSizing: 'border-box',
            padding: '2px 6px',
            borderRadius: 'var(--dsw-radius-sm, 8px)',
            border: '1px solid var(--dsw-alias-border-l3)',
            background: 'transparent',
            color: 'inherit',
            font: 'inherit',
            fontSize: '11px',
          },
        }),
      ]);
    }

    function RowTable(props) {
      const { field, testid, value, onChange } = props;
      const columns = field.columns ?? [];

      const setCell = (rowIndex, key, v) => {
        const next = value.map((row, i) => (i === rowIndex ? { ...row, [key]: v } : row));
        onChange(next);
      };
      const addRow = () => {
        /** @type {object} */
        const blank = {};
        for (const c of columns) {
          if (c.type === 'boolean') blank[c.key] = c.default === true;
          else if (c.type === 'number') blank[c.key] = c.default ?? 0;
          else if (c.type === 'list' || c.type === 'tags') blank[c.key] = [];
          else blank[c.key] = '';
        }
        onChange([...value, blank]);
      };
      const removeRow = (i) => onChange(value.filter((_, idx) => idx !== i));

      const cellInput = (row, rowIndex, col) => {
        const v = row?.[col.key];
        const style = {
          width: '100%',
          boxSizing: 'border-box',
          padding: '3px 6px',
          borderRadius: 'var(--dsw-radius-sm, 8px)',
          border: '1px solid var(--dsw-alias-border-l3)',
          background: 'transparent',
          color: 'inherit',
          font: 'inherit',
          fontSize: '12px',
        };
        if (col.type === 'boolean') {
          return h('input', {
            type: 'checkbox',
            checked: v === true,
            onChange: (e) => setCell(rowIndex, col.key, e.target.checked),
          });
        }
        if (col.type === 'number') {
          return h('input', {
            type: 'number',
            value: v === undefined || v === null ? '' : Number(v),
            onChange: (e) => setCell(rowIndex, col.key, e.target.value === '' ? undefined : Number(e.target.value)),
            style,
          });
        }
        if (col.type === 'list' || col.type === 'tags') {
          // ⚠️ 2026-12-08 修：这里原来是个「逗号分隔」的纯文本框。
          //
          // 问题不是难看，是**改不动**：群号那种值一旦多了，用户没法单独删掉中间一个
          // （只能在文本框里数逗号）；而且 `onChange` 每次按键都 split 一次，
          // 光标会跳 —— 实测「914841492」想改成「914841492,485490399」时
          // 打到一半就被重算成数组、光标移回开头。
          //
          // 改成标签：每个值一个胶囊（点 × 删），下面一个输入框回车添加。
          // 与 TagInput 视觉一致，但布局收紧成单元格样式。
          return h(CellTagInput, {
            testid: `${testid}-${col.key}-${rowIndex}`,
            value: Array.isArray(v) ? v.map(String) : [],
            placeholder: col.placeholder ?? '回车添加',
            onChange: (next) => setCell(rowIndex, col.key, next),
          });
        }
        // 人设卡：表格单元格里也要用完整的选择器（tag + 弹框），
        // 不能退化成文本框 —— 2026-11-25 一开始就漏了这条，
        // 结果配置页里根本找不到「添加人设卡」的入口。
        if (col.type === 'personaCards') {
          return h(PersonaCardPicker, {
            field: col,
            testid: `${testid}-${col.key}`,
            value: Array.isArray(v) ? v : [],
            onChange: (next) => setCell(rowIndex, col.key, next),
          });
        }
        if (col.type === 'enum' || col.type === 'select') {
          const opts = col.choices ?? col.options ?? [];
          return h(
            'select',
            {
              'data-testid': `${testid}-${col.key}`,
              value: v === undefined || v === null ? '' : String(v),
              onChange: (e) => setCell(rowIndex, col.key, e.target.value),
              style: {
                ...style,
                minWidth: '140px',
              },
            },
            opts.map((o) =>
              h('option', { key: String(o.value), value: String(o.value) }, o.label),
            ),
          );
        }
        return h('input', {
          type: 'text',
          value: v === undefined || v === null ? '' : String(v),
          onChange: (e) => setCell(rowIndex, col.key, e.target.value),
          style,
        });
      };

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '8px', width: '100%' } },
        value.length === 0
          ? h('div', { style: S.hint }, '还没有账号 —— 点下面的「＋ 加一行」')
          : h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
              value.map((row, rowIndex) =>
                h(
                  'div',
                  {
                    key: rowIndex,
                    'data-testid': `${testid}-row`,
                    style: {
                      border: '1px solid var(--dsw-alias-border-l3)',
                      borderRadius: 'var(--dsw-radius-sm, 8px)',
                      padding: '8px 10px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                    },
                  },
                  h(
                    'div',
                    { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
                    h('span', { style: { ...S.hint, fontWeight: 600 } }, `第 ${rowIndex + 1} 个账号`),
                    h(
                      'button',
                      {
                        type: 'button',
                        'data-testid': `${testid}-remove`,
                        style: { ...S.iconButton, width: 'auto', padding: '0 8px', fontSize: '12px', color: 'var(--dsw-alias-state-error-primary)' },
                        onClick: () => removeRow(rowIndex),
                      },
                      '删除',
                    ),
                  ),
                  // 关键字段直接显示
                  columns.filter((col) => col.essential !== false).map((col) =>
                    h(
                      'div',
                      { key: col.key, style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                      h(
                        'span',
                        { style: { ...S.hint, flex: '0 0 150px', fontSize: '11px' } },
                        col.what || col.key,
                      ),
                      h('div', { style: { flex: '1 1 auto' } }, cellInput(row, rowIndex, col)),
                    ),
                  ),
                  // 次要字段收进「更多设置」——15 个字段全平铺会让人找不到重点
                  columns.filter((col) => col.essential === false).length
                    ? h(
                        'details',
                        { style: { marginTop: '2px' } },
                        h(
                          'summary',
                          {
                            style: {
                              ...S.hint,
                              cursor: 'pointer',
                              userSelect: 'none',
                              fontSize: '11px',
                              padding: '2px 0',
                            },
                          },
                          `更多设置（${columns.filter((col) => col.essential === false).length} 项：昵称 / 端口 / 明文 token / 演练模式 / 会话前缀 / 工作区 / 插件）`,
                        ),
                        h(
                          'div',
                          { style: { display: 'flex', flexDirection: 'column', gap: '6px', paddingTop: '6px' } },
                          columns.filter((col) => col.essential === false).map((col) =>
                            h(
                              'div',
                              { key: col.key, style: { display: 'flex', alignItems: 'center', gap: '8px' } },
                              h(
                                'span',
                                { style: { ...S.hint, flex: '0 0 150px', fontSize: '11px' } },
                                col.what || col.key,
                              ),
                              h('div', { style: { flex: '1 1 auto' } }, cellInput(row, rowIndex, col)),
                            ),
                          ),
                        ),
                      )
                    : null,
                ),
              ),
            ),
        h(
          'button',
          {
            type: 'button',
            'data-testid': `${testid}-add`,
            style: { ...S.ghost, alignSelf: 'flex-start' },
            onClick: addRow,
          },
          '＋ 加一行',
        ),
      );
    }

    /**
     * 人设卡编辑框「有没有未保存的改动」（010 Task 3.2）。
     *
     * 为什么要有：改了一半点了别处 / 按了取消，改动就没了 —— 而人设卡正文
     * 往往是粘贴一大段进去的，丢了很难复原。所以关之前先问一句。
     *
     * 判定方式：拿当前 name/content 和**打开时的快照**比。
     * 不能靠「有没有键盘事件」—— 粘贴、拖拽、撤销都会改内容但未必触发我们挂的监听。
     */
    function pdDirty(dlg) {
      if (!dlg) return false;
      const o = dlg.orig;
      if (!o) return false; // 没有快照就不敢拦（宁可放行，也别误弹窗）
      return String(dlg.name ?? '') !== String(o.name ?? '') || String(dlg.content ?? '') !== String(o.content ?? '');
    }

    /** 有未保存改动时问一句；返回 true 表示「可以关」 */
    function pdCanClose(dlg) {
      if (!pdDirty(dlg)) return true;
      try {
        return window.confirm('这张人设卡还有没保存的改动，关掉就没了。确定要关吗？');
      } catch {
        // 某些内嵌环境里 confirm 不可用 —— 那就放行，不要卡死在这
        return true;
      }
    }

    /**
     * 人设卡「关联选择器」—— 只做关联，不管理卡片本身。
     *
     * 主人 2026-11-25 的职责划分：
     *   **账号这边只做关联**：添加 / 移除引用，不删卡片文件。
     *   **管理卡片（新建 / 编辑 / 真删）在「显示全部」里那个独立的「人设卡管理」大栏**。
     *
     * 所以这里：
     *   - 「＋ 关联人设卡」→ 弹框新建一张卡并挂上（新建也是管理动作，但放在这里更顺手）
     *   - 点 tag → 弹框看/改正文
     *   - tag 的 × → **只解除这个账号的引用**，文件保留
     *   - **没有**「删除这张卡」按钮
     */
    /**
     * 003：「每个 MCP 一句话」编辑器。
     *
     * 为什么不是普通输入框：值是 `Record<serverName, string>`，键是**动态的**
     * （取决于这个账号加载了哪些 MCP），所以必须由服务端告诉前端「有哪些」。
     *
     * 三个设计点：
     *   ① 只列**可见**的 MCP（被 mcpAllow/mcpDeny 挡掉的不出现 —— 给不存在的东西写说明是误导）
     *   ② 输入框留空 = 用内置默认（placeholder 显示默认文本，让用户知道不填也有话说）
     *   ③ 预览在**服务端**算（渲染规则只有一份，两边各写一份必然对不上）
     */

    /**
     * 把**当前表单里**的 mcpAllow 并进 mcpVisible，供 skillMap 的候选列表使用。
     *
     * 为什么需要：`mcpVisible` 是打开页面时从服务端取的快照。用户在
     * 「只保留这些 MCP」里刚打完 `amarantine`，快照里还没有它 ——
     * 上面那块就一直显示「还没有可写的 MCP」，看起来像配不了。
     *
     * 这里做的是**乐观预览**：按「用户当前想保留的」算一遍。真正生效仍然要保存。
     *
     * @param {string[]} base    服务端给的 mcpVisible
     * @param {string[]} allow   表单里当前的 mcpAllow
     * @param {string[]} deny    表单里当前的 mcpDeny
     * @returns {string[]}
     */
    function mergeVisibleForDraft(base, allow, deny) {
      const asList = (v) =>
        Array.isArray(v) ? v.map((x) => String(x ?? '').trim()).filter(Boolean) : [];
      const allowList = asList(allow);
      const denyList = asList(deny);
      // 服务端给的 + 表单里刚填的（`mcpAllow` 非空时它本身就是可见集合，并进去等价）
      const merged = [...new Set([...asList(base), ...allowList])];
      const denySet = new Set(denyList);
      const allowSet = new Set(allowList);
      return merged.filter((n) => {
        if (denySet.has(n)) return false;
        if (allowSet.size > 0 && !allowSet.has(n)) return false;
        return true;
      });
    }

    function SkillMapEditor(props) {
      const { field, testid, value, onChange } = props;
      const map = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
      const servers = Array.isArray(field.mcpVisible) ? field.mcpVisible : [];
      const defaults = field.skillDefaults && typeof field.skillDefaults === 'object' ? field.skillDefaults : {};
      const sessionId = String(field.sessionId ?? '');
      // 哪些 MCP **真的加载了**。没加载的也允许写说明（提前配），但要标出来 ——
      // 否则用户会以为「写了就会生效」，其实工具还没接上。
      const loaded = Array.isArray(field.mcpLoaded) ? field.mcpLoaded.map(String) : [];
      const isLoaded = (n) => loaded.includes(n);

      const pvSt = react.useState(String(field.skillPreview ?? ''));
      const preview = pvSt[0];
      const setPreview = pvSt[1];
      const busySt = react.useState(false);
      const busy = busySt[0];
      const setBusy = busySt[1];

      // 实时预览：防抖 350ms 打一次服务端（纯计算，不落库）
      const timer = react.useRef(null);
      const refreshPreview = (draft) => {
        if (!sessionId) return;
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          setBusy(true);
          fetch('/qq-bridge/session-config', {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ op: 'skill-preview', sessionId, mcpSkills: draft }),
          })
            .then((r) => r.json())
            .then((j) => {
              if (j.ok) setPreview(String(j.skillPreview ?? ''));
            })
            .catch(() => {
              /* 预览失败不影响编辑 */
            })
            .finally(() => setBusy(false));
        }, 350);
      };

      const rows = servers.length
        ? servers.map((name) =>
            h(
              'div',
              {
                key: name,
                // width:'100%'：父级的 align-items 未必是 stretch（实测只给了 346px，
                // 导致「未加载」被挤、输入框只剩 218px）。显式写死不靠继承。
                style: { display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '6px', width: '100%' },
              },
              [
              h('code', {
                style: {
                  // 2026-12-08：原来是 minWidth 150px，配上徽标后把输入框挤没了。
                  // 改成 flexShrink:0 + 自适应宽度（长名字靠 ellipsis 截，title 里有全名）。
                  flexShrink: 0,
                  maxWidth: '180px',
                  fontSize: '12px',
                  opacity: 0.85,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                },
                title: name,
              }, name),
              isLoaded(name)
                ? null
                : h(
                    'span',
                    {
                      'data-testid': `${testid}-${name}-unloaded`,
                      title: '这个 MCP 还没加载 —— 说明可以先写着，但要它生效得先在账号里加载',
                      // nowrap + flexShrink:0：不加的话在窄容器里会被挤成一个字一行
                      style: { ...S.badge, fontSize: '10px', whiteSpace: 'nowrap', flexShrink: 0 },
                    },
                    '未加载',
                  ),
              h('input', {
                type: 'text',
                'data-testid': `${testid}-${name}`,
                value: String(map[name] ?? ''),
                placeholder: String(defaults[name] ?? '（这个 MCP 没有内置说明，留空就不注入）'),
                onChange: (e) => {
                  const next = { ...map };
                  if (String(e.target.value).trim() === '') delete next[name];
                  else next[name] = e.target.value;
                  onChange(next);
                  refreshPreview(next);
                },
                style: {
                  flex: '1',
                  minWidth: '200px',
                  padding: '4px 8px',
                  borderRadius: 'var(--dsw-radius-sm, 8px)',
                  border: '1px solid var(--dsw-alias-border-l3)',
                  background: 'transparent',
                  color: 'inherit',
                  fontSize: '12px',
                },
              }),
            ]),
          )
        : h(
            'div',
            { 'data-testid': testid + '-empty', style: { ...S.hint, fontSize: '12px' } },
            '还没有可写的 MCP —— 在下面「只保留这些 MCP」里填一个名字（比如 amarantine），这里就会出现可填项。',
          );

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', width: '100%' } }, [
        h('div', { key: 'rows', style: { width: '100%' } }, rows),
        h('div', { key: 'pv', style: { marginTop: '4px' } }, [
          h('div', { style: { ...S.hint, fontSize: '11px', marginBottom: '3px' } },
            busy ? '模型会看到的文本（计算中…）' : '模型会看到的文本（实时预览）'),
          h('pre', {
            'data-testid': testid + '-preview',
            style: {
              margin: 0,
              padding: '8px',
              fontSize: '11px',
              lineHeight: 1.5,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              background: 'var(--dsw-alias-bg-layer-2)',
              borderRadius: 'var(--dsw-radius-sm, 8px)',
              maxHeight: '160px',
              overflow: 'auto',
              opacity: preview ? 1 : 0.6,
            },
          }, preview || '（当前不会注入任何工具说明）'),
        ]),
      ]);
    }

    function PersonaCardPicker(props) {
      const { field, testid, value, onChange } = props;
      const cards = Array.isArray(value) ? value : [];

      // 所有已存在的卡片（用来弹选单 + 判断哪些能加）
      const libSt = react.useState({ loading: true, list: [] });
      const lib = libSt[0];
      const setLib = libSt[1];

      // 弹框：null = 关；{ mode:'new'|'edit', name, content, renameFrom }
      const dlgSt = react.useState(null);
      const dlg = dlgSt[0];
      const setDlg = dlgSt[1];
      const busySt = react.useState(false);
      const busy = busySt[0];
      const setBusy = busySt[1];
      const msgSt = react.useState('');
      const msg = msgSt[0];
      const setMsg = msgSt[1];

      const reload = () => {
        fetch('/qq-bridge/personas', { headers: { accept: 'application/json' } })
          .then((r) => r.json())
          .then((j) => {
            if (j.ok) setLib({ loading: false, list: j.personas ?? [] });
            else setLib({ loading: false, list: [], error: j.error });
          })
          .catch((e) => setLib({ loading: false, list: [], error: String(e?.message ?? e) }));
      };

      react.useEffect(() => {
        reload();
      }, []);

      const openEdit = (name) => {
        setMsg('');
        fetch('/qq-bridge/personas', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ op: 'read', name }),
        })
          .then((r) => r.json())
          .then((j) => {
            if (j.ok) setDlg({ mode: 'edit', name: j.name, content: j.content, renameFrom: '', orig: { name: j.name, content: j.content } });
            else setMsg(`读不到这张卡：${j.error}`);
          })
          .catch((e) => setMsg(`读不到这张卡：${e?.message ?? e}`));
      };

      const openNew = () => {
        setMsg('');
        setDlg({ mode: 'new', name: '', content: '', renameFrom: '', orig: { name: '', content: '' } });
      };

      const save = () => {
        if (!dlg) return;
        const name = String(dlg.name ?? '').trim();
        if (!name) {
          setMsg('名字不能为空');
          return;
        }
        setBusy(true);
        setMsg('');
        fetch('/qq-bridge/personas', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({
            op: 'write',
            name,
            content: dlg.content ?? '',
            renameFrom: dlg.mode === 'edit' && dlg.name !== dlg.renameFrom ? dlg.renameFrom : '',
            overwrite: dlg.mode === 'edit',
          }),
        })
          .then((r) => r.json())
          .then((j) => {
            setBusy(false);
            if (!j.ok) {
              setMsg(j.error || '保存失败');
              return;
            }
            const next = dlg.mode === 'new' || !cards.includes(j.name)
              ? [...cards.filter((n) => n !== dlg.renameFrom), j.name]
              : cards;
            onChange(next);
            setDlg(null);
            reload();
          })
          .catch((e) => {
            setBusy(false);
            setMsg(`保存失败：${e?.message ?? e}`);
          });
      };

      const removeTag = (name) => onChange(cards.filter((n) => n !== name));

      const libNames = new Set((lib.list ?? []).map((c) => c.name));
      const addable = (lib.list ?? []).filter((c) => !cards.includes(c.name));

      /**
       * 人可读的字节数。
       * ⚠️ 2026-11-25：原来写死 KB，一个 3 字节的卡显示成「0KB」，看起来像坏了。
       */
      const fmtBytes = (n) => {
        const v = Number(n) || 0;
        if (v < 1024) return `${v} B`;
        if (v < 1024 * 1024) return `${Math.round((v / 1024) * 10) / 10} KB`;
        return `${Math.round((v / 1024 / 1024) * 10) / 10} MB`;
      };

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '8px', width: '100%' } },

        // tag 列表
        cards.length
          ? h(
              'div',
              { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' } },
              cards.map((name) => {
                const known = libNames.has(name);
                return h(
                  'span',
                  {
                    key: String(name),
                    'data-testid': `${testid}-tag`,
                    style: {
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      padding: '2px 4px 2px 10px',
                      borderRadius: '999px',
                      border: `1px solid ${known ? 'var(--dsw-alias-border-l3)' : 'var(--dsw-alias-state-warn-primary)'}`,
                      background: 'var(--dsw-alias-bg-layer-2)',
                      fontSize: '12px',
                      lineHeight: '20px',
                      cursor: 'pointer',
                    },
                    title: known ? '点开看/改正文' : '这张卡的文件不见了',
                    onClick: () => (known ? openEdit(String(name)) : setMsg(`「${name}」文件不存在`)),
                  },
                  h('span', null, String(name) + (known ? '' : ' ⚠')),
                  h(
                    'button',
                    {
                      type: 'button',
                      // 语义明说：只解除关联
                      'aria-label': `解除关联 ${name}`,
                      title: '只解除这个账号的关联，不删卡片文件',
                      'data-testid': `${testid}-tag-remove`,
                      style: {
                        border: 'none',
                        background: 'transparent',
                        color: 'var(--dsw-alias-label-tertiary)',
                        cursor: 'pointer',
                        fontSize: '13px',
                        lineHeight: 1,
                        padding: '0 3px',
                      },
                      onClick: (e) => {
                        e?.stopPropagation?.();
                        removeTag(String(name));
                      },
                    },
                    '×',
                  ),
                );
              }),
            )
          : h('div', { style: S.hint }, '这个账号还没关联人设卡（会用全局默认 / 内置兜底人设）'),

        // 按钮行
        h(
          'div',
          { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } },
          h(
            'button',
            {
              type: 'button',
              'data-testid': `${testid}-add`,
              style: S.ghost,
              onClick: openNew,
            },
            '＋ 新建并关联',
          ),
          addable.length
            ? h(
                'select',
                {
                  'data-testid': `${testid}-pick`,
                  value: '',
                  onChange: (e) => {
                    const n = String(e.target.value ?? '');
                    if (n) onChange([...cards, n]);
                    e.target.value = '';
                  },
                  style: {
                    padding: '4px 8px',
                    borderRadius: 'var(--dsw-radius-sm, 8px)',
                    border: '1px solid var(--dsw-alias-border-l3)',
                    background: 'transparent',
                    color: 'inherit',
                    font: 'inherit',
                    fontSize: '12px',
                  },
                },
                h('option', { value: '' }, `＋ 关联已有（${addable.length} 张可用）`),
                addable.map((c) =>
                  h('option', { key: c.name, value: c.name }, `${c.name}（${fmtBytes(c.bytes)}）`),
                ),
              )
            : null,
          h(
            'span',
            { style: { ...S.hint, fontSize: '11px' } },
            '要新建 / 编辑 / 删除卡片本身，展开上面的「显示全部」→「人设卡管理」',
          ),
        ),

        msg
          ? h(
              'div',
              { 'data-testid': `${testid}-msg`, style: { ...S.hint, color: 'var(--dsw-alias-state-error-primary)' } },
              msg,
            )
          : null,

        dlg ? renderDialog() : null,
      );

      /** 弹框：标题 + 大 textarea + 保存（**没有删除** —— 那是管理区块的事） */
      function renderDialog() {
        const idPrefix = `${testid}-dlg`;
        return h(
          'div',
          {
            'data-testid': `${testid}-dialog-mask`,
            style: {
              position: 'fixed',
              inset: 0,
              zIndex: 2147483000,
              background: 'var(--dsw-alias-bg-mask-1)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            },
            onClick: (ev) => {
              if (ev?.target === ev?.currentTarget && !busy && pdCanClose(dlg)) setDlg(null);
            },
          },
          h(
            'div',
            {
              role: 'dialog',
              'aria-modal': 'true',
              'aria-label': dlg.mode === 'new' ? '新建人设卡' : '编辑人设卡',
              'data-testid': `${testid}-dialog`,
              style: {
                width: '640px',
                maxWidth: 'calc(100vw - 48px)',
                maxHeight: '80vh',
                background: 'var(--dsw-alias-settings-card-fill)',
                color: 'var(--dsw-alias-label-primary)',
                border: '1px solid var(--dsw-alias-settings-card-stroke)',
                borderRadius: 'var(--dsw-radius-lg, 16px)',
                boxShadow: '0 8px 28px rgba(0,0,0,0.18), 0 2px 6px rgba(0,0,0,0.08)',
                padding: '16px 18px',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
                boxSizing: 'border-box',
              },
            },
            h(
              'div',
              { style: { fontSize: '13px', fontWeight: 600 } },
              dlg.mode === 'new' ? '新建人设卡（保存后自动关联到这个账号）' : '编辑人设卡',
            ),
            h('input', {
              type: 'text',
              'data-testid': `${idPrefix}-name`,
              value: dlg.name,
              placeholder: '给这张卡起个名（比如「毒舌鱼」「禁忌」「群里的黑话」）',
              onChange: (e) => setDlg({ ...dlg, name: e.target.value }),
              style: {
                padding: '6px 10px',
                borderRadius: 'var(--dsw-radius-sm, 8px)',
                border: '1px solid var(--dsw-alias-border-l3)',
                background: 'transparent',
                color: 'inherit',
                font: 'inherit',
                fontSize: '13px',
              },
            }),
            h('textarea', {
              'data-testid': `${idPrefix}-content`,
              value: dlg.content,
              placeholder:
                '粘贴人设正文（markdown 也行）。比如：\n\n你是一条在赛博海沟里的大肥鱼，说话会带「咕噜咕噜」。\n不骂人，但可以阴阳。',
              onChange: (e) => setDlg({ ...dlg, content: e.target.value }),
              style: {
                width: '100%',
                boxSizing: 'border-box',
                minHeight: '240px',
                maxHeight: '52vh',
                padding: '10px 12px',
                borderRadius: 'var(--dsw-radius-sm, 8px)',
                border: '1px solid var(--dsw-alias-border-l3)',
                background: 'transparent',
                color: 'inherit',
                font: 'inherit',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontSize: '12px',
                lineHeight: '1.6',
                resize: 'vertical',
              },
            }),
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '8px', justifyContent: 'flex-end' } },
              h('span', { style: { ...S.hint, marginRight: 'auto' } }, `${(dlg.content ?? '').length} 字符`),
              h(
                'button',
                {
                  type: 'button',
                  'data-testid': `${idPrefix}-cancel`,
                  style: S.ghost,
                  disabled: busy,
                  onClick: () => {
                    // 010 Task 3.2：有未保存改动时先问一句，别让粘贴的正文白丢
                    if (pdCanClose(dlg)) setDlg(null);
                  },
                },
                '取消',
              ),
              h(
                'button',
                {
                  type: 'button',
                  'data-testid': `${idPrefix}-save`,
                  style: busy ? { ...S.button, opacity: 0.5, cursor: 'not-allowed' } : S.button,
                  disabled: busy,
                  onClick: save,
                },
                busy ? '保存中…' : '保存',
              ),
            ),
          ),
        );
      }
    }

    /**
     * 人设卡**管理**区块（独立大栏，只在「显示全部」时出现）。
     *
     * 主人 2026-11-25：「在显示全部那边加一个大栏做人设卡管理
     * （真删的时候就会把它从所有已选中删光）」。
     *
     * 跟账号那边的区别：
     *   账号：只关联 / 解除关联，不删文件
     *   这里：新建 / 编辑 / **真删文件**
     * 真删时后端会 `renameInAccounts(name, null)`，把**所有账号**里对它的引用摘掉。
     */
    function PersonaCardManager(props) {
      const { onChanged, defaultName, onSetDefault } = props;
      const testid = 'persona-manager';

      const st = react.useState({ loading: true, list: [], dir: '' });
      const state = st[0];
      const setState = st[1];
      const dlgSt = react.useState(null);
      const dlg = dlgSt[0];
      const setDlg = dlgSt[1];
      const busySt = react.useState(false);
      const busy = busySt[0];
      const setBusy = busySt[1];
      const msgSt = react.useState('');
      const msg = msgSt[0];
      const setMsg = msgSt[1];

      const reload = () => {
        fetch('/qq-bridge/personas', { headers: { accept: 'application/json' } })
          .then((r) => r.json())
          .then((j) => {
            if (j.ok) setState({ loading: false, list: j.personas ?? [], dir: j.dir ?? '' });
            else setState({ loading: false, list: [], dir: '', error: j.error });
          })
          .catch((e) => setState({ loading: false, list: [], dir: '', error: String(e?.message ?? e) }));
      };

      react.useEffect(() => {
        reload();
      }, []);

      const fmtBytes = (n) => {
        const v = Number(n) || 0;
        if (v < 1024) return `${v} B`;
        if (v < 1024 * 1024) return `${Math.round((v / 1024) * 10) / 10} KB`;
        return `${Math.round((v / 1024 / 1024) * 10) / 10} MB`;
      };

      const openNew = () => {
        setMsg('');
        setDlg({ mode: 'new', name: '', content: '', renameFrom: '', orig: { name: '', content: '' } });
      };

      const openEdit = (name) => {
        setMsg('');
        fetch('/qq-bridge/personas', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ op: 'read', name }),
        })
          .then((r) => r.json())
          .then((j) => {
            if (j.ok) setDlg({ mode: 'edit', name: j.name, content: j.content, renameFrom: j.name, orig: { name: j.name, content: j.content } });
            else setMsg(`读不到这张卡：${j.error}`);
          })
          .catch((e) => setMsg(`读不到这张卡：${e?.message ?? e}`));
      };

      const save = () => {
        if (!dlg) return;
        const name = String(dlg.name ?? '').trim();
        if (!name) {
          setMsg('名字不能为空');
          return;
        }
        setBusy(true);
        setMsg('');
        fetch('/qq-bridge/personas', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({
            op: 'write',
            name,
            content: dlg.content ?? '',
            renameFrom: dlg.mode === 'edit' && dlg.name !== dlg.renameFrom ? dlg.renameFrom : '',
            overwrite: dlg.mode === 'edit',
          }),
        })
          .then((r) => r.json())
          .then((j) => {
            setBusy(false);
            if (!j.ok) {
              setMsg(j.error || '保存失败');
              return;
            }
            setDlg(null);
            reload();
            // 改名会影响账号里的引用，让外面的表单也刷一下
            onChanged?.();
          })
          .catch((e) => {
            setBusy(false);
            setMsg(`保存失败：${e?.message ?? e}`);
          });
      };

      const reallyDelete = (name) => {
        const ok = window.confirm(
          `彻底删除人设卡「${name}」？\n\n` +
            `① 会删掉 personas/${name}.md 文件，不能撤销\n` +
            `② 会自动把它从**所有账号**的关联里摘掉\n\n` +
            `如果只是不想让某个账号用它，别在这里删 —— 去账号那边点 tag 上的 ×。`,
        );
        if (!ok) return;
        setBusy(true);
        setMsg('');
        fetch('/qq-bridge/personas', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ op: 'delete', name }),
        })
          .then((r) => r.json())
          .then((j) => {
            setBusy(false);
            if (!j.ok) {
              setMsg(j.error || '删除失败');
              return;
            }
            setDlg(null);
            reload();
            onChanged?.();
            // 后端提示「配置同步不了」时**必须让用户看到** ——
            // 2026-11-25 实测：配置写在 patch 里时删除会静默失败，
            // 文件没了但账号还引用着，人设会退到内置兜底，而用户毫不知情。
            if (j.warn) {
              setMsg(`⚠️ ${j.warn}`);
              window.alert(`人设卡「${name}」已删除，但要注意：\n\n${j.warn}`);
            }
          })
          .catch((e) => {
            setBusy(false);
            setMsg(`删除失败：${e?.message ?? e}`);
          });
      };

      return h(
        'div',
        {
          'data-testid': testid,
          style: {
            border: '1px solid var(--dsw-alias-border-l3)',
            borderRadius: 'var(--dsw-radius-sm, 8px)',
            padding: '10px 12px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          },
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          h(
            'div',
            { style: { fontSize: '12px', fontWeight: 600, color: 'var(--dsw-alias-label-secondary)' } },
            '人设卡管理',
          ),
          h('span', { style: { ...S.hint, fontSize: '11px' } }, '新建 / 编辑 / 删除卡片文件本身'),
          // 010 REQ-4：「多张又没选默认」必须在配置页明确标出来，
          // 否则用户会以为在用 A，其实在用内置中性人设 —— 那种「语气不对」极难排查。
          h(
            'span',
            {
              'data-testid': `${testid}-status`,
              style: {
                ...S.hint,
                fontSize: '11px',
                width: '100%',
                color:
                  state.list.length > 1 && !String(defaultName ?? '').trim()
                    ? 'var(--dsw-alias-state-warn-primary)'
                    : undefined,
              },
            },
            state.list.length === 0
              ? '还没有人设卡 —— 当前用内置中性人设'
              : state.list.length === 1
                ? `只有 1 张「${state.list[0].name}」，已自动使用（不需要再选默认）`
                : String(defaultName ?? '').trim()
                  ? `共 ${state.list.length} 张，默认用「${String(defaultName).trim()}」`
                  : `共 ${state.list.length} 张，但还没选默认 —— 当前用内置中性人设，语气会比较平。点下面的「设为默认」选一张`,
          ),
          h(
            'button',
            {
              type: 'button',
              'data-testid': `${testid}-new`,
              style: { ...S.ghost, marginLeft: 'auto' },
              onClick: openNew,
            },
            '＋ 新建卡片',
          ),
        ),

        state.loading
          ? h('div', { style: S.hint }, '读取中…')
          : state.error
            ? h('div', { style: { ...S.hint, color: 'var(--dsw-alias-state-error-primary)' } }, state.error)
            : state.list.length === 0
              ? h('div', { style: S.hint }, '还没有任何人设卡 —— 点右上「＋ 新建卡片」')
              : h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                  state.list.map((c) =>
                    h(
                      'div',
                      {
                        key: c.name,
                        'data-testid': `${testid}-item`,
                        style: {
                          display: 'flex',
                          alignItems: 'center',
                          gap: '8px',
                          padding: '6px 8px',
                          borderRadius: 'var(--dsw-radius-sm, 8px)',
                          background: 'var(--dsw-alias-bg-layer-1)',
                          border: '1px solid var(--dsw-alias-border-l3)',
                          fontSize: '12px',
                        },
                      },
                      h('span', { style: { fontWeight: 600 } }, c.name),
                      h('span', { style: { ...S.hint, fontSize: '11px' } }, fmtBytes(c.bytes)),
                      c.inUse
                        ? h('span', { style: S.badge }, '有账号在用')
                        : null,
                      // 010 REQ-4：只有 1 张时不显示「设为默认」（多余的仪式感）；
                      // 多张时才需要用户明确选，选中的标「默认」。
                      state.list.length > 1
                        ? String(defaultName ?? '').trim() === c.name
                          ? h('span', { 'data-testid': `${testid}-is-default`, style: { ...S.badge, fontWeight: 600 } }, '默认')
                          : null
                        : null,
                      h(
                        'div',
                        { style: { marginLeft: 'auto', display: 'flex', gap: '6px' } },
                        state.list.length > 1 && typeof onSetDefault === 'function'
                          ? h(
                              'button',
                              {
                                type: 'button',
                                'data-testid': `${testid}-set-default`,
                                style: { ...S.ghost, padding: '2px 8px', fontSize: '11px' },
                                // 已经是默认就不用再点
                                disabled: String(defaultName ?? '').trim() === c.name,
                                onClick: () => onSetDefault(c.name),
                              },
                              String(defaultName ?? '').trim() === c.name ? '已是默认' : '设为默认',
                            )
                          : null,
                        h(
                          'button',
                          {
                            type: 'button',
                            'data-testid': `${testid}-edit`,
                            style: { ...S.ghost, padding: '2px 8px', fontSize: '11px' },
                            onClick: () => openEdit(c.name),
                          },
                          '编辑',
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            'data-testid': `${testid}-delete`,
                            style: {
                              ...S.ghost,
                              padding: '2px 8px',
                              fontSize: '11px',
                              color: 'var(--dsw-alias-state-error-primary)',
                              borderColor: 'var(--dsw-alias-state-error-primary)',
                            },
                            disabled: busy,
                            onClick: () => reallyDelete(c.name),
                          },
                          '删除',
                        ),
                      ),
                    ),
                  ),
                ),

        state.dir
          ? h('div', { style: { ...S.hint, fontSize: '11px', fontFamily: 'monospace', wordBreak: 'break-all' } }, state.dir)
          : null,
        msg
          ? h(
              'div',
              { 'data-testid': `${testid}-msg`, style: { ...S.hint, color: 'var(--dsw-alias-state-error-primary)' } },
              msg,
            )
          : null,

        dlg ? renderDialog() : null,
      );

      /** 管理区块的弹框：带「删除」按钮 */
      function renderDialog() {
        const idPrefix = `${testid}-dlg`;
        return h(
          'div',
          {
            'data-testid': `${testid}-mask`,
            style: {
              position: 'fixed',
              inset: 0,
              zIndex: 2147483000,
              background: 'var(--dsw-alias-bg-mask-1)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            },
            onClick: (ev) => {
              if (ev?.target === ev?.currentTarget && !busy && pdCanClose(dlg)) setDlg(null);
            },
          },
          h(
            'div',
            {
              role: 'dialog',
              'aria-modal': 'true',
              'data-testid': `${testid}-dialog`,
              style: {
                width: '640px',
                maxWidth: 'calc(100vw - 48px)',
                maxHeight: '80vh',
                background: 'var(--dsw-alias-settings-card-fill)',
                color: 'var(--dsw-alias-label-primary)',
                border: '1px solid var(--dsw-alias-settings-card-stroke)',
                borderRadius: 'var(--dsw-radius-lg, 16px)',
                boxShadow: '0 8px 28px rgba(0,0,0,0.18), 0 2px 6px rgba(0,0,0,0.08)',
                padding: '16px 18px',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
                boxSizing: 'border-box',
              },
            },
            h(
              'div',
              { style: { fontSize: '13px', fontWeight: 600 } },
              dlg.mode === 'new' ? '新建人设卡' : `编辑人设卡「${dlg.renameFrom}」`,
            ),
            h('input', {
              type: 'text',
              'data-testid': `${idPrefix}-name`,
              value: dlg.name,
              placeholder: '卡片名字（也是文件名）',
              onChange: (e) => setDlg({ ...dlg, name: e.target.value }),
              style: {
                padding: '6px 10px',
                borderRadius: 'var(--dsw-radius-sm, 8px)',
                border: '1px solid var(--dsw-alias-border-l3)',
                background: 'transparent',
                color: 'inherit',
                font: 'inherit',
                fontSize: '13px',
              },
            }),
            h('textarea', {
              'data-testid': `${idPrefix}-content`,
              value: dlg.content,
              placeholder: '人设正文（markdown）',
              onChange: (e) => setDlg({ ...dlg, content: e.target.value }),
              style: {
                width: '100%',
                boxSizing: 'border-box',
                minHeight: '240px',
                maxHeight: '52vh',
                padding: '10px 12px',
                borderRadius: 'var(--dsw-radius-sm, 8px)',
                border: '1px solid var(--dsw-alias-border-l3)',
                background: 'transparent',
                color: 'inherit',
                font: 'inherit',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontSize: '12px',
                lineHeight: '1.6',
                resize: 'vertical',
              },
            }),
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '8px', justifyContent: 'flex-end' } },
              // 管理区块才有「真删」
              dlg.mode === 'edit'
                ? h(
                    'button',
                    {
                      type: 'button',
                      'data-testid': `${idPrefix}-delete`,
                      style: {
                        ...S.ghost,
                        marginRight: 'auto',
                        color: 'var(--dsw-alias-state-error-primary)',
                        borderColor: 'var(--dsw-alias-state-error-primary)',
                      },
                      disabled: busy,
                      onClick: () => reallyDelete(dlg.renameFrom || dlg.name),
                    },
                    '彻底删除',
                  )
                : null,
              h('span', { style: { ...S.hint, marginRight: 'auto' } }, `${(dlg.content ?? '').length} 字符`),
              h(
                'button',
                {
                  type: 'button',
                  'data-testid': `${idPrefix}-cancel`,
                  style: S.ghost,
                  disabled: busy,
                  onClick: () => {
                    // 010 Task 3.2：有未保存改动时先问一句，别让粘贴的正文白丢
                    if (pdCanClose(dlg)) setDlg(null);
                  },
                },
                '取消',
              ),
              h(
                'button',
                {
                  type: 'button',
                  'data-testid': `${idPrefix}-save`,
                  style: busy ? { ...S.button, opacity: 0.5, cursor: 'not-allowed' } : S.button,
                  disabled: busy,
                  onClick: save,
                },
                busy ? '保存中…' : '保存',
              ),
            ),
          ),
        );
      }
    }

    /**
     * 表情维护区块（007 REQ-10 / Task 5.7）。
     *
     * 三个动作代价差 1000 倍，所以分开摆在按钮上、并标清耗时：
     *   同步表情      秒级   拉 QQ 收藏列表，增量增删（不动 note/tags）
     *   重建分类      毫秒级 本地词典重算 tags（不动 note）
     *   重建描述      30~60s 视觉模型重算 note（只覆盖 auto，保留 manual）
     *
     * 「重建描述」按主人要求**条件显示**：探测不到视觉能力就不出现。
     * 探测失败（自定义 provider 未必填 inputModalities）时给一个手动覆盖开关。
     */
    /**
     * 表情维护区块（007 REQ-10 / Task 5.7）。
     *
     * **多账号**（2026-11-25 主人问「多个账户时表情描述长什么样」时发现：
     * 原来 status 只取 bots[0]，多账号下只能管第一个账号的表情库）。
     *
     * 现在的结构：
     *   顶部：账号切换（一个账号时完全不显示切换器）
     *   中部：当前账号的概览 + 三个动作
     *   底部：每个账号一行摘要（一眼看全，不用逐个点）
     *
     * 三个动作代价差 1000 倍：
     *   同步表情      秒级   批量（每个账号拉自己的）
     *   重建分类      毫秒级 批量
     *   重建描述      30~60s **必须指定单个账号**（按图计费，不许误批量）
     */
    function StickerPanel() {
      const testid = 'sticker-panel';

      const st = react.useState({ loading: true, data: null, error: null });
      const state = st[0];
      const setState = st[1];
      const busySt = react.useState('');
      const busy = busySt[0];
      const setBusy = busySt[1];
      const msgSt = react.useState('');
      const msg = msgSt[0];
      const setMsg = msgSt[1];
      const forceSt = react.useState(false);
      const force = forceSt[0];
      const setForce = forceSt[1];
      const ackSt = react.useState(false);
      const ack = ackSt[0];
      const setAck = ackSt[1];
      // 当前选中的账号（null = 还没选，自动落第一个）
      const selSt = react.useState(null);
      const sel = selSt[0];
      const setSel = selSt[1];

      // 「重建描述」后台任务的轮询定时器 id（卸载时要清掉，否则会一直打接口）
      const pollRef = react.useRef(null);
      react.useEffect(() => () => {
        if (pollRef.current) clearInterval(pollRef.current);
      }, []);

      const reload = () => {
        fetch('/qq-bridge/sticker', { headers: { accept: 'application/json' } })
          .then((r) => r.json())
          .then((j) => {
            if (j.ok) setState({ loading: false, data: j, error: null });
            else setState({ loading: false, data: null, error: j.error || '读取失败' });
          })
          .catch((e) => setState({ loading: false, data: null, error: String(e?.message ?? e) }));
      };

      react.useEffect(() => {
        reload();
      }, []);

      const accounts = (state.data && state.data.accounts) || [];
      // 选中的账号：显式选过就用它；否则第一个；账号列表变了要能自愈
      const current =
        accounts.find((a) => a.account === sel) || accounts[0] || null;
      const multi = accounts.length > 1;

      /**
       * 跑一个动作。
       * @param {string} op
       * @param {string} account 目标账号（空 = 全部，仅 sync/retag 允许）
       */
      /**
       * 轮询后台「重建描述」任务。
       *
       * 为什么需要它：218 张要跑 300 多秒，HTTP 请求等不完（60 秒就被客户端断掉），
       * 所以后端改成「立刻返回 started=true，任务在后台跑」，
       * 进度只能自己隔几秒查一次 `status`（`accounts[].job`）。
       *
       * @param {string} account
       */
      const pollJob = (account) => {
        if (pollRef.current) clearInterval(pollRef.current);
        const stop = () => {
          if (pollRef.current) clearInterval(pollRef.current);
          pollRef.current = null;
        };
        const tick = () => {
          fetch('/qq-bridge/sticker', { headers: { accept: 'application/json' } })
            .then((r) => r.json())
            .then((st) => {
              const acc = ((st && st.accounts) || []).find((a) => a.account === account);
              const job = acc && acc.job;
              if (!st || st.ok !== true || !job) {
                // 插件重启过 / 账号被删了 —— 停掉轮询，让用户自己刷新
                stop();
                setBusy('');
                setMsg('后台任务状态查不到了（插件可能重启过）—— 刷新看看库里标了多少');
                return;
              }
              if (job.state === 'running') {
                setMsg(
                  `⏳ 后台重建中：${fmt(job.processed)}/${fmt(job.total)}` +
                    `（已标 ${fmt(job.done)} · 跳过 ${fmt(job.skipped)} · 失败 ${fmt(job.failed)}）`,
                );
                return;
              }
              stop();
              setBusy('');
              const lines = [];
              if (job.state === 'failed') {
                lines.push(`❌ 整批失败：${job.error || '未知原因'}`);
              } else {
                lines.push(
                  `✅ ${job.account}：成功 ${fmt(job.done)} / 跳过 ${fmt(job.skipped)} / 失败 ${fmt(job.failed)}，` +
                    `耗时 ${Math.round((job.ms ?? 0) / 1000)}s（重试 ${fmt(job.retried)} 次）`,
                );
              }
              if (job.errors && job.errors.length) {
                lines.push('失败原因（前几条）：');
                for (const x of job.errors.slice(0, 5)) lines.push(`· ${x.reason}`);
              }
              setMsg(lines.join('\n'));
              setAck(false);
              reload();
            })
            .catch(() => {
              /* 网络抖一下不终止轮询，下一轮继续 */
            });
        };
        pollRef.current = setInterval(tick, 2000);
        tick();
      };

      const run = (op, account) => {
        setBusy(op);
        setMsg('');
        fetch('/qq-bridge/sticker', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ op, account: account || '', force }),
        })
          .then((r) => r.json())
          .then((j) => {
            if (!j.ok) {
              setBusy('');
              setMsg(`失败：${j.error}`);
              return;
            }
            // 「重建描述」已后台化：HTTP 立刻返回 started=true，进度靠轮询 status 看
            if (op === 'redesc' && j.started === true) {
              pollJob(j.account);
              return;
            }
            setBusy('');
            const lines = [];
            if (op === 'sync') {
              for (const x of j.results || []) {
                lines.push(
                  x.ok
                    ? `✅ ${x.account}：新增 ${x.added} / 更新 ${x.updated} / 移除 ${x.removed}，共 ${x.total} 张` +
                        (x.warn ? `\n   ⚠️ ${x.warn}` : '')
                    : `❌ ${x.account}：${x.error}`,
                );
              }
              if ((j.results || []).length > 1 && j.totals) {
                lines.push(`合计：新增 ${j.totals.added} / 更新 ${j.totals.updated} / 移除 ${j.totals.removed}`);
              }
            } else if (op === 'retag') {
              for (const x of j.results || []) {
                lines.push(
                  x.ok
                    ? `✅ ${x.account}：${x.total} 张里 ${x.changed} 张有变化`
                    : `❌ ${x.account}：${x.error}`,
                );
              }
              lines.push(`（组别「${j.groupName}」）`);
            } else if (op === 'redesc') {
              // 只有「没有待标注」才会走到这里（正常情况都被上面的轮询接管了）
              lines.push(j.message ? `ℹ️ ${j.message}` : `✅ ${j.account}：没有要处理的`);
              setAck(false);
            }
            setMsg(lines.join('\n'));
            reload();
          })
          .catch((e) => {
            setBusy('');
            setMsg(`失败：${e?.message ?? e}`);
          });
      };

      const d = state.data;
      const visionReady = d && d.vision && d.vision.ready === true;
      const canRedesc = visionReady || Boolean(force && d && d.vision);
      const fmt = (n) => Number(n) || 0;

      /** 账号切换器（只有一个账号时不显示） */
      const renderSwitcher = () => {
        if (!multi) return null;
        return h(
          'div',
          {
            'data-testid': `${testid}-accounts`,
            style: { display: 'flex', gap: '6px', flexWrap: 'wrap' },
          },
          accounts.map((a) => {
            const on = current && a.account === current.account;
            return h(
              'button',
              {
                key: a.account,
                type: 'button',
                'data-testid': `${testid}-acc-${a.account}`,
                style: {
                  padding: '3px 10px',
                  borderRadius: '999px',
                  border: `1px solid ${on ? 'var(--dsw-alias-button-primary-fill)' : 'var(--dsw-alias-border-l3)'}`,
                  background: on ? 'var(--dsw-alias-button-primary-fill)' : 'transparent',
                  color: on ? 'var(--dsw-alias-label-primary-foreground)' : 'inherit',
                  font: 'inherit',
                  fontSize: '11px',
                  cursor: 'pointer',
                },
                onClick: () => {
                  setSel(a.account);
                  setMsg('');
                  setAck(false);
                },
              },
              `${a.account}${a.nickname ? `（${a.nickname}）` : ''} · ${fmt(a.total)} 张`,
            );
          }),
        );
      };

      /** 当前账号的详情块 */
      const renderCurrent = () => {
        if (!current) {
          return h(
            'div',
            { style: { ...S.hint, color: 'var(--dsw-alias-state-warn-primary)' } },
            '还没有配置账号 —— 去上面的「账号」组里加一条，回来就能同步表情库了',
          );
        }
        if (current.error) {
          return h(
            'div',
            { style: { ...S.hint, color: 'var(--dsw-alias-state-error-primary)' } },
            `账号 ${current.account} 读库失败：${current.error}`,
          );
        }
        return h(
          'div',
          { 'data-testid': `${testid}-stats`, style: { ...S.hint, lineHeight: '1.8' } },
          h(
            'div',
            null,
            `共 ${fmt(current.total)} 张` +
              (current.connected ? ' · WS 已连接' : ' · ⚠️ WS 未连接（同步会失败）'),
          ),
          h(
            'div',
            null,
            `已标注：自动 ${fmt(current.source && current.source.auto)} / 人工 ${fmt(current.source && current.source.manual)} / 未标 ${fmt(current.source && current.source.none)}`,
          ),
          // 后台「重建描述」任务进度（后端立刻返回，进度只能从 status 里看）
          current.job && current.job.state === 'running'
            ? h(
                'div',
                {
                  'data-testid': `${testid}-job`,
                  style: { color: 'var(--dsw-alias-state-warn-primary)' },
                },
                `⏳ 后台重建描述中：${fmt(current.job.processed)}/${fmt(current.job.total)}` +
                  `（已标 ${fmt(current.job.done)} · 跳过 ${fmt(current.job.skipped)} · 失败 ${fmt(current.job.failed)}）`,
              )
            : null,
          h(
            'div',
            null,
            `已分类 ${fmt(current.coverage && current.coverage.tagged)} / ${fmt(current.coverage && current.coverage.total)}` +
              ` · 组别「${d.lexiconGroup}」共 ${(d.groupTags || []).length} 类`,
          ),
          h(
            'div',
            null,
            `快问快答能选：${
              current.categories && current.categories.length
                ? current.categories.join(' / ')
                : '（无 —— 库里没有可用的分类）'
            }`,
          ),
        );
      };

      return h(
        'div',
        {
          'data-testid': testid,
          style: {
            border: '1px solid var(--dsw-alias-border-l3)',
            borderRadius: 'var(--dsw-radius-sm, 8px)',
            padding: '10px 12px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          },
        },

        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          h(
            'div',
            { style: { fontSize: '12px', fontWeight: 600, color: 'var(--dsw-alias-label-secondary)' } },
            '表情维护',
          ),
          h(
            'span',
            { style: { ...S.hint, fontSize: '11px' } },
            multi ? `${accounts.length} 个账号 · 表情库按账号隔离` : '同步 / 重建分类 / 重建描述',
          ),
          h(
            'button',
            {
              type: 'button',
              'data-testid': `${testid}-refresh`,
              style: { ...S.ghost, marginLeft: 'auto', padding: '2px 8px', fontSize: '11px' },
              onClick: reload,
            },
            '刷新',
          ),
        ),

        state.loading
          ? h('div', { style: S.hint }, '读取中…')
          : state.error
            ? h(
                'div',
                { style: { ...S.hint, color: 'var(--dsw-alias-state-error-primary)' } },
                state.error,
              )
            : h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },

                // 账号切换
                renderSwitcher(),

                // 当前账号概览
                renderCurrent(),

                // 视觉能力（全局）
                d.vision
                  ? h(
                      'div',
                      { 'data-testid': `${testid}-vision`, style: { ...S.hint, fontSize: '11px' } },
                      h(
                        'div',
                        {
                          style: {
                            color: visionReady
                              ? 'var(--dsw-alias-label-secondary)'
                              : 'var(--dsw-alias-state-warn-primary)',
                          },
                        },
                        visionReady
                          ? `✅ 视觉可用（${(d.vision.model || {}).provider} / ${(d.vision.model || {}).model}）`
                          : `⚠️ 视觉不可用：${d.vision.reason}`,
                      ),
                      !visionReady && d.vision.code === 'probe-failed'
                        ? h(
                            'label',
                            {
                              style: {
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '6px',
                                cursor: 'pointer',
                                marginTop: '4px',
                              },
                            },
                            h('input', {
                              type: 'checkbox',
                              'data-testid': `${testid}-force`,
                              checked: force,
                              onChange: (e) => setForce(e.target.checked),
                            }),
                            '我的模型能看图（探测没认出来时手动打开）',
                          )
                        : null,
                    )
                  : null,

                d.enabled === false
                  ? h(
                      'div',
                      { style: { ...S.hint, fontSize: '11px', color: 'var(--dsw-alias-state-warn-primary)' } },
                      '⚠️ 表情系统总开关是关闭的 —— 下面三个动作仍可手动执行，但机器人不会自动发表情',
                    )
                  : null,

                // 三个动作
                h(
                  'div',
                  { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } },

                  // 同步：多账号时可选「全部」
                  h(
                    'button',
                    {
                      type: 'button',
                      'data-testid': `${testid}-sync`,
                      style: busy ? { ...S.button, opacity: 0.5 } : S.button,
                      disabled: !!busy || accounts.length === 0,
                      onClick: () => run('sync', multi ? '' : current && current.account),
                    },
                    busy === 'sync'
                      ? '同步中…'
                      : multi
                        ? '同步全部账号'
                        : '同步表情',
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      'data-testid': `${testid}-retag`,
                      style: { ...S.ghost },
                      disabled: !!busy || accounts.length === 0,
                      onClick: () => run('retag', multi ? '' : current && current.account),
                    },
                    busy === 'retag'
                      ? '重建中…'
                      : multi
                        ? '重建全部分类'
                        : '重建分类',
                  ),

                  // 重建描述：只在视觉可用时出现，且**只针对当前账号**
                  canRedesc && current
                    ? h(
                        'span',
                        { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
                        h(
                          'label',
                          {
                            style: {
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '4px',
                              ...S.hint,
                              fontSize: '11px',
                              cursor: 'pointer',
                            },
                          },
                          h('input', {
                            type: 'checkbox',
                            'data-testid': `${testid}-ack`,
                            checked: ack,
                            onChange: (e) => setAck(e.target.checked),
                          }),
                          `我确认只处理 ${current.account}（按图计费，后台跑，进度看下方）`,
                        ),
                        h(
                          'button',
                          {
                            type: 'button',
                            'data-testid': `${testid}-redesc`,
                            style:
                              ack && !busy
                                ? S.button
                                : { ...S.button, opacity: 0.45, cursor: 'not-allowed' },
                            disabled: !ack || !!busy,
                            onClick: () => run('redesc', current.account),
                          },
                          busy === 'redesc' ? '重建中…' : '重建描述',
                        ),
                      )
                    : h(
                        'span',
                        { style: { ...S.hint, fontSize: '11px' } },
                        '（重建描述在视觉模型可用时才出现）',
                      ),
                ),

                h(
                  'div',
                  { style: { ...S.hint, fontSize: '11px' } },
                  '「重建分类」只改 tags、不动正文，毫秒级；「重建描述」调视觉模型，只覆盖自动生成的，人工标注永不覆盖。',
                ),

                // 全账号摘要：多账号时一眼看全，不用逐个点
                multi
                  ? h(
                      'div',
                      {
                        'data-testid': `${testid}-all`,
                        style: {
                          ...S.hint,
                          fontSize: '11px',
                          lineHeight: '1.8',
                          borderTop: '1px solid var(--dsw-alias-border-l3)',
                          paddingTop: '8px',
                        },
                      },
                      h('div', { style: { fontWeight: 600 } }, '全部账号'),
                      accounts.map((a) =>
                        h(
                          'div',
                          { key: a.account },
                          a.error
                            ? `${a.account} —— 读库失败：${a.error}`
                            : `${a.account}：${fmt(a.total)} 张，已分类 ${fmt(a.coverage && a.coverage.tagged)}，` +
                              `可选分类 ${a.categories && a.categories.length ? a.categories.join('/') : '无'}`,
                        ),
                      ),
                    )
                  : null,
              ),

        msg
          ? h(
              'div',
              {
                'data-testid': `${testid}-msg`,
                style: {
                  ...S.hint,
                  whiteSpace: 'pre-wrap',
                  color: msg.indexOf('失败') === 0
                    ? 'var(--dsw-alias-state-error-primary)'
                    : 'var(--dsw-alias-label-secondary)',
                },
              },
              msg,
            )
          : null,
      );
    }


    /**
     * 长期记忆工具面板（2026-12-15）：
     * - 「加载」→ 重载该账号的 agent（保留会话记录），让工具/依赖放行生效；
     * - 「扫描依赖」→ 扫 skill 的依赖 MCP / skill（显式 depends-on + 正文启发式，递归防环）。
     */
    function MemoryToolPanel(props) {
      const accounts = Array.isArray(props?.accounts) ? props.accounts : [];
      const depsState = react.useState({ loading: true, error: '', list: [] });
      const deps = depsState[0];
      const setDeps = depsState[1];
      const msgState = react.useState('');
      const msg = msgState[0];
      const setMsg = msgState[1];
      const busyState = react.useState({});
      const busy = busyState[0];
      const setBusy = busyState[1];

      const scan = () => {
        setDeps((prev) => ({ ...prev, loading: true, error: '' }));
        fetch('/qq-bridge/skill-deps', { headers: { accept: 'application/json' } })
          .then((r) => r.json())
          .then((j) => {
            if (j && j.ok) setDeps({ loading: false, error: '', list: j.accounts ?? [] });
            else setDeps({ loading: false, error: (j && j.error) || '扫描失败', list: [] });
          })
          .catch((e) => setDeps({ loading: false, error: String((e && e.message) || e), list: [] }));
      };
      react.useEffect(() => {
        scan();
      }, []);

      const load = (qq) => {
        setBusy((b) => ({ ...b, [qq]: true }));
        setMsg('');
        fetch('/qq-bridge/reload-agents', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ account: qq }),
        })
          .then((r) => r.json())
          .then((j) => {
            setBusy((b) => ({ ...b, [qq]: false }));
            if (!j || !j.ok) {
              setMsg('加载失败（' + qq + '）：' + ((j && j.error) || '未知错误'));
              return;
            }
            const rows = Array.isArray(j.results) ? j.results : [];
            const okN = rows.filter((x) => x.ok).length;
            const skipped = rows.filter((x) => x.skipped).length;
            const failed = rows.filter((x) => !x.ok && !x.skipped);
            setMsg(
              '已加载 ' + qq + '：重载 ' + okN + '/' + rows.length + ' 个会话（保留会话记录）' +
                (skipped ? '，' + skipped + ' 个正在回复已跳过' : '') +
                (failed.length ? '，失败 ' + failed.length + ' 个：' + failed[0].error : ''),
            );
            scan();
          })
          .catch((e) => {
            setBusy((b) => ({ ...b, [qq]: false }));
            setMsg('加载失败（' + qq + '）：' + String((e && e.message) || e));
          });
      };

      if (!accounts.length) return null;
      const depOf = (qq) => deps.list.find((x) => String(x.account) === String(qq));
      const rowStyle = {
        border: '1px solid var(--dsw-alias-border-l3)',
        borderRadius: 'var(--dsw-radius-sm, 8px)',
        padding: '8px 10px',
        display: 'flex',
        flexDirection: 'column',
        gap: '5px',
        fontSize: '12px',
      };
      const btnStyle = { ...S.ghost, padding: '2px 8px', fontSize: '11px' };

      return h(
        'div',
        {
          'data-testid': 'memory-tool-panel',
          style: {
            border: '1px solid var(--dsw-alias-border-l3)',
            borderRadius: 'var(--dsw-radius-sm, 8px)',
            padding: '10px 12px',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
          },
        },
        h(
          'div',
          { style: { fontSize: '12px', fontWeight: 600, color: 'var(--dsw-alias-label-secondary)' } },
          '长期记忆工具（加载 / 依赖扫描）',
        ),
        h(
          'div',
          { style: { ...S.hint, fontSize: '11px' } },
          '先保存配置，再点「加载」重载该账号 agent（保留会话）。「扫描依赖」会扫 skill 的 depends-on 声明与正文里的 MCP / skill 名（递归、防环）。',
        ),
        deps.loading
          ? h('div', { style: S.hint }, '扫描中…')
          : deps.error
            ? h('div', { style: { ...S.hint, color: 'var(--dsw-alias-state-error-primary)' } }, '扫描失败：' + deps.error)
            : null,
        msg ? h('div', { style: { ...S.hint, fontSize: '11px', whiteSpace: 'pre-wrap' } }, msg) : null,
        accounts.map((acc) => {
          const qq = String(acc?.qq ?? '');
          const kind = String(acc?.memoryToolKind ?? '').trim().toLowerCase();
          const name = String(acc?.memoryToolName ?? '').trim();
          const summary = kind && name ? kind + ':' + name : '未配置';
          const entry = depOf(qq);
          const loading = busy[qq] === true;
          return h(
            'div',
            { key: qq, style: rowStyle, 'data-testid': 'memory-tool-account-' + qq },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
              h('strong', null, 'QQ ' + qq),
              h('span', { style: S.hint }, '长期记忆工具：' + summary),
              h(
                'button',
                {
                  type: 'button',
                  'data-testid': 'btn-memory-load-' + qq,
                  style: loading ? { ...btnStyle, opacity: 0.5 } : btnStyle,
                  disabled: loading,
                  title: '重载该账号的 agent（保留会话记录），让长期记忆工具/依赖放行生效',
                  onClick: () => load(qq),
                },
                loading ? '加载中…' : '加载',
              ),
              h(
                'button',
                {
                  type: 'button',
                  'data-testid': 'btn-memory-scan-' + qq,
                  style: btnStyle,
                  title: '扫描长期记忆 skill 的依赖 MCP / skill',
                  onClick: scan,
                },
                '扫描依赖',
              ),
            ),
            entry
              ? entry.ok
                ? h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
                    h(
                      'div',
                      null,
                      'MCP：' +
                        (entry.mcp && entry.mcp.length
                          ? entry.mcp
                              .map(
                                (m) =>
                                  m.name + '（' + (m.tools || []).length + ' 工具，来源 ' +
                                  (m.from || []).join(' → ') + '，' + (m.via || '?') + '）',
                              )
                              .join('；')
                          : '无'),
                    ),
                    h(
                      'div',
                      null,
                      'skill：' +
                        (entry.skills && entry.skills.length
                          ? entry.skills
                              .map((s) => s.name + '（来源 ' + (s.from || []).join(' → ') + '，' + (s.via || '?') + '）')
                              .join('；')
                          : '无'),
                    ),
                    entry.unresolved && entry.unresolved.length
                      ? h(
                          'div',
                          { style: { color: 'var(--dsw-alias-state-warn-primary)' } },
                          '未解析：' +
                            entry.unresolved
                              .map((u) => (u.kind || '?') + ':' + u.name + '（' + (u.reason || '未加载') + '）')
                              .join('；'),
                        )
                      : null,
                    entry.cycles && entry.cycles.length
                      ? h('div', { style: S.hint }, '检测到循环依赖：' + entry.cycles.map((c) => c.at).join('、'))
                      : null,
                  )
                : h(
                    'div',
                    { style: { ...S.hint, fontSize: '11px' } },
                    entry.configured
                      ? '未扫描：' + (entry.reason || '未知原因')
                      : '未配置 skill（长期记忆工具类型=skill 且填了名字后才会扫描）',
                  )
              : null,
          );
        }),
      );
    }

    function QQBridgeConfigForm() {
      const { loading, data, error } = useConfigData();
      const draftState = react.useState({});
      const draft = draftState[0];
      const setDraft = draftState[1];
      const showAllState = react.useState(false);
      const showAll = showAllState[0];
      const setShowAll = showAllState[1];
      const statusState = react.useState('');
      const status = statusState[0];
      const setStatus = statusState[1];
      const busyState = react.useState(false);
      const busy = busyState[0];
      const setBusy = busyState[1];
      // 重启桥接（007 REQ-8）：要 2~4 秒，期间按钮必须 disable 防连点
      const restartingState = react.useState(false);
      const restarting = restartingState[0];
      const setRestarting = restartingState[1];

      // SnowLuma 启停状态（2026-12-10）。
      // 全部来自 `/qq-bridge/snowluma` 的 status —— 不自算「在不在跑」，
      // 因为用户可能在插件之外也开了一个实例。
      const snowlumaStateObj = react.useState(null);
      const snowlumaState = snowlumaStateObj[0];
      const setSnowlumaState = snowlumaStateObj[1];
      const snowlumaBusyObj = react.useState(false);
      const snowlumaBusy = snowlumaBusyObj[0];
      const setSnowlumaBusy = snowlumaBusyObj[1];
      const refreshSnowluma = () => {
        fetch('/qq-bridge/snowluma', { headers: { accept: 'application/json' } })
          .then((r) => r.json())
          .then((j) => {
            if (j && j.ok) setSnowlumaState(j);
          })
          .catch(() => {
            /* 静默：这是辅助功能，查不到就不显示按钮 */
          });
      };
      react.useEffect(() => {
        refreshSnowluma();
      }, []);

      if (loading) return h('div', { style: S.hint }, '读取配置中…');
      if (error) {
        return h(
          'div',
          { style: { ...S.hint, color: 'var(--dsw-alias-state-error-primary)' } },
          `读取配置失败：${error}`,
        );
      }

      const groups = data?.groups ?? [];
      const pre = data?.preflight;
      // 默认只显示必配项（enabled / accounts / runtime），其余折叠
      const ESSENTIAL = ['enabled', 'accounts', 'runtime'];
      const visible = showAll ? groups : groups.filter((g) => ESSENTIAL.includes(g.id));

      const valueOf = (field) => (field.path in draft ? draft[field.path] : field.value);
      const setValue = (path, v) => setDraft({ ...draft, [path]: v });
      const changedCount = Object.keys(draft).length;

      const save = () => {
        if (!changedCount) return;
        setBusy(true);
        // 扁平路径 → 嵌套 patch
        const patch = {};
        for (const [path, v] of Object.entries(draft)) {
          const keys = path.split('.');
          let node = patch;
          for (let i = 0; i < keys.length - 1; i++) {
            node[keys[i]] = node[keys[i]] ?? {};
            node = node[keys[i]];
          }
          node[keys[keys.length - 1]] = v;
        }
        fetch('/qq-bridge/config', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ patch, revision: data?.revision }),
        })
          .then((r) => r.json())
          .then((j) => {
            setBusy(false);
            if (j.ok) {
              setStatus(`已保存 ${changedCount} 项${j.revision !== undefined ? `（revision ${j.revision}）` : ''}`);
              setDraft({});
            } else {
              setStatus(`保存失败：${j.error}`);
            }
          })
          .catch((e) => {
            setBusy(false);
            setStatus(`保存失败：${e?.message ?? e}`);
          });
      };

      return h(
        'div',
        { style: { ...S.wrap, gap: '14px' } },

        // 顶部：预检结果
        pre
          ? h(
              'div',
              {
                'data-testid': 'config-preflight',
                style: {
                  padding: '8px 10px',
                  borderRadius: 'var(--dsw-radius-sm, 8px)',
                  border: '1px solid var(--dsw-alias-border-l3)',
                  background: 'var(--dsw-alias-bg-layer-1)',
                  fontSize: '12px',
                  lineHeight: '1.6',
                },
              },
              h(
                'div',
                { style: { fontWeight: 600, marginBottom: '4px' } },
                pre.blocked
                  ? '✗ 有错误级问题，插件当前不会工作'
                  : pre.summary?.warn
                    ? `⚠ ${pre.summary.warn} 个提醒`
                    : '✅ 配置检查通过',
              ),
              (pre.issues ?? []).slice(0, 6).map((i, idx) =>
                h(
                  'div',
                  { key: idx, style: { color: i.level === 'error' ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-label-secondary)' } },
                  `${i.level === 'error' ? '✗' : i.level === 'warn' ? '⚠' : 'ℹ'} ${i.path}：${i.what}`,
                ),
              ),
            )
          : null,

        // 配置文件位置。
        //
        // ⚠️ 2026-11-25 改：原来这里写「DSH 里 patch 优先级最高，界面保存会被拒绝」。
        // 那是把配置写在 profile patch 里时的结论。现在 entry 由 settings 管，
        // **界面能改、也能保存**（已真机验证：POST 返回 ok=true）。
        // 再那么写就是误导 —— 用户会以为改不了、直接去手抠 yml。
        // 所以现在只说「改动落在哪」，两种情况都不会骗人。
        data?.patchPath
          ? h(
              'div',
              {
                'data-testid': 'config-patch-notice',
                style: {
                  padding: '8px 10px',
                  borderRadius: 'var(--dsw-radius-sm, 8px)',
                  border: '1px solid var(--dsw-alias-border-l3)',
                  fontSize: '12px',
                  lineHeight: '1.6',
                  color: 'var(--dsw-alias-label-secondary)',
                },
              },
              h('div', { style: { fontWeight: 600, marginBottom: '2px' } }, '配置文件位置'),
              h(
                'div',
                null,
                '这里的改动用 DSH settings 保存，会写进下面这个文件。也可以手工编辑它（改完需重启 DSH）：',
              ),
              h(
                'div',
                { style: { ...S.hint, fontFamily: 'monospace', wordBreak: 'break-all', marginTop: '2px' } },
                String(data.patchPath),
              ),
              h(
                'div',
                {
                  'data-testid': 'config-memory-tool-advice',
                  style: { ...S.hint, marginTop: '4px', color: 'var(--dsw-alias-label-secondary)' },
                },
                '建议安装 MCP / Skill 管理工具来处理长期记忆：配置好后，在下方「长期记忆工具」里选用即可。',
              ),
            )
          : null,

        // 结构提示
        h(
          'div',
          { style: S.hint },
          showAll
            ? `显示全部 ${groups.length} 组配置`
            : `只显示 ${visible.length} 个必配项 —— 其余 ${Math.max(0, groups.length - visible.length)} 组在「显示全部」里`,
        ),

        // 分组
        ...visible.map((g) =>
          h(
            'div',
            {
              key: g.id,
              'data-testid': `group-${g.id}`,
              style: {
                border: '1px solid var(--dsw-alias-border-l3)',
                borderRadius: 'var(--dsw-radius-sm, 8px)',
                padding: '10px 12px',
              },
            },
            h(
              'div',
              { style: { fontSize: '12px', fontWeight: 600, marginBottom: '6px', color: 'var(--dsw-alias-label-secondary)' } },
              g.title || g.id,
              g.volatile ? h('span', { style: { ...S.badge, marginLeft: '6px' } }, '保存即生效') : null,
            ),
            g.fields.map((f) => renderField(f, valueOf(f), (v) => setValue(f.path, v))),
          ),
        ),

        // 长期记忆工具：加载（重载 agent 保留会话）+ skill 依赖扫描
        h(MemoryToolPanel, {
          accounts: (() => {
            try {
              const accGroup = groups.find((x) => x.id === 'accounts');
              return accGroup?.fields?.[0]?.value ?? [];
            } catch {
              return [];
            }
          })(),
        }),

        // 人设卡管理 —— **独立大栏**，只在「显示全部」时出现（2026-11-25 主人要求）
        //
        // 为什么要单独一块：账号那边只做关联（不删文件），
        // 而「新建 / 编辑 / 真删」是管理动作，混在账号行里既挤又容易误删。
        showAll
          ? h(PersonaCardManager, {
              // 010 REQ-4：让管理区块知道「当前默认是哪张」，才能标出「还没选默认」
              defaultName: valueOf({ path: 'persona.defaultName' }),
              // 「设为默认」写回草稿（跟其它字段一样，要点保存才生效）
              onSetDefault: (name) => {
                setValue('persona.defaultName', name);
                setStatus(`默认人设改成「${name}」，记得点保存`);
              },
              onChanged: () => {
                // 改名/删除会影响账号里的引用，重新拉一次配置（保住未保存的草稿）
                setStatus('人设卡有变动，正在刷新配置…');
              },
            })
          : null,

        // 表情维护 —— 同样只在「显示全部」时出现（007 REQ-10 / Task 5.7）
        // 它是运维动作（同步/重建），不是日常配置项，不该占着必配视图
        showAll ? h(StickerPanel) : null,

        // 底部动作
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          h(
            'button',
            {
              type: 'button',
              'data-testid': 'btn-save',
              style: changedCount && !busy ? S.button : { ...S.button, opacity: 0.45, cursor: 'not-allowed' },
              disabled: !changedCount || busy,
              onClick: save,
            },
            busy ? '保存中…' : changedCount ? `保存 ${changedCount} 项改动` : '没有改动',
          ),
          h(
            'button',
            {
              type: 'button',
              'data-testid': 'btn-toggle-all',
              style: S.ghost,
              onClick: () => setShowAll(!showAll),
            },
            showAll ? '只看必配项' : '显示全部',
          ),
          h(
            'button',
            {
              type: 'button',
              'data-testid': 'link-health',
              style: S.ghost,
              onClick: () => {
                try {
                  window.open('/qq-bridge/health', '_blank', 'noopener');
                } catch {
                  /* 打不开就算了 */
                }
              },
            },
            '健康页',
          ),
          // ── SnowLuma 启停（2026-12-10 主人要求）──
          //
          // 「我有点难受能不能直接在插件里面拉起 snowluma，不用主动开 terminal」
          //
          // 只显示在**配置了安装目录**时。没配就别画一个点了会报错的按钮。
          snowlumaState?.configured
            ? h(
                'button',
                {
                  type: 'button',
                  'data-testid': 'btn-snowluma',
                  style: snowlumaBusy ? { ...S.ghost, opacity: 0.5, cursor: 'not-allowed' } : S.ghost,
                  disabled: snowlumaBusy,
                  title: snowlumaState.running
                    ? '停掉由本插件启动的 SnowLuma（你另外开的实例不会被停）'
                    : `启动 SnowLuma：${snowlumaState.dir}`,
                  onClick: () => {
                    const op = snowlumaState.running ? 'stop' : 'start';
                    setSnowlumaBusy(true);
                    setStatus(op === 'start' ? '正在启动 SnowLuma…（首次可能十几秒）' : '正在停止…');
                    fetch('/qq-bridge/snowluma', {
                      method: 'POST',
                      headers: { 'content-type': 'application/json', accept: 'application/json' },
                      body: JSON.stringify({ op }),
                    })
                      .then((r) => r.json())
                      .then((j) => {
                        setSnowlumaBusy(false);
                        if (!j.ok) {
                          setStatus(`${op === 'start' ? '启动' : '停止'}失败：${j.error || '未知错误'}`);
                          return;
                        }
                        if (j.already) {
                          setStatus('SnowLuma 本来就在跑，没重复启动');
                        } else if (op === 'start') {
                          setStatus(
                            (j.httpUp || j.wsUp ? '✅ SnowLuma 已启动' : '⚠️ 进程起来了但端口没开') +
                              `（pid ${j.pid}）\n${j.note || ''}`,
                          );
                        } else {
                          setStatus('SnowLuma 已停止');
                        }
                        refreshSnowluma();
                      })
                      .catch((e) => {
                        setSnowlumaBusy(false);
                        setStatus(`操作失败：${e?.message ?? e}`);
                      });
                  },
                },
                snowlumaBusy
                  ? '处理中…'
                  : snowlumaState.running
                    ? '停止 SnowLuma'
                    : '启动 SnowLuma',
              )
            : null,
          // ── 打开 SnowLuma 控制台（2026-12-10）──
          //
          // ⚠️ **不能内嵌 iframe**：SnowLuma 的 WebUI 主动发了
          //    `X-Frame-Options: DENY` + `CSP: frame-ancestors 'none'`，
          //    这是它的反点击劫持设计，浏览器层面就拒绝嵌入，任何前端都绕不过。
          //
          // 所以退一步用**独立窗口**（窄窗口，可以贴到屏幕右边当侧栏用）。
          // 用 window.open 而不是 location.href：不打断当前 DSH 页面。
          snowlumaState?.webuiPort
            ? h(
                'button',
                {
                  type: 'button',
                  'data-testid': 'btn-snowluma-console',
                  style: S.ghost,
                  title: `在新窗口打开 SnowLuma 控制台（127.0.0.1:${snowlumaState.webuiPort}）—— 扫码登录 QQ 在这里做，启动器替不了`,
                  onClick: () => {
                    const url = `http://127.0.0.1:${snowlumaState.webuiPort}/`;
                    try {
                      // 窄窗口：1100×860，用户可拖到屏幕右侧当侧栏
                      const w = window.open(url, 'snowluma-console', 'width=1100,height=860,noopener');
                      if (!w) {
                        setStatus(`弹窗被拦截了。手动打开：${url}`);
                      }
                    } catch (e) {
                      setStatus(`打不开：${e?.message ?? e}\n手动打开：${url}`);
                    }
                  },
                },
                '打开控制台',
              )
            : null,
          h(
            'button',
            {
              type: 'button',
              'data-testid': 'btn-restart',
              // 重启要 2~4 秒，按钮必须 disable，否则用户会连点（后端也有硬保证）
              style: restarting ? { ...S.ghost, opacity: 0.5, cursor: 'not-allowed' } : S.ghost,
              disabled: restarting,
              title: '只断开并重建 SnowLuma 的 WS 连接，不重启 DSH（页面不会刷新、会话不丢）',
              onClick: () => {
                setRestarting(true);
                setStatus('正在重启桥接连接…');
                fetch('/qq-bridge/restart', {
                  method: 'POST',
                  headers: { 'content-type': 'application/json', accept: 'application/json' },
                  body: JSON.stringify({}),
                })
                  .then((r) => r.json())
                  .then((j) => {
                    setRestarting(false);
                    if (!j.ok && !j.results?.length) {
                      setStatus(`重启失败：${j.error || '未知错误'}`);
                      return;
                    }
                    const lines = (j.results || []).map(
                      (r) =>
                        `${r.ok ? '✅' : '❌'} ${r.account}：${r.ok ? '已连接' : r.error || '未连上'}`,
                    );
                    setStatus(`重启完成（${j.ms ?? 0}ms）\n${lines.join('\n')}`);
                  })
                  .catch((e) => {
                    setRestarting(false);
                    setStatus(`重启失败：${e?.message ?? e}`);
                  });
              },
            },
            restarting ? '重启中…' : '重启桥接',
          ),
        ),

        status
          ? h(
              'div',
              {
                'data-testid': 'save-status',
                // 重启结果是多行的（每个账号一行），要保留换行
                style: {
                  ...S.hint,
                  whiteSpace: 'pre-wrap',
                  color: 'var(--dsw-alias-label-secondary)',
                },
              },
              status,
            )
          : null,

        h('div', { style: S.hint }, '标「热改」的字段保存后立即生效；其余需重启 DSH。'),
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
    /**
     * 自管节奏的轮询（2026-12-10）。
     *
     * ## 为什么需要
     *
     * 主人：「这个框不会自动刷新，关了重开数据才变」。
     * 状态卡片原来只在打开时拉一次 —— QQ 登录成功、连接恢复，都得关掉重开才看得到。
     *
     * ## 三个设计点
     *
     * ① **用 setTimeout 递归而不是 setInterval**：
     *    请求慢的时候 setInterval 会堆积，setTimeout 至少不会重叠。
     * ② **页面隐藏时跳过请求**：切到别的标签页还每秒打接口是浪费。
     *    但节奏照排（只是不真发），回到前台立刻补一次。
     * ③ **返回清理函数**：弹窗关掉就停，不留后台定时器。
     *
     * @param {() => void} fn     每轮要做的事（自带 try/catch，别抛）
     * @param {number} ms         间隔
     * @returns {() => void}      清理
     */
    function startPolling(fn, ms) {
      let timer = null;
      let stopped = false;
      const tick = () => {
        if (stopped) return;
        // 隐藏时跳过请求，但节奏不变（回来时不用等一整个周期）
        if (!document.hidden) {
          try {
            fn();
          } catch (e) {
            console.warn('[qq-bridge] 轮询任务失败', e);
          }
        }
        timer = setTimeout(tick, ms);
      };
      timer = setTimeout(tick, ms);
      // 从后台切回来时立刻补一次（体验上「一抬头就是新的」）
      const onVisible = () => {
        if (document.hidden || stopped) return;
        try {
          fn();
        } catch (e) {
          console.warn('[qq-bridge] 可见性回调失败', e);
        }
      };
      document.addEventListener('visibilitychange', onVisible);
      return () => {
        stopped = true;
        if (timer) clearTimeout(timer);
        document.removeEventListener('visibilitychange', onVisible);
      };
    }

    function QQBridgeDialog(props) {
      const onClose = props?.onClose;
      const stateTuple = react.useState({ loading: true, status: null, health: null, error: null });
      const state = stateTuple[0];
      const setState = stateTuple[1];

      // SnowLuma 启停（2026-12-10 主人要求：要在**这个弹窗**里就能点）。
      //
      // ⚠️ 这套按钮原来只加在插件详情页的配置区（QQBridgeConfigPanel），
      //    但主人日常点的是侧边栏这个状态卡片 —— 那是另一个组件（QQBridgeDialog），
      //    所以「没看到按钮」。这里补上。
      const slTuple = react.useState(null);
      const slState = slTuple[0];
      const setSlState = slTuple[1];
      const slBusyTuple = react.useState(false);
      const slBusy = slBusyTuple[0];
      const setSlBusy = slBusyTuple[1];
      const slMsgTuple = react.useState('');
      const slMsg = slMsgTuple[0];
      const setSlMsg = slMsgTuple[1];

      const loadSnowluma = () => {
        fetch('/qq-bridge/snowluma', { headers: { accept: 'application/json' } })
          .then((r) => r.json())
          .then((j) => {
            if (!j || !j.ok) return;
            // 同样去重（轮询每 3 秒一次，内容没变不该重渲染）
            setSlState((prev) => (JSON.stringify(prev) === JSON.stringify(j) ? prev : j));
          })
          .catch(() => {
            /* 辅助功能，查不到就不显示 */
          });
      };

      react.useEffect(() => {
        loadSnowluma();
        // 同样轮询：启动 SnowLuma 要十几秒，端口是逐步起来的，
        // 只拉一次会一直显示「未连接」直到用户手动关掉重开。
        return startPolling(loadSnowluma, 3000);
      }, []);

      const doSnowluma = (op) => {
        setSlBusy(true);
        setSlMsg(op === 'start' ? '正在启动…' : '正在停止…');
        fetch('/qq-bridge/snowluma', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ op }),
        })
          .then((r) => r.json())
          .then((j) => {
            setSlBusy(false);
            if (!j.ok) {
              setSlMsg(`${op === 'start' ? '启动' : '停止'}失败：${j.error || '未知错误'}`);
              return;
            }
            if (j.already) {
              setSlMsg('本来就在跑');
            } else if (op === 'start') {
              setSlMsg(j.httpUp || j.wsUp ? '已启动' : '进程起来了，端口没开（QQ 未登录）');
            } else {
              setSlMsg('已停止');
            }
            loadSnowluma();
          })
          .catch((e) => {
            setSlBusy(false);
            setSlMsg(`失败：${e?.message ?? e}`);
          });
      };

      react.useEffect(() => {
        let cancelled = false;
        const load = async () => {
          try {
            const [s, hh] = await Promise.all([
              fetch('/qq-bridge/status').then((r) => r.json()),
              fetch('/qq-bridge/health').then((r) => r.json()),
            ]);
            // ⚠️ 去重：数据没变就返回**同一个引用**，React 不重渲染。
            //    轮询每 3 秒跑一次，不去重的话整个卡片每 3 秒重建一次 DOM ——
            //    浪费不说，滚动/选中状态也可能被打断。
            if (!cancelled) {
              setState((prev) => {
                const same =
                  JSON.stringify(prev.status) === JSON.stringify(s) &&
                  JSON.stringify(prev.health) === JSON.stringify(hh) &&
                  prev.loading === false &&
                  prev.error === null;
                return same ? prev : { loading: false, status: s, health: hh, error: null };
              });
            }
          } catch (e) {
            if (!cancelled) {
              setState({ loading: false, status: null, health: null, error: e?.message ?? String(e) });
            }
          }
        };
        load();
        // 轮询（2026-12-10）：原来只拉一次，QQ 登录后得关掉重开才看到「已连接」。
        const stopPoll = startPolling(load, 3000);
        // Esc 关闭
        const onKey = (ev) => {
          if (ev?.key === 'Escape') onClose?.();
        };
        document.addEventListener('keydown', onKey);
        return () => {
          cancelled = true;
          stopPoll();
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

          // SnowLuma 操作（2026-12-10）
          //
          // 只在配置了安装目录时出现 —— 没配就别画一个点了会报错的按钮。
          // 卡片窄，文案取短，细节放 title。
          slState?.configured
            ? h(
                'div',
                { style: { ...groupStyle, gap: '6px' } },
                h('div', { style: groupTitleStyle }, 'SnowLuma'),
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                  h(
                    'button',
                    {
                      type: 'button',
                      'data-testid': 'btn-dialog-snowluma',
                      style: slBusy ? { ...S.ghost, opacity: 0.5, cursor: 'not-allowed' } : S.ghost,
                      disabled: slBusy,
                      title: slState.running
                        ? '停掉由本插件启动的 SnowLuma（你另外开的实例不会被停）'
                        : `启动 SnowLuma：${slState.dir}`,
                      onClick: () => doSnowluma(slState.running ? 'stop' : 'start'),
                    },
                    slBusy ? '…' : slState.running ? '停止' : '启动',
                  ),
                  slState.webuiPort
                    ? h(
                        'button',
                        {
                          type: 'button',
                          'data-testid': 'btn-dialog-snowluma-console',
                          style: S.ghost,
                          title: `在新窗口打开 SnowLuma 控制台（127.0.0.1:${slState.webuiPort}）—— 扫码登录 QQ 在这里做`,
                          onClick: () => {
                            const url = `http://127.0.0.1:${slState.webuiPort}/`;
                            try {
                              const w = window.open(url, 'snowluma-console', 'width=1100,height=860,noopener');
                              if (!w) setSlMsg(`弹窗被拦截，手动打开：${url}`);
                            } catch (e) {
                              setSlMsg(`打不开：${e?.message ?? e}`);
                            }
                          },
                        },
                        '控制台',
                      )
                    : null,
                  h(
                    'span',
                    { style: { ...S.hint, flex: '1 1 100%' } },
                    slMsg ||
                      (slState.httpUp || slState.wsUp
                        ? 'QQ 已连接'
                        : `未连接（WebUI 端口 ${slState.webuiPort || '—'}）`),
                  ),
                ),
              )
            : null,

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
      //
      // 顺便把会话前缀表预拉一次（菜单项靠它判断会话归属）。
      // 火忘掉不管：拉不到就用默认前缀，不影响启动。
      ensureQqPrefixes();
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
      // ③ 会话视图（002 Task 0.1 探针 → 之后扩成正式的「QQ 配置」页）
      //
      // conversation.view 是 list slot、scope: session，owner 契约原文：
      //   "Registered Conversation target Views, rendered one at a time."
      // 现有 occupants: chat(0) / trajectory(10)，所以 order 20 排在「轨迹」后面。
      //
      // ⚠️ 2026-11-25：这里先只做**探针**，故意把 props 打到 console，
      // 用来确认两件事（design.md 的待验证项）：
      //   ① 注册后视图切换区真的多一个入口
      //   ② slot 的 props 里真的有 sessionId
      // 两件都成立再写正式表单，避免照猜写一半返工。
      safeRegister(CONVERSATION_VIEW_SLOT, () =>
        ctx.slots.inject(CONVERSATION_VIEW_SLOT, () =>
          ctx.slots.register(
            {
              name: CONVERSATION_VIEW_SLOT,
              id: 'qq-bridge-config',
              order: 20,
              label: function () {
                return 'QQ 配置';
              },
              // ⚠️ 照内置 chat / trajectory 的写法（见 DSH 里 ui-chat 与 ui-trajectory）：
              //   inject: sessionId => ({...})  —— **接收 sessionId 的参数式**，
              // 不是无参的 () => ({})。session scope 的 slot 靠它拿到本会话的数据。
              // 我们暂时不需要查任何会话数据，返回空对象即可。
              inject: function (sessionId) {
                return {};
              },
            },
            QQSessionConfigView,
          ),
        ),
      );

      // ④ 会话右键菜单：删除 QQ 会话（2026-11-26 主人要求）
      //
      // owner 契约（DSH 自带 README 的原文示例）：
      //   ctx.slots.register({ name, id, order }, ({ sessionId, displayTitle, useMenuOpenState }) => ...)
      // 组件自己渲染 role="menuitem" 按钮，并用 useMenuOpenState 关菜单。
      //
      // **只在 QQ 会话上显示** —— 我们只管自己的会话，
      // 别人（编程会话）的右键菜单里冒出一个「删除」会吓死人。
      safeRegister(SESSION_MENU_SLOT, () =>
        ctx.slots.inject(SESSION_MENU_SLOT, () =>
          ctx.slots.register(
            {
              name: SESSION_MENU_SLOT,
              id: 'qq-bridge-delete-session',
              // 内置动作（置顶/重命名/分叉/复制/归档）渲染在我们之后，
              // order 只影响我们这些外部条目之间的顺序。
              order: 90,
              label: function () {
                return '删除 QQ 会话';
              },
            },
            QQSessionDeleteMenuItem,
          ),
        ),
      );

    }

    /** QQ 会话 id 前缀（从 /qq-bridge/status 拿到，用来判断会话归属） */
    let qqSessionPrefixes = null;

    /** 拉一次前缀表并缓存；失败就用默认的两个，宁可多显示也不误判成别人 */
    function ensureQqPrefixes() {
      if (qqSessionPrefixes) return;
      fetch('/qq-bridge/status', { headers: { accept: 'application/json' } })
        .then(function (r) {
          return r.json();
        })
        .then(function (j) {
          const set = new Set(['qqb-', 'qqtest-']);
          for (const a of j.accounts || []) {
            const pre = String(a.sessionPrefix || '').trim();
            if (pre) set.add(pre);
          }
          qqSessionPrefixes = Array.from(set);
        })
        .catch(function () {
          qqSessionPrefixes = ['qqb-', 'qqtest-'];
        });
    }

    function isQqSessionId(sessionId) {
      const id = String(sessionId || '');
      if (!id || !qqSessionPrefixes) return false;
      return qqSessionPrefixes.some(function (pre) {
        return id.startsWith(pre);
      });
    }

    /**
     * 会话右键菜单里的「删除 QQ 会话」。
     *
     * **只删本插件管的东西**：这个会话的聊天记录、它的 QQ 配置覆盖、调试记录。
     * 不动工作区、不动别的会话、不动账号配置。
     *
     * ⚠️ 为什么不做成「归档」：DSH 的归档会把这个会话加进 durable archive set，
     * 而那个集合正是唤醒闸门 —— 归档后这个群/好友**再也唤不醒**，等于永久静音。
     * 所以这里走物理删除，让下一条 QQ 消息从零建一个新会话。
     */
    function QQSessionDeleteMenuItem(props) {
      const sessionId = String(props.sessionId || '');
      const displayTitle = String(props.displayTitle || '');

      // owner 通过 props 注入的 hook：返回 [open, setOpen]
      const useMenuOpenState = props.useMenuOpenState;
      const menuState = typeof useMenuOpenState === 'function' ? useMenuOpenState() : null;
      const setMenuOpen = menuState && typeof menuState[1] === 'function' ? menuState[1] : function () {};

      const st = react.useState(false);
      const busy = st[0];
      const setBusy = st[1];

      // 不是 QQ 会话就什么都不渲染（菜单里不出现这一行）
      if (!isQqSessionId(sessionId)) return null;

      const onClick = function () {
        setMenuOpen(false);
        if (busy) return;
        const ok = window.confirm(
          '删除 QQ 会话「' + (displayTitle || sessionId) + '」？\n\n' +
            '会物理删除：\n' +
            '  · 这个会话的聊天记录\n' +
            '  · 它的会话级配置覆盖\n' +
            '  · 它的调试记录\n\n' +
            '不会动：工作区、别的会话、账号配置。\n\n' +
            '下一条 QQ 消息会从零建一个新会话。',
        );
        if (!ok) return;
        setBusy(true);
        fetch('/qq-bridge/session-reset', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ sessionId: sessionId, confirm: true }),
        })
          .then(function (r) {
            return r.json();
          })
          .then(function (j) {
            setBusy(false);
            if (!j.ok) {
              window.alert('删除失败：' + (j.error || '未知错误'));
              return;
            }
            // ⚠️ 不 reload：DSH 没有删除会话的 API，那一行是宿主内存里的，
            // 刷新不会让它消失（实测过，白刷）。
            window.alert(
              '已删除这个会话的数据。\n\n' +
                '聊天记录：' + (j.filesRemoved ? '已删' : '没找到文件') + '\n' +
                '配置覆盖：' + (j.configRemoved || 0) + ' 行\n' +
                '调试记录：' + (j.callsRemoved || 0) + ' 行\n\n' +
                (j.renamed ? '标题已改成「🗑 已删除」，方便你分辨哪行是死的。\n\n' : '') +
                '注意：侧栏那一行要重启 DSH 才会消失 —— DSH 没有删除会话的接口，插件只能删数据。',
            );
          })
          .catch(function (e) {
            setBusy(false);
            window.alert('删除失败：' + String((e && e.message) || e));
          });
      };

      return h(
        'button',
        {
          type: 'button',
          role: 'menuitem',
          'data-testid': 'qq-delete-session',
          disabled: busy,
          title: '只删这个 QQ 会话的记录与配置，不动工作区',
          onClick: onClick,
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            width: '100%',
            padding: '6px 10px',
            border: 'none',
            background: 'transparent',
            color: 'var(--dsw-alias-state-error-primary)',
            font: 'inherit',
            fontSize: '13px',
            textAlign: 'left',
            cursor: busy ? 'default' : 'pointer',
            opacity: busy ? 0.6 : 1,
          },
        },
        '🗑 ' + (busy ? '删除中…' : '删除 QQ 会话'),
      );
    }


    /**
     * 会话级配置视图（002 Task 3.1）。
     *
     * 挂在 `conversation.view`（scope: session），props 里直接有 `sessionId`
     * —— Task 0.1 的探针已确认（docs/probe-logs/probe-002-conversation-view.md）。
     *
     * 两栏：「配置」（本期）与「调试」（Phase 7）。
     *
     * ⚠️ 非 QQ 会话要 **return null**（不是渲染一个空页）——
     * 否则普通会话也会出现「QQ 配置」视图，违反 REQ-1 的 AC3。
     */
    function QQSessionConfigView(props) {
      const sessionId = props && props.sessionId ? String(props.sessionId) : '';
      const testid = 'session-config';

      const tabState = react.useState('config');
      const tab = tabState[0];
      const setTab = tabState[1];

      const dataState = react.useState(null);
      const data = dataState[0];
      const setData = dataState[1];

      const loadingState = react.useState(true);
      const loading = loadingState[0];
      const setLoading = loadingState[1];

      const errorState = react.useState('');
      const error = errorState[0];
      const setError = errorState[1];

      const notQqState = react.useState(false);
      const notQq = notQqState[0];
      const setNotQq = notQqState[1];

      const msgState = react.useState('');
      const msg = msgState[0];
      const setMsg = msgState[1];

      const busyState = react.useState(false);
      const busy = busyState[0];
      const setBusy = busyState[1];

      // 本地改动（key → 新值）；保存时才提交
      const draftState = react.useState({});
      const draft = draftState[0];
      const setDraft = draftState[1];

      // 字段定义（来自后端 op=schema）——前端不硬编码字段清单，
      // 以后加字段只改 src/session-config.js，UI 自动跟着变
      const schemaState = react.useState([]);
      const schemaGroups = schemaState[0];
      const setSchemaGroups = schemaState[1];

      const loadSchema = function () {
        fetch('/qq-bridge/session-config', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ op: 'schema' }),
        })
          .then(function (r) {
            return r.json();
          })
          .then(function (j) {
            if (j.ok && Array.isArray(j.groups)) setSchemaGroups(j.groups);
          })
          .catch(function () {
            /* 字段定义拿不到就只显示错误提示，不影响已读出的值 */
          });
      };

      // 009：顶部告警区用的故障列表（只含 down、已按严重度排序）
      const faultState = react.useState([]);
      const faultList = faultState[0];
      const setFaultList = faultState[1];

      /**
       * 拉 /qq-bridge/health 里的 faults。
       * 拉失败就当作「没故障」—— 告警区是锦上添花，不能因为它让整页报错。
       */
      const loadFaults = function () {
        fetch('/qq-bridge/health', { headers: { accept: 'application/json' } })
          .then(function (r) {
            return r.json();
          })
          .then(function (j) {
            if (j && Array.isArray(j.faults)) setFaultList(j.faults);
          })
          .catch(function () {
            /* 忽略：拉不到就不显示告警 */
          });
      };

      // 单字段恢复继承：提交 null 表示「删掉这个字段的会话覆盖」
      const inheritField = function (key) {
        setDraft(function (d) {
          const next = {};
          for (const k of Object.keys(d)) next[k] = d[k];
          next[key] = null;
          return next;
        });
      };

      const load = function () {
        if (!sessionId) {
          setLoading(false);
          setNotQq(true);
          return;
        }
        setLoading(true);
        setError('');
        fetch('/qq-bridge/session-config?sessionId=' + encodeURIComponent(sessionId), {
          headers: { accept: 'application/json' },
        })
          .then(function (r) {
            return r.json();
          })
          .then(function (j) {
            setLoading(false);
            if (j.ok) {
              setData(j);
              setNotQq(false);
              setDraft({});
            } else if (j.isQq === false) {
              // 普通会话：什么都不渲染（这不是错误）
              setNotQq(true);
            } else {
              setNotQq(false);
              setError(j.error || '读取失败');
            }
          })
          .catch(function (e) {
            setLoading(false);
            setError(String((e && e.message) || e));
          });
      };

      // 只跟 sessionId：同一次会话内切 tab 不该重新拉
      // 字段定义只拉一次（与会话无关）；值每次会话变都重拉
      react.useEffect(loadSchema, []);
      // 009：故障按会话感知，所以跟 sessionId 重拉
      react.useEffect(loadFaults, [sessionId]);
      // 只跟 sessionId：同一次会话内切 tab 不该重新拉
      react.useEffect(load, [sessionId]);

      // 非 QQ 会话：整个视图不出现
      if (notQq) return null;
      if (loading) {
        return h('div', { 'data-testid': testid + '-loading', style: { ...S.hint, padding: '16px' } }, '读取会话配置中…');
      }
      if (!data) {
        return h(
          'div',
          {
            'data-testid': testid + '-error',
            style: {
              padding: '16px',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
              color: 'var(--dsw-alias-label-primary)',
            },
          },
          h(
            'div',
            { style: { fontSize: '13px', fontWeight: 600, color: 'var(--dsw-alias-state-error-primary)' } },
            '读不到会话配置',
          ),
          h('div', { style: S.hint }, error || '未知错误'),
          // 必须说清「聊天不受影响」—— DB 挂了配置改不了，但机器人照常工作。
          // 不写这句，用户会以为整个插件坏了，跑去重启服务。
          h(
            'div',
            { 'data-testid': testid + '-error-hint', style: { ...S.hint, fontSize: '11px' } },
            '这只影响「改配置」。机器人在群里/私聊里的行为不受影响，仍然按全局配置工作。',
          ),
        );
      }

      const valueOf = function (key) {
        return draft[key] !== undefined ? draft[key] : data.values[key];
      };
      const sourceOf = function (key) {
        return draft[key] !== undefined ? 'session' : data.sources[key];
      };
      const setValue = function (key, v) {
        setDraft(function (d) {
          const next = {};
          for (const k of Object.keys(d)) next[k] = d[k];
          next[key] = v;
          return next;
        });
      };
      const changedCount = Object.keys(draft).length;

      const save = function () {
        if (!changedCount) return;
        setBusy(true);
        setMsg('');
        fetch('/qq-bridge/session-config', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ op: 'save', sessionId: sessionId, patch: draft, revision: data.revision }),
        })
          .then(function (r) {
            return r.json();
          })
          .then(function (j) {
            setBusy(false);
            if (!j.ok) {
              setMsg(j.code === 'conflict' ? '⚠️ ' + j.error : '保存失败：' + j.error);
              return;
            }
            setMsg(
              '已保存（第 ' + j.revision + ' 版）' +
                (j.deletions && j.deletions.length ? '，恢复继承 ' + j.deletions.length + ' 项' : '') +
                (j.dropped && j.dropped.length ? '，丢弃 ' + j.dropped.length + ' 个非法字段' : ''),
            );
            load();
          })
          .catch(function (e) {
            setBusy(false);
            setMsg('保存失败：' + String((e && e.message) || e));
          });
      };

      const reset = function () {
        setBusy(true);
        setMsg('');
        fetch('/qq-bridge/session-config', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ op: 'reset', sessionId: sessionId }),
        })
          .then(function (r) {
            return r.json();
          })
          .then(function (j) {
            setBusy(false);
            if (!j.ok) {
              setMsg('恢复失败：' + j.error);
              return;
            }
            setMsg(j.deleted ? '已恢复继承（本会话的覆盖都删了）' : '本来就没有覆盖，已经是继承状态');
            load();
          })
          .catch(function (e) {
            setBusy(false);
            setMsg('恢复失败：' + String((e && e.message) || e));
          });
      };

      return h(
        'div',
        {
          'data-testid': testid,
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
            padding: '16px 20px',
            height: '100%',
            boxSizing: 'border-box',
            overflow: 'auto',
            color: 'var(--dsw-alias-label-primary)',
          },
        },

        // 顶部：两栏切换 + 当前会话 id（排查时一眼看到服务的是谁）
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          renderSessionTab('config', '配置', tab, setTab),
          renderSessionTab('debug', '调试', tab, setTab),
          h(
            'span',
            {
              'data-testid': testid + '-session',
              style: { ...S.hint, marginLeft: 'auto', fontSize: '11px', fontFamily: 'monospace' },
            },
            sessionId,
          ),
        ),

        // 009：顶部告警区。没有故障时 FaultBanner 自己返回 null，
        //      所以 DOM 里一点都不留（REQ-4 AC2）
        h(FaultBanner, { faults: faultList }),

        data.readOnly
          ? h(
              'div',
              { style: { ...S.hint, color: 'var(--dsw-alias-state-warn-primary)', fontSize: '12px' } },
              '⚠️ ' + (data.reason || '这份配置是只读的'),
            )
          : null,

        tab === 'debug'
          ? h(SessionDebugPanel, { sessionId: sessionId, level: data.values && data.values.debugLevel })
          : h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '14px' } },
              // Task 3.2：按 schema 的 10 个分组铺开全部字段。
              // 字段定义来自后端 op=schema（唯一真相源），前端不硬编码字段清单
              // —— 以后加字段只改 src/session-config.js，UI 自动跟着变。
              schemaGroups.length === 0
                ? h('div', { style: S.hint }, '正在加载字段定义…')
                : schemaGroups.map(function (g) {
                    return h(
                      'div',
                      {
                        key: g.group,
                        'data-testid': testid + '-group-' + g.group,
                        style: {
                          border: '1px solid var(--dsw-alias-border-l3)',
                          borderRadius: 'var(--dsw-radius-sm, 8px)',
                          padding: '10px 12px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '10px',
                        },
                      },
                      h(
                        'div',
                        {
                          style: {
                            fontSize: '12px',
                            fontWeight: 600,
                            color: 'var(--dsw-alias-label-secondary)',
                          },
                        },
                        g.group,
                      ),
                      // **三列布局 + 控件在左**（2026-11-26 主人要求）。
                      //
                      // 关键设计：每个字段的内部顺序改成
                      //   [控件] [说明文字] [来源标注]
                      // 而不是「说明在左、控件在右」——
                      // 因为说明文字长短不一，控件靠左才能对齐成一列，
                      // 眼睛扫下来是整齐的一竖排✓/✗，不用左右横跳找。
                      //
                      // 列宽 340px：三列在 1400px 窗口下正好放满，
                      // 说明文字在这个宽度里能自然折行（不再被 200px 窄框挤）。
                      h(
                        'div',
                        {
                          style: {
                            display: 'grid',
                            gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))',
                            columnGap: '20px',
                            rowGap: '2px',
                            alignItems: 'start',
                          },
                        },
                        g.fields.map(function (f) {
                          // ⚠️ 2026-12-08：skillMap 的可填项要把**当前表单里的 mcpAllow** 并进去。
                          //
                          // 否则会遇到这个尴尬：用户在「只保留这些 MCP」里刚打完 `amarantine`，
                          // 上面那块仍然显示「还没有可写的 MCP」—— 因为 `data.mcpVisible`
                          // 是**打开页面时**从服务端取的快照，不会跟着表单编辑刷新。
                          // 用户以为配不了，其实只是没保存。
                          var fieldData =
                            f.type === 'skillMap'
                              ? Object.assign({}, data, {
                                  mcpVisible: mergeVisibleForDraft(
                                    data.mcpVisible,
                                    valueOf('mcpAllow'),
                                    valueOf('mcpDeny'),
                                  ),
                                })
                              : data;
                          return renderSessionField(
                            f,
                            valueOf(f.key),
                            sourceOf(f.key),
                            function (v) {
                              setValue(f.key, v);
                            },
                            testid,
                            data.overridden.indexOf(f.key) >= 0 || draft[f.key] !== undefined,
                            inheritField,
                            fieldData,
                          );
                        }),
                      ),
                    );
                  }),
            ),

        tab === 'config'
          ? h(
              'div',
              { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', paddingTop: '4px' } },
              h(
                'button',
                {
                  type: 'button',
                  'data-testid': 'btn-session-save',
                  style: busy || !changedCount ? { ...S.button, opacity: 0.5, cursor: 'not-allowed' } : S.button,
                  disabled: busy || !changedCount,
                  onClick: save,
                },
                busy ? '保存中…' : changedCount ? '保存 ' + changedCount + ' 项' : '没有改动',
              ),
              h(
                'button',
                {
                  type: 'button',
                  'data-testid': 'btn-session-reset',
                  style: S.ghost,
                  disabled: busy,
                  onClick: reset,
                },
                '恢复继承值',
              ),
              // 冲突后必须能「重新读取」——否则用户卡在一个永远存不进去的页面上
              h(
                'button',
                {
                  type: 'button',
                  'data-testid': 'btn-session-reload',
                  style: S.ghost,
                  disabled: busy,
                  onClick: function () {
                    setMsg('');
                    load();
                  },
                },
                '重新读取',
              ),
              h(
                'span',
                { style: { ...S.hint, fontSize: '11px' } },
                data.revision ? '第 ' + data.revision + ' 版' : '还没有本会话覆盖',
              ),
            )
          : null,

        msg
          ? h(
              'div',
              {
                'data-testid': testid + '-msg',
                style: {
                  ...S.hint,
                  whiteSpace: 'pre-wrap',
                  fontSize: '12px',
                  color:
                    msg.indexOf('失败') >= 0
                      ? 'var(--dsw-alias-state-error-primary)'
                      : 'var(--dsw-alias-label-secondary)',
                },
              },
              msg,
            )
          : null,
      );
    }

    /**
     * 故障数据结构 → 人话时长（009 REQ-5）。
     *
     * 不引 moment/dayjs：就三档（刚刚 / N 秒前 / N 分钟前 / N 小时前），
     * 自己算比装依赖省事，而且**纯函数好单测**。
     */
    function humanDuration(ms) {
      const n = Number(ms);
      if (!Number.isFinite(n) || n < 0) return '刚刚';
      const sec = Math.floor(n / 1000);
      if (sec < 10) return '刚刚';
      if (sec < 60) return sec + ' 秒前';
      const min = Math.floor(sec / 60);
      if (min < 60) return min + ' 分钟前';
      const hr = Math.floor(min / 60);
      if (hr < 24) return hr + ' 小时前';
      return Math.floor(hr / 24) + ' 天前';
    }

    /**
     * 009 REQ-6：多条故障折叠。
     *
     * **纯函数**：1~3 条全显示；>3 条只显示前 3 条 + 「还有 N 条」。
     * 抽出来是为了能脱离 UI 单测折叠逻辑（而不是靠截图看）。
     *
     * @param {Array} faults 已按严重度排好的数组
     * @param {boolean} expanded 是否已展开
     * @returns {{show: Array, more: number}}
     */
    function collapseFaults(faults, expanded) {
      const list = Array.isArray(faults) ? faults : [];
      if (expanded || list.length <= 3) return { show: list, more: 0 };
      return { show: list.slice(0, 3), more: list.length - 3 };
    }

    /**
     * 配置页顶部告警区（009 REQ-4/5/6）。
     *
     * 规则（每条都对应 requirements 的一条 AC）：
     *   - **没有故障 ⇒ 返回 null，DOM 里一点都不留**（AC2：不是空占位）
     *   - 每条显示 标签（时长前） + 影响 + 详情（AC3）
     *   - 颜色只用 --dsw-alias-* token（AC4）
     *   - 每 30 秒刷新一次时长（REQ-5 AC1），卸载时清 timer
     *   - >3 条折叠（REQ-6）
     *   - 非 QQ 会话由父组件保证不渲染（AC5）
     */
    function FaultBanner(props) {
      const faults = Array.isArray(props.faults) ? props.faults : [];
      const testid = 'fault-banner';

      // 只为了触发重渲染，让「3 分钟前」自己走字
      const tickState = react.useState(0);
      const setTick = tickState[1];
      react.useEffect(
        function () {
          if (faults.length === 0) return undefined;
          const t = setInterval(function () {
            setTick(function (n) {
              return n + 1;
            });
          }, 30000);
          return function () {
            clearInterval(t);
          };
        },
        [faults.length],
      );

      const expandedState = react.useState(false);
      const expanded = expandedState[0];
      const setExpanded = expandedState[1];

      const detailState = react.useState({}); // kind → bool（展开详情）
      const detailOpen = detailState[0];
      const setDetailOpen = detailState[1];

      if (faults.length === 0) return null; // ← AC2：整块不存在

      const { show, more } = collapseFaults(faults, expanded);
      const now = Date.now();

      return h(
        'div',
        {
          'data-testid': testid,
          'data-count': String(faults.length),
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
            padding: '10px 12px',
            borderRadius: 'var(--dsw-radius-sm, 8px)',
            border: '1px solid var(--dsw-alias-state-warn-primary)',
            background: 'var(--dsw-alias-bg-layer-1)',
          },
        },
        show.map(function (f) {
          const isOpen = !!detailOpen[f.kind];
          return h(
            'div',
            { key: f.kind, 'data-testid': testid + '-item-' + f.kind, style: { display: 'flex', flexDirection: 'column', gap: '2px' } },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' } },
              h(
                'span',
                { style: { fontSize: '13px', fontWeight: 600, color: 'var(--dsw-alias-state-warn-primary)' } },
                '⚠️ ' + f.label + '（' + humanDuration(now - Number(f.since || now)) + '）',
              ),
              h(
                'button',
                {
                  type: 'button',
                  'data-testid': testid + '-detail-' + f.kind,
                  style: {
                    padding: 0,
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--dsw-alias-label-tertiary)',
                    font: 'inherit',
                    fontSize: '11px',
                    cursor: 'pointer',
                    textDecoration: 'underline',
                  },
                  onClick: function () {
                    setDetailOpen(function (m) {
                      const next = {};
                      for (const k of Object.keys(m)) next[k] = m[k];
                      next[f.kind] = !m[f.kind];
                      return next;
                    });
                  },
                },
                isOpen ? '收起详情' : '查看详情',
              ),
            ),
            h('div', { style: { ...S.hint, fontSize: '11px' } }, '影响：' + (f.impact || '未知')),
            isOpen
              ? h(
                  'div',
                  {
                    'data-testid': testid + '-history-' + f.kind,
                    style: {
                      ...S.hint,
                      fontSize: '11px',
                      fontFamily: 'ui-monospace, monospace',
                      whiteSpace: 'pre-wrap',
                      padding: '4px 6px',
                      borderLeft: '2px solid var(--dsw-alias-border-l3)',
                    },
                  },
                  '详情：' + (f.detail || '（无）'),
                )
              : null,
          );
        }),
        more > 0
          ? h(
              'button',
              {
                type: 'button',
                'data-testid': testid + '-more',
                style: {
                  padding: 0,
                  border: 'none',
                  background: 'transparent',
                  color: 'var(--dsw-alias-label-tertiary)',
                  font: 'inherit',
                  fontSize: '11px',
                  cursor: 'pointer',
                  textDecoration: 'underline',
                  textAlign: 'left',
                },
                onClick: function () {
                  setExpanded(true);
                },
              },
              '还有 ' + more + ' 条',
            )
          : null,
      );
    }


    /**
     * 调试栏（002 Task 7.4）。
     *
     * 显示本会话每一次真实的 LLM 调用：角色序列、工具名、finish 原因、token、耗时；
     * 点开能看到真实的 system / messages / 模型返回。
     *
     * 数据源是后端 `/qq-bridge/llm-calls`（由 `llm/stream` 旁路记录）。
     *
     * ⚠️ 工具调用过程要跟文本返回**明显区分**（不同底色 + 工具名 + 参数）——
     * 主人特别要求「调用过程也要标记一下」，混在一起就看不出模型是「说了话」
     * 还是「调了工具」。
     */
    function SessionDebugPanel(props) {
      const sessionId = String(props.sessionId || '');
      const level = String(props.level || 'off');
      const testid = 'session-debug';

      const st = react.useState({ loading: true, data: null, error: '' });
      const state = st[0];
      const setState = st[1];

      const openSt = react.useState(null);
      const open = openSt[0];
      const setOpen = openSt[1];

      const msgSt = react.useState('');
      const msg = msgSt[0];
      const setMsg = msgSt[1];

      const load = function () {
        setState({ loading: true, data: null, error: '' });
        fetch('/qq-bridge/llm-calls?sessionId=' + encodeURIComponent(sessionId), {
          headers: { accept: 'application/json' },
        })
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (j.ok) setState({ loading: false, data: j, error: '' });
            else setState({ loading: false, data: null, error: j.error || '读取失败' });
          })
          .catch(function (e) {
            setState({ loading: false, data: null, error: String((e && e.message) || e) });
          });
      };

      react.useEffect(load, [sessionId]);

      const openDetail = function (id) {
        setOpen({ id: id, loading: true, call: null, error: '' });
        fetch('/qq-bridge/llm-calls', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ op: 'detail', sessionId: sessionId, id: id }),
        })
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (j.ok) setOpen({ id: id, loading: false, call: j.call, error: '' });
            else setOpen({ id: id, loading: false, call: null, error: j.error || '读取失败' });
          })
          .catch(function (e) {
            setOpen({ id: id, loading: false, call: null, error: String((e && e.message) || e) });
          });
      };

      const clearAll = function () {
        if (!window.confirm('清空本会话的全部调试记录？此操作不可恢复。')) return;
        setMsg('');
        fetch('/qq-bridge/llm-calls', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ op: 'clear', sessionId: sessionId }),
        })
          .then(function (r) { return r.json(); })
          .then(function (j) {
            if (!j.ok) { setMsg('清空失败：' + (j.error || '未知')); return; }
            setMsg('已清空 ' + j.removed + ' 条记录');
            setOpen(null);
            load();
          })
          .catch(function (e) { setMsg('清空失败：' + String((e && e.message) || e)); });
      };

      const d = state.data;
      const calls = (d && d.calls) || [];
      const stats = (d && d.stats) || null;

      // off 时必须明确告诉用户「不会记录」—— 否则他会以为功能坏了
      const levelHint =
        level === 'off'
          ? '当前 off：不记录任何内容。去「配置」栏把「调试」的 debugLevel 改成 info / debug / trace 才会开始记录。'
          : level === 'info'
            ? '当前 info：只记结构（角色序列、工具名、finish 原因、token），不记正文。'
            : level === 'debug'
              ? '当前 debug：记摘要（system 存长度与首尾，正文截断 500 字）。'
              : '当前 trace：记全量（system / messages / 返回 / 工具参数原文）。注意占用空间。';

      return h(
        'div',
        { 'data-testid': testid, style: { display: 'flex', flexDirection: 'column', gap: '10px' } },

        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          h('span', { 'data-testid': testid + '-levelhint', style: { ...S.hint, fontSize: '11px', flex: '1 1 320px' } }, levelHint),
          h(
            'button',
            { type: 'button', 'data-testid': 'btn-debug-refresh', style: { ...S.ghost, padding: '2px 8px', fontSize: '11px' }, onClick: load },
            '刷新',
          ),
          h(
            'button',
            {
              type: 'button',
              'data-testid': 'btn-debug-clear',
              style: {
                ...S.ghost,
                padding: '2px 8px',
                fontSize: '11px',
                color: 'var(--dsw-alias-state-error-primary)',
                borderColor: 'var(--dsw-alias-state-error-primary)',
              },
              disabled: !calls.length,
              onClick: clearAll,
            },
            '清空本会话',
          ),
        ),

        stats
          ? h(
              'div',
              { 'data-testid': testid + '-stats', style: { ...S.hint, fontSize: '11px' } },
              '共 ' + stats.total + ' 次调用 · 占用 ' + Math.round(stats.payloadBytes / 1024) + ' KB' +
                ' · 上限 ' + stats.limitRows + ' 条 / ' + Math.round(stats.limitBytes / 1024 / 1024) + ' MB',
            )
          : null,

        msg ? h('div', { style: { ...S.hint, fontSize: '11px' } }, msg) : null,

        state.loading
          ? h('div', { style: S.hint }, '读取中…')
          : state.error
            ? h('div', { style: { ...S.hint, color: 'var(--dsw-alias-state-error-primary)' } }, state.error)
            : calls.length === 0
              ? h(
                  'div',
                  { 'data-testid': testid + '-empty', style: S.hint },
                  '还没有记录。' + (level === 'off' ? '（当前 off，不会记录）' : '发一条消息给机器人就会有。'),
                )
              : h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                  calls.map(function (c) {
                    const isOpen = open && open.id === c.id;
                    return h(
                      'div',
                      {
                        key: c.id,
                        'data-testid': 'llm-call-row',
                        style: {
                          border: '1px solid var(--dsw-alias-border-l3)',
                          borderRadius: 'var(--dsw-radius-sm, 8px)',
                          padding: '6px 8px',
                          fontSize: '11px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '4px',
                        },
                      },
                      h(
                        'div',
                        {
                          style: { display: 'flex', gap: '8px', alignItems: 'center', cursor: 'pointer', flexWrap: 'wrap' },
                          onClick: function () {
                            if (isOpen) setOpen(null);
                            else openDetail(c.id);
                          },
                        },
                        h('span', { style: { fontWeight: 600 } }, '#' + c.id),
                        h('span', { style: S.hint }, c.model || '?'),
                        h('span', { style: S.hint }, (c.roles || []).join(' → ')),
                        c.toolCalls && c.toolCalls.length
                          ? h(
                              'span',
                              {
                                'data-testid': 'llm-call-toolbadge',
                                style: {
                                  padding: '0 6px',
                                  borderRadius: '999px',
                                  background: 'var(--dsw-alias-bg-layer-2)',
                                  border: '1px solid var(--dsw-alias-state-warn-primary)',
                                  color: 'var(--dsw-alias-state-warn-primary)',
                                },
                              },
                              '🔧 ' + c.toolCalls.map(function (t) { return t.name; }).join(','),
                            )
                          : null,
                        h(
                          'span',
                          { style: Object.assign({}, S.hint, { marginLeft: 'auto' }) },
                          (c.finishReason || '?') + ' · ' + (c.durationMs || 0) + 'ms' +
                            (c.inputTokens !== null ? ' · ' + c.inputTokens + '→' + (c.outputTokens || 0) + ' tok' : ''),
                        ),
                      ),
                      isOpen
                        ? open.loading
                          ? h('div', { style: S.hint }, '读取详情…')
                          : open.error
                            ? h('div', { style: { ...S.hint, color: 'var(--dsw-alias-state-error-primary)' } }, open.error)
                            : h(SessionDebugDetail, { call: open.call })
                        : null,
                    );
                  }),
                ),
      );
    }

    /** 试一下能不能解析 JSON（解析不了就返回 null，让调用方退回原文） */
    function tryParseJson(text) {
      const s = String(text ?? '').trim();
      if (!s) return null;
      // 只处理对象/数组：单个数字/字符串解析出来没意义，还会被误当结构化数据
      if (s[0] !== '{' && s[0] !== '[') return null;
      try {
        return JSON.parse(s);
      } catch {
        return null;
      }
    }

    /** 从 content（可能是字符串或 content block 数组）里抠出可读文本 */
    function contentTextOf(c) {
      if (typeof c === 'string') return c;
      if (!Array.isArray(c)) return '';
      return c
        .map(function (b) {
          if (!b || typeof b !== 'object') return '';
          if (b.type === 'text') return String(b.text ?? '');
          if (b.type === 'image') return '[图片]';
          return b.type ? '[' + b.type + ']' : '';
        })
        .join('');
    }

    /**
     * 单条调试详情：工具调用 / system / messages / 返回。
     *
     * **格式化开关**（2026-11-26 主人要求）：
     * 原始 payload 是一整行 JSON，直接给人看完全没法读
     * ——「万一人要看的话这个玩意儿不format没法看」。
     *
     * 所以默认开**格式化**：
     *   - messages：解析成数组后按「[序号] 角色 / 正文」一条条排版，
     *     content block 数组里的 text 抽出来，图片等非文本块显示成 [image]
     *   - 工具参数：JSON 缩进两格
     *   - system / 返回：本来就是纯文本，原样
     *
     * 同时保留「原始」按钮 —— 排查转义/换行这类问题时**必须**能看原始字符串，
     * 格式化视图会吃掉 \n 之类的细节，只有原文才是事实。
     */
    function SessionDebugDetail(props) {
      const call = props.call || {};
      const payload = call.payload || null;

      const rawSt = react.useState(false);
      const isRaw = rawSt[0];
      const setIsRaw = rawSt[1];

      const box = {
        background: 'var(--dsw-alias-bg-layer-1)',
        border: '1px solid var(--dsw-alias-border-l3)',
        borderRadius: 'var(--dsw-radius-sm, 6px)',
        padding: '6px 8px',
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        fontSize: '10px',
        lineHeight: '1.5',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        maxHeight: '260px',
        overflow: 'auto',
      };
      const label = { ...S.hint, fontSize: '10px', fontWeight: 600, marginTop: '2px' };
      const roleColor = function (role) {
        if (role === 'system') return 'var(--dsw-alias-state-warn-primary)';
        if (role === 'assistant') return 'var(--dsw-alias-label-secondary)';
        return 'var(--dsw-alias-label-primary)';
      };

      /** 把 messages 的原文渲染成「可读消息列表」；解析不了就退回原文 */
      function renderMessages(text) {
        if (isRaw) return h('div', { 'data-testid': 'llm-call-messages', style: box }, text);
        const parsed = tryParseJson(text);
        if (!Array.isArray(parsed)) {
          // 不是 JSON 数组 —— debug 档存的是「[role] 正文」纯文本，本来就够读
          return h('div', { 'data-testid': 'llm-call-messages', style: box }, text);
        }
        const shown = parsed.map(function (m, i) {
          const role = String((m && m.role) || '?');
          const body = contentTextOf(m && m.content);
          return h(
            'div',
            { key: i, style: { marginBottom: '6px' } },
            h(
              'div',
              { style: { display: 'flex', gap: '6px', alignItems: 'baseline' } },
              h('span', { style: { fontWeight: 700, color: roleColor(role) } }, role),
              h('span', { style: { ...S.hint, fontSize: '9px' } }, '#' + i),
            ),
            h(
              'div',
              { style: { whiteSpace: 'pre-wrap', paddingLeft: '10px', borderLeft: '2px solid var(--dsw-alias-border-l3)' } },
              body || '（空）',
            ),
          );
        });
        return h(
          'div',
          { 'data-testid': 'llm-call-messages', 'data-formatted': 'true', style: box },
          h('div', { style: { ...S.hint, fontSize: '9px', marginBottom: '4px' } }, parsed.length + ' 条消息'),
          shown,
        );
      }

      /** 工具参数：格式化时按 JSON 缩进 */
      function renderToolArgs(args) {
        const s = String(args ?? '');
        if (isRaw) return s;
        const parsed = tryParseJson(s);
        if (parsed === null) return s; // 不是 JSON 就别乱动
        try {
          return JSON.stringify(parsed, null, 2);
        } catch {
          return s;
        }
      }

      return h(
        'div',
        { 'data-testid': 'llm-call-detail', style: { display: 'flex', flexDirection: 'column', gap: '4px' } },

        // 格式化开关。默认格式化（给人看），可切回原始（给排查用）
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
          h(
            'button',
            {
              type: 'button',
              'data-testid': 'btn-debug-format',
              'aria-pressed': isRaw ? 'true' : 'false',
              title: isRaw ? '切回格式化（更好读）' : '看原始字符串（排查转义/换行时用这个）',
              onClick: function () {
                setIsRaw(!isRaw);
              },
              style: {
                ...S.ghost,
                padding: '1px 8px',
                fontSize: '10px',
                borderStyle: 'dashed',
              },
            },
            isRaw ? '原始 JSON ✓' : '格式化 ✓',
          ),
          h(
            'span',
            { style: { ...S.hint, fontSize: '9px' } },
            isRaw ? '当前是原文（\n 等转义可见）' : '当前是可读排版；排查转义问题请切到原始',
          ),
        ),

        h('div', { style: label }, '实际发生的工具调用'),
        call.toolCalls && call.toolCalls.length
          ? h(
              'div',
              {
                'data-testid': 'llm-call-toolcalls',
                style: Object.assign({}, box, { borderColor: 'var(--dsw-alias-state-warn-primary)' }),
              },
              call.toolCalls
                .map(function (t, i) {
                  return (i ? '\n' : '') + '🔧 ' + t.name + '\n  ' + renderToolArgs(t.args);
                })
                .join(''),
            )
          : h('div', { style: S.hint }, '（这一轮没有调工具）'),

        payload
          ? h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
              payload.systemPrompt
                ? h(
                    'div',
                    null,
                    h('div', { style: label }, 'system'),
                    h('div', { 'data-testid': 'llm-call-system', style: box }, payload.systemPrompt),
                  )
                : null,
              payload.messages
                ? h(
                    'div',
                    null,
                    h('div', { style: label }, 'messages（真实发给模型的）'),
                    renderMessages(String(payload.messages)),
                  )
                : null,
              h(
                'div',
                null,
                h('div', { style: label }, '模型返回'),
                h('div', { 'data-testid': 'llm-call-response', style: box }, payload.response || '（空）'),
              ),
            )
          : h(
              'div',
              { 'data-testid': 'llm-call-nopayload', style: S.hint },
              '这一档（' + (call.debugLevel || '?') + '）不记正文。想看内容请把 debugLevel 调到 debug 或 trace。',
            ),
      );
    }
    /** 会话配置视图的两栏切换按钮 */
    function renderSessionTab(id, label, active, setTab) {
      const on = active === id;
      return h(
        'button',
        {
          key: id,
          type: 'button',
          'data-testid': 'tab-' + id,
          'aria-selected': on ? 'true' : 'false',
          style: {
            padding: '4px 12px',
            borderRadius: '999px',
            border: '1px solid ' + (on ? 'var(--dsw-alias-button-primary-fill)' : 'var(--dsw-alias-border-l3)'),
            background: on ? 'var(--dsw-alias-button-primary-fill)' : 'transparent',
            color: on ? 'var(--dsw-alias-label-primary-foreground)' : 'inherit',
            font: 'inherit',
            fontSize: '12px',
            cursor: 'pointer',
          },
          onClick: function () {
            setTab(id);
          },
        },
        label,
      );
    }

    /**
     * 渲染一个会话配置字段。
     *
     * 布局规则（2026-11-26 主人定的）：
     *
     *   **打勾类**（boolean）：[✓] 说明文字 / 来源 / 恢复继承
     *       控件在最左，所有行的 ✓ 对齐成一竖排，眼睛不用左右横跳。
     *
     *   **其它**（下拉 / 数字 / 标签输入）：说明在上，控件在下面。
     *       因为这些控件本身有宽度，放左边会把说明挤成窄条。
     *
     * 控件本体来自 `renderField(..., { bare: true })` —— 只要控件，不要它那套
     * 「label 固定 200px」的布局（那会把长说明挤成好几行）。
     *
     * @param {object} spec        SESSION_FIELDS 里的字段定义
     * @param {*} value            当前生效值
     * @param {string} source      'session' | 'account' | 'global'
     * @param {Function} onChange
     * @param {string} testid      外层容器前缀
     * @param {boolean} overridden 库里是否真有这个字段的覆盖
     * @param {Function} onInherit 点「恢复继承」时调用
     */
    function renderSessionField(spec, value, source, onChange, testid, overridden, onInherit, data) {
      const isRatio = spec.type === 'number' && spec.min === 0 && spec.max === 1;
      const isCheckbox = spec.type === 'boolean';

      // 控件 testid 按 requirements.md 的控件清单命名
      const controlTestid = isCheckbox
        ? 'sw-' + spec.key
        : isRatio
          ? 'slider-' + spec.key
          : spec.type === 'enum'
            ? 'select-' + spec.key
            : 'input-' + spec.key;

      const formField = {
        path: 'session.' + spec.key,
        type: spec.type === 'string[]' ? 'tags' : spec.type,
        what: spec.say,
        isRatio: isRatio,
        min: spec.min,
        max: spec.max,
        step: spec.step,
        unit: spec.unit,
        testid: controlTestid,
        // 003：skillMap 需要「可见 MCP 列表 + 各自默认文本 + 会话 id（算预览）」
        ...(spec.type === 'skillMap'
          ? {
              mcpVisible: data?.mcpVisible ?? [],
              // 哪些真的加载了（没加载的 UI 上打「未加载」）
              mcpLoaded: data?.mcpLoaded ?? [],
              skillDefaults: data?.skillDefaults ?? {},
              skillPreview: data?.skillPreview ?? '',
              sessionId: data?.sessionId,
            }
          : {}),
        choices: spec.values
          ? spec.values.map(function (v) {
              return { value: v, label: enumLabelOf(spec.key, v) };
            })
          : undefined,
      };

      // 只取控件本体，布局自己管
      const control = renderField(formField, value, onChange, { bare: true });

      const sourceLabel =
        source === 'session' ? '← 本会话' : source === 'account' ? '← 继承自账号' : '← 继承自全局';

      const hintBlock = h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
        h(
          'span',
          { 'data-testid': testid + '-source-' + spec.key, style: { ...S.hint, fontSize: '11px' } },
          sourceLabel,
        ),
        // 只有「本会话真的有覆盖」时才给恢复按钮 ——
        // 继承状态下没什么可恢复的，摆个按钮只会让人以为能点。
        overridden
          ? h(
              'button',
              {
                type: 'button',
                'data-testid': 'btn-inherit-' + spec.key,
                style: {
                  padding: 0,
                  border: 'none',
                  background: 'transparent',
                  color: 'var(--dsw-alias-label-tertiary)',
                  font: 'inherit',
                  fontSize: '11px',
                  cursor: 'pointer',
                  textDecoration: 'underline',
                },
                onClick: function () {
                  onInherit(spec.key);
                },
              },
              '恢复继承',
            )
          : null,
      );

      const sayNode = h(
        'div',
        { style: { fontSize: '12px', color: 'var(--dsw-alias-label-primary)', lineHeight: '1.5' } },
        spec.say,
      );

      // 打勾类：控件在左
      if (isCheckbox) {
        return h(
          'div',
          {
            key: spec.key,
            'data-testid': testid + '-field-' + spec.key,
            style: { display: 'flex', alignItems: 'flex-start', gap: '8px', padding: '5px 0', minWidth: 0 },
          },
          h('div', { style: { flex: '0 0 auto', paddingTop: '2px' } }, control),
          h(
            'div',
            { style: { flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: '2px' } },
            sayNode,
            hintBlock,
          ),
        );
      }

      // 其它：说明在上，控件在下
      //
      // ⚠️ 2026-12-08：`skillMap` 是「每个 MCP 一行」的复合控件，塞进 340px 一格会
      //    把「未加载」徽标挤成竖排、输入框溢出到看不见。让它**占满整行**。
      const wide = spec.type === 'skillMap';
      return h(
        'div',
        {
          key: spec.key,
          'data-testid': testid + '-field-' + spec.key,
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
            padding: '5px 0',
            minWidth: 0,
            ...(wide ? { gridColumn: '1 / -1' } : null),
          },
        },
        sayNode,
        h('div', { style: { display: 'flex' } }, control),
        hintBlock,
      );
    }

    /** enum 的英文值 → 中文标签 */
    function enumLabelOf(key, value) {
      const MAP = {
        mode: { diving: '潜水（安静）', active: '活跃（接话）' },
        debugLevel: { off: 'off（不记录）', info: 'info（只记结构）', debug: 'debug（摘要）', trace: 'trace（全量）' },
      };
      const m = MAP[key];
      return (m && m[value]) || String(value);
    }
    // ⚠️ 2026-11-25 血泪教训：这一行**不能少**。
    // 之前加探针时用 edit 替换以「exports.apply = apply;」结尾的片段，
    // 新文本没把它写回去 —— 结果 exports.apply 变 undefined，
    // DSH 的 client-modules 报 `import failed`（entry.fiber === undefined），
    // 整个插件在浏览器里静默失效，而 Host 侧日志一点错误都没有。
    // 现在挪到 exports 三行的最前面，且单独一段，避免再被误伤。
    exports.apply = apply;
    exports.inject = inject;
    exports.name = name;
    return module.exports;
  },
});
