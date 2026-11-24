---
status: in-progress
created: 2026-11-23
priority: high
phase: requirements
tags:
- plugin
- qq
- architecture
- rewrite
---

# REQ: dsh-qq-bridge 进程内 QQ 桥接插件

> **Status**: in-progress · **Priority**: high · **Created**: 2026-11-23

## Overview

现有 `qq-bridge`（单文件 `bridge.js` 12,715 行）是个**外部进程**：夹在 SnowLuma 和 DSH 之间，
靠 131 个 HTTP 端点 + 33 个 MCP 工具 + HTTP/Cookie 认证工作。实测代价：

| 指标 | 实测值 | 成因 |
|---|---|---|
| 每会话固定前缀 | **≈50.4k token** | 33 工具 schema 7.9k + 人设 + 唤醒模板 |
| 每轮 LLM 往返 | **9.6 步** | LLM 要自己决定回不回、读消息、选表情、发消息、mark_read、设唤醒 |
| 每轮延迟 | **14 秒** | ≈1.5s/步 × 9.6 步 |
| 唤醒提示词重复率 | **64%** | 13 段死字面量逐字重发（22 条共 72,792 字符） |
| 工具 schema 浪费 | **4.0k token** | 19/33 工具在 229 次调用窗口内 0 调用 |
| compaction | **从未生效** | 会话从 50k 单调涨到 138k |

**核心目标：把「决策」从 LLM 移到代码，LLM 只做一件事 —— 看着聊天记录，说一句话。**

**不做什么（第一版）**：
- ❌ 黑话学习 / 联网搜索注入 / 语音发送；迁移旧 `state/*.json`
- ❌ 修改 DSH 核心；保留 131 个 HTTP 控制台端点

## 0. 项目文档摘要（docs/ 全量扫描）

> 扫描命令：`ls -R docs/`。文档骨架取自 `ai-gateway-mcp`（同类 SDD 项目），
> 内容按本项目实际填写。`.lean-spec/config.json` 取自 `amarantine`。

### 0.1 架构与流程

| 文件 | 内容要点 | 本 Spec 使用方式 |
|------|---------|---------------|
| docs/architecture.md | 分层表 + 一轮消息的 11 步流程 + 4 条硬约束 | design.md 架构章节继承 |
| docs/dev-guide.md | 目录结构、命令、调试技巧 + **10 条坑清单** | tasks.md 全部代码任务的须读前置 |
| docs/sdd_flow.md | SDD 方法论与三种 Spec 类型 | 本 Spec 为何拆三文件的依据 |

### 0.2 数据真相（db-schema + standards/data）

| 文件 | 内容要点 | 本 Spec 使用方式 |
|------|---------|---------------|
| docs/db-schema/README.md | 数据归属三分（DSH / 插件 SQLite / 凭据）+ sqlite-vec 实测结论 | design.md Data Models |
| docs/standards/data.md | SQLite 约定、表设计原则、**刻意不落盘的运行态** | Task 5.1 schema 定义 1:1 还原 |

### 0.3 API 契约

| 文件 | 内容要点 | 本 Spec 使用方式 |
|------|---------|---------------|
| docs/api-contracts/README.md | 声明「不对外提供业务 API」，只有两条只读状态路由 | REQ-7 验收口径 |
| docs/api-contracts/qq-bridge-status.md | `/qq-bridge/health` · `/qq-bridge/status` 完整响应体与错误码 | Task 6.1 直接实现 |

### 0.4 适用规范（standards）

| 文件 | 关键约束 | 影响任务 |
|------|---------|---------|
| docs/standards/coding.md | 无 lint/无 TS；中文注释；**故障不上公屏**；测试命名写场景 | 全部代码任务验证条件 |
| docs/standards/data.md | Unix ms 存时间；向量单独建 `*_vec` 表；禁止手改库 | 数据层任务约束 |
| docs/standards/integration.md | **双 token** 表、`good` 语义、DSH 服务就绪时序、降级策略 | Task 1.2 / 4.x / 6.1 |
| docs/standards/operations.md | 故障五级表 + 日志标记速查 + **排查五步** + 发布清单 | Task 3.2 与非功能需求 |

### 0.5 参考资料（references + 实测）

