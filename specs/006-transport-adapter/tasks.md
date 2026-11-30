# Tasks: 006 连接层抽象

> Related: [requirements.md](./requirements.md) · [README.md](./README.md)（设计稿）
>
> ⚠️ **P0 已经交付**（见 requirements.md 开头那张对照表）。
> 这里只列**真正剩下**的活：一处接口泄漏（Phase 1）+ 两块按 README 明确 gated 的工作（Phase 2/3）。

## Implementation Strategy

- **开发方法**: 先给「已经做到的约束」补一道**可执行的检查**（现在业务层为什么不碰私有成员，
  全靠自觉 —— 没有一条测试管这件事），再修那唯一一处泄漏。缺检查的约束等于没约束
- **集成策略**: 公开方法加在 `src/transport/snowluma.js`；调用点只改 `src/sticker-adapter.js` 一处，
  `index.js:2222` 的 `fetchStickerList(bot.transport, 500)` 签名不变
- **验证方式**: `node test/transport-*.test.mjs`（三个现有文件用假 `_call` 抓真实 payload）+
  新增静态边界检查 + 一条变异测试（故意写回私有调用必须变红）+ 真机发一次文字与表情
- **明确不排期**: REQ-2（caps）与 REQ-3（qqbot adapter）见各自相位顶部的触发条件

## Phase 0: 现状核实（先看清楚再动手）

- [x] **Task 0.1** [REQ-1] 核实 P0 的实际交付形态 —— ✅ 已完成（证据：`src/transport/snowluma.js` 的 `SnowLumaTransport`、`index.js:10`、`index.js:138`）
  - 已确认：接口是**隐式**的（没有 `transport/index.js` 之类的接口文件），靠鸭子类型
  - 已确认：全仓只有 `index.js:10` 一处 `import { SnowLumaTransport }`，业务模块没有直接 import 连接层
  - 已确认：13 个调用点全部走公开方法（`sendText` ×3、`sendImage` ×1、`getGroupHistory` / `getGroupInfo` /
    `getStrangerInfo` / `getLoginInfo` / `getStatus` / `startHealthMonitor` / `stopHealthMonitor` / `connect` / `disconnect`）
  - 已确认：**一处泄漏** —— `src/sticker-adapter.js:260` 调 `transport._call('fetch_custom_face_detail')`
  - 教训：P0 的「禁止直接 import」达成了，但「禁止绕过接口」没达成 —— 因为接口里**没有**拉收藏表情的方法，
    实现者只能伸手去拿 `_call`。这是接口设计漏项，不是纪律问题
  - Refs: REQ-1

- [x] **Task 0.2** [REQ-2, REQ-3] 核实 caps 与 qqbot adapter 是否已存在 —— ✅ 已完成（证据：全仓 grep 0 命中 / `package.json` 依赖面）
  - `grep -E "caps|capabilit|AdapterCapabilities"` → **0 命中**：P2 一行都没写
  - `package.json` 的 `dependencies` 只有 `@deepseek-ai/schemastery`：没有任何 `@tencent-connect/*`，P3 未动
  - 附带发现：`poke` 在 `src/session-config.js:44` 与 `src/wake.js:23` 都写着「预留 / 判定尚未使用」，
    而 `docs/dev-guide.md` 把「拍一拍」列在「加一个新事件类型」的待办方法里 —— 即 poke **从未实现**，
    不是「SnowLuma 支持但我们没做能力分支」
  - Refs: REQ-2, REQ-3

## Phase 1: P0 收口（唯一真正剩下的活）

- [x] **Task 1.1** [REQ-1] 收进 transport —— ✅ 完成
  - 新增 `SnowLumaTransport.getCustomFaces(count)`，三条校验（status / data 是数组 / complete 语义）都在里面
  - `sticker-adapter.fetchStickerList` 改成一行转发，不再碰 `_call`
  - 🔴 **差点丢掉的校验**：第一版把「data 不是数组就抛错」简化成返回空数组 ⇒
    `complete` 会是 true ⇒ 上层**把本地表情库全部删光**。已改回抛错，并有测试钉住
  - 细节见 [notes.md](./notes.md)
  - `src/transport/snowluma.js` 新增公开方法 `fetchCustomFaces(count = 100)`：
    内部仍是 `this._call('fetch_custom_face_detail', { count: n })`，参数夹紧与现在一致（1..500）
  - `src/sticker-adapter.js` 的 `fetchStickerList(transport, count)` 改为 `await transport.fetchCustomFaces(n)`，
    删掉 `transport._call` 引用；**保留**原来的三道防呆（`status !== 'ok'` / 非数组 / 空数组不清库）
  - 顺带把 `sticker-adapter.js` 里 `@param {object} transport SnowLumaTransport（需要 _call）` 的注释改掉
  - 验证：`grep -n "_call(" src/sticker-adapter.js` **无命中**；
    `node test/sticker-send.test.mjs && node test/transport-image.test.mjs` 仍绿；
    真机点一次「同步表情」看到 `[sticker] <qq> 同步完成：新增 N / 更新 M / 移除 K，共 T 张`
  - Refs: REQ-1

