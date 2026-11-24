---
status: planned
created: 2026-11-23
priority: high
parent: '001'
tags:
- plugin
- ux
- onboarding
---

# 007 配置体验：从 JSON 到人话

> **Status**: planned · **Priority**: high · **Created**: 2026-11-23
> **Parent**: [001 dsh-qq-bridge](../001-dsh-qq-bridge-plugin/README.md)

## Overview

### 问题

旧版 `qq-bridge` 的配置是 `config.json`——几百行嵌套 JSON：

```json
"socialV2": {
  "wake": { "recommendedProbability": 0.05, "keywordProbability": 0.02, ... },
  "send": { "burstMaxMessages": 8, "maxSendPerHour": 60, ... },
  "sticker": { "promptMaxStickers": 8, "includeInPrompt": true, ... }
}
```

**小白面对这个**：① 不知道 `0.05` 是 5% 还是 0.05% ② 不知道改哪个能解决「太吵」
③ 改错一个逗号整个插件起不来 ④ 没有推荐值、没有说明、没有边界提示。

**这不是配置，是考试。**

### 目标

1. **不看文档也能配**：每个字段自带说明和推荐值
2. **说人话**：不出现 `0.05`，出现「偶尔接话」
3. **错了能修**：错误消息说明"发生了什么 + 怎么修"
4. **兜得住**：配置非法不崩溃，退回默认值并提示

### 不做什么

- ❌ 不隐藏高级配置（极客要能改）
- ❌ 不做成"傻瓜化到没得调"（要能细调）

## Design

### 三层递进

```
① 向导（首次）   5 步走完，不用懂任何配置项
② 常用表单       日常调整，带推荐值和说明
③ 高级（折叠）   原生 JSON，给极客
```

**默认停在②**，①只在首次出现，③要点开。

### 字段的「人话四件套」

每个配置项必须有这四样，缺一不可：

| 要素 | 反例 | 正例 |
|---|---|---|
| **中文标题** | `probability` | 普通消息唤醒概率 |
| **一句话说明** | — | 群里没人叫你时，随机接话的概率 |
| **推荐值** | — | 1%（嫌吵可以调到 0） |
| **影响提示** | — | 调高会更热闹；调 0 = 只在被 @ 时说话 |

### 自然语言 → 控件（核心）

用户**不该看到 0.02 这种数字**。

| 用户的感受 | UI 控件 | 底层配置 |
|---|---|---|
| 「这个群要热闹点」 | 滑块：安静 ←●→ 活跃 | `rate: 0.05` |
| 「少发点表情」 | 滑块：不发 ←●→ 经常 | `stickerRate: 0.05` |
| 「只在被 @ 时说话」 | 开关 | `triggers: 仅 atMention` |
| 「别主动找话说」 | 开关 | `proactive: false` |
| 「说完一句就停，别刷屏」 | 数字：最多几条 | `burstMax: 1` |

**滑块刻度用人话**：`安静 / 正常 / 活跃`，不是 `0 / 0.5 / 1`。
底层值可以点「高级」看到。

### 首次配置向导（5 步）

```
① 连接 SnowLuma
   ├ 自动发现：扫 homeDir/config/onebot_*.json（推荐）
   └ 手动填：HTTP URL+token / WS URL+token
   验证：调 get_login_info，显示「✅ 连上了：昵称（QQ号）」
   常见坑提示：HTTP 和 WS 是***两个不同的 token***，别填混

② 选账号
   列出发现的账号，每个显示「昵称（QQ号）」
   勾选要接的

③ 选群
   调 get_group_list 列出群，每个显示「群名（群号）· N 人」
   勾选要接的；也可以「全选」或「先不选」

④ 群氛围（最重要的一步）
   问题用自然语言问，不用配置项：
   「这个群是什么风格？」→ 多选标签
      ☐ 严肃工作  ☑ 爱开玩笑  ☑ 二次元  ☐ 技术讨论
   「有什么要特别注意的？」→ 一句话
      「大家喜欢用梗，可以多发点表情包」
   后台自动翻译成：rate / stickerRate / initialPrompt

⑤ 验证
   [可选] 发一条测试消息到某个群
   显示检查清单：
     SnowLuma 连接  ✅
     DSH 就绪       ✅
     账号权限       ✅
     首次唤醒       ✅
```

