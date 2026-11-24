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

**2026-11-24 实测修正**：原设计挂 `settings.section`（设置面板左侧导航），
实测后按主人要求移除 —— 那是「账号与余额 / 通用设置 / 模型」的一级列表，
插件挤进去像二级设置项。`@agents-anywhere/dsh-bridge-next` 同样只用前两个。

| 层 | DSH Slot | 位置 | 权限 |
|---|---|---|---|
| 插件配置区 | `plugins.bundle.config`（key=包名） | 插件详情页「描述与 rows 之间」 | 可写（宿主给 `form`） |
| 侧栏状态入口 | `sidebar.footer.action`（id 自定义） | 工作区列表下、登录用户上 | **只读**（弹浮层） |
| 会话配置页 | `conversation.view` | 会话标签栏「轨迹」之后（`order: 20`） | 可写 |
| 重启 / 验证 | Host `@Remote` 方法 | 由上面几处调用 | 动作 |
| 字段元数据 | schemastery `.description()` | 由宿主 `form` 驱动 | — |

**关键的「不写表单」**：`plugins.bundle.config` 的 ownerProps 是

```ts
export interface PluginConfigViewProps {
  view: 'summary' | 'page'
  form?: ConfigPageForm     // ← 宿主给的现成配置表单
}
```

所以配置区**不用手写字段列表**，渲染 `form` 即可。拿不到 `form` 时退化成入口卡片（不白屏）。

**浏览器半的装载契约**（2026-11-24 踩坑，花了半天）：

```js
window.__ModuleLoader__.load({
  id: '<包名>',
  factory: (require) => {
    var module = { exports: {} }; var exports = module.exports;
    const react = require('react');
    ...
    exports.apply = apply; exports.inject = inject; exports.name = name;
    return module.exports;
  },
});
```

**不能写 ESM**（`export function apply`）—— 没有构建链，浏览器半只能被 loader 认领。
写成 ESM 的现象是：**插件页和设置页都看不见，控制台也不报错**。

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

## 视觉能力探测（REQ-10 的地基）

「重建描述」要不要显示，取决于**三件事同时成立**。

### ⓪ 先选一个专门的表情标注模型（主人 2026-11-24 定）

表情标注和聊天是**两件事**，不该共用同一个模型：

- 聊天要快、要便宜、要有人味 → 可能是 text-only 小模型
- 表情标注要能看图、量大、一次性 → 可以单独挑一个视觉模型

所以配置里开两个字段：

```yaml
sticker:
  visionProvider: ''   # 留空 = 继承 llm.provider
  visionModel: ''      # 留空 = 继承 llm.model
```

**留空就回退到聊天模型**，保持「不配也能跑」。填了就按填的探测。

**UI 上要让用户选的时候就知道结果** —— 这不是隐藏的技术细节，
而是「选了没视觉的模型 = 你决定不重构」这个决策本身：

```
表情标注模型  [ DeepSeek-V4.1-Flash · 支持图片 ▾ ]
                ├ DeepSeek-V4.1-Flash · 支持图片
                ├ DeepSeek-V4-Pro     · 不支持图片
                └ （留空 = 用聊天模型）
```

选项的「支持图片」后缀来自 `llm.listModels()` 的 `inputModalities`。
**选到「不支持图片」的，下面就不出现重建按钮** —— 用户自己做的决定，不需要再报错。

> 这样设计的好处：用户不用理解 `inputModalities` 是什么，
> 他在下拉里看到「不支持图片」就不会选，或者选了也知道后果。

### ① 这个模型能看图 —— 用 DSH 官方字段，别猜

```js
const provider = sticker.visionProvider || config.llm.provider;
const model = sticker.visionModel || config.llm.model;
const info = await llm.resolveModelInfo(provider, model);
const canSee = (info.inputModalities ?? []).includes('image');
```

`LlmModelInfo.inputModalities` 取值 `['text']` 或 `['text','image']`。

