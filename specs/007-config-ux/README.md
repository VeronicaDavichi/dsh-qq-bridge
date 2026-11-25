---
status: complete
completed: 2026-11-25
created: 2026-11-23
priority: high
parent: '001'
tags:
- plugin
- ux
- onboarding
---

# 007 配置体验：从 JSON 到人话

> **Status**: complete（2026-11-25）· **Priority**: high · **Created**: 2026-11-23
> **Parent**: [001 dsh-qq-bridge](../001-dsh-qq-bridge-plugin/README.md)

## 2026-11-25 收口结论

**P0 全部完成，配置页可看可改可存。**

| 阶段 | 结果 |
|---|---|
| Phase 1 字段人话化 | ✅ 3/3 |
| Phase 2 配置区 + 侧栏 | ✅ 3/3 |
| Phase 4 重启桥接按钮 | ✅ 1/1 |
| Phase 5 表情维护 | ✅ 7/7（真机 16 张全部标注成功） |
| Phase 3 会话配置页 | → **整体移交 [002](../002-session-config-view/README.md)** |
| Phase 6 控件升级 | 6.1 滑块已做（缺刻度）；6.2 → 011；6.3 **砍掉** |
| Phase 7 首次配置向导 | → 移入 [011](../011-onboarding-and-polish/README.md) |
| Phase 8 E2E | → 移入 [011](../011-onboarding-and-polish/README.md) |

**为什么这么切**：

- 会话配置页本来就有专门的 Spec（002），007 里这段是重复的。
- 向导的价值主要在「全新安装第一次」，配置已经跑通后优先级下降；
  且其中「自然语言 → 配置」那步输出难稳定断言。
- diff 预览收益不值复杂度，直接砍。

**本 Spec 已 complete 的口径**（重要，别误解）：

> `complete` 表示**本 Spec 范围内的决策全部落地、没有遗留待办** ——
> 不是「原始 28 个任务全都做了」。
>
> 具体是：
> - **做完了**：P0 的配置页、字段人话化、重启桥接、表情维护（真机跑通）
> - **正式移交**：会话配置页 → 002（那本来就是它的地盘）
> - **正式延后**：向导 / JSON 面板 / 滑块刻度 / E2E → 011
> - **正式砍掉**：配置 diff 预览
>
> 每一项都有明确去处，所以这里没有「等以后想起来再做」的悬空项。

**任务统计**：14 完成 / 12 移交或延后 / 1 部分 / 1 砍 / 0 待做。

## 一句话

旧版配置是**考试**（几百行 JSON、`0.05` 是什么意思、改错一个逗号起不来）。
这个 Spec 把它改成**对话**：向导问几个自然语言问题，日常用滑块，错了告诉你怎么修。

## 文档导航

| 文件 | 内容 | 何时读 |
|---|---|---|
| [requirements.md](./requirements.md) | 10 条 REQ + EARS 验收 + 4 张控件清单 + docs 摘要 | 想知道「要做什么」「怎样算做完」 |
| [design.md](./design.md) | 三层递进、挂载点、视觉探测、表情三动作、`volatile` 坑、数据模型 | 想知道「怎么做」「为什么这么做」 |
| [tasks.md](./tasks.md) | Phase 1~8，27 条任务，每条带 Test 与 REQ 引用 | 想知道「还剩什么」 |

## 需求一览

| REQ | 内容 | 优先级 |
|---|---|---|
| REQ-1 | 字段「人话四件套」（标题 / 说明 / 推荐值 / 影响提示） | P0 |
| REQ-2 | 自然语言 → 控件（滑块 / 开关 / 高级面板 / diff） | P2 |
| REQ-3 | 配置非法不崩溃（退回默认 + 标红 + 标黄） | P0 |
| REQ-4 | 错误消息「三件套」（发生了什么 / 原因 / 怎么修） | P1 |
| REQ-5 | 首次配置向导 5 步 | P1 |
| REQ-6 | 插件详情页配置区（`plugins.bundle.config`） | P0 |
| REQ-7 | 会话配置页（`conversation.view`）+ 三层覆盖 | P0 |
| REQ-8 | 重启桥接按钮（不重启 DSH） | P0 |
| REQ-9 | 侧栏状态入口（**只读**浮层） | P0 |
| REQ-10 | 表情数据维护（同步 / 重建分类 / 重建描述）+ 独立选视觉模型 | P1 |

## 已知约束（动手前必看）

1. **volatile 字段是引用对象**：`apply()` 收到的是 `{ get(), [Symbol.volatile.write] }`，
   必须 `unwrap()`；且 volatile **不能嵌套**在另一个 volatile 里。
2. **浏览器半必须走 `window.__ModuleLoader__.load({ id, factory })`**，不能写 ESM。
   写成 `export function apply` 的现象是「插件页和设置页都看不见，控制台也不报错」。
3. **配置区渲染宿主给的 `form`**，不手写字段列表 —— 否则字段说明要维护两份。
4. **配色只能量不能猜**：alias token 定义在 `body` 上（不是 `:root`）；
   `bg-overlay` 深色是 `#61666b`（中灰，不是弹窗面）、`brand-primary` 是 `#f9fafb`（近白）。
   颜色**不写硬编码 fallback**。
5. **表情标注模型独立选**：`sticker.visionProvider` / `visionModel` 留空才回退聊天模型。
   用户选到不支持图片的模型 → **重建描述按钮不出现**（选了就是不重构，不报错）。
6. **视觉能力要探测两项**：`inputModalities` 含 `image` **且** `attachments` 可用，
   缺一就抛 `UNSUPPORTED_CONTENT`。
7. **向导的「自动发现」必须与「手动填写」并存** —— 自动扫描易静默失败（001 的 `homeDir` 教训）。

## 与其他 Spec 的关系

| Spec | 关系 |
|---|---|
| [001](../001-dsh-qq-bridge-plugin/README.md) | 父 spec。原 Task 6.3~6.5（配置页）已搬到本 Spec 的 Phase 2~4 |
| [002](../002-session-config-view/README.md) | 会话配置页的**字段与 UI 细节**在那份；本 Spec 负责落地与 E2E |
| [005](../005-sticker-init-classify/README.md) | 表情库与归类。本 Spec 的 REQ-10 需要它先加 `note_source` 字段 |
| [009](../009-fault-visibility/README.md) | 错误消息的「三件套」与健康面板共用一套文案规范 |

## 为什么拆成四文件

原来 300 行单文件把「要什么」「怎么做」「还剩什么」混在一起。
拆完之后：需求可二值判定、设计能查到坑、任务能按 Phase 推进。

**本 Spec 无 UI 原型**（无 Figma / 妙悟 / 设计稿），所以不涉及视觉对照任务；
界面按 DSH 现有控件惯例实现，配色全部用浏览器实测的 DSH token。
