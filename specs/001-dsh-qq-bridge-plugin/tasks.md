# Tasks: dsh-qq-bridge 进程内 QQ 桥接插件

> Related: [requirements.md](./requirements.md) · [design.md](./design.md)

## Implementation Strategy

- **开发方法**：先探针后编码。凡宿主 API 行为不确定，先用最小脚本实测（结果沉淀在 `docs/probe-*.md`），
  再写实现 + 单测。已完成的探针结论见 [design.md「已实测技术底座」](./design.md#已实测技术底座2026-11-23--11-24)。
- **集成策略**：单账号单群闭环优先（P0 跑通再接表情/多账号）；每层改动后跑 `npm test` 全量回归。
- **验证方式**：`npm test`（12 文件 / 139 用例）+ 真机 QQ 端到端 + `curl /qq-bridge/health`。
- **状态说明**：`[x]` 表示已实现且有实测证据；`[ ]` 表示未做。当前进度见下方各 Phase。

## Phase 0: 前置能力

- [x] **Task 0.1**: 集成 E2E capability（Playwright）
  - 来源：capability `frontend.e2e = playwright`
    （`document-checker/docs/assets/capabilities/frontend/e2e/playwright/`）
  - 产出：`harness/env.sh` · `harness/verify-e2e.sh` · `harness/README.md` ·
    `playwright.config.ts` · `e2e/smoke.spec.ts` · `e2e/.gitignore` · `package.json` 的 `e2e*` 脚本
  - **按本项目改造 3 处**：① 没有「前端+后端」两段，只有 DSH Web 一个目标
    ② 不配 `webServer` 段（DSH 由人工/脚本先起起来）③ token 不落盘，显式传 `DSH_TOKEN`
  - **用系统 Chrome 而非下载 Chromium**（`channel: 'chrome'`）——国内网络下 CDN 实测卡在 0 MB
  - Test: `DSH_TOKEN=<token> ./harness/verify-e2e.sh smoke` 跑绿（实测 **4 passed / 3.1s**）
  - Refs: REQ-7

- [x] **Task 0.2**: 建立 `docs/` 完整骨架（SSoT）
  - 结构取自 `ai-gateway-mcp`（同类 SDD 项目），`.lean-spec/config.json` 取自 `amarantine`
  - 产出：`architecture.md` · `dev-guide.md` · `sdd_flow.md` · `standards/{coding,data,integration,operations}.md`
    · `api-contracts/{README,qq-bridge-status}.md` · `db-schema/README.md` · `references/README.md`
  - 内容按本项目实际填写（不是占位符）；探针结论已编入 `references/README.md` 与 `architecture.md`
  - Test: `ls docs/standards/` 有 4 个文件；requirements.md 第 0 节无「（空）」标记；docs 路径全部存在
  - Refs: 无（文档基建）

## Phase 1: 骨架与连接（P0，已完成）

- [x] **Task 1.1**: 插件骨架
  - `package.json`（ESM，`type: module`）+ `cordis.patch.yml` + `index.js`（`apply(ctx, rawConfig)`）
  - `src/config.js`：schemastery `Config`，全字段中文 `.description()`
  - volatile 字段必须 `unwrap()`（实际到达的是 `{get(), [Symbol.volatile.write]}` 引用对象）
  - Test: `dsh --profile qqtest --dump-config` 能正常解析（已验证）
  - Refs: REQ-7

- [x] **Task 1.2**: SnowLuma transport（双 token）
  - `src/transport/snowluma.js`：WS 收 + HTTP 发 + 健康轮询 + 指数退避重连（1→30s 封顶）
  - **`httpToken` 发消息 / `wsToken` 收消息**，是两个不同值（64 vs 43 字符）
  - `getStatus()` 解析 `online` 与 `good` —— `good=false` 表示收不到消息
  - Test: `test/transport-health.test.mjs` 7 passed
  - Refs: REQ-6

- [x] **Task 1.3**: 账号路由与白名单
  - `src/accounts.js`：`sessionKeyOf` / `encodeSessionId` / `isAllowedFor`
  - key = `<QQ>:<group|private>:<目标>`；sid = `<prefix><QQ>-<g|p>-<目标>`
  - 私聊只认 `runtime.ownerQQ`；`groupAllow` 为空 ⇒ 一个群都不接管
  - Test: `test/accounts.test.mjs` 16 passed（含「不同账号同群 → 不同 sid」）
  - Refs: REQ-3, REQ-6

## Phase 2: 消息与唤醒（P0，已完成）

- [x] **Task 2.1**: 唤醒判定（纯代码短路序）
  - `src/wake.js` 的 `evaluateWake()`：private → atMention/引用 → keywords → cooldown → probability
  - 关键词骰子未中**继续往下判**，不吃掉普通概率
  - 冷却不拦 @
  - Test: `test/wake.test.mjs` 11 passed
  - Refs: REQ-3

- [x] **Task 2.2**: 可见层格式（私聊原文 / 群聊增量）
  - `src/hidden.js` 的 `buildVisibleMessage(msg, increment, maxLines)`
  - 私聊 ⇒ 纯原文，无前缀；群聊 ⇒ `昵称(QQ号): 内容` 多行 + **空行** + 触发句
  - 增量的语义是「上次触发之后 → 本次触发」，不是「最近 N 条」
  - **不塞提示词**、不用 `**加粗**`（DSH 不渲染 Markdown，会显示字面星号）
  - Test: `test/visible.test.mjs` 7 passed
  - Refs: REQ-2

- [x] **Task 2.3**: 回合驱动与收敛判定
  - 轮询 `session.deriveMessages()`，**末条必须是 `assistant`** 且 `seq` 稳定 2 个 tick
  - `readLastAssistant()` 双保险：末条不是 assistant ⇒ 返回空串并**放弃发送**
  - 90s 超时保护
  - Test: `test/turn.test.mjs` 9 passed（含「历史有 assistant 但末条是 user → 不算收敛」）
  - Refs: REQ-1

- [x] **Task 2.4**: 零工具收紧
  - `agent/created`（serial + awaited）里在 **`agent.ctx`** 上调 `tools.restrict({allow})`
  - 零工具时 `allow: []`
  - Test: 实测 `request/header` 的 `tools: 无`（零工具确认）
  - Refs: REQ-1, REQ-6

- [x] **Task 2.5**: 输出包装（清洗 + 分条 + 兜底话术）
  - `src/output.js`：`cleanReply` / `splitReply` / `pickFallback` / `buildOutgoing` / `isBlankReply`
  - **顺序是「切句 → 并短片段 → 硬切超长 → 最后套 burstMax」**。
    反过来会超限（实测：700 字先合并成 2 条、再硬切成 4 条，违反 burstMax）
  - 清洗：去 markdown（`**` `` ` `` `~~` 表格行 `---` 行首 `-#>` 与有序 `1.`）、
    去「我回复：」前缀、去整段外层引号
  - 切句：**只按句末标点 + 换行**。不切逗号（会切碎一句话）、
    **不切单个英文句号**（`192.168.0.1` / `v1.5.0` 会被切断）
  - ⚠️ **任何标点都是有效回复**（姐姐 2026-11-24 定：句号也是情绪）。
    `isBlankReply()` 只把「空/纯空白」当空；`？` `。` `……` 全部原样发出去。
    连改四版才对：只有标点=空 → 长度>2=空 → 「有意义的标点」→ **只有空才算空**
  - 只有 `[SILENT]` / `（不回复）` 才走兜底（唤醒即必说，不能装死）
  - 配置 `send: { burstMax, minGapMs, maxChars, fallback }`，每条之间按 `minGapMs` 间隔发送
  - Test: `test/output.test.mjs` **52 passed**
    （含契约测试「各种输入 × burstMax 1..4 条数永不超限」）
  - Refs: REQ-1

- [x] **Task 2.6**: 复读机制（2026-11-24 新增）
  - `src/repeat.js`：`shouldOfferRepeat` / `isRepeatable` / `buildRepeatHint` / `planRepeat` / `looksLikeRepeat` / `looksLikeSelfRepeat` / `ownTextsFrom`
  - 分工：**代码掷骰子给机会，模型判断逆天与否**；复读内容只取触发句
  - 不可复读的情形：纯媒体占位 / 短于 2 字 / 长于 60 字 / bot 自己说的
  - 提示走隐藏层（UI 不可见），首轮无 `system` 头时并进可见文本
  - **提示写法改了三版**：v1「想复读就…不想复读就…」给模型台阶 → 从不复读；
    v2「【复读轮】…你就是复读机…」→ 一次通过但太冲；
    **v3 = v1 的礼貌 + v2 的硬约束**（不留退路 / 禁止加引号解释改字 / 原文放最后一行）
  - **复读不引用**：真人群里的跟风复读是干巴巴甩一句，带引用框就变味了
  - **复读判定要比对整段增量**：模型会复读两轮前那句（实测 `你搁这开机呢`），只看触发句会漏判
  - **绝不复读自己**：`ownTextsFrom()` 在 `runTurn` **之前**拍快照（turn 之后最后一条 assistant
    就是本轮回复，会导致「永远等于自己」把正常回复全干掉）；命中则丢弃本条不发
  - 配置 `repeat: { enabled, rate, followEcho, echoWindow, echoMinCount }`（默认关、0.15）
  - Test: `test/repeat.test.mjs` **43 passed**
  - 实测证据（`rate=1` 时）：`本轮给复读机会（rate=1）` → `判定为复读，不引用` → `已回复 1 条 / 9 字`
  - Refs: REQ-8

- [x] **Task 2.7**: 三层判定（2026-11-24 新增）
  - `src/repeat.js` 加 `detectGroupEcho`：最近几条出现 ≥2 次同一句 ⇒ 在复读
  - `src/quick.js`：`buildQuickSystem` / `buildQuickInput` / `parseQuickVerdict` / `quickDecide`
  - `src/stickers.js`：`stickerCategoriesFor(accountQQ, deps)` —— 分类只来自**实际有图**的表情
  - `index.js` 的 `tryFastPath()`：短路时不建 agent、不写 session、0 token
  - **绝不卡住**：abort + 超时 Promise 赛跑，超时/出错一律落回完整回复
  - Test: `test/quick.test.mjs` **33 passed**
  - Refs: REQ-9

- [x] **Task 2.8**: 表情的「发图」部分 —— ✅ 完成（2026-11-27，真机验证过）
  - `stickerCategoriesFor` 注入 `listStickers` 已通；分类会出现在快问快答选项里
  - `transport.sendImage()`（OneBot v11 image 段，只接受 http(s)）
  - `pickStickerForCategory()` / `shouldSendSticker()`（纯函数，可单测）
  - 新增 `sticker.cooldownMs`（默认 60s）—— 原来没有这个字段，冷却无处落地
  - **真机证据**：日志 `[sticker] 已发（场景1…）` + 下一条入站是对方收到的 `[图片]`
  - 顺手补了演练缺口：`dryRun` 原来只挡文本，`sendImage` 完全没保护
  - Test: `test/sticker-send.test.mjs`(22) · `test/transport-image.test.mjs`(11)
  - Refs: REQ-9, REQ-5

## Phase 3: 压缩与故障（P1，压缩已完成）

- [x] **Task 3.1**: 上下文压缩
  - `src/compact.js`：`readUsage` / `collectHiddenNodes` / `replaceWithSummary` / `maybeCompact`
  - 触发 `contextWindow × 0.75`，目标 `× 0.3`；只压 `qq-hidden-` 前缀的 user 节点
  - 单节点逐个 `replace`（范围 replace 会跨过 assistant 而失败）
  - **同一 usage 只压一次**（`lastCompactedUsage`），否则把摘要再压一遍
  - Test: `test/compact.test.mjs` 18 passed
  - 实测证据：`[compact] 用量 11489 > 触发线 4000 → 压了 7 条`（测试用 `thresholdTokensOverride`）
  - Refs: REQ-4

- [x] **Task 3.2**: 故障分级上报
  - `src/faults.js`：KINDS = snowluma(不通知) / llm / memory(不通知) / db / embedding
  - 通知只在「ok→down」边沿；**恢复通知不节流**
  - Test: `test/faults.test.mjs` 13 passed
  - Refs: 非功能「故障不出现在 QQ 群里」

- [x] **Task 3.3**: 标题管理
  - `src/title.js`：`群名（群号）` + 故障时 `⚠️ ` 前缀 + 5s 节流
  - Test: `test/title.test.mjs` 16 passed
  - Refs: REQ-6

## Phase 4: 工作区与多账号（P2，已完成）

- [x] **Task 4.1**: Workspace 命名与归组
  - `src/workspace.js`：标题 `QQ:昵称（QQ号）`
  - **必须显式 `attachSession()`** —— cwd 匹配不会自动填充 `sessionIds`（实测为空）
  - `sessionTitle` / `workspaceRegistry` 在 `apply()` 时可能未就绪 ⇒ 延迟获取
  - Test: `test/workspace.test.mjs` 7 passed
  - 实测证据：`workspace.json` 里 `sessionIds: ["qqtest-g-914841492"]` 已填充
  - Refs: REQ-6

- [x] **Task 4.2**: 多账号连接管理
  - `bots: [{account, transport}]`，每账号一套连接与健康监控
  - 日志带账号前缀 `[qq-bridge] [2751722562] ...`
  - Test: 实测 `已启动：1 个账号（2751722562）`
  - Refs: REQ-6

- [x] **Task 4.3**: preset 人设绑定
  - profile 注册 `preset-qq-bridge`（`@deepseek-ai/dsh-agent-preset`）
  - 建 agent 时 `meta.agentPreset = 'qq-bridge'`，否则模型用 DSH 默认（编程助手语气）
  - persona.prefix 明确：是群成员不是客服；长度像真人；不列清单
  - Test: `dsh --profile qqtest --dump-config` 能看到 preset 段
  - Refs: REQ-6

- [x] **Task 4.4**: 每账号动态 preset 注册
  - `src/preset.js`：`buildPresetDefinition(account, config)`（纯函数）+ `registerAccountPresets(svc, ...)`
  - preset id = `qq-bridge-<QQ>`；plugins 行 = persona + `account.plugins`（该账号额外加载的 MCP 行）
  - 人设优先级：`account.personPrefix` > `llm.personaPrefix` > 内置 `DEFAULT_PERSONA`
  - **必须用 `ctx.inject(['agentPresets'], cb)`** —— `apply()` 里 `ctx.get()` 拿到 undefined
  - `config.llm.agentPreset` 显式指定时跳过动态注册（向后兼容）
  - Test: `test/preset.test.mjs` **20 passed**（含「两账号不同 MCP → 模块名集合不同」）
  - 实测证据：`[preset] 已注册 qq-bridge-2751722562（人设 + 0 个额外插件行）`；
    `/qq-bridge/status` 返回 `"preset": "qq-bridge-2751722562"`
  - ⚠️ 已存在的 session 保持原 preset（DSH 契约：首轮前固定），新 preset 只对新会话生效
  - Refs: REQ-6

- [x] **Task 4.5**: 凭证迁 `ctx.credentials`
  - `src/secrets.js`：`makeTokenResolvers(ctx, account, log)` 返回**异步解析函数**（不缓存值）
  - 配置改为 `httpTokenRef` / `wsTokenRef`（变量名），明文 `httpToken` / `wsToken` 保留兼容
  - **每次操作重新 `resolve()`** —— DSH 契约要求不跨操作缓存，改凭证不必重启
  - 解析失败/服务未就绪 → 返回空串 + 提示，不抛错（重连会重试）
  - Test: `test/secrets.test.mjs` **12 passed**（含「每次调用都重新解析」「日志里不出现真值」）
  - 实测证据：配置里已无明文 token；`/qq-bridge/status` 返回 `"tokenMode": "credentials"`
  - Refs: REQ-6

## Phase 5: 表情系统（P1，未开始）

- [x] **Task 5.1**: ~~SQLite schema + sqlite-vec~~ → **改为纯 JS 字符检索**（2026-11-27 决策）
  - **实测过 sqlite-vec 能跑**：`vec0.dll` 加载成功、`vec_version v0.1.9`、
    KNN 218 条 0.402ms。所以不是「做不了」，是**不该做**。
  - **不做的理由**：① 数据量到不了（QQ 表情上限约 3000，纯 JS 暴力余弦 5000 张才 3.15ms）
    ② 多背一个原生 DLL + 每平台打包；③ 更关键 —— **DSH 的 `llm` 服务没有 embedding 方法**
    （查过运行时服务清单），就算有向量库也算不出 query 向量。
  - 实现改成 `src/sticker-retrieve.js`：bigram + IDF 余弦，建索引 8ms（有缓存）/检索 1ms
  - `sticker` 表沿用既有结构（已有 `account` 字段 + 索引，多账号天然隔离）
  - Test: `test/sticker-retrieve.test.mjs`(29) —— 含 IDF 生效、零分丢弃、缓存失效
  - Refs: REQ-5

- [x] **Task 5.2**: 表情同步与场景标注 —— ✅ 完成（2026-11-27）
  - sync 走 `fetch_custom_face_detail` 入库；505456846 实测 218 张
  - **视觉标注改成「场景 + 情绪」两行**（`DESCRIBE_PROMPT` + `parseDescribeOutput`）
    —— 主人标了 105 张后证明「同一句场景描述会落到不同分类」，只能让看图的模型直接判
  - 「麻」占比从旧 prompt 的 75% 降到 30%（主人的判断是 27%）
  - 标签仍用本地词典兜底（模型没给分类时才跑 `retagStickers`）
  - 新增 `src/redesc-job.js`：补标注**后台化**（原来同步跑 218 张 = 315 秒，HTTP 必断）
  - 人工标注保护：`note_source=manual` 的永不被重标覆盖
  - Test: `test/sticker-parse.test.mjs`(17) · `test/redesc-job.test.mjs`(16)
  - Refs: REQ-5

- [x] **Task 5.3**: 发送判定与检索 —— ✅ 完成（2026-11-27，**实现方式和原计划不同**）
  - 发送判定：`shouldSendSticker()` —— 开关 → rate 掷骰子 → 冷却，三层任一不过就不发
  - 检索：**不用 embedding**（DSH 没有），改成「群聊最近 5 条 → bigram+IDF → top 8 场景」
  - 关键设计：**粗筛结果塞进同一次快问快答**（maxTokens 仍很小），不新增调用、不增延迟
  - 实测延迟 281~485ms；真机日志 `[quick] sticker (候选 1/8)` → `[sticker] 已发`
  - 没有 `minConfidence` 阈值：零分（完全无词重叠）直接丢弃，「要不要发」由模型输出 0 否决
  - Test: `test/sticker-retrieve.test.mjs`(29) 含「rate=1 必发 / 冷却挡住 / 零分不命中」
  - Refs: REQ-5

- [x] **Task 5.4**: 硬约束回归 —— ✅ 完成（2026-11-30）
  - `test/sticker-prompt.test.mjs` **9 条**，钉住 REQ-5 的 AC4 / AC5：
    AC4 常驻提示词里不出现表情数据；AC5 进 user 消息的候选描述 ≤ 60 字符
  - 关键边界也钉了：**「快问快答那次独立调用」≠「常驻提示词」** ——
    前者带 8 条候选是故意的，后者绝不能有。这个区别很容易被后来的人搞混。
  - 用**变异测试**证明测试有效：注入「不截断 + 硬塞 200 条」两处违规后，
    精确红 3 条（200 条候选 / 3213 字超预算 / 300 字超 60），恢复后全绿
  - Refs: REQ-5

## Phase 6: 配置页与状态（P3，状态路由已完成）

- [x] **Task 6.1**: 状态路由挂 DSH webServer
  - `src/web-routes.js`：`mountRoutes(webServer, {health, status})` 注册 exact 路由
  - **`ctx.inject(['webServer'], cb)`** 延迟注册（`apply()` 时取不到）
  - Test: `test/web-routes.test.mjs` 9 passed
  - 实测证据：`[web] 已挂载 /qq-bridge/health` + `curl` 返回 JSON
  - Refs: REQ-7

- [x] **Task 6.2**: 可选独立 HTTP 服务
  - `src/server.js`：固定端口 + token + cookie；默认 `enabled: false`
  - 端口被占用时降级不崩溃
  - Test: `test/server.test.mjs` 12 passed
  - Refs: REQ-7

- [ ] **任务已拆到 007**：全局配置页（`settings.section`）· 会话配置页（`conversation.view`）·
  重启按钮（Remote action）· 配置页 E2E —— 全部移到
  [007-config-ux/tasks](../007-config-ux/README.md#p05--页面落地从-001-拆来)。
  原因：配置页的核心难点是「人话化 + 向导 + 控件」，属于 007 的体验设计范畴，
  留在 001 会把「架构」和「配置体验」混在一起。
  Refs: REQ-7（验收标准仍以 001 的 REQ-7 为准）

## Phase 7: E2E 与回归

- [x] **Task 7.1**: E2E 配置页冒烟 —— ✅ 完成（`e2e/qq-bridge-config.spec.ts`，**3 passed**）
  - 配置页能打开：预检区有内容、账号表在、`btn-save`/`btn-restart` 都在
  - **改 `wake.probability` → 保存 → 接口确认 → 重载页面值还在 → finally 改回原值**
  - 预检区不出现 `undefined` / `[object Object]`
  - 三个实测坑都写进注释了：
    ① 进配置页是**两步**（侧栏「插件」→ 点 `@VeronicaDavichi/dsh-qq-bridge`），少一步会以为"打不开"
    ② `wake` 组只在「显示全部」后渲染（必配视图只有 accounts）
    ③ `/qq-bridge/config` **不返回扁平 `values`**，只有 `groups[].fields[]{path,value}`
  - `e2e/qq-bridge-config.spec.ts`
  - 场景：打开设置页 → 表单出现 → 改 `wake.probability` → 保存 → 重载后值保留
  - 场景：QQ 会话有「配置」标签、普通会话没有
  - 场景：点「重启桥接」→ `/qq-bridge/status` 的 `connected` 变 true
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿
  - Refs: REQ-7

- [ ] **Task 7.2**: E2E 端到端对话
  - `e2e/qq-bridge-chat.spec.ts`
  - 场景：真实 QQ 群 @ 机器人 → DSH 会话出现新 user + assistant → QQ 收到回复
  - 场景：私聊发一句 → DSH 里只显示原文（无昵称前缀）
  - Test: `./harness/verify-e2e.sh qq-bridge-chat headless` 跑绿
  - Refs: REQ-1, REQ-2

- [ ] **Task 7.3**: 回归对照（与旧 qq-bridge）
  - 同一句话 @ 桥接，回复质量主观不低于旧版
  - 被 @ 必回率 = 100%（连续 20 次）
  - Test: 手工记录 20 次结果到 `docs/regression.md`
  - Refs: REQ-3

## Verification Checklist

- [ ] 所有 Tasks 完成
- [x] 所有已实现模块的 Acceptance Criteria 通过（139 用例 / 12 文件）
- [x] 单轮 LLM 步数 = 1、工具数 = 0
- [x] 上下文超阈值时压缩生效
- [x] 表情数据不进入常驻提示词（尚未实现表情系统，暂无风险）
- [ ] 配置页可用（已拆到 [007](../007-config-ux/README.md#p05--页面落地从-001-拆来)）
- [ ] E2E 跑绿（Task 0.1 / 7.1 / 7.2）
- [ ] Code Review 通过
