---
status: complete
created: 2026-11-23
completed: 2026-11-25
priority: medium
parent: '001'
tags:
- plugin
- sticker
- subagent
---

# 005 表情初始化：文本分类 + 子代理视觉兜底

> **Status**: complete（2026-11-25）· **Priority**: medium · **Created**: 2026-11-23
> **Parent**: [001 dsh-qq-bridge](../001-dsh-qq-bridge-plugin/README.md)（机制 5 的展开）
> **实现于**: [007 Phase 5](../007-config-ux/tasks.md) —— 见下方「实现记录」

## Overview

### 问题

机制 5 靠 `desc`（QQ 收藏表情的官方备注）把表情归到 7 类。
但实测 16 个收藏表情里**大量 desc 为空**：

```json
{ "id": "2751722562_...", "desc": "", "localNote": "", "tags": [] }
```

空 desc 的表情归不进任何类 → 用不上。

### 前置验证：空备注的表情能发出去吗？

**能。** 发送链路完全不看 `desc`：

```js
// findSticker：只按 id / resId / md5 / url 匹配
if (e.id === id || e.resId === id) return true;
if (e.md5 && e.md5 === md5) return true;

// sendStickerV2：只取 url
const url = entry.url;
if (!url) throw new Error(`表情 ${entry.id} 没有可发送的图片地址`);
// 下载 → base64 → 作为 image segment 发出
```

`desc` 只是**给模型看的说明**，不参与发送。所以「没备注 = 不能发」是误解。

### 目标

1. 有备注的：直接当场景描述用
2. 空备注的：**init 后第一个 session 起来时，用子代理看图生成场景描述**
3. 生成不出场景的：留「其他」，不参与自动发表情（安全兜底）

> **产出是「场景描述」而不是「类别」**——依据 001 机制 5 的实测修正：
> 16 张真实表情里「装傻/装死」占 37.5%，七字体系覆盖不了。
> 场景描述既能当检索键，又能给人核对。

## Design

### 两阶段 init

```
阶段 1（同步，init 时）：文本
  有备注的表情 → 备注即场景描述，直接入库
  空备注的 → 进待处理队列

阶段 2（异步，首个 session 时）：视觉
  待处理队列 → 子代理看图 → 生成一句话场景描述
  失败 / 超时 / 描述不出 → 留「其他」，不参与自动发表情
```

**为什么分两阶段**：
- 阶段 1 是纯文本，init 时同步做完，几秒内可用
- 阶段 2 要下载图片 + 跑视觉模型，慢且贵，**延迟到有 session 时再做**，不阻塞启动

### 阶段 2 的触发时机

```
init 完成
  └─ 若待处理队列非空 → 写标记 pendingVisionClassify = true
       ↓
首个 agent 创建（监听 agent/created）
  └─ 检查标记
       ├─ 未标记 → 什么都不做
       └─ 已标记 → 清标记，启动后台任务（不阻塞该轮对话）
```

**只跑一次**：标记清掉就不再触发。手动重跑走配置项或命令。

### 子代理契约（已实测确认）

```js
const act = await ctx.subagents.startActivation({
  provider: 'spawn',                    // 默认 provider 名（可被配置覆盖）
  label: '表情视觉归类',
  parent: currentAgent,                 // 从 agent/created 拿到
  prompt: [
    { type: 'text', text: 分类指令 },
    ...imageBlocks,                     // 最多 10 张一批
  ],
  outputSchema: {                       // 强制结构化输出
    type: 'object',
    properties: {
      assignments: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            scene: { type: 'string' },   // 一句话场景描述，如「装傻用，说不出话时发」
            tags: { type: 'array', items: { type: 'string' } },  // 可选粗标签
          },
          required: ['id', 'scene'],
        },
      },
    },
    required: ['assignments'],
  },
  agentOptions: { provider: 'hongwang', model: 'deepseek-flash' },  // 需视觉
  signal: AbortSignal.timeout(120_000),
  delivery: 'parent',
});

const result = await act.result;
// result.structured → { assignments: [{ id, scene, tags? }] }
```

**关键事实**（`dsh-subagent-spawn-in-process` 源码）：

| 项 | 值 |
|---|---|
| 默认 provider 名 | `'spawn'`（`Config.providerName` 默认值） |
| `outputSchema` 支持 | ✅ |
| `agentPreset` 支持 | ✅ |
| `inheritsParentContext` | **false** —— 子代理看不到父对话，干净 |

### 图片怎么送进子代理

```
① 下载表情图（复用 SSRF 防护 + 大小限制）
② ctx.attachments.saveImage({ 字节, mediaType, ... }) → ImageAttachmentRef
③ 作为 { type:'image', attachment: ref } 塞进 prompt
```

**不能直接给 URL**：子代理的模型不会去抓图，必须走 attachment。

