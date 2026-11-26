# Tasks: 002 会话级配置视图

> Related: [requirements.md](./requirements.md) · [design.md](./design.md)

## Implementation Strategy

- **开发方法**: 数据层 TDD（纯函数先测）；UI 层先打通最小闭环再补细节
- **集成策略**: 每完成一层就真机验证一次，不攒到最后
- **验证方式**: 单测（`npm test`）+ E2E（`./harness/verify-e2e.sh session-config headless`）+ 手工（改配置后发群消息）

> 基础设施已就绪（2026-11-25 核实）：`harness/verify-e2e.sh`、`e2e/`、
> `playwright.config.ts`、`package.json` 的 `e2e` 脚本与 `@playwright/test` 依赖都在。
> **不需要**补「集成 Playwright capability」的前置任务。

## Phase 0: 技术前提验证（**必须先做，不成立就改方案**）

- [x] **Task 0.1** 验证 `conversation.view` 能注册并出现在「轨迹」后面
  - ✅ **已通过（2026-11-25）**：入口出现在「轨迹」后，props 含 `sessionId = qqtest-2751722562-p-505456846`；
    props 共 25 个键。详见 `docs/probe-logs/probe-002-conversation-view.md`，截图 `docs/shots/task01-view-tabs.png`
  - 注册一个空视图（`id: qq-bridge-config`，`order: 20`），label 写「QQ 配置」
  - 重启 qqtest，打开一个 QQ 会话，看视图切换区是否有第三个入口
  - 同时打印 slot props，确认 **`sessionId` 真的在 props 里**
  - Test: 真机截图 + props 打印结果记录到 `docs/`
  - 不成立时：改注册到 `conversation.session.header.views.actions`（More 菜单），
    或从 `useSession()` / URL 取 sessionId
  - Refs: REQ-1

- [x] **Task 0.2** `host.call` 探针（决定通信方案）
  - ✅ **已完成（2026-11-25）**：**两侧都不通** —— Host 侧三个候选包全部 `Cannot find package`；
    Client 侧 `require('host')` 报 `not a platform seed word`（`host` 属「dynamic Client half」符号，
    bundle 只能走 require 的 seed 表）。**锁定 HTTP 路由**，与 design.md 默认一致。
    详见 `docs/probe-logs/probe-002-conversation-view.md`
  - 原 002 的 R1 风险就是这条：「method 命名格式未逐项实测」
  - 做法：Host 侧按 `@Remote` 的形态注册一个 `echo` 方法；Client 侧
    `host.call('echo', { ping: 1 })` 打一发
  - 三种可能结果：
    1. **通了** → 可用 `host.call`，HTTP 路由降为备选（但为了一致性，
       仍建议沿用 007 的 HTTP 风格）
    2. **Host 侧注册不了**（`@deepseek-ai/dsh-typert-protocol` 拿不到 —— 007 的实测结论）
       → **锁定 HTTP 路由**，本设计不需要改动
    3. **Client 能发但 Host 收不到** → 同样走 HTTP
  - Test: 把结论（含实际报错原文）写进 design.md 的「待验证项」表格
  - 目的：**别凭记忆下结论**。007 的判断是几天前的，且没留完整记录
  - Refs: REQ-1

## Phase 1: 数据层（纯函数，可脱离 DB 测）

- [x] **Task 1.1** `src/session-config.js` 的字段白名单与默认值
  - ✅ **已完成**：24 个字段 / 10 个分组；`sanitize()` 做白名单+类型+范围（越界**夹紧**不是丢弃）
    + 两条整包拒绝（空兜底话术、MCP 重叠）。连接参数与 LLM 模型**刻意不在白名单**。
  - Test: `test/session-config.test.mjs` **34 passed**
  - 导出 `SESSION_FIELDS`（design.md「会话级字段」表 1:1 还原，含类型/范围/默认值）
  - 导出 `DEFAULTS`（扁平对象）与 `SCHEMA_VERSION = 1`
  - 导出 `sanitize(patch)`：丢弃白名单外字段、类型不符回退、越界夹紧
  - Test: `test/session-config.test.mjs` —— 白名单外字段被丢弃（`wsUrl` / `llm.model`）、
    越界值被夹紧、`fallbackReplies: []` 被拒、同一 MCP 两边都有被拒
  - Refs: REQ-4, REQ-6

