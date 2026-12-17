# Derived Requirements: 011 首次配置向导 + 配置体验补完

> Related: [README.md](./README.md)（**本 Spec 没有独立设计稿，设计就写在 README 里**）· 工作流：Design-First
> Parent: [001 dsh-qq-bridge](../001-dsh-qq-bridge-plugin/README.md)
> 直接上游：[007 配置体验](../007-config-ux/README.md)（本 Spec 的 ①~④ 是它收口时**移出来**的未做项，
> 不是新增需求）。原文任务号 007 的 `7.1~7.5` / `6.2` / `6.1 剩余` / `8.1~8.3`。

## 0. 项目文档摘要（`docs/` 全量扫描，2026-11-30）

| 子目录 | 内容要点 | 本 Spec 使用方式 |
|---|---|---|
| `docs/architecture.md` | 消息链路、判定分层、**部署**（配置落在 `cordis.patch.yml`） | 向导写下去的值最终落在这里，所以要写清「哪些要重启」 |
| `docs/dev-guide.md` | profile 隔离（**只在 qqtest 装插件**）、加配置字段四步（必须中文 `.description()`、volatile 要 `unwrap()`）、坑清单 | 向导新增的每个字段都按这四步做 |
| `docs/sdd_flow.md` | Spec 驱动流程 | 本文件即产物 |
| `docs/db-schema/README.md` | 数据归属三分；唯一要建表的是插件 SQLite | 011 **不建表**（向导进度是前端内存态） |
| `docs/standards/data.md` | 时间 Unix 毫秒、刻意的内存态不落盘 | 向导**不落**「已看过」标记（见 REQ-1 AC5） |
| `docs/standards/coding.md` | 写分号、中文注释、`node --check` 当语法门 | 全部新增代码遵守 |
| `docs/standards/integration.md` | 接口 `ok` 开头、错误码与 revision 冲突约定 | 面板与向导都复用既有的 `/qq-bridge/config` 契约 |
| `docs/standards/operations.md` | **一个分支一句日志** | 自动发现失败、验证失败各自的落点 |
| `docs/standards/browser-automation.md` | 截图/视口纪律、**侧栏拖拽把手吃 10px**、**DPR 1.1 时 `element.screenshot()` 裁掉底部约 30px** | 本 Spec 全是 UI ⇒ 每个 E2E 都要先看这节 |
| `docs/api-contracts/README.md` | 内部路由清单（现 11 条），不对外提供业务 API | 若加 `/qq-bridge/wizard` 必须登记；能不加就不加 |
| `docs/probe-logs/` | 001/002/007 真机探针记录（含 `conversation.view` 插槽核查） | 向导挂在**插件详情页**，不新开视图（结论见下表） |
| `docs/shots/` | 历史截图（含 `prob-3-sliders.png` / `task32-config-full.png`） | 本 Spec 产出存这里 |
| `docs/sticker-review/` | 表情人工复核 | 无关 |

### 继承的技术前提（007 已实测，别重复踩）

| 事实 | 出处 | 对本 Spec 的约束 |
|---|---|---|
| `conversation.view` 是 list、`scope=session`、注册参数 `{id, order, label}` | 007 Task 3.2 插槽核查 | 向导**不注册新视图**，挂在插件详情页里 |
| 视图是「一次显示一个」的整页切换，不是并排 Tab | 同上（purpose 写 `rendered one at a time`） | 5 步向导只能做成**页内步骤**，不能做成 5 个视图 |
| 配置已改由 DSH settings 管理，界面能存 | 提交 `85d27d3` | 向导保存走 `POST /qq-bridge/config`，**不直接改 yml** |
| profile patch 里不能再 insert qq-bridge entry，否则 `settings.update` 会被拒 | 同上 | 向导**绝不**去动 `cordis.patch.yml` |
| 配置可写的前提：entry 由 bundle 建（`package.json` 的 `dsh.profile.bundles` 里有 `@VeronicaDavichi/dsh-qq-bridge`） | 同上 | 向导不需要额外处理，但排查「保存被拒」时先看这里 |
| `server` 段不是 volatile，热改会被拒（`Config field "server" is not volatile`） | 实测 | 向导若碰 `server` 必须提示**重启 DSH**，不得假装热生效 |
| 系统 DPR 可能是 1.1，`element.screenshot()` 裁掉底部约 30px | 007 截图踩坑 | 用 `page.screenshot({clip})`，多留余量 |

