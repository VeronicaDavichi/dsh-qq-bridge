# 004 探针笔记（Phase 0 结论）

> 2026-11-30 实测。**四条全部有数了，而且推翻了 README 里一个过时数字。**

## Task 0.1：recall 的真实延迟

### 方法

写了两层探针，因为要分清「MCP 服务本身的耗时」和「DSH 包装的额外开销」：

1. **裸 MCP 探针** `scripts/probe-recall-latency.mjs`
   保持子进程常驻（模拟 DSH 的真实场景 —— 启动成本只付一次），
   握手后连续 `tools/call`，逐次计时。
2. **经 DSH 探针** `scripts/probe-tools-execute.mjs`
   走 `ctx.tools.execute()`，量端到端。

### 关键前提：必须在**有数据**的库上量

第一次我用了 `qq-group-995137175`，得到 P50=273ms —— 但返回是 `materials: []`，
`trace.gate.vector_candidates = 0`、`bm25_candidates = 0`。
**空库不触发检索，量出来的是「空转成本」，偏乐观。**

改用有数据的 `qq-505456846`（`raw_quote` 9112 条、`ingest_job` 319 条）才有意义。

### 实测结果

| 场景 | 耗时 |
|---|---|
| **MCP 冷启动**（WSL + Python 导入 + 首次 initialize） | **4734 ~ 4888 ms** |
| 裸 MCP 首次 `tools/call`（含懒加载） | 758 ms |
| 裸 MCP 稳态（5~6 次） | P50 **276ms** / P95 **385ms**（263~385） |
| **经 DSH 端到端**（首次，含 MCP 内冷路径） | **765 ms** |
| **经 DSH 端到端稳态**（5 次） | **241 ~ 269ms**（P50 **257ms**） |

### 结论

- **稳态 ~260ms，首次 ~770ms。** README 里写的「1~2 秒」是**错的**（或当时测的是别的东西）。
- 我之前据此报的「300ms 会永远超时」是**基于过时数字的误判** —— 顺带也是主人纠正「群聊没人在计时」之后才彻底放下的。
- **建议超时闸：2000ms**（覆盖「首次 770ms + 抖动」，而不是算出来的 P95×2=1530ms —— 取整给余量）。
- **冷启动 4.7s 是启动成本**，DSH 在插件加载时 spawn 一次，不算在每轮里。但要知道：
  MCP 若掉线重连，会再付一次约 5 秒。

### ⚠️ 另一个重要发现：返回体很大

`token_budget: 800` 时返回 **4.5KB ~ 24KB**（`materials` 数组 + `trace` 元数据）。

**这远超 REQ-6 的「总长 ≤ 400 字符」门槛** —— 所以：
- 长度闸**必须做**，而且不能简单 `slice`
- 正确做法：解析 `materials`，取 top-K，逐条截断，**丢掉 `trace` / `trace_id` 等元数据**
- 否则一次 recall 能把 prompt 撑爆（24KB ≈ 6000 token）

## Task 0.2：qqtest 里挂了哪些 memory MCP

**原本一个都没有。**（`grep mcp` 扫 qqtest 的 `cordis.patch.yml` / `cordis.yml` / `package.json` 全空）

0.3 / 0.4 需要的工具是我装进去的：

| serverName | 来源 | 用途 |
|---|---|---|
| `qqfixture` | `test/fixtures/fake-mcp-server.mjs`（自写极简 MCP） | 提供 `fixture_echo` / `fixture_slow`，用来验超时 |
| `amarantine` | 真实 WSL + Python venv，namespace `qq-505456846` | 量真实 recall 延迟 |

⚠️ amarantine 只调 `memory_recall`（只读），**没有写任何记忆**。

## Task 0.3：`AbortSignal.timeout` 能真中断 MCP 调用 —— ✅ 能

**这条很关键**：不能中断的话，一个卡住的 recall 会把整个回合永久挂起。

测法：夹具里加 `fixture_slow(seconds)` 故意睡 10 秒，`timeoutMs` 只给 800。