**为什么第④步最重要**：这是「拟人」真正的入口——
不是让用户配 `0.05`，而是问「这个群什么风格」。

### 错误消息的人话化

| 技术错误 | 显示给用户 |
|---|---|
| `ECONNREFUSED 127.0.0.1:3001` | **连不上 SnowLuma**。它开着吗？检查 3001 端口 |
| `401 Unauthorized` | **token 不对**。HTTP 和 WS 是两个不同的 token，别填混了 |
| `unknown entry id` | **找不到配置项**，可能插件版本对不上，试试重启 DSH |
| `SQLITE_CORRUPT` | **表情/配置数据库坏了**。可以重建（会丢表情备注） |

**每条错误必须包含三件事**：
1. 发生了什么（人话）
2. 大概率原因
3. 怎么修

### 配置非法时不崩溃

| 情况 | 行为 |
|---|---|
| 字段类型错 | 退回默认值 + 配置页标红提示（不阻断启动） |
| 必填项缺失 | 启用向导，不进运行态 |
| 未知字段 | 保留（不删，方便回滚）+ 标黄提示 |

> 旧版的教训：`loadConfig()` 里一个字段非法就让整个桥接起不来，而且日志只在文件里。

### ⚠️ 实现坑：volatile 字段是引用对象

这是 P0 实测踩到的最隐蔽的坑，必须写下来。

带 `.extra('volatile', true)` 的字段（设置页可热改），DSH 传进 `apply()` 时**不是原始值**：

```js
const S = z.object({ enabled: z.boolean().default(false).extra('volatile', true) });
S({ enabled: true })
// → { enabled: { get: [Function], [Symbol(cosmokit.volatile.write)]: [Function] } }
```

**后果**：

| 写法 | 结果 |
|---|---|
| `if (!config.enabled)` | **永远为真**（对象是 truthy）→ 插件以为自己没启用 |
| `config.wake.probability` | `undefined`（外层是引用对象，没有属性） |

**解法**：`apply()` 开头递归解包一次。

```js
function unwrap(v) {
  if (v == null) return v;
  if (typeof v.get === 'function') return unwrap(v.get());
  if (Array.isArray(v)) return v.map(unwrap);
  if (typeof v === 'object') {
    const plain = {};
    for (const [k, x] of Object.entries(v)) plain[k] = unwrap(x);
    return plain;
  }
  return v;
}
```

**另一个约束**：volatile 字段**不能嵌套**在另一个 volatile 字段内，否则 schemastery 抛：

```
volatile fields require a fixed object path without an enclosing volatile field
```

所以要么外层 volatile（内层字段普通），要么内层 volatile（外层普通），不能两层都标。

### 与 DSH 机制的对接

| 需求 | 机制 |
|---|---|
| 全局配置页 | `settings.section` |
| 会话配置页 | `conversation.view`（见 002） |
| 字段说明 | schemastery `.description()` → 自动渲染到表单 |
| 向导 | 首次进配置页时检测「是否已配置」，未配置则显示 |
| 验证按钮 | Host `@Remote` 方法 |

## Plan

### P0 — 字段人话化

- [ ] 所有 Config 字段加 `.description()`（中文，含推荐值）
- [ ] 危险字段加边界说明
- [ ] 配置非法时退回默认 + 提示，不阻断启动

### P1 — 向导

- [ ] 5 步向导（连接 / 账号 / 群 / 氛围 / 验证）
- [ ] 自动发现 SnowLuma（复用旧版 `discoverSnowLumaConnection` 思路）
- [ ] 每步都有「验证」按钮，失败给三件套错误

### P2 — 控件与高级

- [ ] 滑块替代原始数字（安静/正常/活跃）
- [ ] 高级面板（原生 JSON）
- [ ] 配置 diff 预览（改之前看到会变成什么）

### P0.5 — 页面落地（从 001 拆来）