---

## ⚠️ 先说清楚：本 Spec 几乎没开工，但有一块地基已经浇好了

核实代码后（2026-11-30）：

| README 的工作项 | 实际状态 | 证据 |
|---|---|---|
| ① 首次配置向导（原 007 `7.1~7.5`） | ❌ **一行没写** | 无 `src/wizard.js`；全仓 `grep wizard\|wizardDiscover\|get_group_list` → 0 命中；`src/web-routes.js` 的 11 条路由里没有 `/qq-bridge/wizard` |
| ② 高级面板（原 007 `6.2`） | ❌ **未做** | `client/client.js` 的全局配置页只有「分组表单 + 显示全部」开关；`renderField` 的兜底分支注释写着「提示去高级 JSON 改」—— **那个入口还不存在**，等于对着空气指路 |
| ③ 滑块刻度（原 007 `6.1` 剩余） | 🟡 **滑块已做，刻度没做** | `client/client.js:253` `type:'range'`、`:303` 百分比可点开直接输入；但全仓「安静 / 正常 / 活跃」只出现在 `client.js:4401` 的**枚举标签**里，不是刻度 |
| ④ E2E（原 007 `8.1~8.3`） | 🟡 **部分已有** | 已绿：`e2e/qq-bridge-config.spec.ts`（3 条：能打开 / 改值保存重载还在 / 预检不报错）、`e2e/qq-bridge-persona.spec.ts`（人设卡增删）；**缺**：表情面板、向导、原始 JSON、刻度、侧栏浮层 |

**两个附带发现（都影响怎么做）**：

1. `src/config-form.js:363` 的 `essentialGroups()` 已经写好、也有单测（`test/config-form.test.mjs` 3 条），
   但**生产代码一次都没调用它** —— 这是 007 给向导留的地基，向导可以直接拿来用。
2. 项目里同时存在三套「必配」定义，且互不一致：
   - `src/config-form.js:365` → `['accounts']`
   - `client/client.js:2322` → `['enabled','accounts','runtime']`
   - `config-form.js:358` 的注释说「`enabled` 已从表单隐藏」—— 而 `enabled` 这个顶层字段**早在 2026-11-24 就被删了**

   向导的「未配置检测」必须先**统一到一个定义**（建议 `essentialGroups()`），否则「什么算配好了」会有三个答案。

---

## Overview

全新装好插件的人打开配置页，看到的是**一堆不认识的字段**（httpTokenRef / wsTokenRef / groupAllow / 概率…），
而真正跑起来只需要三件事：**两个 token + 一个群**。

011 补的就是这段路：一次**五步向导**把三件事问完，外加日常配置体验的两处欠账（原始 JSON 面板、滑块刻度），
以及把 007 已交付的能力用 E2E **锁住**。

## Derived Requirements

### REQ-1: 「未配置」检测 + 向导骨架（5 步状态机）

**User Story**: 作为第一次装插件的人，我打开配置页应该被问「你的机器人叫什么」，
而不是被迫先读懂 `httpTokenRef` 和 `wsTokenRef` 为什么是两个不同的值。

**Acceptance Criteria**:

1. GIVEN `accounts` 为空 WHEN 打开插件配置页 THEN system SHALL 进入向导第 1 步，而不是直接给空表格。
2. GIVEN `accounts` 有行但 `qq` 为空 WHEN 打开 THEN system SHALL 判为「未配置」。
3. GIVEN `accounts[0].qq` 已填、且 `httpTokenRef` / `wsTokenRef` / 明文 `httpToken` / 明文 `wsToken` **四个全空** WHEN 打开 THEN system SHALL 判为「未配置」。
4. GIVEN 至少一个账号「`qq` + 任一种 token 来源」齐全 WHEN 打开 THEN system SHALL **不展示**向导，直接给配置表单。
5. GIVEN 向导中 WHEN 点「跳过，我自己填」 THEN system SHALL 退出并落到 `accounts` 分组；**不写任何「已看过」标记** —— 配好之后检测条件自己就变了，多一个标记就是多一处会过期的状态。
6. GIVEN 5 步状态机 WHEN 任意一步 THEN system SHALL 支持「上一步 / 下一步 / 跳过当前步」，且「能否继续」由**纯函数**判定（不读 DOM、不发请求），实现放在 `src/wizard.js`。
7. GIVEN 向导任一时刻 WHEN 渲染 THEN system SHALL 显示 `第 N / 5 步` 与退出入口（Esc 或「跳到表单」），**不能把用户困在向导里**。
8. GIVEN 向导的「未配置」判定 WHEN 实现 THEN system SHALL 复用 `src/config-form.js` 的 `essentialGroups()`，并顺手修掉三条互相矛盾的「必配」定义（见上文发现 2）。

