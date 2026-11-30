# Tasks: 011 首次配置向导 + 配置体验补完

> Related: [requirements.md](./requirements.md) · [README.md](./README.md)（设计就在 README 里）
> 上游任务号：[007 配置体验](../007-config-ux/tasks.md) 的 `6.1 剩余 / 6.2 / 7.1~7.5 / 8.1~8.3`
>
> ⚠️ **本 Spec 一件都还没做**（核实结论见 requirements.md 开头那张表）。
> 唯一已经存在的是 `src/config-form.js:363` 的 `essentialGroups()` —— 007 留下的地基，向导直接用。

## Implementation Strategy

- **开发方法**: **按 README 给的顺序**，先做钱少事少的：③ 滑块刻度 → ④ 里能测的部分 → ② 高级面板 →
  ① 向导（`7.1 → 7.2 → 7.3 → 7.5 → 7.4`，`7.4` 最后且**允许砍**）。理由：前三件都在锁或补已有功能，
  风险最低；向导是一次性的重活，单独排期
- **集成策略**: 向导**不注册新视图**（`conversation.view` 是整页切换，一次一个），全部挂在插件详情页里；
  所有保存复用既有的 `POST /qq-bridge/config`（`settings.update`），**不新增写接口**
- **验证方式**: 纯函数单测（`test/wizard.test.mjs`）+ E2E（`npx playwright test <file>`）+ 真机走完一次
- **风险最高的一步**: Phase 4 的「未配置检测」—— 它决定了所有人的第一印象；
  检测错了会让**已经配好的人**每次都被拉进向导（比不做还烦）

### 跑 E2E 前必须知道的两件事

1. **必须指向 qqtest**（端口 **3080**）：`harness/env.sh` 的默认值是 desktop 的 `50394`，
   而本 Spec 的用例会**改全局配置** —— 打到 desktop 就是污染主人的环境。
   ```bash
   DSH_WEB_URL=http://127.0.0.1:3080 DSH_TOKEN=<qqtest 启动日志里的 token> npx playwright test <file>
   ```
2. **headless 新 context 是英文界面**：按钮名用 `/插件|Plugins/` 这类双语正则，
   判页面开没开看主区 `data-testid`，**不要**用 `body.innerText`（侧栏文本在前，会误判）。

## Phase 0: 现状核实（先看清楚再动手）

- [x] **Task 0.1** [REQ-1, REQ-6, REQ-7, REQ-8] 核实 007 移过来的四项各自处于什么状态 —— ✅ 已完成（证据见 requirements.md 的开头表）
  - 已确认：向导 **0 行**（无 `src/wizard.js`；`grep wizard|wizardDiscover|get_group_list` 全仓 0 命中；路由表 11 条里没有 wizard）
  - 已确认：高级面板 **未做**（配置页只有分组表单 + `btn-toggle-all`；`renderField` 的兜底注释提到的「高级 JSON」入口不存在）
  - 已确认：滑块 **已做**（`client/client.js:253` `type:'range'`、`:303` 百分比可点开输入），刻度 **未做**（「安静/正常/活跃」只在 `client.js:4401` 当枚举标签用）
  - 已确认：`e2e/qq-bridge-config.spec.ts` 3 条、`e2e/qq-bridge-persona.spec.ts` 6+5 条已绿；表情面板/向导/JSON/刻度 **无覆盖**
  - Refs: REQ-1, REQ-6, REQ-7, REQ-8

- [x] **Task 0.2** [REQ-1] 核实「必配」到底有几个定义 —— ✅ 已完成（发现三套，且互相矛盾）
  - `src/config-form.js:365` → `essentialGroups()` 只留 `['accounts']`，**有单测但生产代码没调用**
  - `client/client.js:2322` → `ESSENTIAL = ['enabled','accounts','runtime']`
  - `config-form.js:358` 的注释说「`enabled` 已从表单隐藏」—— 而 `enabled` 顶层字段 **2026-11-24 就删了**（`src/config.js:588` 那段注释还在说这事）
  - 结论：**先统一成一个定义**再写检测，否则「什么算配好了」有三个答案
  - Refs: REQ-1