- [x] **Task 1.2** 三层合并 `effective(sessionPatch, accountPatch, global)`
  - ✅ **已完成**：逐字段合并 + 每字段返回来源（`session`/`account`/`global`）。
    有断言锁住「只覆盖概率不会冲掉账号级其它字段」和「未覆盖字段跟随全局变化」。
  - Test: 同上
  - **逐字段**合并：`session ?? account ?? global`，不整对象替换
  - 返回 `{ values, sources }`，`sources[field]` 为 `'session'|'account'|'global'`
  - Test: 三层优先级、稀疏合并、删覆盖后回落、**未覆盖字段跟随全局变化**
  - Refs: REQ-2

- [x] **Task 1.3** 版本迁移 `migrate(raw, schemaVersion)`
  - ✅ **已完成**：读时补齐（缺→默认、未知**保留**、类型不符回退+留痕）；
    库版本比代码新 → `readOnly`；**纯内存不回写**；不修改入参。
  - Test: 同上
  - 读时补齐：缺字段填默认、未知字段**保留**、类型不符回退默认并返回 `warnings[]`
  - **纯内存**，不回写
  - 入参 schemaVersion 比当前新 → 返回 `{ readOnly: true, reason }`
  - Test: 缺字段补齐、未知字段保留、类型不符留痕、降级场景只读
  - Refs: REQ-5

- [x] **Task 1.4** `src/session-config-db.js` 建表与读写
  - ✅ **已完成**：建表（幂等）+ read/write/reset/list；`revision` 乐观锁冲突时
    **抛 `code:'conflict'` 且不改库**；reset 幂等；坏 json 当空覆盖不崩；
    `isQqSession()` 支持账号自定义前缀（不写死 `qqb-`）。
  - Test: `test/session-config-db.test.mjs` **22 passed**
  - 建表 SQL 照 design.md；`revision` 乐观锁
  - `get(db, id)` / `set(db, id, json, expectedRevision)` / `del(db, id)`
  - `set` 时 revision 不匹配 → 抛 `ConflictError`（不是返回 null，避免调用方漏判）
  - Test: 新建/覆盖/删除、revision 递增、冲突时**库未被改动**
  - Refs: REQ-5

## Phase 2: Host 接口（HTTP 路由）

- [x] **Task 2.1** `POST/GET /qq-bridge/session-config`
  - ✅ **已完成**：四条 op（get / save / reset / schema）；sessionId 前缀校验支持账号自定义；
    非 QQ 会话返回 `{ok:false, isQq:false}`；冲突返回 `code:'conflict'`；
    业务失败一律 `ok:false` **不抛 500**。
  - Test: `test/web-routes.test.mjs` **38 passed**（含 8 条 session-config 断言）
  - 四条 op：`save` / `reset` / `schema` / （GET 读 effective）
  - 校验 `sessionId` 前缀（`qqb-` / `qqtest-`），不符返回人话错误
  - 非 QQ 会话 GET 返回 `effective: null`
  - 沿用 007 的 `readJsonBody` + content-type 校验 + exact 路由
  - Test: `test/web-routes.test.mjs` 增加四组分支断言 + 前缀拒绝 + 冲突 409 语义（仍返回 200 + `ok:false`）
  - Refs: REQ-1, REQ-4, REQ-5

- [x] **Task 2.2** 会话级配置的内存缓存
  - ✅ **已完成**：`Map<sessionId, {patch, values, sources, revision}>`；
    命中不查库；写库成功后 `delete` 该条目（下次读重新合并，拿到新 revision）；
    读库失败时降级为「按全局判定」，不让消息链路挂掉。
  - Test: 真机验证（保存后立刻回读到新值；reset 后回落 revision=0）
  - `Map<sessionId, {values, sources, revision}>`，首次读库后驻留
  - 写库成功 → 同步刷新该条目
  - 未命中 → 读库 → 合并 → 缓存
  - Test: 命中缓存不查库（用假 db 记调用次数）、写后刷新、未命中回源
  - Refs: REQ-3, NFR「不产生额外 SQL」

### Phase 2 真机验证发现的 bug（已修）

**来源标注全变「本会话」**：把 `migrate().values`（已补齐所有默认值）传给
`effective()`，导致每个字段都被当成会话覆盖 —— UI 上「继承自账号/全局」永远不出现。

修法：合并必须用 `sanitize(row.patch)` 得到的**稀疏** patch；`migrate` 只用来拿
`readOnly`/warnings。已加 2 条断言锁住（见 `test/session-config.test.mjs` 的
「真机踩的坑」小节）。

## Phase 3: Client 视图

