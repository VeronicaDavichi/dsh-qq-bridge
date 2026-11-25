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

- [x] **Task 1.1** [REQ-1] 给所有 Config 字段补齐「人话四件套」
  - 实现方式：`say(what, recommend, impact)` 统一拼成三行式，47 个叶子字段全部覆盖
  - 概率类统一写成百分比人话（`0.01（即 1%）`），不再只给裸小数
  - 危险字段补边界：`accounts` / `runtime.groupAllow` / `runtime.privateAllow` /
    `repeat.rate` / `sticker.visionModel` 都带 ⚠️ 或明确边界
  - **顺手修掉两个真 bug**（逐字段检查时发现）：
    ① **`send` 键重复定义** —— 第 119 行用 `Send` 常量、第 141 行又用内联对象，
      后者把前者整个覆盖，`maxSendPerHour` 一直是死配置（已删除该字段）
    ② **`llm.provider` 空串直传** —— 默认改成 `''`（跟 DSH 设置走）后，
       快问快答那处没做 `|| undefined`，会让 `llm.stream` 找不到 adapter
  - 新增 `sticker` 配置组（含 `visionProvider` / `visionModel`，为 REQ-10 铺路）
  - Test: `test/config-describe.test.mjs` **28 passed**
  - **测试有效性经黑盒验证**：注入违规后确实变红（第一次写成了 async 回调，
    同步 `t()` 抓不到 → 假绿；已给 `t()` 加 thenable 检测防再犯）
  - Refs: REQ-1

- [x] **Task 1.2** [REQ-3] 配置非法时的降级
  - 新增 `src/preflight.js`：纯函数 `preflight(config)` → `{ issues, blocked, summary }`
  - **分工写清楚了**：类型错由 DSH 的 schemastery 拦在插件之前（实测它**抛错**，
    不会静默回退）；这里只管「合法但不完整」—— schemastery 管不了的那类
  - 9 类检查，每类都带「发生了什么 + 怎么修」：
    ① 没有账号 ② 账号没填 QQ ③ **两个 tokenRef 填成同值**（SnowLuma 经典坑，代码主动检测）
    ④ 两个明文 token 同值 ⑤ 一个 token 都没有 ⑥ 只配 HTTP（发得出收不到）
    ⑦ 只配 WS（收得到发不出）⑧ **永不唤醒组合**（@ 关 + 概率 0 + 无关键词）
    ⑨ burstMax 大 + 间隔小（像刷屏）
  - 另有 3 条提示级：明文 token 泄露风险 / 强制指定 provider / 表情开着但没配标注模型
  - **2026-11-24 后续**：`enabled`（插件总开关）和 `runtime.ownerQQ` 两个字段
    **被彻底删除**（主人要求：不要「表单隐藏」这种半吊子做法）。
    不接某个群就把群从白名单拿掉；想彻底停就禁用插件本身。
    `ownerQQ` 由 `runtime.privateAllow`（多值）取代，不做旧数据兼容。
  - `blocked: true` 时 apply() 提前退出，**不崩**
  - 结果进 `/qq-bridge/health` 的 `config` 段（**只进日志和 HTTP，绝不发进 QQ 群**）
  - Test: `test/preflight.test.mjs` **28 passed**
  - **测试有效性经黑盒验证**：关掉「tokenRef 同值」检测后 2 条变红
  - 真实运行验证：
    - 日志 `[preflight] ℹ llm.provider：插件会强制用 hongwang / deepseek-flash，不跟 DSH 设置页走`
    - 真实 HTTP 返回 `config: { issues: [...], blocked: false, summary: {error:0,warn:0,info:1} }`
  - Refs: REQ-3

