---
status: in-progress
created: 2026-11-23
started: 2026-11-26
priority: high
parent: '002'
type: design-first
tags:
- plugin
- ux
- ops
---

# 009 需求：故障可见性（会话名 + 配置页置顶）

> **派生来源**：[README.md](./README.md) 的 Design 章节（本 Spec 是 Design-First）。
> 本文只做「把设计翻译成可二值判定的验收标准」，不新增设计。

## 0. 项目文档摘要（`docs/` 全量扫描）

2026-11-26 执行 `Get-ChildItem docs -Recurse -File` 后按子目录提炼。

### 0.1 架构与流程

| 文件 | 内容要点 | 本 Spec 使用方式 |
|---|---|---|
| `docs/architecture.md` | 消息链路、判定分层、数据三分 | 告警数据只读 `FaultReporter`，不新增数据层 |
| `docs/dev-guide.md` | 调试方式、profile 隔离（**只在 qqtest 装插件**） | 真机验证只用 qqtest |
| `docs/sdd_flow.md` | Spec 驱动流程 | 本文件即流程产物 |

### 0.2 数据真相

| 文件 | 内容要点 | 本 Spec 使用方式 |
|---|---|---|
| `docs/db-schema/README.md` | 数据归属三分；唯一要建表的是插件 SQLite | **本 Spec 不建表**（故障状态是内存态，重启即清，符合 008「不落盘」） |
| `docs/standards/data.md` | 时间存 Unix 毫秒；刻意的内存态不持久化 | `since` 用毫秒；`FaultReporter.states` 不落盘 |

### 0.3 API 契约

| 文件 | 内容要点 | 本 Spec 使用方式 |
|---|---|---|
| `docs/api-contracts/README.md` | 内部路由清单（现 9 条），声明不对外提供业务 API | `/qq-bridge/health` 是**既有**内部路由，本 Spec 只增字段不改语义 |
| `docs/api-contracts/qq-bridge-status.md` | `/status` 的字段契约 | 不改动它 |

### 0.4 规范

| 文件 | 内容要点 | 本 Spec 使用方式 |
|---|---|---|
| `docs/standards/coding.md` | 写分号、中文注释、`node --check` 当语法门 | 全部新增代码遵守 |
| `docs/standards/integration.md` | 接口错误码/返回风格 | `health` 新增字段保持 `ok` 风格 |
| `docs/standards/operations.md` | 日志可读性 | REQ-9 的落点 |
| `docs/standards/browser-automation.md` | 截图/视口纪律、侧栏拖拽把手会吃掉 10px | 真机验证时先收起侧栏 |

### 0.5 参考与留档

| 文件 | 内容要点 | 本 Spec 使用方式 |
|---|---|---|
| `docs/references/README.md` | 外部参考 | 无直接引用 |
| `docs/probe-logs/` | 001/002 的真机探针记录（12 个） | 复用其中的截图纪律与探针写法 |
| `docs/shots/` | 历史截图（14 张） | 本 Spec 产出 `fault-banner-*.png` 存这里 |
| `docs/sticker-review/` | 表情人工复核图（21 个） | 无关 |

**结论**：`docs/` 没有为本 Spec 新增子目录，全部沿用既有 SOT。

---

## REQ-1 会话名 ⚠️ 前缀（多故障类型、按会话聚合）

**背景**：现有实现只对 `llm` 一种故障加前缀（`index.js:671`），其余类型没有落点。

验收标准：

- **AC1** `llm` / `db` / `memory` / `embedding` 任一种故障 down 时，**受影响的那个会话**标题变成 `⚠️ <原标题>`。
- **AC2** 同一个会话同时有 2 种故障，标题**只加一个** `⚠️ `（不叠成 `⚠️⚠️`）。
- **AC3** 该会话的故障全部恢复后，标题**完全回到**原标题（`⚠️ ` 消失，其余字符不变）。
- **AC4** **不串会话**：A 群的 llm 故障不会让 B 群的标题冒出 `⚠️ `。
- **AC5** 连续 10 次故障状态抖动（down/up/down…）在 5 秒内发生，`sessionTitle.rename` **最多调用 2 次**（5s 节流生效）。
- **AC6** `snowluma`（QQ 连接）故障**不参与**标题前缀 —— 那时根本收不到消息，加前缀没有观察者。

## REQ-2 故障到「哪些会话该标」的归属规则

**背景**：`FaultReporter` 是进程级单例，故障本身是全局的；但前缀必须落在具体会话上。

验收标准：

