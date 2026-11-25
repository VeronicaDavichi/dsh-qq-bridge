---
status: in-progress
created: 2026-11-24
started: 2026-11-25
priority: high
parent: '007'
tags:
- plugin
- ux
- persona
---

# 010 人设卡：多份 markdown，可命名可选中

> **Status**: in-progress · **Priority**: high · **Created**: 2026-11-24 · **Started**: 2026-11-25
> **Parent**: [007 配置体验](../007-config-ux/README.md)

## 一句话

现在全局人设只能在一行文本框里塞一段话。改成**多份 markdown 卡片**：
新建时起个名、粘贴 markdown、保存；已保存的卡片横向排成一栏，点一张进去改。
**只有一张就自动用它，有多张就必须指定默认** —— 避免「我以为它在用 A，其实在用 B」。

## 文档导航

| 文件 | 内容 | 何时读 |
|---|---|---|
| [requirements.md](./requirements.md) | 6 条 REQ + EARS 验收 + 控件清单 | 想知道「要做什么」 |
| [design.md](./design.md) | 存储位置、命名与安全、加载优先级、与现有 personaPrefix 的关系 | 想知道「怎么做」 |
| [tasks.md](./tasks.md) | Phase 1~4，任务与验证 | 想知道「还剩什么」 |

## 关键决策（动手前必看）

1. **存 md 文件，不存数据库** —— 人设是「作品」，用户会想直接打开编辑、用 git 跟踪、发给别人。
   塞进 SQLite 反而剥夺了这些能力。
2. **放 profile 目录，不放插件目录** —— 插件是 symlink 到开发目录，放插件目录会让多个 profile
   共享同一批人设，互相污染。
3. **不做旧数据兼容** —— 主人 2026-11-24 明确：根本没有旧数据。
   所以 `accounts[].personPrefix` 可以直接删，不写迁移。
4. **初选规则必须是「1 张自动 / 多张必选」** —— 多张时如果偷偷用第一张，
   用户排查「为什么它说话不对味」会疯掉。宁可在配置页标红「还没选默认人设」。
5. **模板先不做** —— 留了位置（`personas/` 目录可以手放），但代码不内置。

## 与其他 Spec 的关系

| Spec | 关系 |
|---|---|
| [007](../007-config-ux/README.md) | 父 spec。人设卡是 007「全局人设」那一栏的展开 |
| [001](../001-dsh-qq-bridge-plugin/README.md) | 人设注入机制（`systemPrompt.section({ complete: true })`）在那份 design 里 |