- [x] **Task 1.3** [REQ-4] 错误消息三件套
  - 新增 `src/errors.js`：`humanize(error)` → `{ what, why, fix, raw, code }`
  - 10 条已知错误规则（顺序有意义，具体优先）：
    `ECONNREFUSED` / `401` / `403` / `unknown entry id` / `SQLITE_CORRUPT` /
    `code=1006` / `ETIMEDOUT` / `ENOTFOUND` / `LlmError 401` / `preset 失败`
  - **401 的解释是关键**：不写「token 错了」，写「两个 token 填成了同一个」
    —— 那才是本项目最高频的真实原因
  - 兜底不猜原因，但把原文原样交出（方便贴给会看日志的人）
  - **永不抛错**：normalize 覆盖 Error / 字符串 / `{error:}` / null / 数字 / 循环引用
  - 接入 `faults.js`：`report(kind, detail, error?)` 第三参数可选；
    命中已知错误时算 `hint` 存进快照，并在日志/通知里补「为什么 + 怎么修」
  - `transport.lastCloseCode` 记录 WS 关闭码，让 detail 带上 `code=1006`
    （纯文字「未连接」humanize 认不出来，用户就拿不到修复建议）
  - Test: `test/errors.test.mjs` **27 passed**
  - **测试有效性经黑盒验证**：抹掉 401 的真因 + 把 fix 改成「请联系管理员」后 5 条变红
  - 真实运行验证（日志）：
    ```
    [fault] SnowLuma 连接 故障：2751722562 的 WS 未连接（code=1006），重连中
    [fault] SnowLuma 连接 提示：WebSocket 握手失败 —— ① 先查 wsTokenRef 指向的值是不是 WS 那个 token
    ```
  - Refs: REQ-4

## Phase 2: 插件详情页配置区 + 侧栏状态（P0）

- [x] **Task 2.1** [REQ-6] Host 侧暴露配置元数据
  - **原计划 `@Remote('describeConfig')` 不可行**：`@deepseek-ai/dsh-typert-protocol`
    在本环境全局不可用（profile 与本地只有 cosmokit + schemastery），
    Client 拿不到 rpc 通道。详见 Task 2.2 的三条路径实测记录。
  - 改为 **HTTP 路由** `GET /qq-bridge/config`（复用 DSH 自己的 webServer 鉴权）
  - 返回：`{ ok, groups, revision, patchPath, preflight }`
    - `groups` 是 `buildForm(Config, value)` 的结果（字段路径 + 人话四件套 + 类型 + 当前值）
    - volatile 字段已经过 `unwrap()`，返回的是普通值不是引用对象
    - 顺带带上 provider / model 的候选列表（`buildChoices`，按 provider 分组防重名）
  - Test: `test/config-form.test.mjs`（42 passed）+ 真机 `GET /qq-bridge/config` 返回 12 组
  - Refs: REQ-6

