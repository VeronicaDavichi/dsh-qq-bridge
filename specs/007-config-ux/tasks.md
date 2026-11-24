# Tasks: 配置体验 —— 从 JSON 到人话

> Related: [requirements.md](./requirements.md) · [design.md](./design.md)

## Implementation Strategy

- **开发方法**：先做「字段人话化 + 降级」（别人看不到但决定体验），再做页面，最后做向导。
  向导依赖前两者，顺序不能反。
- **集成策略**：Host 侧加字段说明与 Remote 方法 → Client 侧渲染 → E2E 断言。
  每层做完立刻 `./harness/verify-e2e.sh qq-bridge headless`。
- **验证方式**：`npm test`（单测）+ `./harness/verify-e2e.sh`（E2E）+ 手工走向导。
- **前置已就绪**：`harness/verify-e2e.sh` 与 `playwright.config.ts` 已在 001 集成
  （`npm run e2e` 可跑，4 passed）。

## Phase 1: 字段人话化与降级（P0）

- [ ] **Task 1.1** [REQ-1] 给所有 Config 字段补齐「人话四件套」
  - 逐字段检查 `src/config.js`：中文标题已有，补「推荐值 + 影响提示」到 `.description()`
  - 概率类统一写成百分比人话（`1%` 而不是 `0.01`）
  - 危险字段补边界说明：`runtime.groupAllow`（留空 = 不接管任何群）、
    `repeat.rate`（1.0 = 纯复读机）、`llm.agentPreset`（留空 = 自动注册）
  - Test: `npm test` 全绿；新增 `test/config-describe.test.mjs` 断言每个字段的
    `.description()` 非空且不含裸小数（用 `schemastery` 反射遍历所有字段）
  - Refs: REQ-1

- [ ] **Task 1.2** [REQ-3] 配置非法时的降级
  - 类型错 → 退回默认 + 标记字段路径；必填缺失 → 标记「未配置」；未知字段 → 保留
  - 降级信息进日志 + `/qq-bridge/health`（**绝不发进 QQ 群**）
  - Test: 新增 `test/config-degrade.test.mjs`：喂非法值不抛错、默认值生效、
    降级项出现在 health 快照里
  - Refs: REQ-3

- [ ] **Task 1.3** [REQ-4] 错误消息三件套
  - 新建 `src/errors.js`：`humanize(error)` 把技术错误映射成
    `{ what, why, fix }` 三段
  - 覆盖四条已知错误：`ECONNREFUSED` / `401` / `unknown entry id` / `SQLITE_CORRUPT`
  - 未命中的错误走兜底文案（保留原始 message，方便排查）
  - Test: `test/errors.test.mjs`：四条映射逐条断言三段都非空；未知错误走兜底且含原文
  - Refs: REQ-4

## Phase 2: 全局配置页（P0）

- [ ] **Task 2.1** [REQ-6] Host 侧暴露配置元数据
  - 确认 `Config` 已导出；补一个 `@Remote('describeConfig')` 返回
    `settings.describe()` 的投影（字段路径 + description + default + type）
  - volatile 字段在返回时**只给当前值**（先 `unwrap()`，别把引用对象序列化出去）
  - Test: `npm test`；手工调 `/qq-bridge/status` 不受影响
  - 验证：`./harness/verify-e2e.sh qq-bridge headless` 跑绿
  - Refs: REQ-6

- [ ] **Task 2.2** [REQ-6] Client 侧渲染全局配置页
  - 注册 `settings.section`；读 `describeConfig` 驱动表单（**不手写字段列表**）
  - 控件映射：布尔 → 开关；枚举 → 下拉；`ratio` 类 → 滑块；数组 → 可增删列表
  - 控件绑定：
    - `btn-save` → `onSave`（提交表单值）
    - `link-health` → 新标签页打开 `/qq-bridge/health`
    - `btn-restart` → `onRestart`（调 `qqBridge.restart()`，期间 `disabled`）
    - `btn-reconnect` → `onReconnect`（只重连当前账号 WS）
    - `btn-wizard` → `onOpenWizard`
  - 主题用 `--dsw-alias-*`，**不 require DSH primitive 包**
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（表单出现插件区块与关键字段）
  - Refs: REQ-6

## Phase 3: 会话配置页（P0）

- [ ] **Task 3.1** [REQ-7] `session_config` 表 + 三层合并
  - 建表（design.md 的 schema）；`src/session-config.js` 提供
    `readPatch(sessionId)` / `writePatch(sessionId, patch)` / `effective(sessionId, account, global)`
  - **稀疏存**：只写被覆盖的字段；支持「恢复继承」（写空对象 = 删除覆盖）
  - Test: `test/session-config.test.mjs`：三层优先级、稀疏合并、删覆盖后回落、
    未覆盖字段跟随全局变化
  - Refs: REQ-7

- [ ] **Task 3.2** [REQ-7] `conversation.view` 注册与显隐
  - `id: qq-bridge-config`，`order: 20`（「轨迹」之后）
  - **只在 QQ 会话渲染**：会话 id 前缀匹配 `qqb-` / `qqtest-` 才显示
  - 控件绑定：
    - `btn-session-save` → 写覆盖
    - `btn-session-reset` → 清空覆盖（回到继承）
    - `input-session-keywords` → 增删关键词
    - `slider-session-probability` → 调概率（底层值实时显示）
    - `sw-sticker-enabled` → 覆盖表情总开关
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿
    （断言 QQ 会话有该标签、普通会话没有）
  - Refs: REQ-7