- [x] **Task 1.2** [REQ-1] 静态边界检查 —— ✅ 完成（**6 条**）
  - 业务层不许出现 `._call(` / 裸 OneBot 动作名；transport 必须**有** `_call`（否则前两条假绿）
  - 变异测试验证过：把 `_call` 加回去红 3 条；裸写动作名红 1 条；改掉 `getCustomFaces` 红 2 条
  - 读 `src/` 下所有 `.js`（**排除** `src/transport/`），正则 `/\btransport\._[a-zA-Z]/`，命中即失败并打印
    `文件:行号: 内容`
  - 同时断言 `src/transport/snowluma.js` **是**唯一出现 `fetch_custom_face_detail` 的文件
  - 接进 `test/run-all.mjs` 的方式是**什么都不用做**：它是自动发现 `test/*.test.mjs` 的
    （`test/run-all.mjs` 开头写明了「手写列表必然会漏」）。但**必须**在文件末尾打印 `合计: N pass / M fail`，
    否则 runner 会把它当成「崩溃」报出来
  - 验证：`node test/transport-boundary.test.mjs` 绿；`npm test` 的汇总里能看到这个文件的一行；
    **变异测试**：在 `sticker-adapter.js` 临时写回一行 `transport._call('x', {})` → 必须变红并指出该行；恢复后全绿
  - Refs: REQ-1

- [x] **Task 1.3** [REQ-1] 差异写进 notes.md —— ✅ 完成
  - 4 处签名差异：`onEvent`→`onMessage`+`onStatus`、`sendText` 多 `scope`、
    `sendSticker` 不存在（走 `sendImage`）、`fetchHistory`→`getGroupHistory`
  - 另记两条易误信：「保留拍一拍」从未实现；Plan P0 三条其实早已交付
  - 附了完整公开方法清单
  - 四条差异，逐条给实际签名：
    ① `onEvent(handler)` → 实际 `onMessage(handler)` + 独立的 `onStatus(handler)`
    ② `sendText(target, text)` → 实际 `sendText(scope, targetId, text, { replyTo, summary })`
    ③ `sendSticker(target, stickerId)` → 实际没有；表情靠 `sendImage(scope, targetId, url, { summary })` 发 image 段
    ④ `fetchHistory(target, limit)` → 实际 `getGroupHistory(groupId, { count, timeoutMs })`，**永不抛**、失败返回 `[]`
  - 每条写一句「为什么不改名」：13 个调用点 + 三个测试文件都在用现有签名，改名的收益是零
  - **不改 README**（README 由主人统一处理；本任务只留证据）
  - 验证：`notes.md` 里四条都在，且每条能对上代码行
  - Refs: REQ-1

- [x] **Task 1.4** [REQ-1] 真机回归 —— ✅ 完成
  - `POST /sticker {op:sync}` → `ok=true added=0 updated=0 removed=0 total=218 complete=true`
  - 总数 218 与改之前一致；`complete=true` 说明「拿全了，允许删本地多余记录」
  - 在 qqtest profile 发一条文字 → 群里正常收到
  - 触发一次表情发送（或点「同步表情」→「探测」）→ 表情正常发出 / 列表正常返回
  - 对比改前日志：`[transport] WS 已连接` 与发送相关行**没有新增报错**
  - 验证：文字与表情都在群里真实出现；`/qq-bridge/health` 的 `faults` 为空
  - Refs: REQ-1

## Phase 2: P2 capabilities（⏸ 触发式，不排期）

> ⏸ **按设计推迟（2026-11-30）**：REQ-2（caps + 自动降级）是**触发式**的保险，
> 不是现在就该做的东西。理由：
>
> - 当前只有 **一个** adapter（SnowLuma），caps 五个字段全是真的 —— 写出来也是死代码
> - 单独做 Task 2.1（只定义 caps 不实现降级）**更糟**：字段没人读，却看起来像「能力处理已就绪」
> - 所以 2.1~2.4 要么一起做，要么都不做
>
> **触发条件（满足任一就开工）**：
> 1. 出现第二个 adapter（官方 API 或社区替代品），必须按能力分叉
> 2. SnowLuma 连续 7 天以上连不上，逼着迁移
> 3. 用户明确要求「先按能力置灰，免得配了不生效」
>
> 详见 [notes.md](./notes.md) 的「何时重新评估」。