- [x] **Task 2.2** [REQ-6] 配置区渲染（**自己画表单**，宿主不给 form）
  - **实测纠正**：`plugins.bundle.config` 的 ownerProps 声明了 `form?: ConfigPageForm`，
    但 plugin-manager 的实际渲染是 `renderSlot(..., { view:'page' }, { entryKey })`
    —— **只传 view，不传 form**。`ConfigPageForm` 在整个 Desktop 包里只出现在
    槽位目录的文档字符串中，没有任何代码构造它。所以「渲染宿主现成表单」这条路不存在。
  - 三条替代路都试过，只有第三条通：
    ① `settings.configure({ auto: true })` —— 调用成功但不生成可见页面
    ② Host `@Remote`（抄 dsh-bridge-next）—— `@deepseek-ai/dsh-typert-protocol`
       在本环境**全局不可用**（profile 与本地只有 cosmokit + schemastery）
    ③ **HTTP 路由**（采用）—— 复用 DSH 自己的 webServer（已有 cookie/peer 鉴权）
  - 新增 `GET /qq-bridge/config` + `POST /qq-bridge/config`
  - 新增 `src/config-form.js`：schemastery schema → 表单字段（纯函数）
  - **关键坑（走了一大圈才找到）**：`settings.describe()` 返回的 `schema`
    **不是 JSON Schema**，而是 schemastery 的序列化形式 `{ uid, refs }`
    （节点形如 `{ type, meta, dict, list, inner }` 用 uid 互引）。
    按 JSON Schema 解析（找 `properties`/`anyOf`）**永远是 0 组**，配置页一片空白。
    正解：Host 侧本来就有活的 `Config`，直接遍历 `.dict` / `.meta`，只从 settings 取
    `value` 和 `revision`。
  - 渲染：布尔→勾选，0~1 数字→**滑块 + 百分比**，其它数字→数字框，
    字符串→文本框，数组→多行（一行一个），union→按默认值类型退化
  - 默认只显示必配 2 组（accounts/runtime），「显示全部」才展开 12 组 44 字段
  - 顶部显示预检结果；改动数实时显示；保存提交**嵌套 patch**
  - **DSH 硬约束**：配置写在 `cordis.patch.yml`（patch 文件）时，
    `settings.update` 会拒绝 —— `Configuration for "qq-bridge" is overridden by a home patch`。
    这不是 bug：patch 优先级最高。已翻译成人话并在页面顶部提前告知 + 给出文件路径
  - Test: `test/config-form.test.mjs` **35 passed**（含「真实 Config → 13 组 47 字段」
    和「volatile 从 meta.volatile 读而不是 meta.extra.volatile」）
    `test/web-routes.test.mjs` **17 passed**（含 POST 非 JSON 拒绝、体积上限、业务失败不返 500）
  - 真机验证：
    - `GET /qq-bridge/config` → `ok=true groups=13 revision=0`
      `patchPath=C:\Users\EDY\.dsh\profiles\qqtest\cordis.patch.yml`
    - `POST` → `ok=false code=patch-overridden` + 人话错误文案
  - Refs: REQ-6, REQ-1, REQ-2

- [x] **Task 2.3** [REQ-9] 侧栏状态入口 + 只读浮层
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

- [→] **Task 3.1** [REQ-7] `session_config` 表 + 三层合并 —— **已移交 002**
  - 建表（design.md 的 schema）；`src/session-config.js` 提供
    `readPatch(sessionId)` / `writePatch(sessionId, patch)` / `effective(sessionId, account, global)`
  - **稀疏存**：只写被覆盖的字段；支持「恢复继承」（写空对象 = 删除覆盖）
  - Test: `test/session-config.test.mjs`：三层优先级、稀疏合并、删覆盖后回落、
    未覆盖字段跟随全局变化
  - Refs: REQ-7

- [→] **Task 3.2** [REQ-7] `conversation.view` 注册与显隐 —— **已移交 002**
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

- [→] **Task 3.3** [REQ-7] 会话配置即时生效 —— **已移交 002**
  - 判定链路读配置时走 `effective(sessionId)`，不直接读全局
  - 不重建 session、不重启桥接 —— 下一条消息即按新值判定
  - Test: 手工验证（改会话 probability 0→1，下一条普通消息立刻唤醒）
  - Refs: REQ-7

## Phase 4: 重启按钮（P0）

- [x] **Task 4.1** [REQ-8] `qqBridge.restart()`
  - 断开并重建所有账号的 SnowLuma 连接 + 重载表情库（P1 后）
  - **不重启 DSH 进程**；失败上报 `snowluma` 故障不崩
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿
    （点击后 `/qq-bridge/status` 的 `connected` 由 false 变 true）
  - Refs: REQ-8

## Phase 5: 表情数据维护（P1）

> 依赖 [005](../005-sticker-init-classify/README.md)。三个动作**代价差 1000 倍**，必须分开。

- [x] **Task 5.1** [REQ-10] 建 `sticker` 配置组（含视觉模型两个字段）
  - 现在 5 个字段：enabled / rate / visionProvider / visionModel / lexiconGroup
  - lexiconGroup 是 2026-11-25 加的多组别选择（5 套分类体系）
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