**Priority**: P0

### REQ-2: 第①步 —— 连接 SnowLuma（手填 + 验证）

**User Story**: 作为第一次配置的人，我要能在这里点一下「验证」，就被告知「连上了」或者「你把两个 token 填混了」。

**Acceptance Criteria**:

1. GIVEN 进入第①步 WHEN 渲染 THEN system SHALL 给出两组**独立**输入：`httpUrl` + `httpToken`（发消息用）、`wsUrl` + `wsToken`（收消息用），并**显式标注这是两个不同的 token**。
2. GIVEN 点「验证连接」 WHEN 校验 THEN system SHALL 复用 `src/preflight.js` 已有的判定（两个 ref 填同一个值 / 缺 token / URL 形状），返回「✅ 连上了：昵称（QQ号）」或三件套（发生了什么 / 为什么 / 怎么修）。
3. GIVEN 验证失败 WHEN 展示 THEN system SHALL 给出对应人话（例：「HTTP token 和 WS token 填混了」），**不得只显示「失败」**。
4. GIVEN 提供自动发现 WHEN 用户**显式点击** THEN system SHALL 扫描并**显示实际扫描的路径**；扫不到就明说「没扫到，请手填」，**绝不静默失败**。
5. GIVEN 自动发现不可用 WHEN 继续 THEN system SHALL 允许完全手填走完第①步 —— 自动发现**不是**前置条件。

**Priority**: P0

> ⚠️ **历史教训必须遵守**：`src/transport/snowluma.js` 开头记着「早期版本靠 `homeDir` 扫
> `config/onebot_*.json` 自动发现 wsToken，但那个设计极易误解（填错目录就静默失败），已改成显式配置」。
> 007 的 Task 7.2 又把它写成「自动发现」，**等于把被回滚过的设计再写一遍**。
> 所以本 Spec 把它降级成「显式触发的可选辅助」，并把「显示扫描路径」写成验收标准。

### REQ-3: 第②③步 —— 选账号 / 选群

**User Story**: 作为主人，我要能勾选「哪个机器人」和「接管哪几个群」，而不是手抄群号。

**Acceptance Criteria**:

1. GIVEN 第①步验证通过 WHEN 进入第②步 THEN system SHALL 列出 `get_login_info` 拿到的「昵称（QQ号）」，可多选。
2. GIVEN 需要列群 WHEN 调 `get_group_list` THEN system SHALL 显示「群名（群号）」；**调用失败时退化为手填群号**，不阻塞流程。
3. GIVEN 第③步 WHEN 选择 THEN system SHALL 支持「全选 / 清空 / 先不选（跳过）」，结果写进 `accounts[].groupAllow`。
4. GIVEN 向导要保存 WHEN 落盘 THEN system SHALL 走与表单**同一条** `POST /qq-bridge/config`（patch + revision），**不新增任何写接口**。
5. GIVEN `groupAllow` 为空 WHEN 保存 THEN system SHALL 明确提示「空 = 不接管任何群」，而不是静默保存。

**Priority**: P0

### REQ-4: 第④步 —— 群氛围（自然语言 → 配置）

**User Story**: 作为主人，我想说「这个群爱开玩笑」，而不是被要求填 `wake.probability = 0.02`。

**Acceptance Criteria**:

