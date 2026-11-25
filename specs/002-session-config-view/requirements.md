# Derived Requirements: 002 会话级配置视图

> Related: [design.md](./design.md) · 工作流：Design-First（从设计反推需求）
> Parent: [001 dsh-qq-bridge](../001-dsh-qq-bridge-plugin/README.md)

## 0. 项目文档摘要（`docs/` 全量扫描）

2026-11-25 执行 `Get-ChildItem docs -Recurse -File`（含二进制）后按子目录提炼。

### 0.1 架构与流程

| 文件 | 内容要点 | 本 Spec 使用方式 |
|---|---|---|
| `docs/architecture.md` | 消息链路、判定分层、数据三分 | design.md「Context」直接继承 |
| `docs/dev-guide.md` | 调试方式、profile 隔离 | 开发时用 qqtest profile |
| `docs/sdd_flow.md` | Spec 驱动流程 | 本文件即流程产物 |

### 0.2 数据真相

| 文件 | 内容要点 | 本 Spec 使用方式 |
|---|---|---|
| `docs/db-schema/README.md` | 数据归属三分：DSH / 插件 SQLite / 凭据；**唯一要建表的是插件 SQLite** | REQ-1 的表放插件 SQLite |
| `docs/db-schema/README.md` 的选型实测 | `node:sqlite` 的 `DatabaseSync` 需 `{allowExtension:true}`；FTS5 `trigram` 未编译 | 建表语句与驱动参数 |
| `docs/standards/data.md` | SQLite 约定：时间存 Unix 毫秒、布尔存 0/1、JSON 存 TEXT、迁移用编号脚本 | `session_config` 表字段类型 |
| `docs/standards/data.md` 的「刻意不落盘」 | `state` Map / `pendingMessages` / `workspaces` 不持久化 | 会话级配置**要**落盘（与它们相反，因为要跨重启保留） |

### 0.3 API 契约

| 文件 | 内容要点 | 本 Spec 使用方式 |
|---|---|---|
| `docs/api-contracts/README.md` | 声明「不对外提供业务 API」，只有只读状态路由 | 本 Spec 新增的 `/session-config` 仍属**内部**路由，不写进对外契约 |
| `docs/api-contracts/qq-bridge-status.md` | `/qq-bridge/health` · `/status` 完整响应体 | E2E 断言连接状态时参考 |

### 0.4 适用规范

| 文件 | 关键约束 | 影响任务 |
|---|---|---|
| `docs/standards/coding.md` | 无 lint / 无 TS；中文注释；**故障不上公屏** | 全部代码任务 |
| `docs/standards/integration.md` | `volatile` 必须 `unwrap()` 且不能嵌套；服务就绪用 `ctx.inject`；`tools.restrict` 只能在 `agent.ctx` 上 | Task 2.1 / 4.2 |
| `docs/standards/integration.md` 的工具控制 | `tools.restrict()` 在插件 ctx 上会抛 `requires a scoped context` | Task 4.2 必须在 `agent.ctx` 调 |
| `docs/standards/operations.md` | 故障五级 + 排查五步；降级不能让主链路挂掉 | 降级表 |

### 0.5 实测记录（probe-logs）

| 文件 | 内容要点 | 本 Spec 使用方式 |
|---|---|---|
| `docs/probe-logs/probe-empty.log` | 空会话 / 系统提示注入时序 | 判断「非 QQ 会话」的时机参考 |
| `docs/probe-tools.md` | 宿主工具数量实测（全局 212 / QQ 会话 205） | Task 4.2 校验 MCP 名字来源 |

### 0.6 参考资料与素材

