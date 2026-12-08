# 排障手册

> 按「现象 → 怎么确认 → 怎么办」写。每一条都是真发生过的，不是假想。

---

## 现象：在群里 @ 了它，但一句话都不回，日志只有「本轮失败」

### 第一步：确认是不是被白名单挡了

```powershell
Select-String -Path logs\qqtest-*.log -Pattern "不在群白名单" | Select-Object -Last 5
```

如果有 `不在群白名单，忽略（这个账号的群白名单：[...]）`，就是群号没配进去。

**注意**：配置文件改完**必须重启实例**才生效（白名单是启动时读的）。
判断方法：对比文件修改时间和进程启动时间 ——

```powershell
(Get-Item "$env:USERPROFILE\.dsh\profiles\qqtest\cordis.patch.yml").LastWriteTime
(Get-Process -Id (Get-NetTCPConnection -LocalPort 3080 -State Listen).OwningProcess).StartTime
```

**2026-12-08 真事**：配置 14:25 保存，实例 14:18 启动 —— 改了白名单但没重启，
表现为「明明配了却不理人」。

### 第二步：确认是不是 `dryRun`

```powershell
(Invoke-WebRequest "http://127.0.0.1:3080/qq-bridge/status" -UseBasicParsing).Content
```

看 `dryRun`。为 `true` 时**物理发不出去**（传输层 `_call` 只放行只读动作），
日志里会出现 `[dryRun] ⛔ 已拦截 OneBot 动作 send_group_msg`。

### 第三步：确认是不是**会话被占用**

日志里出现：

```
session "qqtest-…" is already owned by an active write handle
```

**原因**：DSH 的 session 是**单写者**的。下面任意一种情况都会占住写句柄，
导致桥接既 `create` 不出 agent、`resume` 也拿不到，于是这一轮直接失败：

| 谁占着 | 什么时候会这样 |
|---|---|
| **DSH GUI 里开着那个会话** | 你在网页上点进了那个群的会话（配置页也算） |
| **E2E 测试的浏览器** | `openFirstQqSession()` 会点进 QQ 会话并留在那儿 —— 测试跑到一半、群里来消息，就会撞上 |
| 上一个实例没退干净 | 被 `Stop-Process` 强杀、但句柄还没释放 |

**怎么办**：把 GUI 切到**别的**会话（或关掉那个标签），再在群里 @ 它。

**2026-12-08 真事**：主人正在网页上给「大肥鱼乐园」配开关，同时在 QQ 里 @ 了它 ——
日志只有一句含糊的「本轮失败」，聊天里一片安静。
现在这条错误会明确写成中文（`index.js` 里 `session-busy` 那段）：

```
⛔ session「…」正被另一个写者占用 —— 通常是 DSH GUI 里开着这个会话（单写者，GUI 打开即持锁）。
   先切到别的会话或关掉那个标签，再在群里 @ 它。
```

> ⚠️ **跑 E2E 时也要留意**：`openFirstQqSession()` 会占用一个真实会话。
> 测试期间群里来消息，那一轮会失败（不影响测试本身，但会污染日志）。
> 跑之前最好确认不是在测「真实群消息」的场景。

### 第四步：确认是不是没被唤醒

```powershell
Select-String -Path logs\qqtest-*.log -Pattern "唤醒原因|未触发唤醒" | Select-Object -Last 5
```

- `未触发唤醒（模式 active，概率 0.42，冷却 0ms）` → 消息进来了，但没达到唤醒条件
  （概率没中 / 在冷却 / 不在关键词里）。这**不是 bug**，是设计。
- 什么都没有 → 消息根本没进桥接（检查 SnowLuma 是否在线、QQ 是否登录）。

---

## 现象：日志说「没有可用 preset」，是不是坏了

不是。这是**设计如此**。

`src/preset.js` 只给「配了额外插件行」的账号注册动态 preset；
没配的账号跳过注册，人设改由 `src/persona.js` 通过 `systemPrompt.section()`
（`complete: true`，独占）注入。

所以日志里出现下面两句都是正常的：

```
[preset] 账号 2751722562 没有额外插件行，跳过注册
[2751722562:group:…] ⚠️ 没有可用 preset，将用 DSH 默认人设
```

**判断真的出问题**：看它说话的语气。如果开始有「我是 AI 助手 / 需要我帮你做什么」
这种客服腔，那才是人设没注入 —— 那是另一条排障路径（检查 `persona.js` 是否报错）。

---

## 现象：日志说 `[dryRun] ⛔ 已拦截 OneBot 动作 …`

**这是正常的**，说明演练闸门在工作（`src/transport/snowluma.js` 的 `READ_ONLY_ACTIONS`）。

要真的发出去，把账号的 `dryRun` 关掉并重启。

> 2026-12-01 的教训：那时 `dryRun` 是「每个发送出口自己判」，漏了一个出口 ⇒
> 演练模式下真的往群里发了消息。现在闸门在 `_call` 上，按**只读白名单默认拒绝**，
> 任何新出口都漏不出去。

---

## 现象：记忆查不出来（日志「没有可用的记忆类 MCP 工具」）

工具名是在 `agent/created` 那一刻才能看到的（插件自己的 `ctx.tools` 看不到 MCP 工具，
只有 `agent.ctx` 能）。所以：

- **该会话还没建过 agent** ⇒ 工具名是空的 ⇒ 查不了
- 解决办法：在群里让它说一次话（任何能唤醒它的消息），agent 建出来之后就能查了

临时验证用（不需要 agent）：

```powershell
# 直接探一次，看 MCP 通不通
$b = @{ op='probe'; sessionId='qqtest-2751722562-g-914841492'; query='测试' } | ConvertTo-Json
(Invoke-WebRequest "http://127.0.0.1:3080/qq-bridge/recall" -Method POST -Body $b -ContentType "application/json").Content
```

---

## 现象：表情一张都不发

按顺序查：

1. `sticker.enabled`（全局）或本群 `stickerEnabled`（会话级）是不是关着
2. 表情库是不是空的（`POST /qq-bridge/sticker {op:'status'}`）
3. `sticker.rate` 是概率 —— 0.05 就是 5%，本来就不常发
4. 有没有过冷却（`sticker.cooldownMs`）

日志里会写原因，比如 `[sticker] 选中了（…）但不发：cooldown`。
