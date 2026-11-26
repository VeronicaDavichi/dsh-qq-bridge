# Derived Requirements: 012 群聊气氛快照

> Related: [design.md](./design.md) · 工作流：Design-First（从设计反推需求）
> Parent: [001 dsh-qq-bridge](../001-dsh-qq-bridge-plugin/README.md)

## 0. 项目文档摘要（`docs/` 全量扫描）

2026-11-26 执行 `Get-ChildItem docs -Recurse -File` 后按子目录提炼。

### 0.1 架构与流程

| 文件 | 内容要点 | 本 Spec 使用方式 |
|---|---|---|
| `docs/architecture.md` | 消息链路、判定分层、数据三分 | 本 Spec 挂在「唤醒后 / runTurn 前」，不改判定 |
| `docs/dev-guide.md` | 调试方式、profile 隔离（**只在 qqtest 装插件**） | 真机验证只用 qqtest |
| `docs/sdd_flow.md` | Spec 驱动流程 | 本文件即流程产物 |

### 0.2 数据真相

| 文件 | 内容要点 | 本 Spec 使用方式 |
|---|---|---|
| `docs/db-schema/README.md` | 数据归属三分；唯一要建表的是插件 SQLite | **本 Spec 不建表**（回顾是内存态） |
| `docs/standards/data.md` | 时间存 Unix 毫秒；刻意不落盘的内存态 | `lastActivityAt` / `since` 一律毫秒；不落盘 |

### 0.3 API 契约

| 文件 | 内容要点 | 本 Spec 使用方式 |
|---|---|---|
| `docs/api-contracts/README.md` | 内部路由清单（现 9 条），不对外提供业务 API | 新增 `/qq-bridge/recap` 属内部只读诊断 |
| `docs/api-contracts/qq-bridge-status.md` | `/status` 字段契约 | **不改动**它 |

### 0.4 规范

| 文件 | 内容要点 | 本 Spec 使用方式 |
|---|---|---|
| `docs/standards/coding.md` | 写分号、中文注释、`node --check` 当语法门 | 全部新增代码遵守 |
| `docs/standards/integration.md` | 接口返回风格（`ok` 开头） | `/recap` 返回体风格 |
| `docs/standards/operations.md` | 日志可读性（**一个分支一句日志**） | 6 种跳过原因各一句，带具体值 |
| `docs/standards/browser-automation.md` | 截图/视口纪律 | E2E 与截图 |

### 0.5 参考与留档

| 文件 | 内容要点 | 本 Spec 使用方式 |
|---|---|---|
| `docs/references/README.md` | 外部参考 | 无直接引用 |
| `docs/probe-logs/` | 001/002/009 真机探针记录 | 复用探针写法 |
| `docs/shots/` | 历史截图 | 本 Spec 产出存这里 |
| `docs/sticker-review/` | 表情人工复核（21 个） | 无关 |

### 0.6 上游 Spec 的既有约束（本 Spec 必须遵守）

| 来源 | 约束 | 影响 |
|---|---|---|
| `002` | 会话级配置三层继承 + schema 驱动表单 | 新字段加到 schema 即自动出现在 UI，不改前端 |
| `002` REQ-6 | **唤醒必说** | 背景注入不能影响「必说」这条 |
| `008` | 故障静默降级、不向群里报错 | 回顾失败一律静默 |
| `009` | 故障可见性：不弹窗、不发群 | 回顾状态只进 `/recap` 与 `why` |
| `src/hidden.js` | 首轮无 `system` 头时禁止隐藏层注入 | 首轮跳过注入（不降级到可见层） |

---

## Overview

机器人**睡了一觉刚醒**时，先用一次极便宜的小调用把「刚才群里什么气氛、在聊什么」总结成两三行，
塞进这一轮的隐藏层上下文，让它接话像"人一直在场"。

设计要点（详见 [design.md](./design.md)）：历史来自 **QQ 历史消息 API**，
总结走**无人设极小提示词 + 小 `maxTokens`**，结果**只进隐藏层**，任何一步失败都静默跳过。

## Derived Requirements

### REQ-1: 休眠判定

**User Story**: 作为主人，我希望「睡了一觉」这个状态能被准确识别，这样背景回顾只在真正冷场后才发生，不会每轮都触发。

**Acceptance Criteria**:

1. GIVEN 某群会话距上次活动已 `X` 分钟 WHEN 新消息触发唤醒 THEN system SHALL 在 `X >= recapSleepMinutes` 时判定为「休眠后首次唤醒」。
2. GIVEN 距上次活动不足 `recapSleepMinutes` WHEN 唤醒 THEN system SHALL 判定为「非休眠」，**不触发**任何回顾逻辑。
3. GIVEN 进程刚启动 WHEN 该群第一条消息触发唤醒 THEN system SHALL 判定为「休眠后首次唤醒」（内存态归零即视为睡过）。
4. GIVEN `recapEnabled = false` WHEN 任何唤醒 THEN system SHALL 完全不回顾（零 HTTP、零 LLM 调用）。
5. GIVEN 机器人整晚醒着但一直没说话（判定走过、只是没发言） WHEN 唤醒 THEN system SHALL **仍按「最后一次活动」算**，不得因为「没发言」而误判成休眠。

**Priority**: P0

### REQ-2: 向上扒取历史（条数与时间双上限）

**User Story**: 作为主人，我希望回顾看到的是「刚才那一段」，而不是一万条历史，也不希望它去翻昨天的事。

**Acceptance Criteria**:

