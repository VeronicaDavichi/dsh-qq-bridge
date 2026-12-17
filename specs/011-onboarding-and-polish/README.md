---
status: planned
created: 2026-11-25
priority: medium
parent: '001'
tags:
  - plugin
  - ui
  - onboarding
---

# 011 首次配置向导 + 配置体验补完

> **Status**: planned · **Priority**: medium · **Created**: 2026-11-25
> **来源**: 007 收口时移出的未做项

## Overview

### 这个 Spec 装什么

007（配置体验）2026-11-25 收口时，把「配置已经能用了、但锦上添花没做完」的
部分集中到这里，避免 007 无限拖长。

**007 当前状态**：P0 的 REQ-1/2/6/8/9/10 已完成，配置页可看可改可存。

### 从 007 移过来的（不是新增需求）

#### ① 首次配置向导（原 007 Phase 7，5 个任务）

原 Task 7.1 ~ 7.5。**为什么延后**：

- 配置已经跑通，向导的主要价值是「全新安装第一次」，不是日常
- Task 7.4「自然语言 → 配置」效果不确定（要靠 LLM 翻译，输出难以稳定断言）
- Task 7.2 的自动发现要扫 SnowLuma 的 `config/onebot_*.json`，强依赖真实部署形态

做的时候建议顺序：7.1（骨架 + 未配置检测，纯函数可测）→ 7.2 → 7.3 → 7.5 → 7.4。
**7.4 建议最后做，且允许砍**。

#### ② 高级面板（原 007 Task 6.2）

折叠区展示完整配置 JSON（`unwrap()` 之后的值），只读 + 可粘贴覆盖。

**为什么延后**：不是 P0。日常改配置用不着看原始 JSON，
真要排查时 `/qq-bridge/config` 接口也能拿到。

#### ③ 滑块刻度（原 007 Task 6.1 的剩余部分）

滑块**已经做了**（`type: 'range'` + 百分比实时显示），只差刻度文案
「安静 / 正常 / 活跃」。约 20 分钟。

#### ④ E2E 用例（原 007 Phase 8，3 个 spec）

原 Task 8.1 / 8.2 / 8.3。

**注意**：8.1 里有一部分已经能测了（配置能存、人设卡增删、表情面板渲染），
那部分应该**尽快补上**，因为它锁的是已经完成的功能。剩下依赖向导的要等 ① 做完。

### 从 007 砍掉的

**原 Task 6.3 配置 diff 预览** —— 不做。理由：保存前看差异是好功能，
但当前「改哪项 → 点保存」的流程已经很直白，diff 面板的复杂度（要算
嵌套对象的差异 + 渲染）不值这个收益。真需要时再开 spec。

## 继承的技术前提（007 已实测，别重复踩）

| 事实 | 出处 |
|------|------|
| `conversation.view` 是 list、scope=session、注册参数 `{id, order, label}` | 007 Task 3.2 的插槽核查；它下面挂着 `conversation.chat.flow` 和 `conversation.trajectory.images`，说明它就是「Chat / 轨迹」这些整页视图的注册点 |
| 视图是「一次显示一个」的整页切换，不是并排 Tab | 同上，purpose 写的是 `rendered one at a time` |
| 配置**已经**改由 DSH settings 管理，界面能存 | 提交 `85d27d3`。profile patch 里不能再 insert qq-bridge entry，否则 `settings.update` 会被拒 |
| 配置可写的前提：entry 由 bundle 建，不由 profile patch 建 | 同上。`package.json` 的 `dsh.profile.bundles` 里要有 `@VeronicaDavichi/dsh-qq-bridge` |
| 配置保存的落盘位置就是 `cordis.patch.yml` | settings.update 的持久化目标 |
| `server` 段不是 volatile，热改会被拒 | 实测错误：`Config field "server" is not volatile`。它要重启才生效 |
| 系统 DPR 可能是 1.1，`element.screenshot()` 会裁掉底部约 30px | 用 `page.screenshot({clip})` 多留余量 |

## 建议的最小启动范围

如果只做一件事，做 **③ 滑块刻度 + ④ 里的「配置能存」E2E** —— 半天内能完成，
且都是在**锁已有功能**，风险最低。

向导（①）建议单独排期。
