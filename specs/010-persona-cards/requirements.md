---
status: draft
created: 2026-11-24
phase: requirements
parent: '007'
tags:
- plugin
- ux
- persona
---

# REQ: 人设卡

> **Status**: draft · **Created**: 2026-11-24
> **Parent**: [007 配置体验](../007-config-ux/README.md)

## Overview

现在「全局人设」是一个多行文本框（`llm.personaPrefix`）。问题：

- 只能有一份。想试两种风格，只能**覆盖**掉旧的（粘贴前先自己备份）
- 换回去很难（谁记得上次那版写了什么）
- 一个插件挂两个账号想各演一个角色时，只能靠 `accounts[].personPrefix` 再抄一遍

**这不是配置，是「每次改人设都在赌博」。**

**目标**：人设变成**可命名的多份作品** —— 新建、编辑、删除、选中，
每份都是一个能直接用编辑器打开、能被 git 跟踪的 `.md` 文件。

**不做什么**：❌ 不做模板库（先留位置）❌ 不做版本历史（用 git）
❌ 不做可视化编辑器（就是 markdown）

## 0. 项目文档摘要（docs/ 全量扫描）

### 0.1 架构与流程

| 文件 | 内容要点 | 本 Spec 使用方式 |
|------|---------|---------------|
| docs/architecture.md | 人设注入走 `systemPrompt.section({ complete: true })` | 卡片内容最终喂给这个入口 |
| docs/dev-guide.md | volatile 字段是引用对象；服务就绪时序 | 配置新增字段的实现约束 |

### 0.2 数据真相

| 文件 | 内容要点 | 本 Spec 使用方式 |
|------|---------|---------------|
| docs/db-schema/README.md | 数据归属三分：DSH 自带 / 插件 SQLite / 凭据 | 人设卡归「插件文件」，不进 SQLite |
| docs/standards/data.md | Unix ms 存时间、刻意不落盘的运行态 | 卡片元信息的存法 |

### 0.3 API 契约

| 文件 | 内容要点 | 本 Spec 使用方式 |
|------|---------|---------------|
| docs/api-contracts/README.md | 只有只读状态路由 | 卡片读写走 007 已建的 `/qq-bridge/config` 同族路由 |

### 0.4 适用规范

| 文件 | 关键约束 | 影响任务 |
|------|---------|---------|
| docs/standards/coding.md | 中文注释；故障不上公屏 | 全部代码任务 |
| docs/standards/data.md | 不用 SQLite 存「用户作品」 | 决定存 md 文件 |
| docs/standards/operations.md | 发布清单 | 目录创建与权限 |

### 0.5 参考资料

| 文件 | 内容要点 | 本 Spec 使用方式 |
|------|---------|---------------|
| docs/sticker-scene-labels.md | 场景化描述的写法范例（16 张表情的 note） | 卡片正文的写作风格参考 |
| docs/references/README.md | 外部依赖表（SnowLuma / OneBot / DSH 源码） | 确认人设卡不引入新外部依赖 |
| （不用）docs/sticker-review/ | 16 张真实表情素材 + manifest | **本 Spec 不涉及** —— 表情归 005，人设卡只处理文本 |
| （不用）docs/probe-logs/ | 宿主能力探测的原始日志 | **本 Spec 不涉及** —— 无新的平台能力要探

## Requirements

### REQ-1: 卡片以 markdown 文件落盘

**User Story**: 作为用户，我想能直接用编辑器打开人设、用 git 跟踪它的改动，
而不是被关在某个数据库里。

**Acceptance Criteria**:
1. GIVEN 保存一张卡片 WHEN 落盘 THEN 系统 SHALL 在
   `<profileDir>/qq-bridge/personas/<名字>.md` 写一个**纯 UTF-8 markdown 文件**，
   SHALL NOT 写进 SQLite
