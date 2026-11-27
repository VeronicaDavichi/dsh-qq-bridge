---
status: in-progress
created: 2026-11-23
priority: high
tags:
- plugin
- qq
- architecture
- rewrite
---

# 001 dsh-qq-bridge：进程内 QQ 桥接插件

> **Status**: in-progress · **Priority**: high · **Created**: 2026-11-23

## 一句话

把「要不要回、用什么语气回」从 LLM 移到代码，LLM 只做一件事 ——
**看着聊天记录说一句话**。单轮 1 次调用、0 个工具、~1 秒延迟。

## 文档导航

| 文件 | 内容 | 何时读 |
|---|---|---|
| [requirements.md](./requirements.md) | 7 条 REQ + EARS 验收标准 + 非功能需求 + 约束 | 想知道「要做什么」「怎样算做完」 |
| [design.md](./design.md) | 架构、7 个机制的技术细节、数据模型、API、决策取舍、实测底座 | 想知道「怎么做」「为什么这么做」 |
| [tasks.md](./tasks.md) | Phase 0~7 任务清单，每条带验证方法与 REQ 引用 | 想知道「还剩什么」「怎么验收」 |

## 当前进度

> **2026-11-24 阶段性收口**：001 做到这里先停。剩下的依赖别的 spec 先落地，
> 等它们做完再回来收口（见下方「待收口」）。

| 阶段 | 状态 |
|---|---|
| P0 骨架 / 连接 / 唤醒 / 回合 / 零工具 / 端到端 | ✅ 真机 QQ 群 + 私聊跑通 |
| P0 输出包装（清洗 / 分条 / 兜底） | ✅ 52 用例 |
| P0 三层判定（跟读规则 + 快问快答 + 完整回复） | ✅ 33 用例 |
| P1 上下文压缩 / 故障分级 / 标题 | ✅ 压缩已实测生效 |
| P1 复读 / 引用回复 / 人设注入 | ✅ 复读实测通过 |
| P2 工作区 / 多账号 / preset 人设 | ✅ 含回读自检 |
| P3 状态路由 | ✅ `/qq-bridge/health` · `/qq-bridge/status` |
| P1 表情系统（SQLite + 场景索引 + 发图） | ⬜ **等 005**（库/分类已落地，发送与检索未做） |
| P3 配置页 / 会话配置页 / 重启按钮 | ✅ **已由 007 / 002 交付** |
| E2E 覆盖业务流 | 🔸 配置页冒烟 ✅（7.1）；端到端对话 / 回归对照待补 |

测试现状：**单元 1149 用例全绿**；**E2E 51 passed / 0 skipped / 0 failed**（2026-11-27）。

**任务统计：23 完成 / 7 待做**（2.8 发图、5.1~5.4 向量检索、7.2 端到端、7.3 回归对照）

### 待收口（等别的 spec 做完回来做）

| 依赖 | 回来要做什么 |
|---|---|
| [005 表情初始化](../005-sticker-init-classify/README.md) | `stickerCategoriesFor` 注入真实库 → 表情「发图」落地（Task 2.8） |
| [007 配置体验](../007-config-ux/README.md) | 配置页 / 会话配置页 / 重启按钮（原 001 Task 6.3~6.5） |
| [003 MCP 技能提示](../003-mcp-skill-hints/README.md) | 会话级工具可见性的技能提示 |
| [004 记忆注入](../004-memory-recall-injection/README.md) | 记忆召回进隐藏层 |

## 关键结论（先看这三条）

1. **`assistant/message` 永远不能 replace** —— 平台硬约束，所以聊天记录必须走 `user/message`，
   而且 assistant 节点删不掉，只能靠压缩 + `/fork` 兜底。
2. **零工具必须靠 `tools.restrict`，不能靠 preset** —— `assemble()` 会把全局与 scoped 工具合并，
   实测全局 212 个、旧版 QQ 会话能看到 205 个。
3. **人设必须走 `systemPrompt.section({ complete: true })`** —— 塞进 preset 会服务冲突，
   而 `@deepseek-ai/dsh-persona` 那个包压根不存在（静默失败，模型用回编程助手人设）。

## 相关

- 旧实现：`E:\NodeProjects\qq-bridge`（单文件 12,715 行，已生产使用中，与本插件共存）
- 兄弟 spec：002 会话配置页 · 003 MCP 技能提示 · 004 记忆注入 ·
  005 表情初始化 · 006 连接层保险 · 007 配置体验 · 008 故障降级 · 009 故障可见性
- 实测数据：`docs/probe-*.md` · `docs/context-ceiling.md` · `docs/latency-analysis.md`
