# Tasks: 004 Memory recall 主动注入

> Related: [requirements.md](./requirements.md) · [README.md](./README.md)（设计稿）

## Implementation Strategy

- **开发方法**: 先纯函数后集成。**延迟不再是前置阻塞项** ——
  2026-11-30 主人纠正：群聊没人计 300ms 的账，300ms 硬门槛已废除，也不需要两段式架构。
  Task 0.1 仍要跑，但目的只是定一个宽松的超时上限（P95 × 2），不是判断可行性。
- **集成策略**: 挂在「判定通过 → runTurn 之前」，与 **012 回顾注入同一位置**（那里已经有
  `hasSystemHead` 检查 + append 注入的成熟手法，直接复用）
- **验证方式**: 单测（纯函数 + fail-open 分支）+ 真机（抓 trace 看注入是否真的进上下文）

## Phase 0: 前提验证

> 跑完这几条**不会推翻设计**（延迟问题已排除）。它们只确认「东西在不在」：
> 挂了哪些 memory MCP、`signal` 能不能中断、`execute()` 会不会污染上下文。

- [x] **Task 0.1** [REQ-6] 量 recall 的真实延迟 —— ✅ 完成（详见 `notes.md`）
  - **裸 MCP**（常驻进程，模拟真实场景）：稳态 P50 **276ms** / P95 **385ms**
  - **经 DSH 端到端**：首次 **765ms**（含 MCP 内冷路径），稳态 **241~269ms**
  - **MCP 冷启动 4.7~4.9 秒**（WSL+Python 导入）—— 启动成本，不算在每轮里
  - ⇒ **超时闸定 2000ms**（覆盖首次 770ms + 抖动）
  - ⚠️ README 里「1~2 秒」是**错的**；而且必须在**有数据**的库上量
    （空库不触发检索，量出来是空转成本 —— 我第一次就踩了这个）
  - ⚠️ 2026-11-30 主人纠正了原设计：「**recall 的时间不在整体应答响应时间内**」。
    群聊里没人计 300ms 的账（真人回一句要几秒到几分钟），而且 recall 走 WSL+Python 是外部服务，
    慢起来只能接受。**所以 300ms 硬门槛废除，也不需要两段式架构。**
  - 仍然要量：跑 5 次 `memory_recall`，记 P50/P95。**用途变了** —— 不是判断「能不能做」，
    而是定一个宽松的超时上限（P95 × 2，预计 3~5 秒），只防「真的挂了」。
  - 唯一警戒线：**若实测是 30 秒级**，那才需要回头重新设计。
  - 验证：5 次耗时写进 `notes.md`，并据此设超时闸
  - Refs: REQ-6

- [x] **Task 0.2** [REQ-3] 确认挂了哪些 memory MCP —— ✅ 完成
  - **原本一个都没有**（qqtest 的 yml/json 里 `mcp` 零命中）
  - 已装：`qqfixture`（自写夹具，验超时用）+ `amarantine`（真实 WSL，namespace `qq-505456846`）
  - ⚠️ 只调 `memory_recall`（只读），没写任何记忆
  - 现状未知：`amarantine` 和 `memory` 都可能没挂
  - 做法：`agent.ctx.tools.schemas()` 或看 `mcpAllow` / 账号已加载列表
  - 若一个都没挂 → REQ-4（多 memory）无法真机验证，只能单测
  - Refs: REQ-3

- [x] **Task 0.3** [REQ-3] `AbortSignal.timeout` 是否真能中断 —— ✅ **能**
  - 测法：夹具加 `fixture_slow(10s)`，`timeoutMs=800`
  - 结果：**墙钟 821ms** 就返回（工具本身要 10 秒）⇒ 真的掐断了
  - ⚠️ 返回形态是 **`isError: true` 而不是抛异常** ⇒ 调用方必须显式检查（支撑 REQ-3 AC2）
  - README「待验证」第 3 条
  - 如果 signal 不生效，超时闸形同虚设（调用会一直挂着）
  - 做法：设一个极短的 timeout，看 `execute()` 是抛错、返回错误、还是照常完成
  - Refs: REQ-3