- [x] **Task 3.1** 注册 `conversation.view` + 表单骨架
  - ✅ **已完成（2026-11-25）**：探针换成正式的 `QQSessionConfigView`；
    两栏 tab（配置/调试，调试栏先放占位）；读 `GET /session-config`；
    字段走 `renderField` 适配（复用 007 的滑块/开关/下拉，外观与全局页一致）；
    **非 QQ 会话 `return null`**（不渲染空页）。
  - 真机验证：拖到 50% → 「保存 1 项」亮起、来源变「← 本会话」→ 保存 → 「已保存（第 1 版）」；
    点恢复继承 → 来源回「← 继承自全局」、值回落、版本号消失。
  - E2E: `e2e/session-config.spec.ts` **8 passed**
    （`npx playwright test session-config`；bash 环境也可走
    `./harness/verify-e2e.sh session-config`）
  - 截图 `docs/shots/task31-session-config.png`
  - `client/client.js` 里 `ctx.slots.inject('conversation.view', ...)`，`id: qq-bridge-config`，`order: 20`
  - `effective === null` → `return null`（不渲染）
  - `GET /qq-bridge/session-config?sessionId=` 取 `{effective, layers, revision}`
  - **先只渲染一个字段**（`probability` 滑块）打通闭环
  - Test: E2E 断言 QQ 会话有「QQ 配置」入口、普通会话没有（负向）
  - E2E: `e2e/session-config.spec.ts` → `./harness/verify-e2e.sh session-config headless` 跑绿
  - Refs: REQ-1

- [x] **Task 3.2** 完整表单（10 个分组）
  - ✅ **已完成**：字段定义来自后端 `op=schema`（前端**不硬编码**字段清单，
    以后加字段只改 `src/session-config.js`，UI 自动跟着变）。
  - 实测渲染出 10 组：触发 / 关键词 / 概率 / 成员 / 节奏 / 潜水 / 响应 / 工具 / 上下文 / 调试
  - 每行带来源标注 + 「恢复继承」按钮（只在真有覆盖时出现）
  - 控件 testid 按 requirements 的控件清单：`sw-<key>` / `slider-<key>` /
    `select-<key>` / `input-<key>`（给 `renderField` 加了 `field.testid` 覆盖能力）
  - 只用 `--dsw-alias-*` token，无硬编码颜色
  - E2E: 11 passed
  - 按 design.md 的 UI 结构：唤醒触发 / 关键词 / 节奏 / 潜水 / 响应方式 / 上下文
  - **每行标注来源**：`← 继承自账号` / `← 本会话` + 「恢复继承」按钮
  - 只用 `--dsw-alias-*` token，不写死颜色（照 007 的 StickerPanel 写法）
  - 控件 testid 按 requirements.md 的控件清单逐条落实
  - Test: E2E 断言 6 个 Section 都在、每行都有来源标注、开关 `aria-checked` 正确
  - E2E: 同上
  - Refs: REQ-2, REQ-6

- [x] **Task 3.3** 保存 / 恢复继承 / 冲突处理
  - ✅ **已完成**：`btn-session-save` / `btn-session-reset` /
    单字段 `btn-inherit-<key>` / 冲突后 `btn-session-reload`
  - **合并语义**（真机验证）：先存 atMention → 再存 burstMax →
    `overridden=["atMention","burstMax"]`，前一个覆盖**没被冲掉**
  - **删除语义**：点单字段「恢复继承」→ 提交 `null` → 保存后
    `overridden=["burstMax"]`、atMention 回落 `global`
  - 冲突：返回 `code:'conflict'`，UI 提示「已被别处修改，请刷新后重试」并提供「重新读取」
  - 负向断言：页面里**没有**「唤醒后是否回复」类开关（REQ-6）
  - E2E: 11 passed（含冲突不改库、负向无开关）
  - `btn-session-save` → POST `op:'save'`；成功显示「已保存」，失败按 `error` 原样展示
  - `btn-session-reset` → POST `op:'reset'`；所有行回落并重新标注
  - `code:'conflict'` → 提示「已被别处修改，请刷新后重试」+ 提供刷新按钮
  - **不存在的「唤醒后是否回复」开关**（负向断言）
  - Test: E2E 改一个值 → 保存 → 重载后值还在；点恢复继承 → 值回落
  - E2E: 同上
  - Refs: REQ-2, REQ-5, REQ-6

### Phase 3 修掉的真 bug（Phase 2 遗留）

**保存是「整体替换」而不是「合并」**：库里已有 `{probability:0.5}`，
用户只改了 `burstMax`，前端提交 `{burstMax:3}`，写库时把 json 整个换掉
—— **probability 的覆盖就静默丢了**。

