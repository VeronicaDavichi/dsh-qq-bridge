# Derived Requirements: 004 Memory recall 主动注入

> Related: [README.md](./README.md)（**设计在本篇，含 `ctx.tools.execute()` 的实测探针结论**）· 工作流：Design-First
> Parent: [001 dsh-qq-bridge](../001-dsh-qq-bridge-plugin/README.md)
> 相关：[003 MCP 技能提示](../003-mcp-skill-hints/README.md) —— 003 教「何时用」，本篇**直接替它查好**

## 0. 项目文档摘要（`docs/` 全量扫描，2026-11-30）

| 子目录 | 内容要点 | 本 Spec 使用方式 |
|---|---|---|
| `docs/architecture.md` | 消息链路、判定分层 | 004 挂在「判定通过 → runTurn 之前」，与 012 回顾同一位置 |
| `docs/dev-guide.md` | profile 隔离（**只在 qqtest 装插件**） | 真机验证只用 qqtest |
| `docs/sdd_flow.md` | Spec 驱动流程 | 本文件即产物 |
| `docs/db-schema/README.md` | 数据归属三分 | 004 **不建表**（recall 结果是内存态） |
| `docs/standards/data.md` | 时间毫秒、内存态不落盘 | 节流时间戳用毫秒；不落盘 |
| `docs/standards/coding.md` | 分号、中文注释、`node --check` | 全部新代码遵守 |
| `docs/standards/integration.md` | 接口 `ok` 开头 | 若加诊断接口，风格照此 |
| `docs/standards/operations.md` | 一个分支一句日志 | 5 种跳过原因各一句（带具体值） |
| `docs/standards/browser-automation.md` | 截图/视口纪律 | 真机验证时抓 trace |
| `docs/api-contracts/README.md` | 内部路由清单 | 可能加 `/qq-bridge/recall` 诊断 |
| `docs/probe-logs/` | 001/002/009 探针记录 | **`ctx.tools.execute()` 的探针结论在这里**（README 引用了 `docs/probe-tools.md`） |
| `docs/references/` `docs/shots/` `docs/sticker-review/` | 参考与留档 | 本 Spec 产出存 `docs/shots/` |

### 上游约束

| 来源 | 约束 | 影响 |
|---|---|---|
| `001` | **零工具**（`restrict({allow:[]})`） | 所以必须由**代码**去 recall，模型不能自己调 |
| `001` REQ-3 | 唤醒必说 | recall 是「让必说更准」，不能延迟到破坏必说 |
| `012` | 回顾注入也是「塞隐藏层 append」 | **同一套注入手法，可复用** |
| `src/hidden.js` | 首轮无 `system` 头时禁止隐藏层注入 | recall 在首轮要跳过（不降级到可见层） |
| `003` | `mcpSkills` 教模型「有记忆能力」 | 003 是软前置（做完 004 更自然，但不阻塞） |
| `008` | `memory` 故障要 `report()` | **004 落地后 memory 才有故障产生点**（008 REQ-3 的兑现点） |

---

## 关于 recall 延迟：`300ms` 是拍脑袋的，**已废除**（2026-11-30 主人纠正）

原设计把超时闸定成 300ms，理由是「不能拖慢回合」。**这个理由不成立。**

> 主人的原话：「recall 的时间不在整体应答响应时间内，因为这取决于别人」

三层理由：

1. **群聊没有人在计时。** 真人回复要几秒到几分钟，机器人多花 1.2 秒毫无感觉。
   我们纠结 300ms vs 1.2s 是自嗨 —— 用户比较的基准是「隔壁群友什么时候回」。
2. **recall 的耗时不在我们控制内。** amarantine 走 WSL + Python 子进程，是外部服务，
   慢起来只能接受。拿一个我们控制不了的数字当硬门槛，只会让功能常态性失效。
3. **真正的代价不是「慢」，是「对不上」。** 唯一值得担心的是：群里刷得飞快时，
   recall 花太久导致回的是**几分钟前那句**。但 1~2 秒远没到那个程度。

### 改成了什么

