# Derived Requirements: 006 连接层抽象（保险，不是迁移计划）

> Related: [README.md](./README.md)（**设计在本篇 README 里，已是完整设计稿**）· 工作流：Design-First
> Parent: [001 dsh-qq-bridge](../001-dsh-qq-bridge-plugin/README.md)
> 相关：[008 故障降级](../008-fault-degradation/README.md)（`snowluma` 是它的第一个故障 kind）、
> [005 表情初始化](../005-sticker-init-classify/README.md)（表情链路的底层动作就在本 Spec 的边界上）

## 0. 项目文档摘要（`docs/` 全量扫描，2026-11-30）

| 子目录 | 内容要点 | 本 Spec 使用方式 |
|---|---|---|
| `docs/architecture.md` | 消息链路、判定分层、数据三分、已知硬约束 | 006 是把其中「连接层」从隐式约定变成显式接口 |
| `docs/dev-guide.md` | profile 隔离（**只在 qqtest 装插件**）、「加一个新事件类型」的四步 | **poke 未实现的权威依据**就在这一节的标题里（它被列为「要新增」的事） |
| `docs/sdd_flow.md` | Spec 驱动流程 | 本文件即产物 |
| `docs/db-schema/README.md` | 数据归属三分；唯一要建表的是插件 SQLite | 006 **不建表**（抽象层无状态） |
| `docs/standards/data.md` | 时间存 Unix 毫秒、刻意的内存态不落盘 | `caps` 是启动时读的静态值，不涉及时间 |
| `docs/standards/coding.md` | 写分号、中文注释、`node --check` 当语法门 | 全部新增代码遵守 |
| `docs/standards/integration.md` | 接口 `ok` 开头、错误码约定 | 若 caps 进 `/health`，沿用该风格 |
| `docs/standards/operations.md` | **一个分支一句日志** | 降级日志的落点（REQ-2） |
| `docs/standards/browser-automation.md` | 截图/视口纪律、侧栏拖拽把手吃 10px、DPR 1.1 裁底部 30px | REQ-2 的配置页置灰要 E2E，先看这节 |
| `docs/api-contracts/README.md` | 内部路由清单（现 11 条） | 006 **不新增路由** |
| `docs/references/` `docs/probe-logs/` `docs/shots/` `docs/sticker-review/` | 参考与留档 | 本 Spec 产出的真机截图存 `docs/shots/` |

### 上游约束

| 来源 | 约束 | 影响 |
|---|---|---|
| `001` 机制 3（唤醒） | 支持 poke 唤醒 | **transport 只解析 `post_type === 'message'`**（`src/transport/snowluma.js:186`）⇒ poke 从未实现，这条能力今天是空的 |
| `001` 机制 5（表情） | 发表情包 | 实际走 `sendImage` 发 image 段（OneBot 里收藏表情就是图片），没有独立的 `sendSticker` |
| `002` 会话配置 | 表单 schema 驱动 | caps 置灰**不会**自动出现，得新字段 + 前端分支 |
| `005` 表情初始化 | `fetch_custom_face_detail` 拉收藏表情 | 这是 SnowLuma 私有动作，目前直接泄漏在 `src/sticker-adapter.js` |
| `008` 故障降级 | `snowluma` 故障 kind | 连接状态上报在 `index.js` 的 `transport.onStatus` 回调里 |
| `009` 日志纪律 | 每分支一句、不合并多因 | REQ-2 的降级日志必须一条一个原因 |

---

## ⚠️ 先说清楚：P0 已经交了，P2/P3 按 README 是「等触发」

核实代码后（2026-11-30），README 的 Plan 与实际状态如下：

