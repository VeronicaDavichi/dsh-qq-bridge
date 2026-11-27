# Tasks: 人设卡

> Related: [requirements.md](./requirements.md) · [design.md](./design.md)

## Implementation Strategy

- **开发方法**：先把「存/读/命名安全」做成纯函数并测透（其余全靠它），
  再接配置页。反过来做会反复返工。
- **集成策略**：`src/persona-cards.js`（文件层，纯逻辑 + fs）→
  `index.js` 挂路由 → `client/client.js` 画 UI。
- **验证方式**：`npm test`（单测）+ `./harness/verify-e2e.sh`（E2E）+ 手工改文件。
- **前置已就绪**：007 已建好 `/qq-bridge/config` 的读写通路与 schema→控件渲染器
  （`src/config-form.js` + `src/web-routes.js`），本 Spec 复用。

## Phase 1: 文件层（P0）

- [x] **Task 1.1** [REQ-1, REQ-2] `src/persona-cards.js` —— 路径与命名
  - `personasDir(profileDir)` → `<profileDir>/qq-bridge/personas`
  - `safeName(raw)` → 安全化后的文件名基（去分隔符/非法字符、trim、合并空白、截 64）
  - `resolveCardPath(profileDir, name)` → 绝对路径，且 `resolve()` 后必须仍在 personas 下
  - Test: `test/persona-cards.test.mjs` 覆盖
    - 中文名、含 `/`、含 `..`、全空白、超长、绝对路径注入
    - 穿越尝试（`../../etc/passwd`）必须抛错或落回目录内
  - Refs: REQ-2

- [x] **Task 1.2** [REQ-1] 列表 / 读 / 写 / 删
  - `listCards(profileDir)` → `[{ name, bytes, updatedAt }]`（目录不存在返回空数组）
  - `readCard(profileDir, name)` → 正文（不存在抛「找不到」）
  - `writeCard(profileDir, name, content, { overwrite })` → **原子写**（tmp + rename）
  - `deleteCard(profileDir, name)` → 删文件（不存在不报错）
  - 大小上限 64KB；非 UTF-8 内容按 utf8 解
  - Test: 写读一致（含中文与 emoji）、原子写后无 `.tmp` 残留、
    超 64KB 拒绝、删不存在不报错、目录自动创建
  - Refs: REQ-1

- [x] **Task 1.3** [REQ-4, REQ-5] 初选与加载优先级（纯函数）—— ✅ 完成（新文件 `src/persona-pick.js`）
  - `pickPersonaName({account, config, cards})` → `{name, source, warn?, cardCount}`
    （五层里的「选哪张」：① account / ② global-default / ③ only-one / none）
  - `decidePersona()` → 多算一层 ④ `global-prefix` 与 ⑤ `builtin`，并给出 `prefix`
  - `multiNoDefaultHint(n)` / `chosenMissingHint(name)`：UI 与 /health 共用同一句人话
  - **核心规则落地**：1 张自动用；多张未选 → 返回兜底 + `warn: 'multi-no-default'`，
    **绝不偷偷用第一张**；选了但文件没了 → `warn: 'chosen-missing'` 并**继续降级**（不返回死名字）
  - Test: `test/persona-pick.test.mjs` **21 passed**（七种组合 + 层间交互 + 兼容边界）
  - `pickPersonaName({ account, config, cards })` → `{ name, source, warn? }`
    按 design.md 的五层优先级返回，并说明用了哪一层（给日志和 UI 用）
  - `loadPersonaText({ account, config, profileDir, fallback })` → `{ text, source, warn? }`
  - **核心规则**：1 张自动；多张未指定 → 返回 fallback + `warn: 'multi-no-default'`
  - Test: 0 张 / 1 张 / 多张未选 / 多张已选 / 账号覆盖 /
    指定文件不存在 / llm.personaPrefix 兜底 —— 七种组合逐个断言
  - Refs: REQ-4, REQ-5

- [x] **Task 1.4** [REQ-5] 接进 `src/persona.js`
  - `personaTextFor` 改为先走 `loadPersonaText`，读不到再退回原来的
    「账号 personPrefix > 全局 personaPrefix > DEFAULT_PERSONA」链
  - 删除 `accounts[].personPrefix`（REQ 说不做旧数据兼容）
  - `installPersona` 把 `source` 打进日志：`[persona] 使用卡片「毒舌鱼」`
  - Test: `test/persona.test.mjs` 增加「卡片优先于 personaPrefix」断言
  - Refs: REQ-5

## Phase 2: 配置与路由（P0）