## Phase 1: 滑块刻度（最小、最独立）

- [ ] **Task 1.1** [REQ-7] 给 ratio 滑块加三档刻度文案
  - `client/client.js` 的滑块组件（`type:'range'` 那段）下方加一行刻度：
    `安静 | 正常 | 活跃`，用 `justify-content: space-between` 对齐到 0% / 50% / 100%
  - **只对 `field.isRatio === true` 渲染**（`src/config-form.js:141` 已在算这个标记）；`cooldownMs` 这类不渲染
  - 刻度文案 `data-testid` 挂到 `field.testid + '-ticks'`，方便 E2E 定位（不要靠颜色或位置断言）
  - **不改变取值**：滑块仍是连续 0–1，不加 `step` 分档
  - 验证：`node test/client.test.mjs` 里若已有渲染断言则同步补；手动开配置页拖一次，底层值连续变化
  - Refs: REQ-7

- [ ] **Task 1.2** [REQ-7] `e2e/qq-bridge-advanced.spec.ts`（刻度部分）
  - 用 `openPluginConfig(page, true)`（照抄 `e2e/qq-bridge-config.spec.ts` 的 64~99 行）打开全量视图
  - 场景：`field-wake-probability-ticks` 可见，文本含「安静 / 正常 / 活跃」三个词
  - 场景：**非 ratio 字段不带刻度** —— `wake.cooldownMs` 的 `-ticks` 元素 count 为 0（负向断言）
  - 场景：拖动滑块后 `field-wake-probability-pct` 的百分比文案跟着变（证刻度没把滑块变成分档）
  - 验证：`npx playwright test qq-bridge-advanced -g "刻度"` 跑绿
  - Refs: REQ-7

## Phase 2: 高级面板（原始 JSON）

- [ ] **Task 2.1** [REQ-6] 折叠区骨架 + 只读展示
  - `client/client.js` 的全局配置页底部加「高级（原始 JSON）」折叠区，**默认收起**
  - 展开后显示 `/qq-bridge/config` 返回的**真实值**（`groups[].fields[].value`，即已 unwrap 的值）
    —— ⚠️ **不要**直接把 `Config` 对象 `JSON.stringify`：volatile 字段会变成 `{get(),[Symbol.volatile.write]}` 引用对象
  - 带缩进（`JSON.stringify(v, null, 2)`）；`data-testid="advanced-json-view"`
  - 验证：手开配置页展开，肉眼确认没有 `Symbol(` 字样（这是最直接的判据）
  - Refs: REQ-6

- [ ] **Task 2.2** [REQ-6] 粘贴覆盖 + 校验 + 走同一条保存通道
  - 折叠区内放一个 textarea，粘贴 JSON → 点「应用」：
    ① `JSON.parse` 失败 or 不是 plain object ⇒ 行内报错，**不发请求**
    ② 通过 ⇒ 转成扁平 `{path: value}`（复用 `src/config-form.js:339` 的 `toPatch` 思路，反向操作）
    ③ 走 `POST /qq-bridge/config`（带 `revision`），成功则清空 draft 并刷新表单值
  - revision 冲突（`code: 'conflict'`）⇒ 提示「配置已被改动，请重新加载」，**不覆盖**
  - **不新增后端路由**（`src/web-routes.js` 一行都不改）
  - 验证：单测 `test/client.test.mjs` 覆盖「非法 JSON 不发请求」「合法 JSON 生成的 patch 扁平路径正确」；
    真机：粘一段 `{"wake":{"probability":0.05}}` → 应用 → 表单里 `wake.probability` 变成 5%
  - Refs: REQ-6

