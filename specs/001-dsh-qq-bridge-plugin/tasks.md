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

- [ ] **Task 2.5**: 输出包装（分条 + 兜底话术）
  - 按句读/换行切 1~N 条（受 `send.burstMax` 约束）
  - 空输出 / 只有标点 ⇒ 兜底话术（当前是整段一次发出，未做分条）
  - Test: 新增 `test/output.test.mjs`，断言分条数与兜底触发
  - Refs: REQ-1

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

- [ ] **Task 5.1**: SQLite schema + sqlite-vec
  - `sticker` / `sticker_vec` 表；`node:sqlite` 需 `{allowExtension:true}`
  - Test: `vec0.dll` 加载成功，KNN 查询返回距离
  - Refs: REQ-5

- [ ] **Task 5.2**: 表情同步与场景标注
  - `fetch_custom_face_detail` → 入库；有备注走文本，空备注走视觉子代理
  - 标签用**本地词典规则**从备注推断，不调 LLM
  - Test: 16 张表情全部有 note；标签推断结果与 `docs/sticker-scene-labels.md` 一致
  - Refs: REQ-5

- [ ] **Task 5.3**: 发送判定与检索
  - `rate × 自适应 − 冷却` 决定发不发；要发则用最近 3~5 条消息 embedding 检索 top-1
  - 相似度 < `minConfidence` 则不发
  - Test: 强制 `rate=1, cooldown=0` 时每轮都发；`minConfidence=1.0` 时永不发
  - Refs: REQ-5

- [ ] **Task 5.4**: 硬约束回归
  - `grep` 投递全文，断言不出现表情数据；user 消息里表情标记 ≤ 60 字符
  - Test: 新增 `test/sticker-prompt.test.mjs`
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

- [ ] **Task 6.3**: 全局配置页（`settings.section`）
  - Host 导出 `Config`；Client 注册 `settings.section`，读 `settings.describe()` 渲染
  - 所有字段已有中文 `.description()`，可直接驱动表单
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（断言表单出现插件区块与关键字段）
  - Refs: REQ-7

- [ ] **Task 6.4**: 会话配置页（`conversation.view`）
  - `id: qq-bridge-config`，`order: 20`（在「轨迹」之后）
  - `session_config` 表 + 三层覆盖（全局 → 账号 → 会话）+ Host `@Remote` + Client 组件
  - 非 QQ 会话不渲染
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（断言 QQ 会话有该标签、普通会话没有）
  - Refs: REQ-7

- [ ] **Task 6.5**: 重启按钮（Remote action）
  - `qqBridge.restart()`：断开并重建所有 SnowLuma 连接 + 重载表情库
  - **不重启 DSH 进程**
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（点击后 `status.connected` 由 false 变 true）
  - Refs: REQ-7

### REQ-7 交互控件清单（配置页）

| 控件 | data-testid | 触发行为 | 副作用（可观察） |
|------|-------------|---------|----------------|
| 重启桥接 | `btn-restart` | 调 `qqBridge.restart()` | `connected` false→true；按钮短暂 disabled |
| 保存配置 | `btn-save` | 提交 `settings.describe()` 表单值 | 出现「已保存」提示；volatile 字段立即生效 |
| 查看健康 | `link-health` | 跳 `/qq-bridge/health` | 新标签页打开 JSON |
| 会话级开关 | `sw-sticker-enabled` | 覆盖表情总开关 | 下一轮即按新值判定 |

## Phase 7: E2E 与回归

- [ ] **Task 7.1**: E2E 配置页冒烟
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
- [ ] 配置页可用（Task 6.3 ~ 6.5）
- [ ] E2E 跑绿（Task 0.1 / 7.1 / 7.2）
- [ ] Code Review 通过
