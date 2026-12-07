# 已知占位符清单

> 2026-12-07 全仓扫描。**这份清单的目的是「不用每次重新找一遍」。**
>
> 同一天做了两轮：先接上 `stickerEnabled` / `stickerRate`，
> 再接上 `poke` / `infinite` / `sleepMs` —— 所以第一类从 9 个缩到 4 个。
>
> 规矩：**任何「能配但不生效」的字段，说明里必须写「⚠️ 预留」** ——
> `test/session-config.test.mjs` 有一条测试盯着这件事（清单里的字段必须带标记）。
> 接上线之后要**同时**从那份清单里移除，否则测试会逼你写「预留」，反而变成新的谎。

## 一、会话级「只保存不生效」的字段（4 个）

UI 上能改，代码里不读。全部带「⚠️ 预留」标记。

| 字段 | 组 | 想做什么 | 卡在哪 |
|---|---|---|---|
| `batchWindowMs` | 节奏 | 把连续几条消息合并成一轮 | 要攒批就**打乱「一条一轮」**这个假设，而复读判定 / 场景检索 / 必说契约全建立在它上面；改错会伤一大片 |
| `stickerAdaptive` | 响应 | 按对方语气自动挑表情 | 挑图现在走**场景检索**（003），和「按语气」是两条不同的路；「语气」怎么量化也没定 |
| `contextMaxBlocks` | 上下文 | 喂给模型的历史块数上限 | 得拦 `llm/stream` 改请求，会和 DSH 自己的 compaction 打架；更麻烦的是截断可能把 assistant 的 tool-call 和它的 result 切开，那会直接报错 |
| `contextMaxChars` | 上下文 | 喂给模型的历史字符上限 | 同上 |

### 已接上的（2026-12-07，从预留清单移出）

| 字段 | 现在怎么生效 |
|---|---|
| `stickerEnabled` | `tryFastPath` 收到的 `values.stickerEnabled` 决定要不要做表情判定 |
| `stickerRate` | 传给 `shouldSendSticker({ rate })` |
| `poke` | transport 处理 `notice`（只认 `notify`/`poke`）→ `evaluateWake` 返回 `'poke'`。**默认关**，要显式打开 |
| `infinite` | `wake.js` 里判：`true`（默认）= 潜到永远；`false` 才用 `sleepMs` 计时 |
| `sleepMs` | 配合 `infinite=false`，按 `st.divingSince` 计时，到点自动醒 |

> `poke` 的两个坑（都有测试钉住）：
> ① **`text` 必须留空** —— 编一句「（拍了拍你）」会让复读判定以为群友在刷同一句，
>    然后机器人真的把那句话发出去；
> ② **默认必须关** —— 拍一拍在群里太常见，默认响应会很吵，而且是行为回退。

> 修之前只读全局 `config.sticker.*` —— 群配置页里调到 0 也照样发。
> 回归由 `test/sticker-session-wiring.test.mjs`（9 条）钉住。

## 二、只被测试调用的函数（10 个）

生产代码一次都没调，但都有单测 —— **所以测试全绿也发现不了**。

| 函数 | 文件 | 情况 |
|---|---|---|
| `buildPromptHint` | `src/hidden.js` | 2026-11-24 改设计后废弃（提示词不再进 user 层） |
| `isDirectAddress` | `src/quote.js` | 逻辑被 `shouldQuoteReply` 内联了，这份没用了 |
| `toPatch` | `src/config-form.js` | Client 自己拼 patch，没用它 |
| `essentialGroups` | `src/config-form.js` | 011 向导的「必配项」，向导没开工所以没人调（**提前做的前置件**） |
| `humanizeOneLine` / `humanizeBlock` | `src/errors.js` | 日志助手，没接上 |
| `stickerCountFor` | `src/stickers.js` | 状态接口自己统计了 |
| `listSessionConfigs` | `src/session-config-db.js` | 没有「列出所有会话配置」的需求 |
| `listVisionChoices` | `src/vision.js` | 配置页选项硬编码了 |
| `describeTokenModes` | `src/secrets.js` | 连测试都没有（彻底没人用） |

**建议**：这批属于「清理」不属于「功能」，删了不影响任何行为。
留着的风险是「以为它在用」—— 尤其 `essentialGroups` 会让 011 看起来比实际进展多。

### 已删除（2026-12-07）

| 函数 | 为什么删 |
|---|---|
| `mergeSkills`（`src/mcp-skill.js`） | 和 `session-config.js` 的 `effective()` 里那段「skillMap 键级合并」**是同一套逻辑的重复实现**。两份代码只有一份在跑，改一份另一份就腐坏，而测试还是绿的（它测的是死代码）。已删，`effective()` 是唯一真相；独有覆盖迁到 `session-config.test.mjs` |

## 三、故意保留的「无效代码」

| 位置 | 为什么留着 |
|---|---|
| `index.js` 的 `settings.configure({ auto: true })` 段 | 2026-11-24 实测在 Desktop 这版无效（DSH 不给插件自动生成配置页）。**保留无害**，将来 DSH 版本变了可能自动生效。配置页实际走 `/qq-bridge/config` + Client 自绘 |

> 这段原来的注释写着「待重做」，**已过时**（007 早就 complete）—— 2026-12-07 已更正。

## 四、Spec 层面还没做的

| Spec | 剩余 | 性质 |
|---|---|---|
| 001 | 7.2 端到端、7.3 回归对照 | 需要真机 @ 它 |
| 006 | Phase 2 四条（caps + 自动降级） | **按设计推迟**，触发条件写在 `specs/006-transport-adapter/tasks.md` 里 |
| 011 | 27 条（整个首次配置向导） | 未开工 |

## 维护建议

新增会话级字段时：

1. 如果**当场就接上**，说明里别写「预留」；
2. 如果只保存，**务必**写「⚠️ 预留：…（当前版本仅保存）」并加进
   `test/session-config.test.mjs` 的 `reserved` 清单；
3. 后来接上线了，**同时**改说明和那份清单。
