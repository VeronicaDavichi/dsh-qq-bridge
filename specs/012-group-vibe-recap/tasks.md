# Tasks: 012 群聊气氛快照（休眠唤醒背景）

> Related: [requirements.md](./requirements.md) · [design.md](./design.md)

## Implementation Strategy

- **开发方法**: 纯函数先行（TDD）—— `recap.js` 全部逻辑先写测试再写实现，因为它的分支最多、最容易错
- **集成策略**: 按「纯函数 → transport → 配置 → index 接线 → 可观测性」顺序；每层单独可测，接线时只需串起来
- **验证方式**: 单测（`node test/*.test.mjs`）+ 接口层 E2E（`/qq-bridge/recap`）+ 真机日志；**不休眠也能自动化**（见 Task 0.3）
- **风险最高的一步**: Task 4.2（隐藏层首轮限制）—— 注入时机不对会把 session 搞 corrupt

## Phase 0: 前提验证（不写实现，先确认真相）

- [x] **Task 0.1** 核实 QQ 历史消息 API 的形状与参数 —— ✅ **已验**（见 notes.md 0.1）
  - 结论：`count` 上限 **200**（缺省 20）；返回 `data.messages[]` **时间升序、末条最新**；
    `time` 是**秒**；群不存在返回 `retcode:0 + 空数组`（**不报错**）；无 token = HTTP 401
  - 对设计的影响：`pickHistory` 要**保留尾部**；不能靠报错判失败，要判 `length < 2`
  - 已实测：`POST /get_group_msg_history { group_id, count }` → `data.messages[]`（含 `time` / `user_id` / `sender.{card,nickname}` / `message[]` / `raw_message`）
  - 待确认：`count` 上限是多少？是否支持按时间倒序/游标？返回是「最新 N 条」还是「最老 N 条」？
  - 产出写进 `notes.md`
  - Test: 手工 curl 3 次（count=1 / 20 / 200）+ 记录返回条数与时间跨度
  - Refs: REQ-2

- [x] **Task 0.2** 核实「无人设小调用」的最小可行参数 —— ✅ **已验 + 修掉 2 个真 bug**
  - 结论 A：`buildQuickSystem` 完全无人设，且 `quickDecide` 直调 `llm.stream`（不经 systemPrompt）⇒ 天然无人设
  - 结论 B：**快问快答修前从未成功过**（160 次调用全 0–2ms 空输出）。真因 `stop:['\n']` →
    provider `llm-pi-ai` 不支持 → `finish{kind:'error',UNSUPPORTED_OPTION}`；而 `for await` 遇 finish 就 break，把 reason 丢了
  - 已修：去掉 `stop`；解析只看第一行；返回并打印 `finishKind/finishDetail`
  - 修后真机：`[quick] reply（420ms，原始「0」，finish=max-tokens）`
  - 结论 C：`maxTokens=200` 的质量与格式遵循度**待 Task 1.3 用真实调用补验**
  - 复用 `src/quick.js` 的 `quickDecide` 形制，但要**确认它现在用的是谁的人设**（会不会带上 QQ 人设）
  - 待确认：`maxTokens: 200` 时能否稳定输出 3 行；`timeoutMs: 3000` 够不够
  - Test: 手工调用一次，贴真实返回进 `notes.md`
  - Refs: REQ-3\n  - Refs: REQ-3

- [x] **Task 0.3** 解决「休眠怎么自动化验证」 —— ✅ 方案已定（实现落在 4.x / 5.1）
  - 只读诊断 `GET /qq-bridge/recap` + 回拨钩子（仅 `dryRun` 或 `recap.debugForce` 时生效，只回拨内存值）
  - 明确**不做** `/health?inject=...` 这类会跟着上生产的后门
  - 单测要求：钩子关闭时回拨无效
  - 休眠是时间条件，E2E 不能等 30 分钟
  - 方案：`lastActivityAt` 允许经**只读诊断 + 显式测试钩子**回拨，钩子仅在 `dryRun` 或 `recap.debugForce` 时生效，**不提供任何写库能力**
  - Test: 单测断言「钩子关闭时无法回拨」
  - Refs: REQ-1, REQ-6\n  - Refs: REQ-1, REQ-6

