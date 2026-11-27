
## 2026-11-27 收尾记录

### 🚧 配置页在这个 DSH 版本里**打不开**（007 遗留，影响 010 的 UI 验证）

**现象**：`QQBridgeConfigPanel`（`view: 'page'` 的那个 slot）没有任何可达入口。
所以「人设卡管理」区块、`btn-toggle-all`「显示全部」按钮，**在界面上点不到**。

**排查过程**（三条都验了）：

1. 启动日志本来就有警告：
   `[settings] 已请求自动配置页（⚠️ 实测本版本不生成可见页面，见代码注释）`
2. 侧栏那个「QQ 桥接」按钮（`data-testid="btn-sidebar-entry"`）点开的是
   **002 的会话配置弹框**（`qq-bridge-dialog` / `session-config`），不是全局配置页
3. 点侧栏「插件」按钮**不导航**：点完 `page.url()` 还是 `/`，
   `body.innerText` 仍是会话列表，`data-testid` 只有 `btn-sidebar-entry` 一个

**影响**：
- 010 Task 4.1 的 UI 层 E2E 没法写（写了也只能 skip，那就是假绿）
- 010 Task 4.2 的深/浅主题截图截不到人设卡区块
- 顺带说明：**007 当时标 complete 是偏乐观的** —— 配置页代码写完了，但用户点不到

**我的处理**（不撒谎也不加戏）：
- E2E 改测**真正可达的接口层**：`/qq-bridge/personas` 的增删改查 + 安全边界（7 条，全绿）
- 主题部分保留自动化断言（`test/client.test.mjs` 的 token 白名单 / 禁硬编码色），
  截图核对明确标「未做」并写明原因
- 没有为了让 checklist 好看而写 skip 掉的假 UI 测试

**要真正修好**，需要另开一个 Spec：让 `QQBridgeConfigPanel` 挂到可达的 slot
（或给插件加一个自己的页面路由）。这是 007 的范围，不在 010 里加戏。

### 🐛 本次修掉的两个自己的 bug

**① 把 `personaCards`（多张拼接）当成了「五层里的第①层」**

`personaCards` 是 001 时期的既有功能，语义是「语气 + 禁忌 各一张**拼起来**」，
不是「从多张里**选一张**」。我一度把 `personaCards[0]` 当作账号级选择塞进
`pickPersonaName`，结果**直接跑挂 3 条既有测试**（多张拼接 / 卡片为空降级 / missing 报告）。

正确分工：`personaCard`（单值）归五层优先级；`personaCards`（多值）
是 `personaTextFor` 里的独立分支，保持拼接语义。

**② `decided.prefix` 在命中卡片时是空的**

「卡片存在但内容是空白」这条路径会掉到 ④ 层，但那时 `decided` 已经判定成
`only-one`/`account`，`prefix` 是 `''` —— 直接用它就漏掉了 ④ 层，
错误地掉到内置兜底。被既有测试 `卡片存在但内容为空 → 降级到全局` 抓到。
改成 `decided.prefix || config.llm.personaPrefix`。

### 补上的两个配置字段

五层优先级要能落地，必须有两个地方存「选了哪张」：
- `accounts[].personaCard`（第①层）
- `persona.defaultName`（第②层，`volatile`）

Task 2.1「配置字段」当时标了完成，但只交付了 `personaCards`，这两个都没有。
已补上。字段计数断言随之更新：`56 → 58`（叶子字段）、`11 → 12`（分组）、`40 → 41`（表单字段）。