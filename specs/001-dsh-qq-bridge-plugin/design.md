# Design: dsh-qq-bridge 进程内 QQ 桥接插件

> Related: [requirements.md](./requirements.md)

## Context

旧 `qq-bridge` 是**外部进程**：`QQ ◄─WS─► SnowLuma ◄─WS+HTTP─► bridge.js ◄─HTTP/Cookie─► DSH`。
四层连接、131 个 HTTP 端点、33 个 MCP 工具、HTTP + Cookie 双认证。实测每轮 9.6 步、14 秒。

本插件改为 **DSH 进程内 Host 插件**，直接持有 `ctx.sessions` / `ctx.agents` / `ctx.agentPresets` /
`ctx.settings` / `ctx.webServer`，消除认证、Cookie 铸造、端口发现、令牌传递四层开销。

## Goals / Non-Goals

**Goals:** 单轮 1 次 LLM 调用 0 个工具 · 上下文按窗口百分比自动压缩 · 表情库不占常驻提示词 ·
多账号 + 工作区隔离 + 每账号工具集 · 配置与健康状态全在 DSH 界面内
**Non-Goals:** 黑话学习 / 联网搜索注入 / 语音发送 · 迁移旧 `state/*.json` · 修改 DSH 核心 · 自建对外 HTTP 网关

## Architecture

### System Context

```
   QQ ◄──WS──► SnowLuma ──WS(3001)──►  ┌──────────────────────────────┐
                  │  └──HTTP(3000)──►   │  dsh-qq-bridge（进程内）      │
        ┌─────────┴─────────┐           │  决策层（纯代码）             │
        │ 双 token（必读）    │           │   唤醒判定 / 压缩 / 分条      │
        │ httpToken: 发消息   │           │         │                    │
        │ wsToken:   收消息   │           │         ▼                    │
        └───────────────────┘           │  ctx.sessions.append()       │
   ┌──────────────┐                     │  ctx.agents.create/resume()  │
   │ bge-m3 可选   │◄──(可选 embedding)──│  ctx.agentPresets/credentials│
   │ 1024 维       │                     │  ctx.webServer（状态路由）    │
   └──────────────┘                     └──────────────────────────────┘
```

### Component Design

| 模块 | 文件 | 职责 |
|---|---|---|
| 入口 / 配置 | `index.js` · `src/config.js` | `apply()` 解 volatile、建 transport、驱动 turn；schemastery `Config` 全中文说明 |
| 连接层 | `src/transport/snowluma.js` | WS 收 / HTTP 发 / 健康轮询 / 指数退避重连 |
| 判定层 | `src/wake.js` · `src/accounts.js` | `evaluateWake()` 短路序；`sessionKeyOf` / `encodeSessionId` / `isAllowedFor` |
| 消息层 | `src/hidden.js` | `buildVisibleMessage()`（私聊原文 / 群聊增量+空行） |
| 压缩 | `src/compact.js` | `readUsage` / `collectHiddenNodes` / `maybeCompact` |
| 账号面 | `src/preset.js` · `src/secrets.js` | 每账号 preset 注册；`*TokenRef` → `ctx.credentials` 解析 |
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
[system]     preset persona（含 QQ 群聊人设）
[user]       张三(123): 前面的话
             李四(456): 又一条
                                 ← 空行分隔
             王五(789)：本次触发句
