---
status: planned
created: 2026-11-23
priority: high
phase: requirements
parent: '001'
tags:
- plugin
- ux
- onboarding
---

# REQ: 配置体验 —— 从 JSON 到人话

> **Status**: planned · **Priority**: high · **Created**: 2026-11-23
> **Parent**: [001 dsh-qq-bridge](../001-dsh-qq-bridge-plugin/README.md)

## Overview

旧版 `qq-bridge` 的配置是 `config.json` —— 几百行嵌套 JSON：

```json
"socialV2": {
  "wake": { "recommendedProbability": 0.05, "keywordProbability": 0.02, ... },
  "send": { "burstMaxMessages": 8, "maxSendPerHour": 60, ... },
  "sticker": { "promptMaxStickers": 8, "includeInPrompt": true, ... }
}
```

**小白面对这个**：① 不知道 `0.05` 是 5% 还是 0.05% ② 不知道改哪个能解决「太吵」
③ 改错一个逗号整个插件起不来 ④ 没有推荐值、没有说明、没有边界提示。

**这不是配置，是考试。**

**目标**：① 不看文档也能配 ② 说人话（不出现 `0.05`，出现「偶尔接话」）
③ 错了能修（错误消息说清「发生了什么 + 原因 + 怎么修」）④ 兜得住（非法配置不崩溃）

**不做什么**：❌ 不隐藏高级配置（极客要能改）❌ 不做成「傻瓜化到没得调」

## 0. 项目文档摘要（docs/ 全量扫描）

> 扫描命令：`ls -R docs/`。**本 Spec 无 UI 原型**（无 Figma / 妙悟 / 设计稿），
> 所以不涉及「视觉对照」类任务；UI 一律按 DSH 现有控件惯例实现。

### 0.1 架构与流程

| 文件 | 内容要点 | 本 Spec 使用方式 |
|------|---------|---------------|
| docs/architecture.md | DSH 进程内插件分层 + 一轮消息 11 步 + 5 条硬约束 | design.md 架构继承 |
| docs/dev-guide.md | 目录结构 / 命令 / **10 条坑清单**（含 volatile 引用对象） | tasks.md 全部代码任务须读 |
| docs/sdd_flow.md | SDD 方法论与三种 Spec 类型 | 本 Spec 为何拆四文件 |

### 0.2 数据真相

| 文件 | 内容要点 | 本 Spec 使用方式 |
|------|---------|---------------|
| docs/db-schema/README.md | 数据归属三分（DSH / 插件 SQLite / 凭据） | REQ-7 的 `session_config` 表设计 |
| docs/standards/data.md | SQLite 约定、Unix ms 存时间、**刻意不落盘的运行态** | design.md 数据模型 |

### 0.3 API 契约

| 文件 | 内容要点 | 本 Spec 使用方式 |
|------|---------|---------------|
| docs/api-contracts/README.md | 声明「不对外提供业务 API」，只有两条只读状态路由 | REQ-8 重启按钮的验证口径 |
| docs/api-contracts/qq-bridge-status.md | `/qq-bridge/health` · `/status` 完整响应体 | REQ-8 断言 `connected` 变化 |

### 0.4 适用规范

| 文件 | 关键约束 | 影响任务 |
|------|---------|---------|
| docs/standards/coding.md | 无 lint/无 TS；中文注释；**故障不上公屏** | 全部代码任务验证条件 |
| docs/standards/integration.md | `volatile` 必须 `unwrap()` 且不能嵌套；服务就绪时序用 `ctx.inject` | REQ-1/2/3 的实现地基 |
| docs/standards/operations.md | 故障五级 + 排查五步 + 发布清单 | REQ-4 错误消息分级 |

### 0.5 参考资料（空项如实标注）

| 文件 | 内容要点 | 本 Spec 使用方式 |
|------|---------|---------------|
| docs/references/README.md | 外部依赖表（SnowLuma / OneBot / DSH 源码） | 向导第①步「自动发现」的依据 |
| （无）UI 原型 / 设计稿 | —— | **不适用视觉对照规则** |