### 成本控制

| 闸 | 值 | 说明 |
|---|---|---|
| 分批 | 10 张/批 | 一次子代理调用别塞太多图 |
| 总量 | 全部待处理，但可配上限 | 默认 50 张封顶 |
| 超时 | 120s/批 | 超时该批留「其他」 |
| 只跑一次 | 标记机制 | 不会反复烧钱 |
| 失败降级 | 单张失败不影响整批 | 逐张 try/catch |

### 写回与索引

生成后：

1. 写 `sticker.note`（场景描述，**主索引**）
2. 写 `sticker.tags[]`（可选粗标签，只做筛选/统计）
3. 写 `sticker.note_source`（`'auto'` = 视觉生成 / `'manual'` = 人工手写）
4. **不覆盖 QQ 官方 `remark`**（那是账号级元数据，只读）
5. 重算该表情的向量 → `sticker_vec`

> ⚠️ **`note_source` 是 2026-11-24 补的**（007 REQ-10 提出）。
> `note` 有两个来源（视觉生成 / 人工手写），不标来源就全量重算会**冲掉手写标注**。
> 所以 007 的「重建描述」只覆盖 `note_source='auto'`，`manual` 必须跳过。
> 迁移时已有行保守判为 `manual` —— 宁可不覆盖，也不能丢。

**空白图不是坏图**：实测 #02 是 43 字节的 GIF，是**故意的空白图**（用于「装死发空白」）。
有效性检查不能只看文件大小。

> 实测标注样本见 [docs/sticker-scene-labels.md](../../docs/sticker-scene-labels.md)，
> 包含 16 张真实表情的场景描述，可作为本功能的效果基准。

### 归类：本地词典规则（自托管，不调 LLM）

场景描述 → 标签，这一步**完全本地**，零成本、零延迟、可解释：

```
note（场景描述）→ 关键词匹配 → tags[]
```

**为什么不调 LLM**：

| 方案 | 成本 | 可解释 | 可调 |
|---|---|---|---|
| 调 LLM 分类 | 每张一次调用 | ❌ 黑盒 | ❌ 要改 prompt |
| **本地词典** | 0 | ✅ 看得见命中哪个词 | ✅ 加词就行 |

**默认词典**（从 16 张实测标注提炼，用户可增删）：

| 标签 | 触发词 |
|---|---|
| 围观 | 大佬 / 大神 / 厉害 / 膜拜 |
| 装傻 | 装傻 / 不懂 / 呆滞 / 无辜 / 装死 / 空白 |
| 乐 | 乐 / 好笑 / 看戏 / 吃瓜 / 幸灾乐祸 |
| 麻 | 无语 / 无奈 / 麻木 / 摊手 / 沉默 |
| 草 | 震惊 / 离谱 / 我草 / 惊了 |
| 急 | 生气 / 着急 / 抓狂 / 催 |
| 绷 | 忍不住 / 绷不住 / 笑死 |
| 典 | 经典 / 套路 / 说教 / 官方 |
| 孝 | 护主 / 洗地 / 维护 |
| 傲娇 | 傲娇 / 不服 / 嘴硬 |
| 摸鱼 | 上班 / 偷懒 / 无聊 / 躺平 |

**匹配规则**：

1. 子串匹配（简单可靠，不用分词）
2. 命中多个标签 → **全挂上**（多值）
3. 一个都没命中 → **不挂标签**，但 `note` 仍然有效（检索不依赖标签）
4. 用户可在配置里覆盖整个词典

> 「有黄色！」这类**题材**标签不在默认表里（跟情绪不同维度），留空即可 ——
> `note` 本身就是检索键，不需要标签也能命中。

### 两段式：先描述，后归类

```
① 视觉/手工 → note（场景描述）     ← 可调模型，也可人工写
② 本地词典  → tags[]               ← 纯本地，零依赖
```

**这样设计的好处**：即使哪天视觉模型不可用了，只要 note 有了，标签照样能算；
反过来，标签表改了，也不用重新看图。

### 为什么不在 init 时同步做

视觉分类要：
- 下载 N 张图（网络）
- 跑 N/10 次视觉模型调用（每次 3~5s）

**init 是启动路径，不能卡在这上面。** 延迟到首个 session，用后台任务跑，用户完全无感。

### 为什么用子代理而不是插件直接调 LLM

| 方案 | 问题 |
|---|---|
| 插件直接调 LLM | 要自己拼 messages、处理图片编码、解析 JSON、重试 |
| **子代理（spawn）** | 自带 agent loop + 结构化输出契约 + 独立上下文，一次调用拿结果 |

而且 `inheritsParentContext: false` ⇒ 不会污染当前会话。

## Plan

### P0

- [ ] init 阶段 1：有 desc 的文本分类（LLM 批量）
- [ ] 待处理队列 + `pendingVisionClassify` 标记持久化
- [ ] 监听首个 `agent/created` 触发阶段 2