- [x] **Task 0.4** 修掉 `quick` 的 `stop` 缺陷（**已顺手做完** —— 它阻塞 0.3 的验证）
  - 改 `src/quick.js`：去 `stop`；捕获 `finish.reason`；`parseQuickVerdict` 只看第一行
  - 改 `index.js`：日志打出 `finish=kind(detail)`
  - Test: `test/quick.test.mjs` **36 passed**（+4 条回归锁：不能带 stop / 多行只看第一行 / finish=error 要记 / 默认参数）
  - Refs: REQ-3

## Phase 1: 纯函数层（`src/recap.js` + 单测）

- [x] **Task 1.1** [REQ-1] 休眠判定 `shouldRecap`
  - ✅ 完成：边界全覆盖（==阈值算「是」/ lastActivityAt=0 算「是」/ enabled=false 一律否 / 阈值被夹紧 / 时钟回拨不崩）
  - `shouldRecap({ enabled, lastActivityAt, now, sleepMinutes })` → `{ eligible, sleepMs, reason }`
  - 边界：恰好等于阈值算「是」；`lastActivityAt=0`（刚启动）算「是」；`enabled=false` 一律否
  - `reason` 必须带具体值（`距上次活动仅 3 分钟，未达 30 分钟`）
  - Test: `test/recap.test.mjs` 覆盖 AC1/AC2/AC3/AC4/AC5 全部边界
  - Refs: REQ-1

- [x] **Task 1.2** [REQ-2] 历史裁剪 `pickHistory`
  - ✅ 完成：**保留尾部**（API 升序、末条最新）；null/undefined 走默认值而不是 0；归一化含秒→毫秒、card 优先、纯图片也算内容
  - 先按 `maxAgeMs` 裁，再按 `maxCount` 裁（**保留尾部** —— API 实测返回升序、末条最新）；输入乱序也要正确
  - 夹紧：条数 5–200、时间 10–360 分钟（越界不报错）
  - 归一化：`time` 秒→毫秒、`name` 优先 `card`、只取文本段（图片记 `[图片]`）、过滤空文本
  - Test: 乱序 / 全是旧消息 / 超上限 / 只有 1 条（应判不足）
  - Refs: REQ-2

- [x] **Task 1.3** [REQ-3] 提示词与解析 `buildRecapPrompt` / `parseRecap`
  - ✅ 纯函数完成：system 无人设（有断言）；解析容忍 markdown/全角冒号/顿号；没气氛行返回 null
  - ⚠️ **真实调用验挪到 Task 6.3** —— 完整链路（Phase 2+4）还不存在，没有载体
  - system **不含人设**，只描述输出格式与「不要输出隐私」
  - `parseRecap` 容忍前后空白/多余行；解析不出返回 `null`
  - Test: 正常 / 只有气氛没话题 / 完全跑偏 / 空串 / 带 markdown 代码块
  - **真实调用验**：`maxTokens=200` 下能否稳定出 3 行（Phase 0 结论 C 留下的待办）
  - Refs: REQ-3

- [x] **Task 1.4** [REQ-4] 注入文本 `formatRecapBlock`
  - ✅ 完成：mood 为空返回空串；无话题时不输出空的「话题：」行；必带「不要提起这段背景」
  - 形如「【群聊背景 · 你刚睡了 42 分钟】气氛：… / 话题：… /（不要提起这段背景本身）」
  - 时长人话：<60s「刚刚」、<60min「N 分钟」、否则「N 小时」
  - Test: 三种时长 + 空话题（只输出气氛）
  - Refs: REQ-4

## Phase 2: transport 拉历史