| README 的 Plan | 实际状态 | 证据 |
|---|---|---|
| P0 定义极简 `Transport` 接口 | ✅ 已交付（隐式接口，无常量文件） | `src/transport/snowluma.js` 的 `SnowLumaTransport`：`connect` / `disconnect` / `onMessage` / `onStatus` / `sendText` / `sendImage` / `getStatus` / `startHealthMonitor` / `stopHealthMonitor` / `getGroupInfo` / `getGroupHistory` / `getStrangerInfo` / `getLoginInfo` |
| P0 SnowLuma 实现该接口 | ✅ 已交付 | 同一个类；`index.js:138` 只 `new` 这一个实现 |
| P0 业务代码禁止直接 import `snowluma-*` | 🟡 基本达成，**漏一处** | 全仓 `import` 只有 `index.js:10` 一处；但 `src/sticker-adapter.js:260` 调了 `transport._call('fetch_custom_face_detail')` —— 私有成员，见 REQ-1 |
| P0 可选方法先按「SnowLuma 支持」写死 | ✅ 与设计一致 | 全仓无 `caps` / `capabilities`（0 命中），确实没做能力分支 |
| P2 `AdapterCapabilities` + 启动时读 | ❌ 未做 | 同上，0 命中 |
| P2 不支持的能力自动跳过 + 一次性日志 | ❌ 未做 | 同上 |
| P2 002 配置页按 capabilities 置灰 | ❌ 未做 | `src/config-form.js` 无 caps 相关字段 |
| P3 qqbot adapter | ⛔ **明确不做**（README 已拍板） | `package.json` 依赖只有 `@deepseek-ai/schemastery`，无 `@tencent-connect/*` |

**所以本 Spec 真正剩下的可执行工作只有一处接口泄漏（REQ-1）**，
另两件（REQ-2 / REQ-3）按 README 的决策是**触发式 / 明确不做**，这里只把边界钉死。

---

## Overview

让业务代码**只经由一个薄接口**访问 QQ 连接层，这样 SnowLuma 哪天真的不能用了，
换 adapter 只改一处 —— 而不是把「连接方式」散落在判定、发送、表情、历史拉取的每个角落。

今天这条路已经走通大半（P0 已交付），本 Spec 补的是**收口**：
把最后一处私有成员调用收进接口，并把「将来降级时会失去什么」写成可判定的边界。

## Derived Requirements

### REQ-1: 业务层只经由 Transport 的**公开方法**

**User Story**: 作为维护者，我要能指着一份方法清单说「换 adapter 只改这些」，
而不是在 `grep _call` 之后发现业务代码绕过接口直接发了 OneBot 动作。

**Acceptance Criteria**:

1. GIVEN 任意业务模块（`index.js`、`src/*.js`，**不含** `src/transport/` 与 `test/`）WHEN 需要连接层能力 THEN system SHALL 只调用 `SnowLumaTransport` 的**公开方法**，不出现 `transport._call` / `_httpToken` / `_wsToken` / `_connectOnce` 等下划线私有成员。
2. GIVEN 需要拉 QQ 收藏表情列表 WHEN 实现 THEN system SHALL 经由 transport 的公开方法（新增 `fetchCustomFaces(count)` 或等价命名），OneBot 动作名 `fetch_custom_face_detail` **只允许**出现在 `src/transport/snowluma.js`。
3. GIVEN 全仓 WHEN 跑静态边界检查 THEN system SHALL 报出所有「`src/` 下非 transport 文件里出现 `transport._`」的位置，且当前为 0 处。
4. GIVEN 新增的公开方法 WHEN 被替换成别的 adapter THEN system SHALL 只需实现同签名，`src/sticker-adapter.js` 与 `index.js` 的调用点零改动。
5. GIVEN README 的接口草案（`onEvent` / `sendText(target, text)` / `sendSticker` / `poke` / `fetchHistory`）WHEN 与实际代码对照 THEN system SHALL 在 notes 里记录**差异清单**，本轮**不改 README、不改现有签名**（改名会牵动 13 个调用点，收益为零）。

**Priority**: P0

### REQ-2: 能力声明（`caps`）与自动降级

**User Story**: 作为主人，我宁可在启动日志里看到「表情不支持，已关闭」，
也不要在迁移那天才发现表情系统整个静默失效。

**Acceptance Criteria**:

1. GIVEN 启动 WHEN 拿到 adapter THEN system SHALL 读到 `caps = { sticker, poke, activeMessage, passiveReplyLimit, history }`；SnowLuma 下 `sticker/poke/activeMessage/history = true`、`passiveReplyLimit = 0`（无限制）。
2. GIVEN `caps.sticker === false` WHEN 启动 THEN system SHALL 跳过表情库初始化与表情判定，并**只打一次**日志说明原因（不静默）。
3. GIVEN `caps.poke === false` WHEN 有人拍一拍 THEN system SHALL 不触发唤醒。（**当前天然成立**：transport 只解析 message 事件。本条锁的是「以后补 poke 时必须先读 caps」。）
4. GIVEN `caps.activeMessage === false` WHEN 定时唤醒 / 主动开话题 THEN system SHALL 不投递消息、改记「等下次被动机会」，并打日志。
5. GIVEN `caps.passiveReplyLimit > 0` WHEN 同一轮要发第 N 条 THEN system SHALL 在超限前停下并留明确日志，**不静默失败**。
6. GIVEN 任一 cap 被强制置 false WHEN 运行 THEN system SHALL 行为与 AC2–AC5 一致；强制手段必须是**配置或测试钩子**，不靠改代码。
7. GIVEN `caps.sticker === false` WHEN 打开某 QQ 群「QQ 配置」 THEN system SHALL 把表情相关字段**置灰并显示原因**（不是隐藏 —— 隐藏会让人以为字段被删了）。

**Priority**: P2 · **状态**: ⏸ **触发式，现在不做**

**触发条件**（README 的决策）：SnowLuma 出现失效迹象（协议变更导致连不上 / 收不到消息）那天再做。
现在做等于给一条不存在的路修桥 —— 而且 caps 的所有分支都无法用真实 adapter 验，等于交付一堆没跑过的 `if`。

### REQ-3: qqbot adapter —— 本 Spec 明确不做

**User Story**: 作为主人，我要清楚「迁到官方 API」是**产品能力降级**，不是技术升级，
所以这个决定不能在某次重构里被顺手做掉。

**Acceptance Criteria**:

1. GIVEN 本仓库 WHEN 查依赖 THEN system SHALL 不存在 `@tencent-connect/*`（当前只有 `@deepseek-ai/schemastery`）。
2. GIVEN 将来要迁 WHEN 动手 THEN system SHALL 先完成 REQ-2，否则迁移当天业务代码要全改 —— 那正是本 Spec 存在的理由。
3. GIVEN 迁移完成 WHEN 对外说明 THEN system SHALL 明写「失去表情包与拍一拍」，不得悄悄降级。
4. GIVEN 有人问「为什么不迁」 WHEN 答复 THEN system SHALL 指向 README 的两代能力矩阵，而不是口头结论。

**Priority**: P3 · **状态**: ⛔ 明确不做（有依据的推迟，不是遗漏）

---

## Non-Functional Requirements

- WHEN 替换 adapter THEN system SHALL 保证 `index.js` 里除「构造那一行」外**零业务逻辑改动**。
- WHEN 任一 cap 降级 THEN system SHALL 保证主链路（判定 → turn → 发送）行为与今天一致，最坏结果 = 少一个可选能力。
- WHEN 新增方法 THEN system SHALL **不引入任何新运行时依赖**（当前依赖面只有一个 schemastery，别为了抽象加库）。
- WHEN 降级 / 跳过发生 THEN system SHALL 各记**一条独立日志**（009 立的规矩，不把多因塞进一句）。
- WHEN 接口方法签名被改动 THEN system SHALL 同步 `test/transport-*.test.mjs`（现有三个文件用假 `_call` 抓 payload，是唯一的形状保险）。

## Success Criteria

- [x] REQ-1 的 AC1/AC3 有一条**可执行的静态检查**（不是靠自觉），并做过变异测试（故意写回 `transport._call` 必须变红）
  → `test/transport-boundary.test.mjs`（6 条）；变异：加回 `_call` 红 3 条
- [x] REQ-1 的 AC2 落地后，`grep -n "_call(" src/sticker-adapter.js` 无命中
  → 2026-12-08 复核：0 命中（只有注释里提到「不再直接调」）
- [x] REQ-1 的 AC5 差异清单写进 notes（4 条：`onEvent` / `sendText` / `sendSticker` / `fetchHistory`）
  → notes.md「Task 1.3」一节
- [ ] REQ-2 的 7 条 AC 在**触发条件成立后**才开工，且全部有单测 + 一条 E2E（配置页置灰）
  → ⏸ **尚未触发**。这不是「没做完」，是「不该现在做」
- [x] REQ-3 的「不做」写进 notes，避免以后被当成遗漏
  → notes.md「Task 3.1」四条硬事实 + 何时重新评估
- [ ] 真机：改完接口后发一条文字 + 一张表情，行为与改前完全一致
