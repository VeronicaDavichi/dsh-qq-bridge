# Tasks: 008 故障降级与紧急联络

> Related: [requirements.md](./requirements.md) · [README.md](./README.md)（设计稿）
>
> ⚠️ **本 Spec 大部分已交付**（见 requirements.md 开头那张对照表）。
> 这里只列**真正剩下**的任务，不重复已完成的活。

## Implementation Strategy

- **开发方法**: 小步、可验证。核心机制（分类/节流/恢复/绕过 agent）**已经在了**，
  本轮只补一个配置字段 + 把缺口用测试和真机钉住
- **集成策略**: 配置字段走既有的 schema 驱动表单（`src/config.js` → 002 的 UI 自动出现）
- **验证方式**: 单测（`faults.test.mjs` 扩容）+ 配置页可见性 + **真机收到私聊**

## Phase 1: `emergency.notify` 配置字段（唯一真正的新功能）

- [x] **Task 1.1** [REQ-1] 在 `src/config.js` 的 `emergency` 组加 `notify` —— ✅ 完成
  - 多选 llm/db/preset，默认 `['llm','db','preset']`（**不含 snowluma**：通道就是它）
  - 说明文字里写清了「连接类不在这里」「记忆/向量类也没有」
  - 多选：`llm` / `db` / `preset`（**不放 snowluma** —— 通道就是它，放了也发不出去）
  - 默认 `['llm','db','preset']`，与 `FaultReporter` 的代码默认值保持一致
  - 说明文字要写清「哪几类值得打扰你」，并提示「记忆/向量类不会出现在这里，因为当前没有」
  - 验证：`node -e` 读 `Config.dict.emergency.dict.notify.meta.default`
  - Refs: REQ-1

- [x] **Task 1.2** [REQ-1] 把配置接到 `FaultReporter` —— ✅ 完成
  - **空数组 = 一类都不通知**（`Array.isArray` 判空，不回退默认）
  - 顺手统一了不一致：`FaultReporter` 代码默认原来是 `['llm','db','embedding']`，
    和配置默认 `['llm','db','preset']` 不一样 —— 已统一成后者（单一事实来源）
  - 现在 `notifyKinds` 取自代码默认值；改成读 `config.emergency.notify`
  - **空数组的语义**：真的「一类都不通知」（不是回退默认）—— 要写测试钉住
  - 验证：单测断言「配置为空数组时不通知任何类」
  - Refs: REQ-1

- [x] **Task 1.3** [REQ-1] 通知范围外的故障要有日志说明 —— ✅ 完成
  - 日志：`[fault] <label> 不在通知范围（emergency.notify=llm/db/preset），只记日志`
  - 范围为空时写「空」，不留空白
  - 现在：不在 `notifyKinds` 里就静默跳过（`report` 里 `if` 不成立就没了）
  - 要补一句：`[fault] <label> 不在通知范围（emergency.notify），只记日志`
  - 理由：**静默跳过等于「看不出为什么没收到通知」** —— 009 已经立过这条规矩
  - 验证：单测断言该日志出现
  - Refs: REQ-1

## Phase 2: 测试补齐

- [x] **Task 2.1** [REQ-1, REQ-2] 扩容 `test/faults.test.mjs` —— ✅ 完成（**13 → 18 条**）
  - 新增：空数组一类都不发 / 只配 db 时 llm 不发·db 发 / 不在范围带日志 / 范围空写「空」
  - 另加一条对照：`embedding` 默认不通知、显式加进 notify 后能通知
  - **变异测试证明有效**：①把空数组回退默认 → 红 2 条（实际发了 3 条）；
    ②删掉跳过日志 → 红 3 条（缺日志）；恢复后 18 条全绿
  - `notify` 为空数组 → 一类都不发
  - `notify` 只含 `db` → llm 故障不发、db 故障发
  - 不在范围时有「不在通知范围」日志
  - 无 `contactQQ` → 不发 + 日志
  - `transport.connected === false` → 不发 + 「通道不可用」日志
  - 通知抛错 → 只记日志、不抛
  - 恢复通知**不受**冷却影响（现有行为，锁回归）
  - snowluma 故障 → 永不尝试通知
  - Refs: REQ-1, REQ-2

