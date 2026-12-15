# Skill 依赖扫描（2026-12-15）

> 场景：账号配置「长期记忆工具」选了 DSH skill 后，桥接会扫这个 skill 依赖了哪些 MCP / skill，
> 把依赖的 MCP 工具和 `skill` 工具一起放行（旧 `tools.*` 扩展照旧叠加）。

## 依赖来源（两者都支持）

### ① 显式声明（优先）

`SKILL.md` frontmatter 里加 `depends-on`（也认 `depends_on`）：

```yaml
---
name: my-skill
description: ...
depends-on:
  - mcp:apifox
  - skill:leanspec-apply
---
```

行内写法也认：`depends-on: [mcp:apifox, skill:leanspec-apply]`。

- `mcp:<server>`：依赖该 MCP server（放行它**全部已加载工具**）
- `skill:<name>`：依赖另一个 skill（同一个 `skill` 工具加载；递归继续扫它的依赖）
- 裸名字：能匹配已加载 MCP / skill 就自动推断类型，否则进「未解析」

### ② 正文启发式（兜底）

扫描 skill 的 description / whenToUse / 正文：

- 已加载 MCP 的完整工具名 `mcp__<server>__<tool>`
- 已加载 MCP 的 server 名（≥3 字符，按词边界、不区分大小写）
- 已加载工具尾名（≥6 字符且含大写/下划线/连字符，如 `getHttpEndpoint`）
- 其他已加载 skill 名（kebab-case 整词）

显式声明优先：同一 `kind:name` 同时被显式与启发式命中时记显式。

## 递归与防环

- 依赖的 skill 会继续扫描（BFS，默认最多 8 层）
- 已访问的 skill 不重复扫；依赖回到已访问路径上的 skill 会记进 `cycles` 并停止
- 每个依赖带 `from` 来源链（例如 `['root', 'helper']`）和 `via`（explicit / server-name / tool-name / skill-name）

## 运行时行为

- 依赖 MCP **已加载**：放行该 server 的全部工具（所有 `mcp__<server>__*`）
- 依赖 skill 已加载：放行 `skill` 工具（和 skill 本体共用同一个工具；目录里其他 skill 也会可见）
- MCP / skill **未加载**：进「未解析」，日志与配置页提示，不假装能放行
- 依赖扫描失败（比如 skill 正文读不到）：若 `skill` 工具可用仍放行 `skill` 工具本身

## 入口

- `agent/created`：每次 agent 创建/重载时扫一遍，依赖工具并入 `tools.restrict({ allow })`
- `GET /qq-bridge/skill-deps`：配置页「扫描依赖」按钮调用，返回各账号 skill 的依赖清单
- `POST /qq-bridge/reload-agents` `{account}`：配置页「加载」按钮调用，重载该账号 agent（保留会话记录）

## profile 级启用 skill（必需的 profile 配置）

`@deepseek-ai/dsh-web-app` 默认把根作用域的 `skill-filesystem`（本地 skill 发现）与 `tool-skill`
（`skill` 工具 + 目录）设为 `disabled: true`，只让各 preset 自己挂——没有 preset 的 QQ 会话就摸不到 skill。
在目标 profile 的 `cordis.patch.yml` 末尾重启用这两行即可（qqtest 已启用）：

```yaml
- id: skill-filesystem
  disabled: false
- id: tool-skill
  disabled: false
```

改完重启该 profile；DSH 合成配置里根上的两行应显示 `disabled: false`。
skill 文件默认来自 `~/.dsh/skills/<name>/SKILL.md`（也可给 `skill-filesystem` 加 `config.customSkillDirs`）。

## 代码位置

- `src/skill-deps.js`：纯解析/启发式/递归（`parseFrontmatterDeps` / `heuristicDeps` / `resolveSkillDependencies`）
- `index.js`：agent/created 接线 + `/qq-bridge/skill-deps` + `/qq-bridge/reload-agents`
- `client/client.js`：配置页「长期记忆工具（加载 / 依赖扫描）」面板
- 测试：`test/skill-deps.test.mjs`、`test/plugin-boot.test.mjs`