**实测 `dsh-llm-deepseek` 内置 catalog**（`lib/index.js` 的 `DEFAULT_MODELS`）：

| 模型 | `inputModalities` | 能重建描述 |
|---|---|---|
| `deepseek-flash`（V4.1-Flash，**默认**） | `["text","image"]` | ✅ |
| `deepseek-v4-pro` | 未声明 → 默认 `["text"]` | ❌ |

⚠️ 注意 `v4-pro` 更强却**没有**视觉声明 —— 所以**不能按「模型强弱」推断**，必须读字段。

### ② 有地方存图 —— `attachments` 服务

光有视觉模型不够。DSH 内部检查**两个条件**，缺一就抛 `UNSUPPORTED_CONTENT`：

```js
// dsh-llm-deepseek/lib/index.js:1490
if (model?.inputModalities?.includes('image') !== true || attachments === void 0)
  throw new LlmError('...requires a vision model and attachment service', 'UNSUPPORTED_CONTENT')
```

所以探测表达式是：

```js
const ready = canSee && Boolean(ctx.get('attachments'));
```

发图时用 `attachments.saveImage({ data, mediaType })` 拿 `ImageAttachmentRef`，
再把 `{ type: 'image', attachment: ref }` 放进 messages。

### 三种状态 → 三种 UI

| 探测结果 | UI |
|---|---|
| `ready === true` | 显示「重建描述」+ 二次确认勾选 |
| `ready === false`（模型无视觉） | **隐藏** + 灰字「当前模型不支持图片」 |
| `canSee` 但 `attachments` 不可用 | **隐藏** + 灰字「图片存储不可用」 |
| 探测失败（服务未就绪 / 字段未声明） | **隐藏** + 提供「我的模型能看图」手动覆盖（默认关） |

**为什么留手动覆盖**：自定义 provider（`hongwang` / `pi-ai`）未必填 `inputModalities`，
直接判死会冤枉能看图的模型。强开后若真不支持，捕获 `UNSUPPORTED_CONTENT` 提示即可，
不会静默失败。

### 渲染时序

`resolveModelInfo` 与 `listModels` 都是 **async**，配置页渲染时不能同步拿到：

```
渲染 → 模型下拉显示「读取中…」→ 拿到列表 → 每项标注能否看图
     → 选中项探测 → 显示或隐藏重建按钮
```

不能因为探测慢就卡住整个配置页。模型列表拉失败时退化成**可手填的输入框**（不锁死）。

## 表情维护的三个动作

「有人乱改表情包」和「归类判定跑偏」是两种事，代价差 **1000 倍**，不能合成一个按钮。

| 动作 | 依赖 | 耗时 | 覆盖范围 |
|---|---|---|---|
| **同步表情** | SnowLuma 表情列表 | 秒级 | 只增删记录，不动 `note` / `tags` |
| **重建分类** | 无（本地词典） | 毫秒级 | 只动 `tags[]`，不动 `note` |
| **重建描述** | 视觉模型 + `attachments` | **30~60 秒** | 只动 `note_source='auto'`，**保留 manual** |

**为什么「重建分类」能毫秒级**：`tags[]` 是从 `note` 用本地词典推断的（005 的设计），
改几个词表重算一遍就行，不用碰模型。大多数「归类跑偏」只需要这一个。

**为什么必须区分 `note_source`**：`note` 有两个来源（视觉生成 / 人工手写）。
不标记来源就全量重算，会**冲掉主人精心写的标注**。所以 005 要加：

```sql
note_source TEXT DEFAULT 'auto'   -- 'auto' | 'manual'
```

### 并发与阻塞

- 同一账号**不并发**（按钮 disabled），不同账号可并行
- 重建在后台跑，**不阻塞消息链路** —— 群里有消息照常处理
- 完成后给摘要：成功 N / 失败 M / 耗时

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