- [x] **Task 2.1** [REQ-2] `getGroupHistory(groupId, { count, timeoutMs })` —— ✅ 完成
  - 返回**已归一化**数组（`{time,userId,name,text}`，time 毫秒、name 优先群名片、时间升序）
  - **永不抛**：超时 / 401 / 形状不对 / 群不存在 → 一律 `[]` + 一条带原因的日志
  - `count` 夹到 1..200（API 上限）；缺省 50；**显式判 null/undefined，避免 `0` 被当成没传**
  - `_call` 增加了可选 `timeoutMs`（默认仍是 10s），历史拉取用 2000ms —— 旁路操作慢不起
  - Test: `test/transport-history.test.mjs` **12 passed**；另做了真实联调（活跃群拿到 5 条归一化数据、
    不存在的群返回 `[]`、`getLoginInfo` 未被 `_call` 改动影响）
  - 只返回**已归一化**的数组（同 `pickHistory` 的输入形状），失败返回 `[]` 并记日志
  - **注意**：群不存在/无消息时 API 返回 `retcode:0 + 空数组`，**不会抛** ⇒ 不能靠 catch 判失败
  - 内部超时（默认 2000ms），**绝不抛**
  - Test: `test/inbound.test.mjs` 或新增 `test/transport-history.test.mjs`，用假 `_call` 覆盖 成功/失败/超时/返回空
  - Refs: REQ-2

## Phase 3: 会话级配置（5 个字段）

- [x] **Task 3.1** [REQ-5] 在 `src/session-config.js` 加「回顾」分组 —— ✅ 完成
  - 5 个字段全进白名单：`recapEnabled`(bool,true) / `recapSleepMinutes`(**30**, 30–240) /
    `recapMaxCount`(50, 5–200) / `recapMaxAgeMinutes`(60, 10–360) / `recapMaxTokens`(200, 60–400)
  - `FIELD_GROUPS` 增加「回顾」—— 002 的表单是 schema 驱动的，**前端一行没改就自动出现这一组**
  - Test: `test/session-config.test.mjs` **49 passed**（+6：字段清单/范围/默认值/在 FIELD_GROUPS 里/
    `formFields()` 有该组且都有说明/越界被夹紧不报错）
  - `recapEnabled`(bool, true) / `recapSleepMinutes`(30, 30–240) / `recapMaxCount`(50, 5–200) / `recapMaxAgeMinutes`(60, 10–360) / `recapMaxTokens`(200, 60–400)
  - `FIELD_GROUPS` 增加「回顾」
  - Test: `test/session-config.test.mjs` 断言 5 字段存在、范围正确、默认值正确、`formFields()` 里有这一组
  - Refs: REQ-5

- [x] **Task 3.2** [REQ-5] 三层继承生效 —— ✅ 完成（无需改代码，已用测试锁住）
  - `effective({recapSleepMinutes:60}, null, {recapSleepMinutes:30})` → 值 60、来源 `session`
  - 未覆盖时来源正确回落 `global` / `account`
  - `sanitize` 对越界值**夹紧而不是整包拒绝**（20→30、100000→200、5→10）
  - Test: 同上文件 3 条断言
  - 确认 `effective()` 已自动覆盖（应该不用改代码），用测试锁住
  - Test: 会话级覆盖 `recapSleepMinutes=60` → `effective().values` 为 60 且 `sources` 为 `session`
  - Refs: REQ-5

## Phase 4: index.js 接线