1. GIVEN 第④步 WHEN 渲染 THEN system SHALL 用自然语言多选（严肃工作 / 爱开玩笑 / 二次元 / 技术讨论）+ 一句话补充，**不暴露** `probability` 这类字段名。
2. GIVEN 用户选完 WHEN 收敛 THEN system SHALL 映射到 `wake.probability` / `sticker.rate`（及该群的会话级覆盖）；映射规则是**纯函数**，可单测。
3. GIVEN 映射结果 WHEN 展示 THEN system SHALL 让用户看到「将写入：probability=0.02 / sticker.rate=0.1」，并可回退重选。
4. GIVEN LLM 不可用 WHEN 到达第④步 THEN system SHALL 降级为**固定标签映射**（不依赖 LLM），保证向导走得完。
5. GIVEN 用户点「跳过」 WHEN 继续 THEN system SHALL 不改任何氛围配置。

**Priority**: P1 · **允许砍**（README：7.4 建议最后做、且允许砍。砍的判据：固定标签映射已经够用，就不做 LLM 翻译）

### REQ-5: 第⑤步 —— 验证清单 + 测试消息

**User Story**: 作为主人，走完 5 步之后我要一眼看到「现在到底能不能用」，而不是回群里发句话试试。

**Acceptance Criteria**:

1. GIVEN 到达第⑤步 WHEN 渲染 THEN system SHALL 显示四项检查：SnowLuma 连接 / DSH 在线 / 账号 token 可用 / 唤醒判定，每项 ✅ 或 ❌ + 修复建议。
2. GIVEN 任一项 ❌ WHEN 展示 THEN system SHALL 允许回到对应步骤修改，**不要求全绿才能完成**。
3. GIVEN 全部通过 WHEN 点「完成」 THEN system SHALL 保存配置并关闭向导，回到配置表单。
4. GIVEN 点「发一条测试消息」 WHEN 发送 THEN system SHALL 发到选中的第一个群，并回显结果（成功 / 失败原因）。

**Priority**: P1

### REQ-6: 高级面板（原始 JSON）

**User Story**: 作为排查问题的人，我要能一次性看到「保存下去的真实值长什么样」，
而不是靠字段一个个对。

**Acceptance Criteria**:

1. GIVEN 插件全局配置页 WHEN 渲染 THEN system SHALL 有一个**默认收起**的「高级（原始 JSON）」折叠区。
2. GIVEN 展开 WHEN 渲染 THEN system SHALL 显示完整配置 JSON（`unwrap()` 之后的**真实值**），带缩进；volatile 字段**不得**显示成 `{ get(), [Symbol.volatile.write] }` 这种引用对象。
3. GIVEN 面板 WHEN 交互 THEN system SHALL **只读** —— 展示区不能直接编辑。
4. GIVEN 粘贴一段 JSON WHEN 点「应用」 THEN system SHALL 先解析校验：不是合法 JSON 或不是对象 ⇒ 明确报错且**不落盘**；合法 ⇒ 走与表单同一条 `POST /qq-bridge/config`（patch + revision）。
5. GIVEN revision 已过期 WHEN 应用 THEN system SHALL 提示「配置已被改动，请重新加载」，**不覆盖**别人的修改。
6. GIVEN 应用成功 WHEN 回到表单 THEN system SHALL 让表单值同步刷新（不能停在旧值）。

**Priority**: P2

### REQ-7: 滑块刻度文案

**User Story**: 作为调概率的人，我看到的应该是「安静 / 正常 / 活跃」这种人话刻度，
而不是一个孤零零的 `1%`。

**Acceptance Criteria**:

1. GIVEN 任一带刻度的概率滑块（`isRatio === true`，如 `wake.probability` / `wake.keywordProbability`）WHEN 渲染 THEN system SHALL 在滑块下方显示三个刻度文案：左端「安静」、中间「正常」、右端「活跃」。
2. GIVEN 刻度 WHEN 交互 THEN system SHALL **不改变取值**：拖动仍是连续 0–1，刻度只是定性锚点，不做分档。
3. GIVEN 非 ratio 的数字字段（如 `wake.cooldownMs`） WHEN 渲染 THEN system SHALL **不显示**这三个刻度。
4. GIVEN 主题切换 WHEN 渲染 THEN system SHALL 只用 `--dsw-alias-*` token 上色，不写死颜色值。
5. GIVEN 会话配置页的三列窄布局（控件格约 340px） WHEN 渲染 THEN system SHALL 不换行、不撑高行。

