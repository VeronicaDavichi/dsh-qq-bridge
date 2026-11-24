# Design: 配置体验 —— 从 JSON 到人话

> Related: [requirements.md](./requirements.md)

## Context

旧版配置是几百行嵌套 JSON，用户面对 `0.05` 无从下手，改错一个逗号整个插件起不来，
而且日志只在文件里。本 Spec 把配置从「考试」改成「对话」。

**与 001 的分工**：001 负责「架构与消息链路」，本 Spec 负责「人在界面上怎么配」。
原先挂在 001 的配置页任务（原 Task 6.3~6.5）已整体搬到本 Spec 的 Phase 2~4。

## Goals / Non-Goals

**Goals:** 不看文档也能配 · 说人话（滑块代替数字）· 错了能修（三件套错误）· 兜得住（降级不崩溃）
**Non-Goals:** 不隐藏高级配置 · 不做成没得调的傻瓜化 · 不做 UI 美化（按 DSH 现有控件惯例）

## Architecture

### 三层递进

```
① 向导（首次）   5 步走完，不用懂任何配置项
② 常用表单       日常调整，带推荐值和说明
③ 高级（折叠）   原生 JSON，给极客
```

**默认停在②**，①只在首次（未配置）出现，③要点开。

### 组件与挂载点

| 层 | DSH 机制 | 位置 |
|---|---|---|
| 全局配置页 | `settings.section` | DSH 设置页内的插件区块 |
| 会话配置页 | `conversation.view` | 会话标签栏「轨迹」之后（`order: 20`） |
| 重启 / 验证 | Host `@Remote` 方法 | 由上面两个页面调用 |
| 字段元数据 | schemastery `.description()` | 由 `settings.describe()` 驱动表单 |
| 引导状态 | 检测「是否已配置」 | 未配置 → 展示向导 |

### 字段「人话四件套」

| 要素 | 反例 | 正例 |
|---|---|---|
| 中文标题 | `probability` | 普通消息唤醒概率 |
| 一句话说明 | — | 群里没人叫你时，随机接话的概率 |
| 推荐值 | — | 1%（嫌吵可以调到 0） |
| 影响提示 | — | 调高会更热闹；调 0 = 只在被 @ 时说话 |

**实现**：前三项落在 `.description()` 里（`.description()` 支持多行），
第四项用同一段文案的末句承载 —— 表单只有一列说明位，不额外造 UI 元素。

### 自然语言 → 控件

| 用户的感受 | UI 控件 | 底层配置 |
|---|---|---|
| 「这个群要热闹点」 | 滑块：安静 ←●→ 活跃 | `wake.probability` |
| 「少发点表情」 | 滑块：不发 ←●→ 经常 | `sticker.rate` |
| 「只在被 @ 时说话」 | 开关 | 关闭 probability + 保留 atMention |
| 「说完一句就停」 | 数字：最多几条 | `send.burstMax = 1` |
| 「群里有老板，别乱说」 | 文本域（圈子主题） | 该会话的 `personaSuffix` |

**滑块刻度用人话**（`安静 / 正常 / 活跃`），底层值在「高级」里可见。

### 向导 5 步

```
① 连接 SnowLuma
   ├ 自动发现：扫 config/onebot_*.json（推荐，但**必须**同时提供手动填写）
   └ 手动填：HTTP URL+token / WS URL+token
   验证：调 get_login_info → 「✅ 连上了：昵称（QQ号）」
   提示：HTTP 和 WS 是**两个不同的 token**

② 选账号     列出发现的账号「昵称（QQ号）」供勾选
③ 选群       get_group_list → 「群名（群号）· N 人」，支持全选 / 先不选
④ 群氛围     自然语言提问（群风格多选 + 一句话）→ 后台翻译成 rate / stickerRate / 圈子主题
⑤ 验证       检查清单（SnowLuma / DSH / 账号权限 / 首次唤醒）+ 可选发一条测试消息
```

**为什么第④步最重要**：这是「拟人」真正的入口 —— 不是让用户配 `0.05`，
而是问「这个群什么风格」。旧版把它放在 JSON 的 `initialPrompt`（2000 字符上限，仅首轮注入），
新版改成向导里的自然语言输入。

### 会话级三层覆盖

```
全局默认（Config）
  ↑ 账号级（accounts[].*）
    ↑ 会话级（session_config 表的 json 列）
取值：会话 > 账号 > 全局
```

`session_config` 只存**被覆盖的字段**（稀疏存），不是全量快照 ——
这样全局改了值，没覆盖的会话会自动跟上。

### 错误消息「三件套」

每条错误必须包含：① 发生了什么（人话）② 大概率原因 ③ 怎么修。

