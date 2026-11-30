---
status: complete
created: 2026-11-23
priority: high
parent: '001'
tags:
- plugin
- memory
- mcp
- prompt
---

# 004 Memory recall 主动注入

> **Status**: complete（2026-11-30）· **Priority**: high · **Created**: 2026-11-23
> **Parent**: [001 dsh-qq-bridge](../001-dsh-qq-bridge-plugin/README.md)
> **相关**：[003 MCP 技能提示](../003-mcp-skill-hints/README.md)

## Overview

### 问题

零工具 LLM 不会自己调 `recall`。003 的 skill 提示只能告诉它「你有记忆能力」，
但模型在「只看到几条聊天记录 + 一句触发」的极简提示下，**大概率想不起来去查**。

### 目标

**代码替它 recall，把结果直接递到它手上。**

```
唤醒（必须回答）
  → 构造查询词（实体驱动）
  → 调 memory MCP 的 recall
  → 结果拼成【相关记忆】
  → 塞进隐藏层 user（屏幕看不到，模型看得到）
  → LLM 直接看到，不用自己查
```

这与「零工具」同一哲学：**能用代码做的，别让模型做。**

### 不做什么

- ❌ 不在「可以不回答」的轮次 recall（用户明确：装死的时候不需要）
- ❌ 不让 LLM 自己决定查不查
- ❌ 不把 memory 的全量数据塞进去（只取 top-K）

## Design

### 时机：**由配置决定**（三个开关，2026-11-30 主人要求做成可配）

| 唤醒原因（`evaluateWake` 的真实返回值） | 开关 | 默认 | 理由 |
|---|---|---|---|
| `private` | `recallOnPrivate` | ✅ 开 | 一对一，几乎总要记性 |
| `atMention` / `nameMention` / `speaker` | `recallOnAddress` | ✅ 开 | 明确在跟我说话，最依赖记忆 |
| `question` / `anyMessage` / `probability` | `recallOnInitiative` | ❌ 关 | 我自己找话说，翻旧账容易突兀 |

⚠️ **原设计的 `mustReply`（补发）不存在** —— 全仓 0 命中，是照本 README 假设的。
`poke`（拍一拍）也没实现。真实原因只有上表这 7 个。

未覆盖的新原因默认**不查**（免得将来加一种唤醒原因就悄悄开始烧 MCP 调用），并记日志点名。

### 查询词：实体驱动（分层扩充）

姐姐在 amarantine 里写过检索分词，规则是 **bigram 滑窗**（`tokenize.py`，零依赖、不用 jieba）。
这里复用同一套分词思路，构造查询词：

```
取触发句
  └─ bigram 分词 → 过滤停用词 → 有实义实体吗？
       ├─ 有 → 用「该句」做 query ✅
       └─ 没有 → 补上文 3 句，再拆
                  ├─ 有 → 用「这 4 句」做 query ✅
                  └─ 没有 → 继续补，最多到 8 句
                             ├─ 有 → recall ✅
                             └─ 8 句仍没有 → **放弃本次 recall**
```

**为什么不是无脑拼全部**：查询越长，向量越"平均"，反而召不回具体的事。
4~8 句是"够具体又不发散"的区间。

### 实体判定（这是唯一需要新造的东西）

amarantine 有 bigram 分词和 `match_entities(a, b)`（两个实体互比），
但**没有**「从一段文本里抽出已知实体」的接口。

所以插件侧实现一个轻量判定：

```js
function hasEntity(text, knownEntities) {
  const tokens = bigramTokens(text)          // 与 amarantine 同规则
    .filter(t => !STOPWORDS.has(t));         // 去掉「的了是吗啊」等
  if (knownEntities.size > 0) {
    return tokens.some(t => knownEntities.has(t));
  }
  // 已知实体集为空时退化为启发式：存在 ≥2 字的实义词
  return tokens.some(t => t.length >= 2 && !STOPWORDS.has(t));
}
```

| 依据 | 说明 |
|---|---|
| **bigram 分词** | 复用 amarantine `tokenize.py` 的规则（CJK 相邻 2 字滑窗） |
| **停用词表** | 内置 ~50 个（的/了/吗/呢/啊/我/你/他…） |
| **已知实体集合** | 可选。从历次 recall 结果里累积维护；为空时用启发式 |

> ⚠️ 这是本 spec 最"软"的一块。真实效果必须用群里的语料验证，
> 可能需要调整停用词和长度阈值。

### 多 memory 并存：全 recall + 合并

一个群可能同时挂 `amarantine`（主人记忆）和 `memory`（群知识图谱）。
按 `mcpAllow` 顺序依次 recall，结果：

1. **分段标注来源**（让模型知道哪条来自哪个库）
2. **去重**（完全相同或编辑距离极近的条目只留一条）
3. **按相关度排序**，超长截断

### 技术路径：`ctx.tools.execute()`（已实测可行）

桥接作为 Host 插件，可以直接执行 MCP 工具：

```js
const r = await ctx.tools.execute({
  calls: [{
    type: 'tool-call',
    id: 'recall-1',
    name: 'mcp__amarantine__memory_recall',
    arguments: JSON.stringify({ query, token_budget: 800 }),
  }],
  signal: AbortSignal.timeout(300),
  agent,                     // 带上 agent，走它的 guard
});
```

**实测结果（2026-11-23，见 `docs/probe-tools.md`）**：