| 文件 | 内容要点 | 本 Spec 使用方式 |
|------|---------|---------------|
| docs/references/README.md | 外部依赖表（SnowLuma / OneBot / DSH 源码 / 官方 SDK）+ 三段关键片段摘录 | design.md 硬约束出处 |
| docs/probe-2026-11-23.md · probe-empty.md · probe-tools.md | 宿主 API 全量探针（append/replace/restrict/preset） | design.md「已实测技术底座」 |
| docs/context-ceiling.md · latency-analysis.md · cache-analysis.md | 上下文极限、旧版 14 秒拆解、cacheMiss 成因 | REQ-1/REQ-4 的量化依据 |
| docs/sticker-scene-labels.md | 16 张表情场景标注（「装傻」占 37.5%） | REQ-5 主索引设计的实证 |

## Requirements

### REQ-1: 零工具 LLM 与输出包装

**User Story**: 作为群成员，我想让机器人一次 LLM 调用就回复，不要十几步工具往返，
这样延迟能从 14 秒降到 1 秒级，成本也大幅下降。

**Acceptance Criteria**:
1. GIVEN 一条已唤醒的 QQ 消息 WHEN 桥接驱动本轮 turn THEN 这次 turn 的 LLM 步数 SHALL 等于 1
2. GIVEN 本轮 turn WHEN 统计请求的 tool schema 数量 THEN 数量 SHALL 等于 0
3. GIVEN LLM 输出完整文本 WHEN 桥接包装 THEN 系统 SHALL 按句读切分并受 `send.burstMax` 约束
4. GIVEN LLM 输出为空 / 只有标点 WHEN 桥接包装 THEN 系统 SHALL 使用兜底话术而非静默跳过
5. GIVEN 本轮 turn WHEN session 收敛 THEN 最后一条消息 SHALL 是 `assistant`，否则 SHALL NOT 发送任何消息

**Priority**: P0
**Dependencies**: 无

### REQ-2: LLM 视角的历史结构

**User Story**: 作为机器人，我想看到「谁在群里说了什么」，但日志不该在 UI 上显得像垃圾气泡；
同时希望上下文能随轮次增长而可压缩。

**Acceptance Criteria**:
1. GIVEN 群聊消息 WHEN 构造可见层 THEN 系统 SHALL 渲染为「昵称(QQ号): 内容」多行，
   自上次触发以来的增量消息在前，本次触发句在最后并用**空行**分隔
2. GIVEN 私聊消息 WHEN 构造可见层 THEN 系统 SHALL 只渲染原文，不加任何昵称/QQ 号前缀
3. GIVEN 群聊增量超过上限 WHEN 构造可见层 THEN 系统 SHALL 只保留最新 N 条（默认 10 行）
4. GIVEN 桥接构造 user 消息 WHEN 写入 session THEN 系统 SHALL NOT 注入任何提示词
   （如「（有人 @ 了你…）」），提示词职责由 preset 的 persona 承担
5. GIVEN 一个已有 `system/message` 的 session WHEN 注入历史 THEN 系统 SHALL 用
   `append(空 content)` → `replace(成记录)` 的成对动作；GIVEN 尚无 system 头 THEN SHALL 跳过注入

**Priority**: P0
**Dependencies**: REQ-1

### REQ-3: 纯代码唤醒判定

**User Story**: 作为主人，我想让「要不要回」由代码决定而不是 LLM 自己判断，
这样行为可预测、可配置，也不会出现「醒了但装死」。

**Acceptance Criteria**:
1. GIVEN 任意消息 WHEN 判定唤醒 THEN 系统 SHALL 按短路序依次检查：
   private → atMention/引用 → poke → nameMention → keywords → speakerIds/probability
2. GIVEN 命中任一条件 WHEN 进入 turn THEN 该 turn SHALL 必须产出消息（唤醒即必说）
3. GIVEN 关键词命中 WHEN `keywordProbability` 骰子未中 THEN 系统 SHALL 继续向下判定，而非直接返回 null
4. GIVEN 距上次发言小于 `cooldownMs` WHEN 消息只命中概率类 THEN 系统 SHALL 跳过
5. GIVEN 距上次发言小于 `cooldownMs` WHEN 消息命中 atMention THEN 系统 SHALL 仍然唤醒
6. GIVEN 私聊 WHEN 发送者 QQ 不等于 `runtime.ownerQQ` THEN 系统 SHALL 拒绝接管
7. GIVEN 群消息 WHEN 群号不在账号级 `groups` 且不在全局 `groupAllow` THEN 系统 SHALL 忽略

**Priority**: P0
**Dependencies**: 无

### REQ-4: 按窗口百分比的上下文压缩

