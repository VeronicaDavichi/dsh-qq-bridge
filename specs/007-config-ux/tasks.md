# Tasks: 配置体验 —— 从 JSON 到人话

> Related: [requirements.md](./requirements.md) · [design.md](./design.md)

## Implementation Strategy

- **开发方法**：先做「字段人话化 + 降级」（别人看不到但决定体验），再做页面，最后做向导。
  向导依赖前两者，顺序不能反。
- **集成策略**：Host 侧加字段说明与 Remote 方法 → Client 侧渲染 → E2E 断言。
  每层做完立刻 `./harness/verify-e2e.sh qq-bridge headless`。
- **验证方式**：`npm test`（单测）+ `./harness/verify-e2e.sh`（E2E）+ 手工走向导。
- **前置已就绪**：`harness/verify-e2e.sh` 与 `playwright.config.ts` 已在 001 集成
  （`npm run e2e` 可跑，4 passed）。

## Phase 1: 字段人话化与降级（P0）

- [ ] **Task 1.1** [REQ-1] 给所有 Config 字段补齐「人话四件套」
  - 逐字段检查 `src/config.js`：中文标题已有，补「推荐值 + 影响提示」到 `.description()`
  - 概率类统一写成百分比人话（`1%` 而不是 `0.01`）
  - 危险字段补边界说明：`runtime.groupAllow`（留空 = 不接管任何群）、
    `repeat.rate`（1.0 = 纯复读机）、`llm.agentPreset`（留空 = 自动注册）
  - Test: `npm test` 全绿；新增 `test/config-describe.test.mjs` 断言每个字段的
    `.description()` 非空且不含裸小数（用 `schemastery` 反射遍历所有字段）
  - Refs: REQ-1

- [ ] **Task 1.2** [REQ-3] 配置非法时的降级
  - 类型错 → 退回默认 + 标记字段路径；必填缺失 → 标记「未配置」；未知字段 → 保留
  - 降级信息进日志 + `/qq-bridge/health`（**绝不发进 QQ 群**）
  - Test: 新增 `test/config-degrade.test.mjs`：喂非法值不抛错、默认值生效、
    降级项出现在 health 快照里
  - Refs: REQ-3

- [ ] **Task 1.3** [REQ-4] 错误消息三件套
  - 新建 `src/errors.js`：`humanize(error)` 把技术错误映射成
    `{ what, why, fix }` 三段
  - 覆盖四条已知错误：`ECONNREFUSED` / `401` / `unknown entry id` / `SQLITE_CORRUPT`
  - 未命中的错误走兜底文案（保留原始 message，方便排查）
  - Test: `test/errors.test.mjs`：四条映射逐条断言三段都非空；未知错误走兜底且含原文
  - Refs: REQ-4

## Phase 2: 插件详情页配置区 + 侧栏状态（P0）

- [ ] **Task 2.1** [REQ-6] Host 侧暴露配置元数据
  - 确认 `Config` 已导出；补一个 `@Remote('describeConfig')` 返回
    `settings.describe()` 的投影（字段路径 + description + default + type）
  - volatile 字段在返回时**只给当前值**（先 `unwrap()`，别把引用对象序列化出去）
  - Test: `npm test`；手工调 `/qq-bridge/status` 不受影响
  - 验证：`./harness/verify-e2e.sh qq-bridge headless` 跑绿
  - Refs: REQ-6