## Requirements

### REQ-1: 字段的「人话四件套」

**User Story**: 作为不熟悉这个插件的普通人，我想每个配置项都自带标题、说明、推荐值和影响提示，
这样我不用翻文档也知道该填什么。

**Acceptance Criteria**:
1. GIVEN 任一 `Config` 字段 WHEN 查看配置页 THEN 系统 SHALL 显示**中文标题**、**一句话说明**、
   **推荐值**、**影响提示** 四项，缺一不可
2. GIVEN 一个数值型字段 WHEN 渲染 THEN 说明 SHALL 用人话表达概率（「1%」而不是 `0.01`）
3. GIVEN 一个危险字段（如 `groupAllow` 留空即不接管）WHEN 渲染 THEN SHALL 显示边界说明
4. GIVEN 字段说明发生变更 WHEN 重新打开配置页 THEN 文案 SHALL 与 `schemastery .description()` 一致

**Priority**: P0 · **Dependencies**: REQ-6

### REQ-2: 自然语言 → 控件

**User Story**: 作为用户，我想用「滑块：安静 ←→ 活跃」这种控件调氛围，
而不是猜 `0.05` 是什么，这样我调得动也敢调。

**Acceptance Criteria**:
1. GIVEN 概率类字段 WHEN 渲染 THEN 系统 SHALL 用滑块，刻度标人话（`安静 / 正常 / 活跃`）
2. GIVEN 布尔类触发源 WHEN 渲染 THEN 系统 SHALL 用开关（如「只在被 @ 时说话」）
3. GIVEN 拖动滑块 WHEN 操作 THEN 系统 SHALL 同步更新底层值
4. GIVEN 打开「高级」 WHEN 查看 THEN 系统 SHALL 显示底层真实值

**Priority**: P2 · **Dependencies**: REQ-1

### REQ-3: 配置非法不崩溃

**User Story**: 作为用户，我想改错一个字段时插件别整个起不来，
这样我不用每次都去找日志文件。

**Acceptance Criteria**:
1. GIVEN 字段类型错 WHEN 启动 THEN 系统 SHALL 退回默认值 + 配置页标红，SHALL NOT 阻断启动
2. GIVEN 必填项缺失 WHEN 打开配置页 THEN 系统 SHALL 引导进向导，SHALL NOT 进运行态
3. GIVEN 未知字段 WHEN 加载 THEN 系统 SHALL 保留该字段（方便回滚）+ 标黄提示
4. GIVEN 任一条降级 WHEN 发生 THEN 系统 SHALL 记录日志与 `/qq-bridge/health`，SHALL NOT 抛到 QQ 群

**Priority**: P0 · **Dependencies**: 无

### REQ-4: 错误消息的人话化

**User Story**: 作为用户，我想看到「连不上 SnowLuma，它开着吗？检查 3001 端口」
这种话，而不是 `ECONNREFUSED 127.0.0.1:3001`。

**Acceptance Criteria**:
1. GIVEN 任一错误 WHEN 显示 THEN 文案 SHALL 包含三件事：发生了什么（人话）、大概率原因、怎么修
2. GIVEN `ECONNREFUSED` WHEN 显示 THEN SHALL 提示「连不上 SnowLuma，检查端口」
3. GIVEN `401` WHEN 显示 THEN SHALL 提示「HTTP 和 WS 是两个不同的 token，别填混」
4. GIVEN `SQLITE_CORRUPT` WHEN 显示 THEN SHALL 提示「数据库坏了，可以重建（会丢表情备注）」
5. GIVEN 验证按钮失败 WHEN 显示 THEN SHALL 使用同一套三件套文案

**Priority**: P1 · **Dependencies**: REQ-5, REQ-8

### REQ-5: 首次配置向导（5 步）

**User Story**: 作为第一次装这个插件的人，我想被一步步问完就能跑起来，
而不用先去读一份配置文档。