**User Story**: 作为部署者，我想让上下文占用在超过窗口 75% 时自动压到 30%，
这样自部署小模型（32k 甚至 8k）不会爆窗，大模型也不会做无谓压缩。

**Acceptance Criteria**:
1. GIVEN session 的 `requestContext().contextWindow` WHEN 最近一次 assistant 的
   `inputTokens + cacheReadTokens` 超过 `contextWindow × thresholdRatio` THEN 系统 SHALL 触发压缩
2. GIVEN 触发压缩 WHEN 执行完毕 THEN 估算用量 SHALL 降到 `contextWindow × targetRatio` 以下
3. GIVEN 执行压缩 WHEN 选择目标节点 THEN 系统 SHALL 只压 `qq-hidden-` 前缀的 user 节点
4. GIVEN 执行压缩 WHEN 替换节点 THEN 系统 SHALL 单节点逐个 `replace`，SHALL NOT 使用范围 replace
5. GIVEN 本轮已在某个 usage 值上压过 WHEN 同一 usage 值再次出现 THEN 系统 SHALL 跳过，
   等下一轮真实 usage 再判
6. GIVEN 可压节点少于 2 个 WHEN 触发压缩 THEN 系统 SHALL 放弃压缩并记录日志
7. GIVEN 压缩过程中抛错 WHEN 本轮已发送回复 THEN 该错误 SHALL NOT 影响已发出的消息

**Priority**: P1
**Dependencies**: REQ-2

### REQ-5: 场景索引的表情系统

**User Story**: 作为机器人，我想在合适的时候发一张表情包，
但表情库本身**不能**占用常驻提示词 —— 否则 16 张表情的描述就吃掉几千 token。

**Acceptance Criteria**:
1. GIVEN 初始化阶段 WHEN 处理每个表情 THEN 系统 SHALL 以 `note`（场景描述）为主索引，
   由**本地词典规则**从备注推断，SHALL NOT 调用 LLM
2. GIVEN 每轮判定 WHEN 决定发不发 THEN 系统 SHALL 用 `rate × 自适应 − 冷却` 的公式，结果为否则不发
3. GIVEN 决定要发 WHEN 选表情 THEN 系统 SHALL 用最近 3~5 条消息的 embedding 检索 note，
   取 top-1 且相似度 ≥ `minConfidence` 才发
4. GIVEN 任何轮次 WHEN 统计常驻提示词全文 THEN SHALL NOT 出现表情数据
5. GIVEN 表情数据 WHEN 出现在 user 消息里 THEN 长度 SHALL ≤ 60 字符

**Priority**: P1
**Dependencies**: REQ-2

### REQ-6: 多账号 + 工作区隔离 + 每账号工具集

**User Story**: 作为部署者，我想同时接多个机器人 QQ 号，各自独立的工作区、会话和工具集，
互不串味。

**Acceptance Criteria**:
1. GIVEN 配置了 N 个账号 WHEN 插件启动 THEN 系统 SHALL 建立 N 条独立 WS 连接
2. GIVEN 两个账号 WHEN 加入同一个群 THEN 系统 SHALL 产生两个不同 Workspace 下的两个 Session，
   标题都是「群名（群号）」
3. GIVEN 某账号 WHEN 建 Workspace THEN 标题 SHALL 为 `QQ:昵称（QQ号）`
4. GIVEN 某账号的 Session 创建完成 WHEN 查询 Workspace THEN 该 session SHALL 已被
   `attachSession()` 显式归入（仅靠 cwd 匹配不会自动填充）
5. GIVEN 某账号 WHEN 创建 agent THEN 系统 SHALL 通过 `meta.agentPreset` 绑定该账号的人设 preset
6. GIVEN 某个 agent 创建 WHEN `agent/created` 事件触发 THEN 系统 SHALL 在 `agent.ctx` 上
   `tools.restrict({allow})`，零工具时 `allow:[]`
7. GIVEN 某账号 WHEN 查询可见工具 THEN SHALL NOT 看到其他账号加载的 MCP
8. GIVEN 会话 key WHEN 编码为 session id THEN 格式 SHALL 为 `<prefix><QQ>-<g|p>-<id>`，
   不同账号的同群 SHALL 产生不同 id

**Priority**: P2
**Dependencies**: REQ-1

### REQ-7: 两级配置页与重启

**User Story**: 作为主人，我想在 DSH 界面里改桥接配置、看健康状态、一键重启连接，
不用去改 JSON 文件。

