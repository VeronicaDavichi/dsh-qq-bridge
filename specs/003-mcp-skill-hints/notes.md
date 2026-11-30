# 003 探针笔记（Phase 0 结论）

> 2026-11-30 实测。**Task 0.1 挖出一个会推翻原设计的硬约束。**

## Task 0.1 `systemPrompt.section()` 该插在哪 —— 以及**根本不能独立插**

### 先看 order 表（从 asar 里读到的真实常量）

```js
SECTION_ORDERS = {
  HARNESS_IDENTITY: -1000,
  DEPLOYMENT_PERSONA_PREFIX: 0,
  PLAN_POLICY: 500,
  TEAM_POLICY: 600,
  PTC_ONLY: 800,
  FILE_REFERENCE: 900,
  TOOL_BASH: 1000,          ← 工具声明从这里开始
  TOOL_PWSH: 1010, TOOL_READ: 1100, …
  TOOL_COMPUTER_USE: 3000,
  MCP_SERVERS: 3100,        ← MCP 工具说明
  TOOLS_SDK: 5000,
  DELIVERABLE_FILE_REFERENCES: 9000,
  STRUCTURED_OUTPUT: 9900,
  HARNESS_SOURCE: 10000,
  WEB_SURFACE: 10100,
  DEPLOYMENT_PERSONA_SUFFIX: 10200,
};
```

如果只是想「插在工具之前」，**950**（FILE_REFERENCE 900 之后、TOOL_BASH 1000 之前）
或 **3050**（MCP_SERVERS 3100 之前）都是合理位置。

### 🔴 但真正的问题是：**独立 section 会被人设静默顶掉**

`assemble()` 的实现（asar 里 `completeSections = sectionDefinitions.filter(...)` 那段）：

```js
const completeSections = sectionDefinitions.filter((s) => s.complete === true);
if (completeSections.length > 1) throw new Error('multiple complete prompt sections are active: …');
let completeSection;
const sections = sectionDefinitions.map((section) => { … if (section.complete === true) completeSection = {...} … });

// …

return {
  ...transformed,
  tools,
  // ⚠️ 关键这一行：
  sections: completeSection === void 0 ? transformed.sections : [completeSection],
  contexts: runtimeContextSuppressed ? transformed.contexts.filter(e => requiredContexts.has(e.name)) : transformed.contexts,
};
```

**`sections` 在有 complete 时直接变成 `[completeSection]`，其它全丢，而且不报错。**

而 001 的人设（`src/persona.js`）正是：

```js
svc.section({ name: 'qq-persona', order: 1000, text, complete: true });
// complete: true ⇒ 成为唯一 section，把「You are a coding agent…」那类全局段顶掉
```

⇒ **003 如果按原计划「另注册一个 `qq-mcp-skills` section」，它永远不会出现在 prompt 里，
而且没有任何错误、没有日志。** 这是最难查的一类失效。

而且**不能**让我们也 `complete: true` —— 两个 complete 会直接抛错
（`multiple complete prompt sections are active`），人设就整个装不上了。

### 三条出路（已评估）

| 方案 | 可行性 | 结论 |
|---|---|---|
| **A. 拼进人设 section 的 text**（persona + 工具指引合成一段） | ✅ 一定生效、顺序可控、零副作用 | **选这个** |
| B. 用 `context()` 而不是 `section()` | ⚠️ 技术上可行（`contexts` 不受 complete 影响），但 `PromptContext` 会变成 **sourced user-role snapshot in model history** —— 进对话历史、占上下文、每轮重算还可能影响缓存 | 不用 |
| C. 去掉人设的 `complete: true` | ❌ 会让人设失效（那正是 001 用它顶掉「You are a coding agent」的原因） | 不可行 |

### 采用方案 A 的具体形态

`persona.js` 的 section `text` 从**静态字符串**改成**函数**（`PromptSection.text` 支持
`string | ((context) => string)`），闭包里做两件事：

```js
const personaText = text; // 已经异步解析好（人设卡/全局/内置）
svc.section({
  name: PERSONA_SECTION,
  order: PERSONA_ORDER,
  text: () => {
    const guide = deps.getSkillGuide?.();   // 读**内存缓存**，便宜
    return guide ? `${personaText}\n\n${guide}` : personaText;
  },
  complete: true,                            // 保持唯一 section，别动
});
```

为什么改成函数而不是注入时拼接死：
- 003 REQ-4 要求「保存后下一轮生效」—— 静态字符串做不到，必须等 agent 重建
- 函数每次 assemble 重算，但要**读内存缓存**（否则每次查 DB，见 Task 0.3）

## Task 0.2 scoped 与全局同名 section 的 shadow 行为

官方文档（`systemPrompt` 服务 `section()` 的描述）明确：

> A scoped section **shadows** a global section with the same name; duplicates within one layer
> and non-finite orders throw.

所以：
- 我们的 `qq-persona` 在 `agent.ctx` scope 注册 ⇒ 只影响该会话
- 不存在「和全局同名」的问题（`qq-persona` 是自定义名字）
- **但这一条在方案 A 下已经不需要了** —— 我们不新增 section

## Task 0.3 `text` 函数的调用频率

`section()` 的 `text` 若是函数，**每次 `assemble()` 都会调用**（实现里
`typeof section.text === "function" ? section.text(context) : section.text`）。

`assemble()` 每轮模型调用前都会跑（甚至每步）。所以：

- **必须读内存缓存**，不能每次都查 DB / 解析配置
- 缓存 key = sessionId，值 = 渲染好的 `renderSkillGuide(...)` 结果
- 失效时机：`session_config` 保存（及 `mcpAllow`/`mcpDeny` 变化）

## 对 Spec 的影响（已同步到 tasks.md）

| 原计划 | 改成 |
|---|---|
| Task 2.2「在 `agent/created` 里注册 `qq-mcp-skills` section」 | **改成「把 skill 拼进人设 section 的 text 函数」**（改 `src/persona.js`） |
| REQ-1 AC「注入到 system prompt」 | 表述不变（结果一样），但**实现路径**改成走人设 |
| Task 2.4「注册/销毁 section」 | 不需要了（跟着人设一起） |

**代价**：`persona.js` 需要接受一个 `getSkillGuide` 依赖（注入），耦合度略升。
**收益**：一定生效，不会静默丢失。

## 待验证（留给实现时）

1. `text` 函数在**同一个 turn 内多步**会不会被调用多次（会不会重复渲染）—— 缓存让它便宜，但要知道频率
2. 人设 section `complete: true` + `text` 是函数时，是否仍正常工作（001 现在传的是静态串）
3. 拼进人设后，`renderSkillGuide` 的长度上限要不要调整（400 字符是在「独立 section」前提下定的）