修法：
1. `sanitize` 支持 `null` = 删除该字段的覆盖（JSON 里没有 `undefined`，
   前端 `JSON.stringify({a:undefined})` 得到 `"{}"`，后端根本看不到意图）
2. `saveSessionPatch` 先读出现有 patch → 合成本次改动 → 应用删除标记 → 写回

已加 5 条断言锁住（纯函数层 2 条 null 语义 + DB 层 3 条合并/删除语义）。

## Phase 4: 判定链路接入

- [x] **Task 4.1** 把所有读配置的点改成读 `effective(sessionId)`
  - ✅ **已完成**：`src/wake.js` 整体重写（签名从「读全局 cfg.wake 段」改成
    「读三层合并后的扁平配置」）；`output.js` 的 `buildOutgoing` / `pickFallback`
    支持会话级 `burstMax` / `fallbackReplies` 覆盖。
  - **真机铁证**：给群 485490399 设会话级 `mode=diving`（全局概率 1），日志打出
    `未触发唤醒（模式 diving，概率 1，冷却 0ms）` —— 没接入的话这里会是
    `模式 active` 然后按概率 1 触发唤醒。
  - **诚实标注**：核实发现 9 个字段**定义了但链路还没接**，已在字段说明里加
    「⚠️ 预留」标记（见下方「本阶段核实结果」）。
  - Test: `test/wake.test.mjs` 重写 **33 passed**；`test/output.test.mjs` **59 passed**
  - **先列清单**：`grep -n "config\.\(wake\|repeat\|sticker\|tools\|context\)" index.js`
    把每一处记下来，逐个改
  - 已知的读取点：唤醒判定、快问快答（`stickerCategoriesFor` 的组别）、
    复读、表情频率、工具限制、上下文裁剪
  - Test: 单测注入不同 session 配置，断言各链路取到对应值
  - Refs: REQ-3

- [x] **Task 4.2** MCP 可见性用 `tools.restrict`（**在 `agent.ctx` 上调**）
  - ✅ **已完成**：新增 `src/tool-filter.js`（纯函数）——
    `resolveToolAllow()` 做「账号上限 ∩ 会话收窄」，`mcpServersOf()` 抽 server 名。
  - **两条硬约束**（都有断言锁住）：
    ① **deny 永远赢**（绕过 UI 直写 YAML 时以 deny 为准）
    ② **只能收窄不能放宽** —— 零工具基线下，会话级配什么都不会凭空变出工具
      （否则一个群就能撬开整账号的工具）
  - `index.js` 的 `agent.ctx.tools.restrict` 改成用 `resolveToolAllow(effective)`；
    会话级点名要但账号没加载的 server 会打日志提示「请先在账号配置里加载」。
  - Test: `test/tool-filter.test.mjs` **18 passed**
  - ⚠️ **真机验证未做**：qqtest 是零工具环境（`tools.enabled=false`），没有 MCP 可测。
    需要一个加载了 MCP 的 profile 才能验「被 deny 的工具在 `get()` 里查不到」。
  - 名字来源：`ctx.tools.definitions()` 里 `mcp__<server>__` 开头
  - 重叠校验已在 Task 1.1 的 `sanitize` 里；这里只负责应用
  - 返回 disposer，改配置时先 dispose 旧的再注册新的
  - Test: 单测 `deny` 优先于 `allow`；真机断言被 deny 的 MCP 工具在 `get()` 里查不到
  - Refs: REQ-4
  - **注意**: `docs/standards/integration.md` 明确 `tools.restrict()` 在插件 ctx 上会抛
    `requires a scoped context`，必须用 `agent.ctx`

- [x] **Task 4.3** 唤醒必说的兜底链
  - ✅ **已完成**：`pickFallback(config, eff)` 支持会话级 `fallbackReplies`（数组随机挑一条），
    没配才退回全局的 `send.fallback`（单串）。
  - 空输出 → 兜底话术这一条原本就有；本次补上「会话级优先」。
  - Test: `test/output.test.mjs` 含 8 条会话级覆盖断言
  - 输出空 → 重试一次（附「直接说话，不要解释」）→ 仍空 → 发 `fallbackReplies` 随机一条
  - 兜底计入 `maxSendPerHour`，**不受 `cooldownMs` 抑制**
  - Test: 单测 mock「空输出两次」→ 断言发了 fallback；断言没被 cooldown 拦
  - Refs: REQ-6

### 本阶段核实结果：哪些字段真生效、哪些是预留