**Acceptance Criteria**:
1. GIVEN 插件的全局配置 WHEN 打开 DSH 设置页 THEN 系统 SHALL 渲染出带中文说明的表单
2. GIVEN 某个 QQ 会话 WHEN 打开该会话 THEN 标签栏 SHALL 在「轨迹」之后出现「配置」入口
3. GIVEN 普通（非 QQ）会话 WHEN 打开 THEN SHALL NOT 出现该入口
4. GIVEN 点击「重启桥接」按钮 WHEN 操作完成 THEN 连接数 SHALL 从 0 变为 N，
   且 SHALL NOT 重启 DSH 进程
5. GIVEN 访问 `/qq-bridge/health` WHEN 携带 DSH 的有效 token THEN 系统 SHALL 返回健康快照 JSON
6. GIVEN 访问 `/qq-bridge/status` WHEN 携带 DSH 的有效 token THEN 系统 SHALL 返回
   每账号的连接状态与群名单
7. GIVEN `webServer` 服务尚未就绪 WHEN 插件 `apply()` 执行 THEN 系统 SHALL 延迟注册路由，
   SHALL NOT 因取不到服务而跳过

**交互控件清单（配置页）**：

| 控件 | data-testid | 触发行为 | 副作用（可观察） |
|------|-------------|---------|----------------|
| 重启桥接 | `btn-restart` | 调 `qqBridge.restart()` | `status.connected` false→true；按钮短暂 disabled |
| 保存配置 | `btn-save` | 提交 `settings.describe()` 表单值 | 出现「已保存」提示；volatile 字段立即生效 |
| 查看健康 | `link-health` | 跳 `/qq-bridge/health` | 新标签页打开 JSON |
| 会话级开关 | `sw-sticker-enabled` | 覆盖表情总开关 | 下一轮即按新值判定 |

**Priority**: P3
**Dependencies**: REQ-6

### REQ-8: 复读（跟风重复别人的话）

**User Story**: 作为群友，我想在有人说了特别逆天的话时，机器人能像真人一样直接复读那句话，
而不是每次都被迫「认真回复」。

**Acceptance Criteria**:
1. GIVEN `repeat.enabled=false` WHEN 收到任意消息 THEN 系统 SHALL NOT 给复读机会
2. GIVEN `repeat.enabled=true` WHEN 唤醒判定通过 THEN 系统 SHALL 按 `repeat.rate` 掷骰子决定是否给出复读提示
3. GIVEN 决定给出提示 WHEN 构造提示 THEN 提示内容 SHALL 只包含**触发句**原文，SHALL NOT 包含别人的接话或 bot 自己说过的话
4. GIVEN 触发句是纯图片/表情占位、短于 2 字、或长于 60 字 WHEN 判定 THEN 系统 SHALL NOT 给出复读提示
5. GIVEN 给出复读提示 WHEN session 已有 system 头 THEN 提示 SHALL 走隐藏层（UI 不可见）；GIVEN 首轮无 system 头 THEN 提示 SHALL 并入可见文本
6. GIVEN 给出了复读提示 WHEN 模型输出 THEN 系统 SHALL 原样发送（不额外加工），且不强制模型必须复读
7. GIVEN `repeat.rate=0` WHEN 运行 1000 轮 THEN 复读提示次数 SHALL 为 0
8. GIVEN 模型输出与**自己前几轮说过的话**相同 WHEN 发送前检查 THEN 系统 SHALL **丢弃本条不发**
   （复读自己是卡带不是跟风；这是「唤醒即必说」的唯一例外）
9. GIVEN 模型输出与**本轮增量里任何一条别人的消息**相同 WHEN 构造引用 THEN 系统 SHALL NOT 带引用
   （判定必须比对全部增量，不能只看触发句 —— 实测模型会复读两轮前那句）

**Priority**: P1
**Dependencies**: REQ-1, REQ-3

**设计分工**（姐姐 2026-11-24 拍板）：**代码掷骰子给机会，模型判断逆天与否。**
不用「代码直接复读」的方案，因为「过于逆天」是内容判断，概率替代不了。

### REQ-9: 三层判定（跟读规则 → 快问快答 → 完整回复）

**User Story**: 作为主人，我希望「群里在复读」「该发个表情」这类简单动作**别走完整 LLM turn**，
因为那要带上全部历史和人设，又慢又贵。简单的判断应该几毫秒到几百毫秒就做完。

**Acceptance Criteria**:
1. GIVEN 本轮增量的最近几条里出现**两次以上同一句话**（且不是机器人自己说的）
   WHEN 判定 THEN 系统 SHALL 立即复读那句话，且 SHALL NOT 创建 agent / 写 session / 调用完整 LLM
