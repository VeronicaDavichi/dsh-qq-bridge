# 探针：`ctx.tools.execute()` 能不能直接跑 MCP（2026-11-23）

> 目的：验证 004 的核心假设 —— **桥接作为 Host 插件能否直接执行 MCP 工具，且不污染 Session**。
> 方法：临时插件 `@local/qq-probe-tools` / `-tools2`，`install_bundle` 即时激活，
> 在 `apply()` 里建测试 session 并调 `ctx.tools.execute()`，结果写文件。
> 原始日志：`docs/probe-logs/probe-tools{,2}.log`。探针用完即移除。

---

## 结论速查

| 问题 | 结果 |
|---|---|
| 能执行 MCP 工具吗 | ✅ 能，`amarantine recall` 返回了真实记忆 |
| 会写 Session 事件吗 | ❌ **不写**（seq 0→0，事件列表空）—— **不会污染上下文** |
| 工具不存在会怎样 | 返回 `isError:true` + `UNKNOWN_TOOL`，**不抛异常** |
| 参数非法会怎样 | 返回 `isError:true` + 错误文本，**不抛异常** |
| 带 `log` / `agent` | 也能执行（`log` 在非真实 step 下曾失败，带 agent 后正常） |

---

## 返回结构（重要）

```js
{
  concluded: false,
  results: [{
    callId: 'call-...',
    result: {
      isError: false,
      content: [{ type: 'text', text: '...' }],
      value: {                       // 成功时
        content: [...],
        structuredContent: {...},    // MCP 的结构化返回
      },
      // 失败时这里是 error:
      // error: { message: '...', info: { name: 'ToolNotFoundError', code: 'UNKNOWN_TOOL' } }
    }
  }],
  additionalContexts: [],
}
```

**两个坑**：

1. **结果多一层嵌套**：是 `results[0].result.content`，不是 `results[0].content`
2. **错误在结果里，不在异常里**：必须显式检查 `result.isError`

> 第一轮探针就因为读成 `res.content` 而看到 `blocks=0`，误以为执行失败。

---

## 实测样本

### ✅ 成功的调用

```
工具: mcp__amarantine__memory_recall
args: {"query":"主人的偏好","token_budget":600}
→ isError:false
→ 返回 3 条真实记忆（含 pinned:true 的身份约定、qq-bridge 修复记录）
→ score 0.9 / 0.895 / 0.597
```

```
工具: mcp__leanspec__get_capabilities
args: {}
→ isError:false, structuredContent: {...}
```

```
工具: mcp__memory__search_nodes
args: {"query":"测试"}
→ isError:false, 返回实体列表（aml-scripts 项目等）
```

### ❌ 失败的调用（都以结果形式返回）

```
工具: __does_not_exist__
→ isError:true
→ error.info = { name: "ToolNotFoundError", code: "UNKNOWN_TOOL" }
→ content[0].text = 'Error: unknown tool "__does_not_exist__"'
```

```
工具: mcp__amarantine__memory_recall
args: {"wrong_field":123}
→ isError:true
→ error.message = '{"error": "ValueError: query 必须是非空字符串"}'
```

---

## 对设计的确认

| 004 的设计点 | 状态 |
|---|---|
| 用 `ctx.tools.execute()` 调 recall | ✅ 可行 |
| 不污染 Session 上下文 | ✅ 确认（不写事件） |
| 超时用 `AbortSignal.timeout` | ⚠️ 未验证是否真能中断 stdio MCP |
| 必须检查 `isError` | ✅ **必须**，否则错误文本会被当记忆注入 |

## 遗留

- `AbortSignal.timeout(300)` 对 stdio MCP 的生效情况未测；探针单次调用约 1~2 秒
- 若实际延迟稳定在 1s+，004 的超时闸要放宽，或改两段式投递
