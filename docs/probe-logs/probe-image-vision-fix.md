# 2026-11-25 紧急修复：机器人看不到群里的图片

> 端到端真机证据。commit `01250ba`。

## 现象

群里发图，机器人回：

> 除了图啥也没有啊
> 我这边啥都看不到，你就文字说吧
> 我瞎，天生的

## 根因（两处，缺一不可）

### ① `toInbound` 把图片 URL 丢了

`src/transport/snowluma.js`：

```js
} else if (seg?.type === 'image') {
  text += '[图片]';          // ← 只拼了占位文字
}
```

OneBot v11 的图片段带 `data.url`，但代码只留了 `[图片]` 占位符。
模型收到的就是纯文字「[图片]」—— 它当然说看不到。

### ② `message.content` 只有文本

`index.js`：

```js
content: [{ type: 'text', text: finalText }],   // ← 从来没塞过图片块
```

就算 URL 拿到了，也没地方放。

### ③ 顺带发现的隐患

```js
if (!msg.text) return;   // 纯图片消息会被直接丢掉
```

如果某条消息只有图片段、transport 又没拼占位符，图就被吞了。

## 修复

| 位置 | 改动 |
|---|---|
| `src/transport/snowluma.js` | 收集 `seg.data.url ?? file ?? path`，只收 http(s)，放进 `msg.images: [{url}]` |
| `index.js` | 下载 → `attachments.saveImage` → `content: [...imageBlocks, {type:'text'}]` |
| `index.js` | 早退条件改成「既没文字也没图片才跳过」 |

**两道前提检查**（不静默降级）：

- `ctx.get('attachments')` 不可用 → 日志说「只能当文字处理」
- `probeVision()` 不 ready → 日志说「当前模型看不了图（code：原因），想让它看图就在配置里选支持图片的模型」

**最多 4 张**：防一次甩 20 张把上下文和钱包打穿。
**单张失败只跳过这张**，不影响其它张和文字。

## 真机证据

### 视觉前提

```
GET /qq-bridge/sticker
  vision.ready = true
  model = hongwang / deepseek-flash
  reason = 模型支持图片，attachments 可用
```

### 下载链路（真实 QQ 图床）

```
✅ 下载成功  mediaType: image/png  bytes: 388649  魔数: PNG
```

### **端到端（用户发图 → 模型看到）**

服务端日志原文：

```
[qq-bridge] [in] 2751722562 private:505456846 from 505456846 at=false "[图片]"
[qq-bridge] [2751722562:private:505456846] 唤醒原因：private
[qq-bridge] [2751722562:private:505456846] 已把 1 张图交给模型（模型 deepseek-flash）   ★
[qq-bridge] [2751722562:private:505456846] 唤醒（private）→ followup
[qq-bridge] [turn] 收敛：seq=226 消息=56 末条=assistant
[qq-bridge] [2751722562:private:505456846] turn 结束：completed，耗时 2025ms，session.seq 218 → 226
[qq-bridge] [2751722562:private:505456846] 已回复 1 条 / 23 字
```

`★` 那行是本次修复新增的日志。主人确认「好了看见了」。

## 单测

`test/inbound.test.mjs` **14 passed**：

- 单个/多个图片段的 URL 都被收集（按顺序）
- `url` 缺失时退回 `file` / `path`
- 只接受 http(s)（`file://` / 本地路径 / `data:` 都不收）
- 没有图片时 `images` 是**空数组**（下游靠 length 判断）
- 原有行为不破（@、私聊 scope、群 scope）
- 内网地址在 `toInbound` 层**不拦**（职责归下载层的 `checkImageUrl`，这里只做格式过滤）

## 顺带发现（未修，记录待办）

日志里 `[quick] 该账号没有可用表情分类` 出现得很频繁，但表情库实际有
16 张、已分类 9 张。原因是 `config.sticker.enabled` 默认 `false` ——
不是 bug，是表情系统总开关没开。

但**日志文案不够准**：把「库为空 / 分类下没图 / 总开关关闭」三种原因混成一句，
排查时得自己去翻配置。改进方向：日志里直接说明是哪一种。