2. GIVEN 群里没有在复读 WHEN 判定 THEN 系统 SHALL 发起一次快问快答（`maxTokens=1`、`temperature=0`）
3. GIVEN 快问快答返回「在复读」 WHEN 处理 THEN 系统 SHALL 用代码发出复读内容，SHALL NOT 让模型转述
4. GIVEN 快问快答返回「表情分类 N」 WHEN 处理 THEN 系统 SHALL 采用该分类，
   且该分类 SHALL 来自**该账号表情库里实际有图的分类**（SHALL NOT 凭空虚列预设分类）
5. GIVEN 该账号表情库为空 / 读不到 WHEN 构造快问快答提示词 THEN 选项里 SHALL NOT 出现任何表情分类
6. GIVEN 快问快答超时或抛错 WHEN 处理 THEN 系统 SHALL 落回完整回复，SHALL NOT 卡住本轮
7. GIVEN 不同账号有不同表情库 WHEN 构造选项 THEN 各账号的候选分类 SHALL 按各自库生成

**Priority**: P1
**Dependencies**: REQ-1, REQ-3, REQ-8

## Non-Functional Requirements

- WHEN 上下文从 1.4k 涨到 9.8k token THEN 单轮延迟 SHALL 保持在 1.5 秒内（实测 464~945ms）
- WHEN SnowLuma WS 断开 THEN 系统 SHALL 指数退避重连（1/2/4/8/16/30 秒封顶）且 SHALL NOT 丢消息
- WHEN `get_status().good === false` THEN 系统 SHALL 每 60 秒上报故障（能调 API 但收不到消息）
- WHEN 任一故障发生 THEN 该故障 SHALL NOT 出现在 QQ 群里（只在日志与 `/qq-bridge/health`）
- WHEN 单元测试运行 THEN 全部测试文件 SHALL 通过且总用例数 ≥ 130
- WHEN 端口被占用 WHEN 启动独立 HTTP 服务 THEN 系统 SHALL 降级并继续桥接，SHALL NOT 崩溃

## Constraints & Assumptions

- **平台硬约束**：`assistant/message` 不能用 `surfaceOp: replace`（类型上 `sourceEventSeqs` 是 `never`）。
  因此聊天记录承载只能用 `user/message`，且 assistant 节点永远删不掉。
- **首轮约束**：`system/message` 必须是第一个 surface 事件，否则 session 变 corrupt
  （`SessionFormatError: system/message requires a protected first surface head`）。
- **restrict 作用域**：`tools.restrict()` 只能在 `agent.ctx` 上调用，插件 ctx 会抛错。
- **服务就绪时序**：`sessionTitle` / `workspaceRegistry` / `webServer` 在 `apply()` 时可能为 undefined，
  必须延迟获取或 `ctx.inject`。
- **假设**：SnowLuma 继续可用（已 EOL 删库，官方 `@tencent-connect/dsh-qqbot` 仅作兜底）。
- **假设**：SnowLuma 的 HTTP token 与 WS token 是两个不同值，必须分别配置。

## Success Criteria

- [ ] 所有 Acceptance Criteria 通过
- [ ] 单轮 LLM 步数 = 1、工具数 = 0（实测已达成）
- [ ] 上下文超过 75% 时压缩到 30%（实测已达成）
- [ ] 表情数据不进入常驻提示词（grep 投递全文）
- [ ] 两账号同群：两个 Workspace 各一个 Session，标题都正确
- [ ] 每账号工具集隔离：A 账号 session 看不到 B 账号的 MCP

## Glossary

| 术语 | 定义 |
|------|------|
| SnowLuma | 第三方 QQ OneBot 实现（已 EOL），提供 HTTP(3000) + WS(3001) 接口 |
| OneBot v11 | QQ 机器人的标准事件/API 协议 |
| 可见层 | 直接 `append` 到 session 的 user 消息，UI 与模型都看得到 |
| 隐藏层 | `append(空)` → `replace(成记录)` 的 user 消息，仅模型可见 |
| 增量（increment） | 「上一轮触发句之后 → 本轮触发句」之间的全部消息 |
| 零工具 | `tools.restrict({allow: []})`，模型看到的 tool schema 数为 0 |
| preset | DSH 的 agent 预设，决定人设（persona）与加载哪些插件行 |
| 唤醒即必说 | 一旦判定唤醒，就必须产出一条 QQ 消息，没有「醒了不说话」 |