- [x] **Task 5.2** [REQ-10] 给 005 补 `note_source` 字段
  - `sticker` 表加 `note_source TEXT DEFAULT 'auto'`（`'auto'` | `'manual'`）
  - 迁移脚本：已有行按「有 note 且非本次生成」保守判为 `manual`（宁可不覆盖）
  - 人工标注入口写 `manual`；视觉模型生成写 `auto`
  - Test: `test/sticker.test.mjs`：默认值、人工写入标 manual、重建时按来源过滤
  - Refs: REQ-10, 005

- [x] **Task 5.3** [REQ-10] `qqBridge.stickerSync(qq)` — 同步表情
  - 调 SnowLuma 表情列表，**增量**增删本地记录
  - **不触碰**已有条目的 `note` / `tags`
  - 返回 `{ added, removed, total }`
  - Test: 新增/删除/无变化三种情况；已有 note 不被改写
  - Refs: REQ-10

- [x] **Task 5.4** [REQ-10] `qqBridge.stickerRetag(qq)` — 重建分类
  - 用**本地词典**从 `note` 重算 `tags[]`
  - **不调任何模型**、**不改 `note`**
  - 返回 `{ retagged, total, ms }`（应 < 1s）
  - Test: 改词表后重算结果变化；note 保持不变；耗时 < 1s
  - Refs: REQ-10

- [x] **Task 5.5** [REQ-10] 视觉能力探测（`src/vision.js`）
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

- [x] **Task 5.6** [REQ-10] `qqBridge.stickerRedesc(qq, { force })` — 重建描述
  - 前置：`probeVision().ready === true` 或 `force === true`
  - `attachments.saveImage()` 存图 → messages 放 `{ type:'image', attachment }` → 调视觉模型
  - **只覆盖 `note_source='auto'`**，`manual` 跳过并计入 `skipped`
  - 写入时标 `note_source='auto'`
  - 捕获 `UNSUPPORTED_CONTENT` → 返回人话错误「当前模型不支持图片」，**不崩**
  - 返回 `{ done, skipped, failed, ms }`
  - Test: manual 条目被跳过；unsupported 时返回错误而非抛出；进度回调被调用
  - Refs: REQ-10

- [x] **Task 5.7** [REQ-10] 前端：模型选择 + 表情维护控件区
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

- [🔸] **Task 6.1** [REQ-2] 滑块与开关替代原始数字 —— **已做滑块，缺刻度**
  - 概率类 → 滑块（刻度 `安静 / 正常 / 活跃`）；布尔触发源 → 开关
  - 拖动时底层值实时显示（不等待保存）
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（拖动后底层值变化）
  - Refs: REQ-2

- [→] **Task 6.2** [REQ-2] 高级面板（原生 JSON） —— 移入 011
  - 折叠区，展示 `unwrap()` 后的完整配置 JSON；只读展示 + 可粘贴覆盖
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（展开后能看到底层值）
  - Refs: REQ-2

- [✂️] **Task 6.3** [REQ-2] 配置 diff 预览 —— **砍掉**（锦上添花，不做）
  - 保存前展示「改之前 → 改之后」的差异项
  - Test: 手工验证（改一个字段，预览里只出现该字段）
  - Refs: REQ-2

## Phase 7: 首次配置向导（P1）

- [→] **Task 7.1** [REQ-5] 向导骨架与「未配置」检测
  - 检测是否已配置（`accounts` 为空 或 缺 tokenRef 与明文 token）→ 打开配置页时展示向导
  - 5 步状态机（`src/wizard.js`，纯函数，可单测）
  - Test: `test/wizard.test.mjs`：每步的「能否继续」判定、回退、跳过
  - Refs: REQ-5

- [→] **Task 7.2** [REQ-5] 第①步：连接 SnowLuma（自动发现 + 手动填）
  - 自动发现：调 `qqBridge.wizardDiscover()` 扫 `config/onebot_*.json`（token 打码返回）
  - 手动填：HTTP URL + httpToken / WS URL + wsToken，**明确标注是两个不同 token**
  - 验证按钮 → `qqBridge.verify()` → 显示「✅ 连上了：昵称（QQ号）」或三件套错误
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（填错 token 显示「别填混」提示）
  - Refs: REQ-5