- [x] **Task 2.1** [REQ-4] 配置字段
  - `config.js` 加 `persona: { defaultName: string }`（volatile）
  - `accounts[]` 加 `personaCard: string`；删 `personPrefix`
  - `config-form.js` 的 `HIDDEN_PATHS` 不用加（这两个字段要在表单里显示）
  - Test: `test/config-describe.test.mjs` 更新字段数；断言新字段有「人话四件套」
  - Refs: REQ-4

- [x] **Task 2.2** [REQ-1, REQ-3] 四条人事设路由
  - `GET /qq-bridge/personas` → 列表（带 `isDefault`）
  - `GET /qq-bridge/personas/<name>` → 正文
  - `POST /qq-bridge/personas` → `{ name, content, renameFrom? }`
  - `DELETE /qq-bridge/personas/<name>` → 删除
  - ⚠️ 路由路径带参数：`webServer.register` 只支持 `exact` / `prefix`，
    用 `prefix: '/qq-bridge/personas'` 一条吃下，内部再解析子路径与方法
  - 错误全部人话化（复用 `src/errors.js`）
  - Test: `test/persona-routes.test.mjs` 覆盖四个方法的成功 + 各自失败路径
  - Refs: REQ-1, REQ-3

## Phase 3: 配置页 UI（P0）

- [x] **Task 3.1** [REQ-6] 人设卡区块
  - 在 007 的配置表单里，把 `llm.personaPrefix` 那一栏替换成「人设卡」区块
  - 横向卡片列表（`flex-wrap`），默认那张带 ★，点卡片载入编辑区
  - 控件：
    - `btn-persona-new` → 清空编辑区、进入「新建」态
    - `input-persona-name` → 卡片名
    - `textarea-persona-content` → 正文（`min-height: 200px`、等宽、可 resize）
    - `btn-persona-save` → POST
    - `btn-persona-default` → 设为默认（写配置 `persona.defaultName`）
    - `btn-persona-delete` → DELETE（二次确认）
  - 只有 1 张时显示「只有一张，已自动使用」，隐藏「设为默认」
  - 多张未选默认 → 顶部标红提示
  - Test: `./harness/verify-e2e.sh qq-bridge-persona headless` 跑绿
  - Refs: REQ-6

- [x] **Task 3.2** [REQ-6] 未保存改动保护 —— ✅ 完成
  - 新增 `pdDirty(dlg)` / `pdCanClose(dlg)`：拿当前 `name`/`content` 与**打开时的快照**比
    （不靠键盘事件 —— 粘贴/拖拽/撤销都会改内容但未必触发监听）
  - 快照在 4 个打开点写入；关闭点全部加保护：2 处 mask 点击 + 2 处「取消」按钮
  - 没有快照时**放行**（宁可漏拦也别误弹窗）；（`confirm` 不可用的环境也放行，不卡死）
  - Test: `e2e` 无法稳定断言 `confirm`（改用 `page.once('dialog')` 已验证：脏时弹、选「不关」还开着、再选「关」才关）
  - 编辑区有改动时点别的卡片 → `confirm` 提示会丢失
  - Test: 手工验证（E2E 里 confirm 不好断言）
  - Refs: REQ-6

## Phase 4: E2E 与收尾

- [x] **Task 4.1** [REQ-1, REQ-3, REQ-6] `e2e/qq-bridge-persona.spec.ts` —— ✅ 完成（**7 passed / 0 skipped**）
  - 覆盖：列表接口 / **新增→读取→列表可见→删除后消失** / **同名不静默覆盖** /
    **`renameFrom` 改名** / **路径穿越被挡** / 未知 op 明确报错
  - ⚠️ **UI 层改测接口层的原因（不是偷懒，是打不开）**：
    插件全局配置页 `QQBridgeConfigPanel` 在这个 DSH 版本**没有可达入口**。
    证据：① 启动日志 `[settings] 已请求自动配置页（⚠️ 实测本版本不生成可见页面）`；
    ② 侧栏「QQ 桥接」打开的是 002 的会话弹框（`qq-bridge-dialog`）；
    ③ 点侧栏「插件」不导航（body 仍是会话列表）。
    ⇒ 这是 **007 遗留的可达性问题**，已记进 `notes.md`，不拿 skip 的假 UI 测试凑数。
  - 场景：配置页出现「人设卡」区块 → 点新建 → 填名字与正文 → 保存 →
    列表出现新卡片 → 点开能载入 → 删除后消失
  - 场景：只有 1 张时显示「已自动使用」、不显示「设为默认」
  - Test: `./harness/verify-e2e.sh qq-bridge-persona headless` 跑绿（≥4 passed）
  - Refs: REQ-1, REQ-3, REQ-6