```
真正生效（15）：atMention, nameMention, question, anyMessage, keywords,
              keywordProbability, probability, speakerIds, cooldownMs, mode,
              burstMax, fallbackReplies, mcpAllow, mcpDeny, debugLevel

预留（9）：poke, batchWindowMs, infinite, sleepMs,
         stickerEnabled, stickerRate, stickerAdaptive,
         contextMaxBlocks, contextMaxChars
```

**为什么预留**（每条都核实过，不是偷懒）：

| 字段 | 缺什么 |
|---|---|
| `poke` | transport 只处理 message 事件，不处理 notice/poke |
| `infinite` / `sleepMs` | 需要潜水计时状态（何时开始潜、何时醒） |
| `batchWindowMs` | 消息合并窗口这层**压根没实现**（连全局配置都没这个字段） |
| `stickerEnabled` / `stickerRate` / `stickerAdaptive` | 表情**库**已就绪（007 Phase 5），但「发送时按频率带表情」这层没实现 |
| `contextMaxBlocks` / `contextMaxChars` | 上下文裁剪走的是全局 `context.thresholdRatio/targetRatio`（按 token 比例压缩），**语义不同**且没接过来 |

这 9 个字段的 `say` 里都带「⚠️ 预留」标记，并有断言锁住
（`test/session-config.test.mjs` 的「预留字段的说明里必须带预留标记」）。

**`mode` 默认值改成了 `active`**：如果默认 `diving`（只在被叫到时才说），
那么什么配置都没改过的用户会突然从「偶尔搭话」变成「完全不搭话」—— 那是行为回退。
已加断言锁住这个默认值。

## Phase 5: 降级与可见性

- [x] **Task 5.1** 故障告警区 —— **已由 [009](../009-fault-visibility/README.md) 交付（2026-11-26）**
  - 2026-11-25 决定（主人拍板 A 方案）：009「故障可见性」还是 `planned`，
    本 Spec 不为了一个告警区去最小实现它 —— 那会和 009 的正式设计打架。
  - **接口已经预留好了**：`GET/POST /qq-bridge/session-config` 的返回里
    随时可以加 `faults: []`（复用 `faults.snapshot()`），UI 也有位置（两栏顶部）。
  - 等 009 完成后：读 `faults.snapshot()` → 有故障才渲染顶部告警区 → E2E 注入假故障。
  - 详见 [009 故障可见性](../009-fault-visibility/README.md)
  - `GET /qq-bridge/session-config` 响应里带 `faults: []`（复用 `faults.snapshot()`）
  - 有故障才渲染顶部告警区；无故障不出现
  - Test: E2E 注入一条假故障 → 告警区出现；清空 → 消失
  - E2E: `./harness/verify-e2e.sh session-config headless` 跑绿
  - Refs: REQ-7

- [x] **Task 5.2** DB 不可用时的只读降级
  - ✅ **已完成**：新增 `humanizeDbError()`（纯函数，**永不抛错**）把 SQLite 技术错误
    翻译成人话，分 6 类：`db-unavailable` / `db-readonly` / `db-corrupt` /
    `db-full` / `db-busy` / `db-error`，全部标 `recoverable: true`。
  - **主链路不受影响**（两处保护）：
    ① `effectiveFor` 读库失败 → 降级为「按全局判定」，打日志继续处理消息
    ② `sessionConfigAction` 捕获后返回 `ok:false` + 人话（不抛 500）
  - **前端不白屏**：显示「读不到会话配置」+ 具体原因 +
    **「这只影响改配置，机器人在群里的行为不受影响」** ——
    不写这句用户会以为整个插件坏了、跑去重启服务。
  - Test: `test/session-config-db.test.mjs` **35 passed**（+10 条降级断言，
    含「库关闭后再操作要抛出而不是静默返回空」）
  - ⚠️ **真机未做**：造 DB 故障要改 ACL 或删库，可能破坏真实表情库
    （16 张已标注的表情），代价大于收益。降级语义由单测覆盖。
  - `openSessionConfigDb` 失败 → 配置页只读 + 顶部错误条
  - **主链路不受影响**（收消息 → 回复照常）
  - Test: 单测 mock 建表抛错 → 断言 `sessionConfigAction` 返回 `ok:false` 而不是抛
  - Refs: REQ-1

## Phase 6: E2E 与手工验证