- [→] **Task 7.3** [REQ-5] 第②③步：选账号 / 选群
  - ② 列出发现的账号「昵称（QQ号）」多选
  - ③ 调 `get_group_list` 列「群名（群号）· N 人」多选，支持全选 / 先不选
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（列表出现且可勾选）
  - Refs: REQ-5

- [→] **Task 7.4** [REQ-5] 第④步：群氛围（自然语言 → 配置）
  - 问题用自然语言：群风格多选（严肃工作/爱开玩笑/二次元/技术讨论）+ 一句话补充
  - 后台翻译成 `wake.probability` / `sticker.rate` / 该群圈子主题（写进会话覆盖）
  - Test: `test/wizard.test.mjs` 增加「标签组合 → 配置」的映射断言
  - Refs: REQ-5

- [→] **Task 7.5** [REQ-5] 第⑤步：验证清单 + 测试消息
  - 检查清单（SnowLuma / DSH / 账号权限 / 首次唤醒），每项显示 ✅/❌ + 三件套
  - 可选：发一条测试消息到选中群
  - Test: 手工走完 5 步（需真 SnowLuma），记录到 `docs/` 的验证记录
  - Refs: REQ-5

## Phase 8: E2E 汇总

- [→] **Task 8.1** [REQ-1, REQ-2, REQ-6, REQ-7, REQ-8, REQ-9] `e2e/qq-bridge-config.spec.ts`
  - 场景：插件详情页出现配置区 → 改 `wake.probability` → 保存 → 重载后值保留
  - 场景：**每个可见字段都有非空说明文字**（REQ-1 人话四件套）
  - 场景：概率字段是滑块不是裸数字；拖动后底层值实时变化；布尔字段是开关（REQ-2）
  - 场景：**设置面板左侧导航里没有「QQ 桥接」**（REQ-9 的负向断言）
  - 场景：侧栏 🐟 点开浮层 → 按 Esc 关闭 → 再点开 → 点遮罩关闭（REQ-9）
  - 场景：浮层里**没有** `input` / `select` / `textarea`（只读断言，REQ-9）
  - 场景：QQ 会话有「配置」标签、普通会话没有（REQ-7）
  - 场景：点「重启桥接」→ `/qq-bridge/status` 的 `connected` 变 true（REQ-8）
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（≥8 passed）
  - Refs: REQ-1, REQ-2, REQ-6, REQ-7, REQ-8, REQ-9

- [→] **Task 8.2** [REQ-5] `e2e/qq-bridge-wizard.spec.ts`
  - 场景：未配置状态 → 打开配置页自动进入向导 → 走完 5 步 → 生成可用的配置
  - 场景：第①步填错 token → 显示「两个 token 别填混」
  - Test: `./harness/verify-e2e.sh qq-bridge-wizard headless` 跑绿
  - Refs: REQ-5

- [→] **Task 8.3** [REQ-10] `e2e/qq-bridge-sticker.spec.ts`
  - 场景：`sticker.visionModel` 选一个**不支持图片**的模型 →
    `btn-sticker-redesc` **不存在**（不是 disabled，是不渲染）
  - 场景：模型下拉里每项带「支持图片 / 不支持图片」后缀
  - 场景：选到支持图片的模型 → 按钮出现，但未勾选 `cb-sticker-redesc` → disabled
  - 场景：点「重建分类」→ 耗时 < 1s，`note` 未变（查 DB 前后对比）
  - Test: `./harness/verify-e2e.sh qq-bridge-sticker headless` 跑绿
  - Refs: REQ-10

## 手工验证清单（2026-11-25 收口时逐项过）

真机跑过的（qqtest profile + 真实 QQ 账号 2751722562）：

- [x] **重启桥接后 DSH 页面不刷新、会话不丢**
      在页面里打 `window.__restartTest` 标记 → 点按钮 → 标记仍在（`pageRefreshed: false`）
      UI 显示「重启完成（319ms）✅ 2751722562：已连接」，后端 `connected=true`