**Acceptance Criteria**:
1. GIVEN 插件尚未配置 WHEN 首次打开配置页 THEN 系统 SHALL 自动进入向导
2. GIVEN 向导第①步 WHEN 操作 THEN 系统 SHALL 支持「自动发现」（扫 `config/onebot_*.json`）
   与「手动填」两种方式，并提供「验证」按钮调 `get_login_info`
3. GIVEN 第①步验证成功 WHEN 继续 THEN SHALL 显示「✅ 连上了：昵称（QQ号）」
4. GIVEN 第②步 WHEN 操作 THEN 系统 SHALL 列出发现的账号（`昵称（QQ号）`）供勾选
5. GIVEN 第③步 WHEN 操作 THEN 系统 SHALL 调 `get_group_list` 列出群（`群名（群号）· N 人`）供勾选，
   并支持「全选」/「先不选」
6. GIVEN 第④步 WHEN 操作 THEN 系统 SHALL 用自然语言提问（群风格多选 + 一句话补充），
   并**在后台翻译**成 `rate` / `stickerRate` / 圈子主题
7. GIVEN 第⑤步 WHEN 操作 THEN 系统 SHALL 显示检查清单（SnowLuma / DSH / 账号权限 / 首次唤醒）
   并可发一条测试消息

**Priority**: P1 · **Dependencies**: REQ-1, REQ-4

### REQ-6: 全局配置页（`settings.section`）

**User Story**: 作为用户，我想在 DSH 设置页里看到这个插件的配置，改完不用重启 DSH 就生效。

**Acceptance Criteria**:
1. GIVEN 插件已启用 WHEN 打开 DSH 设置页 THEN 系统 SHALL 渲染出插件区块
2. GIVEN 该区块 WHEN 渲染 THEN 系统 SHALL 读 `settings.describe()` 驱动表单（不手写字段列表）
3. GIVEN 标记为 volatile 的字段 WHEN 保存 THEN 系统 SHALL 立即生效（无需重启 DSH）
4. GIVEN 非 volatile 字段 WHEN 保存 THEN 系统 SHALL 明确提示「需重启 DSH 生效」

**Priority**: P0 · **Dependencies**: REQ-1

**交互控件清单（全局配置页）**：

| 控件 | data-testid | 触发行为 | 副作用（可观察） |
|------|-------------|---------|----------------|
| 保存配置 | `btn-save` | 提交表单值 | 出现「已保存」提示；volatile 字段立即生效 |
| 查看健康 | `link-health` | 跳 `/qq-bridge/health` | 新标签页打开 JSON |
| 重启桥接 | `btn-restart` | 调 `qqBridge.restart()` | `/qq-bridge/status` 的 `connected` false→true |
| 重新连接 | `btn-reconnect` | 仅重连当前账号的 WS | 日志出现「WS 已连接」 |
| 打开向导 | `btn-wizard` | 重新进入 5 步向导 | 表单切换到向导页 |

### REQ-7: 会话配置页（`conversation.view`）

**User Story**: 作为用户，我想给不同的群设不同的唤醒词和氛围，
而不是全账号一套配置。

**Acceptance Criteria**:
1. GIVEN 某个 QQ 会话 WHEN 打开 THEN 标签栏 SHALL 在「轨迹」之后出现「配置」入口
2. GIVEN 普通（非 QQ）会话 WHEN 打开 THEN SHALL NOT 出现该入口
3. GIVEN 会话配置页 WHEN 渲染 THEN 字段 SHALL 与全局页同一套人话四件套
4. GIVEN 修改会话级配置 WHEN 保存 THEN SHALL 无需重启、下一条消息即按新值判定
5. GIVEN 三层都配了值（全局 / 账号 / 会话）WHEN 取值 THEN 系统 SHALL 按会话 > 账号 > 全局优先
6. GIVEN 会话级把 `probability` 从 0 改成 1 WHEN 下一条普通消息到达 THEN SHALL 立刻唤醒

**Priority**: P0 · **Dependencies**: REQ-1, REQ-6

**交互控件清单（会话配置页）**：