> **触发条件**：SnowLuma 出现失效迹象（协议变更 / 连不上 / 收不到消息）。
> 不到那天不要开这一相 —— 所有 caps 分支都无法用真实 adapter 验，写了也是一堆没跑过的 `if`。
> 本相位的任务**故意保持未勾选**，它们不是「漏掉的活」，是「按决策推迟的活」。

- [ ] **Task 2.1** [REQ-2] 定义 `caps` 与 SnowLuma 的能力表
  - 在 transport 上加只读字段 `kind` 与 `caps`；SnowLuma 值：`{ sticker:true, poke:false, activeMessage:true, passiveReplyLimit:0, history:true }`
  - ⚠️ `poke` 对 SnowLuma 也要填 **false**：协议支持，但本插件**没有解析 notice/poke 事件**（见 Task 0.2）。
    填 true 就是在 caps 里撒谎，而 caps 的全部价值就是「不撒谎」
  - 验证：`node -e` 打印 caps，五个字段齐全且类型正确
  - Refs: REQ-2

- [ ] **Task 2.2** [REQ-2] 启动读取 + 自动跳过 + 一次性日志
  - 表情：`caps.sticker === false` ⇒ 不建表情库、不跑表情判定，启动时**一句**日志（`[caps] sticker 不支持，表情系统已关闭`）
  - 主动发言：`caps.activeMessage === false` ⇒ `proactiveCheck` / 定时唤醒不投递，记「等下次被动机会」
  - 被动配额：`passiveReplyLimit > 0` ⇒ 每轮计数，超限前停下并留日志
  - 验证：单测用**假 transport**（`caps.sticker=false` 等）断言「跳过 + 各自一句日志」；
    变异测试：把跳过逻辑删掉必须变红
  - Refs: REQ-2

- [ ] **Task 2.3** [REQ-2] 配置页按 caps 置灰（UI）
  - `src/config-form.js` 的字段描述里带上按 caps 计算的 `disabled` + `disabledReason`
  - `client/client.js` 的 `renderField` 支持 `disabled`：控件置灰、不可交互、旁边显示原因
  - **置灰不隐藏**（隐藏会让人以为字段被删了）
  - 验证：`GET /qq-bridge/config` 的 `groups[].fields[]` 里表情字段带 `disabled:true` + 原因文案
  - Refs: REQ-2

- [ ] **Task 2.4** [REQ-2] `e2e/qq-bridge-caps.spec.ts`
  - 场景：伪造 `/qq-bridge/config` 响应（`page.route`）带上 `caps.sticker=false`
    ⇒ 表情字段**存在但置灰**、且旁边有原因文案（用 `data-testid` 定位，不靠颜色）
  - 场景：`caps.sticker=true` 时同样字段**不置灰**（负向断言，防「一律灰掉」蒙过去）
  - 场景：不新增生产后门 —— 只走 `page.route` 伪造，不改后端
  - 验证：`npx playwright test qq-bridge-caps` 跑绿
  - Refs: REQ-2

## Phase 3: REQ-3 的记录性任务

- [x] **Task 3.1** [REQ-3] 把「迁移 = 产品能力降级」钉进 notes —— ✅ 完成
  - 四条硬事实：① 官方无 sticker/poke ② 被动回复有配额 ③ 主动消息要权限 ④ 群历史拿不到
  - 附「什么时候重新评估」三条触发条件（连续 7 天连不上 / hook 彻底被打死 / 官方补上 sticker）
  - README 未改（它那句结论是对的，notes 只补细节）
  - 写清四点：① 官方 Bot API 无 sticker / poke ② 被动回复有条数配额 ③ 主动消息要权限
    ④ 群历史拿不到（隐藏层只能记 bot 收到的消息）
  - 附一句「什么时候重新评估」：SnowLuma 连续 N 天连不上且无社区替代品时
  - 验证：notes 里四条都在，且与 README 的能力矩阵对得上（不改 README）
  - Refs: REQ-3

---

## Verification Checklist

- [ ] `node test/transport-image.test.mjs` / `transport-history.test.mjs` / `transport-health.test.mjs` 三个全绿
- [ ] `node test/transport-boundary.test.mjs` 绿，且**做过变异测试**（写回 `transport._call` 必须变红）
- [ ] `grep -n "_call(" src/sticker-adapter.js` 无命中
- [ ] `grep -rn "fetch_custom_face_detail" src/` 只命中 `src/transport/snowluma.js`
- [ ] 真机：改后发文字 + 发表情，群里都真的收到
- [ ] `notes.md` 里有 4 条签名差异 + REQ-3 的 4 条降级代价
- [ ] Phase 2 的任务**保持未勾选**，并在本文件顶部能看出「为什么没勾」