- [ ] **Task 2.3** [REQ-6] `e2e/qq-bridge-advanced.spec.ts`（面板部分）
  - 场景：折叠区**默认收起**（展开后才有 `advanced-json-view`）
  - 场景：展开后文本框里是合法 JSON（`JSON.parse` 能过）且**不含** `Symbol(`
  - 场景：粘一段坏 JSON → 点应用 → 出现错误提示，且 `GET /config` 的值**没变**（用 `request` 断言）
  - 场景：粘一段合法 JSON → 应用 → 表单里对应字段值同步变化 → **立刻改回原值**（`test.describe.serial`）
  - 验证：`npx playwright test qq-bridge-advanced -g "高级面板"` 跑绿
  - Refs: REQ-6

## Phase 3: 先锁已经交付的功能（E2E）

- [ ] **Task 3.1** [REQ-8] 补 `e2e/qq-bridge-config.spec.ts` 缺的场景
  - 场景：**每个可见字段都有非空说明文字**（遍历 `[data-testid^="field-"]` 的标签文本，不许有只显示 `path` 的）
  - 场景：概率字段是**滑块**不是裸数字（`input[type=range]` 存在）；布尔字段是**开关**（`checkbox`）
  - 场景：设置面板左侧导航里**没有**「QQ 桥接」（负向；插件只在「插件」页，不占设置导航）
  - 场景：侧栏 🐟 浮层 → Esc 能关 → 再开 → 点遮罩能关 → 浮层内**没有** `input|select|textarea`
  - 场景：「重启桥接」→ `/qq-bridge/status` 的 `connected === true`（这条会真断真连，**只在 qqtest 跑**）
  - 已有 3 条（能打开 / 改值保存重载还在 / 预检不报错）**不动**
  - 验证：`npx playwright test qq-bridge-config` 跑绿（≥8 passed）
  - Refs: REQ-8

- [ ] **Task 3.2** [REQ-8] 新建 `e2e/qq-bridge-sticker.spec.ts`
  - 场景：`sticker.visionModel` 选一个**不支持图片**的模型 ⇒ `btn-sticker-redesc` **count 为 0**（不是 disabled，是不渲染）
  - 场景：模型下拉里每项带「支持图片 / 不支持图片」后缀（读 `option` 文本）
  - 场景：选到支持图片的模型 ⇒ 按钮出现，但未勾选 `cb-sticker-redesc` ⇒ **disabled**
  - 场景：点「重建分类」→ 耗时 < 1s 且表情 `note` 未变（前后各查一次 `/qq-bridge/sticker`）
  - ⚠️ 这条要改 `sticker.visionModel`，**必须**在 finally 里改回原值
  - 验证：`npx playwright test qq-bridge-sticker` 跑绿
  - Refs: REQ-8

## Phase 4: 向导骨架 + 未配置检测（`007 / 7.1`）

- [ ] **Task 4.1** [REQ-1] 统一「必配」定义
  - 让 `client/client.js:2322` 的 `ESSENTIAL` 改为使用 `essentialGroups()` 的结果，
    或删掉一处、只留一处 —— **只留一个事实来源**
  - 顺手修掉 `src/config-form.js:358` 那句「`enabled` 已从表单隐藏」的过期注释（那个字段已经不存在）
  - 验证：`node test/config-form.test.mjs` 绿；`grep -n "ESSENTIAL" client/client.js` 只剩一处定义
  - Refs: REQ-1

- [ ] **Task 4.2** [REQ-1] `src/wizard.js` —— 5 步纯函数状态机
  - `isConfigured(config)`：AC1~AC4 的四种情形（accounts 空 / qq 空 / 四个 token 全空 / 齐全）
  - `canNext(step, state)` / `nextStep` / `prevStep` / `skipStep`：纯函数，不读 DOM、不发请求、不读配置
  - `wizardPatch(state)`：把 5 步收集到的值转成 `POST /qq-bridge/config` 需要的 patch（**只含用户真填的字段**，不塞默认值）
  - 验证：`test/wizard.test.mjs` 逐条覆盖 AC1~AC7，含「已配好的人不会被拉进向导」这条负向断言；
    文件末尾**必须**打印 `合计: N pass / M fail`（`test/run-all.mjs` 靠这一行判断文件有没有崩，
    它自动发现 `test/*.test.mjs`，不需要手工登记）
  - Refs: REQ-1