| 文件 | 内容要点 | 本 Spec 使用方式 |
|---|---|---|
| `docs/references/README.md` | 外部依赖清单（SnowLuma / OneBot v11 / DSH 源码 / 旧 qq-bridge）+ 关键片段摘录 | 查 DSH service 契约时的索引 |
| `docs/references/README.md` 的「assistant 不能 replace」 | `assistant/message` 的 `sourceEventSeqs` 类型是 `never` | 调试视图**只读**，不要去改写会话记录 |
| `docs/references/README.md` 的「replace 副本只给模型看」 | append-origin 事件是持久源，replacement 只给模型 | 理解 `messages` 与「界面上看到的」可能不同 |
| `docs/sticker-review/manifest.json` | 16 条真实表情（含字段 `n/i/desc/localNote/ok/file/bytes/ct`） | 无关（属 007 表情系统），**但**是「真实数据样例」的参照写法 |
| `docs/sticker-review/*.gif,*.png` | 16 张表情原图 + 标注网格 | 无关（属 007） |
| `docs/sticker-review/make_grid.py` · `make_verdict.py` | 生成对照网格的脚本 | 无关（属 007） |
| `docs/sticker-scene-labels.md` | 表情场景标注方法 | 无关（属 007） |
| `docs/shots/sticker-multi-account*.png` | 007 的多账号表情面板截图 | **UI 截图落盘位置的先例** —— 本 Spec 的调试栏截图也放 `docs/shots/` |
| `docs/cache-analysis.md` / `latency-analysis.md` / `context-ceiling.md` | 性能与上下文分析 | `contextMaxBlocks` / `contextMaxChars` 默认值依据；调试栏要显示 token 与耗时的动因 |

### 0.7 本 Spec 产出的素材（计划）

| 路径 | 内容 |
|---|---|
| `docs/shots/session-config-*.png` | 配置栏截图（深浅主题各一张） |
| `docs/shots/session-debug-*.png` | 调试栏截图（含工具调用标记） |
| `docs/probe-logs/probe-llm-stream.log` | `llm/stream` 探针原始输出（Phase 0 / Task 7.1） |

---

## Derived Requirements

### REQ-1: QQ 会话出现「QQ 配置」视图

**User Story**: As a 主人, I want 在 QQ 会话里点开一个「QQ 配置」视图, so that 不用离开会话就能调这个群的行为。

**Acceptance Criteria**:
1. GIVEN 一个 QQ 会话（session id 以 `qqb-` 或 `qqtest-` 开头）WHEN 打开 THEN 视图切换区 SHALL 在「轨迹」之后出现「QQ 配置」入口
2. GIVEN 该入口 WHEN 点击 THEN 主区域 SHALL 渲染会话配置表单，且只显示一个视图（不是并排）
3. GIVEN 一个普通（非 QQ）会话 WHEN 打开 THEN SHALL NOT 出现该入口
4. GIVEN 配置库不可用 WHEN 打开该视图 THEN SHALL 显示只读错误提示，SHALL NOT 白屏

**Priority**: P0 · **依赖**: 无（可与 007 并行）

**交互控件清单**：

| 控件 | data-testid | 触发行为 | 副作用（可观察） |
|---|---|---|---|
| 视图入口 | `view-qq-config`（由 slot 的 id 生成） | 切换到配置视图 | 主区域内容变化 |
| 保存 | `btn-session-save` | POST `op:'save'` | 行内出现「已保存」；下一条消息按新值判定 |
| 恢复继承 | `btn-session-reset` | POST `op:'reset'` | 所有行回落到继承值并标注「继承自…」 |
| 单字段恢复 | `btn-inherit-<field>` | 从 patch 里删该 key | 该行标注变为「继承自账号/全局」 |
| 关键词添加 | `input-session-keywords` | 回车生成 chip | chips 多一个 |
| 关键词删除 | `chip-keyword-remove` | 移除该 chip | chips 少一个 |
| 概率滑块 | `slider-probability` | 拖动 | 行内百分比实时变化 |
| 开关类 | `sw-<field>` | 切换 | `aria-checked` 变化 |

### REQ-2: 三层继承与来源可见

**User Story**: As a 主人, I want 每项配置都告诉我「这个值从哪来」, so that 我改之前知道自己在覆盖什么。

**Acceptance Criteria**:
1. GIVEN 三层都配了值 WHEN 读取 THEN 系统 SHALL 按 `会话 > 账号 > 全局` 逐字段取值
2. GIVEN 某字段只有全局配了 WHEN 打开表单 THEN 该行 SHALL 显示全局值并标注「继承自全局」
3. GIVEN 某字段会话级配了 WHEN 打开表单 THEN 该行 SHALL 标注「本会话」并显示「恢复继承」按钮
4. GIVEN 点「恢复继承值」WHEN 完成 THEN 该会话的覆盖 SHALL 全部清除，所有行回落并重新标注来源
5. GIVEN 某字段未被会话覆盖 WHEN 全局值改变 THEN 该会话的生效值 SHALL 跟着变（不被快照住）

