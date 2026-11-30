# Tasks: 004 Memory recall 主动注入

> Related: [requirements.md](./requirements.md) · [README.md](./README.md)（设计稿）

## Implementation Strategy

- **开发方法**: **先量延迟，再写代码**。README 说 `ctx.tools.execute()` 跑一次 recall 要 **1~2 秒**，
  而设计的超时闸是 300ms —— 这一条没定，写什么都没意义
- **集成策略**: 挂在「判定通过 → runTurn 之前」，与 **012 回顾注入同一位置**（那里已经有
  `hasSystemHead` 检查 + append 注入的成熟手法，直接复用）
- **验证方式**: 单测（纯函数 + fail-open 分支）+ 真机（抓 trace 看注入是否真的进上下文）

## Phase 0: 前提验证（**这一阶段可能推翻整个设计**）

- [ ] **Task 0.1** [REQ-6] **量出 recall 的真实延迟**（最关键的一步）
  - README 说探针里一次约 **1~2 秒**，而超时闸设计是 300ms ⇒ 会永远超时
  - 做法：用 `ctx.tools.execute()` 对真实 memory 跑 5 次 `memory_recall`，记录每次耗时与 P50/P95
  - 按结果定超时闸：
    | 实测 | 决策 |
    |---|---|
    | < 300ms | 按原设计（300ms） |
    | 300ms ~ 1.5s | **放宽到 1500ms**，接受回合变慢（要评估对「必说」的影响） |
    | > 1.5s | 改**两段式**（先回不含记忆的，记忆稍后补）或**放弃本 Spec** |
  - 验证：把 5 次实测耗时写进 `notes.md`
  - Refs: REQ-6

- [ ] **Task 0.2** [REQ-3] 确认 qqtest 里到底挂了哪些 memory MCP
  - 现状未知：`amarantine` 和 `memory` 都可能没挂
  - 做法：`agent.ctx.tools.schemas()` 或看 `mcpAllow` / 账号已加载列表
  - 若一个都没挂 → REQ-4（多 memory）无法真机验证，只能单测
  - Refs: REQ-3

- [ ] **Task 0.3** [REQ-3] 确认 `AbortSignal.timeout` 对 stdio MCP 是否真的生效
  - README「待验证」第 3 条
  - 如果 signal 不生效，超时闸形同虚设（调用会一直挂着）
  - 做法：设一个极短的 timeout，看 `execute()` 是抛错、返回错误、还是照常完成
  - Refs: REQ-3

- [ ] **Task 0.4** [REQ-3] 确认探针结论：`ctx.tools.execute()` **不写 Session 事件**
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

- [ ] **Task 2.1** [REQ-1] 判据函数 `shouldRecall({reason, scope, lastRecallAt, now})`
  - `atMention` / 被引用 / `mustReply` / `private` → true
  - 关键词 / 概率 / 拍一拍 / 主动开话题 → false
  - 60s 节流 → false（并返回原因，供日志用）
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

- [ ] 延迟数据在 `notes.md` 里（Task 0.1 的产出），超时闸按它定（有依据，不是拍脑袋）
- [ ] `npm test` 全绿
- [ ] **常态零开销**：概率唤醒时 MCP 调用次数 = 0（有断言）
- [ ] **`isError` 被检查**：返回错误时**不注入**（有测试）
- [ ] **fail-open**：超时/抛异常时回合正常继续
- [ ] 注入文本**不出现在** `sendText` 参数里（负向断言）
- [ ] 两轮注入文本逐字节相同（缓存稳定）
- [ ] 真机：被 @ 一次 → 调试视图能看到 `【相关记忆】`
- [ ] 008 的 `faults.report('memory')` 有了真实调用点