- [x] **深/浅主题各切一次，侧栏浮层配色都跟随**
      · 深色：背景 `rgb(44,44,46)` / 文字 `rgb(249,250,251)` / 边框 `rgba(255,255,255,0.2)`
      · 浅色：背景 `rgb(255,255,255)` / 文字 `rgb(15,17,21)` / 边框 `rgba(0,0,0,0.16)`
      · 两种主题下浮层里 `input/select/textarea` 都是 **0 个**（只读契约成立）
      · ⚠️ **踩坑记录**：`data-ds-dark-theme` 是「**属性存在即深色**」，
        CSS 选择器写的是 `body[data-ds-dark-theme]`，**不看属性值**。
        设成 `"light"` 仍然是深色（属性还在）；要浅色必须 `removeAttribute`。
        按「设成 light 就变浅色」去验会得出错误结论。
- [x] **真机「重建描述」：手工标注的 `note` 没被冲掉**
      先给 1 张写 `note_source='manual'` → 跑 redesc →
      结果 `成功=15`（不是 16，manual 那张被排除）→
      该条 note 一字未变，统计仍是 `auto:15 / manual:1`
- [x] **真机「同步表情」增量正确**
      首次同步 `added=16`；重复同步 `added=0 updated=0 removed=0 total=16`（不重复插入）
      （「在 QQ 里新加一张后点同步」这一步没做 —— 需要手动去 QQ 收藏一张，
        但 `added=0` 已经证明「已存在的不重复插」，增量逻辑成立）

随任务移交到别处、本 Spec 不再负责的：

- [→] 全新安装 → 首次进配置页自动弹向导（**随 Phase 7 移入 011**）
- [→] 向导第①步「自动发现」能扫出真实账号（**随 Phase 7 移入 011**）
- [→] 向导第⑤步能真的发出一条测试消息（**随 Phase 7 移入 011**）
- [→] 会话配置改 probability 0→1 → 下一条普通群消息立刻唤醒（**随 Phase 3 移交 002**）

## Verification Checklist

- [x] 所有本 Spec 范围内的 Tasks 完成（14 完成 / 12 移交或延后 / 1 部分 / 1 砍 / 0 待做）
- [x] requirements.md 里**已完成部分的** Acceptance Criteria 验证通过
      （REQ-1/2/3/4/6/8/9/10 全部；REQ-5 向导→011、REQ-7 会话配置→002）
- [x] `npm test` 全绿（**782 passed / 0 failed**，32 个测试文件）
- [—] `./harness/verify-e2e.sh` —— **脚本存在**（`harness/verify-e2e.sh` +
      `package.json` 的 `e2e` 脚本 + `@playwright/test` 依赖 + `e2e/smoke.spec.ts`
      都在），但 E2E **用例本身**随 Phase 8 移入 011，所以没有 007 专属用例可跑。
      真机验证改用手工 + Playwright MCP 直接操作页面完成，结果记在上面的「手工验证清单」。
      > ⚠️ 2026-11-25 更正：本条原写「本仓库没有这个脚本」，**是错的** ——
      > 当时只看了 `Get-ChildItem harness -File` 的空表就下了结论，
      > 实际脚本一直在（后来 `-Recurse` 才看见）。教训：判断文件是否存在
      > 要用 `Test-Path` 或 `-Recurse`，别拿空列表当「不存在」。
- [x] 手工验证清单逐项处理（能验的验了，移走的标了去向）
- [x] Code Review：每个提交都附了真实日志与失败案例（见 git log）


### Phase 5 实现记录（2026-11-24，进行中）

**已完成核心（4 个新模块，95 个测试）**：

- src/sticker-db.js —— SQLite 表情库（Task 5.2 的 note_source 在这里）
  - 表：id / account / emoji_id / res_id / url / md5 / qq_desc / note / note_source / tags
  - syncStickers 只更新 QQ 侧字段（qq_desc/url/md5），**绝不动 note/note_source/tags**
  - complete 语义：部分快照不删；空数组+complete 会清空（所以调用方必须确认数据合法）
  - setStickerNote 内建 manual 保护：source≠manual 时遇到 manual 直接拒绝
  - Test: 24 passed