[assistant]  回复
```

**两个刻意的设计，都是实测后改的**：
- **可见层 = 纯聊天记录，不塞提示词**：早期把 `（私聊消息。直接说话。）` 放进 user 层，
  UI 原样显示成气泡，污染了人眼看到的记录。提示词职责移入 preset 的 `persona.prefix`。
- **触发句用空行分隔而非加粗**：DSH 的 user message **不渲染 Markdown**，`**加粗**` 会显示成字面星号。

**隐藏层（可选，用于压缩）**：`append(空 content)` → `replace(成记录)`，依据
`dsh-session/surface.ts`：*"replacement copies stay model-only"* ⇒ UI 保留空版，模型看到记录。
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

以 `note`（场景描述）为主索引，`tags[]` 由**本地词典规则**从备注推断（不调 LLM）。
判定看**最近 3~5 条消息**的窗口而非单条，因为「这波可以啊」单独判不出该用哪张。
**实测依据**：16 张真实表情里「装傻/装死」占 6 张（37.5%），七类情绪（典孝急乐绷麻草）没有它。
硬约束：表情数据**绝不进常驻提示词**，只在选中那一刻出现在 user 消息里（≤60 字符）。

### 机制 6：多账号

```
key  = <QQ>:<group|private>:<目标>
sid  = <prefix><QQ>-<g|p>-<目标>
```

不同账号的同群 → 不同 key、不同 sid、不同 Workspace，天然隔离。

**工具两级控制**：

| 层级 | 控制什么 | 机制 | 生效时机 |
|---|---|---|---|
| 账号级 | **加载**哪些 MCP | preset 的 plugins 行 | session 创建时绑定，之后固定 |
| 会话级 | **可见**哪些 MCP | `agent.ctx.tools.restrict` | 随时改，立即生效 |

**每账号动态 preset（Task 4.4）**：在 `ctx.inject(['agentPresets'], cb)` 里为每账号注册
`qq-bridge-<QQ>`，plugins = persona + `account.plugins`；建 agent 时 `meta.agentPreset` 指向它。
`config.llm.agentPreset` 显式指定时跳过注册；注册失败只记日志、回退默认人设。
**已存在的 session 保持原 preset** —— DSH 契约：`select()` 只在首轮前有效。

**零工具必须靠 `restrict` 而非 preset** —— `assemble()` 会把全局与 scoped 工具合并，
preset 挡不住（实测全局 212 个、旧版 QQ 会话可见 205 个）。

**凭证（Task 4.5）**：配置只放变量名 `httpTokenRef` / `wsTokenRef`，真值走
`ctx.credentials.resolve(ref)`（provider 存储 → 环境变量/.env 回落）。
解析函数**每次操作重新调用、不缓存**（DSH 契约：改凭证不必重启）；服务未就绪取到空串属正常，
不能当「没配」报警。`/qq-bridge/status` 只暴露 `tokenMode`，**绝不含真值**。

### 机制 7：配置页与状态路由

- `Config` 用 schemastery，带 `.extra('volatile', true)` 的字段热更新
- **volatile 字段必须 `unwrap()`**：实际到达的是 `{get(), [Symbol.volatile.write]}` 引用对象，且不能嵌套
- 状态路由用 `ctx.inject(['webServer'], cb)` 延迟注册（`apply()` 时取不到）

## Data Models

### 配置契约（真实 schema 见 `src/config.js`，此处只列形状）

```
accounts[]: { qq, nickname, wsUrl, httpUrl, httpTokenRef, wsTokenRef,
              httpToken, wsToken, groups[], personPrefix, plugins[] }
wake:       { atMention, keyword, keywords[], keywordProbability, probability, cooldownMs }
context:    { thresholdRatio: 0.75, targetRatio: 0.3, thresholdTokensOverride }
send:       { burstMax, minGapMs }
tools:      { enabled, allow[] }
llm:        { provider, model, reasoningEffort, agentPreset, personaPrefix }
emergency:  { contactQQ, cooldownMs }
server:     { enabled, listen, port, accessToken, cookieDays }   // 默认 enabled=false
runtime:    { groupAllow[], ownerQQ, dryRun, sessionPrefix, workspaceRoot }
```

**与旧草案的差异**（重组时如实记录）：旧稿是 `*TokenRef` + `homeDir` **自动扫目录**发现 token，
实测易静默失败 → 改成显式 `wsToken`。现在 `*TokenRef` 又回来了，但语义不同：
它是 **CredentialRef 变量名**（走 `ctx.credentials`），不是扫目录；明文保留作兼容兜底。

### SnowLuma 配置（外部，需读取两次 token）

```jsonc
{ "networks": {
    "httpServers": [{ "accessToken": "<64 字符，发消息>" }],
    "wsServers":   [{ "accessToken": "<43 字符，收 WS 握手>" }] } }
