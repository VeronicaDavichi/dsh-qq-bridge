# Design: dsh-qq-bridge 进程内 QQ 桥接插件

> Related: [requirements.md](./requirements.md)

## Context

旧 `qq-bridge` 是**外部进程**：`QQ ◄─WS─► SnowLuma ◄─WS+HTTP─► bridge.js ◄─HTTP/Cookie─► DSH`。
四层连接、131 个 HTTP 端点、33 个 MCP 工具、HTTP + Cookie 双认证。实测每轮 9.6 步、14 秒。

本插件改为 **DSH 进程内 Host 插件**，直接持有 `ctx.sessions` / `ctx.agents` / `ctx.agentPresets` /
`ctx.credentials` / `ctx.webServer`，消除认证、Cookie 铸造、端口发现、令牌传递四层开销。

## Goals / Non-Goals

**Goals:** 单轮 1 次 LLM 调用 0 个工具 · 上下文按窗口百分比自动压缩 · 表情库不占常驻提示词 ·
多账号 + 工作区隔离 + 每账号工具集 · 配置与健康状态全在 DSH 界面内
**Non-Goals:** 黑话学习 / 联网搜索注入 / 语音发送 · 迁移旧 `state/*.json` · 修改 DSH 核心 · 自建对外 HTTP 网关

## Architecture

### System Context

```
   QQ ◄──WS──► SnowLuma ──WS(3001) 收──►  ┌────────────────────────────┐
                  └────HTTP(3000) 发──►   │  dsh-qq-bridge（进程内）    │
        ┌───────────────────┐            │  决策层（纯代码）           │
        │ 双 token（必读）   │            │   唤醒 / 压缩 / 分条 / 复读 │
        │ httpToken: 发消息  │            │         │                  │
        │ wsToken:   收消息  │            │         ▼                  │
        └───────────────────┘            │  ctx.sessions.append()     │
   ┌──────────────┐                      │  ctx.agents.create/resume()│
   │ bge-m3 可选   │◄──(可选 embedding)───│  ctx.agentPresets          │
   │ 1024 维       │                      │  ctx.credentials           │
   └──────────────┘                      │  ctx.webServer / systemPrompt│
                                          └────────────────────────────┘
```

### Component Design

| 模块 | 文件 | 职责 |
|---|---|---|
| 入口 / 配置 | `index.js` · `src/config.js` | `apply()` 解 volatile、建 transport、驱动 turn；schemastery `Config` 全中文说明 |
| 连接层 | `src/transport/snowluma.js` | WS 收 / HTTP 发 / 健康轮询 / 指数退避重连 |
| 判定层 | `src/wake.js` · `src/accounts.js` · `src/repeat.js` | 唤醒短路序 / 账号路由与白名单 / 复读机会 |
| 消息层 | `src/hidden.js` · `src/output.js` | 构造可见层文本；清洗 + 分条 + 兜底 |
| 人设层 | `src/persona.js` | `systemPrompt.section({complete:true})` 注入 QQ 人设 |
| 压缩 | `src/compact.js` | `readUsage` / `collectHiddenNodes` / `maybeCompact` |
| 账号面 | `src/preset.js` · `src/secrets.js` | 每账号 preset 注册 + 回读自检；`*TokenRef` → `ctx.credentials` |
| 运维面 | `src/faults.js` · `src/title.js` · `src/workspace.js` | 故障分级 / `群名（群号）` / `QQ:昵称（QQ号）` + `attachSession` |
| HTTP 面 | `src/web-routes.js` · `src/server.js` | 挂 DSH webServer 两条只读路由；可选独立服务（默认关） |

## 机制详情

### 机制 1：LLM 视角的历史结构

**硬约束（探针实测 2026-11-23）**：`assistant/message` 不能用 `surfaceOp: replace` ——
类型里 `sourceEventSeqs` 是 `never`，而 replace 强制要求它。