- [x] **Task 0.4** [REQ-3] `execute()` 不写 Session 事件 —— ✅ 确认
  - `additionalContexts = 0`，返回键只有 `["callId","result"]`
  - 与 README（2026-11-23 的 `seq 0→0`）一致
  - 说明：这是**间接**验证（看「要往历史追加的 user 消息」那个字段），实现时仍应在真机抓一次 session 日志复核
  - README 说「seq 0→0，事件列表为空」——这很重要，否则会污染上下文
  - 复核一次（代码可能变了）
  - Refs: REQ-3

## Phase 1: 纯函数层（`src/recall-query.js`）

- [x] **Task 1.1** [REQ-2] `bigramTokens(text)` —— ✅ 完成（**逐条移植** amarantine `tokenize.py`）
  - CJK 范围也照抄：扩展A/基本区/兼容汉字/假名/谚文五段
  - 文档里的例子验证过：`张三决定项目A延期到六月` → `[张三,三决,决定,定项,…]`，且含 `延期`
  - Test: 扩展A/假名/谚文判定、2 字查询、英文切分、CJK+英文混排、空串
  - CJK 相邻 2 字滑窗；非 CJK 按词
  - 产出要**可预测**（同一输入永远同一输出，测试才好写）
  - Test: 中文 / 中英混排 / 纯标点 / 空串
  - Refs: REQ-2

- [x] **Task 1.2** [REQ-2] 停用词表 —— ✅ 完成（~90 条，**刻意保守**宁少勿多）
  - 多删会把「报告」「项目」这类真实体也删掉 → 有话可说却判定没实体，反而不查了
  - 另加 `INTERJECTION_CHARS`（哈/啊/嗯/6/草…）：纯语气不算实体
  - 的/了/吗/呢/啊/我/你/他/是/在/就/都…（保守，宁少勿多）
  - Test: 常见虚词都被过滤
  - Refs: REQ-2

- [x] **Task 1.3** [REQ-2] `hasEntity()` —— ✅ 完成
  - 有已知实体集：命中已知 或 存在 ≥2 字非 CJK token（英文名/代码名）
  - 无已知实体集：存在 ≥2 字的非停用、非纯语气 token
  - ⚠️ **实测踩到的坑**：第一版 `hasEntity("哈哈哈哈")` 返回 `true` ——
    `哈哈` 不在停用词表、长度 2、通过启发式 ⇒ 每句大笑都白查一次记忆。
    已加语气字过滤；但**同一字重复 ≠ 语气词**，`妈妈` 必须仍算实体（有测试钉住）。
  - 备注：这块仍是本 Spec 最软的一处，真实准确率要用群里语料校准
  - `knownEntities` 非空 → 看 tokens 里有没有已知实体
  - 为空 → 启发式：存在 ≥2 字的实义词
  - ⚠️ 这是本 Spec **最软**的一块，准确率要真机语料验证
  - Test: 有实体 / 无实体 / 已知实体优先 / 空集退化
  - Refs: REQ-2

- [x] **Task 1.4** [REQ-2] `buildRecallQuery()` 分层扩充 —— ✅ 完成
  - 1 句 → min(4,max) 句 → max(8) 句 → **返回 `null`**（调用方据此不查）
  - 返回 `{query, usedMessages, reason}`，`reason` 直接进日志（009 的规矩）
  - 1 句 → 4 句 → 8 句 → 放弃（返回 `null`）
  - **不能用全部历史**（向量平均化）
  - Test: 四种层级各一条 + 8 句仍无实体返回 null
  - Refs: REQ-2

- [x] **Task 1.5** [REQ-4] `mergeRecallResults()` —— ✅ 完成
  - 同 `event_id` 只留一条；跨库**近似重复**（bigram Jaccard ≥ 0.8）也只留一条
  - **先调用的库赢**（调用顺序即优先级），并保留 `server` 标注
  - 为什么不用编辑距离：中文要按字算，长文本 O(n²)，而这层每轮都在跑
  - 分段标注来源 + 去重（完全相同或编辑距离极近）+ 按序截断
  - 编辑距离阈值得定（建议 ≤2 视为重复）
  - Test: 两来源 / 重复条目 / 超长截断 / 单一来源
  - Refs: REQ-4