| 原来 | 现在 |
|---|---|
| 硬门槛 300ms，超了就当没做 | **超时闸放宽到实测 P95 的 2 倍**（预计 3~5 秒），只防「真的挂了」 |
| 超过 1.5 秒要考虑改两段式架构 | **不需要** —— 单段 await 就够 |
| 延迟是「最大不确定性」 | 延迟**不再是风险项**，Task 0.1 只用来定一个宽松的数 |

**保留不变**：fail-open（超时就当没有记忆，照常回）、另外三道闸、
「mustReply / 私聊才查」的时机闸。

**仍然要量的**：P50/P95。不是为了「能不能做」，而是为了
① 定合理的超时上限 ② 万一发现是 30 秒级，那才需要回头重新设计。

---

## Overview

零工具模型不会自己 `recall`。003 的 skill 只能告诉它「你有记忆能力」，但在「几条聊天记录 + 一句触发」的极简提示下，它**大概率想不起来去查**。

004 的做法：**代码替它查，结果直接递到它手上**。和 012（睡醒补背景）同一哲学 —— 能用代码做的，别让模型做。

## Derived Requirements

### REQ-1: 时机（只在「必须回答」时 recall）

**User Story**: 作为主人，机器人在可以装死的轮次不要花时间查记忆，但被点名时必须用上。

**Acceptance Criteria**:

1. GIVEN 唤醒原因是 `atMention`（被 @）或**被引用** WHEN 唤醒 THEN system SHALL 触发 recall。
2. GIVEN 唤醒原因是 `mustReply`（补发） WHEN 唤醒 THEN system SHALL 触发 recall。
3. GIVEN 是**私聊** WHEN 唤醒 THEN system SHALL 触发 recall。
4. GIVEN 唤醒原因是关键词 / 概率 / 拍一拍 / 主动开话题 WHEN 唤醒 THEN system SHALL **不触发** recall（可以装死，不值得花一次 RTT）。
5. GIVEN 同会话 60 秒内已经 recall 过 WHEN 再次唤醒 THEN system SHALL **跳过**（节流），并记日志说明。

**Priority**: P0

### REQ-2: 查询词（实体驱动，分层扩充）

**User Story**: 作为主人，我希望查记忆时用的是「具体那件事」，而不是一整段模糊的上下文。

**Acceptance Criteria**:

1. GIVEN 触发句 WHEN 构造 query THEN system SHALL 用 **bigram 滑窗**分词（CJK 相邻 2 字，与 amarantine `tokenize.py` 同规则）。
2. GIVEN 触发句**含实义实体** WHEN 构造 THEN system SHALL 只用**该句**做 query。
3. GIVEN 触发句无实体 WHEN 构造 THEN system SHALL 补上文到 **4 句**再判定。
4. GIVEN 4 句仍无实体 WHEN 构造 THEN system SHALL 继续补到 **8 句**。
5. GIVEN 8 句仍无实体 WHEN 构造 THEN system SHALL **放弃本次 recall**（不查），并记日志。
6. GIVEN 任何 query WHEN 拼装 THEN SHALL NOT 使用「全部历史消息」（向量会平均化，召不回具体的事）。

**Priority**: P0

### REQ-3: 单 memory 调用与失败处理

**User Story**: 作为维护者，我要保证记忆服务挂了不影响聊天。

**Acceptance Criteria**:

1. GIVEN 有可用 memory WHEN 调用 THEN system SHALL 用 `ctx.tools.execute()` 执行 MCP 工具（**已实测可行，且不写 Session 事件**）。
2. GIVEN 返回结果 WHEN 处理 THEN system SHALL **显式检查 `isError`** —— 错误是**结果不是异常**，不检查就会把错误文本当记忆注入。
3. GIVEN 调用超时 WHEN 继续 THEN system SHALL **跳过注入、正常回复**（fail-open），并记日志。
4. GIVEN 调用抛异常 WHEN 继续 THEN system SHALL 同上，**绝不阻塞回合**。
5. GIVEN 工具不存在（`UNKNOWN_TOOL`） WHEN 继续 THEN system SHALL 静默跳过（说明该账号没挂这个 MCP）。
6. GIVEN 任何失败 WHEN 发生 THEN system SHALL 调用 `faults.report('memory', ...)` —— **这是 008 REQ-3 承诺的兑现点**。

