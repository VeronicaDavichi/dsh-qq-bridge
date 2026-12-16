# 🐟 dsh-qq-bridge

> 把 QQ 群聊接进 DeepSeek Harness，让 LLM 只负责「说话」，其余调度全部交给代码。

**本文档面向使用者**：首次怎么配、每个配置块和子字段是什么意思、会话级配置是什么。
设计取舍、架构、探针结果与内部机制见 **[开发文档 README.dev.md](README.dev.md)**；开发日常命令见 [docs/dev-guide.md](docs/dev-guide.md)。

---

## 一分钟了解

- **你要准备**：SnowLuma（QQ 连接层，登着机器人 QQ）+ DSH profile 里的 `@local/dsh-qq-bridge` 插件。
- **它做什么**：收到 QQ 消息 → 用代码判断要不要回 → 交给 LLM 说一句话 → 由代码决定分条/引用/表情，再发回 QQ。
- **默认行为**：零工具、默认只处理白名单里的群和私聊；所有 QQ 会话默认开放只读联网（`web_search` / `web_fetch`），其他工具按账号/会话配置收紧。
- **紧急联系人**：配 `emergency.contactQQ` 后，故障通知、人设自改 diff 和「专属紧急会话」的全量工具/完全权限都绑定到它；详见 [紧急联系人](#emergency-contact)。
- **配置方式**：DSH 插件配置页（推荐，字段都有中文说明），或手工编辑 profile 的 `cordis.patch.yml`（改完需重启 DSH）。

---

## 首次配置（模板）

### 1. 准备 SnowLuma

1. 启动 SnowLuma，登录**机器人** QQ 号（不是你的 QQ 号）。
2. 记下两个地址（默认即可）：
   - WS 地址：`ws://127.0.0.1:3001`（**收**消息，用 WS token）
   - HTTP 地址：`http://127.0.0.1:3000`（**发**消息，用 HTTP token）
3. ⚠️ SnowLuma 的 **HTTP token 和 WS token 是两个不同的值**，不要填成同一个。
4. 把两个 token 放进 DSH 凭证或环境变量。推荐用变量名：
   - `QQ_BRIDGE_HTTP_TOKEN` → 对应 `httpTokenRef`
   - `QQ_BRIDGE_WS_TOKEN` → 对应 `wsTokenRef`
5. 不想手动开 SnowLuma 的话，可以在配置里填 `snowluma.path`，配置页会出现「启动 / 停止」按钮。

### 2. 安装插件

在 DSH profile 的插件配置里挂载本插件（包名 `@local/dsh-qq-bridge`；本仓库即插件源码）。
不想用配置页手工写 YAML 时，可参考下面的**最小配置模板**。

### 3. 最小配置模板

在 profile 的 `cordis.patch.yml` 里（或按配置页生成的结构）至少配这些就能跑起来：

```yaml
- id: qq-bridge
  name: "@local/dsh-qq-bridge"
  config:
    accounts:
      - qq: "机器人QQ号"
        nickname: "阿图"
        wsUrl: ws://127.0.0.1:3001
        httpUrl: http://127.0.0.1:3000
        httpTokenRef: QQ_BRIDGE_HTTP_TOKEN
        wsTokenRef: QQ_BRIDGE_WS_TOKEN
        groups: ["群号A", "群号B"]
        privateAllow: ["你自己的QQ号"]   # 至少把紧急联系人/你自己加进去，才能私聊发命令
        sessionPrefix: "qqb-"
        dryRun: false
    wake:
      atMention: true
      probability: 0.01
    send:
      burstMax: 2
      minGapMs: 300
      maxChars: 300
      fallback: "嗯"
      quoteMode: mention
    emergency:
      contactQQ: "你自己的QQ号"   # 紧急联系人：故障通知、人设 diff、专属全量工具会话，见下文
    snowluma:
      path: "D:/Programs/SnowLuma-2.4.2"   # 选填：填了配置页才有启动/停止按钮
```

> 凭证写在哪里取决于你用的 DSH 配置方式：`httpTokenRef` / `wsTokenRef` 填的是**变量名**，真值放 DSH 凭证或环境变量。不要用 `httpToken` / `wsToken` 把明文写进配置文件（截图、备份容易泄露）。

### 4. 保存、重启、验证

- 配置页保存：`wake` / `send` / `llm` / `quick` 等 volatile 字段保存后热更新；`server`、新增的根作用域工具插件等改动需要重启 DSH。
- 手工改 `cordis.patch.yml`：**改完必须重启 DSH**。
- 验证顺序：
1. 看日志连接：`SnowLuma 已连接` / `connected=true`，没有 `WS 握手失败`。
2. 在机器人所在的群里 `@` 它，或在私聊里发一句话（私聊号必须在 `privateAllow` 里）。
3. 看日志应出现 `唤醒（atMention/private）→ followup`、`turn 结束：completed`、`已回复 N 条`。
4. 如果没反应，先查 `groups` / `privateAllow` 是否留空（**留空 = 全部拒绝**）和两个 tokenRef 是否写混。

---

<a id="emergency-contact"></a>
## 紧急联系人

**一句话**：`emergency.contactQQ` 是你在插件配置里指定的一个 QQ 号。它不只是「出故障时收通知的人」，还绑定了以下三类能力：

### 1. 故障通知

- 非连接类故障（`llm` 故障、`db` 故障、`preset` 加载失败；由 `emergency.notify` 选择类别）会**私聊**通知紧急联系人；同类故障按 `cooldownMs` 节流（默认 5 分钟）。
- 通知走最低依赖通道（直接调 QQ transport，不经过 agent/LLM），所以 LLM 挂了也能发出去。
- 连接类故障（SnowLuma WS/HTTP 断开）**不会**通知——通道本身断了，发不出去；它自己会重连。
- 通知内容包含故障详情与修复提示（面向排查者的信息），是直接发给紧急联系人的，不经过普通聊天回复的敏感词拦截。

### 2. 人设自改通知

- 后台反思（会话级 `reflectEnabled` / `reflectEveryMs` 等开启后）如果让 AI 改了人设卡：
  - `personaAutoApply=true`：直接写人设卡并**通知紧急联系人**（带 diff）；
  - `personaAutoApply=false`：只写 `.draft` 草稿并**通知紧急联系人**（带 diff），等你确认。
- 没配 `emergency.contactQQ`：只写日志，不通知。

### 3. 专属「紧急联系人私聊会话」

会话 id 由配置**拼出来**，不是按发送目标的 QQ 号临时判断：

```
sessionId = encodeSessionId(账号qq + ':private:' + emergency.contactQQ, 账号.sessionPrefix)
例：qq=2751722562、sessionPrefix=qq2-、contactQQ=505456846
    → qq2-2751722562-p-505456846
```

只有这一个会话拥有特殊待遇；同一个 QQ 号在其他会话/群聊里不会自动获得：

- **全量工具**：跳过 `tools.restrict`（只要 profile 根作用域加载了对应工具插件，`pwsh` / 读写文件 / `web_search` / `web_fetch` / `skill` / MCP 等全给）。
- **完全权限**：会话权限预设设为 `danger-full-access`（sandbox full access + approval policy `never`）⇒ 运行命令不再弹审批/UAC 框；如果某个工具仍请求升权，策略是直接拒绝而不是弹窗。
- **两个 QQ 命令**（只有在这个会话里发才生效；群聊和其他私聊忽略）：
  - `/完全工具`：恢复全量工具 + 完全权限（重载该会话 agent，保留聊天记录）。
  - `/零工具`：工具状态**跟随账号配置**（默认配置下 = 只读联网 `web_search` / `web_fetch` + 零其他工具），权限仍保持完全权限。
- 切换状态是内存态：**重启后回到默认「完全工具」**。
- 全量工具依赖 profile 根作用域启用工具插件（`tool-web`、`tool-pwsh`、`tool-fs`、`tool-fs-search`、`tool-skill` 等）；没启用/没加载的不会凭空出现。只读联网工具对所有 QQ 会话都默认放行，这一点与紧急会话无关。

### 4. 敏感内容和紧急联系人

- DSML/LLM 模板、API key、已知密钥值等敏感内容会**对所有 QQ 会话一律拦截**（模型流清洗 + 发送前守卫），**紧急联系人会话也不例外**——不会把工具调用模板或密钥发到 QQ。
- 故障通知、人设自改 diff 这类系统消息是直接私聊紧急联系人的（不经过普通回复的敏感守卫），方便你拿到技术细节。

### 5. 没配紧急联系人会怎样

- `emergency.contactQQ` 留空（默认）：
  - 故障只写日志，不通知；
  - 人设自改只写日志，不发 diff；
  - 不存在「紧急联系人私聊会话」的特殊工具/权限，也没有 `/完全工具` `/零工具` 两个命令。

### 6. 首次配置时怎么填

```yaml
    emergency:
      contactQQ: "你自己的QQ号"
      notify: ["llm", "db", "preset"]
      cooldownMs: 300000
```

同时把**同一个 QQ 号**加进对应账号的 `privateAllow`（否则它没法私聊机器人发命令/触发专用会话；故障通知本身直连 transport，不依赖 `privateAllow`，但命令/会话需要）。配置页 preflight / health 会显示「紧急联络人 已配置 / 未配置」。

> ⚠️ 安全提醒：紧急会话拥有全量工具和完全权限。别把 `emergency.contactQQ` 填成不可信的人；`privateAllow` 也只加你信任的号。

---

## 配置层级：全局 / 账号 / 会话

| 层级 | 在哪里配 | 管什么 | 生效方式 |
|---|---|---|---|
| **全局（插件配置）** | DSH 插件配置页（即 profile 配置） | 所有账号的默认行为：唤醒、发送、LLM、快问快答、关注期、复读、工具、紧急通知、压缩、表情、SnowLuma 等 | 保存即热更新（`server` 等需重启） |
| **账号级** | `accounts[]` 里每一行 | 连接参数、接管哪些群/私聊、密码/人设卡、工作区、会话前缀、长期记忆工具、额外 preset 插件 | 改 preset/工具类字段后重载 agent 或重启生效 |
| **会话级** | DSH 会话标签栏的「会话配置」（每个群/私聊一个会话） | 该会话专属的触发方式、概率、节奏、响应、MCP 可见性、记忆、观察、回顾、反思、调试 | **保存即立即生效**，不需要重建会话 |

**会话级配置怎么理解**：

- 它是**覆盖层**，不是另一份完整配置。合并顺序：`会话覆盖 ?? 账号/全局默认 ?? 字段默认值`；没在该会话改过的字段自动继承。
- 会话配置页每项都会标来源（`本会话` / `继承自全局` 等）。想恢复继承，把该项的覆盖清掉即可（提交 `null`）。
- 会话级只允许下面白名单里的字段；连接参数、模型 provider/model、token 等**不能**按会话改，避免配坏一个群连累整个账号。
- 只有白名单字段会被保存；不在白名单里的字段会被忽略。数字越界会被夹到边界内。
- 部分是**预留字段**（标注「当前版本仅保存」）：可以存，但当前版本行为不读它。

---

## 全局配置：每个块、每个子字段

> 默认值来自插件 schema。配置页默认只显示「必配项」（主要是 `accounts`），点「显示全部」可看到所有配置块；每个字段下方都有中文说明。

### `accounts[]` — 要接管的机器人账号

数组里每个账号一条。**空数组 = 插件不工作**。

| 字段 | 默认 | 含义 / 注意点 |
|---|---|---|
| `qq` | 必填 | 要接管的**机器人** QQ 号（不是你的号）。多个机器人就配多条。 |
| `nickname` | `""` | 昵称，只用于工作区标题显示；留空会自动从 SnowLuma 读取。 |
| `wsUrl` | `ws://127.0.0.1:3001` | SnowLuma WebSocket 地址（收消息）。填错现象是日志刷 `WS 断开（code=1006）`。 |
| `httpUrl` | `http://127.0.0.1:3000` | SnowLuma HTTP 地址（发消息）。填错是「能收到但发不出去」。 |
| `httpToken` | `""` | 【不推荐】HTTP token 明文；建议留空改用 `httpTokenRef`。 |
| `wsToken` | `""` | 【不推荐】WS token 明文；它与 HTTP token **不是同一个值**。 |
| `httpTokenRef` | `""` | HTTP token 的变量名，推荐 `QQ_BRIDGE_HTTP_TOKEN`。真值放 DSH 凭证或环境变量。 |
| `wsTokenRef` | `""` | WS token 的变量名，推荐 `QQ_BRIDGE_WS_TOKEN`。 |
| `groups` | `[]` | 这个账号接管哪些群（群号数组）。**留空 = 一个群都不接管**。 |
| `privateAllow` | `[]` | 允许私聊的 QQ 号数组。**留空 = 所有私聊都拒绝**（不是「谁都回」）；群聊不受影响。 |
| `dryRun` | `false` | 演练模式：走完整流程但**不真发消息**，只写日志；用于和旧桥接并存验证。 |
| `sessionPrefix` | `""` | DSH 会话 id 前缀；留空用默认 `qqb-`，测试可用 `qqtest-`。改了等于新开一批会话（看不到旧历史）。 |
| `workspaceRoot` | `""` | 账号工作区根目录；留空用插件目录下的 `workspaces/<qq>`。改了历史会话会挂到别的工作区。 |
| `personaCard` | `""` | 账号单独用的**单张**人设卡名；留空使用全局 `persona.defaultName`。与 `personaCards` 同时填时本字段优先。 |
| `personaCards` | `[]` | 多张人设卡按顺序拼接（例如「语气」+「禁忌」）；留空用全局默认或内置兜底人设。 |
| `memoryToolKind` | `""` | 长期记忆工具类型：`mcp` 或 `skill`（只能配一个，和 `memoryToolName` 成对）。留空 = 保持零工具。 |
| `memoryToolName` | `""` | 长期记忆工具名字：MCP server 名或 DSH skill 名。未加载也可以先配着，加载后生效。 |
| `plugins` | `[]` | 该账号 preset 额外加载的插件行（决定加载哪些 MCP 等），形如 `[{ id, name, config }]`；留空 = 只有人设 + 零工具。 |

### `wake` — 什么时候唤醒

| 字段 | 默认 | 含义 / 注意点 |
|---|---|---|
| `atMention` | `true` | 被 @ 或被引用时唤醒。 |
| `probability` | `0.01` | 群里没人叫时随机接话的概率（0~1）。 |
| `keywords` | `[]` | 关键词列表，出现后进入下一层骰子。 |
| `keywordProbability` | `0.02` | 命中关键词后真的接话的概率（0~1）。 |
| `cooldownMs` | `60000` | 两次发言之间的最小间隔（毫秒）。 |

### `send` — 发送方式

| 字段 | 默认 | 含义 / 注意点 |
|---|---|---|
| `burstMax` | `2` | 一次回复最多拆成几条消息（1~8）。 |
| `minGapMs` | `300` | 多条消息之间的发送间隔（毫秒，0~5000）。 |
| `maxChars` | `300` | 单条字数上限（20~2000）。超了会先在句号处硬切；**只有回车太多（非空行数 > `burstMax`）才按行均分**；普通多句话不逐句均分，前几条照常、剩余句子并入最后一条，不丢后文（单条可能超过本上限）。 |
| `fallback` | `"嗯"` | 模型没说出有效内容时的兜底话术；唤醒即必说，不能装死。 |
| `quoteMode` | `mention` | 群聊引用策略：`mention`=被 @/被引用才引用；`always`=群聊一律引用；`never`=从不引用。私聊/复读/表情包不引用。 |

### `llm` — 模型选择

| 字段 | 默认 | 含义 / 注意点 |
|---|---|---|
| `provider` | `""` | 留空用 DSH 默认提供商；填了就强制使用该提供商。 |
| `model` | `""` | 留空用 DSH 默认模型；换模型会影响语气/速度/视觉能力。 |
| `reasoningEffort` | `"off"` | 推理强度；聊天建议 `off`（开了更慢更贵、容易分析腔）。 |
| `agentPreset` | `""` | 指定固定 preset id；**留空**才会按账号自动注册（推荐）。 |
| `personaPrefix` | `""` | 全局人设正文；留空用内置兜底人设。账号级人设卡优先级更高。 |

### `persona` — 人设卡全局默认

| 字段 | 默认 | 含义 / 注意点 |
|---|---|---|
| `defaultName` | `""` | 默认人设卡名。留空时：目录里只有 1 张就自动用它；多张且没选则用内置中性人设，避免「以为在用 A 其实在用 B」。 |

人设卡优先级（从高到低）：`accounts[].personaCard` → `persona.defaultName` → 目录里唯一一张卡 → `llm.personaPrefix` → 内置 `DEFAULT_PERSONA`。

### `snowluma` — SnowLuma 启动器（热更新）

| 字段 | 默认 | 含义 / 注意点 |
|---|---|---|
| `path` | `""` | SnowLuma 安装目录（里面有 `index.mjs` 的文件夹）。填了配置页才出现启动/停止按钮；留空要自己启动。 |
| `autoStart` | `false` | 插件启动时顺便拉起 SnowLuma；它本来在跑会跳过。 |
| `nodeBin` | `""` | 用哪个 node 启动；留空用 PATH 里的 `node`。 |

### `quick` — 快问快答

每轮先花 1 个 token 判断「复读 / 发哪种表情 / 正常回复」。

| 字段 | 默认 | 含义 / 注意点 |
|---|---|---|
| `enabled` | `true` | 总开关；关闭后每轮都走完整 turn（更慢更贵）。 |
| `maxTokens` | `4` | 快问快答的输出 token 上限（1~16）。 |
| `timeoutMs` | `4000` | 判断超时（毫秒）；超时按没判断出来处理，走正常回复。 |
| `window` | `6` | 带最近几条消息作为判断依据。 |

### `attention` — 关注期

被叫到之后继续「盯群」：期间每 `batchMs` 或攒够 `batchCount` 条，批量判断这些消息是不是在说自己，是就接话。

| 字段 | 默认 | 含义 / 注意点 |
|---|---|---|
| `enabled` | `true` | 是否开启关注期。 |
| `windowMs` | `600000` | 关注期时长（毫秒，从最后一次被叫到或自己说话起算；10 分钟）。 |
| `batchMs` | `30000` | 最长多久判断一次（毫秒）；和条数先到先触发。 |
| `batchCount` | `5` | 攒够几条立即判断一次。 |
| `context` | `5` | 判断时带几条上文。 |
| `timeoutMs` | `4000` | 这次判断的超时（毫秒）；超时当「无关」不接话。 |

### `repeat` — 复读 / 跟读

| 字段 | 默认 | 含义 / 注意点 |
|---|---|---|
| `enabled` | `false` | 是否允许复读（群里跟风重复别人的话）。 |
| `rate` | `0.15` | 给复读机会的概率（0~1）；`1` 容易变复读机。 |
| `followEcho` | `true` | 检测到群里已经在复读（同一句出现多次）就立即跟读，不调 LLM。 |
| `echoWindow` | `6` | 检测跟读时看最近几条。 |
| `echoMinCount` | `2` | 同一句出现几次算在复读。 |

### `tools` — 旧版工具开关（扩展）

| 字段 | 默认 | 含义 / 注意点 |
|---|---|---|
| `enabled` | `false` | 是否给模型开放旧版工具白名单。默认关闭（零工具最省）。 |
| `allow` | `[]` | 开放的工具名/MCP 名列表；留空 = 即使 `enabled=true` 也不给任何工具。 |

> 新版长期记忆工具建议用账号级的 `memoryToolKind` / `memoryToolName`（0~1 个 MCP 或 skill）；旧的 `tools.*` 仍作为扩展叠加。**只读联网工具** `web_search` / `web_fetch` 对所有 QQ 会话默认放行（前提是 profile 根作用域启用了 `tool-web`）。

### `emergency` — 紧急联络人 / 故障通知

| 字段 | 默认 | 含义 / 注意点 |
|---|---|---|
| `contactQQ` | `""` | 紧急联络人 QQ 号；出非连接类故障时私聊通知。留空 = 只写日志。也是「紧急联系人私聊会话」的判定来源；完整说明见 [紧急联系人](#emergency-contact)。 |
| `notify` | `["llm","db","preset"]` | 哪几类故障值得私聊打扰；可选 `llm` / `db` / `preset`。连接类故障不通知。 |
| `cooldownMs` | `300000` | 同类故障多久内只通知一次（毫秒）。 |

### `context` — 上下文压缩

| 字段 | 默认 | 含义 / 注意点 |
|---|---|---|
| `thresholdRatio` | `0.75` | 上下文用到窗口的这个比例时触发压缩（0.1~0.95）。 |
| `targetRatio` | `0.3` | 压缩后压到窗口的多少（0.05~0.9）。 |
| `thresholdTokensOverride` | `0` | 【仅测试用】非 0 时用绝对 token 数覆盖 `thresholdRatio`；正常保持 `0`。 |

### `server` — 额外独立 HTTP 服务（改了需重启）

默认关闭；健康状态已挂在 DSH 自己的 `/qq-bridge/health` 上。

| 字段 | 默认 | 含义 / 注意点 |
|---|---|---|
| `enabled` | `false` | 是否额外开一个独立 HTTP 服务（给外部监控留入口）。 |
| `listen` | `"127.0.0.1"` | 监听地址；`0.0.0.0` 会暴露到局域网，慎改。 |
| `port` | `3100` | 监听端口（1024~65535）；被占用只记日志，不影响 DSH。 |
| `accessToken` | `""` | 固定访问 token（`?token=...` 可免密访问）；留空只允许本机无 token 访问。 |
| `cookieDays` | `30` | token 换来的 cookie 有效天数。 |

### `sticker` — 表情系统（含表情标注模型）

| 字段 | 默认 | 含义 / 注意点 |
|---|---|---|
| `enabled` | `false` | 表情系统总开关；表情库还没建起来时开着也没图可发。 |
| `rate` | `0.05` | 发消息时顺便带一张表情的频率（0~1）。 |
| `cooldownMs` | `60000` | 两次发表情之间的最小间隔（毫秒，0~600000）。 |
| `visionProvider` | `""` | 表情标注用哪个提供商；留空跟聊天模型一样。 |
| `visionModel` | `""` | 表情标注用哪个模型（必须能看图）；留空跟聊天模型一样。 |
| `lexiconGroup` | `"abstract"` | 分类组别：`abstract` / `emotion` / `work` / `gaming` / `anime`；换组后旧标签失效，需「重建分类」。 |

---

## 会话级配置：字段白名单（按配置页分组）

在某个 QQ 会话的标签栏打开「会话配置」，以下字段可按会话覆盖；其他字段不允许按会话修改。

### 触发 / 关键词 / 概率 / 成员 / 节奏 / 潜水

| 字段 | 默认 | 含义 |
|---|---|---|
| `atMention` | `true` | 被 @ 时算不算唤起。 |
| `nameMention` | `true` | 出现它的名字时算不算唤起。 |
| `poke` | `false` | 被拍一拍时算不算唤起（默认关，开了会比较吵）。 |
| `keywords` | `[]` | 出现这些词就唤起。 |
| `keywordProbability` | `0.02` | 关键词命中后真的接话的概率。 |
| `probability` | `0.01` | 普通消息被随机接话的概率。 |
| `questionProbability` | `0` | 群友提问（消息带问号）时接话的概率。 |
| `anyMessageProbability` | `0` | 任何消息都随机接话的概率（拉满很吵）。 |
| `speakerIds` | `[]` | 这些人的发言必唤起。 |
| `batchWindowMs` | `15000` | ⚠️ 预留：合并连续消息的窗口（当前版本仅保存）。 |
| `cooldownMs` | `60000` | 两次主动发言的最小间隔（毫秒）。 |
| `mode` | `active` | `active`=按概率主动接话；`diving`=只在被叫到时才说话。 |
| `infinite` | `true` | 潜水是否无限期；关掉才用 `sleepMs` 自动醒。 |
| `sleepMs` | `3600000` | 潜水多久后自动醒（仅 `infinite=false` 时生效；默认 1 小时）。 |

### 响应

| 字段 | 默认 | 含义 |
|---|---|---|
| `burstMax` | `2` | 一次最多连着发几条（1~8）。 |
| `stickerEnabled` | `true` | 这个会话允不允许发表情。 |
| `stickerRate` | `0.2` | 这个会话顺带发表情的概率（0=只说话不发图）。 |
| `stickerAdaptive` | `false` | ⚠️ 预留：按语气自动挑表情（当前版本仅保存）。 |
| `fallbackReplies` | `["嗯","在","咋了","？"]` | 模型说不出话时的兜底列表（**不能为空**）。 |

### 工具（会话级只做 MCP 收窄）

| 字段 | 默认 | 含义 |
|---|---|---|
| `mcpAllow` | `[]` | 只保留这些 MCP（空=不限制）。 |
| `mcpDeny` | `[]` | 屏蔽这些 MCP（优先于 allow）。同一个 MCP 不能同时出现在 allow 和 deny。 |
| `mcpSkills` | `{}` | 每个 MCP 一句话：在这个会话该拿它做什么（留空=用内置默认；键是 MCP server 名）。 |

> 会话级不能凭空打开账号没加载的 MCP；它只能在账号/预设已加载的工具集合里**收窄可见范围**。`tools.enabled` / `tools.allow`、长期记忆工具、连接参数、模型等属于账号/全局配置。

### 记忆 / 观察 / 上下文 / 调试

| 字段 | 默认 | 含义 |
|---|---|---|
| `recallOnPrivate` | `true` | 私聊时查不查长期记忆。 |
| `recallOnAddress` | `true` | 被 @ / 被叫名字 / 指定成员发言时查不查长期记忆。 |
| `recallOnInitiative` | `false` | 自己主动插话（提问 / 任意消息 / 概率）时查不查长期记忆。 |
| `observeOnly` | `false` | 只看消息不回复（纯静默：不回话/不发表情/不复读/不回顾）。 |
| `observeEveryMs` | `1800000` | 观察模式多久把攒的消息打包判一次是否值得记（默认半小时）。 |
| `observeMaxMessages` | `200` | 攒到多少条提前判一次。 |
| `observeStoreMemory` | `true` | 判出来值得记的是否真的写进记忆库（关=只判不写）。 |
| `contextMaxBlocks` | `12` | ⚠️ 预留：历史消息块数上限（当前版本仅保存）。 |
| `contextMaxChars` | `8000` | ⚠️ 预留：历史字符数上限（当前版本仅保存）。 |
| `debugLevel` | `off` | 记录每轮真实 prompt 的详细程度：`off` / `info` / `debug` / `trace`。 |

### 回顾（睡醒补气氛）

| 字段 | 默认 | 含义 |
|---|---|---|
| `recapEnabled` | `true` | 睡醒后先补一段「刚才群里什么气氛/在聊什么」当隐藏背景。 |
| `recapSleepMinutes` | `30` | 多久没活动算睡了一觉（分钟，30~240）。 |
| `recapMaxCount` | `50` | 最多看多少条历史（5~200）。 |
| `recapMaxAgeMinutes` | `60` | 最多往前看多少分钟（10~360）。 |
| `recapMaxTokens` | `200` | 总结那一次调用最多生成多少 token（60~400）。 |

### 反思（对人和事打喜恶 / 自改人设）

| 字段 | 默认 | 含义 |
|---|---|---|
| `reflectEnabled` | `false` | 定期反思：给相关的人打喜恶分，并（可选）改自己的人设。 |
| `reflectEveryMs` | `1800000` | 多久反思一次（默认半小时）。 |
| `reflectMaxMessages` | `200` | 攒到多少条提前反思一次。 |
| `reflectSyncAttention` | `true` | 把喜恶换算成关注度写进记忆库。 |
| `personaAutoApply` | `false` | 人设自改是否直接生效；关=只写草稿并通知你等人确认。 |

---

## 会话 / 工具 / 安全方面的几个约定

- **紧急联系人私聊会话**：详见上文 [紧急联系人](#emergency-contact) 一节（全量工具 + 完全权限 + `/完全工具` `/零工具`）。
- **只读联网**：`web_search` / `web_fetch` 对所有 QQ 会话默认放行（前提是 profile 根启用了 `tool-web`，`web_search` 还需要对应 provider 凭据就绪）。
- **敏感输出拦截**：模型流里的 LLM 模板（DSML、特殊 token、工具调用模板）、API key、已知密钥值会在进入会话前被整块替换成安全提示；QQ 发送前还有一层兜底拦截。DSH 历史里旧的未清洗消息不会自动重写。
- **根作用域工具/技能插件**：DSH `web-app` 默认会禁用根上的 `tool-skill` / `skill-filesystem` / `tool-pwsh` / `tool-web` 等；要用紧急会话全量工具或联网/技能，需要 profile 级把对应插件 `disabled: false`（例如 `tool-web`、`tool-pwsh`、`tool-fs`、`tool-fs-search`、`tool-skill`、`skill-filesystem`；完整示例见 [docs/skill-dependencies.md](docs/skill-dependencies.md)）。

---

## 文档

| 文档 | 内容 |
|---|---|
| [README.dev.md](README.dev.md) | **开发者 README**：设计取舍、架构、探针结果、技术亮点 |
| [docs/dev-guide.md](docs/dev-guide.md) | 开发日常：命令、项目结构、加字段/加事件、调试技巧 |
| [docs/troubleshooting.md](docs/troubleshooting.md) | 常见故障排查 |
| [docs/skill-dependencies.md](docs/skill-dependencies.md) | 长期记忆 skill 依赖扫描 / profile 级启用 skill 与工具 |
| [docs/architecture.md](docs/architecture.md) | 进程/连接/图层架构 |
| [specs/](specs/) | 各功能规约（001~012） |

---

**让 LLM 做它最擅长的事：说话。**