1. GIVEN 判定为休眠后唤醒 WHEN 取历史 THEN system SHALL 调用 QQ 历史消息 API 拉取**群聊**消息（私聊不拉）。
2. GIVEN 拉到 `N` 条 WHEN 裁剪 THEN system SHALL 先丢弃早于 `recapMaxAgeMinutes` 的，再只保留最近 `recapMaxCount` 条。
3. GIVEN 配置被写成超过上限的值 WHEN 生效 THEN system SHALL 夹紧到合法范围（条数 5–200、时间 10–360 分钟），**不报错**。
4. GIVEN 裁剪后不足 2 条 WHEN 继续 THEN system SHALL 跳过回顾（没必要总结）。
5. GIVEN 历史 API 失败或超时 WHEN 继续 THEN system SHALL 跳过回顾，并记一条带原因的日志，**不阻塞本轮回复**。

**Priority**: P0

### REQ-3: 极小提示词的小调用总结

**User Story**: 作为主人，我希望这个总结足够便宜（无人设、小输出），这样开着也不心疼 token。

**Acceptance Criteria**:

1. GIVEN 有可用的历史 WHEN 调用模型 THEN system SHALL 使用**不含任何人设**的极短 system（只描述输出格式）。
2. GIVEN 调用参数 WHEN 构造 THEN system SHALL 使用 `maxTokens = recapMaxTokens`（默认 200，范围 60–400）与**超时上限**（默认 3000ms）。
3. GIVEN 模型返回 `气氛: … / 话题: …` WHEN 解析 THEN system SHALL 解析出 `mood` 与 `topics`。
4. GIVEN 模型返回格式不符 WHEN 解析 THEN system SHALL 判定为失败并跳过（日志带原始输出前 80 字）。
5. GIVEN 调用超时或报错 WHEN 继续 THEN system SHALL 跳过回顾，**不重试、不阻塞**。

**Priority**: P0

### REQ-4: 注入到隐藏层（群友零感知）

**User Story**: 作为主人，我希望这段背景只有模型能看到，群友完全无感。

**Acceptance Criteria**:

1. GIVEN 总结成功且 session 已有 `system` 头 WHEN 注入 THEN system SHALL 通过隐藏层注入，内容形如「气氛 / 话题 + 一句『不要提起这段背景』」。
2. GIVEN 注入内容 WHEN 检查发送路径 THEN system SHALL **绝不**把它交给 `transport.sendText`（群里不出现任何回顾文本）。
3. GIVEN session **无** `system` 头（首轮） WHEN 注入 THEN system SHALL 跳过注入（不降级到可见层），并记日志。
4. GIVEN 注入成功 WHEN 本轮生成回复 THEN system SHALL 在上下文里能看到该背景（通过调试视图的 messages 可核对）。

**Priority**: P0

### REQ-5: 会话级配置（继续用 002 的机制）

**User Story**: 作为主人，我希望按群调「多久算睡醒 / 看多少条 / 往前看多久」，不需要改代码。

**Acceptance Criteria**:

1. GIVEN 打开某 QQ 群的「QQ 配置」 WHEN 查看 THEN system SHALL 出现新的「回顾」分组，含 5 个字段：`recapEnabled` / `recapSleepMinutes` / `recapMaxCount` / `recapMaxAgeMinutes` / `recapMaxTokens`。
2. GIVEN 不改任何配置 WHEN 使用 THEN system SHALL 采用默认值（true / **30** / 50 / 60 / 200）。
3. GIVEN 会话级覆盖 WHEN 保存 THEN system SHALL 下一条消息即生效（不重启）。
4. GIVEN 三层继承 WHEN 未在会话级覆盖 THEN system SHALL 显示来源为「继承自全局」。
5. GIVEN `recapSleepMinutes` 写入 20 或 300 WHEN 保存 THEN system SHALL 夹紧到 30 / 240（按主人给的区间）。

**Priority**: P0

### REQ-6: 可观测性（能回答"这次为什么没注入"）

**User Story**: 作为主人，我希望不用翻几千行日志就能知道「这次到底注入了没有、为什么没注入」。

**Acceptance Criteria**:

1. GIVEN 任意 QQ 会话 WHEN `GET /qq-bridge/recap?sessionId=` THEN system SHALL 返回 `enabled` / `sleepMinutes` / `sleepMs` / `eligible` / `reason` / `willInject` / `last`。
2. GIVEN 未满足条件 WHEN 查询 THEN `reason` SHALL 是**带具体值**的人话（例：`距上次活动仅 3 分钟，未达 30 分钟`）。
3. GIVEN 每种跳过分支 WHEN 发生 THEN system SHALL 各记**一条独立**日志（不把多因塞进一句）。
4. GIVEN 非 QQ 会话 WHEN 查询 THEN system SHALL 返回 `ok:false` 且说明「不是 QQ 会话」。

**Priority**: P1

---

## Non-Functional Requirements

- WHEN 处于「非休眠」常态 THEN 本功能 SHALL 产生**零**额外 HTTP 与**零** LLM 调用。
- WHEN 注入路径任一环节异常 THEN system SHALL 保证主链路（判定 → turn → 发送）行为与今天**完全一致**（最坏结果 = 没有背景）。
- WHEN 历史消息含手机号/链接 THEN 总结提示词 SHALL 要求模型不输出个人隐私信息。
- WHEN 单轮总耗时 THEN 回顾环节 SHALL 不超过 `recapMaxTokens` 对应的超时上限（默认 3000ms），且不计入「唤醒必说」的判定。

## Success Criteria

- [ ] REQ-1 ~ REQ-6 的所有 Acceptance Criteria 有对应证据（测试名或真机日志）
- [ ] 常态零开销：非休眠唤醒无额外调用（单测断言调用次数为 0）
- [ ] 群友零感知：`sendText` 参数中不含任何回顾文本（负向断言）
- [ ] 首轮跳过注入的行为被日志与测试同时覆盖
- [ ] 「回顾」5 个字段在 002 的配置页可见且有来源标注