| role | append | replace（单/范围） | 说明 |
|---|---|---|---|
| `assistant` | ✅ | ❌ / ❌ | `embeds its source stream and cannot carry sourceEventSeqs` |
| `user` | ✅ | ✅ / ✅ | **采用**（可压缩） |
| `developer` | ✅ | ✅ / ✅ | 语义偏系统指令 |
| `system` | ✅ | ⚠️ / ❌ | node 0 是 system prompt |

**两层分工（2026-11-24 定稿）**：

```
[system]     QQ 人设（systemPrompt.section，complete=true，见机制 7）
[user]       张三(123): 前面的话
             李四(456): 又一条
                                 ← 空行分隔
             王五(789)：本次触发句
[assistant]  回复
```

两个刻意的设计，都是实测后改的：
- **可见层 = 纯聊天记录，不塞提示词**：早期把 `（私聊消息。直接说话。）` 放进 user 层，
  UI 原样显示成气泡，污染了人眼看到的记录。提示词职责移入 system prompt。
- **触发句用空行分隔而非加粗**：DSH 的 user message **不渲染 Markdown**，`**加粗**` 会显示成字面星号。

**隐藏层**：`append(空 content)` → `replace(成记录)`，依据 `dsh-session/surface.ts`：
*"replacement copies stay model-only"* ⇒ UI 保留空版，模型看到记录。
**首轮禁止注入**：`system/message` 必须第一个 surface 事件，否则 session 变 corrupt。

### 机制 2：零工具与回合驱动

```
LLM 输出 → 轮询 session.deriveMessages() → 末条是 assistant → 读文本 → 包装 → SnowLuma 发送
```

**收敛判定必须是「末条 = assistant」**（2026-11-24 修的 bug）：

```js
// ❌ 错：历史出现过 assistant 就判定完成 ⇒ 读到上一轮回复，QQ 与 DSH 差一轮
const hasAssistant = msgs.some((m) => m?.role === 'assistant');
// ✅ 对：本轮 assistant 必须已落地
const replied = msgs[msgs.length - 1]?.role === 'assistant';
```

**双保险**：`readLastAssistant()` 里若末条不是 assistant，返回空串并**放弃发送**（宁可不发，也不发旧的）。

### 机制 3：唤醒判定（纯代码）