### P1

- [ ] 图片下载 + `attachments.saveImage`
- [ ] `startActivation({ provider:'spawn', outputSchema, ... })`
- [ ] 结果写回 `category` / `note`
- [ ] 锚点重算

### P2

- [ ] 分批 / 超时 / 上限 / 失败降级
- [ ] 配置项：`visionClassify.enabled` / `maxItems` / `batchSize` / `timeoutMs`
- [ ] 手动重跑命令

## Test

- [ ] 空 desc 的表情在阶段 2 后获得分类
- [ ] 阶段 2 只跑一次（再创建 session 不重复触发）
- [ ] 子代理返回的 JSON 正确写回 DB
- [ ] 单张图下载失败不影响同批其它图
- [ ] 子代理超时 → 该批留「其他」，不阻塞后续
- [ ] `visionClassify.enabled=false` → 阶段 2 完全不跑
- [ ] 归类后该类锚点被更新，能参与检索
- [ ] 子代理看不到父会话内容（`inheritsParentContext: false`）

## Notes

### 已确认

| 项 | 结论 | 证据 |
|---|---|---|
| 空备注能否发送 | ✅ **能** | `findSticker` 只看 id/md5/url；`sendStickerV2` 只取 `url` |
| desc 的作用 | 仅面向模型说明 | 不参与发送链路 |
| spawn provider 名 | `'spawn'` | `Config.providerName` 默认值 |
| 支持结构化输出 | ✅ `outputSchema` | `capabilities.outputSchema = true` |
| 子代理隔离 | ✅ 看不到父对话 | `inheritsParentContext = false` |
| 图片传递 | 必须走 `attachments` | prompt 的 image block 需要 `ImageAttachmentRef` |

### 待验证

1. **视觉模型认不认这些梗类**：「典/孝/急」是中文网络梗，模型可能归类不准
2. **表情动图怎么处理**：GIF 的首帧够不够判断情绪
3. **`attachments.saveImage` 的尺寸限制**：表情图一般小，但要确认
4. **子代理的 `agentOptions` 能否指定视觉模型**：需确认 route 生效

### 备选方案（已否决）

| 方案 | 否决原因 |
|---|---|
| init 时同步做视觉分类 | 卡启动，用户等 30s+ |
| 用 URL 直接给模型 | 模型不会抓图，必须走 attachment |
| 让主会话的 LLM 顺手分类 | 污染对话上下文，且违背零工具 |
| 空备注的干脆不发 | 用户明确希望它们也能用 |

## 实现记录（2026-11-25）

**本 Spec 的三个目标已全部达成，但实现方式与原设计不同 —— 记在这里免得以后翻旧账。**

原设计：用**子代理**看图，init 后第一个 session 起来时批量标注。
实际实现：在 **007 的 Phase 5（表情维护）** 里直接调**视觉模型**，用户点按钮触发。

| 原目标 | 实际实现 | 位置 |
|---|---|---|
| 有备注的直接当场景描述用 | `qq_desc` 单独存一列，`note` 由视觉模型写（不混用） | `src/sticker-db.js` |
| 空备注的用子代理看图生成描述 | **直接调 `llm.stream` 带 image**，不经过子代理 | `src/sticker-describe.js` + `src/sticker-adapter.js` |
| 生成不出场景的留「其他」，不参与自动发表情 | 生成不出就**不写库**（保留空 note），空 note 不出现在可选分类里 | `src/sticker-lexicon.js` + `src/stickers.js` |

### 为什么没用子代理

1. 多一层代理 = 多一次 LLM 调用，16 张图要多花一倍钱
2. 子代理的产出（自然语言）还要再解析一次才能落库
3. 直接调视觉模型能**精确控制**「只覆盖 `note_source='auto'`，人工标注永不覆盖」

### 真机数据（2026-11-25，qqtest profile，真实账号 2751722562）

- 同步：16 张真实收藏表情（与本文档早期记录的 16 张一致）
- 重建描述：**22 秒，16/16 全部成功，0 失败**
- 重建分类：已分类 9/16，可选分类「乐 / 麻 / 装死」
- 人工标注保护：写 1 条 manual → 跑 redesc → `成功=15`（manual 那张被排除），内容一字未变

### 与原设计的其余差异

- 原设计提到的「七字体系（典孝急乐绷麻草）」实测覆盖不足，
  实际做成**五套可选组别**（抽象话 / 日常情绪 / 职场摸鱼 / 游戏开黑 / 二次元），
  因为「每个人收藏表情的习惯不一样」（主人 2026-11-24 的要求）
- 原设计的向量表（`sticker_vec`）**没做** —— 语料只有 16 条，倒排足够，
  加向量表是过度设计。真需要时另开 Spec。