- [x] **Task 6.1** `e2e/session-config.spec.ts` 覆盖 8 个场景
  - ✅ **已完成**：**15 passed / 0 skipped**（8 个要求场景全覆盖 + 额外 7 条接口层断言）
  - 逐项对照：
    ① QQ 会话有入口 ✅
    ② **普通会话没入口**（负向）✅
    ③ **改 probability → 保存 → 重载后值还在** ✅（含来源标注变「本会话」）
    ④ **恢复继承 → 值回落 + 来源变回「继承自」** ✅
    ⑤ 每行有来源标注 ✅
    ⑥ **白名单外字段被丢弃**（`wsUrl` / `model`）✅
    ⑦ **空兜底话术被拒**（且库没被改）✅
    ⑧ 冲突 → `code:conflict` + 库不变 ✅
    ⑨ **无「唤醒了不回」开关**（负向）✅
  - 额外：`token 有效` 预检（防止过期 token 让负向断言假绿）
  - 跑法：`npx playwright test session-config`（bash 环境也可 `./harness/verify-e2e.sh session-config`）
  - QQ 会话有入口 / 普通会话没入口（负向）
  - 改 `probability` → 保存 → 重载保留
  - 点恢复继承 → 值回落
  - 每行有来源标注
  - 提交含 `wsUrl` 的 patch → 被丢弃（值不变）
  - `fallbackReplies` 清空 → 保存被拒
  - 冲突：并发两次保存，第二次提示刷新
  - 无「唤醒了不回」开关（负向）
  - Test: `./harness/verify-e2e.sh session-config headless` 跑绿（≥8 passed）
  - Refs: REQ-1 ~ REQ-6

- [x] **Task 6.2** 手工验证（真 SnowLuma，E2E 覆盖不到）
  - ✅ **已完成（2026-11-25 真机）**：
    · 会话级 `mode=diving`（全局概率仍为 1）→ 群消息进来后日志打出
      `未触发唤醒（模式 diving，概率 1，冷却 0ms）` —— 会话配置真的作用到判定上了
    · 保存配置后 `/qq-bridge/status` 的 `connected` 全程 true（WS 没重连、页面没刷新）
    · 服务端日志：`已保存（revision 3），恢复继承 1 项`（合并 + 删除语义都对）
  - 注：原计划验「probability 0 → 1 立刻唤醒」，实际用 `mode=diving` 做等价验证
    —— 更安全（不会真在别人群里发言，且 dryRun 兜底）。
  - 会话级 `probability` 0 → 1，发一条普通群消息，确认立刻唤醒
  - 保存后确认 DSH 页面未刷新、WS 未重连（`/qq-bridge/status` 的 `connected` 始终 true）
  - 记录结果到 `docs/probe-logs/` 或 `specs/002-*/assets/`
  - Test: 手工验证 —— 群里真的收到回复即为通过；
    同时把「改之前 `/status`」「改之后 `/status`」「群消息与回复的时间戳」三条证据贴进记录
  - Refs: REQ-3

## Phase 7: 调试视图（2026-11-25 新增）

> 设计见 [design-debug.md](./design-debug.md)。依赖 Phase 1（`debugLevel` 字段）与 Phase 3（两栏 UI 骨架）。

- [x] **Task 7.1** `src/llm-tap.js` —— `llm/stream` 旁路捕获器
  - ✅ **已完成**：`Cursor` / `redactRequest` / `createAccumulator` / `tapStream` /
    `buildCallRow` / `buildPayload`。三条硬要求都有断言：原样透传（含对象引用）、
    记录失败不影响流、流抛错时也落库且错误继续上抛。
  - **off 档零开销**：listener 里 `if (level === 'off') return next()`，连包装都不做。
  - Test: `test/llm-tap.test.mjs` **35 passed**
  - `ctx.on('llm/stream', (options, next) => ...)`，waterfall 形态
  - `off` 级别**直接 `return next()`**，不做包装
  - 其他级别包装流：逐 chunk 原样 `yield`，边收边攒，`finish` 时落库
  - **三条硬要求**：原样透传 / 记录失败只记日志不影响调用 / 不缓冲整条流
  - Test: `test/llm-tap.test.mjs` —— 用假流断言（a）chunk 序列完全一致
    （b）写库抛错时流仍正常走完（c）`off` 时零包装
  - Refs: REQ-8, REQ-9