- [ ] **Task 4.3** [REQ-1] 向导容器 UI（挂在插件详情页里，**不注册新视图**）
  - `client/client.js` 的插件全局配置页入口：`isConfigured()` 为假 ⇒ 渲染向导，否则渲染现有表单
  - 顶部 `第 N / 5 步` + 「跳到表单」链接 + Esc 退出
  - 「跳过」**不写任何标记**（下次打开若仍未配置，还会出现 —— 这是设计，不是 bug）
  - 验证：真机清空 `accounts` 后打开配置页 → 出现向导；填回后 → 出现表单
  - Refs: REQ-1

- [ ] **Task 4.4** [REQ-1] `e2e/qq-bridge-wizard.spec.ts`（骨架与未配置检测）
  - 场景：`accounts` 为空时打开 → `data-testid="wizard-step"` 显示 `1 / 5`，且**配置表单不渲染**
  - 场景：`accounts` 已配好时打开 → 向导**不存在**（count 0），表单在（负向断言，防「一律弹向导」）
  - 场景：点「跳过，我自己填」→ 向导消失、表单出现；**重开配置页仍回向导**（证明没偷偷记「已看过」）
  - 场景：Esc 能退出向导
  - 用例通过 `page.route` 伪造 `/qq-bridge/config` 造「未配置」态，**不改真实配置**
  - 验证：`npx playwright test qq-bridge-wizard -g "未配置"` 跑绿
  - Refs: REQ-1

## Phase 5: 第①步 —— 连接 SnowLuma（`007 / 7.2`）

- [ ] **Task 5.1** [REQ-2] 两个 token 的独立输入 + 显式标注
  - `httpUrl` + `httpToken`、`wsUrl` + `wsToken` 两组并列；**每组标题写清「发消息用」/「收消息用」**
  - 页内固定提示：「这两个 token 不一样。填混了会 WS 握手 1006，而且不会明确报错」
  - 验证：真机肉眼看两组都在、提示可读；E2E 断言 `wizard-http-token` / `wizard-ws-token` 两个输入都存在
  - Refs: REQ-2

- [ ] **Task 5.2** [REQ-2] 「验证连接」按钮 —— 复用 preflight 的判定
  - 后端不新增路由：验证走 `GET /qq-bridge/health`（已有 `connections` / `faults`）+ 一次 `get_login_info`；
    逻辑上复用 `src/preflight.js` 的 token 混淆判定（`src/preflight.js:65` 那条）
  - 成功 ⇒ 显示 `✅ 连上了：<昵称>（<QQ>）`；失败 ⇒ 三件套（发生了什么 / 为什么 / 怎么修）
  - 验证：把 `wsToken` 故意填成 `httpToken` 的值 → 出现「HTTP token 和 WS token 填混了」，
    **不是**只说「失败」；单测覆盖「混淆时返回带原因」
  - Refs: REQ-2

- [ ] **Task 5.3** [REQ-2] 自动发现（**可选、显式触发、显示路径**）
  - 默认不扫；点「自动查找配置」才扫，扫描完成后**把实际扫过的路径打印在界面上**
  - 扫不到 ⇒ 「在 `<path>` 下没找到 onebot_*.json，请手填」
  - ⚠️ **这是被回滚过的设计**（`src/transport/snowluma.js:5-7`）：原来静默扫描、填错目录就静默失败。
    所以本任务的三条硬约束是：**默认关 / 显示路径 / 失败可手填**，缺一条就不许合
  - 验证：单测「路径不存在时不抛、返回 `{ok:false, path, reason}`」；真机在错误目录下点一次，界面必须出现那句人话
  - Refs: REQ-2

