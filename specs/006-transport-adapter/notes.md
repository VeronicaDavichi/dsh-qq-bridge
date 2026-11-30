# 006 探针与实施笔记

> 2026-11-30。分两部分：**接口草案 vs 实际签名的差异**（Task 1.3）、
> **实施记录**（Task 1.1 / 1.2 / 1.4）。

## Task 1.3：README 的接口草案 vs 实际签名

README 里那张「接口草案」表是 2026-11 初写的，**已经和代码对不上 4 处**。
原文保留（当历史记录），这里列实际状态 —— 照草案写新 adapter 会踩空。

| 草案里写的 | 实际签名 | 影响 |
|---|---|---|
| `onEvent(handler)` | `onMessage(handler)` + `onStatus(handler)` 两个 | 消息和连接状态是分开的通知流，不是一个 |
| `sendText(target, text)` | `sendText(scope, targetId, text, opts)` | 少了 `scope`（`group`/`private`）就不知道发哪 |
| `sendSticker(emojiId)` | ❌ **不存在**。表情走 `sendImage(scope, targetId, url, opts)` | 「发收藏表情」在本 adapter 里就是发 image 段 |
| `fetchHistory(...)` | `getGroupHistory(groupId, {count, timeoutMs})` | 名字和参数都不同；且**永不抛错**（拿不到返回空） |

另外两条与「草案」无关但容易误信的：

| 说法 | 实际 |
|---|---|
| 「SnowLuma 保留拍一拍能力」 | ❌ **从未实现**。`transport` 只处理 `post_type === 'message'`，`poke` 分支不存在（`session-config.js:44` / `wake.js:23` 都标着「预留」） |
| Plan P0 三条「未勾选」 | ✅ 实际已交付：全仓只有 `index.js:10` 一处 import `SnowLumaTransport` |

### 完整公开方法清单（2026-11-30 核实）

```
connect()  disconnect()  getStatus()  getLoginInfo()  getGroupInfo()
getGroupHistory()  getStrangerInfo()  sendText()  sendImage()
getCustomFaces()          ← 006 Task 1.1 新增
```

私有：`_call()` / `_wsToken()` / `_httpToken()` / `_connectOnce()`。

## Task 1.1 实施记录：把 `fetch_custom_face_detail` 收进 transport

### 改之前

```js
// src/sticker-adapter.js
const res = await transport._call('fetch_custom_face_detail', { count: n });
```

这是 006 REQ-1 唯一一处真实违规（P0 的「不许直接 import」早就达成了，
「不许绕过接口」没达成 —— 因为接口里压根没有拉收藏表情的方法，是**设计漏项**）。

### 改之后

```js
// src/transport/snowluma.js
async getCustomFaces(count = 100) { … 三条校验都在这里 … }

// src/sticker-adapter.js
export async function fetchStickerList(transport, count = 100) {
  return await transport.getCustomFaces(count);
}
```

### 🔴 收进接口时差点丢掉的一条校验

原 adapter 里有这句：

```js
if (!Array.isArray(data)) {
  // ⚠️ 不能拿空数组去同步 —— 那会把本地库清空
  throw new Error('… data 不是数组，已放弃同步（避免清空本地库）');
}
```

我第一版把它「优化」成了 `const items = Array.isArray(res.data) ? res.data : []`。

**这是一个会让用户丢数据的 bug**：

- `data` 不是数组 ⇒ `items = []` ⇒ `complete: 0 < 100` = **true**
- `complete=true` 的语义是「这次拿到的就是全部」
- 上层据此**删掉所有本地不存在的表情记录** ⇒ **整个表情库被清空**

已改回「抛错」。测试里专门有一条钉住它：

```
**data 不是数组 → 抛错**（绝不拿空数组去清库）
data 是字符串也抛错（不只是 null）
```

> 教训：把逻辑从一个文件搬到另一个文件时，**逐行对照原实现**，
> 别顺手「简化」。注释里写着「不能 X」的地方，通常是因为有人踩过。

### 另一个小发现：`count=0` 会变成 100

`Math.min(500, Math.max(1, Number(count) || 100))` —— `0` 是 falsy，
先落到默认值 100，再被 `max(1, …)` 放过。**不是 bug**（老 adapter 就这样），
但很反直觉。测试里断言了 `[500, 1, 100]` 并写了注释，免得下次有人以为写错了。

## Task 1.2 实施记录：静态边界检查