```

### 插件持久化（P1 起，`qq-bridge.sqlite`）

```sql
sticker(id PK, res_id, url, md5, remark, note, tags JSON, use_count, last_used_at)
sticker_vec(id INTEGER PK, embedding BLOB)   -- note 的向量，sqlite-vec 虚表
session_config(session_id PK, json)          -- 三层覆盖的会话级配置
cursor(session_id PK, last_seq)              -- 增量消息游标
```

内存态（不落盘，重启即失忆）：`state: Map<key, {lastSpokeAt, busy, lastCompactedUsage}>`、
`pendingMessages: Map<key, {list, shown}>`、`workspaces: Map<qq, ws>`。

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

三层，用 `node:test` 风格自研 runner（`npm test`）：

- **Unit（主体，171 用例 / 14 文件）**：`wake` / `accounts` / `preset` / `secrets` / `hidden`+`visible` /
  `compact` / `faults` / `title` / `workspace` / `turn` / `transport-health` / `server` / `web-routes`
- **Integration**：实际起 HTTP 服务测鉴权与路由（`test/server.test.mjs` 真监听端口）
- **E2E**：`e2e/smoke.spec.ts` 经 `harness/verify-e2e.sh` 跑（Playwright + 系统 Chrome）

**时序类测试是重点**：`turn.test.mjs` 锁死「末条必须是 assistant」，
因为该 bug 表现为「QQ 与 DSH 差一轮」，纯人工测很难稳定复现。

## Decisions & Trade-offs

| Decision | Rationale | Trade-off |
|---|---|---|
| 插件内嵌而非外部进程 | 消除 4 层认证/端口/令牌开销 | 与 DSH 同生共死，DSH 挂了桥接也挂 |
| 零工具 + `restrict` | 前缀稳定 → 缓存命中 → 延迟 1s 级 | 模型无法主动查资料/读图 |
| 提示词移入 preset；触发句用空行 | user 层会显示在 UI 且不渲染 Markdown | 改人设需重启；空行视觉区分度弱于加粗 |
| 压缩阈值用窗口百分比 | 一套逻辑适配 8k~1M 全档位 | 需先拿到 `contextWindow`，拿不到就不压 |
| `homeDir` 自动发现 → 显式 `wsToken` | 自动发现填错目录就静默失败，极难排查 | 用户要去找两个 token |
| **状态挂 DSH webServer；独立服务默认关** | DSH 已鉴权；少一个端口、少一份密钥 | 与 DSH 同生命周期；独立服务仍需维护 |

### 已否决方案

| 方案 | 否决原因 |
|---|---|
| 继续外部进程 + HTTP | 认证/端口/令牌开销无法消除 |
| 用 assistant 承载上下文 + replace 裁剪 | 平台硬约束：assistant 不能 replace |
| 用 developer role 承载上下文 | 语义偏系统指令，模型会当成约束而非记忆 |
| 学 gateway 自建 port + accessToken | 学错对象：gateway 把 DSH **从外面**反代出去，我们在里面 |
| 明文 token 直接写进 profile | 备份/分享配置即泄漏；改凭证要重启 |

## 已实测技术底座（2026-11-23 ~ 11-24）

| 项 | 结果 |
|---|---|
| `node:sqlite` + `sqlite-vec` 0.1.9 | ✅ `loadExtension`（需 `{allowExtension:true}`）；`vec0.dll` KNN 可用 |
| bge-m3 / FTS5 | bge-m3 1024 维 ✅；FTS5 `unicode61` ✅、`trigram` ❌ 未编译 |
| append-origin 与 replace 副本分离 | ✅ `replacement copies stay model-only` |
| `ctx.tools.execute()` 跑 MCP | ✅ 不写 Session 事件；错误在结果里不抛异常 |
| `agentPresets.select` / `register` | ✅ 前者仅「首轮前」可换；后者可运行时注册并返回 disposer |
| `tools.restrict` | ✅ **必须 `agent.ctx`**；`allow:[]` 合法扣到 0 工具 |
| `credentials.resolve(ref)` | ✅ CredentialRef 回落环境变量；**不跨操作缓存** |
| `requestContext().contextWindow` / 延迟 | ✅ 实测 1,000,000；上下文涨 6.8 倍延迟仍 464~945ms |
| `ctx.inject([...], cb)` | ✅ 绕过 apply 期未就绪（已踩 3 次：sessionTitle / webServer / agentPresets+credentials） |

## 关键风险

| 项 | 影响 | 缓解 |
|---|---|---|
| 注入内容带跑模型风格 | 群里出戏（实测：塞 5 段网文后回复从 17 字变 284 字） | 提示词加框定；限制注入内容的风格强度 |
| assistant 回复不可删除会累积 | 数百轮后膨胀 | 靠机制 4 压缩；`/fork` 重建兜底 |
| 动态 preset 热重载抖动 / WS 泄漏 | 闪断 / 重复收消息 | 账号变更整批重建；`ctx.effect` 严格清理 |
| SnowLuma 已 EOL 删库 | 上游永久失修 | 保持 transport 薄接口（006），可换官方 QQ Bot |
| 已有 session 不跟随新 preset | 改人设后旧会话不变 | 属 DSH 契约；需要生效就重建会话 |