- [ ] **Task 2.2** [REQ-6] Client 侧渲染插件详情页配置区
  - 注册 `plugins.bundle.config`（**key = 包名** `@local/dsh-qq-bridge`）
  - **渲染宿主给的 `form`**（`ConfigPageForm`），不手写字段列表
  - 拿不到 `form` 时退化成入口卡片（查看健康 / 打印状态），**不白屏**
  - 控件绑定：
    - `btn-save` → `onSave`（提交表单值）
    - `link-health` → 新标签页打开 `/qq-bridge/health`
    - `btn-restart` → `onRestart`（调 `qqBridge.restart()`，期间 `disabled`）
    - `btn-reconnect` → `onReconnect`（只重连当前账号 WS）
    - `btn-wizard` → `onOpenWizard`
  - ⚠️ **不挂 `settings.section`**（2026-11-24 主人要求移除）
  - ⚠️ 浏览器半必须走 `window.__ModuleLoader__.load({ id, factory })`，**不能写 ESM**
  - Test: `npm test`（`test/client.test.mjs` 断言注册的槽位与 key）+ e2e
  - 验证：`./harness/verify-e2e.sh qq-bridge headless` 跑绿（插件详情页出现配置区）
  - Refs: REQ-6

- [ ] **Task 2.3** [REQ-9] 侧栏状态入口 + 只读浮层
  - 注册 `sidebar.footer.action`（`id: dsh-qq-bridge`，`order: 60`，`label` 用 thunk）
  - 按钮：宽栏显示「🐟 QQ 桥接」，窄栏（`wide=false`）只显示 🐟
  - 点击**弹浮层**（不跳标签页）；浮层内并发拉 `/qq-bridge/status` + `/qq-bridge/health`
  - 浮层内容**全部只读**：账号连接状态、组件故障、最近故障数
  - 交互：Esc 关闭 / 点遮罩空白关闭 / 点浮层内部不关
  - 配色只用 DSH 真实 token：`settings-card-fill`/`-stroke`、`label-*`、`state-*`、`bg-mask-1`、
    `radius-sm/lg`；**颜色不写硬编码 fallback**
  - Test: `test/client.test.mjs` 覆盖注册、开合、遮罩关闭、配色 token 白名单
  - 验证：浏览器里点开浮层，深/浅主题各截一张图确认
  - Refs: REQ-9

## Phase 3: 会话配置页（P0）

- [ ] **Task 3.1** [REQ-7] `session_config` 表 + 三层合并
  - 建表（design.md 的 schema）；`src/session-config.js` 提供
    `readPatch(sessionId)` / `writePatch(sessionId, patch)` / `effective(sessionId, account, global)`
  - **稀疏存**：只写被覆盖的字段；支持「恢复继承」（写空对象 = 删除覆盖）
  - Test: `test/session-config.test.mjs`：三层优先级、稀疏合并、删覆盖后回落、
    未覆盖字段跟随全局变化
  - Refs: REQ-7

- [ ] **Task 3.2** [REQ-7] `conversation.view` 注册与显隐
  - `id: qq-bridge-config`，`order: 20`（「轨迹」之后）
  - **只在 QQ 会话渲染**：会话 id 前缀匹配 `qqb-` / `qqtest-` 才显示
  - 控件绑定：
    - `btn-session-save` → 写覆盖
    - `btn-session-reset` → 清空覆盖（回到继承）
    - `input-session-keywords` → 增删关键词
    - `slider-session-probability` → 调概率（底层值实时显示）
    - `sw-sticker-enabled` → 覆盖表情总开关
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿
    （断言 QQ 会话有该标签、普通会话没有）
  - Refs: REQ-7

- [ ] **Task 3.3** [REQ-7] 会话配置即时生效
  - 判定链路读配置时走 `effective(sessionId)`，不直接读全局
  - 不重建 session、不重启桥接 —— 下一条消息即按新值判定
  - Test: 手工验证（改会话 probability 0→1，下一条普通消息立刻唤醒）
  - Refs: REQ-7

## Phase 4: 重启按钮（P0）

- [ ] **Task 4.1** [REQ-8] `qqBridge.restart()`
  - 断开并重建所有账号的 SnowLuma 连接 + 重载表情库（P1 后）
  - **不重启 DSH 进程**；失败上报 `snowluma` 故障不崩
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿
    （点击后 `/qq-bridge/status` 的 `connected` 由 false 变 true）
  - Refs: REQ-8

## Phase 5: 表情数据维护（P1）