- [x] **Task 4.1** [REQ-1, REQ-2] 维护 `lastActivityAt` 并判定休眠 —— ✅ 完成
  - 每条**被处理**的消息都刷新（放在 `takeIncrement` 之前）；不论最终是否发言
  - **存原始时间戳而不是差值**：差值 0 分不清「刚启动」和「同一毫秒刚活动过」，
    会让 `shouldRecap` 把「刚活动过」误判成「睡醒」
  - 非休眠时**零日志、零 HTTP、零 LLM**（日志只留跳过分支，常态安静）
  - Test: 编排器测试里「recapEnabled=false 连历史都不拉」锁住零开销
  - 每条**被处理**的消息（不论是否发言）刷新 `lastActivityAt`
  - 唤醒后、`finalText` 之前判定；非休眠直接跳过（**零开销**）
  - Test: 单测断言「非休眠时 recap 相关函数调用次数为 0」
  - Refs: REQ-1, REQ-2

- [x] **Task 4.2** [REQ-4] 注入（注意首轮限制）—— ✅ 完成
  - 只在 `layered === true`（session 已有 system 头）时 `injectHiddenContext`
  - **首轮跳过且不降级**：日志明说「首轮无 system 头，不能注入隐藏层（不降级到可见层）」
  - 整段包在 try/catch 里 —— 回顾异常绝不影响「唤醒必说」
  - **没有**任何路径把回顾文本交给 `buildVisibleMessage` / `sendText`
  - Test: 端到端脚本核对「注入文本只进 session.append / 不进 sendText」
  - 总结成功 → `hasSystemHead(session)` 为真才 `injectHiddenContext`；否则跳过并记日志
  - **绝不**走 `buildVisibleMessage` / `sendText`
  - Test: 集成测试用假 session 覆盖「有 system 头 / 无 system 头」两条
  - Refs: REQ-4

- [x] **Task 4.3** [REQ-3] 编排器 `buildRecap`（新文件 `src/recap-runner.js`）—— ✅ 完成
  - 串起 拉历史 → 裁剪 → 提示词 → 小调用 → 解析 → 注入文本；**永不抛**
  - 7 种失败分支全返回 `{ok:false, reason}`：关闭 / 拉历史抛错 / 非数组 /
    历史不足 2 条 / 调用抛错 / finish=error / 解析失败
  - 防御性夹紧（`maxCount 100000 → 200`、`maxTokens 99999 → 400`）；**不传 `stop`**
  - 超时赛跑：卡住也能按时返回（测试实测 < 5s）
  - Test: `test/recap-runner.test.mjs` **15 passed**
  - 串：`getGroupHistory → pickHistory → buildRecapPrompt → quick 调用 → parseRecap → formatRecapBlock`
  - 6 种失败分支各自静默返回 `null`
  - Test: `test/recap-runner.test.mjs`（假 transport + 假 llm）覆盖 6 分支
  - Refs: REQ-2, REQ-3

## Phase 5: 可观测性

- [x] **Task 5.1** [REQ-6] `GET/POST /qq-bridge/recap?sessionId=` —— ✅ 完成
  - GET 报 `enabled / sleepMinutes / sleepMs / eligible / reason / willInject / config / last`
  - `willInject` 会真去查 `hasSystemHead`（首轮为 false）；查不到 session 报 `null` 而不是猜
  - 非 QQ 会话 `ok:false + isQq:false`
  - **`op=rewind` 测试钩子**（`POST`）：回拨内存里的 `lastActivityAt`，
    **仅 `dryRun` 或 `recap.debugForce` 时生效**，不写库、不改配置
  - 真机验证：`dryRun=false` 时被拒「回拨钩子未启用」；`dryRun=true` 时 `rewound=90` 成功
  - 返回 `enabled / sleepMinutes / sleepMs / eligible / reason / willInject / last{at,status,tookMs} / historyPreview{fetched,kept}`
  - 非 QQ 会话 `ok:false`
  - Test: 接口层 E2E
  - Refs: REQ-6