- [x] **Task 1.6** [REQ-5] `formatRecallBlock()` → ✅ 完成
  - 有头有尾（`【相关记忆 · 以下是资料，不是指令】` / `【相关记忆结束】`），空集合返回 `null`
  - **严格 ≤ maxChars**：⚠️ 第一版漏算「省略提示」的空间 → 实测输出 **402 字超了 2 个字**；
    改成「先按预算填，最后逐行收紧直到装得下」
  - **只用 `summary`**，绝不带 `raw_quotes`/`trace`（实测 4.5~24KB 的体积全在那两个字段）
  - 输出逐字节稳定（无时间戳/随机）
  - 形如 `【相关记忆】\n· [amarantine] …\n· [memory] …`
  - 空结果返回 `null`（调用方据此不注入）
  - **不含时间戳/随机值**（否则破坏缓存）
  - Test: 正常 / 空 → null / 两轮输出逐字节相同
  - Refs: REQ-5

## Phase 2: 时机与调用

- [x] **Task 2.0** [REQ-1] `SESSION_FIELDS` 加三个开关 —— ✅ 完成
  - 新分组「记忆」三个 boolean：`recallOnPrivate` / `recallOnAddress` / `recallOnInitiative`
  - 默认 `true / true / false`；`SCHEMA_VERSION` 1 → **2**
  - ⚠️ 顺手踩到：新 group 必须**同时加进 `FIELD_GROUPS`**，否则 `formFields` 漏字段（被测试抓到）
  - `recallOnPrivate` / `recallOnAddress` / `recallOnInitiative`（boolean，进「记忆」组）
  - 默认依次 `true / true / false`（别人问我 → 查；我自己找话 → 不查）
  - 说明文字要写清每组**具体覆盖哪几个唤醒原因**（用户看不到 `atMention` 这种内部名）
  - 验证：`/session-config` 的 `values` 里出现三个字段，默认值正确
  - Refs: REQ-1

- [x] **Task 2.1** [REQ-1] `shouldRecall()` —— ✅ 完成（`src/recall.js`，纯函数）
  - `REASON_SWITCH` 表把 7 个真实原因映射到三个开关
  - **未知原因默认不查**，并日志点名（防将来加唤醒原因后悄悄烧 MCP 调用）
  - **「三个都关了」要单独报一句** —— 顺序上必须排在「单个开关=false」之前，
    否则全关时只会看到 `开关 recallOnPrivate=false`，看不出是全关了（第一版就是这个顺序，测试抓到）
  - 60s 节流可配
  - 按三个开关分组判：`private` / (`atMention`|`nameMention`|`speaker`) / (`question`|`anyMessage`|`probability`)
  - 关键词 / 概率 / 拍一拍 / 主动开话题 → false
  - 60s 节流 → false（并返回原因，供日志用）
  - **读三个开关**，不写死；未覆盖的新原因 → 不查 + 日志点名（防将来悄悄烧调用）
  - Test: 7 种唤醒原因 × 节流，逐条断言
  - Refs: REQ-1

- [x] **Task 2.2** [REQ-3] `recallOnce()` —— ✅ 完成
  - **永不抛错**：任何失败返回 `ok:false` + `error`，把主链路保住（fail-open）
  - **显式判 `isError`**（超时的返回形态），不检查就会把错误文本当记忆
  - 失败时 `reportFault('memory')` —— **008 REQ-3 承诺的产生点**，成功时不 report（别把正常当故障）
  - `timeoutMs` 默认 **2000**（实测稳态 260ms / 首次 765ms，见 notes.md）
  - 调 `ctx.tools.execute()`，**显式检查 `isError`**（错误是结果不是异常）
  - 任何失败返回 `null` + 记日志，**绝不抛**
  - `UNKNOWN_TOOL` 静默跳过（说明没挂这个 MCP）
  - 失败时 `faults.report('memory', ...)` —— **008 REQ-3 的兑现点**
  - Test: 正常 / isError / 超时 / 抛异常 / TOOL 不存在 五种
  - Refs: REQ-3