**Priority**: P0

### REQ-4: 多 memory 并存（分段 + 去重）

**User Story**: 一个群可能同时挂「主人记忆」和「群知识图谱」，我希望两边都查、且能分清来源。

**Acceptance Criteria**:

1. GIVEN 同时可见多个 memory MCP WHEN recall THEN system SHALL **按 `mcpAllow` 顺序依次调用**。
2. GIVEN 多个来源的结果 WHEN 拼装 THEN system SHALL **分段标注来源**（让模型知道哪条来自哪个库）。
3. GIVEN 结果里有完全相同或编辑距离极近的条目 WHEN 拼装 THEN system SHALL **去重**只留一条。
4. GIVEN 合并后超过长度上限 WHEN 拼装 THEN system SHALL 按相关度截断。

**Priority**: P1

### REQ-5: 注入（隐藏层 append，不破坏缓存）

**User Story**: 作为主人，记忆要真的让模型看到，但**群友不能任何感知**，也不能把缓存搞坏。

**Acceptance Criteria**:

1. GIVEN recall 有结果 WHEN 注入 THEN system SHALL 塞进**隐藏层**（屏幕看不到、模型看得到），带 `【相关记忆】` 分段。
2. GIVEN 注入方式 WHEN 实现 THEN SHALL **append 新节点**，**不得 replace 已有节点**（replace 会破坏前缀缓存）。
3. GIVEN session 无 `system` 头（首轮） WHEN 注入 THEN system SHALL 跳过（不降级到可见层）。
4. GIVEN 注入内容 WHEN 检查发送路径 THEN SHALL **绝不**交给 `sendText`（群里不出现记忆）。
5. GIVEN 连续的轮次 WHEN 注入 THEN **前缀**缓存命中率 SHALL NOT 下降（append 的间接证明）。

**Priority**: P0

### REQ-6: 四道成本闸

**User Story**: 作为主人，我要这一层有硬上限，不能因为「想让它更聪明」而变慢变贵。

**Acceptance Criteria**:

1. GIVEN 任意轮次 WHEN 统计 THEN 时机闸生效（绝大多数轮不触发，见 REQ-1）。
2. GIVEN recall 调用 WHEN 计时 THEN 超过**超时闸**即放弃（fail-open，照常回复）。
   超时闸取**实测 P95 的 2 倍**（预计 3~5 秒）—— 它只用来防「真的挂了」，
   不是用来卡速度：群聊里没人计 300ms 的账（见篇首「关于 recall 延迟」）。
3. GIVEN 注入文本 WHEN 统计 THEN 长度 SHALL ≤ **400 字符**。
4. GIVEN 同会话 WHEN 60 秒内已经查过 THEN 不再查（节流闸）。
5. GIVEN 四道闸任一不过 WHEN 发生 THEN system SHALL 记**一句独立日志**说明是哪道闸挡的（009 立的规矩）。

**Priority**: P0

---

## Non-Functional Requirements

- WHEN 常态（非 mustReply / 非私聊） THEN system SHALL 产生**零** MCP 调用（有调用次数断言）。
- WHEN recall 失败 WHEN 任何情况 THEN 主链路（判定 → turn → 发送）SHALL 与今天**完全一致**。
- WHEN 注入文本 WHEN 多轮 THEN SHALL 稳定（不含时间戳/随机值，否则破坏缓存）。
- WHEN memory 不可用 WHEN 连续多轮 THEN 通知 SHALL 受 `emergency.notify` 与 `cooldownMs` 约束（008 已实现）。

## Success Criteria

- [x] 延迟**不再是风险项**（2026-11-30 主人纠正：群聊没人计时）；Task 0.1 只用来定一个宽松上限
- [ ] REQ-1 ~ REQ-6 的 AC 有对应单测
- [ ] 负向：概率唤醒时 **0 次** MCP 调用
- [ ] 负向：注入文本不出现在 `sendText` 参数里
- [ ] `isError` 被显式检查（有测试：返回错误时**不注入**）
- [ ] 真机：被 @ 一次，调试视图的 `system`/隐藏层里能看到 `【相关记忆】`
- [ ] 008 的 `faults.report('memory')` 有了真实产生点