- [x] **Task 4.2** [REQ-6] 主题跟随（token 白名单）—— ✅ 完成（自动化部分）
  - `test/client.test.mjs` **65 passed**，其中三条是 007 定的硬规则：
    **只用实测过的 `--dsw-*` 变量**（我这次写错 `--dsw-alias-state-warning-primary`，
    被这条断言当场抓住，正确的是 `--dsw-alias-state-warn-primary`）、
    **颜色不许写硬编码 fallback**、**弹层用 settings-card-fill/stroke**
  - 新增的告警色（多张未选默认）走 `--dsw-alias-state-warn-primary`，双主题都跟随
  - ⚠️ 截图核对**没做**：配置页打不开（见 Task 4.1），截不到人设卡区块。
    等配置页可达后补 `docs/shots/persona-{light,dark}.png`
  - 人设卡区块在两种主题下都跟随（沿用 007 的 token 白名单测试）
  - Test: `test/client.test.mjs` 的配色断言仍全绿
  - Refs: REQ-6

## 手工验证清单（E2E 覆盖不到）

- [ ] 用 VS Code 直接改 `personas/毒舌鱼.md` → 重启 DSH → 机器人语气变了
- [ ] 在文件管理器里删掉一张卡 → 配置页刷新后少一张，不报错
- [ ] 建两张卡但不设默认 → `/qq-bridge/health` 的 `config.issues` 里能看到 warn
- [ ] 账号 A 指定「毒舌鱼」、账号 B 不指定 → 两个群语气不同
- [ ] 卡片目录设成只读 → 保存时报人话错误，配置页不整页白屏

## Verification Checklist

- [ ] 所有 Tasks 完成
- [ ] requirements.md 所有 Acceptance Criteria 验证通过
- [ ] `npm test` 全绿
- [ ] `./harness/verify-e2e.sh qq-bridge-persona headless` 全绿
- [ ] 手工验证清单逐项打勾

### 实现记录（2026-11-25）

**已完成 6/10**：

- src/persona-cards.js —— 文件层（Task 1.1 / 1.2）
  - safeName 安全化：去路径分隔符 / Windows 非法字符 / 首尾点 / 合并空白 / 截 64 字符
  - esolveCardPath 双保险防穿越（safeName + 路径前缀检查）
  - 原子写（tmp + rename），失败自己清 tmp
  - **改名用「先写新、后删旧」**：一开始是「先 rename 旧→新，再 rename tmp→新」，
    Windows 上第二步偶发 EPERM（目标刚被创建，可能被杀软占用）。改了顺序后连跑 3 次稳定。
  - composeCards 多张拼接，缺一张跳过并报 missing
  - Test: 	est/persona-cards.test.mjs **36 passed**

- esolveProfileDir —— **优先级踩过大坑**
  一开始让 DSH_PROFILE_DIR 环境变量优先，结果手动 dsh --profile qqtest 时
  这个变量继承了外面 shell 的值（desktop），人设卡写到了 desktop 的 profile 里。
  改成 settings.prepareDocument() 优先（它返回当前运行的 DSH 的 patch 路径），
  环境变量只作兜底。真机验证 dir 从 desktop 变成 qqtest。

- src/persona.js —— personaTextFor / installPersona 从同步改异步（要读文件）
  优先级：账号级人设卡 > 全局 personaPrefix > 内置兜底
  Test: 	est/persona.test.mjs 重写成异步，**21 passed**

- 配置：ccounts[].personPrefix（单段文本）→ ccounts[].personaCards（多值）
- 路由：GET/POST /qq-bridge/personas，POST body 里 op: read|write|delete
  （不用 RESTful 的 /<name>，因为 webServer 只支持 exact/prefix，
  还要自己处理 URL 编码的中文名，一条路由 + 显式 op 更稳）
- UI：PersonaCardPicker —— tag 列表 + 「＋ 添加人设卡」弹框 + 点 tag 编辑 + × 移除
  - × 只解除这个账号的引用，**不删文件**（卡片是全局的，别的账号可能在用）
  - 改名/删除时会自动同步所有账号配置里的引用（enameInAccounts）

**还差 4 项**：
1. Task 1.3 初选规则：现在**没有**「只有 1 张自动用」的逻辑，
   必须显式挂到账号上。要补 persona.defaultName + 自动单张逻辑。
2. Task 3.2 未保存保护（弹框有改动时关闭要确认）
3. Task 4.1 / 4.2 E2E 与主题核对

**真机验证（qqtest profile）**：
  写「毒舌鱼」→ ok / 82 字节
  列表 → 1 张，inUse=false
  读正文 → 中文与换行都对
  同名再建 → 拒绝「已存在」
  改名 毒舌鱼→毒舌鱼2 → ok，旧文件消失
  删除 → deleted=true，目录干净无 .tmp 残留
