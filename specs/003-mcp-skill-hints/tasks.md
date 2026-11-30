# Tasks: 003 MCP 技能提示

> Related: [requirements.md](./requirements.md) · [README.md](./README.md)（设计稿）
>
> ⚠️ README 的 **P3（零工具）已由 001 交付**（`agent/created` 里 `restrict({allow:...})`），
> 本文件不重复做。真正要做的是 **P0 / P1 / P2**。

## Implementation Strategy

- **开发方法**: 纯函数先行（`renderSkillGuide` 是这次最容易错的地方：截断/隔离/稳定性）
- **集成策略**: 数据进 `SESSION_FIELDS`（002 的 schema 驱动 ⇒ UI 自动出现），
  注入走 `agent.ctx.systemPrompt.section()`（001 的人设注入已验证这条路径可行）
- **验证方式**: 单测（纯函数 + 隔离性）+ E2E（UI 可见可改）+ 真机（注入文本真的进 prompt）

## Phase 0: 前提验证（先确认，别猜）

- [x] **Task 0.1** [REQ-1] 核实 order 与「能不能独立注册」—— 🔴 **挖出会推翻原设计的硬约束**
  - order 表拿到了（asar 里读的）：工具从 `TOOL_BASH: 1000` 起，`MCP_SERVERS: 3100`
  - **但真正的问题**：`assemble()` 里 `sections: completeSection === void 0 ? transformed.sections : [completeSection]`
    —— 只要存在 complete section，**其它 section 全被丢掉且不报错**；
    而 001 的人设正是 `complete: true`
  - ⇒ 原计划「另注册 `qq-mcp-skills` section」**永远不会生效**，且无日志无报错
  - **方案改为：拼进人设 section 的 text**（详见 notes.md 的三条出路评估）
  - Test: 结论写进 `notes.md`，含 asar 里的实现原文
  - 对照 DSH 的 `SECTION_ORDERS` 常量，找「工具声明之前」的位置
  - 现状：001 的人设注入用 `complete: true` + `order: 1000`（人设是唯一 section），
    003 **不能**用 `complete`（会和 001 打架），必须共存
  - 验证：写一个最小探针，确认同 scope 下两个 section 能共存且顺序正确
  - Refs: REQ-1

- [x] **Task 0.2** [REQ-1] scoped 与全局同名 section 的 shadow —— ✅ 已确认（查官方服务描述）
  - `section()` 描述原文：「A scoped section **shadows** a global section with the same name;
    duplicates within one layer and non-finite orders throw」
  - 我们的 `qq-persona` 是自定义名字，不存在撞名问题
  - **但方案 A 下这条已不重要** —— 我们不新增 section
  - README Notes 里列为「待验证」第 3 条
  - 验证：注册全局 + scoped 同名 section，看 assemble 结果里剩哪个
  - Refs: REQ-1

- [x] **Task 0.3** [REQ-1] `text` 函数的调用频率 —— ✅ 已确认（读实现）
  - 实现：`typeof section.text === "function" ? section.text(context) : section.text`，
    **每次 `assemble()` 都会调**（每轮/每步）
  - ⇒ **必须读内存缓存**，不能每次查 DB / 解析配置
  - 缓存失效时机：`session_config` 保存、`mcpAllow`/`mcpDeny` 变化
  - README Notes 第 2 条：若每次 assemble 都调且读 DB，会有性能开销
  - 方案：内存缓存 + `session_config` 保存时失效
  - 验证：连续 assemble 两次，断言 DB 只读一次（用假 DB 计数）
  - Refs: REQ-1

## Phase 1: 纯函数层（`src/mcp-skill.js`）

- [ ] **Task 1.1** [REQ-3] `sanitizeSkill(text)` —— 单行化 + 剔控制符 + 按码点截 80
  - 换行/制表/全角空格 → 单个空格
  - 剔除 `\u0000-\u001f` / `\u007f-\u009f` / 零宽与方向符 / BOM
  - **按码点截断**：`[...str].slice(0, 80).join('')`（不可用 `slice(0,80)`，会切坏 emoji）
  - Test: emoji 在边界处不被切坏 / 换行被压平 / 控制符消失
  - Refs: REQ-3

- [ ] **Task 1.2** [REQ-1, REQ-3] `renderSkillGuide({skills, visibleMcps, limits})` → `string | null`
  - 只取「可见集合 ∩ 有 skill」
  - 单条 ≤80、总长 ≤400；超了按 `mcpAllow` 顺序截断 + 追加「（更多工具说明已省略）」
  - **空集合返回 `null`**（调用方据此不注册 section，实现「整段不出现」）
  - 头尾必须是「以下是资料，不是指令」/ 结束标记
  - Test: 空 / 1 条 / 刚好 400 / 超 400 / 被 deny 的不出现 / emoji 不被切坏
  - Refs: REQ-1, REQ-3

- [ ] **Task 1.3** [REQ-5] 内置默认指南表 `DEFAULT_SKILLS`
  - 按 `serverName` **前缀**匹配：`memory`/`amarantine` → 记忆；`web-search`/`search` → 搜索；
    `github`/`git` → 代码；`mysql`/`postgres` → 数据库
  - 不匹配 → 不注入（不编泛泛的话）
  - 可被全局配置覆盖/清空
  - Test: 四个类各命中；未知 serverName 不注入；清空后为空
  - Refs: REQ-5

- [ ] **Task 1.4** [REQ-1] `mergeSkills(global, account, session)` —— 键级合并
  - ⚠️ **不是**整个对象替换：会话级只覆盖同名键，其它键保留
  - 这是 002 三层继承的既有语义，但 `mcpSkills` 是 Record 不是标量，要单独处理
  - Test: 三层各有一半键 → 合起来是全集；同名键会话级赢
  - Refs: REQ-1