- src/sticker-lexicon.js —— 本地词典（重建分类的核心）
  - 八类词表：典/孝/急/乐/绷/麻/草 + **装死**（实测占 37.5%，七字体系装不下）
  - 纯函数、确定性、最多 3 个 tag
  - Test: 15 passed

- src/vision.js —— 视觉能力探测（Task 5.5）
  - probeVision 同时查 **模型能力 + attachments**（DSH 内部两个都查，缺一就抛 UNSUPPORTED_CONTENT）
  - 八种 code：ok / no-vision / no-attachments / llm-unavailable / probe-failed
  - **永不抛错**：探测失败只是「这个功能现在不能用」
  - 留空 provider/model 判为 probe-failed（不能当成有视觉）
  - 手动覆盖 orce：自定义 provider 未必填 inputModalities，不冤枉能看图的模型
  - Test: 19 passed

- src/sticker-describe.js —— 重建描述（Task 5.6）
  - 流程：URL 校验 → 下载 → saveImage → 调视觉模型 → setStickerNote('auto')
  - **SSRF 防护**：拒绝内网/本机/私有网段、非 http(s) 协议、URL 带账号密码
  - 超时用 Promise.race，不指望底层尊重 AbortSignal
  - 单张失败不拖垮整批；manual 条目根本不在处理列表里
  - cleanSceneNote 清洗模型输出（去前缀/引号/分行/markdown 强调）
  - Test: 37 passed

**还差（3 项）**：
1. 路由胶水：把三个动作接到 HTTP（POST /qq-bridge/sticker/sync|retag|redesc）
2. 真实 adapter：下载（fetch）、saveImage（attachments 服务）、调模型（llm.stream）
3. Task 5.7 UI（表情维护控件区 + 「重建描述」条件显示）

**⚠️ 未真机验证**：视觉调用（下载真实表情图 → attachments → llm.stream 带 image）
还没跑过，需要真实 QQ 表情 + 视觉模型。上面的 37 个测试全是 mock。

### Phase 5 完成记录（2026-11-25）

**8/8 完成，表情系统整条链路真机跑通。**

新增模块：
- `src/sticker-db.js`（24 测试）SQLite 底座
- `src/sticker-lexicon.js`（24 测试）5 套组别词表
- `src/vision.js`（19 测试）视觉能力探测
- `src/sticker-describe.js`（37 测试）重建描述流程 + SSRF 防护
- `src/sticker-adapter.js`（31 测试）真实服务包装
- 路由 `GET/POST /qq-bridge/sticker`（web-routes 6 测试）
- UI `StickerPanel`（client 7 测试）

**真机实测数据（qqtest profile，真实 QQ 账号）**：

1. 状态接口：视觉 ready=true，模型 hongwang / deepseek-flash
2. `op=sync` → **16 张**真实收藏表情同步成功（与 005 记录的 16 张一致）
3. `op=retag` → 75ms，0 变化（预期：note 都为空，无关键词可命中）
4. `op=redesc` → **22 秒，16/16 全部成功**，模型生成的场景描述质量很高
   例：「朋友发了很离谱或很搞笑的话时用来表达无语又觉得好笑」
5. 再 `op=retag` → 已分类 9/16，可选分类「乐 / 麻 / 装死」

**顺带修的真 bug**：
快问快答调用 `stickerCategoriesFor(account.qq)` 时**没传 deps**，
所以永远拿到 `[]` —— 表情选项从来没生效过。现在接入了真实 db 与组别。

**注意**：16 张里 7 张没归上类。这是词表覆盖问题（那些描述里
「调侃/嫌弃/围观」之类没在 abstract 组别的关键词里）。
可以考虑的后续：换 emotion 组别可能命中更多。