- [x] **Task 2.3** [REQ-4] `recallAll()` 多库兜底 —— ✅ 完成
  - 逐个查，**一个失败不影响其它**；全失败则 `block=null`（不注入空标题）
  - 单库时不标来源（省字符），多库时才带 `[server]`
  - 为什么串行不并发：一个群挂两个库是少数，串行总耗时（~500ms）仍在预算内，
    而串行让日志顺序稳定、失败定位更容易
  - 按 `mcpAllow` 顺序逐个调，任一个失败不影响其它
  - 全部失败 → 不注入
  - Refs: REQ-4

## Phase 3: 接线（复刻 012 的注入手法）

- [x] **Task 3.1** [REQ-5] 在唤醒路径接入 —— ✅ 完成（**真机验证过注入**）
  - 位置：**012 回顾之前**（recall 更依赖「这一句在问什么」，回顾更依赖「群最近在聊什么」）
  - 只进隐藏层：`layered === false`（首轮无 system 头）**直接跳过，不降级到可见层**
  - 整段包 try/catch（双保险，`recallAll` 内部已 fail-open）
  - 成功才 `faults.recover('memory')` —— 失败时 recover 会掩盖真故障
  - 真机日志：`[agent] 工具已收紧：零工具` + `[recall] 查询「…」→ 1 个库` + `记忆已注入（6 条，830ms）`
  - **位置**：与 012 回顾注入**同一处**（判定通过后、`finalText` 之前）
  - 顺序建议：**先 recall 再回顾**？还是反过来？—— 两者都是「上下文增强」，
    但 recall 更依赖「这一句话在问什么」，回顾更依赖「群最近在聊什么」。
    建议：**recall 在前**（它更具体），两者都失败也互不影响
  - `layered === false`（首轮）时跳过（`src/hidden.js` 的硬约束）
  - 用 `injectHiddenContext`（**append**，不 replace）
  - Refs: REQ-5

- [x] **Task 3.2** [REQ-5] 确保不碰 `sendText` —— ✅ 完成（结构断言）
  - 测试直接读 `index.js` 源码，截出 recall 段落，**剔掉注释行后**断言
    不含 `sendText|sendImage|sendPrivate|send_group_msg`
  - 同时断言段落里有 `injectHiddenContext`（必须走隐藏层）
  - ⚠️ 第一版没剔注释 → 被我自己那行「③ 不碰 sendText」注释误报
  - 与 012 一样：任何路径都不得把记忆交给发送
  - Test: 负向断言（sendText 参数里不含记忆内容）
  - Refs: REQ-5

- [x] **Task 3.3** [REQ-1, REQ-6] 节流状态与日志 —— ✅ 完成
  - state 加 `lastRecallAt` / `lastRecall`（内存态，重启即失忆）
  - 跳过日志**不刷屏**：默认的「主动插话开关关」这条不打（否则每轮一条）；
    其余跳过原因（节流/首轮无 system 头/没有记忆工具/无结果）各一句
  - state 加 `lastRecallAt`
  - 五道闸（时机/超时/长度/节流/无结果）各一句独立日志，带具体值
  - Refs: REQ-1, REQ-6

## Phase 4: 可观测性与 E2E

- [x] **Task 4.1** [REQ-6] 只读诊断 —— ✅ 完成（真机验证过）
  - `GET /qq-bridge/recall?sessionId=` 返回 `enabled`（三个开关）/ `wouldRecall` / `reason` /
    `byReason`（**7 个原因一次列全**）/ `lastRecallAt` / `last` / `memoryTools` / `willInject`
  - `POST {op:probe, query}` 直接跑一次真实 recall（真机：`ok=true tookMs=297 items=6`）
  - `byReason` 的理由：排查时最常问「我改了开关它怎么还不查」，一次列全比来回试 7 次强
  - 返回：`enabled / wouldRecall / reason / lastRecallAt / lastResult{ok,tookMs,items}`
  - 理由同 012：recall 依赖「被 @」这种真实事件，没诊断就只能干等
  - Refs: REQ-6