- [ ] **Task 3.3** [REQ-7] 会话配置即时生效
  - 判定链路读配置时走 `effective(sessionId)`，不直接读全局
  - 不重建 session、不重启桥接 —— 下一条消息即按新值判定
  - Test: 手工验证（改会话 probability 0→1，下一条普通消息立刻唤醒）
  - Refs: REQ-7

## Phase 4: 重启按钮（P0）

- [ ] **Task 4.1** [REQ-8] `qqBridge.restart()`
  - 断开并重建所有账号的 SnowLuma 连接 + 重载表情库（P1 后）
  - **不重启 DSH 进程**；失败上报 `snowluma` 故障不崩
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿
    （点击后 `/qq-bridge/status` 的 `connected` 由 false 变 true）
  - Refs: REQ-8

## Phase 5: 控件升级（P2）

- [ ] **Task 5.1** [REQ-2] 滑块与开关替代原始数字
  - 概率类 → 滑块（刻度 `安静 / 正常 / 活跃`）；布尔触发源 → 开关
  - 拖动时底层值实时显示（不等待保存）
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（拖动后底层值变化）
  - Refs: REQ-2

- [ ] **Task 5.2** [REQ-2] 高级面板（原生 JSON）
  - 折叠区，展示 `unwrap()` 后的完整配置 JSON；只读展示 + 可粘贴覆盖
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（展开后能看到底层值）
  - Refs: REQ-2

- [ ] **Task 5.3** [REQ-2] 配置 diff 预览
  - 保存前展示「改之前 → 改之后」的差异项
  - Test: 手工验证（改一个字段，预览里只出现该字段）
  - Refs: REQ-2

## Phase 6: 首次配置向导（P1）

- [ ] **Task 6.1** [REQ-5] 向导骨架与「未配置」检测
  - 检测是否已配置（`accounts` 为空 或 缺 tokenRef 与明文 token）→ 打开配置页时展示向导
  - 5 步状态机（`src/wizard.js`，纯函数，可单测）
  - Test: `test/wizard.test.mjs`：每步的「能否继续」判定、回退、跳过
  - Refs: REQ-5

- [ ] **Task 6.2** [REQ-5] 第①步：连接 SnowLuma（自动发现 + 手动填）
  - 自动发现：调 `qqBridge.wizardDiscover()` 扫 `config/onebot_*.json`（token 打码返回）
  - 手动填：HTTP URL + httpToken / WS URL + wsToken，**明确标注是两个不同 token**
  - 验证按钮 → `qqBridge.verify()` → 显示「✅ 连上了：昵称（QQ号）」或三件套错误
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（填错 token 显示「别填混」提示）
  - Refs: REQ-5

- [ ] **Task 6.3** [REQ-5] 第②③步：选账号 / 选群
  - ② 列出发现的账号「昵称（QQ号）」多选
  - ③ 调 `get_group_list` 列「群名（群号）· N 人」多选，支持全选 / 先不选
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（列表出现且可勾选）
  - Refs: REQ-5

- [ ] **Task 6.4** [REQ-5] 第④步：群氛围（自然语言 → 配置）
  - 问题用自然语言：群风格多选（严肃工作/爱开玩笑/二次元/技术讨论）+ 一句话补充
  - 后台翻译成 `wake.probability` / `sticker.rate` / 该群圈子主题（写进会话覆盖）
  - Test: `test/wizard.test.mjs` 增加「标签组合 → 配置」的映射断言
  - Refs: REQ-5

- [ ] **Task 6.5** [REQ-5] 第⑤步：验证清单 + 测试消息
  - 检查清单（SnowLuma / DSH / 账号权限 / 首次唤醒），每项显示 ✅/❌ + 三件套
  - 可选：发一条测试消息到选中群
  - Test: 手工走完 5 步（需真 SnowLuma），记录到 `docs/` 的验证记录
  - Refs: REQ-5

## Phase 7: E2E 汇总

- [ ] **Task 7.1** [REQ-6, REQ-7, REQ-8] `e2e/qq-bridge-config.spec.ts`
  - 场景：设置页出现插件区块 → 改 `wake.probability` → 保存 → 重载后值保留
  - 场景：QQ 会话有「配置」标签、普通会话没有
  - 场景：点「重启桥接」→ `/qq-bridge/status` 的 `connected` 变 true
  - 场景：逐一点击 5 个控件，断言副作用（提示/请求/跳转）
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（≥4 passed）
  - Refs: REQ-6, REQ-7, REQ-8

- [ ] **Task 7.2** [REQ-5] `e2e/qq-bridge-wizard.spec.ts`
  - 场景：未配置状态 → 打开配置页自动进入向导 → 走完 5 步 → 生成可用的配置
  - 场景：第①步填错 token → 显示「两个 token 别填混」
  - Test: `./harness/verify-e2e.sh qq-bridge-wizard headless` 跑绿
  - Refs: REQ-5

## 手工验证清单（E2E 覆盖不到的部分）

- [ ] 全新安装 → 首次进配置页自动弹向导（需清空 profile 配置）
- [ ] 向导第①步「自动发现」能扫出真实账号（需真 SnowLuma）
- [ ] 向导第⑤步能真的发出一条测试消息
- [ ] 会话配置改 probability 0→1 → 下一条普通群消息立刻唤醒
- [ ] 重启桥接后 DSH 页面不刷新、会话不丢

## Verification Checklist

- [ ] 所有 Tasks 完成
- [ ] requirements.md 所有 Acceptance Criteria 验证通过
- [ ] `npm test` 全绿
- [ ] `./harness/verify-e2e.sh qq-bridge headless` 全绿
- [ ] 手工验证清单逐项打勾
- [ ] Code Review 通过
