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

- [ ] **Task 1.1** [REQ-1, REQ-2] `src/persona-cards.js` —— 路径与命名
  - `personasDir(profileDir)` → `<profileDir>/qq-bridge/personas`
  - `safeName(raw)` → 安全化后的文件名基（去分隔符/非法字符、trim、合并空白、截 64）
  - `resolveCardPath(profileDir, name)` → 绝对路径，且 `resolve()` 后必须仍在 personas 下
  - Test: `test/persona-cards.test.mjs` 覆盖
    - 中文名、含 `/`、含 `..`、全空白、超长、绝对路径注入
    - 穿越尝试（`../../etc/passwd`）必须抛错或落回目录内
  - Refs: REQ-2

- [ ] **Task 1.2** [REQ-1] 列表 / 读 / 写 / 删
  - `listCards(profileDir)` → `[{ name, bytes, updatedAt }]`（目录不存在返回空数组）
  - `readCard(profileDir, name)` → 正文（不存在抛「找不到」）
  - `writeCard(profileDir, name, content, { overwrite })` → **原子写**（tmp + rename）
  - `deleteCard(profileDir, name)` → 删文件（不存在不报错）
  - 大小上限 64KB；非 UTF-8 内容按 utf8 解
  - Test: 写读一致（含中文与 emoji）、原子写后无 `.tmp` 残留、
    超 64KB 拒绝、删不存在不报错、目录自动创建
  - Refs: REQ-1

- [ ] **Task 1.3** [REQ-4, REQ-5] 初选与加载优先级（纯函数）
  - `pickPersonaName({ account, config, cards })` → `{ name, source, warn? }`
    按 design.md 的五层优先级返回，并说明用了哪一层（给日志和 UI 用）
  - `loadPersonaText({ account, config, profileDir, fallback })` → `{ text, source, warn? }`
  - **核心规则**：1 张自动；多张未指定 → 返回 fallback + `warn: 'multi-no-default'`
  - Test: 0 张 / 1 张 / 多张未选 / 多张已选 / 账号覆盖 /
    指定文件不存在 / llm.personaPrefix 兜底 —— 七种组合逐个断言
  - Refs: REQ-4, REQ-5

- [ ] **Task 1.4** [REQ-5] 接进 `src/persona.js`
  - `personaTextFor` 改为先走 `loadPersonaText`，读不到再退回原来的
    「账号 personPrefix > 全局 personaPrefix > DEFAULT_PERSONA」链
  - 删除 `accounts[].personPrefix`（REQ 说不做旧数据兼容）
  - `installPersona` 把 `source` 打进日志：`[persona] 使用卡片「毒舌鱼」`
  - Test: `test/persona.test.mjs` 增加「卡片优先于 personaPrefix」断言
  - Refs: REQ-5

## Phase 2: 配置与路由（P0）

- [ ] **Task 2.1** [REQ-4] 配置字段
  - `config.js` 加 `persona: { defaultName: string }`（volatile）
  - `accounts[]` 加 `personaCard: string`；删 `personPrefix`
  - `config-form.js` 的 `HIDDEN_PATHS` 不用加（这两个字段要在表单里显示）
  - Test: `test/config-describe.test.mjs` 更新字段数；断言新字段有「人话四件套」
  - Refs: REQ-4

- [ ] **Task 2.2** [REQ-1, REQ-3] 四条人事设路由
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

- [ ] **Task 3.1** [REQ-6] 人设卡区块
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

- [ ] **Task 3.2** [REQ-6] 未保存改动保护
  - 编辑区有改动时点别的卡片 → `confirm` 提示会丢失
  - Test: 手工验证（E2E 里 confirm 不好断言）
  - Refs: REQ-6

## Phase 4: E2E 与收尾

- [ ] **Task 4.1** [REQ-1, REQ-3, REQ-6] `e2e/qq-bridge-persona.spec.ts`
  - 场景：配置页出现「人设卡」区块 → 点新建 → 填名字与正文 → 保存 →
    列表出现新卡片 → 点开能载入 → 删除后消失
  - 场景：只有 1 张时显示「已自动使用」、不显示「设为默认」
  - Test: `./harness/verify-e2e.sh qq-bridge-persona headless` 跑绿（≥4 passed）
  - Refs: REQ-1, REQ-3, REQ-6

- [ ] **Task 4.2** [REQ-6] 深/浅主题截图核对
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