新增 `test/transport-boundary.test.mjs`（6 条）。这类违规**不会导致运行错误**，
单测和类型都抓不到，只能直接读源码文本。

| 断言 | 挡的是什么 |
|---|---|
| 业务代码里没有 `transport._call(` | 绕过接口 |
| 业务代码里没有 `._call(` 的其它写法 | 换个名字绕（`this._call` / `x._call`） |
| **transport 自己必须有 `_call`** | 否则前两条是**假绿**（扫描找不到目标当然通过） |
| 业务代码里没有裸的 OneBot 动作名 | 自己拼协议（`send_group_msg` 等） |
| 业务层用到的方法都在 transport 有定义 | 接口名写错 / 被改名 |
| `getCustomFaces` 存在且 adapter 在用 | 防这次的工作被回退 |

### 变异测试（证明不是假绿）

| 变异 | 红了几条 |
|---|---|
| 把 `_call` 加回 sticker-adapter | 3 |
| 在业务层裸写 `send_group_msg` | 1 |
| 把 transport 的 `getCustomFaces` 改名 | 2 |

恢复后 6 条全绿。

## Task 1.4 实施记录：真机回归

改完接口后，表情同步**行为不变**：

```
POST /qq-bridge/sticker {op:'sync', account:'505456846'}
  ok=true  added=0  updated=0  removed=0  total=218  complete=true
```

- `total=218` 与改之前一致
- `added/updated/removed` 全 0（幂等 —— 上次同步后没变化）
- `complete=true`（拿全了，允许删本地多余记录）

## 测试总数

```
npm test    1438 pass / 0 failed（56 个文件）
```

---

## Task 3.1：「迁移 = 产品能力降级」的四条硬事实

这一节是为**将来真的要考虑迁移**时准备的说服材料。
结论先给：**迁到官方 Bot API 不是技术优化，是产品能力降级。**

### ① 官方 Bot API 没有 sticker / poke

`tencent-connect/botpy` 的 `Message` 类型只有：
`attachments` / `embeds` / `ark` / `markdown` / `keyboard` / `message_reference`。
**没有 emoji / face / sticker / 收藏表情字段**。

- 发图可以（先上传拿 `Media.file_info`，再走 `media` 字段），但发出去的**就是一张图**，没有表情样式
- 「收藏表情」这个概念在官方 API 里**不存在** —— 没有列表、没有添加、没有删除
- `types/emoji.py` 的 `Emoji{id,type}` 只是**消息里的表情段**（1=系统表情 2=emoji），不是收藏管理

⇒ 003（工具指引）和表情系统在官方 API 上**整体失效**。

### ② 被动回复有条数配额

官方对「被动回复」有频率/条数限制（具体配额随账号类型变，且官方会调）。
超了就是直接发不出去 —— 而 SnowLuma 走个人号协议，没有这个天花板。

⇒ 「复读 + 表情 + 一句话」那种多段式回复在官方 API 上要先算配额，
极端情况下会退化成「只能发一段」。

### ③ 主动消息要单独权限

官方把「主动推送」和「被动回复」分开授权。没有主动消息权限时：
012（群氛围回顾）、proactiveCheck（主动开话题）这些**全都做不了**。

⇒ 「它自己会来找话说」这个特性在官方 API 上是**要申请的**，不是默认有的。

### ④ 群历史拿不到

官方 bot 只能看到「发给自己的消息」，**拉不到群里完整历史**。

- 012 的回顾（`getGroupHistory`）直接没了
- 004 的 recall 查询词只能靠「bot 收到的那几条」拼 —— 上下文少一大截
- 隐藏层的「群聊记录」会变成残缺的

### 与 README 能力矩阵的对应

README 的决策表写的是「官方 Bot API 没有 sticker / poke 能力，迁过去是**产品能力降级**」。
上面四条是那句话的具体化 —— **README 不改**，这里补细节。

### 什么时候重新评估

```
触发条件（满足任一）：
  1. SnowLuma 连续 7 天以上连不上，且社区没有可用的替代品
  2. QQ 客户端更新把 hook 彻底打死（不是「等一次更新就能修」的那种）
  3. 官方 Bot API 补上了 sticker 能力（那就变成「迁移 = 平级」，值得重新算）
```

不满足就不动。**SnowLuma 删库过（上游已停更），但它是 source-available，
当前装的 2.4.2 能跑就不动** —— 迁移的代价是上面四条，不是「换个 npm 包」。
