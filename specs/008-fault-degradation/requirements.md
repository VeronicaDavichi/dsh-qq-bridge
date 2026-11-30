# Derived Requirements: 008 故障降级与紧急联络

> Related: [README.md](./README.md)（**设计在本篇 README 里，已是完整设计稿**）· 工作流：Design-First
> Parent: [001 dsh-qq-bridge](../001-dsh-qq-bridge-plugin/README.md)
> 相关：[009 故障可见性](../009-fault-visibility/README.md)（负责「看得见」）、
> [012 群聊气氛快照](../012-group-vibe-recap/README.md)（同一个「绕过 agent」思路）

## 0. 项目文档摘要（`docs/` 全量扫描，2026-11-30）

| 子目录 | 内容要点 | 本 Spec 使用方式 |
|---|---|---|
| `docs/architecture.md` | 消息链路、故障分层 | 008 是链路各层的降级策略 |
| `docs/dev-guide.md` | profile 隔离（**只在 qqtest 装插件**） | 真机验证只用 qqtest |
| `docs/sdd_flow.md` | Spec 驱动流程 | 本文件即产物 |
| `docs/db-schema/README.md` | 数据归属三分 | 008 不建表（故障状态是内存态） |
| `docs/standards/data.md` | 时间 Unix 毫秒、刻意不落盘的内存态 | `since` / `lastNotifyAt` 一律毫秒 |
| `docs/standards/coding.md` | 分号、中文注释、`node --check` | 全部新代码遵守 |
| `docs/standards/integration.md` | 接口 `ok` 开头 | `/health` 的 faults 字段 |
| `docs/standards/operations.md` | **一个分支一句日志** | 每条通知跳过原因都单独记 |
| `docs/standards/browser-automation.md` | 截图/视口纪律 | 健康面板验证 |
| `docs/api-contracts/README.md` | 内部路由清单 | `emergency.notify` 走 `/config` |
| `docs/references/` `docs/probe-logs/` `docs/shots/` `docs/sticker-review/` | 参考与留档 | 本 Spec 产出存 `docs/shots/` |

### 上游约束

| 来源 | 约束 | 影响 |
|---|---|---|
| `001` REQ-3 | **唤醒必说** | 但「必说」的前提是「能说」；LLM 挂了这轮放弃 |
| `009` | 故障可见性：不弹窗、不发群 | 008 的通知只走私聊，**群里绝不出现** |
| `009` | `faultsForUi` + `FaultBanner` | 健康面板已交付，008 **不重做** |
| `008` 三条原则 | 不在群里公开故障 / 能发消息才通知 / 记忆类静默降级 | 全部 REQ 的地基 |

---

## ⚠️ 先说清楚：这个 Spec 已经做完了大半

核实代码后（2026-11-30），README 里的 Plan 有三块**已经在 001 / 009 期间陆续交付**：

| README 的 Plan | 实际状态 | 证据 |
|---|---|---|
| P0 统一故障分类 | ✅ 已交付 | `src/faults.js` 的 `KINDS`（snowluma/llm/memory/db/embedding/preset） |
| P0 每类处理策略 | ✅ 已交付 | `report()` / `recover()` 统一入口 |
| P1 健康面板 | ✅ **已由 009 交付** | `FaultBanner`（配置页顶部告警区 + 最近故障） |
| P2 直接调 transport 发私聊 | ✅ 已交付 | `_notifyDown` / `_notifyUp`，绕过 agent |
| P2 同类节流 + 恢复通知 | ✅ 已交付 | `_throttled`；恢复**不节流**（注释记了踩过的坑） |
| P2 通知内容模板 | ✅ 已交付 | 含「影响 / 详情 / 为什么 / 怎么修 / 时间」 |
| `emergency.contactQQ` | ✅ 已交付 | 配置项存在 |
| `emergency.cooldownMs` | ✅ 已交付 | 默认 300000 |

**所以本 Spec 真正剩下的只有三件小事**（见 REQ-1 ~ REQ-3），
其中一项还**明确不做**（见 REQ-3）。

---

## Overview

出故障时，**主人要能知道，群友要无感**。

现状：009 让故障「可见」了（配置页有告警条），但**没人会一直开着配置页看**。
SnowLuma 半夜断了 → 机器人静默失联 → 第二天才发现「它昨天一整天没说话」。