- [x] **Task 5.2** [REQ-6] 独立日志（每分支一句，带具体值）—— ✅ 完成
  - 5 条跳过/异常各一句：`回顾跳过：首轮无 system 头…` / `回顾跳过：<reason>` /
    `回顾异常（已忽略）…` / `回顾已注入（…）`
  - `buildRecap` 内部 7 种失败各自产出**不同**的 `reason`（关闭/抛错/非数组/
    不足 2 条/调用失败/finish=error/解析失败），由调用方统一落一条日志
  - 没有「A / B / C」多因合并写法（009 立的规范）
  - ⚠️ 常态（非休眠）**故意不记日志** —— 否则每轮一条会把日志刷爆
  - 不得出现「A / B / C」这种多因合并的写法（009 已立规范）
  - Test: `grep -n "（.* / .* / .*）" index.js` 无新增命中 + 单测断言每种原因都被记到
  - Refs: REQ-6

- [x] **Task 5.3** [REQ-6] `/qq-bridge/health` 的 `why` 加一条回顾说明 —— ✅ 完成
  - 内容：回顾是会话级配置、默认 30 分钟阈值、具体群用 `/recap` 查
  - ⚠️ **只报真实存在的字段**：插件 Config 里**没有 recap 组**（5 个配置项是会话级的），
    所以没有编 `config.recap.enabled` —— 那和 009 修过的坑一样，等于在 why 里撒谎
  - Test: 真机 `curl /health` 看到 `topic: 'recap'` 那一项
  - 例：`回顾开启，休眠阈值 30 分钟；上次活动 3 分钟前 → 本次不回顾`
  - Test: curl `/health` 看 `why` 有 `topic: 'recap'`
  - Refs: REQ-6

## Phase 6: E2E 与真机

- [x] **Task 6.1** [REQ-5, REQ-6] `e2e/recap.spec.ts` —— ✅ 完成（**7 passed / 0 skipped**）
  - token 预检 / 诊断接口字段完整性 / 非 QQ 会话被拒 / 缺 sessionId 明确报错
  - **rewind 钩子的生产安全断言**：非 dryRun 时必须被拒（这条防的是「钩子被放出去」）
  - UI：回顾组 5 个字段可见 + 都有来源标注 + 休眠默认值 30
  - UI：**四个字段的 min/max 与 CLAMPS 一致**（30–240 / 5–200 / 10–360 / 60–400）
  - 刻意不做：真的等 30 分钟、真跑 LLM 总结（那两段由单测 + 真机日志覆盖）
  - Test: `npx playwright test recap` 跑绿
  - 接口层：`/recap` 的 `eligible` 随 `sleepMs` 变化（用测试钩子回拨 `lastActivityAt`）
  - 接口层：非 QQ 会话 `ok:false`
  - UI 层：002 配置页出现「回顾」分组，5 个字段可见且有来源标注
  - Test: `./harness/verify-e2e.sh recap` 或 `npx playwright test recap` 跑绿
  - Refs: REQ-5, REQ-6

- [x] **Task 6.3** [REQ-3] 真实调用验 maxTokens=200 的格式遵循度（从 Task 1.3 挪来）—— ✅ 完成
  - 真机真实返回解析成功：`气氛：轻松打趣，互相调侃玩笑` /
    `话题：拆字谐音梗 / 许愿与开源 / 熟人间的玩笑互怼`
  - 两行都在、没被 `maxTokens` 截断、三个话题刚好是解析器上限
  - 耗时 1.2–1.6s（`maxTokens=200` **够用，不需要调到 300**）
  - 解析成功率：本轮 9 次注入全部解析成功（0 次「解析不出结构」）
  - 用真实历史跑一次总结，确认能稳定输出「气氛: … / 话题: …」两行、不被截断
  - 记录：耗时、maxTokens 是否够（不够就调到 300）、解析成功率
  - 若格式遵循度差 → 调整 buildRecapSystem 的措辞（这条闭环必须走完）
  - Test: 真实返回原文贴进 notes.md
  - Refs: REQ-3