> 依赖 [005](../005-sticker-init-classify/README.md)。三个动作**代价差 1000 倍**，必须分开。

- [ ] **Task 5.1** [REQ-10] 建 `sticker` 配置组（含视觉模型两个字段）
  - 005 还没建 `sticker` 组，这里一起建起来：
    ```js
    sticker: z.object({
      enabled: z.boolean().default(false).description('表情系统总开关…'),
      rate: z.number().min(0).max(1).default(0.05).description('发消息时带表情的频率…'),
      visionProvider: z.string().default('')
        .description('表情标注用哪个 provider。留空 = 跟聊天模型一样。'),
      visionModel: z.string().default('')
        .description('表情标注用哪个模型。留空 = 跟聊天模型一样。\n' +
          '⚠️ 只有支持图片的模型才能重建描述；选了不支持的，那个按钮不会出现。'),
    }).extra('volatile', true)
    ```
  - **留空回退**：`visionProvider || llm.provider`、`visionModel || llm.model`
  - Test: 留空时等于聊天模型；填了就用填的
  - Refs: REQ-10, 005

- [ ] **Task 5.2** [REQ-10] 给 005 补 `note_source` 字段
  - `sticker` 表加 `note_source TEXT DEFAULT 'auto'`（`'auto'` | `'manual'`）
  - 迁移脚本：已有行按「有 note 且非本次生成」保守判为 `manual`（宁可不覆盖）
  - 人工标注入口写 `manual`；视觉模型生成写 `auto`
  - Test: `test/sticker.test.mjs`：默认值、人工写入标 manual、重建时按来源过滤
  - Refs: REQ-10, 005

- [ ] **Task 5.3** [REQ-10] `qqBridge.stickerSync(qq)` — 同步表情
  - 调 SnowLuma 表情列表，**增量**增删本地记录
  - **不触碰**已有条目的 `note` / `tags`
  - 返回 `{ added, removed, total }`
  - Test: 新增/删除/无变化三种情况；已有 note 不被改写
  - Refs: REQ-10

- [ ] **Task 5.4** [REQ-10] `qqBridge.stickerRetag(qq)` — 重建分类
  - 用**本地词典**从 `note` 重算 `tags[]`
  - **不调任何模型**、**不改 `note`**
  - 返回 `{ retagged, total, ms }`（应 < 1s）
  - Test: 改词表后重算结果变化；note 保持不变；耗时 < 1s
  - Refs: REQ-10

- [ ] **Task 5.5** [REQ-10] 视觉能力探测（`src/vision.js`）
  - `async resolveVisionTarget(config)` → `{ provider, model }`（处理留空回退）
  - `async probeVision(ctx, config)` → `{ canSee, hasAttachments, ready, reason, target }`
  - 用**配置指定的**模型调 `llm.resolveModelInfo()` 读 `inputModalities`，
    再检查 `attachments` 是否可用
  - **两个条件都成立**才 `ready: true`（缺一就抛 `UNSUPPORTED_CONTENT`）
  - 探测失败不抛错，返回 `reason` 供 UI 显示
  - `async listVisionModels(ctx)` → 给前端下拉用，每项带 `{ provider, model, name, canSeeImage }`
  - Test: `test/vision.test.mjs`：留空回退 / 指定模型优先 / 有视觉+有 attachments /
    只有视觉 / 都没有 / 服务未就绪 / 字段未声明 / 模型列表拉取失败 —— 八种情况
  - Refs: REQ-10

- [ ] **Task 5.6** [REQ-10] `qqBridge.stickerRedesc(qq, { force })` — 重建描述
  - 前置：`probeVision().ready === true` 或 `force === true`
  - `attachments.saveImage()` 存图 → messages 放 `{ type:'image', attachment }` → 调视觉模型
  - **只覆盖 `note_source='auto'`**，`manual` 跳过并计入 `skipped`
  - 写入时标 `note_source='auto'`
  - 捕获 `UNSUPPORTED_CONTENT` → 返回人话错误「当前模型不支持图片」，**不崩**
  - 返回 `{ done, skipped, failed, ms }`
  - Test: manual 条目被跳过；unsupported 时返回错误而非抛出；进度回调被调用
  - Refs: REQ-10

