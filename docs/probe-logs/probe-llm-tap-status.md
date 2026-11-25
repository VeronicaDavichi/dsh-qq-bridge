# 002 Phase 7 调试视图：验证状态（2026-11-25）

## 已完成并验证的部分

| 项 | 证据 |
|---|---|
| `src/llm-tap.js` 捕获器 | `test/llm-tap.test.mjs` **35 passed** |
| 四档粒度（off/info/debug/trace） | 同上：info 不记正文、debug 记摘要+截断、trace 记全文 |
| 词表：两张表建表与读写 | `test/llm-call-db.test.mjs` **23 passed** |
| 保留策略（500 轮 / 50MB trace 上限） | 同上：冲突时库不变、trace 超限自动降级 |
| 后端路由 `/qq-bridge/llm-calls` | 真机：`GET` 返回 `{ok:true, calls:[], stats:{...}, currentLevel:"trace"}` |
| 缓存预热 | 真机：设 `debugLevel=trace` 后**立刻** `currentLevel: "trace"`（不用等一条消息） |
| 调试栏 UI 接入 | `test/client.test.mjs` 65 passed（组件已替换 placeholder） |

## ⚠️ 没验证到的部分：真实 LLM 调用进入记录

**试了三次都没能触发一条真实的 `llm/stream`：**

### 尝试 1：私聊自己
```
POST /send_private_msg { user_id: 505456846 }
→ {"status":"ok","retcode":0}
```
日志里**没有** `[in] private:...` —— SnowLuma 不把机器人自己发的消息推回来。

### 尝试 2：发群消息到 914841492
```
POST /send_group_msg { group_id: 914841492 }
→ {"status":"ok","retcode":0}
```
同样没有 `[in]` —— 还是自己发的。

### 尝试 3：等 15 秒看有没有别人说话
`914841492`（测试群）当时没有活跃发言；其他群都在白名单外被正确忽略：
```
[in] group:485490399 ... 不在群白名单，忽略
```

### 结论

**环境限制，不是代码缺陷。** 要真验这一环，需要一个**别人**在白名单群里发消息，
或者用户自己在测试群说句话。

## 已经排除的风险

代码路径本身的可信度来自这几条：

1. **`llm/stream` 的 listener 形状**已按 DSH 的实际契约实现
   （`(options, next) => AsyncIterable`），单测覆盖了「原样透传」「记录失败不影响流」
   「流抛错时也落库」三条硬要求
2. **缓存预热**真机验过了 —— 这是最容易出错的一环（listener 同步、不能 await 读配置），
   如果没预热，表现就是「设了 trace 但一条记录都没有」
3. **`agent/pre-step` 故意不监听**：它是 waterfall 事件，listener 不调 `next()`
   可能掐断 agent loop，那是「机器人不回话」级别的故障。turn/step 先记 null。

## 下一步（等一条真实消息）

在白名单群（`914841492`）里**由本人或群友**发一条消息，然后：

```bash
# 看记录有没有进来
curl -s "http://127.0.0.1:3080/qq-bridge/llm-calls?sessionId=qqtest-2751722562-g-914841492" \
  -H "accept: application/json" | jq '.calls | length, .stats'
```

期望：`calls > 0`，且 `debugLevel: "trace"` 的那条 `payload.systemPrompt` 是全文。

如果需要，也可以由用户在 GUI 里打开该群的「QQ 配置 → 调试」页直接看。

## 收尾清理（验证完要做）

- `/qq-bridge/session-config` 里 914841492 的覆盖（debugLevel=trace / probability=1）
- `accounts[].dryRun` 改回 false