短路序见 [requirements.md REQ-3](./requirements.md#req-3-纯代码唤醒判定)。
关键设计：**唤醒 = 必说**，不提供「醒了不说话」配置项；LLM 输出空则走兜底话术。

### 机制 4：上下文压缩
```
用量 = 最近一次 assistant/message 的 (inputTokens + cacheReadTokens)
用量 > contextWindow × 0.75  →  压到 contextWindow × 0.3
```

**为什么 30% 而非 50%**：压缩要重建历史（一次全量 cacheMiss + 摘要成本），压一次就得管很久才划算；
压到 50% 意味着刚压完不久又要压，**频繁压缩比不压更贵**。
**为什么用百分比**：1M 窗口 × 0.75 = 750,000 永不触发；8k 窗口 × 0.75 = 6,144 很容易爆。
写死「50 条」在小模型上来不及，在大模型上白压。
**不能范围 replace**：范围会跨过 `assistant` 节点，而 `assistant` 不可替换。只能单节点逐个压。
**防重复压**：同一 `usage` 值只压一次（`lastCompactedUsage`）——压缩后 surface 变了但 usage
要下一轮才变，否则会把摘要再压一遍。

### 机制 5：表情系统（P1，未实现）

完整设计在 [005-sticker-init-classify](../005-sticker-init-classify/README.md)。三条硬约束先记住：
以 `note`（场景描述）而非情绪类别为主索引；判定看**最近 3~5 条消息**的窗口；
表情数据**绝不进常驻提示词**（只在选中那一刻出现在 user 消息里，≤60 字符）。

### 机制 6：多账号

```
key = <QQ>:<group|private>:<目标>     sid = <prefix><QQ>-<g|p>-<目标>
```

不同账号的同群 → 不同 key、不同 sid、不同 Workspace，天然隔离。

**工具两级控制**：

| 层级 | 控制什么 | 机制 | 生效时机 |
|---|---|---|---|
| 账号级 | **加载**哪些 MCP | preset 的 plugins 行（= `account.plugins`） | session 创建时绑定，之后固定 |
| 会话级 | **可见**哪些 MCP | `agent.ctx.tools.restrict` | 随时改，立即生效 |

**每账号动态 preset（Task 4.4）**：`ctx.inject(['agentPresets'], cb)` 里注册 `qq-bridge-<QQ>`，
建 agent 时 `meta.agentPreset` 指向它。**人设不在 preset 里**（见机制 7）。
注册后**必须回读 `list()` 自检**（2026-11-24 教训：引用了不存在的包，注册"成功"但模型用默认人设）；
回读发现 `broken` 就上报 `preset` 故障。账号没有额外插件行时**不注册 preset**。
**已有 session 保持原 preset** —— DSH 契约：`select()` 只在首轮前有效。

**零工具必须靠 `restrict` 而非 preset** —— `assemble()` 会把全局与 scoped 工具合并，
preset 挡不住（实测全局 212 个、旧版 QQ 会话可见 205 个）。

**凭证（Task 4.5）**：配置只放变量名 `httpTokenRef` / `wsTokenRef`，真值走
`ctx.credentials.resolve(ref)`（provider 存储 → 环境变量/.env 回落）。解析函数
**每次操作重新调用、不缓存**（改凭证不必重启）；服务未就绪取到空串属正常，不当「没配」报警。
`/qq-bridge/status` 只暴露 `tokenMode`，**绝不含真值**。

### 机制 8：复读

**分工**：代码掷骰子决定「给不给这次机会」，模型判断「这条是不是真的逆天」。
**为什么不让代码直接复读**（那样 0 token、0 延迟）：「过于逆天」是内容判断，概率替代不了。

```
唤醒通过 → repeat.enabled？→ 触发句可复读？(非纯媒体 / ≥2字 / ≤60字 / 非自己发)
          → 掷 repeat.rate 骰子 → 命中：把提示塞给模型（隐藏层优先）→ 没中：正常接话
```

**提示文案**（`buildRepeatHint`）—— **改了三版**：

| 版本 | 写法 | 结果 |
|---|---|---|
| v1 | 「**想**复读就原样照抄…**不想**复读就正常接话」 | ❌ 给了现成台阶，实测**从不复读** |
| v2 | `【复读轮】…你就是复读机…太逆天…也不要反问` | ✅ 一次通过，但措辞太冲（测试期用） |
| **v3** | v1 的礼貌 + v2 的硬约束 | 当前使用 |

v3 只保留**起作用的那三个不变量**（去掉戏剧化措辞不影响效果）：

```
【复读】这一轮把 主人 刚说的那句原样发出去。
不加引号、不加解释、不改字，也不要补别的话。
这梁男是被啥刺激到了
```

1. **不留退路**（不出现「不想复读就…」这类台阶）
2. **明确禁止**加引号/解释/改字
3. **目标原文放最后一行**（就近原则：续写时最近的内容影响最大）

一句话：**「给模型一个台阶，它就会走下去。」**

**注入位置**：优先隐藏层（UI 看不到）；首轮无 `system` 头时不能注入隐藏层
（会把 session 搞 corrupt），只能并进可见文本。**只复读触发句**，绝不复读自己。

### 机制 9：引用回复（什么时候才引用）

**判断依据是「唤醒原因」，不是「有没有 messageId」**：

| 唤醒原因 | 场景 | 引用？ |
|---|---|---|
| `atMention` | 被 @ / 引用它，**明确在跟它说话** | ✅ 引用 |
| `probability` | 随机插话聊大家在聊的 | ❌ 不引用 |
| `keyword:*` | 关键词命中，参与话题 | ❌ 不引用 |
| `private` | 私聊 | ❌ 不引用 |
| 任何原因但判定为复读 | 跟风复读 | ❌ 不引用 |

**为什么这么分**：引用框的语义是「我在回这条」。被点名叫到时它是澄清；主动插话时它是噪音
—— 群里正聊得热闹，突然一个引用框插进来，像在打断别人。

配置 `send.quoteMode` 三档：`mention`（默认，只有被叫才引用）/ `always` / `never`。
`src/quote.js` 的 `shouldQuoteReply()` 是纯函数，`DIRECT_ADDRESS_REASONS` 是「算对着它说」
的白名单 —— 以后加名字唤醒 / 拍一拍时，要在那里显式决定算不算。

**⛔ 绝不复读自己（代码兜底）**：模型能看见自己前几轮的回复，有可能把自己的话又念一遍
—— 那不是跟风，是卡带。所以出稿后多一道检查：

```js
const ownBefore = ownTextsFrom(session.deriveMessages());   // ⚠️ 必须在 runTurn 之前拍快照
...
if (looksLikeSelfRepeat(parts.join(''), ownBefore)) {
  log('⛔ 复读了自己，本条直接丢弃');
  return;   // 不发
}
```

**为什么快照必须拍在 `runTurn` 之前**：turn 结束后 `deriveMessages()` 的最后一条
`assistant` 就是本轮回复本身，那时再取会「永远等于自己」，把正常回复全干掉。

**这是「唤醒即必说」的唯一例外**：复读自己时宁可不发，也不当卡带。

### 机制 7：人设注入 / 配置页 / 状态路由

**人设注入（2026-11-24 重做，两次死路换来的）**：

| 尝试 | 结果 |
|---|---|
| `@deepseek-ai/dsh-persona` | ❌ **这个包不存在**，preset 静默激活失败，模型用回编程助手人设 |
| preset 里塞 `dsh-system-prompt` | ❌ 服务冲突：`service "systemPrompt" has been registered` |
| **`systemPrompt.section({ complete: true })`** | ✅ 按 agent scope shadow 全局，正解 |

在 `agent/created` 里对 **`agent.ctx`** 调（插件 ctx 会 shadow 到全局）：

```js
agent.ctx.systemPrompt.section({ name: 'qq-persona', order: 1000, text, complete: true })
agent.ctx.systemPrompt.suppressRuntimeContext()
```

`complete: true` 让这段成为**唯一** prompt section（依据 `assemble()`：
"an effective complete section is restored afterwards as the sole prompt section"）。

**配置与状态**：

- `Config` 用 schemastery，带 `.extra('volatile', true)` 的字段热更新
- **volatile 字段必须 `unwrap()`**：实际到达的是 `{get(), [Symbol.volatile.write]}` 引用对象，且不能嵌套
- 状态路由用 `ctx.inject(['webServer'], cb)` 延迟注册（`apply()` 时取不到）

### 机制 10：三层判定（省掉不必要的完整 turn）

```
唤醒通过
  ↓
① 群里已经在复读？（纯规则，0 成本）
   最近几条出现 ≥2 次同一句（自己说的不计数）→ 代码直接跟读 → 完
  ↓ 没命中
② 快问快答（maxTokens=1、temperature=0、stop=\n）
   输入只有最近 6 条纯文本，输出一个字符：R=复读 / 0=正常回 / 数字=表情分类
   → 复读：代码直接发；表情：取分类（发图是 P1）；其余落到 ③
  ↓
③ 完整回复（原有 turn）
```

**前两层命中时完全不创建 agent、不写 session** —— 这是「快」的来源，不是靠缩短 prompt。

**表情分类只能来自该账号实际有的图**（`src/stickers.js` 的 `stickerCategoriesFor`）：
分类下没图就不出现在选项里，库为空时提示词里根本没有表情选项、也永远判不出 sticker。
写死预设分类会导致「选到一个空分类然后什么都不发」。

**「绝不卡住」是硬要求**：快问快答**双保险**——既 `abort()`，又跟一个超时 Promise 赛跑。
只靠 `signal` 不够（实测有不理会的流）。超时/出错一律 `null`，落回完整回复。

## Data Models

### 配置契约（真实 schema 见 `src/config.js`，此处只列形状）

```
accounts[]:  { qq, nickname, wsUrl, httpUrl, httpTokenRef, wsTokenRef,
               httpToken, wsToken, groups[], personPrefix, plugins[] }
wake / repeat: { atMention, keywords[], probability, cooldownMs } / { enabled, rate }
send:        { burstMax, minGapMs, maxChars, fallback }
context:     { thresholdRatio: 0.75, targetRatio: 0.3, thresholdTokensOverride }
tools / llm: { enabled, allow[] } / { provider, model, reasoningEffort, agentPreset, personaPrefix }
emergency / server: { contactQQ, cooldownMs } / { enabled, listen, port, accessToken, cookieDays }
runtime:     { groupAllow[], ownerQQ, dryRun, sessionPrefix, workspaceRoot }
```

**与旧草案的差异**：旧稿是 `*TokenRef` + `homeDir` **自动扫目录**发现 token，实测易静默失败
→ 改成显式 `wsToken`。现在 `*TokenRef` 又回来了但语义不同：它是 **CredentialRef 变量名**
（走 `ctx.credentials`），不是扫目录；明文保留作兼容兜底。

### SnowLuma 配置（外部，两个不同 token）

```jsonc
{ "networks": { "httpServers": [{ "accessToken": "<64 字符，发消息>" }],
                "wsServers":   [{ "accessToken": "<43 字符，收 WS 握手>" }] } }
```

### 插件持久化（P1 起，`qq-bridge.sqlite`）

```sql
sticker(id PK, res_id, url, md5, remark, note, tags JSON, use_count, last_used_at)
sticker_vec(id INTEGER PK, embedding BLOB)   -- note 的向量，sqlite-vec 虚表
session_config(session_id PK, json)          -- 三层覆盖的会话级配置
cursor(session_id PK, last_seq)              -- 增量消息游标
```

内存态（**刻意不落盘**，重启即失忆）：`state: Map<key, {lastSpokeAt, busy, lastCompactedUsage}>`、
`pendingMessages`、`workspaces`、`registeredPresets`。

## API Design

不对外暴露业务 API。只挂两条**只读**路由到 DSH 的 webServer（鉴权由 DSH 负责）：

| Method | Path | Description | Auth |
|--------|------|-------------|------|
| GET | `/qq-bridge/health` | 健康快照（每组件状态 + 最近 10 条故障） | DSH token |
| GET | `/qq-bridge/status` | 每账号连接状态 + 群名单 + 会话数 | DSH token |

响应示例（`/qq-bridge/status`）：

```json
{ "ok": true,
  "accounts": [{ "qq": "2751722562", "connected": true, "groups": ["914841492"],
                 "tokenMode": "credentials", "preset": "qq-bridge-2751722562" }],
  "dryRun": false, "sessions": 0 }
```

**可选**独立服务（`server.enabled=true` 时）：`/`（HTML 状态页）· `/health` · `/status`，
带 `?token=` → 303 + cookie 换密。完整契约见 `docs/api-contracts/qq-bridge-status.md`。

## Security Considerations

- **凭证**：配置只放 `*TokenRef` 变量名，真值走 `ctx.credentials`（明文仅作兼容兜底）
- **token 比较用 `crypto.timingSafeEqual`**（恒定时间，防时序侧信道）；配了 token 就全量校验
- **白名单安全默认**：`groupAllow` 为空 ⇒ 一个群都不接管；私聊只认 `ownerQQ`
- **错误不当众出丑**：所有异常只进日志与 `/qq-bridge/health`，绝不发进 QQ 群
- **HTML 转义**：独立服务状态页对故障详情做 `&<>"` 转义（防 XSS）

## Error Handling

| 类别 | 行为 | 通知联络人 | QQ 群里可见 |
|---|---|---|---|
| SnowLuma 断开 / `good=false` | 指数退避重连；`good=false` 每 60s 上报并提示重启 QQ 再重启 SnowLuma | ❌ | ❌ |
| LLM 调用失败 | 记日志；能发出回复即视为恢复 | ✅ | ❌ |
| 记忆服务挂 / Embedding 不可用 | 静默降级：当没记忆 / 退回 2-gram 倒排 | ❌ | ❌ |
| 数据库坏 | 上报 Agent 内错误 | ✅ | ❌ |
| 端口被占用 / session 损坏 | 端口降级继续；损坏 session 移出 `sessions/` 到 `tmp/`，避免整个 workspace 失效 | ✅ | ❌ |
| 凭证服务未就绪 | 取不到 token → 空串，等重连重试（不报警） | ❌ | ❌ |

**通知只在「ok→down」边沿触发**（不重复轰炸）；**恢复通知不节流**。

## Testing Strategy

三层，用 `node:test` 风格自研 runner（`npm test`，当前 **295 用例 / 18 文件**）：

- **Unit**：`wake` / `accounts` / `preset` / `persona` / `secrets` / `repeat` / `output` /
  `hidden`+`visible` / `compact` / `faults` / `title` / `workspace` / `turn` / `transport-health`
- **Integration**：`server`（真监听端口测鉴权与路由）/ `web-routes`（mock webServer）
- **E2E**：`e2e/smoke.spec.ts` 经 `harness/verify-e2e.sh` 跑（Playwright + 系统 Chrome）

**两类测试是重点**：`turn.test.mjs` 锁死「末条必须是 assistant」（该 bug 表现为「QQ 与 DSH 差一轮」，
纯人工测很难复现）；`plugin-boot.test.mjs` 锁死装配路径（`account is not defined` 那种
「单元测试全绿但一收消息就炸」的错，只有它抓得住）。

## Decisions & Trade-offs

| Decision | Rationale | Trade-off |
|---|---|---|
| 插件内嵌而非外部进程 | 消除 4 层认证/端口/令牌开销 | 与 DSH 同生共死 |
| 零工具 + `restrict` | 前缀稳定 → 缓存命中 → 延迟 1s 级 | 模型无法主动查资料/读图 |
| 人设走 `systemPrompt.section`；触发句用空行 | preset 里塞 system-prompt 会服务冲突 | 改人设需重建会话；空行视觉弱于加粗 |
| 压缩阈值用窗口百分比 | 一套逻辑适配 8k~1M 全档位 | 需拿到 `contextWindow`，拿不到就不压 |
| `homeDir` 自动发现 → 显式 `wsToken` | 自动发现填错目录就静默失败 | 用户要去找两个 token |
| 复读：代码给机会、模型判断 | 「逆天」是内容判断，概率替代不了 | 仍要付一次 LLM 调用（做不到 0 token） |
| 任何标点都是有效回复 | 人设允许「回个 ？」，句号也是情绪 | 代码不能替人判断「这不叫说话」 |

### 已否决方案

| 方案 | 否决原因 |
|---|---|
| 继续外部进程 + HTTP | 认证/端口/令牌开销无法消除 |
| 用 assistant 承载上下文 + replace 裁剪 | 平台硬约束：assistant 不能 replace |
| preset 里塞 `dsh-persona` / `dsh-system-prompt` | 前者包不存在；后者服务冲突（实测） |
| 代码直接复读（0 token） | 判断不了「逆天」，会变成无脑复读机 |
| 明文 token 写进 profile | 备份/分享即泄漏；改凭证要重启 |

## 实测底座与风险

已搬到 [docs/architecture.md](../../docs/architecture.md) —— 那些是**项目级事实**（架构 / 实测 / 风险），
按 docs 分层原则该住在 SSoT 里，不该跟着某个 spec 一起变老。