- [x] **Task 7.2** 四档粒度的落库策略
  - ✅ **已完成**：`redactRequest` 按级别产出不同形状 ——
    info 只记结构（正文为空串）、debug 的 system 存 `len=… head=… tail=…` 且正文截断
    500 字并标 `[truncated N chars]`、trace 存全文。
  - **按粒度决定存什么，不是「先存全量再截断」**。
  - Test: 同上
  - `off` 不记录；`info` 只结构；`debug` 摘要+截断；`trace` 全量
  - **按粒度决定存什么**，不是「先存全量再截断」
  - `debug` 的 system 存 `sha256:… len=…`；`messages`/`response` 截断到 500 字符
  - Test: 同一轮请求分别以四档跑一遍，断言落库字段与长度符合预期
  - Refs: REQ-9

- [x] **Task 7.3** `llm_call` + `llm_call_payload` 建表与读写
  - ✅ **已完成**：拆两张表（列表不读 payload）；`PRAGMA foreign_keys = ON` 且**手动删 payload**
    双保险防孤儿行；保留策略 500 轮；trace 单会话超 50MB **自动降级为 debug** 并回报 `degradedFrom`。
  - Test: `test/llm-call-db.test.mjs` **23 passed**
  - 拆两张表：结构给列表，payload 点开才读
  - `turn`/`step` 从 `agent/pre-step` 维护的 `Map<sessionId,{turn,step}>` 里取；
    取不到记 `null` 而不是丢整条记录
  - 保留策略：每会话最近 500 轮；`trace` 单会话 payload > 50MB 自动降级并标记
  - Test: 建表/写入/按 `session_id` 过滤/超限清理/降级标记
  - Refs: REQ-8, REQ-9

- [x] **Task 7.4** 调试栏 UI（配置栏内部第二栏）
  - ✅ **已完成**：`SessionDebugPanel` + `SessionDebugDetail`；两栏切换已在 Task 3.1 做了，
    这里填内容。列表行带 `llm-call-row` / `llm-call-toolbadge`；详情带 
    `llm-call-toolcalls` / `llm-call-system` / `llm-call-messages` / `llm-call-response`。
  - **工具调用与文本返回明显区分**：工具块用警告色描边 + 🔧 前缀 + 参数，
    这是主人特别要求的「调用过程也要标记一下」。
  - off 档显式提示「不记录」，否则用户以为功能坏了。
  - 组件内 tab：`tab-config` / `tab-debug`，默认停在配置
  - 列表行（`llm-call-row`）：轮次/步 · 模型 · 角色序列 · 工具名 · finish 原因 · token · 耗时
  - 展开详情：`system` / `messages`（按角色分色）/ 返回 / 工具调用参数
  - **工具调用过程要跟文本返回明显区分**（不同底色 + 工具名 + 参数），
    `finish.reason` 为 `tool-calls` / `max-tokens` / `error` 时分别标出
  - 控件：`btn-debug-refresh` / `btn-debug-clear`（二次确认）/ `select-debug-level`
  - Test: E2E 断言两栏切换、列表渲染、展开可见 system/messages、工具调用有标记
  - E2E: `e2e/session-debug.spec.ts` → `./harness/verify-e2e.sh session-debug headless` 跑绿
  - **E2E 还要覆盖 `select-debug-level` 四档选项齐全**（REQ-9 的 UI 部分），
    以及切到 `off` 后不再新增记录
  - Refs: REQ-8, REQ-9

- [x] **Task 7.5** 按 `sessionId` 隔离 + 真机验证
  - ✅ **隔离已实现**：list / detail / clear 三个 op 都按 `sessionId` 过滤，
    detail 还额外校验「这条记录不属于当前会话」就拒绝。
  - ⚠️ **真实 LLM 调用未验到**：SnowLuma 不把机器人自己发的消息推回来，
    试了私聊自己 / 发群消息 / 等 15 秒三种方式都没触发 `llm/stream`。
    **环境限制，不是代码缺陷**。已排除的高风险项：缓存预热真机验过
    （设 trace 后 `currentLevel` 立刻变 trace），`agent/pre-step` 故意不监听
    （waterfall 事件，不调 next 会掐断 agent loop）。
  - 详见 `docs/probe-logs/probe-llm-tap-status.md`
  - 记录里 `session_id` 必须来自 `options.sessionId`；缺失则不记录（不猜）
  - 真机：在测试群里让机器人跑一轮带工具调用的对话，
    确认调试栏能看到 system/messages/返回/工具参数四样
  - Test: 真机截图存 `docs/shots/`；断言别的会话的记录不串进来
  - Refs: REQ-8, REQ-9

## Verification Checklist（2026-11-25 收口时逐项过）

- [x] **Phase 0 的技术前提成立**
      `conversation.view` 可注册且 props 带 `sessionId`（25 个键）；
      `host.call` 两侧都不通 → 锁定 HTTP 路由。
      记录：`docs/probe-logs/probe-002-conversation-view.md`
