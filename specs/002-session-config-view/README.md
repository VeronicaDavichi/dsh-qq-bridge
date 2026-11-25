---
status: complete
created: 2026-11-23
started: 2026-11-25
completed: 2026-11-25
priority: high
parent: '001'
type: design-first
tags:
  - plugin
  - ui
  - session-config
---

# 002 会话级配置视图（「轨迹」后面的 QQ 配置页）

> **Status**: complete（2026-11-25）· **Priority**: high · **Created**: 2026-11-23 · **Started**: 2026-11-25
> **Parent**: [001 dsh-qq-bridge](../001-dsh-qq-bridge-plugin/README.md)
> **Workflow**: Design-First（先设计，再反推需求）

**任务统计：22 完成 / 1 顺延 / 0 待做**

### complete 的口径（重要，别误解）

> `complete` 表示**本 Spec 范围内的决策全部落地、没有遗留待办** ——
> 不是「原始 23 个任务全都做了」。
>
> - **做完的**：三层继承、会话配置页、判定链路接入、调试视图、DB 降级、E2E
> - **正式顺延**：Task 5.1（故障告警区）→ 依赖 [009](../009-fault-visibility/README.md)
> - **明确未验**：真实 `llm/stream` 调用的端到端记录（环境限制）
>
> 两项都有明确去处和说明，所以这里没有「等以后想起来再做」的悬空项。

| Phase | 状态 |
|---|---|
| 0 技术前提验证 | ✅ 2/2 |
| 1 数据层 | ✅ 4/4 |
| 2 HTTP 接口 | ✅ 2/2 |
| 3 Client 视图 | ✅ 3/3 |
| 4 判定链路接入 | ✅ 3/3 |
| 5 降级与可见性 | 🔸 1/2（5.1 顺延依赖 009） |
| 6 E2E 与手工验证 | ✅ 2/2 |
| 7 调试视图 | ✅ 5/5 |

## 文档

| 文件 | 内容 |
|---|---|
| [design.md](./design.md) | 技术设计：Slot 落点、三层继承、数据模型、API、决策与取舍 |
| [design-debug.md](./design-debug.md) | **调试视图**设计：`llm/stream` 捕获、四档粒度、表拆分 |
| [requirements.md](./requirements.md) | 从设计反推的 **9 条需求**（含 `docs/` 扫描摘要与控件清单） |
| [tasks.md](./tasks.md) | **7 个 Phase、23 个任务**、E2E 与手工验证清单 |
| [notes.md](./notes.md) | 2026-11-23 原始调研（已实测确认 / 风险 / 已决议），决策依据 |

> 2026-11-25：原单文件 README（464 行）按 lean-spec 的 Design-First 结构
> 拆成上面几份。**新增需求**：配置页要分两栏，第二栏是「每轮真实丢进去的
> system / user / assistant 和实际返回」，用来调试（见 design-debug.md）。

## 一句话

001 定的是**全局**配置（插件 Config + 配置页）。但 QQ 的实际使用里每个群氛围不同：

- 有的群严肃，不该被概率唤醒
- 有的群玩梗，要多接话
- 有的群只在被 @ 时才该说话

002 让**每个 QQ 会话有自己的配置页**，入口在会话的「轨迹」之后，
改完**立即生效**，不用重启桥接。

同一个入口里还有**第二栏「调试」**：看每轮真实发给模型的 `system` / `messages`、
模型实际返回的内容、以及它调了哪些工具、参数是什么。

## 要解决什么

| 现状 | 目标 |
|---|---|
| 一个账号下所有群共用一套唤醒参数 | 每个群独立，且能看见「这个值继承自哪里」 |
| 想调某个群只能改全局，影响所有群 | 会话级覆盖，不配的字段继续跟随全局 |
| 改配置要重启 | 保存后下一条消息就按新值判定 |

## 不做什么

- ❌ 不做全局配置页（那是 001 / 007 的插件配置区）
- ❌ 会话级不改连接参数（`wsUrl` / `httpUrl` / token）和 LLM 模型
- ❌ 会话级不控制「加载哪些 MCP」，只能在账号已加载的范围里选「可见哪些」
- ❌ 不提供「唤醒了但不说话」的开关

## 关键已验证事实

这些是**实测**过的，不是推测。做之前别重复查：

| 事实 | 出处 |
|---|---|
| `conversation.view` 是 list slot、`scope: session`、契约「rendered one at a time」 | 007 收口时的插槽核查 |
| 它下面挂着 `conversation.chat.flow` 与 `conversation.trajectory.images` | 同上 —— 说明它就是「Chat / 轨迹」这些整页视图的注册点 |
| 视图是整页切换，**不是并排 Tab** | purpose 原文 `rendered one at a time` |
| **`@Remote` 在本环境不可用**（`@deepseek-ai/dsh-typert-protocol` 拿不到） | 007 Task 2.1 的三条路径实测 → 所以本 Spec 走 **HTTP 路由** |
| DSH 的 `webServer` 能挂 exact 路由并复用鉴权 | 007 已挂 5 条（`/health` `/status` `/config` `/personas` `/sticker` `/restart`） |
| 配置页能通过 `fetch('/qq-bridge/xxx')` 读写 | 同上，都在跑 |
| `tools.restrict()` 在插件 ctx 上会抛 `requires a scoped context` | `docs/standards/integration.md` |

## 与 007 的关系

007 收口时把会话配置页的 3 个任务**整体移交**给本 Spec（那本来就是它的地盘，
007 里那段是重复的）：

- `session_config` 表 + 三层合并
- `conversation.view` 注册与显隐
- 会话配置即时生效

详见 [tasks.md](./tasks.md) 的 Phase 1 / 3 / 4。

## 关联 Spec

| Spec | 关系 |
|---|---|
| [001](../001-dsh-qq-bridge-plugin/README.md) | 父 Spec，提供全局配置与插件骨架 |
| [003](../003-mcp-skill-hints/README.md) | 会话级的「MCP 技能提示」 |
| [007](../007-config-ux/README.md) | 提供配置页模式与人话四件套（已 complete） |
| [009](../009-fault-visibility/README.md) | 静默降级的可见性，本 Spec 的 REQ-7 依赖它 |