| 技术错误 | 显示给用户 |
|---|---|
| `ECONNREFUSED 127.0.0.1:3001` | **连不上 SnowLuma**。它开着吗？检查 3001 端口 |
| `401 Unauthorized` | **token 不对**。HTTP 和 WS 是两个不同的 token，别填混了 |
| `unknown entry id` | **找不到配置项**，可能插件版本对不上，试试重启 DSH |
| `SQLITE_CORRUPT` | **表情/配置数据库坏了**。可以重建（会丢表情备注） |

### 配置非法时的降级

| 情况 | 行为 |
|---|---|
| 字段类型错 | 退回默认值 + 配置页标红（不阻断启动） |
| 必填项缺失 | 启用向导，不进运行态 |
| 未知字段 | 保留（方便回滚）+ 标黄提示 |

> 旧版教训：`loadConfig()` 里一个字段非法就让整个桥接起不来，日志还只在文件里。

## ⚠️ 实现坑：volatile 字段是引用对象

带 `.extra('volatile', true)` 的字段，DSH 传进 `apply()` 时**不是原始值**：

```js
const S = z.object({ enabled: z.boolean().default(false).extra('volatile', true) });
S({ enabled: true })
// → { enabled: { get: [Function], [Symbol(cosmokit.volatile.write)]: [Function] } }
```

| 写法 | 结果 |
|---|---|
| `if (!config.enabled)` | **永远为假**（对象是 truthy）→ 插件以为自己没启用 |
| `config.wake.probability` | `undefined`（外层是引用对象，没有属性） |

**解法**：`apply()` 开头递归解包一次（`unwrap()`，见 001 的实现）。

**另一个约束**：volatile **不能嵌套**在另一个 volatile 内，否则 schemastery 抛
`volatile fields require a fixed object path without an enclosing volatile field`。

## Data Models

```sql
-- 会话级配置覆盖（稀疏：只存被覆盖的字段）
session_config(
  session_id TEXT PRIMARY KEY,
  patch      TEXT NOT NULL,     -- JSON：{ "wake": { "probability": 1 }, ... }
  updated_at INTEGER NOT NULL   -- Unix ms
);
```

**为什么稀疏**：全局改了值，没覆盖的会话自动跟上；全量快照会让全局改动对旧会话失效。

## API Design

不新增对外 HTTP 路由。全部走 Host `@Remote` 方法，由配置页调用：

| Remote 方法 | 作用 | 返回 |
|---|---|---|
| `qqBridge.restart()` | 重建所有 SnowLuma 连接 + 重载表情库（**不重启 DSH**） | `{ ok, accounts: [{qq, connected}] }` |
| `qqBridge.verify()` | 调 `get_login_info` 验证连接 | `{ ok, nickname?, qq?, error? }` |
| `qqBridge.wizardDiscover()` | 扫 `config/onebot_*.json` 发现账号 | `{ accounts: [{qq, httpTokenMasked}] }` |
| `qqBridge.sessionConfig(sessionId)` | 读该会话的覆盖 + 生效值 | `{ patch, effective }` |
| `qqBridge.saveSessionConfig(sessionId, patch)` | 写会话覆盖 | `{ ok }` |

## Testing Strategy

三层，都用 `harness/verify-e2e.sh`（Playwright + 系统 Chrome，001 已集成）：

- **Unit**：`unwrap()` 解包、三层覆盖合并、错误消息映射、向导步骤状态机 —— 纯函数，`npm test`
- **E2E**：配置页渲染 / 保存 / 会话页显隐 / 重启按钮 —— `e2e/qq-bridge-config.spec.ts`
- **手工**：向导 5 步全流程（需要真 SnowLuma），登记在 tasks.md 的手工验证清单

**没有视觉对照**：本 Spec 无 UI 原型，按 DSH 现有控件惯例实现，不做像素级比对。

## Decisions & Trade-offs

| Decision | Rationale | Trade-off |
|---|---|---|
| 表单由 `settings.describe()` 驱动 | 字段说明只写一份（`.description()`），不重复维护 | 布局能力受限于 schema，复杂排版做不了 |
| 会话配置**稀疏存** | 全局改动能自动传导到未覆盖的会话 | 取值要合并三层，比读单行慢一点 |
| 向导「自动发现 + 手动填」并存 | 自动扫描易静默失败（001 的 `homeDir` 教训） | 多一个入口，UI 稍复杂 |
| 人话四件套都塞进 `.description()` | 不额外造 UI 元素 | 说明文案会略长 |
| 重启按钮只重建连接 | 不踢掉用户正在用的 DSH 页面 | 改 preset/人设这类启动期配置仍需重启 DSH |
| 不做视觉对照 | 无原型可对 | 只能保证「能用」，不能保证「好看」 |
