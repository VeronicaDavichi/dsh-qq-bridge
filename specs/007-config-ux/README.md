---
status: planned
created: 2026-11-23
priority: high
parent: '001'
tags:
- plugin
- ux
- onboarding
---

# 007 配置体验：从 JSON 到人话

> **Status**: planned · **Priority**: high · **Created**: 2026-11-23
> **Parent**: [001 dsh-qq-bridge](../001-dsh-qq-bridge-plugin/README.md)

## 一句话

旧版配置是**考试**（几百行 JSON、`0.05` 是什么意思、改错一个逗号起不来）。
这个 Spec 把它改成**对话**：向导问几个自然语言问题，日常用滑块，错了告诉你怎么修。

## 文档导航

| 文件 | 内容 | 何时读 |
|---|---|---|
| [requirements.md](./requirements.md) | 8 条 REQ + EARS 验收 + 控件清单 + docs 摘要 | 想知道「要做什么」「怎样算做完」 |
| [design.md](./design.md) | 三层递进、控件映射、向导时序、`volatile` 坑、数据模型 | 想知道「怎么做」「为什么这么做」 |
| [tasks.md](./tasks.md) | Phase 1~7 任务清单，每条带验证与 REQ 引用 | 想知道「还剩什么」 |

## 已知约束（动手前必看）

1. **volatile 字段是引用对象**：`apply()` 收到的是 `{ get(), [Symbol.volatile.write] }`，
   必须 `unwrap()`；且 volatile **不能嵌套**在另一个 volatile 里。
2. **表单由 `settings.describe()` 驱动**，不手写字段列表 —— 否则字段说明要维护两份。
3. **不 require DSH 的 primitive 包**，升级时会炸；控件自己写，主题用 `--dsw-alias-*`。
4. **向导的「自动发现」必须与「手动填写」并存** —— 自动扫描易静默失败（001 的 `homeDir` 教训）。

## 与其他 Spec 的关系

| Spec | 关系 |
|---|---|
| [001](../001-dsh-qq-bridge-plugin/README.md) | 父 spec。原 Task 6.3~6.5（配置页）已搬到本 Spec 的 Phase 2~4 |
| [002](../002-session-config-view/README.md) | 会话配置页的**字段与 UI 细节**在那份；本 Spec 负责落地与 E2E |
| [005](../005-sticker-init-classify/README.md) | 「少发点表情」滑块对应的 `sticker.rate` 由它定义 |
| [009](../009-fault-visibility/README.md) | 错误消息的「三件套」与健康面板共用一套文案规范 |

## 为什么拆成四文件

原来 300 行单文件把「要什么」「怎么做」「还剩什么」混在一起。
拆完之后：需求可二值判定、设计能查到坑、任务能按 Phase 推进。

**本 Spec 无 UI 原型**（无 Figma / 妙悟 / 设计稿），所以不涉及视觉对照任务；
界面按 DSH 现有控件惯例实现。
