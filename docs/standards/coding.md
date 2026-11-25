# 编码规范

> 本项目技术栈：Node.js ≥ 22（ESM）、DSH Host 插件（Cordis）、schemastery 配置。
> 无构建步骤，无 TypeScript，无 bundler。

## 命名

- 目录 / 文件：`kebab-case`（`hidden-context.test.mjs`、`web-routes.js`）
- 模块导出函数：`camelCase`（`evaluateWake`、`buildVisibleMessage`）
- 导出的类：`PascalCase`（`SnowLumaTransport`、`BridgeServer`、`FaultReporter`）
- 常量：`UPPER_SNAKE_CASE`（`MAX_PENDING`、`WARN_PREFIX`）
- 私有字段 / 方法：前缀下划线（`this._healthTimer`、`_connectOnce()`）
- 测试文件：`<被测模块>.test.mjs`，与被测文件同名
- 配置字段：`camelCase`，DSH 侧用 `schemastery` 的 `.description()` 给中文说明

## 代码格式

- 缩进：2 空格
- 引号：单引号；需要插值时用反引号
- 分号：**写**（每条语句结尾加分号）
  > ⚠️ 2026-11-25 更正：本文档原写「不写」，但**与事实相反** ——
  > 实测 `index.js` 646 处、`web-routes.js` 91 处、`sticker-db.js` 69 处都在写。
  > 按「代码即事实」改回「写」，避免后来人（包括 AI）照错误规则写出不一致的代码，
  > 也避免有人为了「遵守规范」去批量删 800 多处已有的分号。
  > **教训**：规范文档要跟着代码走，发现矛盾以代码现状为准并立即修正文档。
- 单行最大宽度：约 100 字符（软约束，按可读性调整）
- 无 Lint 工具；靠 `node --check <file>` 做语法门禁
- 无格式化工具；改动时保持周边风格

## 注释

- **中文注释为主**，因为配置说明、错误提示、文档都是中文
- 公开函数写 JSDoc（`@param` / `@returns`），特别是纯函数模块
- **必须注释的三类地方**：
  1. 踩过的平台坑（写清「为什么会踩」「现象是什么」），例如
     `// ⚠️ ctx.effect(callback) 会执行 callback，返回值才是清理函数`
  2. 反直觉的取值（为什么 75%→30% 而不是 50%）
  3. 与平台契约相关的硬约束（`sourceEventSeqs` 必须覆盖所有被遮蔽节点）
- `TODO` / `FIXME` 需带上下文：`// TODO(表情): P1 才做，见 tasks.md Task 5.1`

## 错误处理

- **故障不上公屏**：任何异常只能进日志与 `/qq-bridge/health`，**绝不发进 QQ 群**
- 分层：
  - 连接层故障 → `FaultReporter.report('snowluma', ...)`，静默重连
  - LLM 故障 → `report('llm')`，可通知紧急联络人
  - 数据/嵌入故障 → 降级（当没记忆 / 退回倒排），并上报
- 禁止：空 `catch {}` 吞异常。允许的例外是**明确的「已释放/重复调用」**场景，
  且必须写注释说明为什么可以吞
- 异步入口统一 `void fn().catch(...)`，防止 unhandledRejection
- 降级不能让插件起不来：端口占用、路由冲突、服务未就绪都要「记日志 + 继续」

## 日志

- 统一前缀 `[qq-bridge]`，多账号再加 `[<QQ号>]`
- 关键阶段都有可 grep 的标记：
  `[transport]` `[fault]` `[agent]` `[turn]` `[read]` `[compact]` `[web]` `[title]` `[workspace]`
- 级别靠语义区分（无级别字段）：正常流程 `log`，异常也 `log` 但带「失败/异常」字样
- **禁止出现在日志里**：`httpToken` / `wsToken` / Cookie 明文
- 诊断日志可以啰嗦，但要能回答「为什么这条消息没被处理」——
  `[in] ... 不在白名单，忽略（账号级：[...]，全局：[...]）` 就是为此存在

## 测试

- 跑法：`npm test`（顺序执行 `test/*.test.mjs`，任一失败即中断）
- 风格：自研极简 runner（`t(name, fn)` + 手动计数），不用 jest/vitest
- **每个断言都要能说清「防的是什么回归」**，测试名写清场景而非函数名
- 纯函数优先：能不开服务就不开（例外：`server.test.mjs` 必须真监听端口才能测鉴权）
- 时序类逻辑必须用 mock session 覆盖边界（见 `test/turn.test.mjs`）
