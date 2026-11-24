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

| 阶段 | 状态 |
|---|---|
| P0 骨架 / 连接 / 唤醒 / 回合 / 零工具 / 端到端 | ✅ 已跑通（真机 QQ 群 + 私聊） |
| P1 上下文压缩 / 故障分级 / 标题 | ✅ 已完成（压缩已实测生效） |
| P2 工作区 / 多账号 / preset 人设 | ✅ 已完成 |
| P3 状态路由 | ✅ 已完成（`/qq-bridge/health` · `/qq-bridge/status`） |
| P1 表情系统（SQLite + 场景索引） | ⬜ 未开始 |
| P3 配置页 / 会话配置页 / 重启按钮 | ⬜ 未开始 |
| E2E（Playwright） | ⬜ 未开始 |

测试现状：**139 用例 / 12 文件全绿**（`npm test`）。

## 关键结论（先看这三条）

1. **`assistant/message` 永远不能 replace** —— 平台硬约束，所以聊天记录必须走 `user/message`，
   而且 assistant 节点删不掉，只能靠压缩 + `/fork` 兜底。
2. **零工具必须靠 `tools.restrict`，不能靠 preset** —— `assemble()` 会把全局与 scoped 工具合并，
   实测全局 212 个、旧版 QQ 会话能看到 205 个。
3. **压缩阈值必须按 `contextWindow` 百分比** —— 1M 窗口永不触发，8k 窗口一碰就爆；
   写死条数两头都不对。

## 相关

- 旧实现：`E:\NodeProjects\qq-bridge`（单文件 12,715 行，已生产使用中，与本插件共存）
- 兄弟 spec 的规划文档：002 会话配置页 · 003 MCP 技能提示 · 004 记忆注入 ·
  005 表情初始化 · 006 连接层保险 · 007 配置体验 · 008 故障降级 · 009 故障可见性
- 实测数据：`docs/probe-*.md` · `docs/context-ceiling.md` · `docs/latency-analysis.md`