- [x] **Task 2.2** [REQ-3] 把「memory/embedding 是预留位」写进 README 的 Notes —— ✅ 完成
  - 补了三节：① 为什么是预留位（附 cordis_inspect 查证结论）② 为什么跳过要留日志 ③ 两个默认值曾经不一致（已修）
  - 明确了「什么时候才做」：memory 等 004，embedding 当前无计划
  - 说明：DSH **没有** memory 服务、**没有** embedding 服务（附 `cordis_inspect` 查证结论）
  - 说明：当前表情检索是本地字符检索，不依赖向量
  - 说明：等 004 接入记忆时才挂产生点
  - ⚠️ **2026-11-30 更新**：004 已落地，`memory` 的产生点挂上了（`src/recall.js` 的 `recallOnce`），
    README 那节已从「两个都是预留位」改成「memory 已落地 / embedding 仍预留」
  - **目的**：防止以后有人把「kinds 里有 memory 却没产生点」当成 bug 去硬造
  - Refs: REQ-3

## Phase 3: 真机验证

- [x] **Task 3.1** [REQ-1] 配置页能看见 `notify` —— ✅ 完成（真机）
  - `/qq-bridge/config` 的 groups 里：`emergency.notify = llm db preset`（type=list）
  - 同组的 `contactQQ = 505456846`、`cooldownMs = 300000` 都在
  - 走本机 8899 的 docs 服务 / DSH 配置页（**注意：配置页在「插件 → 点插件名」两跳之后**）
  - 验证：`/qq-bridge/config` 的 `groups` 里出现 `emergency.notify`
  - Refs: REQ-1

- [x] **Task 3.2** [REQ-1, REQ-2] **真的收到告警私聊** —— ✅ 完成（真机，2026-11-30）
  - 手法：另一连接 `BEGIN IMMEDIATE` 持写锁 → `session-config save` → `SQLITE_BUSY`
  - **故障通知**：日志 `[fault] 数据库 故障：配置库被别的操作锁住了` + `[fault] 已通知紧急联络人`
  - **恢复通知**：`[fault] 数据库 已恢复（故障持续 27s）`
    → 入站日志可见对方真的收到了：
    `[in] 505456846 private:2751722562 "[dsh-qq-bridge] 数据库 已恢复（故障持续 2…"`
  - **节流生效**：5 分钟内再制造同类故障 → `[fault] db 通知节流中（244s 后可再发）`，**没发第二条**
  - 群里零污染：告警只走私聊，全程没有往任何群发过错误信息
  - 制造 db 故障：另一个 SQLite 连接持写锁 → 调 `session-config save` → `SQLITE_BUSY`
    （这个手法 009 验过，可靠）
  - 期望：紧急联络人 QQ 收到一条私聊，内容含「数据库故障 / 影响 / 详情 / 时间」
  - 期望：**QQ 群里什么都没出现**
  - 期望：5 分钟内再制造同类故障 → **不再发**（节流）
  - 期望：锁释放后下一次成功操作 → 收到「已恢复」
  - 产出：日志 + 私聊截图存 `docs/shots/`
  - Refs: REQ-1, REQ-2

## Phase 4: 收口

- [x] **Task 4.1** [REQ-1, REQ-3] 收口 —— ✅ 完成
  - README 状态改 `complete`，Plan 三段标注「已交付」并给出证据文件
  - 「待确认」3 项的结论见 README 末尾新加的一节
  - 把「待确认」3 项给出结论：
    1. `transport.sendPrivate` 在半死状态能否用 → 实测结果
    2. 冷却窗口 → 保持 300000，说明依据
    3. 多联络人 → 明确不做（单个够用）
  - Refs: REQ-1, REQ-3

---

## Verification Checklist

- [ ] `npm test` 全绿（`faults.test.mjs` 从 13 条扩容）
- [ ] 配置页能看到 `emergency.notify` 并修改
- [ ] **真机收到告警私聊**（带截图/日志），且群里无任何错误信息
- [ ] 节流生效（5 分钟内重复故障只报一次）
- [ ] 恢复通知收到，且没被故障通知的冷却挡掉
- [ ] REQ-3 的「不做」写进 README，不被当成遗漏
