---
status: planned
created: 2026-11-23
priority: medium
parent: '001'
tags:
- plugin
- sticker
- subagent
---

# 005 表情初始化：文本分类 + 子代理视觉兜底

> **Status**: planned · **Priority**: medium · **Created**: 2026-11-23
> **Parent**: [001 dsh-qq-bridge](../001-dsh-qq-bridge-plugin/README.md)（机制 5 的展开）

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

1. 有 desc 的：文本分类（快、省）
2. 空 desc 的：**init 后第一个 session 起来时，用子代理看图归类**
3. 归不进的：留在「其他」，不参与自动发表情（安全兜底）

## Design

### 两阶段 init

```
阶段 1（同步，init 时）：文本分类
  有 desc 的表情 → LLM 批量归到 7 类
  归属「其他」的 + 空 desc 的 → 进待处理队列

阶段 2（异步，首个 session 时）：视觉分类
  待处理队列 → 子代理看图 → 归到 7 类
  失败 / 超时 / 看不懂 → 留「其他」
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
            category: { enum: ['典','孝','急','乐','绷','麻','草','其他'] },
            note: { type: 'string' },    // 一句话描述，写回 localNote
          },
          required: ['id', 'category'],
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
// result.structured → { assignments: [...] }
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

### 写回与锚点

归类完成后：

1. 写 `sticker.category` + `sticker.note`（`localNote`，不改 QQ 官方 desc）
2. **重算该类的 `category_anchor`**（新样本进入均值）
3. 若某类仍为空 → 该类不参与自动发表情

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