- [ ] **Task 5.4** [REQ-2] `e2e/qq-bridge-wizard.spec.ts`（连接步骤）
  - 场景：第①步里 `wizard-http-token` / `wizard-ws-token` 两个输入都在，且页面文案含「不一样 / 两个」
  - 场景：两个 token 填成同一个值 → 点验证 → 出现含「填混」字样的提示（**不是**泛泛的「失败」）
  - 场景：点「自动查找配置」→ 无论成败，界面上都要出现一个**路径字符串**（证明路径可见）
  - 验证：`npx playwright test qq-bridge-wizard -g "连接"` 跑绿
  - Refs: REQ-2

## Phase 6: 第②③步 —— 选账号 / 选群（`007 / 7.3`）

- [ ] **Task 6.1** [REQ-3] 第②步：账号多选
  - 数据来自 `get_login_info`（`SnowLumaTransport.getLoginInfo()` 已有）；显示「昵称（QQ号）」
  - 多选结果写进 `accounts[]`（新账号默认 `httpTokenRef` / `wsTokenRef` 沿用第①步填的）
  - 验证：真机看到自己的账号出现且能勾选
  - Refs: REQ-3

- [ ] **Task 6.2** [REQ-3] 第③步：群多选 + 调不通时手填
  - 调 `get_group_list`（需在 transport 加公开方法）显示「群名（群号）」
  - **调用失败 ⇒ 退化成手填群号输入框**，并说明「列不出来，可以手填群号」
  - 支持「全选 / 清空 / 先不选」；空选时保存前提示「空 = 不接管任何群」
  - 验证：单测「`getGroupList` 抛错时 `wizardPatch` 仍能用 `groupAllow` 手填值」；真机列一次群
  - Refs: REQ-3

- [ ] **Task 6.3** [REQ-3] `e2e/qq-bridge-wizard.spec.ts`（账号与群）
  - 场景：第②步出现至少一个账号项，勾选后「下一步」可用
  - 场景：第③步群列表为空时，**手填输入框**出现（负向：不允许「列表空 + 无手填」死路）
  - 场景：「先不选」也能走完，且保存前出现「空 = 不接管任何群」的提示
  - 验证：`npx playwright test qq-bridge-wizard -g "账号与群"` 跑绿
  - Refs: REQ-3

## Phase 7: 第⑤步 —— 验证清单 + 测试消息（`007 / 7.5`）

- [ ] **Task 7.1** [REQ-5] 四项检查清单
  - SnowLuma 连接（`/qq-bridge/status` 的 `connected`）/ DSH 在线（能打开页面即成立）/
    账号 token 可用（第①步验证结果复用，不重复验）/ 唤醒判定（预检无 error 级问题）
  - 每项 ✅ 或 ❌ + 一句修复建议；❌ 项带「回到第 N 步」的跳转
  - 验证：单测「四项任一 ❌ 时 `canFinish` 仍为 true」——**不许要求全绿才能完成**（AC2）
  - Refs: REQ-5

- [ ] **Task 7.2** [REQ-5] 测试消息 + 保存收尾
  - 「发一条测试消息」发到选中的第一个群（走 `sendText`），回显 `已发到 <群名>` / 失败原因
  - 「完成」⇒ 保存并关闭向导、回到表单；保存失败按 `src/errors.js` 的三件套展示
  - 验证：真机点一次，目标群真的收到一条；保存后重开配置页直接进表单（不再进向导）
  - Refs: REQ-5