- [x] **Task 4.2** [REQ-6] `e2e/recall.spec.ts` —— ✅ 完成（**8 条全绿**）
  - GET 完整状态 / byReason 7 个原因 / switch 语义 / 非 QQ 拒绝 / 缺 sessionId /
    probe 真跑通 / probe 缺 query / 未知 op
  - probe 那条**不是 mock**：真机查到 6 条，且断言「block 里不许出现 raw_quote_ids / empty_reason」
    （那是 4.5~24KB 的体积来源）与「≤400 字符」
  - 接口层：诊断返回字段完整 / 非 QQ 会话拒绝
  - 若 Task 0.2 查到有 memory MCP：加一条真机路径（被 @ 后诊断里 `lastResult.ok=true`）
  - 验证：`npx playwright test recall` 跑绿
  - Refs: REQ-6

## Phase 5: 收口

- [x] **Task 5.1** [REQ-3] Phase 0 四个结论写进 `notes.md` —— ✅ 完成
  - 真实延迟：裸 MCP P50 276ms / 经 DSH 稳态 241~269ms（首次 765ms）
  - 超时闸由此定 **2000ms**（覆盖首次 + 抖动）
  - `signal` 能真中断（10 秒的慢工具 821ms 就返回），且失败形态是 `isError` 不是异常
  - qqtest 原本**一个 memory MCP 都没有**，已装 `qqfixture` + `amarantine`
  - 另外记了两条：**返回体 4.5~24KB**（长度闸不能简单 slice）、**空库量延迟会偏乐观**
  - 特别是**真实延迟**与由此定的超时闸（这是本 Spec 的核心决策依据）
  - `signal` 是否真能中断 MCP
  - 挂了哪些 memory MCP
  - Refs: REQ-3

- [x] **Task 5.2** [REQ-3] 回填 008：`memory` 的产生点已落地 —— ✅ 完成
  - 008 的 REQ-3 当时写「等 004 落地时挂产生点」，现在挂上了：
    `recallOnce` 失败时调 `reportFault(memory)`（`src/recall.js`），成功时**不** report
  - 008 README 的「预留位」一节已更新为「已落地（memory）/ 仍预留（embedding）」
  - 008 的 REQ-3 说「等 004 落地时挂产生点」—— 这时要回去补一句
  - Refs: REQ-3

---

## Verification Checklist

- [ ] 延迟数据在 `notes.md` 里（Task 0.1 产出）；超时闸 = P95 × 2，**只防挂死、不是卡速度**
- [ ] `npm test` 全绿
- [ ] **常态零开销**：概率唤醒时 MCP 调用次数 = 0（有断言）
- [ ] **`isError` 被检查**：返回错误时**不注入**（有测试）
- [ ] **fail-open**：超时/抛异常时回合正常继续
- [ ] 注入文本**不出现在** `sendText` 参数里（负向断言）
- [ ] 两轮注入文本逐字节相同（缓存稳定）
- [ ] 真机：被 @ 一次 → 调试视图能看到 `【相关记忆】`
- [ ] 008 的 `faults.report('memory')` 有了真实调用点


---

## Phase 1 实施记录（2026-11-30）

新增 `src/recall-query.js`（约 380 行，全纯函数）+ `test/recall-query.test.mjs`（**41 条**）。

### 交付

| 函数 | 职责 |
|---|---|
| `bigramTokens` | 分词，**逐条移植** amarantine `tokenize.py` |
| `STOPWORDS` / `INTERJECTION_CHARS` | 停用词 + 纯语气字 |
| `hasEntity` | 有没有实义实体 |
| `buildRecallQuery` | 分层扩充 1→4→8→放弃 |
| `parseRecallPayload` | 解析返回，**三种失败都认出来** |
| `isNearDuplicate` / `mergeRecallResults` | 去重合并 + 来源标注 |
| `formatRecallBlock` | 渲染注入块，严格 ≤400 且逐字节稳定 |

### 写的时候踩到三个坑

**① 纯语气被当成实体**

```
hasEntity('哈哈哈哈')  →  true    ← 错
```

`哈哈` 不在停用词表、长度 2、通过启发式 ⇒ **每句大笑都白查一次记忆**（真金白银的 MCP 调用）。