| 项 | 结果 |
|---|---|
| 执行 MCP 工具 | ✅ 真的跑通，`amarantine recall` 返回了真实记忆 |
| 写 Session 事件 | ❌ **不写**（seq 0→0，事件列表为空） |
| 返回结构 | `results[0].result = { isError, content, value?/error? }` |
| 不存在的工具 | 返回 `isError:true` + `UNKNOWN_TOOL`，**不抛异常** |
| 参数非法 | 返回 `isError:true` + 错误消息，**不抛异常** |

> ⚠️ 因为错误是**结果**而不是异常，调用方必须**显式检查 `isError`**，否则会把错误文本当记忆注入。

### 注入形态

塞进**隐藏层 user**（与群聊记录同一条，屏幕看不到）：

```
【群聊记录】
  张三：上次那个报告交了吗
【相关记忆】
  · [amarantine] 主人周五要交 Q4 报告，目前进度 60%
  · [memory] 主人讨厌柿子
【现在】张三 @ 了你
```

### 四道成本闸

| 闸 | 值 | 作用 |
|---|---|---|
| **时机闸** | 三个开关（默认只「被点名 / 私聊」） | 绝大多数轮不触发；可配 |
| **超时闸** | 实测 P95 × 2（预计 3~5 秒） | 只防「真的挂了」；超时 fail-open，不阻塞回合 |
| **长度闸** | 总 ≤400 字符 | 防止记忆膨胀 |
| **节流闸** | 同会话 60s 内最多一次 | 连发消息不重复查 |

### 对缓存的影响

recall 结果会被**塞进隐藏层 user 的新节点**（末尾追加），不影响前缀缓存。
但如果它被塞进"已有节点"（替换），就会破坏缓存 —— **所以必须是 append，不能 replace**。

> ✅ **2026-11-30 主人纠正了一个拍脑袋的设计**：
> 原设计把 recall 超时闸定成 300ms，理由是「不能拖慢回合」。但群聊里**没有人在计时** ——
> 真人回一句要几秒到几分钟，机器人多花 1.2 秒毫无感觉；而且 recall 走 WSL+Python 是外部服务，
> 慢起来只能接受。**所以 300ms 硬门槛废除，也不需要两段式架构。**
> 超时闸改成「实测 P95 × 2」，只用来防挂死。
> 详见 [requirements.md](./requirements.md) 的「关于 recall 延迟」一节。

## Plan

### P0 — 骨架（阻塞项已验证，可直接开工）

- [x] **验证 `ctx.tools.execute()` 不写 Session 事件** ✅ 2026-11-23 探针通过
- [ ] 单 memory 的 recall 调用打通
- [ ] **显式检查 `isError`**（错误是结果不是异常，不检查会把错误文本当记忆注入）
- [ ] 超时与异常不阻塞回合（fail-open）

### P1 — 查询词与实体判定

- [ ] `bigramTokens()` 与 amarantine 同规则
- [ ] 停用词表（~50 个）
- [ ] `hasEntity()` 启发式 + 已知实体集合
- [ ] 分层扩充：1 句 → 4 句 → 8 句 → 放弃

### P2 — 多 memory 与注入

- [ ] 多 memory 全 recall + 分段 + 去重
- [ ] 拼进隐藏层 user（append，不 replace）
- [ ] 四道成本闸

## Test

- [ ] 被 @ 时触发了 recall；概率唤醒时不触发
- [ ] 单句含实体 → 只用该句；不含 → 补到 4 句；8 句仍无 → 不 recall
- [ ] 两个 memory 的结果都出现且按来源分段
- [ ] recall 超时（P95 × 2）后回合正常继续（fail-open）
- [ ] 连续两条消息 60s 内只 recall 一次
- [ ] recall 结果**不产生** `tool/result` 事件（或产生但已确认可接受）
- [ ] 注入后前缀缓存命中率不下降（append 不 replace）
- [ ] memory 不可用时不影响正常回复

## Notes

### 已确认（探针实测）

| 项 | 结果 |
|---|---|
| amarantine 分词规则 | bigram 滑窗，CJK 相邻 2 字，零依赖（`tokenize.py`） |
| amarantine 有 `match_entities(a,b)` | 但**没有**「从文本抽已知实体」的接口 |
| `ctx.tools.execute()` 可执行 MCP 工具 | ✅ 实测 `amarantine recall` 返回真实记忆 |
| `ctx.tools.execute()` 写 Session 事件 | ❌ **不写**（seq 0→0，事件空）—— 不会污染上下文 |
| 错误返回形态 | `isError:true` 在结果里，**不抛异常** |

### 待验证

1. **实体判定准确率**：需要真实群聊语料，停用词/长度阈值可能要调
2. ~~recall 的实际延迟~~ → **已有结论（2026-11-30）**：延迟本身不是风险，
   群聊里没人计 300ms 的账。超时闸改成「P95 × 2」只防挂死。
   **仍需量**（Task 0.1），但目的只是定一个宽松上限，不是判断可行性。
3. **`signal` 超时是否真的中断 MCP 调用**：`AbortSignal.timeout` 对 stdio MCP 的生效情况未测

> 第 2 条曾经的担忧（「1s+ 就要改两段式」）**作废** —— 单段 await 就够，
> 群聊的延迟容忍度远大于 1~2 秒。

### 备选方案（已否决）

| 方案 | 否决原因 |
|---|---|
| 让 LLM 自己调 recall | 正是要消除的行为 |
| 每轮都 recall | 用户明确：装死时不需要 |
| 用全部历史消息做 query | 向量平均化，召不回具体事件 |
| 把 memory 全量数据常驻注入 | token 爆炸，且与缓存冲突 |