- [x] **Task 6.2** 真机验证（qqtest profile）—— ✅ 完成，但绕了两个弯（都记进 notes）
  - **首轮跳过**已验证：`回顾跳过：首轮无 system 头，不能注入隐藏层（不降级到可见层）`
  - **真 LLM + 真注入**已验证：`回顾已注入（睡了 90 分钟，看了 46 条，1597ms）`；
    诊断接口同步 `last={ok:true, sleepMs:5408987, blockHead:'【群聊背景 · 你刚睡了 1 小时】'}`
  - **内容真的进了模型上下文**：用 002 的 trace 调试视图在 `payload.messages` 里找到背景段
  - **群里零感知**：只在隐藏层，`sendText` 参数里没有
  - ⚠️ 绕弯 1：真机暴露 3 个 bug（`llm is not defined` / `NO_ADAPTER` / `睡了 Infinity 分钟`）
  - ⚠️ 绕弯 2：发现 `injectHiddenContext` 是 append-only，背景会累积（真机数到 9 段）——
    已加「更早的背景已过期，以这段为准」缓解，详见 notes.md 0.4
  - 把 `recapSleepMinutes` 调到下限 30，把 `recapMaxAgeMinutes` 调到最小，制造一次冷场后唤醒
  - 看日志：拉了多少条 → 裁到多少条 → 总结耗时 → 「已注入」
  - 看调试视图（002 Phase 7）的 messages：确认背后的 system/user 里能看到这段背景
  - **同时确认群里没有出现任何回顾文本**
  - Test: 日志 + 调试视图截图存 `docs/shots/`
  - Refs: REQ-4

## Phase 7: 收口

- [x] **Task 7.1** 更新文档
  - `docs/api-contracts/README.md` 增 `/qq-bridge/recap`
  - README 状态改 `complete` + `completed:`
  - Test: 链接可达性抽查
  - Refs: REQ-6

---

## Verification Checklist

- [ ] Phase 0 的三条结论写进 `notes.md`（尤其「历史 API 返回顺序」与「quick 调用是否带人设」）
- [ ] 所有 Tasks 完成
- [ ] `npm test` 全绿（含 `recap` / `recap-runner` / `transport-history` 新增断言）
- [ ] `npx playwright test recap` 跑绿
- [ ] 常态零开销：非休眠唤醒无额外调用（有调用次数断言）
- [ ] **负向断言**：`sendText` 参数里不含回顾文本
- [ ] 首轮（无 system 头）跳过注入，且日志说明
- [ ] 5 个字段在 002 配置页可见、范围正确、来源标注正确

---

## Phase 4 的真机验证状态（如实记录）

### 已验（真实历史 API + 完整链路）

去掉 LLM 那一步，用真实 `getGroupHistory` 串了一遍：

```
① 休眠判定（42 分钟前活动过）
   eligible = true | 距上次活动 42 分钟前，已达 30 分钟阈值
② 编排器
   ok = true | fetched = 50 | kept = 50 | 859ms
③ 注入文本
   【群聊背景 · 你刚睡了 42 分钟】
   气氛：大家在聊手机套餐，语气随意
   话题：流量套餐 / 4G 够不够
   （这是给你的背景，正常接话即可，不要提起这段背景本身）
④ 送进模型的实际参数
   maxTokens = 200    has stop = false    system 无人设 = true
   历史条数 = 50（含真实群名片与内容）
```

### 已验（Phase 5 补上了这块）

**「真 LLM 返回 + 真的注入到 session」这一段没有真机跑到。**

原因：`index.js` 里接的是 `llm.stream`，要触发它必须让**白名单群真的有人说话**
（`914841492` 测试群 / `485490399` 大肥鱼乐园）。本次等待期间只有非白名单群在聊，
两个白名单群静默 —— 我不能自己伪造一条入站消息。

**所以 Task 6.2（真机验证）仍然待办**，等下次白名单群有人说话时补：
看日志是否出现 `回顾已注入（睡了 N 分钟，看了 M 条，Xms）`，
并用 002 的调试视图核对背后的 messages 里真的有这段背景。