**Priority**: P0

### REQ-3: 修改立即生效

**User Story**: As a 主人, I want 改完不用重启就生效, so that 调群氛围不用中断服务。

**Acceptance Criteria**:
1. GIVEN 会话级 `probability` 从 0 改成 1 WHEN 保存 THEN 该会话的生效值 SHALL 立即为 1
2. GIVEN 上述修改 WHEN 下一条普通群消息到达 THEN 判定链路 SHALL 按新值判定（唤醒）
3. GIVEN 保存成功 WHEN 观察 THEN DSH 进程、WS 连接、session SHALL 均未重建
4. GIVEN 判定链路的任一读取点 WHEN 取值 THEN SHALL 走 `effective(sessionId)`，SHALL NOT 直接读全局 `config`

**Priority**: P0

### REQ-4: 只读边界与写入白名单

**User Story**: As a 主人, I want 会话配置只能改该改的东西, so that 手滑不会把连接参数搞坏。

**Acceptance Criteria**:
1. GIVEN 提交的 patch 含白名单外字段（如 `wsUrl` / `llm.model`）WHEN 保存 THEN 系统 SHALL 丢弃这些字段并保留其余
2. GIVEN `sessionId` 不以 `qqb-` / `qqtest-` 开头 WHEN 请求 THEN 系统 SHALL 拒绝并返回人话错误
3. GIVEN `fallbackReplies` 提交空数组 WHEN 保存 THEN 系统 SHALL 拒绝（否则会绕过「唤醒必说」）
4. GIVEN 同一 MCP 同时出现在 `mcpAllow` 与 `mcpDeny` WHEN 保存 THEN 系统 SHALL 拒绝并指出是哪个

**Priority**: P0

### REQ-5: 并发与版本

**User Story**: As a 主人, I want 别处改过时不要静默覆盖, so that 我的修改不丢。

**Acceptance Criteria**:
1. GIVEN 提交的 `revision` 与库中不一致 WHEN 保存 THEN 系统 SHALL 返回 `code:'conflict'` 且不改库
2. GIVEN 库中 `schema_version` 比代码当前版本新 WHEN 打开 THEN 系统 SHALL 只读展示并提示「版本较新，请谨慎修改」
3. GIVEN 库中 json 缺字段或类型不符 WHEN 读取 THEN 系统 SHALL 按默认值补齐（类型不符时记日志），且 SHALL NOT 回写库

**Priority**: P0

### REQ-6: 唤醒必说（不做「醒了不回」的开关）

**User Story**: As a 主人, I want 机器人被叫到就一定说点什么, so that 不会出现「@ 了没反应」。

**Acceptance Criteria**:
1. GIVEN 会话配置表单 WHEN 渲染 THEN SHALL NOT 存在任何「唤醒后是否回复」类开关
2. GIVEN 判定命中且 LLM 输出为空 WHEN 本轮结束 THEN 系统 SHALL 发送 `fallbackReplies` 中的一条
3. GIVEN `fallbackReplies` WHEN 保存 THEN SHALL NOT 允许为空数组（schema 校验拦截）

**Priority**: P0

### REQ-7: 静默降级在会话内可见

**User Story**: As a 主人, I want 记忆服务挂了能在会话里看到, so that 不用猜为什么机器人变笨了。

**Acceptance Criteria**:
1. GIVEN 存在静默降级故障 WHEN 打开该视图 THEN 顶部 SHALL 出现告警区，写明故障名与影响
2. GIVEN 无故障 WHEN 打开 THEN SHALL NOT 出现告警区
3. GIVEN 故障存在 WHEN 群友看群聊 THEN SHALL NOT 看到任何故障信息（只能主人看到）

**Priority**: P1 · **依赖**: [009 故障可见性](../009-fault-visibility/README.md)

### REQ-8: 调试视图（每轮真实 prompt 与返回）

**User Story**: As a 主人, I want 看到每轮到底给模型喂了什么、它吐了什么、调了哪些工具, so that 机器人答得怪时我能定位是提示词问题还是模型问题。

> 2026-11-25 新增。设计见 [design-debug.md](./design-debug.md)。