- [ ] **Task 5.7** [REQ-10] 前端：模型选择 + 表情维护控件区
  - **模型下拉** `sel-vision-model`：
    - 选项来自 `listVisionModels()`，每项后缀「· 支持图片」/「· 不支持图片」
    - 首项是「（留空 = 用聊天模型）」
    - 选中即立刻探测，**不支持图片就不渲染重建按钮**
    - 列表拉取失败 → 退化成可手填的输入框（provider + model 两个 input，不锁死）
  - 账号选择 `sel-sticker-account`（多账号时必须显式选）
  - `btn-sticker-sync` / `btn-sticker-retag` 无条件显示
  - `btn-sticker-redesc` **条件显示**：`ready !== true` 时隐藏 + 灰字说明原因
    （「当前模型不支持图片」/「图片存储不可用」）
  - `cb-sticker-redesc` 二次确认（未勾选时按钮 disabled）+ 标注「约 30~60 秒，按图计费」
  - `sw-sticker-force-vision` 手动覆盖（默认关，收在提示行后面）
  - 执行中：按钮 disabled（同一账号不并发）+ 进度显示
  - 完成：显示摘要「成功 N / 跳过 M / 失败 K / 耗时」
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿
    （无视觉时「重建描述」不出现；勾选前按钮 disabled）
  - Refs: REQ-10

## Phase 6: 控件升级（P2）

- [ ] **Task 6.1** [REQ-2] 滑块与开关替代原始数字
  - 概率类 → 滑块（刻度 `安静 / 正常 / 活跃`）；布尔触发源 → 开关
  - 拖动时底层值实时显示（不等待保存）
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（拖动后底层值变化）
  - Refs: REQ-2

- [ ] **Task 6.2** [REQ-2] 高级面板（原生 JSON）
  - 折叠区，展示 `unwrap()` 后的完整配置 JSON；只读展示 + 可粘贴覆盖
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（展开后能看到底层值）
  - Refs: REQ-2

- [ ] **Task 6.3** [REQ-2] 配置 diff 预览
  - 保存前展示「改之前 → 改之后」的差异项
  - Test: 手工验证（改一个字段，预览里只出现该字段）
  - Refs: REQ-2

## Phase 7: 首次配置向导（P1）

- [ ] **Task 7.1** [REQ-5] 向导骨架与「未配置」检测
  - 检测是否已配置（`accounts` 为空 或 缺 tokenRef 与明文 token）→ 打开配置页时展示向导
  - 5 步状态机（`src/wizard.js`，纯函数，可单测）
  - Test: `test/wizard.test.mjs`：每步的「能否继续」判定、回退、跳过
  - Refs: REQ-5

- [ ] **Task 7.2** [REQ-5] 第①步：连接 SnowLuma（自动发现 + 手动填）
  - 自动发现：调 `qqBridge.wizardDiscover()` 扫 `config/onebot_*.json`（token 打码返回）
  - 手动填：HTTP URL + httpToken / WS URL + wsToken，**明确标注是两个不同 token**
  - 验证按钮 → `qqBridge.verify()` → 显示「✅ 连上了：昵称（QQ号）」或三件套错误
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（填错 token 显示「别填混」提示）
  - Refs: REQ-5

- [ ] **Task 7.3** [REQ-5] 第②③步：选账号 / 选群
  - ② 列出发现的账号「昵称（QQ号）」多选
  - ③ 调 `get_group_list` 列「群名（群号）· N 人」多选，支持全选 / 先不选
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（列表出现且可勾选）
  - Refs: REQ-5