2. GIVEN 卡片文件 WHEN 用任意编辑器打开 THEN 内容 SHALL 就是用户保存的 markdown 原文
3. GIVEN `personas/` 目录不存在 WHEN 首次保存 THEN 系统 SHALL 自动创建（含父目录）
4. GIVEN 用户手动往目录里放了 `.md` WHEN 刷新列表 THEN 系统 SHALL 把它当作一张卡片列出
5. GIVEN 用户手动删了某个 `.md` WHEN 刷新 THEN 该卡片 SHALL 从列表消失，
   且 SHALL NOT 报错

**Priority**: P0 · **Dependencies**: 无

### REQ-2: 卡片命名与安全

**User Story**: 作为用户，我想给人设起中文名（「毒舌鱼」），但也不想因为名字里带个 `/`
就把文件写到别的地方去。

**Acceptance Criteria**:
1. GIVEN 用户输入卡片名 WHEN 保存 THEN 文件名 SHALL 由名字安全化而来：
   去掉路径分隔符与非法字符、去首尾空白、限长 64 字符
2. GIVEN 名字安全化后为空 WHEN 保存 THEN 系统 SHALL 拒绝并提示「名字不能为空」
3. GIVEN 名字与已有卡片重复 WHEN 保存 THEN 系统 SHALL 提示「已存在同名卡片」（不静默覆盖）
4. GIVEN 名字含 `..` 或绝对路径 WHEN 保存 THEN 系统 SHALL 拒绝（防目录穿越）
5. GIVEN 卡片内容超过 64KB WHEN 保存 THEN 系统 SHALL 拒绝并提示上限

**Priority**: P0 · **Dependencies**: REQ-1

### REQ-3: 新建 / 编辑 / 删除

**User Story**: 作为用户，我想新建一张卡片、点开改、不需要了删掉，
整个过程都在配置页里完成，不用去翻文件管理器。

**Acceptance Criteria**:
1. GIVEN 点「新建人设」 WHEN 操作 THEN 系统 SHALL 展开一个编辑区：
   名字输入 + 大号 markdown 文本框 + 保存/取消
2. GIVEN 点某张已保存的卡片 WHEN 操作 THEN 系统 SHALL 载入它的内容进同一个编辑区
3. GIVEN 编辑已有卡片并保存 WHEN 落盘 THEN 系统 SHALL 覆盖同一个文件
4. GIVEN 删除卡片 WHEN 确认 THEN 系统 SHALL 删除文件；
   若它正是当前默认人设 THEN 默认人设 SHALL 变为空并提示重新选
5. GIVEN 编辑区有未保存改动 WHEN 点别的卡片 THEN 系统 SHALL 提示会丢失改动

**Priority**: P0 · **Dependencies**: REQ-1, REQ-2

### REQ-4: 初选规则（1 张自动 / 多张必选）

**User Story**: 作为用户，我只有一张人设时不想再点一次「选它」；
但有多张时我**必须**明确指定默认，免得我以为在用 A 其实在用 B。

**Acceptance Criteria**:
1. GIVEN 目录里**恰好 1 张**卡片 WHEN 加载人设 THEN 系统 SHALL **自动使用它**，
   无需配置任何字段
2. GIVEN 目录里**多于 1 张**卡片 且 未指定默认 WHEN 加载人设 THEN
   系统 SHALL 用内置兜底人设，并在配置页/健康页**明确标出「还没选默认人设」**
3. GIVEN 多于 1 张 且 已指定默认 WHEN 加载人设 THEN 系统 SHALL 用那张
4. GIVEN 指定的默认卡片文件不存在 WHEN 加载 THEN 系统 SHALL 退回内置兜底并记录警告
5. GIVEN 目录里 0 张卡片 WHEN 加载 THEN 系统 SHALL 用内置兜底（现状行为不变）

**Priority**: P0 · **Dependencies**: REQ-1

### REQ-5: 加载优先级

**User Story**: 作为挂多个账号的人，我想让账号 A 演毒舌鱼、账号 B 演正经助手，
而不是所有账号共用同一张脸。