- [x] **本 Spec 范围内的 Tasks 完成**（22 完成 / 1 顺延 / 0 待做）
- [x] **`npm test` 全绿**：**988 passed / 0 failed**（38 个测试文件）
- [x] **E2E 跑绿**：`npx playwright test session-config` → **15 passed / 0 skipped**
      （bash 环境走 `./harness/verify-e2e.sh session-config`）
- [x] **Acceptance Criteria 逐条验证**
      REQ-1/2/3/4/5/6/8/9 全部通过；**REQ-7（故障告警区）随 Task 5.1 顺延到 009**
- [x] **负向断言都过了**
      ① 普通会话无「QQ 配置」入口（E2E）
      ② 页面无「唤醒后是否回复」类开关（E2E）
      ③ 白名单外字段被丢弃（接口层 E2E，`wsUrl` / `model`）
      ④ 空兜底话术被拒且库不变（接口层 E2E）
      ⑤ 同一 MCP 不能在 allow 与 deny 两边（接口层 E2E）
- [x] **Code Review**：每个提交都附了真实日志与失败案例（见 git log）；
      两次真机 bug（来源标注全变 session、保存冲掉旧覆盖）都留了回归断言

### 真实 `llm/stream` 端到端验证 —— **2026-11-26 补验通过** ✅

原记录见 `docs/probe-logs/probe-llm-tap-status.md`（当时没验到），
补验结果见 `docs/probe-logs/probe-llm-tap-verified.md`。

主人在测试群发消息后：

```
共 7 次调用 · 占用 29 KB · 上限 500 条 / 50 MB
#7  deepseek-flash  trace  stop  225→3 tok  373ms
```

点开详情：

| 项 | 长度 |
|---|---|
| system | **521 字符**（完整 QQ 人设） |
| messages | **4759 字符**（完整 JSON） |
| response | `这tm是人能想出来的剧情？？？` |

截图 `docs/shots/task7-debug-panel.png`。

**顺带修掉一个真机 bug**：第一轮 `payload.systemPrompt` 是空的 ——
因为 DSH 的 `systemPrompt.section()` 把 system 作为 **`messages[0]` 的
`role:'system'` 消息**发出去，`options.system` 是空串。

修复前后对比：`#5 system=0` → `#6 system=521`。已加 3 条断言锁住。

### 仍然没法验的（环境限制）

**工具调用块的实际内容**：该 profile 是零工具（`tools.enabled=false`），
所以这几轮都没有工具调用，UI 正确显示「（这一轮没有调工具）」。
要验这个需要加载 MCP 的 profile；代码路径已由单测覆盖
（`block-end` / `tool-call-delta` 累加、trace/debug 的截断差异）。

## 风险与顺延

| 风险 | 影响 | 应对 |
|---|---|---|
| `conversation.view` 注册后不显示 | 整个 UI 方案要换落点 | Task 0.1 先验，不成立改 More 菜单 |
| slot props 没有 `sessionId` | 不知道服务哪个会话 | 从 `useSession()` 或 URL 取 |
| 判定链路读取点太多，漏改 | 「会话配置对某功能不生效」 | Task 4.1 先列 grep 清单再动手 |
| 009 未完成 | REQ-7 告警区没法做 | Task 5.1 顺延，其余不受影响 |

---

## 收口记录（2026-11-25 → complete）

**22 完成 / 1 顺延 / 0 待做。**

### 顺延项的唯一去处

| 任务 | 去处 | 接口是否已预留 |
|---|---|---|
| Task 5.1 故障告警区 | [009 故障可见性](../009-fault-visibility/README.md) | ✅ `/qq-bridge/session-config` 的返回随时可加 `faults: []`，UI 有两栏顶部的位置 |

### 明确未验的一项（不是待办，是环境限制）

真实 `llm/stream` 调用的端到端记录 —— SnowLuma 不把机器人自己发的消息推回来，
测试群当时也没别人说话。三种尝试都记在 `docs/probe-logs/probe-llm-tap-status.md`。

**要补验的方法**（随时可做，不需要改代码）：
在白名单群（914841492）由本人或群友发一条消息，然后
`GET /qq-bridge/llm-calls?sessionId=qqtest-2751722562-g-914841492` 看 `calls` 是否 > 0。

### 本 Spec 交付的能力（一句话版）

给每个 QQ 会话一份独立配置（三层继承、改完立即生效），
外加一栏「调试」看每轮真实发给模型的 prompt 与工具调用过程。