- [ ] **Task 7.4** [REQ-5] 第④步：群氛围（自然语言 → 配置）
  - 问题用自然语言：群风格多选（严肃工作/爱开玩笑/二次元/技术讨论）+ 一句话补充
  - 后台翻译成 `wake.probability` / `sticker.rate` / 该群圈子主题（写进会话覆盖）
  - Test: `test/wizard.test.mjs` 增加「标签组合 → 配置」的映射断言
  - Refs: REQ-5

- [ ] **Task 7.5** [REQ-5] 第⑤步：验证清单 + 测试消息
  - 检查清单（SnowLuma / DSH / 账号权限 / 首次唤醒），每项显示 ✅/❌ + 三件套
  - 可选：发一条测试消息到选中群
  - Test: 手工走完 5 步（需真 SnowLuma），记录到 `docs/` 的验证记录
  - Refs: REQ-5

## Phase 8: E2E 汇总

- [ ] **Task 8.1** [REQ-6, REQ-7, REQ-8, REQ-9] `e2e/qq-bridge-config.spec.ts`
  - 场景：插件详情页出现配置区 → 改 `wake.probability` → 保存 → 重载后值保留
  - 场景：**设置面板左侧导航里没有「QQ 桥接」**（REQ-9 的负向断言）
  - 场景：侧栏 🐟 点开浮层 → 按 Esc 关闭 → 再点开 → 点遮罩关闭
  - 场景：浮层里**没有** `input` / `select` / `textarea`（只读断言）
  - 场景：QQ 会话有「配置」标签、普通会话没有
  - 场景：点「重启桥接」→ `/qq-bridge/status` 的 `connected` 变 true
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（≥6 passed）
  - Refs: REQ-6, REQ-7, REQ-8, REQ-9

- [ ] **Task 8.2** [REQ-5] `e2e/qq-bridge-wizard.spec.ts`
  - 场景：未配置状态 → 打开配置页自动进入向导 → 走完 5 步 → 生成可用的配置
  - 场景：第①步填错 token → 显示「两个 token 别填混」
  - Test: `./harness/verify-e2e.sh qq-bridge-wizard headless` 跑绿
  - Refs: REQ-5

- [ ] **Task 8.3** [REQ-10] `e2e/qq-bridge-sticker.spec.ts`
  - 场景：`sticker.visionModel` 选一个**不支持图片**的模型 →
    `btn-sticker-redesc` **不存在**（不是 disabled，是不渲染）
  - 场景：模型下拉里每项带「支持图片 / 不支持图片」后缀
  - 场景：选到支持图片的模型 → 按钮出现，但未勾选 `cb-sticker-redesc` → disabled
  - 场景：点「重建分类」→ 耗时 < 1s，`note` 未变（查 DB 前后对比）
  - Test: `./harness/verify-e2e.sh qq-bridge-sticker headless` 跑绿
  - Refs: REQ-10

## 手工验证清单（E2E 覆盖不到的部分）

- [ ] 全新安装 → 首次进配置页自动弹向导（需清空 profile 配置）
- [ ] 向导第①步「自动发现」能扫出真实账号（需真 SnowLuma）
- [ ] 向导第⑤步能真的发出一条测试消息
- [ ] 会话配置改 probability 0→1 → 下一条普通群消息立刻唤醒
- [ ] 重启桥接后 DSH 页面不刷新、会话不丢
- [ ] **深/浅主题各切一次**看侧栏浮层配色是否都跟随（用 `data-ds-dark-theme` 切换）
- [ ] 真机跑一次「重建描述」：确认手工标注的 `note` 没被冲掉
- [ ] 真机跑一次「同步表情」：在 QQ 里加一张表情后点同步，看是否增量出现

## Verification Checklist

- [ ] 所有 Tasks 完成
- [ ] requirements.md 所有 Acceptance Criteria 验证通过
- [ ] `npm test` 全绿
- [ ] `./harness/verify-e2e.sh qq-bridge headless` 全绿
- [ ] 手工验证清单逐项打勾
- [ ] Code Review 通过