- **AC1** `llm`：报故障时只标**当轮失败的那个会话**；该会话下一次成功回复时清掉。
- **AC2** `db`：只标**读写失败的那个会话**（会话级配置读写、调试记录读写）。
- **AC3** `memory` / `embedding`：**当前没有产生点**（记忆注入属 004，向量检索属 001-5.x）。本 Spec 只提供通用挂载点 `markFault(sessionId, kind)`，并经单测验证多 kind 聚合逻辑；真实挂接在 004 / 001 落地时补。
- **AC4** 归属表以 `Map<sessionId, Set<kind>>` 实现，任一 kind down 即加前缀，**集合清空才算恢复**。

## REQ-3 `/qq-bridge/health` 提供 UI 用的故障数组

验收标准：

- **AC1** 返回体新增 `faults: Array<Fault>`，**只含 `status === 'down'` 的项**（ok 的不出现）。
- **AC2** 每项形如 `{ kind, label, impact, since, detail, severity }`：
  - `label` / `impact` 来自 `faults.js` 的 `KINDS`
  - `since` 是 Unix 毫秒
  - `severity` 是数字，用于排序
- **AC3** 按 `severity` **升序**（数字小的在前）：`db(1) > llm(2) > embedding(3) > memory(4)`。
- **AC4** 全部健康时 `faults: []`（**是空数组，不是缺字段**）。
- **AC5** 既有字段 `states` / `history` / `config` **保持原样**（向后兼容，002 的 E2E 还在用）。

## REQ-4 配置页顶部告警区

验收标准：

- **AC1** 该会话**有故障** → QQ 配置视图顶部出现告警区，位于配置/调试两栏之上。
- **AC2** **没有故障 → 整块 DOM 不存在**（不是渲染空占位、不是 `display:none`）；用 `[data-testid="fault-banner"]` 计数为 0 判定。
- **AC3** 每条告警显示：`<label>（<时长>前）` + 影响（`impact` 原文）+ 详情（`detail`）。
- **AC4** 颜色只用 `--dsw-alias-*` token，不写死颜色值。
- **AC5** 非 QQ 会话 → 不渲染（与 002「标签页不出现」一致）。

## REQ-5 时长实时更新 + 展开历史

验收标准：

- **AC1** 时长文案由 `Date.now() - since` 计算，**每 30 秒刷新一次**（不靠页面刷新）。
- **AC2** 时长小于 60 秒显示「刚刚」或「N 秒前」；小于 1 小时显示「N 分钟前」。
- **AC3** 点「查看详情」展开该故障的 `history` **最近 10 条**；再点收起。

## REQ-6 多条故障折叠

验收标准：

- **AC1** 同时 1~3 条 → 全部平铺显示。
- **AC2** 超过 3 条 → 只显示前 3 条（按严重度），并出现一行「还有 N 条」。
- **AC3** 点「还有 N 条」展开剩余全部。

## REQ-7 群友侧零感知（最重要）

验收标准：

- **AC1** 故障发生时，QQ 群里**不出现任何**错误文本、告警、表情。
- **AC2** 代码层面可验证：`sendText` 的调用参数里不含故障文案（单测断言 `buildOutgoing` / 发送路径不读 `faults`）。
- **AC3** 故障期间机器人要么正常回复、要么不回（由 008 的降级策略决定），**绝不说「我出故障了」**。

## REQ-8 诊断日志可读性（README「补充」章节）

验收标准：

- **AC1** `index.js` 里不存在「括号内用斜杠列举多个原因」的日志行（`grep -n "（.* / .* / .*）"` 只剩注释里的历史引用）。
- **AC2** `/qq-bridge/health` 里带一段「当前为什么没生效」的人话说明（例如表情总开关关闭、库为空、未分类三种原因分开列）。
- **AC3** 每条说明里带**判断依据的具体值**（`enabled=false` / `total=0` / `tagged=0`）。

---

## 依赖与假设

| 项 | 状态 | 影响 |
|---|---|---|
| `FaultReporter.snapshot()` | ✅ 已有（`src/faults.js`） | REQ-3 直接读它 |
| `TitleManager.setWarn()` + 5s 节流 | ✅ 已有（`src/title.js`） | REQ-1 复用 |
| `memory` / `embedding` 故障产生点 | ❌ 不存在（004 / 001-5.x） | REQ-2 AC3 只做挂载点 + 单测 |
| 008 的降级与紧急联络 | ⬜ planned | 本 Spec **不依赖**它；故障上报已存在 |

## 不做什么

- ❌ 不在 QQ 群里提示任何故障
- ❌ 不弹窗、不主动发通知（008 负责）
- ❌ 不改 DSH 会话列表组件（只改标题字符串）
- ❌ 不建表、不落盘（故障状态是内存态）
- ❌ 不做日志分级/日志系统改造
