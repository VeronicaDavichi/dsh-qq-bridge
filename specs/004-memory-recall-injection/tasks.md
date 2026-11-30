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

- [ ] **Task 1.1** [REQ-2] `bigramTokens(text)` —— 与 amarantine 同规则
  - CJK 相邻 2 字滑窗；非 CJK 按词
  - 产出要**可预测**（同一输入永远同一输出，测试才好写）
  - Test: 中文 / 中英混排 / 纯标点 / 空串
  - Refs: REQ-2

- [ ] **Task 1.2** [REQ-2] 停用词表 `STOPWORDS`（~50 个）
  - 的/了/吗/呢/啊/我/你/他/是/在/就/都…（保守，宁少勿多）
  - Test: 常见虚词都被过滤
  - Refs: REQ-2

- [ ] **Task 1.3** [REQ-2] `hasEntity(text, knownEntities)` —— 实体判定
  - `knownEntities` 非空 → 看 tokens 里有没有已知实体
  - 为空 → 启发式：存在 ≥2 字的实义词
  - ⚠️ 这是本 Spec **最软**的一块，准确率要真机语料验证
  - Test: 有实体 / 无实体 / 已知实体优先 / 空集退化
  - Refs: REQ-2

- [ ] **Task 1.4** [REQ-2] `buildRecallQuery(messages, {knownEntities})` —— 分层扩充
  - 1 句 → 4 句 → 8 句 → 放弃（返回 `null`）
  - **不能用全部历史**（向量平均化）
  - Test: 四种层级各一条 + 8 句仍无实体返回 null
  - Refs: REQ-2

- [ ] **Task 1.5** [REQ-4] `mergeRecallResults(sources)` —— 多来源合并
  - 分段标注来源 + 去重（完全相同或编辑距离极近）+ 按序截断
  - 编辑距离阈值得定（建议 ≤2 视为重复）
  - Test: 两来源 / 重复条目 / 超长截断 / 单一来源
  - Refs: REQ-4

- [ ] **Task 1.6** [REQ-5] `formatRecallBlock(sources)` → `string | null`
  - 形如 `【相关记忆】\n· [amarantine] …\n· [memory] …`
  - 空结果返回 `null`（调用方据此不注入）
  - **不含时间戳/随机值**（否则破坏缓存）
  - Test: 正常 / 空 → null / 两轮输出逐字节相同
  - Refs: REQ-5

## Phase 2: 时机与调用

- [ ] **Task 2.0** [REQ-1] `SESSION_FIELDS` 加三个开关
  - `recallOnPrivate` / `recallOnAddress` / `recallOnInitiative`（boolean，进「记忆」组）
  - 默认依次 `true / true / false`（别人问我 → 查；我自己找话 → 不查）
  - 说明文字要写清每组**具体覆盖哪几个唤醒原因**（用户看不到 `atMention` 这种内部名）
  - 验证：`/session-config` 的 `values` 里出现三个字段，默认值正确
  - Refs: REQ-1

- [ ] **Task 2.1** [REQ-1] 判据函数 `shouldRecall({reason, scope, lastRecallAt, now})`
  - 按三个开关分组判：`private` / (`atMention`|`nameMention`|`speaker`) / (`question`|`anyMessage`|`probability`)
  - 关键词 / 概率 / 拍一拍 / 主动开话题 → false
  - 60s 节流 → false（并返回原因，供日志用）
  - **读三个开关**，不写死；未覆盖的新原因 → 不查 + 日志点名（防将来悄悄烧调用）
  - Test: 7 种唤醒原因 × 节流，逐条断言
  - Refs: REQ-1

- [ ] **Task 2.2** [REQ-3] `recallOnce({ctx, agent, toolName, query, timeoutMs})`
  - 调 `ctx.tools.execute()`，**显式检查 `isError`**（错误是结果不是异常）
  - 任何失败返回 `null` + 记日志，**绝不抛**
  - `UNKNOWN_TOOL` 静默跳过（说明没挂这个 MCP）
  - 失败时 `faults.report('memory', ...)` —— **008 REQ-3 的兑现点**
  - Test: 正常 / isError / 超时 / 抛异常 / TOOL 不存在 五种
  - Refs: REQ-3

- [ ] **Task 2.3** [REQ-4] 多 memory 兜底调用
  - 按 `mcpAllow` 顺序逐个调，任一个失败不影响其它
  - 全部失败 → 不注入
  - Refs: REQ-4

## Phase 3: 接线（复刻 012 的注入手法）

- [ ] **Task 3.1** [REQ-5] 在 `index.js` 的唤醒路径接入
  - **位置**：与 012 回顾注入**同一处**（判定通过后、`finalText` 之前）
  - 顺序建议：**先 recall 再回顾**？还是反过来？—— 两者都是「上下文增强」，
    但 recall 更依赖「这一句话在问什么」，回顾更依赖「群最近在聊什么」。
    建议：**recall 在前**（它更具体），两者都失败也互不影响
  - `layered === false`（首轮）时跳过（`src/hidden.js` 的硬约束）
  - 用 `injectHiddenContext`（**append**，不 replace）
  - Refs: REQ-5

- [ ] **Task 3.2** [REQ-5] 确保**不碰** `sendText`
  - 与 012 一样：任何路径都不得把记忆交给发送
  - Test: 负向断言（sendText 参数里不含记忆内容）
  - Refs: REQ-5

- [ ] **Task 3.3** [REQ-1, REQ-6] 节流状态与日志
  - state 加 `lastRecallAt`
  - 五道闸（时机/超时/长度/节流/无结果）各一句独立日志，带具体值
  - Refs: REQ-1, REQ-6

## Phase 4: 可观测性与 E2E

- [ ] **Task 4.1** [REQ-6] 只读诊断 `GET /qq-bridge/recall?sessionId=`
  - 返回：`enabled / wouldRecall / reason / lastRecallAt / lastResult{ok,tookMs,items}`
  - 理由同 012：recall 依赖「被 @」这种真实事件，没诊断就只能干等
  - Refs: REQ-6

- [ ] **Task 4.2** [REQ-6] E2E `e2e/recall.spec.ts`
  - 接口层：诊断返回字段完整 / 非 QQ 会话拒绝
  - 若 Task 0.2 查到有 memory MCP：加一条真机路径（被 @ 后诊断里 `lastResult.ok=true`）
  - 验证：`npx playwright test recall` 跑绿
  - Refs: REQ-6

## Phase 5: 收口

- [ ] **Task 5.1** [REQ-3] 把 Phase 0 的四个结论写进 `notes.md`
  - 特别是**真实延迟**与由此定的超时闸（这是本 Spec 的核心决策依据）
  - `signal` 是否真能中断 MCP
  - 挂了哪些 memory MCP
  - Refs: REQ-3

- [ ] **Task 5.2** [REQ-3] 更新 008 的 README：`memory` 的产生点已落地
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