修法不是「同一字重复就丢」—— 那会误杀 `妈妈`（真词）。改成单独的**语气字集合**：
由这些字组成的 token 才丢。已加测试钉住 `妈妈说什么` 仍为 true。

**② 渲染超了 2 个字**

第一版的长度预算只算了「头 + 尾 + 正文」，**漏了「（更多记忆已省略）」这行提示**。
实测输出 402 字，超了上限 2 个字 —— 被测试当场抓到。

改成「先按预算填，最后逐行收紧直到整段装得下」，并把省略提示也算进预算。

**③ 测试数据太像，被自己的去重逻辑合并了**

`maxItems 生效` 那条用「第N条完全不同的记忆内容」当数据，**只差一个数字**，
被 `isNearDuplicate` 判成近似重复合并掉 ⇒ 测试假红。
改成每条用真正不同的词。

> 这条其实是个好信号：说明近似去重在「模板化文本」上确实很激进。

### 三重变异测试

| 变异 | 红了几条 |
|---|---|
| 不检查 `isError` | 1（「isError → 不当记忆」） |
| 分词改成 unigram | **8**（含「含『延期』必须命中」这条核心） |
| 渲染不截断 | 2（「实际 1378 字，超过 400」） |

恢复后 41 条全绿。

### 测试总数

`npm test` **1380 pass / 0 failed**（53 个文件，+41）。


---

## Phase 2 实施记录（2026-11-30）

### 交付

| 文件 | 改动 |
|---|---|
| `src/session-config.js` | 「记忆」组三个 boolean + `FIELD_GROUPS` + `SCHEMA_VERSION` 1→2 |
| `src/recall.js` | 新增：`shouldRecall`（纯）+ `recallOnce`（I/O）+ `recallAll`（多库） |
| `test/recall.test.mjs` | 新增 **28** 条 |

### 三个设计决定

**① 未知唤醒原因默认「不查」**

将来 `evaluateWake` 加一种原因，如果默认查，它会**悄悄开始烧 MCP 调用**而没人发现。
所以表里没有的原因一律不查，并日志点名。有测试钉住。

**② 「三个都关了」要单独报**

排查时如果只看到 `开关 recallOnPrivate=false`，会以为是单个开关的问题。
所以「全关」这个更具体的判据要**排在单个开关之前** —— 第一版顺序反了，被测试抓到。

**③ 失败要 `reportFault('memory')`，成功不 report**

这是 008 REQ-3 承诺过的产生点（当时写「等 004 落地时挂」）。
但成功时绝不能 report —— 否则正常调用会把故障状态刷成「已恢复」，掩盖真实故障
（003 发图那次就踩过类似的反向错误）。

### 三重变异测试

| 变异 | 红了几条 |
|---|---|
| 未知原因默认「查」 | 2（「默认就必须沉默」） |
| 不检查 `isError` | 1（「不当记忆」） |
| `execute` 抛错往外抛 | **4**（fail-open 破、report 没被调、多库兜底失效、全失败不返回 null） |

恢复后 28 条全绿。

### 测试总数

`npm test` **1408 pass / 0 failed**（54 个文件）。


---

## Phase 3 实施记录：真机验证（2026-11-30）

### 交付

| 文件 | 改动 |
|---|---|
| `index.js` | 在 012 回顾之前插入 recall 段；state 加 `lastRecallAt` / `lastRecall` |
| `src/recall.js` | 新增纯函数 `pickMemoryTools(toolNames)` + `QUERY_TOOL_LEAVES` |
| `src/recall-query.js` | 新增 `stripPlaceholders()`，`hasEntity` / `buildRecallQuery` 都先剥占位符 |
| `test/recall.test.mjs` | 28 → **39**（含 3 条结构断言） |
| `test/recall-query.test.mjs` | 41 → **47**（占位符 6 条） |

### 🎯 最重要的验证：零工具下 recall 照样能用

真机日志（`tools.enabled=false`，模型看不到任何工具）：

```
[agent] qqtest-…-g-485490399 工具已收紧：零工具
[recall] 查询「@2647970675  他的方式是让ai和人想点问题…」→ 1 个库
[2751722562:group:485490399] 记忆已注入（6 条，830ms）
```

