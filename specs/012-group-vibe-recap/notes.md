# 012 探针笔记（Phase 0 结论）

> 2026-11-27 实测。三条前提全部有结论，其中 0.2 **抓到两个真 bug**。

## 0.1 QQ 历史消息 API ✅

| 项 | 结论 |
|---|---|
| 接口 | `POST /get_group_msg_history` |
| 请求参数 | `{ group_id, count }`；**缺 `count` 时默认 20** |
| 返回路径 | `data.messages[]` —— **是对象里的数组**，不是 `data` 直接是数组 |
| **`count` 上限** | **200**（传 500 只返回 200） |
| **返回顺序** | **时间升序**（最老 → 最新），**末条 = 最新** |
| 返回条数语义 | 「最近 N 条」再按升序排列 |
| `time` 单位 | **秒**（要 `*1000` 才和其他地方一致） |
| 单条字段 | `time` / `user_id` / `message_id` / `message_seq` / `message[{type,data}]` / `raw_message` / `sender{user_id,nickname,card,role}` |
| **不存在的群** | `retcode:0, data.messages:[]` —— **不报错，静默空数组** |
| 无 token | **HTTP 401** |

### 对设计的三个直接影响

1. **配置上限正好卡在同一处**：我们定的 `recapMaxCount` 上限 200 = API 上限 200。
   超过也没用，所以上限设 200 是对的。
2. **裁剪要保留尾部**：返回是升序、末条最新 ⇒ `pickHistory` 按时间裁完后再取**最后** `maxCount` 条。
3. **不能靠报错判失败**：群不存在/无消息都返回空数组 ⇒ 必须自己判 `length < 2` 跳过。

实测原文（count=200 封顶）：

```
count=1   → 1 条
count=20  → 20 条
count=200 → 200 条
count=500 → 200 条   ← 封顶
```

## 0.2 「无人设小调用」✅ + 🐛 两个真 bug

### 结论 A：确实是无人设的

`src/quick.js` 的 `buildQuickSystem()` 只拼「你是 QQ 群聊的动作分类器」+ 分类说明，
**不含任何 QQ 人设**；而且 `quickDecide` 是直接 `llm.stream({ system, messages, ... })`，
**完全不经过 `systemPrompt` 服务** —— 所以天然带不上人设。

⇒ 012 复用这条通道时，可以把「群聊观察员」的 system 直接传进去，不会被插件人设污染。

### 结论 B：快问快答在修之前**从未成功过**（真 bug #1）

日志实测：**160 次调用，耗时全是 0–2ms，输出全空**。

补上 `finish.reason` 的捕获之后，真因立刻现形：

```
[quick] 未知（1ms，原始「」，finish=error(UNSUPPORTED_OPTION / llm-pi-ai does not support GenerateOptions.stop))
```

`quickDecide` 传了 `stop: ['\n']`，而当前 provider 适配器（`llm-pi-ai`）**不支持这个选项**，
直接返回 `finish{kind:'error', failure:{code:'UNSUPPORTED_OPTION'}}`。

**为什么一直没被发现**：`quickDecide` 的 `for await` 遇到 `finish` 就 `break`，
把 `reason`（以及里面的 failure）全丢了。于是「模型报错」和「模型正常但没说话」
在日志里长得一模一样，都是 `未知（0ms，原始「」）`。

**修法**（都在 `src/quick.js`）：

1. 去掉 `stop: ['\n']`；单字符语义改由 `parseQuickVerdict` **只看第一行**保证
2. 捕获 `finish.reason` → 返回 `finishKind` / `finishDetail`；日志里打出来

**修后真机**：

```
[quick] reply（420ms，原始「0」，finish=max-tokens）
```

420ms 是**真实的模型往返**，之前那 0–2ms 全是失败。

> ⚠️ 这是 001 的遗留缺陷（快问快答/复读/表情判定全靠它），
> 只是因为 012 要复用同一条通道才被挖出来。已在 `test/quick.test.mjs` 加 4 条回归锁：
> 「请求里不能带 stop」「多行只看第一行」「finish=error 要记下来」「默认参数」。

### 结论 C：什么参数算「够用」

- 小调用实测 **420ms**（`maxTokens=4`）→ 012 用 `timeoutMs=3000` 有足够余量
- `maxTokens=200` 的**质量与格式遵循度尚未验证** —— 需要 recap 的提示词实现后才能测。
  ⇒ 这条留到 Task 1.3 完成时用**真实调用**补验，不靠猜。

## 0.3 休眠的自动化验证 ✅（方案已定，实现落在 4.x / 5.1）

休眠是**时间条件**，E2E 等不起 30 分钟。定下的方案：

| 项 | 结论 |
|---|---|
| 诊断接口 | `GET /qq-bridge/recap?sessionId=` → `enabled / sleepMinutes / sleepMs / eligible / reason / willInject / last` |
| 回拨钩子 | 允许把 `lastActivityAt` 打到过去，**仅在 `dryRun === true` 或 `recap.debugForce === true` 时生效** |
| 钩子边界 | **只回拨内存值**；不写库、不改配置、不影响其它会话 |
| 必须有的单测 | 「钩子关闭时，回拨请求无效」 |

> 这里刻意不做成 `/health?inject=...` 那种通用后门 —— 那种会跟着上生产。

## 对 tasks.md 的影响

| 任务 | 变化 |
|---|---|
| Task 0.1 / 0.2 / 0.3 | 全部有结论 → 可勾选 |
| **新增** Task 0.4 | 修 `quick` 的 `stop` 缺陷 + 4 条回归锁（**已顺手做完**，因为它阻塞 0.3 的验证） |
| Task 1.2 | 明确「保留尾部」（API 返回升序、末条最新） |
| Task 1.3 | 增加「用真实调用验 `maxTokens=200` 的格式遵循度」作为完成条件 |
| Task 2.1 | 明确「群不存在返回空数组，不靠报错判失败」 |

## 0.4 真机验证发现的一个行为特征（2026-11-27）

### `injectHiddenContext` 是 append-only ⇒ 背景会累积

用 trace 调试视图核对「背景真的进了模型上下文」时，在同一个会话的 `messages` 里
数到了 **9 段**「群聊背景」：

```
[1] 【群聊背景 · 你刚睡了 刚刚】      ← 最早那轮（旧代码）留下的
[2] 【群聊背景 · 你刚睡了 1 小时】
...
[9] 【群聊背景 · 你刚睡了 1 小时】    ← 本轮注入的（正确）
```

原因：`injectHiddenContext` 往 session append 事件，**不会替换旧的**。
DSH 的 session 事件是 append-only，插件层删不掉。

**影响**：
1. 白烧 token（每段约 100 字）
2. 模型会同时看到**互相矛盾**的信息（「刚刚」vs「1 小时」）

**正常使用下不会这么夸张** —— 这 9 段是我反复 `rewind` 测试造出来的。
真实场景「每次冷场才一次」，频率低得多，而且 DSH 的 compact 会清理老消息。

**已做的缓解**：注入文本末尾加
`更早的背景已过期，以这段为准` —— 让模型知道该信哪份（有断言锁住）。

**没做**（记为已知限制）：真正的「只保留一段」需要知道旧事件的 seq 并做
`surfaceOp: replace`，复杂度不低且收益有限（频率低 + compact 会清）。
如果以后发现长期会话里背景确实积太多，再考虑。