**Acceptance Criteria**:
1. GIVEN 账号级指定了卡片 `accounts[].personaCard` WHEN 加载 THEN SHALL 优先用它
2. GIVEN 账号级没指定 WHEN 加载 THEN SHALL 用全局默认 `persona.defaultName`
3. GIVEN 全局默认也没设 WHEN 加载 THEN SHALL 按 REQ-4 的「1 张自动」规则
4. GIVEN 以上都没有 WHEN 加载 THEN SHALL 用 `DEFAULT_PERSONA` 内置兜底
5. GIVEN 任一层指定的文件读不出来 WHEN 加载 THEN SHALL 记日志 + 继续降级，SHALL NOT 崩溃

**Priority**: P0 · **Dependencies**: REQ-4

### REQ-6: 配置页 UI

**User Story**: 作为用户，我想在配置页里横向看到我存过的所有人设，
点一张就能改，而不是翻下拉框。

**Acceptance Criteria**:
1. GIVEN 配置页人设区 WHEN 渲染 THEN 已保存卡片 SHALL 以**横向一栏**排列展示
   （每张显示名字，当前默认那张有标记）
2. GIVEN 点「新建」 WHEN 渲染 THEN SHALL 展开大号编辑区（可滚动，`min-height` 不小于 200px）
3. GIVEN 卡片列表 WHEN 渲染 THEN 每张 SHALL 有「编辑」与「删除」入口
4. GIVEN 多张卡片 WHEN 渲染 THEN SHALL 有「设为默认」操作
5. GIVEN 只有 1 张卡片 WHEN 渲染 THEN SHALL 显示「只有一张，已自动使用」的说明
6. GIVEN 保存成功 WHEN 操作 THEN 列表 SHALL 立即刷新出新卡片（不要求手动刷新页面）
7. GIVEN 配置页 WHEN 渲染 THEN 所有控件样式 SHALL 只用 DSH 主题 token

**Priority**: P0 · **Dependencies**: REQ-3, REQ-4

## Non-Functional Requirements

- WHEN 读取卡片列表 THEN 延迟 SHALL 小于 100ms（本地目录扫描）
- WHEN 保存卡片 THEN 写入 SHALL 是原子的（先写临时文件再 rename，防写一半断电）
- WHEN 卡片目录不可写 THEN 系统 SHALL 报人话错误，SHALL NOT 让配置页整页失败

## Constraints & Assumptions

- **不做旧数据兼容**：主人明确「根本没有旧数据」。`accounts[].personPrefix` 直接删，
  不写迁移逻辑。
- **`llm.personaPrefix` 保留**：作为「还没建卡片时的手写临时兜底」，
  优先级低于所有卡片。这样只想快速试一句话的人不必先建文件。
- **不做模板库**：`personas/` 目录用户可自己丢文件进去，代码不内置模板。
- **假设**：profile 目录可写（配置本身就写在那里）。

## Success Criteria

- [ ] 新建一张「毒舌鱼」，保存后 `personas/毒舌鱼.md` 出现，内容与粘贴的一字不差
- [ ] 只有一张卡片时不配置任何字段，机器人立刻用上它
- [ ] 加到两张后，未指定默认 → 配置页标红提示，机器人退回内置人设
- [ ] 指定默认后，两个账号能各用不同卡片
- [ ] 用 VS Code 直接改 `.md` 文件，重启 DSH 后生效
- [ ] 删掉文件后配置页列表自动少一张，不报错

## Glossary

| 术语 | 定义 |
|------|------|
| 人设卡 | 一份命名的 markdown 文件，内容会作为 system prompt 的人设段 |
| 初选 | 在没有任何指定时，系统决定用哪张卡片的规则（1 张自动 / 多张必选） |
| `persona.defaultName` | 全局默认卡片名 |
| `accounts[].personaCard` | 账号级覆盖的卡片名 |