008 补的就是这一环：**能发消息时，主动私聊通知紧急联络人。**

## Derived Requirements

### REQ-1: 通知范围可配（`emergency.notify`）

**User Story**: 作为主人，我想自己决定哪几类故障值得打扰我，而不是被代码写死。

**Acceptance Criteria**:

1. GIVEN 打开插件配置页 WHEN 查看「紧急联络」组 THEN system SHALL 出现 `notify` 多选项（llm / db / preset，**不含 snowluma**）。
2. GIVEN `notify` 未配置 WHEN 使用 THEN system SHALL 采用默认 `['llm','db','preset']`。
3. GIVEN 某类故障不在 `notify` 里 WHEN 发生 THEN system SHALL **只记日志、不发私聊**，且日志写明「不在通知范围」。
4. GIVEN 用户把某类从 `notify` 移除 WHEN 保存 THEN system SHALL 下一条故障即按新配置走（不重启）。
5. GIVEN `emergency.contactQQ` 为空 WHEN 任何故障 THEN system SHALL 不发通知，日志写「未配置紧急联络人」。

**Priority**: P0

### REQ-2: 通道断开时不尝试通知（已交付，补回归）

**User Story**: 作为维护者，我要保证「通道本身断了」时不去做无意义的发送。

**Acceptance Criteria**:

1. GIVEN `transport.connected === false` WHEN 任何故障 THEN system SHALL 跳过通知并记「通道不可用」（**不发、不重试**）。
2. GIVEN 多账号 WHEN 通知 THEN system SHALL 用「当前第一个连着的 transport」，而不是写死某一个。
3. GIVEN snowluma 类故障 WHEN 发生 THEN system SHALL **永不**尝试通知（通道就是它）。

**Priority**: P0 · **状态**: 已交付，REQ 用于锁回归

### REQ-3: memory / embedding 的故障产生点 —— **本 Spec 不做**

**User Story**: 作为维护者，我要清楚这两个 kind 为什么现在没有产生点，而不是留着让人误以为能用。

**Acceptance Criteria**:

1. GIVEN DSH 运行时 WHEN 查服务清单 THEN **不存在** `memory` 服务也不存在 `embedding` 服务（已用 `cordis_inspect` 查证）。
2. GIVEN 当前实现 WHEN 检索表情 THEN 用的是**本地字符检索**，不依赖任何向量服务。
3. GIVEN 未来接入记忆（004）或向量 WHEN 那时 THEN 才在该调用点 `report('memory'/'embedding')`。

**Priority**: P2

**状态（2026-11-30 更新）**：
- ✅ **`memory` 已落地** —— 004 实现后，`src/recall.js` 的 `recallOnce()` 在调用失败时
  `report('memory', ...)`。本 Spec 当时写的「等 004 落地时挂产生点」已兑现。
- ⛔ **`embedding` 仍是预留** —— 理由不变（插件侧没有向量服务，表情与记忆检索都不走向量）。

**理由记录**：`faults.js` 里的 `memory` / `embedding` 是**预留位**。
硬造一个「永远不会触发的故障产生点」是假交付 —— 会让人以为监控覆盖了，实际是个空壳。

---

## Non-Functional Requirements

- WHEN 通知发送 THEN system SHALL **不经过 agent、不经过 LLM**（LLM 挂了 agent 跑不起来）。
- WHEN 任何故障 THEN system SHALL **绝不**让错误信息出现在 QQ 群/私聊对话里（只走告警私聊）。
- WHEN 同类故障反复 THEN system SHALL 在 `cooldownMs` 内只通知一次；**恢复通知不节流**。
- WHEN 通知本身失败 THEN system SHALL 只记日志，不抛、不重试、不影响主链路。

## Success Criteria

- [ ] REQ-1 的 5 条 AC 有单测 + 配置页可见
- [ ] REQ-2 的 3 条 AC 有单测（现有 `faults.test.mjs` 13 条里已覆盖部分，需核对补齐）
- [ ] REQ-3 的「不做」写进 README 的 Notes，避免以后被当成遗漏
- [ ] 真机：制造一次 llm/db 故障，紧急联络人**真的收到私聊**（带脱敏后的截图或日志）
