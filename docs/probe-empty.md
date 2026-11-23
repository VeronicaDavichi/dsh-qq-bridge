# 探针：空 content + replace 的双层技巧（2026-11-23）

> 目的：验证 001 机制 1 的「双层消息」—— 能否让一条 user 消息在**屏幕上不可见**、
> 但**模型看得到**完整内容。
> 方法：临时插件 `@local/qq-probe-empty`，五个场景对比。
> 原始日志：`docs/probe-logs/probe-empty.log`。探针用完即移除。

---

## 结论速查

| 场景 | deriveMessages | 分析 |
|---|---|---|
| A. append 空 content | 1 条（`contentBlocks=0`） | **空消息会进模型上下文** |
| B. append 占位「.」→ replace | 1 条，内容=真实内容 | ✅ 可行，但屏幕会显示「.」 |
| C. append 空 → replace | 1 条，内容=真实内容 | ✅ **目标方案成立** |
| D. 空 + 正常混排 | 2 条（1 空 + 1 正常） | 空消息占位 |
| E. 连续两条空 | 2 条（两条都空） | 空消息会累积 |

---

## 关键发现

### ✅ replace 会遮蔽旧节点

场景 C 的实际数据：

```
append 空:      seq=0   nodes=[0]   deriveMessages=1  (contentBlocks=0)
replace 成真实:  seq=1   nodes=[1]   deriveMessages=1  (真实内容)
```

`nodes` 从 `[0]` 变成 `[1]` —— **旧节点 0 被遮蔽，模型只看到 replace 后的版本**。

这正是双层方案要的：屏幕侧保留 append 的空版本，模型侧看到 replace 的真实内容。

### ⚠️ 但空消息本身会进 deriveMessages

场景 A/D/E 显示，`append(空 content)` 会产生一条 `contentBlocks=0` 的消息，
**模型能看到它**（虽然内容为空）。

所以：

- 「append 空」与「replace」**必须成对执行**
- 如果只 append 空不 replace，模型上下文里就留一条空消息
- 连续空消息会累积（场景 E）

### ❓ UI 侧仍未确认

探针只能看模型侧。UI 渲染的是 **append-origin 事件**（源码：`replacement copies stay model-only`），
所以屏幕看到的是「空 content 的那条」。

**空 content 在 Chat 面板里渲染成什么，仍需实机观察**：

- 完全不显示 → 最理想
- 显示空气泡 → 可接受，但建议改用极短占位符
- 显示报错/占位文字 → 必须处理

---

## 对设计的确认

| 设计点 | 状态 |
|---|---|
| 「屏幕看不到、模型看得到」的可行性 | ✅ 机制成立 |
| append 空 + replace 成真实内容 | ✅ 模型侧只有真实内容 |
| 必须成对执行 | ✅ 否则留下空消息 |
| UI 是否真看不见 | ⚠️ 待实机验证 |

## 实施约束

1. **成对事务**：`append(空)` 与 `replace(真实)` 必须在同一段逻辑里，中间不能失败
   （若 replace 失败，要能回滚或至少不留空消息）
2. **不要连续 append 空**：每条空都必须配对一次 replace
3. **备选方案**：若 UI 渲染空气泡不可接受，改用极短占位符（代价：屏幕上会看到那个字符）
