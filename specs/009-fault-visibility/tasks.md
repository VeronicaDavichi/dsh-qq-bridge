---
status: in-progress
created: 2026-11-26
priority: high
parent: '002'
---

# 009 任务清单

> 派生自 [requirements.md](./requirements.md) + [README.md](./README.md) 的 Design。
> **本 Spec 无 `assets/prototype/` 原型资产**，故不含 `T-V*` 视觉对照任务；
> 视觉验收靠 `docs/shots/fault-banner-*.png` 真机截图 + 人工确认。

## Phase 0：现状核实（先看清楚再动手）

- [x] **Task 0.1** 核实 P0 已实现的部分
  - 已确认：`index.js:671` 失败时 `setWarn(session, true)`；`:637` 成功时 `setWarn(session, false)`
  - 已确认：`title.js` 的 `setWarn` 有 5s 节流 + `⚠️ ` 前缀
  - 待确认：`sessionTitle.rename` 是否真的把 `⚠️` 写到会话标题（真机看一次）
  - Test: 真机制造一次 llm 故障（把 model 改错），观察标题

- [x] **Task 0.2** 核实 `FaultReporter` 的 `KINDS` 与 `severity` 现状
  - 已确认：`KINDS` 有 `label` / `impact` / `notify`，**没有 `severity`**
  - 需新增：`severity` 字段（db=1/llm=2/embedding=3/memory=4/snowluma=0）
  - Test: `node -e` 打印 `KINDS` 校验

## Phase 1：Host 侧 —— 故障归属与 health 形状

- [x] **Task 1.1** [REQ-1, REQ-2] 会话级故障聚合
  - 新增 `Map<sessionId, Set<kind>>`，提供 `markFaultDown(sessionId, kind)` / `markFaultUp(sessionId, kind)`
  - 任一 kind down → `setWarn(session, true)`；集合清空 → `setWarn(session, false)`
  - 改造现有两处 llm 调用点走这套 API
  - `db` 故障在会话级配置/调试记录读写失败处挂上（`sessionConfigAction` / `llmCallsAction` 的 catch）
  - `snowluma` 永不参与（REQ-1 AC6）
  - Test: 新增 `test/fault-visibility.test.mjs`，覆盖 AC1/AC2/AC3/AC4/AC5/AC6

- [x] **Task 1.2** [REQ-3] `/qq-bridge/health` 增加 `faults` 数组
  - `faults.js` 的 `KINDS` 补 `severity`
  - health 返回新增 `faults: [{kind,label,impact,since,detail,severity}]`，只含 down、按 severity 升序
  - 空时返回 `[]`（不是省略字段）；`states`/`history`/`config` 不动
  - Test: `test/faults.test.mjs` 补断言（只 down / 排序 / 空数组）+ 真机 curl

- [x] **Task 1.3** [REQ-8] health 里带「为什么没生效」+ 日志拆句
  - health 增加 `why: [...]`：把「表情没生效」的三种原因分开列，带 `enabled=false` / `total=0` / `tagged=0` 具体值
  - 复查 `index.js` 是否还有「括号斜杠多因」日志
  - Test: `curl /qq-bridge/health` 看 `why`；`grep` 确认无多因日志

## Phase 2：Client 侧 —— 配置页告警区

- [x] **Task 2.1** [REQ-4] 告警区骨架
  - 在 QQ 配置视图顶部渲染 `[data-testid="fault-banner"]`
  - **无故障时整块不存在**（不是空占位）
  - 每条显示 `<label>（<时长>前）` + impact + detail
  - 配色用 `--dsw-alias-*`
  - Test: E2E `e2e/fault-visibility.spec.ts` 断言「正常时 count=0」

- [x] **Task 2.2** [REQ-5] 时长实时 + 展开历史
  - `since` → 「刚刚 / N 秒前 / N 分钟前」，30s 定时刷新（组件卸载要清 timer）
  - 「查看详情」展开 `history` 最近 10 条（再点收起）
  - Test: E2E 断言文案随时间变化、展开后能看到 detail

- [x] **Task 2.3** [REQ-6] 多条折叠
  - 1~3 条平铺；>3 条显示前 3 + 「还有 N 条」，点击展开
  - Test: 单测纯函数 `collapse(faults)` + E2E 断言

- [x] **Task 2.4** [REQ-7] 群友侧零感知回归
  - 单测：断言发送路径不读 `faults`、产出文本不含告警词
  - Test: `test/fault-visibility.test.mjs` 的「不发到群里」组

## Phase 3：E2E 与真机

- [x] **Task 3.1** [REQ-4, REQ-5, REQ-6] `e2e/fault-visibility.spec.ts`
  - 正常态：`[data-testid="fault-banner"]` 计数为 0
  - 注入故障态（直接 POST 一份伪造 health？→ 改为：用接口层写 `faults` 的测试钩子，或从 `/health` 真实注入）
  - 断言：出现告警区、文案含「前」、详情可展开、>3 条折叠
  - 非 QQ 会话：不渲染
  - Test: `npx playwright test fault-visibility` / `./harness/verify-e2e.sh fault-visibility`

- [x] **Task 3.2** 真机验证（qqtest profile）
  - 制造 llm 故障（改错 model）→ 群里发一条 → 标题出现 `⚠️`
  - 恢复（改回）→ 再发一条 → 前缀消失
  - 配置页顶部出现/消失告警区的截图 → `docs/shots/fault-banner-{down,ok}.png`
  - 群友侧：群里**看不到**任何异常
  - Test: 截图 + 日志双重证据

## Phase 4：收口

