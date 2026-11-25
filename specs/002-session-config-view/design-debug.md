# Design: 002 调试视图（每轮真实 prompt 与返回）

> Related: [design.md](./design.md) · [requirements.md](./requirements.md)
> 2026-11-25 主人新增需求，从 design.md 拆出（内容较多）

## 调试视图（2026-11-25 新增需求）

主人要求：「会话配置页分两个，一个是配置页，一个是每轮真实丢进去的
assistant / system / user 和实际返回的内容，方便调试。LLM 调用工具的时候
会有调用的过程，调用过程也要标记一下。」

### UI 落点：一个入口，内部两栏

顶层 `conversation.view` **只多一个入口**（「QQ 配置」），
进去后组件内部用两栏切「配置」/「调试」——

- 不动顶层视图数量，用户不会觉得视图区被占满
- 切到配置时聊天仍在其后的视图里，切回来不丢上下文

### 数据来源：`llm/stream` waterfall

DSH 暴露了 `'llm/stream'(this: LlmRuntime, options: GenerateOptions, next)`
—— **around every streaming model call**。`GenerateOptions` 的实际形状：

```ts
{ provider, model, messages: RequestMessage[], system?: string,
  tools?: ToolSchema[], toolHistory?, temperature?, maxTokens?, stop?,
  signal?, sessionId?: SessionId, purpose? }
```

返回的 `StreamChunk`：

```ts
| { type:'block-start', index, blockType }
| { type:'text-delta' | 'reasoning-delta', index, text }     // 实际返回
| { type:'tool-call-delta', index, id, name?, argumentsDelta } // 工具调用过程
| { type:'block-end', index, block: ContentBlock }            // 完整 ToolCallBlock
| { type:'usage', usage: TokenUsage }
| { type:'finish', reason: FinishReason, replayState? }
```

`FinishReason` 的 `'tool-calls'` 正好用来标记「这轮因为要调工具而结束」。

> ⚠️ **请求对象是 deep-frozen**（DSH 原文：listeners read it, never rewrite it）。
> 所以只能只读展示 —— 这正好是调试视图的用途，不要去改它。

### 捕获实现

```js
ctx.on('llm/stream', (options, next) => {
  const level = debugLevelFor(options.sessionId);   // 见下表
  if (level === 'off') return next();               // 零开销，不包装
  return tapStream(next(), options, level);          // 透传 + 旁路记录
});
```

`tapStream` 的三条硬要求：

1. **原样透传**每个 chunk（`yield chunk` 前后不改内容）
2. **记录失败绝不影响 LLM 调用** —— 写库异常自己 catch，只记日志
3. **不缓冲整条流** —— 边收边攒，`finish` 时一次性落库（避免长流占内存）

### 四档调试级别（**会话级配置**）

新增会话配置字段 `debugLevel`，取值：

| 级别 | 落库内容 | 体积量级 |
|---|---|---|
| `off` | **不记录**，连包装都不做（零开销） | 0 |
| `info` | 只有结构：角色序列、工具名列表、finish 原因、token 数 | ~200 B/轮 |
| `debug` | info + 摘要：system prompt 存哈希+长度；messages 与返回截断到 500 字符 | ~2 KB/轮 |
| `trace` | 全量：system prompt 全文、messages 全文、返回全文、工具参数全文 | 10~200 KB/轮 |

**落库粒度 = 配置粒度**：`debug` 级就只按 `debug` 的形态存，
不会「先存全量再截断」。这样 `trace` 才是真的贵，用户有明确预期。

**为什么不只做开/关**：`trace` 一轮可能 200KB，长期开会把库撑爆；
但排查问题时又确实需要全文。分档让用户按场景选。

### 表设计（拆两张，避免列表查询读大字段）

```sql
CREATE TABLE llm_call (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id    TEXT NOT NULL,
  turn          INTEGER,
  step          INTEGER,
  provider      TEXT NOT NULL,
  model         TEXT NOT NULL,
  purpose       TEXT,
  debug_level   TEXT NOT NULL,       -- info / debug / trace
  roles         TEXT NOT NULL,       -- JSON: ["system","user","assistant"]
  tool_names    TEXT NOT NULL,       -- JSON: 本轮可见的工具名
  tool_calls    TEXT NOT NULL,       -- JSON: 实际发生的调用 [{name,args,ok}]
  finish_reason TEXT,                -- stop / tool-calls / max-tokens / error / aborted
  input_tokens  INTEGER,
  output_tokens INTEGER,
  error         TEXT,
  started_at    INTEGER NOT NULL,    -- Unix 毫秒
  ended_at      INTEGER,
  duration_ms   INTEGER
);
CREATE INDEX idx_llm_call_session ON llm_call(session_id, started_at DESC);

-- 大字段单独一张，列表查询不碰它
CREATE TABLE llm_call_payload (
  call_id       INTEGER PRIMARY KEY REFERENCES llm_call(id) ON DELETE CASCADE,
  system_prompt TEXT,    -- trace 全文；debug 存 'sha256:xxx len=1234'
  messages      TEXT,    -- JSON；debug 已截断
  response      TEXT     -- debug 已截断
);
```

**为什么拆两张**：调试页列表要显示「第 N 轮 · 3 条消息 · 调了 search 工具 · 2.1s」，
这些全在 `llm_call` 里；点开某一行才 `JOIN llm_call_payload` 取全文。
不拆的话翻页会把几十 MB 的 payload 一起读出来。

### turn / step 从哪来

`llm/stream` 的 `options` **没有** turn/step。所以组合两个事件：

```js
// 维护 Map<sessionId, {turn, step}>
ctx.on('agent/pre-step', ({ agent, turn, step }) => {
  cursor.set(agentSessionId(agent), { turn, step });
});
```

`llm/stream` 里按 `options.sessionId` 查这个 map。取不到就记 `null`（不阻塞记录）。

### 保留策略

- 每个会话默认保留**最近 500 轮**，超出按 `started_at` 从旧到新删
- `trace` 级别额外限制：**单会话累计 payload 超过 50MB 时自动降到 `debug`**
  并在调试页顶部提示（防止用户开了 trace 忘关把盘写满）
- 会话被归档不主动删记录（与 `session_config` 一致），由保留策略统一处理