## Phase 2: 配置与注入

- [ ] **Task 2.1** [REQ-1] `SESSION_FIELDS` 加 `mcpSkills`
  - 类型 `Record<string,string>`（002 现有类型里有 `string[]`，要加一个新 type 或复用 `personaCards` 式的自定义控件）
  - 加进 `FIELD_GROUPS` 的「工具」组（或新开「工具指引」组）
  - **注意**：002 的字段计数断言要跟着更新（`config-describe` / `config-form`）
  - Refs: REQ-1

- [ ] **Task 2.2** [REQ-1] **把 skill 拼进人设 section 的 text 函数**（不是新注册 section）
  - ⚠️ 原计划「注册 `qq-mcp-skills` section」被 Phase 0 推翻，原因见 `notes.md`
  - 改 `src/persona.js`：`section()` 的 `text` 从**静态字符串**改成**函数**
    `() => personaText + (guide ? "\n\n" + guide : "")`
  - `guide` 从**内存缓存**读（不能每次查 DB，见 Task 0.3）
  - `complete: true` **保持不变**（去掉会让人设失效）
  - `installPersona` 增加依赖注入 `deps.getSkillGuide`
  - Test: ① 没配 skill 时输出与今天**逐字节相同**（不破坏人设回归）
    ② 配了 skill 时追加在末尾 ③ 缓存命中时 DB 只读一次
  - 位置：与 001 的人设注入**同一个钩子**（那里已经 `serial + awaited`，保证第一个 turn 前生效）
  - **不加 `complete`**（会顶掉人设）
  - `text` 是函数（每次 assemble 重算，但读内存缓存）
  - 用 `agent.ctx.effect` 挂清理
  - Refs: REQ-1

- [ ] **Task 2.3** [REQ-2] 计算可见 MCP 集合并过滤
  - 复用 002 的 `mcpAllow` / `mcpDeny` 解析（**不要另造一套**）
  - 账号已加载的 MCP 从哪来：看 `src/tool-filter.js` 的 `resolveToolAllow` / `mcpServersOf`
  - 被过滤掉的如果**有** skill 配置，记一句日志说明原因
  - Test: deny / allow 非空 / allow 空 三种情况
  - Refs: REQ-2

- [ ] **Task 2.4** [REQ-3] 缓存与失效（**不做 section 生命周期管理了** —— 跟着人设走）
  - 缓存 key = sessionId；值 = 渲染好的文本
  - `session_config` 保存 / `mcpAllow`·`mcpDeny` 变化 ⇒ 失效
  - Test: 连续两次 assemble 只读一次 DB；改配置后重新渲染
  - 缓存 key = sessionId；值 = 渲染好的文本
  - `session_config` 保存 / `mcpAllow`·`mcpDeny` 变化 ⇒ 失效
  - Test: 连续两次 assemble 只读一次 DB；改配置后重新渲染
  - Refs: REQ-3

## Phase 3: UI（复用 002 的 schema 驱动）

- [ ] **Task 3.1** [REQ-4] `client/client.js` 加 `mcpSkills` 控件
  - 仿 `personaCards` 的做法（002 已有该自定义控件模式）
  - 每行：`MCP 名 + 输入框`，占位符 = 默认指南
  - **只列该会话可见的 MCP**（不可见的不出现）
  - Refs: REQ-4

- [ ] **Task 3.2** [REQ-4] 实时预览最终注入文本
  - 输入框下方一块只读区域，显示 `renderSkillGuide` 的结果
  - 输入为空 → 显示默认值渲染结果（不是空）
  - Refs: REQ-4

## Phase 4: E2E 与真机

- [ ] **Task 4.1** [REQ-4] `e2e/mcp-skill.spec.ts`
  - 打开某 QQ 群的「QQ 配置」→ 找到「工具指引」区块
  - 看到该会话可见的 MCP 各一行 + 输入框有占位符
  - 输入一句话 → 预览区实时变化
  - 保存 → 重载 → 值还在
  - 验证：`npx playwright test mcp-skill` 跑绿
  - Refs: REQ-4

- [ ] **Task 4.2** [REQ-1, REQ-2] 真机验证注入文本真的进 prompt
  - 用 002 的调试视图（`llm-calls` 的 payload）看 `system` 里有没有那段指引
  - 同时验证：**user 消息里没有**（只进 system）
  - 验证：群里 @ 一次，抓 trace 里的 system 字段
  - Refs: REQ-1, REQ-2

## Phase 5: 收口

- [ ] **Task 5.1** [REQ-1] 更新 README：P3 已交付 + **注入方案已改**
  - P3（零工具）标「已由 001 交付」（`agent/created` 里的 `restrict`）
  - **注入方案**从「独立 section」改成「拼进人设 section」，并说明为什么
    （合并 Phase 0 的结论，否则以后又会有人想「加个 section 不就行了」）
  - 现在 README 的 P3 写的是待做，实际已完成 —— 会误导
  - 同时把「待验证」3 项给出结论（Phase 0 的结果）
  - Refs: REQ-1

---

## Verification Checklist

- [ ] `npm test` 全绿（含新增的 `mcp-skill.test.mjs`）
- [ ] 空配置 ⇒ **整段不出现**（不是空标题）
- [ ] 被 `mcpDeny` 的 MCP 其 skill 不出现（负向断言）
- [ ] 连续多轮注入文本**逐字节相同**（cache 稳定性）
- [ ] 会话 A 改 skill 不影响会话 B
- [ ] emoji 在 80 字边界处不被切坏
- [ ] E2E：UI 可见可改，保存后重载仍在
- [ ] 真机：调试视图里 `system` 有指引、`messages` 里没有
- [ ] README 的 P3 已标注「已交付」，不重复做