- [x] **Task 4.1** 更新文档
  - `docs/api-contracts/README.md` 补 `/health` 的 `faults` / `why` 字段
  - `specs/002-session-config-view/tasks.md` 的 Task 5.1 标记「已由 009 交付」
  - README 状态改 `complete` + 填 `completed:`
  - Test: 人工核对链接可达

---

## Verification Checklist

- [ ] Phase 0 的现状核实结论写进 notes（避免重复踩）
- [ ] 所有 Tasks 完成
- [ ] `npm test` 全绿（含新增 `fault-visibility` / `faults` 断言）
- [ ] `./harness/verify-e2e.sh fault-visibility` 跑绿
- [ ] requirements.md 每条 AC 都有对应证据（测试名或截图）
- [ ] REQ-7 的负向断言过了（群友侧零感知）
- [ ] 非 QQ 会话不渲染告警区
- [ ] 5s 节流生效（10 次抖动 ≤ 2 次改名）

---

## 实施记录（2026-11-26）

### 交付内容

| 文件 | 改动 |
|---|---|
| `src/title.js` | 新增 `faultKinds` 聚合 + `markFaultDown/Up` + `faultKindsOf`；**修了节流丢告警的缺陷**（加尾沿补改） |
| `src/faults.js` | `KINDS` 补 `severity`；新增纯函数 `faultsForUi(snapshot)` |
| `index.js` | `markSessionFaultDown/Up`（按 session）/ `markSessionFaultById`（按 id）/ `dbOk`；`healthPayload()` 增 `faults` + `why`；llm/db 故障接入；`whyNotEffective()` |
| `client/client.js` | `FaultBanner` / `humanDuration` / `collapseFaults`；配置视图顶部接入 |
| `test/fault-visibility.test.mjs` | 新增 **21 条** |
| `e2e/fault-visibility.spec.ts` | 新增 **6 条**（用 `page.route` 伪造 health，**不加生产后门**） |

### 两个真缺陷（都是做的时候发现的）

**① 节流会把告警吃掉（`src/title.js`）**

原来 `_apply` 在节流窗口内**什么都不做**。而 `setBase`（首次命名）也会写 `lastAt`——
于是「命名后 5 秒内出故障」这条最常见的路径，`⚠️` 永远上不了标题
（状态记着 warn=true，但除非之后再有状态变化，标题不会再改）。

修法：节流时排一次**尾沿改名**（窗口到点按当时真实状态再改一次）。
既保证 AC5（连续抖动最多 2 次改名），又不会丢告警。

**② `why` 里编了一条不存在的字段**

第一版写了 `config.persona.enabled` —— 而插件 Config 里**根本没有 `persona` 组**
（人设是走 `systemPrompt` 服务注入的，没有开关）。等于在「为什么没生效」里撒谎。
已改成只报真实存在的字段（`tools.enabled/allow`、`quick.enabled`、`sticker.enabled`、`llm.provider`）。

### 真机证据

**health 新结构**（真实返回）：
```
faults = 1 条: snowluma
why = 2 条
  [sticker] 表情总开关关闭，所以不会自动发表情   | 证据: sticker.enabled=false
  [tools]   工具全关（零工具），模型无法调用任何工具 | 证据: tools.enabled=false
states 键: snowluma   ← 既有字段还在
```

**告警区真实渲染**（当时 WS 真挂了，不是造假）：
```
⚠️ SnowLuma 连接（2 分钟前）   [查看详情]
影响：QQ 完全不可用，所有消息无法收发
```
截图：`docs/shots/fault-banner-down.png`

**测试**：
- `npm test` **1030 passed / 0 failed**（+21）
- E2E `fault-visibility` **6 passed / 0 skipped**
- E2E `session-config` 保持绿（未改它）

### 会话名前缀的真机验证（已补上，2026-11-26 17:2x）

**先说走过的弯路**：本来想靠「把 `llm.model` 改成不存在的名字」制造 llm 故障，
结果两轮 turn 都**成功**了 —— 因为 preflight 会**强制** `hongwang / deepseek-flash`，
配置里的 model 根本不生效。所以这个方法被自己的 preflight 化掉了。

**换成能真触发的方式**：用另一个 SQLite 连接持有写锁（`BEGIN IMMEDIATE`），
再调一次 `session-config save` → 必然 `SQLITE_BUSY` → 触发 db 故障路径。

真机日志（原文）：
```
[session-config] 读写失败（db-busy，聊天不受影响）：配置库被别的操作锁住了，稍等…
[fault] 数据库 故障：配置库被别的操作锁住了，稍等一下再试
[title] qqtest-…-g-485490399 → ⚠️ 大肥鱼乐园（485490399）      ← AC1
…
（锁释放后读一次配置）
[title] qqtest-…-g-485490399 → 大肥鱼乐园（485490399）          ← AC3
```

侧栏截图：`docs/shots/title-warn-prefix.png`（真的是 `⚠️ 大肥鱼乐园（485490399）`）。

**这验证了 REQ-1 的 AC1 与 AC3**（加前缀 / 恢复去前缀），而且是 db 类型 ——
说明多 kind 聚合在真实链路上也通，不只是单测里通过。

### 仍然没做的（明确记录）

- `memory` / `embedding` 故障**没有产生点**（004 与 001-5.x 才有），
  `markFaultDown` 的多 kind 聚合已由单测覆盖，真实挂接等那两个 Spec。
- `preset` 故障只进告警区，**不进**会话名前缀（用户明确选了 db/llm/memory/embedding 四种）。
- `llm` 类型的前缀没有单独真机触发（preflight 强制路由，无法从配置端制造失败）；
  但 llm 与 db 走的是**同一条** `markSessionFaultDown` 路径，db 已验证。