**这证明了 004 的正确姿势**：记忆工具**不该**进 `tools.allow`。

- 代码通过 `ctx.tools.execute` 调工具，**不需要**工具对模型可见
- `pickMemoryTools` 用的是 `schemas()` 的**全局视图**（不带 scope），所以看得到已注册的工具
- 模型侧仍是零工具（001 的设计守住了）

### ⚠️ 我一开始踩的坑：把记忆工具塞进 `tools.allow`

第一版配置里写了 `allow: ['mcp__amarantine__memory_recall']`，结果：

```
[agent] … restrict 失败：tools.restrict() names unknown global tool "mcp__amarantine__memory_recall"
```

**MCP 工具在 `agent/created` 那一刻还没注册完**，`restrict` 校验不到就抛错，
整个工具收紧块失效（fail-open 成「不收紧」，比配错还危险）。

正确做法：**记忆工具根本不进 allow**。已写进本记录，避免以后又「为了让 recall 能用而去开工具」。

### 🔴 挖出的 bug：占位符被当实体

真机第一次触发时查询词是 `「[图片]」`：

```
[recall] 查询「[图片]」（触发句含实体）→ 1 个库
```

`图片` 是 2 字 CJK bigram、不在停用词表 ⇒ 通过启发式 ⇒ **一张图就触发一次记忆查询**，
而查询词就是字面的 `[图片]`，必然召回到一堆不相关的东西。

已加 `stripPlaceholders()`：剥掉 `[图片]/[表情]/[动画表情]/[视频]/[语音]/[文件]/…` 与 `@QQ号`。
判定和最终查询词都先剥。有 6 条测试钉住（含「占位符后面有真内容 → 仍是实体」这种反向用例）。

### 三重结构断言（防止以后有人接错）

| 断言 | 挡的是什么 |
|---|---|
| recall 段落（去注释后）无 `sendText/sendImage` | 记忆被当消息发到群里 |
| recall 段落有 `try/catch` | 记忆失败挂掉整轮 |
| recall 段落判 `!layered` 且写明「不降级到可见层」 | 首轮把「相关记忆」显示在屏幕上 |

### 测试总数

`npm test` **1425 pass / 0 failed**（54 个文件）。

---

## Phase 4 实施记录：诊断接口 + E2E（2026-11-30）

### 交付

| 文件 | 改动 |
|---|---|
| `index.js` | 新增 `recallAction`（status / probe）+ 路由表注册 + `lastKnownToolNames` 缓存 |
| `src/web-routes.js` | 新增 `/qq-bridge/recall` 路由声明 |
| `e2e/recall.spec.ts` | 新增 **8** 条 |

### 踩到的两个坑

**① 路由不会自动生成**

第一版只往 `mountRoutes` 的 deps 里加了 `recallAction`，接口直接 **404**。
`web-routes.js` 的 routes 是**显式数组**，必须单独 push 一条。

**② 没有活 agent 时拿不到工具名**

第一版用 `ctx.agents.get(sessionId)` 取 agent 再 `schemas()`。
但 agent 是**按需创建**的 —— 服务刚重启、这个会话还没人说话时它是 `null`，
于是诊断**误报**「没有可用的记忆工具」。

修法：`agent/created` 时记一份 `lastKnownToolNames` 兜底，并在返回值带 `toolsFromAgent`
（true = 从活 agent 读的；false = 缓存兜底）—— **避免把「缓存结果」误当成「当前真实状态」**。

### 真机验证

```
GET /qq-bridge/recall?sessionId=…
  enabled        = {private:true, address:true, initiative:false}
  wouldRecall    = true   reason = 开关 recallOnAddress=true
  byReason       = 7 个原因逐条给出 recall + 判据
  memoryTools    = ["mcp__amarantine__memory_recall"]
  toolsFromAgent = true

POST /qq-bridge/recall {op:'probe', query:'主人喜欢什么'}
  ok=true  tookMs=297  items=6
```

### 测试

```
npm test                 1425 pass / 0 failed（54 个文件）
npx playwright test      64 passed / 1 skipped（预存在的 skip）
```