**Priority**: P2 · README 估「约 20 分钟」

> **已知局限（写在这里免得被当成 bug）**：`wake.probability` 的默认值是 **0.01**，
> 落在「安静」那一端，而不是「正常」。刻度是定性锚点，**不代表默认值应该居中** —— 默认就该是安静的。
> 谁觉得别扭，改的是默认值，不是刻度。

### REQ-8: E2E 补齐（先锁已经交付的功能）

**User Story**: 作为维护者，我改客户端代码时，要有一条测试告诉我「配置能存、人设卡能增删、表情面板能渲染」这些**已经好了**的东西没被我弄坏。

**Acceptance Criteria**:

1. GIVEN 已交付的功能（配置能存 / 人设卡增删 / 表情面板渲染）WHEN 补 E2E THEN system SHALL 优先补这些 —— 锁已有能力，风险最低。
2. GIVEN `e2e/qq-bridge-config.spec.ts` WHEN 补 THEN system SHALL 覆盖：每个可见字段有非空说明文字 / 概率字段是滑块且拖动后底层值变化 / 布尔字段是开关 / 设置面板左侧导航里**没有**「QQ 桥接」/ 侧栏浮层 Esc 关闭 + 点遮罩关闭 + 浮层内**没有** `input|select|textarea`。
3. GIVEN 新建 `e2e/qq-bridge-sticker.spec.ts` WHEN 补 THEN system SHALL 覆盖：`sticker.visionModel` 选**不支持图片**的模型 ⇒ `btn-sticker-redesc` **不渲染**（不是 disabled）/ 模型下拉每项带「支持图片 / 不支持图片」后缀 / 支持图片但未勾选 `cb-sticker-redesc` ⇒ 按钮 disabled。
4. GIVEN 任一 E2E WHEN 断言 THEN system SHALL 用 `data-testid` 定位；按钮名用 `/插件|Plugins/` 这类双语正则（headless 新 context 是**英文界面**，写死中文会假红）。
5. GIVEN 用例会改全局配置 WHEN 写 THEN system SHALL 用 `test.describe.serial`，且改完**立即改回原值**。

**Priority**: P1

---

## Non-Functional Requirements

- WHEN 向导任一步失败（HTTP / LLM / 扫描） THEN system SHALL 保证主链路（收消息 → 判定 → 回复）**零影响** —— 向导只在配置页里跑，不进消息链路。
- WHEN 向导或面板保存 THEN system SHALL 只走 `POST /qq-bridge/config`（`settings.update`），**绝不直接写** `cordis.patch.yml`。
- WHEN 改动落在 `server` 段 THEN system SHALL 提示「需重启 DSH」，不得假装热生效（实测会被拒）。
- WHEN 自动发现 THEN system SHALL 默认不触发、显式点击才扫、**显示扫描路径**、失败可手填（见 REQ-2 的历史教训）。
- WHEN 面板展示配置 THEN system SHALL 只读；粘贴覆盖走同一条保存通道，**不新增写接口**。
- WHEN 任何 UI 改动 THEN system SHALL 只用 `--dsw-alias-*` 设计 token，不写死颜色。
- WHEN 向导写新配置字段 THEN system SHALL 按 `docs/dev-guide.md` 四步做（含中文 `.description()` 与 volatile 的 `unwrap()`）。

## Success Criteria

- [ ] REQ-1 ~ REQ-8 的每条 AC 都有对应证据（单测名 / E2E 名 / 真机截图）
- [ ] 「未配置」在全项目只有**一个**定义（`essentialGroups()`），三套矛盾定义已收敛
- [ ] 向导走完后，`/qq-bridge/config` 的 patch 里**只有**用户真填的字段（不产生默认值噪声）
- [ ] 原始 JSON 面板里看到的值与 `/qq-bridge/config` 返回的 `value` 完全一致（volatile 字段已 unwrap）
- [ ] 刻度只出现在 ratio 滑块上，非 ratio 数字字段没有
- [ ] `npx playwright test qq-bridge-config` / `qq-bridge-sticker` / `qq-bridge-advanced` / `qq-bridge-wizard` 四组全绿
- [ ] 真机（qqtest profile）走完一次向导，配置页从「未配置」变成「能用」