```
实际墙钟 821ms   工具自报 815ms
ok=false   threw=无   isError=true
```

- **墙钟 821ms ≪ 工具需要的 10 秒** ⇒ signal 真的把调用掐断了
- **不抛异常，而是 `isError: true` 的结果** ⇒ 调用方必须**显式检查 `isError`**（与 README 一致）

这直接支撑 REQ-3 AC2：不检查 `isError` 就会把错误文本当记忆注入。

## Task 0.4：`ctx.tools.execute()` 不写 Session 事件 —— ✅ 确认

```
additionalContexts = 0
resultKeys = ["callId","result"]
```

返回结构里只有 `callId` + `result`，没有额外的 user 消息被塞进历史。
与 README（2026-11-23 探针，`seq 0→0`）一致。

> 说明：这是**间接**验证（看 `additionalContexts` 数量），不是直接 dump session 事件流。
> 但 `additionalContexts` 正是「要往历史里追加的 user 消息」那个字段，为 0 就说明没有。
> 实现时仍应在真机上抓一次 session 日志复核。

## 顺带：DSH 包装的额外开销很小

夹具工具（本地、无网络）经 `ctx.tools.execute()` 往返 **7ms**。
所以端到端 ≈ MCP 本身耗时 + 个位数毫秒。上表「经 DSH 稳态 257ms」与「裸 MCP 276ms」
基本一致，差额在噪声内。

## 对实现的直接影响

| 原计划 | 按实测调整 |
|---|---|
| 超时闸 300ms → 1500ms → P95×2 | **定 2000ms**（覆盖首次 770ms + 抖动） |
| 长度闸「总 ≤400 字符」 | 保留，但**必须解析 `materials` 取 top-K**，丢掉 `trace` 元数据（否则 24KB 直接进 prompt） |
| `isError` 要显式检查 | **确认必须**（超时返回 isError 而不是抛异常） |
| 「延迟可能推翻设计」 | ❌ 作废 —— 稳态 260ms，完全无压力 |

---

## 实现落地后的复核（2026-11-30）

上面四条是**开工前**的探针。实现完之后，有几处被真实情况修正/加强，记在这里。

### 1. 超时闸最终定 2000ms（探针时写的 1530ms 是取整前的数）

探针给的 P95×2 = 1530ms（被首次 765ms 拉高了）。实现里取 **2000ms** ——
多出来的余量是留给「首次调用 + 网络抖动 + MCP 内部冷路径」同时发生的。
稳态只需 ~260ms，所以这个闸**正常情况下永远不会触发**，它只防挂死。

### 2. 长度闸比想象中更关键（实测 6 条 = 也才 400 字符装得下）

真机 probe 一次返回 **6 条** materials，每条的 `summary` 几十字，
`formatRecallBlock` 靠「单条 ≤60 字 + 总 ≤400」把它们压进了 400 字符。
如果按原设计「简单 slice 400 字符」，会截在一条记忆中间 —— 读起来是半句话。

### 3. 占位符是探针没覆盖到的（真机才发现）

探针只测了「有实义的一句话」。真机上第一条触发消息是 `[图片]`，
`hasEntity` 判 true ⇒ 白查一次，且查询词就是字面的 `[图片]`。
已加 `stripPlaceholders()`（见 tasks.md 的 Phase 3 记录）。

### 4. `pickMemoryTools` 必须是**精确白名单**（探针当时没考虑）

如果写 `/recall|search/i` 模糊匹配，会把 `memory_remember`（写）、
`delete_entities`（删）也卷进来 —— 「查一下记忆」变成「删一批实体」。
现在只认三个叶子名：`memory_recall` / `search_nodes` / `open_nodes`。

### 5. 零工具与 recall 可以共存（探针没测，真机验证了）

`tools.enabled=false` 时模型看不到任何工具，但代码仍可通过 `ctx.tools.execute` 查记忆。
**所以记忆工具不该进 `tools.allow`** —— 硬塞进去反而会让 `restrict` 抛错，
把整个工具收紧块搞失效（详见 tasks.md Phase 3 的坑）。