- [ ] **Task 7.3** [REQ-5] `e2e/qq-bridge-wizard.spec.ts`（验证清单）
  - 场景：第⑤步出现四项检查，每项都有 ✅/❌ 图标或文字（用 `data-testid`，不靠 emoji 颜色）
  - 场景：任一项 ❌ 时「完成」按钮**仍可点**（AC2 的负向断言：不许把用户卡死）
  - 场景：点「完成」后向导消失、表单出现
  - 验证：`npx playwright test qq-bridge-wizard -g "验证清单"` 跑绿
  - Refs: REQ-5

## Phase 8: 第④步 —— 群氛围（`007 / 7.4`，**最后做，允许砍**）

- [ ] **Task 8.1** [REQ-4] 固定标签 → 配置的纯函数映射（**先做这个，它是保底**）
  - `mapVibe(tags, note)` → `{ 'wake.probability': x, 'sticker.rate': y }`，四类标签各有一组预设值
  - 不调 LLM；LLM 不可用时向导靠它走完（AC4）
  - 验证：`test/wizard.test.mjs` 断言四组标签的字面映射值
  - Refs: REQ-4

- [ ] **Task 8.2** [REQ-4] 自然语言多选 + 结果回显
  - 多选（严肃工作 / 爱开玩笑 / 二次元 / 技术讨论）+ 一句话补充；**界面不出现 `probability` 字样**
  - 收敛后回显「将写入：probability=0.02 / sticker.rate=0.1」，可回退重选
  - `一句话补充` 若要送 LLM 翻译，必须**超时 + 失败回落 `mapVibe`**（AC4）；不稳定的输出不许直接落盘
  - 验证：单测覆盖「LLM 返回乱码 → 回落 mapVibe，patch 仍合法」
  - Refs: REQ-4

- [ ] **Task 8.3** [REQ-4] `e2e/qq-bridge-wizard.spec.ts`（群氛围）
  - 场景：第④步出现四个标签，且页面文本**不含** `probability`（负向断言：不暴露字段名）
  - 场景：选一个标签后回显区出现「将写入：」字样
  - 场景：点「跳过」→ 不改氛围配置（前后 `/config` 的 `wake.probability` 一致）
  - 验证：`npx playwright test qq-bridge-wizard -g "群氛围"` 跑绿
  - Refs: REQ-4

## Phase 9: 收口

- [ ] **Task 9.1** [REQ-1~REQ-8] 收口
  - 若新增了 `/qq-bridge/wizard` 之类的路由，登记到 `docs/api-contracts/README.md`；
    **能不加就不加**（本 Spec 的默认方案是不加）
  - `docs/shots/` 存向导 5 步截图 + 刻度 + 面板各一张
  - README 状态改 `complete` + 填 `completed:`（**README 正文由主人统一处理，本任务只按需改状态**）
  - 验证：所有 E2E 命令逐条重跑一遍，全绿
  - Refs: REQ-1, REQ-2, REQ-3, REQ-4, REQ-5, REQ-6, REQ-7, REQ-8

---

## Verification Checklist

- [ ] `npm test` 全绿（含新增 `test/wizard.test.mjs`）
- [ ] `npx playwright test qq-bridge-advanced -g "刻度"` 跑绿
- [ ] `npx playwright test qq-bridge-advanced -g "高级面板"` 跑绿
- [ ] `npx playwright test qq-bridge-config` 跑绿（≥8 passed，原有 3 条不许退化）
- [ ] `npx playwright test qq-bridge-sticker` 跑绿
- [ ] `npx playwright test qq-bridge-wizard` 跑绿（四组：未配置 / 连接 / 账号与群 / 群氛围 / 验证清单）
- [ ] **所有 E2E 都指向 qqtest（端口 3080）**，desktop profile 一次都没被写过
- [ ] 原始 JSON 面板展开后**不含** `Symbol(`（volatile 已 unwrap）
- [ ] 刻度只出现在 ratio 滑块上
- [ ] 已配置好的账号打开配置页**不会**被拉进向导（最关键的一条负向断言）
- [ ] 真机（qqtest）走完一次向导，配置页从「未配置」变成「能用」
