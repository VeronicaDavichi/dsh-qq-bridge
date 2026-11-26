# 002 Phase 7 调试视图：端到端验证（2026-11-26 补验完成）

> 承接 `probe-llm-tap-status.md`。那份记录的是「没验到」，这份是**验到了**。

## 验证结果：全部通过

### 1. 真实 `llm/stream` 调用被记录下来

主人在测试群（`914841492`）发消息后，记录立刻进来：

```
共 7 次调用 · 占用 29 KB · 上限 500 条 / 50 MB
```

单条记录（`#7`）：

| 字段 | 值 |
|---|---|
| model | `deepseek-flash` |
| debugLevel | `trace` |
| roles | `system → user → user → assistant → …`（30 条） |
| finishReason | `stop` |
| tokens | `225 → 3` |
| durationMs | `373` |

### 2. system / messages / 返回 全都能看到

点开详情：

| 项 | 长度 |
|---|---|
| system | **521 字符**（完整 QQ 人设） |
| messages | **4759 字符**（完整 JSON） |
| response | `这tm是人能想出来的剧情？？？` |

截图：`docs/shots/task7-debug-panel.png`

### 3. 顺手发现并修掉一个真机 bug：system 是空的

**现象**：第一轮验证时 `payload.systemPrompt` 长度是 **0**。

**根因**：DSH 的 `systemPrompt.section()` 机制最终把 system prompt
作为 **`messages[0]` 的 `role:'system'` 消息**发出去，`options.system` 是**空串**。

真机证据：
```
messages[0] = { role:'system', content:[{type:'text', text:'You are a member of a QQ group chat…'}] }
options.system = ''
```

而 `redactRequest` 只读 `options.system` → 调试栏的「system」一栏永远空白，
用户得自己去 messages 里翻 —— 那不叫「方便调试」。

**修复**：新增 `systemOf(options)`：

```js
function systemOf(options) {
  const direct = String(options?.system ?? '');
  if (direct) return direct;                       // 直接给的就用
  const first = options?.messages?.[0];
  if (first?.role === 'system') return textOfContent(first.content);  // 藏在 messages 里
  return '';
}
```

**验证对比**：
```
#5（修复前）：system 长度 = 0
#6（修复后）：system 长度 = 521   ← 内容就是 QQ 人设
```

已加 3 条断言锁住：藏在 messages 里要提取、`options.system` 有值时优先、`messages[0]` 不是 system 时不误抓。

### 4. 同时验证了图片修复

同一次验证里，日志还显示：

```
[in] group:914841492 from 505456846 at=false "[图片]"
[2751722562:group:914841492] 已把 1 张图交给模型（模型 deepseek-flash）
```

两张图都进了模型（`已把 1 张图` 是当轮的，另一条是后续消息）。

## UI 实测

| 项 | 结果 |
|---|---|
| 面板挂载 | ✅ `[data-testid="session-debug"]` |
| 级别提示 | ✅「当前 trace：记全量（system / messages / 返回 / 工具参数原文）」 |
| 统计 | ✅「共 7 次调用 · 占用 29 KB · 上限 500 条 / 50 MB」 |
| 记录行 | ✅ 7 条，带 `#id` / model / roles 序列 |
| 详情展开 | ✅ system（521 字）/ messages（4759 字）/ 返回 |
| 工具调用块 | 正确显示「（这一轮没有调工具）」—— 该会话是零工具环境 |

## 遗留（不是 bug，是环境）

- **工具调用块没能验到实际内容**：`tools.enabled=false`（零工具），
  所以这几轮都没有工具调用。要验这个需要加载 MCP 的 profile。
  代码路径已由单测覆盖（`block-end` / `tool-call-delta` 累加、trace/debug 的截断差异）。
- **turn/step 是 null**：故意不监听 `agent/pre-step`（waterfall 事件，
  不调 `next()` 可能掐断 agent loop）。调试栏用「第 N 次调用」表述，够用。

## 收尾

- 测试群的 `debugLevel` 改回继承（不长期开 trace）
- `dryRun` 改回 `false`
- 7 条记录保留（用户可在 UI 上点「清空本会话」自行清理）