> 这四条原本在 001 的 Task 6.3~6.5。拆过来的原因：配置页的核心难点是
> 「人话化 + 向导 + 控件」，属于本文档的体验设计范畴，留在 001 会把架构和体验混在一起。
> **验收标准仍以 [001 REQ-7](../001-dsh-qq-bridge-plugin/requirements.md#req-7-两级配置页与重启) 为准。**

- [ ] **Task 0.5.1**: 全局配置页（`settings.section`）
  - Host 导出 `Config`；Client 注册 `settings.section`，读 `settings.describe()` 渲染表单
  - 所有字段已有中文 `.description()`，可直接驱动表单
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（断言表单出现插件区块与关键字段）
  - Refs: REQ-7

- [ ] **Task 0.5.2**: 会话配置页（`conversation.view`）
  - `id: qq-bridge-config`，`order: 20`（在「轨迹」之后）
  - `session_config` 表 + 三层覆盖（全局 → 账号 → 会话）+ Host `@Remote` + Client 组件
  - 非 QQ 会话**不渲染**
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（断言 QQ 会话有该标签、普通会话没有）
  - Refs: REQ-7

- [ ] **Task 0.5.3**: 重启按钮（Remote action）
  - `qqBridge.restart()`：断开并重建所有 SnowLuma 连接 + 重载表情库
  - **不重启 DSH 进程**（这是与「改配置要重启 DSH」的关键区别）
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿（点击后 `status.connected` 由 false 变 true）
  - Refs: REQ-7

- [ ] **Task 0.5.4**: 配置页 E2E
  - `e2e/qq-bridge-config.spec.ts`
  - 场景：打开设置页 → 表单出现 → 改 `wake.probability` → 保存 → 重载后值保留
  - 场景：QQ 会话有「配置」标签、普通会话没有
  - 场景：点「重启桥接」→ `/qq-bridge/status` 的 `connected` 变 true
  - Test: `./harness/verify-e2e.sh qq-bridge headless` 跑绿
  - Refs: REQ-7

**交互控件清单（配置页）**：

| 控件 | data-testid | 触发行为 | 副作用（可观察） |
|------|-------------|---------|----------------|
| 重启桥接 | `btn-restart` | 调 `qqBridge.restart()` | `connected` false→true；按钮短暂 disabled |
| 保存配置 | `btn-save` | 提交 `settings.describe()` 表单值 | 出现「已保存」提示；volatile 字段立即生效 |
| 查看健康 | `link-health` | 跳 `/qq-bridge/health` | 新标签页打开 JSON |
| 会话级开关 | `sw-sticker-enabled` | 覆盖表情总开关 | 下一轮即按新值判定 |

## Test

- [ ] 全新安装：进配置页自动弹向导，5 步走完能跑起来
- [ ] 不填任何高级配置项，默认值就能正常工作
- [ ] token 填错（HTTP 填成 WS）→ 提示明确指出"两个 token 别填混"
- [ ] 配置字段类型错 → 退回默认 + 标红，插件仍能启动
- [ ] 会话配置页所有字段都有中文说明和推荐值
- [ ] 滑块拖动时能实时看到底层值（高级模式）
- [ ] 错误消息都包含「发生了什么 + 原因 + 怎么修」

## Notes

### 旧版的反面教材

`config.json` 里这些字段，用户根本猜不出含义：

```jsonc
"recommendedProbability": 0.05,   // 5%？0.05%？
"keywordProbability": 0.02,       // 和上面什么关系？
"burstMaxMessages": 8,            // 一次发 8 条？！
"maxWakePerHour": 12,             // 一小时醒 12 次合理吗？
```

**而且改错的后果是静默失效**（比如 `pricing.models` 配了但永远不生效）。

### 旧版值得继承的「拟人」点

| 机制 | 说明 |
|---|---|
| **圈子主题**（`initialPrompt`） | 每个群一段话，告诉 bot「这里是什么地方」。旧版上限 2000 字符、只在首轮注入 |
| **角色卡**（`roles/*.md`） | 新版由 `soul-md` 接管，不需要重做 |

**圈子主题**在新版要保留，但**从 JSON 改成「向导第 4 步的自然语言输入」**。

### 参考：DSH 自己的配置页

- Plugin Manager 页面是「管理类列表」的参考样式
- 主题 token 用 `--dsw-alias-*`，别写死颜色
- 控件自己写，不要 require DSH 的 primitive 包（会在升级时炸）