**Acceptance Criteria**:
1. GIVEN 一个 QQ 会话 WHEN 打开「QQ 配置」THEN SHALL 有「配置」与「调试」两栏，默认停在「配置」
2. GIVEN 调试栏 WHEN 有记录 THEN SHALL 按时间倒序列出每轮，每行显示轮次/步、模型、角色序列、工具名、finish 原因、token 数、耗时
3. GIVEN 点击某一行 WHEN 展开 THEN SHALL 显示该轮**真实**的 `system` / `messages`（按角色分色）/ 模型返回 / 工具调用参数
4. GIVEN 某轮发生了工具调用 WHEN 看该行 THEN SHALL 用明显标记区分「模型返回文本」与「工具调用过程」，并显示工具名与参数
5. GIVEN `finish.reason` 是 `tool-calls` / `max-tokens` / `error` WHEN 看该行 THEN SHALL 分别标出（不是一律显示「完成」）
6. GIVEN 记录来自别的会话 WHEN 看列表 THEN SHALL NOT 混入（按 `sessionId` 过滤）

**Priority**: P1 · **依赖**: 无

**交互控件清单**：

| 控件 | data-testid | 触发行为 | 副作用（可观察） |
|---|---|---|---|
| 栏切换·配置 | `tab-config` | 切到配置栏 | 表单出现，调试列表消失 |
| 栏切换·调试 | `tab-debug` | 切到调试栏 | 列表出现 |
| 记录行 | `llm-call-row` | 展开/收起 | 详情区出现，含 system/messages/返回 |
| 刷新 | `btn-debug-refresh` | 重新拉列表 | 列表更新 |
| 清空本会话记录 | `btn-debug-clear` | 删除该会话全部记录 | 列表变空（需二次确认） |
| 级别选择 | `select-debug-level` | 改 `debugLevel` | 影响后续轮次是否落库 |

### REQ-9: 调试级别四档（会话级，落库按粒度）

**User Story**: As a 主人, I want 按需选择记录多细, so that 平时不占地方、排查时能拿到全文。

**Acceptance Criteria**:
1. GIVEN 会话配置表单 WHEN 渲染 THEN SHALL 有 `debugLevel` 选择，取值 `off` / `info` / `debug` / `trace`，默认 `off`
2. GIVEN `off` WHEN 发生 LLM 调用 THEN SHALL NOT 记录任何行，且 SHALL NOT 对流做包装（零开销）
3. GIVEN `info` WHEN 记录 THEN SHALL 只有结构（角色序列/工具名/finish 原因/token），SHALL NOT 含任何原文
4. GIVEN `debug` WHEN 记录 THEN SHALL 含摘要：`system` 存哈希+长度，`messages` 与返回截断到 500 字符
5. GIVEN `trace` WHEN 记录 THEN SHALL 含 `system` 全文、`messages` 全文、返回全文、工具参数全文
6. GIVEN 任意级别 WHEN 写库失败 THEN SHALL 只记日志，SHALL NOT 影响该轮 LLM 调用
7. GIVEN `trace` 且单会话累计 payload 超 50MB WHEN 记录 THEN SHALL 自动降到 `debug` 并在调试栏顶部提示

**Priority**: P1

## Non-Functional Requirements

- WHEN 打开配置视图 THEN 首屏 SHALL 在 500ms 内完成渲染（本地 SQLite 读取，不联网）
- WHEN 判定链路每次取值 THEN SHALL NOT 产生额外 SQL（会话配置读一次后驻留内存，写库时刷新）
- WHEN DB 不可用 THEN 主链路（收消息 → 回复）SHALL 继续工作，仅配置页降级
- WHEN 同一 session 并发保存 THEN 后到的 SHALL 得到 `conflict` 而不是覆盖

## Success Criteria

- [ ] 所有 Acceptance Criteria 通过（REQ-1 ~ REQ-9）
- [ ] `npm test` 全绿（含 `test/session-config.test.mjs`、`test/llm-tap.test.mjs`）
- [ ] `./harness/verify-e2e.sh session-config headless` 跑绿
- [ ] `./harness/verify-e2e.sh session-debug headless` 跑绿
- [ ] 非 QQ 会话里确认没有「QQ 配置」入口（负向断言）
- [ ] 真机：改会话 probability 后下一条群消息立刻唤醒
- [ ] 真机：调试栏能看到一轮带工具调用的 system/messages/返回/工具参数