| 控件 | data-testid | 触发行为 | 副作用（可观察） |
|------|-------------|---------|----------------|
| 保存 | `btn-session-save` | 写入该会话覆盖 | 「已保存」；下一条消息按新值判定 |
| 恢复继承 | `btn-session-reset` | 清空该会话覆盖 | 回到账号/全局值，控件显示继承值 |
| 唤醒词列表 | `input-session-keywords` | 增删关键词 | 保存后立即参与判定 |
| 概率滑块 | `slider-session-probability` | 调概率 | 底层值实时显示 |
| 表情总开关 | `sw-sticker-enabled` | 覆盖表情总开关 | 下一轮即按新值判定 |

### REQ-8: 重启桥接按钮（Remote action）

**User Story**: 作为用户，改完需要重启的配置后，我想只重启桥接连接，
而不是重启整个 DSH（那样还会踢掉我正在用的页面）。

**Acceptance Criteria**:
1. GIVEN 点击「重启桥接」 WHEN 操作完成 THEN 系统 SHALL 断开并重建所有账号的 SnowLuma 连接
2. GIVEN 重启过程中 WHEN 观察 THEN DSH 进程 SHALL NOT 重启（页面不刷新、会话不丢）
3. GIVEN 重启完成 WHEN 查询 THEN `/qq-bridge/status` 的 `connected` SHALL 为 `true`
4. GIVEN 端口冲突或服务异常 WHEN 重建失败 THEN 系统 SHALL 上报 `snowluma` 故障，SHALL NOT 崩溃
5. GIVEN 按钮点击后 WHEN 处理中 THEN 按钮 SHALL 短暂 disabled（防连点）

**Priority**: P0 · **Dependencies**: REQ-6

## Non-Functional Requirements

- WHEN 打开配置页 THEN 首屏渲染 SHALL 在 1 秒内完成
- WHEN 保存 volatile 字段 THEN 生效延迟 SHALL 小于下一轮消息的到达（即无需重启）
- WHEN 滑块拖动 THEN 底层值显示 SHALL 实时同步（不等待保存）
- WHEN 配置非法 THEN 插件 SHALL 仍能启动（降级而非崩溃）

## Constraints & Assumptions

- **volatile 字段是引用对象**：`apply()` 收到的不是原始值，是 `{ get(), [Symbol.volatile.write] }`，
  必须 `unwrap()` 一次；且 volatile **不能嵌套**在另一个 volatile 里。
- **服务就绪时序**：`settings` / `webServer` / `sessionTitle` 在 `apply()` 时可能未就绪 → 延迟获取或 `ctx.inject`。
- **不 require DSH 的 primitive 包**：升级时会炸；控件自己写，主题用 `--dsw-alias-*`。
- **假设**：向导第①步的「自动发现」读 SnowLuma 的 `config/onebot_*.json`（与 001 的 `homeDir` 教训一致 ——
  自动扫描易静默失败，所以**必须同时提供手动填写**）。

## Success Criteria

- [ ] 全新安装：进配置页自动弹向导，5 步走完能跑起来
- [ ] 不填任何高级配置项，默认值就能正常工作
- [ ] token 填错（HTTP 填成 WS）→ 提示明确指出「两个 token 别填混」
- [ ] 配置字段类型错 → 退回默认 + 标红，插件仍能启动
- [ ] 会话配置页所有字段都有中文说明和推荐值
- [ ] 滑块拖动时能实时看到底层值
- [ ] 所有错误消息都包含「发生了什么 + 原因 + 怎么修」
- [ ] 重启按钮生效且不重启 DSH 进程

## Glossary

| 术语 | 定义 |
|------|------|
| 人话四件套 | 中文标题 + 一句话说明 + 推荐值 + 影响提示 |
| volatile 字段 | `.extra('volatile', true)` 的字段，改完无需重启即生效 |
| 三层继承 | 全局 → 账号 → 会话，后者覆盖前者 |
| 圈子主题 | 每个群一段话，告诉 bot「这里是什么地方」（旧版 `initialPrompt`） |
