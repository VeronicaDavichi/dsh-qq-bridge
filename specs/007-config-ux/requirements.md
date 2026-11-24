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

旧版 `qq-bridge` 的配置是几百行嵌套 JSON（`recommendedProbability: 0.05`、
`burstMaxMessages: 8`、`promptMaxStickers: 8`…）。小白面对它：不知道 `0.05` 是 5% 还是 0.05%、
不知道改哪个能解决「太吵」、改错一个逗号整个插件起不来、没有推荐值也没有边界提示。

**这不是配置，是考试。**

**目标**：① 不看文档也能配 ② 说人话（不出现 `0.05`，出现「偶尔接话」）
③ 错了能修（说清「发生了什么 + 原因 + 怎么修」）④ 兜得住（非法配置不崩溃）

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
| docs/sticker-review/manifest.json | **16 条真实表情**（含 43 字节空白图 `02.gif`）；字段 `n/i/desc/localNote/ok/file/bytes/ct` | REQ-10「重建描述」的实测基准；`note_source` 迁移的样本 |
| docs/sticker-review/*.gif,*.png,*.jpg | 16 张表情原图 + `grid.png`/`grid-verdict.png` 标注网格 | 视觉模型批量识别的输入样本；验证「空白图不是坏图」 |
| docs/sticker-review/make_grid.py · make_verdict.py | 生成对照网格的脚本 | 视觉能力探测成功后复现标注效果 |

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

### 0.5 实测记录（probe-logs）

| 文件 | 内容要点 | 本 Spec 使用方式 |
|------|---------|---------------|
| docs/probe-logs/probe-tools*.log | 宿主工具数量实测（全局 212 / QQ 会话 205） | REQ-6「不手写字段列表」的依据 |
| docs/probe-logs/probe-empty.log · probe-result*.log | 空会话 / 系统提示注入的探测结果 | REQ-9 浮层只读渲染的时序参考 |

### 0.6 参考资料（空项如实标注）

| 文件 | 内容要点 | 本 Spec 使用方式 |
|------|---------|---------------|
| docs/references/README.md | 外部依赖表（SnowLuma / OneBot / DSH 源码） | 向导第①步「自动发现」的依据 |
| docs/sticker-scene-labels.md | 16 张表情的场景标注（七类 `典孝急乐绷麻草`） | REQ-10「重建分类」的词典基准 |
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

### REQ-6: 插件详情页配置区（`plugins.bundle.config`）

**User Story**: 作为用户，我想在插件管理里找到这个插件就能改配置，改完不用重启 DSH 就生效。

**Acceptance Criteria**:
1. GIVEN 插件已启用 WHEN 打开「插件管理 → 本插件详情页」 THEN
   系统 SHALL 在描述与 rows 之间渲染出配置区
2. GIVEN 该区块 WHEN 渲染 THEN 系统 SHALL 使用宿主传进来的 `form`（`ConfigPageForm`）
   驱动表单，SHALL NOT 手写字段列表
3. GIVEN 标记为 volatile 的字段 WHEN 保存 THEN 系统 SHALL 立即生效（无需重启 DSH）
4. GIVEN 非 volatile 字段 WHEN 保存 THEN 系统 SHALL 明确提示「需重启 DSH 生效」
5. GIVEN 宿主不提供 `form` WHEN 渲染 THEN 系统 SHALL 退化为入口卡片（不白屏），
   并显示一行说明

**Priority**: P0 · **Dependencies**: REQ-1

> ⚠️ **2026-11-24 修正**：原设计挂 `settings.section`（设置面板左侧导航），
> 实测后按主人要求**移除**。`dsh-bridge-next` 同样只用 `plugins.bundle.config` + 侧栏，
> 没挂 `settings.section` —— 那是「账号与余额 / 通用设置 / 模型」的一级列表，
> 插件挤进去像二级设置项。

**交互控件清单（插件详情页配置区）**：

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

### REQ-9: 侧栏状态入口（只读）

**User Story**: 作为用户，我想在侧边栏一眼点到桥接状态，
但**不想在这里改配置** —— 状态归状态，配置归配置。

**Acceptance Criteria**:
1. GIVEN DSH 已加载 THEN 侧边栏底部（工作区列表下、登录用户上）SHALL 出现 🐟 入口，
   位置由 `sidebar.footer.action` 提供
2. GIVEN 侧栏处于窄栏（56px）WHEN 渲染 THEN SHALL 只显示图标；宽栏 SHALL 显示「🐟 QQ 桥接」
3. GIVEN 点击入口 WHEN 操作 THEN 系统 SHALL 弹出浮层，SHALL NOT 跳转新标签页
4. GIVEN 浮层打开 WHEN 渲染 THEN 系统 SHALL 并发拉取 `/qq-bridge/status` 与 `/qq-bridge/health`，
   显示账号连接状态与组件故障
5. GIVEN 浮层内所有内容 WHEN 查看 THEN SHALL 全部**只读**，SHALL NOT 提供任何可编辑控件
6. GIVEN 浮层打开 WHEN 按 Esc 或点击遮罩空白 THEN 系统 SHALL 关闭；点击浮层内部 SHALL NOT 关闭
7. GIVEN 浮层 WHEN 渲染 THEN 配色 SHALL 只用 DSH 主题 token，SHALL NOT 写死任何颜色

**Priority**: P0 · **Dependencies**: 无

**交互控件清单（侧栏入口 + 状态浮层）**：

| 控件 | data-testid | 触发行为 | 副作用（可观察） |
|------|-------------|---------|----------------|
| 侧栏入口 | `btn-sidebar-entry` | 切换浮层开合 | `aria-expanded` 同步变化 |
| 关闭 × | `btn-dialog-close` | 关闭浮层 | 浮层消失 |
| 打开完整健康页 | `btn-dialog-health` | 新标签页打开 `/qq-bridge/health` | 新标签页出现 |
| 遮罩 | `qq-bridge-dialog-mask` | 点空白关闭 | 浮层消失 |

> **只读原则**：浮层里**不出现**输入框、开关、滑块、保存按钮。
> 改配置去插件详情页。这条是主人 2026-11-24 明确要求的。

### REQ-10: 表情数据维护动作

**User Story**: 用户可能随时在 QQ 里增删表情、改备注。我不想这些变动让归类判定越跑越偏，
也不想为修一次判定就把手写的标注全冲掉。

**Acceptance Criteria**（三个动作分开做 —— 代价差 1000 倍，不能合成一个按钮）：

1. GIVEN 点「同步表情」 WHEN 执行 THEN SHALL 从 SnowLuma 拉列表**增量**增删记录，
   SHALL NOT 触碰已有 `note` / `tags`
2. GIVEN 点「重建分类」 WHEN 执行 THEN SHALL 用**本地词典**从 `note` 重算 `tags[]`，
   SHALL NOT 调模型、SHALL NOT 改 `note`
3. GIVEN 点「重建描述」 WHEN 执行 THEN SHALL 调视觉模型重算 `note`，
   SHALL 只覆盖 `note_source='auto'` 的条目，SHALL **保留 `manual`**

**视觉模型由用户单独选**（主人 2026-11-24 定）：

4. GIVEN 配置里存在 `sticker.visionProvider` / `sticker.visionModel`
   WHEN 探测 THEN 系统 SHALL 用**这两个字段指定的模型**，SHALL NOT 用聊天模型
5. GIVEN 这两个字段留空 WHEN 探测 THEN 系统 SHALL 回退到 `llm.provider` / `llm.model`
6. GIVEN 用户选了一个**没有视觉能力**的模型 WHEN 渲染 THEN 系统 SHALL **隐藏「重建描述」**
   —— 选了不支持图片的模型就等于决定不重构
7. GIVEN 配置页呈现模型下拉 WHEN 渲染 THEN 每个选项 SHALL 标注是否支持图片
   （如「DeepSeek-V4.1-Flash · 支持图片」/「DeepSeek-V4-Pro · 不支持图片」），
   让用户在**选的时候**就知道结果
8. GIVEN 模型列表拉取失败 WHEN 渲染 THEN 系统 SHALL 显示可手动填写的输入框（不锁死）
9. GIVEN 选定模型支持图片 但 `attachments` 服务不可用 WHEN 渲染 THEN
   SHALL **隐藏**该动作 + 灰字说明「图片存储不可用」
10. GIVEN 探测失败（llm 未就绪 / 字段未声明）WHEN 渲染 THEN SHALL 按「无视觉」处理，
    并提供**手动覆盖开关**（默认关）
11. GIVEN 用户强开覆盖 WHEN 执行 THEN SHALL 尝试；真不支持时捕获 `UNSUPPORTED_CONTENT`
    并提示「模型不支持图片」，SHALL NOT 崩溃

**范围与并发**：

12. GIVEN 多账号 WHEN 触发 THEN SHALL 明确作用于哪个账号（各账号表情库完全不同）
13. GIVEN 同一账号正在执行 WHEN 再次点击 THEN 按钮 SHALL disabled
14. GIVEN 重建进行中 WHEN 群里有消息 THEN SHALL 正常处理（不阻塞消息链路）
15. GIVEN 动作完成 WHEN 显示 THEN SHALL 给出摘要（成功 N / 失败 M / 耗时）
16. GIVEN 「重建描述」 WHEN 渲染 THEN SHALL 标注预估耗时与计费说明

**Priority**: P1 · **Dependencies**: REQ-6, [005](../005-sticker-init-classify/README.md)

**交互控件清单（表情维护）**：

| 控件 | data-testid | 触发行为 | 副作用（可观察） |
|------|-------------|---------|----------------|
| 表情标注模型 | `sel-vision-model` | 选 provider + model | 选中即重算能力；不支持图片则不显示重建按钮 |
| 同步表情 | `btn-sticker-sync` | 拉列表增量合并 | 总数变化；日志「新增 N / 移除 M」 |
| 重建分类 | `btn-sticker-retag` | 本地词典重算 `tags[]` | 分类分布变化；耗时 < 1s |
| 重建描述 | `btn-sticker-redesc` | 视觉模型重算 `note` | 需先勾选；进度条推进 |
| 重建描述勾选 | `cb-sticker-redesc` | 二次确认 | 未勾选时按钮 disabled |
| 手动覆盖视觉 | `sw-sticker-force-vision` | 强制显示重建描述 | 探测失败时也能强开 |
| 账号选择 | `sel-sticker-account` | 选择作用于哪个账号 | 按钮只作用该账号 |

## Non-Functional Requirements

- WHEN 打开配置页 THEN 首屏渲染 SHALL 在 1 秒内完成
- WHEN 保存 volatile 字段 THEN 生效延迟 SHALL 小于下一轮消息的到达（即无需重启）
- WHEN 滑块拖动 THEN 底层值显示 SHALL 实时同步（不等待保存）
- WHEN 配置非法 THEN 插件 SHALL 仍能启动（降级而非崩溃）

## Constraints & Assumptions

- **volatile 字段是引用对象**：`apply()` 收到的不是原始值，是 `{ get(), [Symbol.volatile.write] }`，
  必须 `unwrap()` 一次；且 volatile **不能嵌套**在另一个 volatile 里。
- **服务就绪时序**：`settings` / `webServer` / `llm` / `attachments` 在 `apply()` 时可能未就绪
  → 延迟获取或 `ctx.inject`。
- **不 require DSH 的 primitive 包**（`@deepseek-ai/dsh-client-ui-primitives` 在本机**并不存在**，
  `dsh-bridge-next` 用它只是因为那是源码构建产物）；控件自己写。
- **配色只能量不能猜**：DSH 的 alias token 定义在 **`body`** 上（不是 `:root`），
  且 `bg-overlay` 在深色下是 `#61666b`（中灰，不是弹窗面）、`brand-primary` 是 `#f9fafb`（近白）。
  用浏览器 `getComputedStyle(document.body)` 实测，颜色**不写硬编码 fallback**。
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
- [ ] 侧栏 🐟 点开是浮层（不跳标签页），里面**全部只读**，深/浅主题都跟随
- [ ] 表情维护三个动作分开，`重建描述` 在无视觉能力时**不出现**

## Glossary

| 术语 | 定义 |
|------|------|
| 人话四件套 | 中文标题 + 一句话说明 + 推荐值 + 影响提示 |
| volatile 字段 | `.extra('volatile', true)` 的字段，改完无需重启即生效 |
| 三层继承 | 全局 → 账号 → 会话，后者覆盖前者 |
| 圈子主题 | 每个群一段话，告诉 bot「这里是什么地方」（旧版 `initialPrompt`） |
| `inputModalities` | DSH 的模型能力字段；含 `'image'` 表示该模型能看图 |
| `note_source` | 表情 `note` 的来源标记：`auto`（视觉生成）/ `manual`（人工手写） |
