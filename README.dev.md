# 🐟 dsh-qq-bridge（开发文档）

> 面向开发/维护：设计取舍、架构、探针结果与内部机制。
> 用户配置、首次接入与全部配置字段说明见 **[README.md](README.md)**。

> **把 QQ 群聊接进 DeepSeek Harness，让 LLM 只说一句话**

**状态** 设计阶段 · **Spec** 2 份 · **探针** 3/3 通过

---

## 一句话

> **把「什么时候该说话、说什么、发哪个表情」全部从 LLM 手里拿走，交给代码。
> LLM 只做一件事：看着聊天记录，说一句话。**

---

## 为什么要重写

上一代 `qq-bridge`（已归档，单文件 `bridge.js` 12,715 行）是个**外部进程**：131 个 HTTP 端点、33 个 MCP 工具、HTTP + Cookie 认证。
它跑得起来，但代价是实打实的：

| 指标 | 实测值 | 成因 |
|---|---|---|
| 每会话固定前缀 | **≈50.4k token** | 33 工具 schema 7.9k + 人设 + 唤醒模板 |
| 每轮 LLM 往返 | **9.6 步** | LLM 要自己决定回不回、读消息、选表情、发消息、mark_read、设唤醒 |
| 每轮延迟 | **14 秒** | ≈1.5s/步 × 9.6 步 |
| 唤醒提示词重复率 | **64%** | 13 段手写死字面量逐字重发（22 条共 72,792 字符，46,844 是重复） |
| 工具 schema 浪费 | **4.0k token** | 19/33 工具在 229 次调用窗口内 **0 调用** |
| compaction | **从未生效** | 会话从 50k 单调涨到 138k，130 步内 0 次回落 |

**结论：让模型做调度，是把最贵的资源花在最不该花的地方。**

---

## 三个核心设计

### ① 零工具 LLM

```
┌─ 旧方案 ────────────────┐      ┌─ 新方案 ──────────────┐
│ 33 个工具 schema (7.9k)  │      │ 0 个工具 schema        │
│ LLM 决定调哪个           │  →   │ LLM 只输出文本         │
│ 9.6 步 / 14 秒           │      │ 1 步 / 2~3 秒          │
└─────────────────────────┘      └───────────────────────┘
```

工具调用→全部改成**进程内代码调用**：桥接是 DSH Host 插件，直接持有
`ctx.sessions` / `ctx.agentPresets` / `ctx.tools` / `ctx.settings`。
不再有 HTTP 认证、Cookie 铸造、端口发现、令牌传递。

### ② 决策全部下沉到代码

| 决策 | 旧方案 | 新方案 |
|---|---|---|
| 要不要回 | LLM 自己判断 | **代码短路判定**（@ / 名字 / 关键词 / 概率） |
| 发哪个表情 | LLM 读 500 字符策略再挑 | **代码向量检索**，高置信度直发，低置信度给 3 个编号 |
| 已读到哪 | LLM 调 `mark_read` | **代码自己维护水位** |
| 什么时候被唤醒 | LLM 调 `set_wake_config` | **代码按配置判定** |
| 上下文压缩 | 依赖 compaction（实测从未触发） | **代码按阈值压缩** |

**唤醒 = 必说**：没有「醒了但不说话」这个配置项。想安静就关掉触发源，而不是让模型装死。

### ③ 双层消息：屏幕看不见的上下文

这是最有意思的一层。DSH 的 `surface.ts` 里写得很清楚：

> *"Append-origin events are that transcript's durable source material;
> **replacement copies stay model-only**."*

翻译：**UI 只渲染 append 进来的原版；replace 出来的副本只有模型看得见。**

于是可以这样：

```
[system]  soul 人设卡 + 极简 prefix

[user·隐藏]  【群聊记录】
             张三：今天好热
             李四：是啊 36 度
             ├─ append 空 content  →  屏幕看到「空」
             └─ replace 成记录     →  模型看到完整记录 ✅

[user·可见]  【现在】@你：芙芙在吗
             └─ append 正常内容    →  两边都看得到

[assistant]  回复
```

**屏幕清爽，模型完整。** 而且隐藏层是 `user`，可以随时压缩。

---

## 技术亮点（都是实测，不是推测）

### 表情检索：两套，默认零依赖

```
写入：备注 → 中文 2-gram + 英文按词 → 倒排表（永远建）
            └─ 有 embedding 端点时，另算向量进 sqlite-vec（可选）

检索：无 embedding → 倒排 → TF-IDF → top-N
      有 embedding → 倒排粗筛 top-50 → 向量 KNN → (可选 reranker) → top-N
```

| 组件 | 实测结果 |
|---|---|
| `node:sqlite` + `loadExtension` | ✅ Node 24 内置，零原生依赖 |
| `sqlite-vec` 0.1.9 | ✅ `vec0.dll` 加载，KNN 距离 0 / 0.141 / 1.414 |
| FTS5 `unicode61` | ✅ 空格分词可命中 |
| FTS5 `trigram` | ❌ 该 Node 未编译 |
| `bge-m3` embedding | ✅ 1024 维，中文优化 |

### DSH Session 注入能力矩阵（探针实测）

| role | append | replace（单条/范围） |
|---|---|---|
| `assistant` | ✅ | ❌ 硬约束 |
| `user` | ✅ | ✅ **3→2 真压缩** |
| `developer` | ✅ | ✅ |
| `system` | ✅ | ⚠️ node 0 是 system prompt |

`assistant` 不能 replace 的报错原文：

```
assistant/message embeds its source stream and cannot carry sourceEventSeqs
```

原因：`replace` 必须带 `sourceEventSeqs` 覆盖每个被遮蔽节点，
而 `assistant/message` 的类型把它声明为 `never`（自带 provider stream）。
**两头堵死，绕不过。** 这就是为什么上下文必须用 `user` 承载。

### 其他实测

```
turn=999 step=999 也能 append        ← 无递增校验
删掉 stream 字段仍能 append           ← stream 可省
空 content 允许                       ← 双层方案的基石
agentPresets.select 仅首次 turn 前可换  ← 拆成「账号级加载 / 会话级可见」两级
tools.restrict({allow,deny})         ← 按 agent scope，立即生效，三层对齐
conversation.view slot               ← scope:session，注册 order:20 即排在「轨迹」后面
```

---

## 架构

```
QQ ──WS──► SnowLuma ──WS/HTTP──► DSH 进程
              (多账号)              │
                                    └─► dsh-qq-bridge 插件（进程内）
                                           │
                                           ├─ 决策层（纯代码）
                                           │    · 唤醒判定   · 表情检索
                                           │    · mark_read  · 唤醒配置
                                           │    · 摘要压缩
                                           │
                                           └─ 直接调用（无 HTTP 认证）
                                                ctx.sessions.append()
                                                ctx.agentPresets.register()
                                                ctx.settings / ctx.tools

bge-m3（可选）──► 表情向量化 / 话题召回


机器人账号 A（昵称a，2751…）→ Workspace【昵称a（2751…）】
    ├─ Session【群X（485490399）】
    └─ Session【群Y（995137175）】
机器人账号 B（昵称b，xxxx…）→ Workspace【昵称b（xxxx…）】
    └─ Session【群X（485490399）】  ← 同群、不同工作区、不同工具集
```

---

## 配置

**全部在 DSH 插件配置页**，分两级：

| 层级 | 位置 | 控制什么 | 生效 |
|---|---|---|---|
| 全局 | DSH 设置页 | 默认值 | 保存即生效 |
| 账号 | 插件配置 | 加载哪些 MCP、连接参数 | 重建 preset |
| **会话** | **会话标签栏「轨迹」之后** | 唤醒词 / 概率 / 响应方式 / MCP 可见性 | **立即生效，不重建** |

会话级配置三层继承：`会话 ?? 账号 ?? 全局`，每行标注来源。

---

## 状态

```
✅ Spec 001  dsh-qq-bridge 架构（400 行）
✅ Spec 002  会话级配置视图（400 行）
✅ Spec 003  MCP 技能提示 + 工具开关（346 行）
✅ Spec 004  Memory recall 主动注入（234 行）
✅ Spec 005  表情初始化（298 行）
✅ Spec 006  连接层保险（234 行）
✅ Spec 007  配置体验（262 行）
✅ Spec 008  故障降级（238 行）
✅ 探针 ×6   SQLite / 向量 / Session 注入 / tools.execute / restrict / skill

🚧 P0  最小闭环
   ✅ 插件骨架（package.json + cordis.patch.yml + Config + apply）
   ✅ 薄 Transport（SnowLuma WS + HTTP，含 token 自动发现）
   ✅ 唤醒判定（@ / 关键词 / 概率 / 冷却 / 白名单）+ 17 个单测
   ✅ 零工具（agent/created 时 restrict allow:[]）
   ✅ 双层隐藏消息（append 空 + replace）+ 10 个单测
   ✅ 端到端跑通：群里 @ 它 → **1252ms 回了一句话**
   ✅ 故障上报与紧急联络（008）+ 13 个单测
   ⬜ 上下文压缩（机制 4）
⬜ P1  表情 + 上下文压缩
⬜ P2  多账号 + 每账号工具集
⬜ P3  配置页 + 向导 + 富交互
```

**测试**：`npm test` → 40 pass / 0 fail（唤醒 17 / 双层 10 / 故障 13）

## 实测结果（2026-11-23，独立 profile `qqtest`）

```
[agent] qqtest-g-914841492 工具已收紧：零工具
[group:914841492] 唤醒（atMention）→ followup
[turn] 收敛：seq=47 消息=11
[group:914841492] turn 结束：completed，耗时 1252ms
[group:914841492] 已回复 13 字
```

| 设计目标 | 实测 |
|---|---|
| 单轮 1 步零工具 | ✅ |
| 响应 2~3s | ✅ **1252ms** |
| 唤醒必说 | ✅ |
| 双层隐藏消息 | ✅ |

## 文档

| 文档 | 内容 |
|---|---|
| [specs/001-dsh-qq-bridge-plugin](specs/001-dsh-qq-bridge-plugin/) | 主架构：双层消息、零工具、表情检索、多账号 |
| [specs/002-session-config-view](specs/002-session-config-view/) | 会话配置页：Slot 契约、三层继承、MCP 两级控制 |
| [specs/003-mcp-skill-hints](specs/003-mcp-skill-hints/) | MCP 会话级技能提示：叠加层、安全约束、篇幅控制 |
| [specs/004-memory-recall-injection](specs/004-memory-recall-injection/) | Memory recall 主动注入：实体驱动查询、四道成本闸 |
| [specs/005-sticker-init-classify](specs/005-sticker-init-classify/) | 表情初始化：文本分类 + 子代理视觉兜底 |
| [specs/006-transport-adapter](specs/006-transport-adapter/) | 连接层保险：薄抽象留着，SnowLuma 是主线，官方只作后路 |
| [specs/007-config-ux](specs/007-config-ux/) | 配置体验：从 JSON 到人话（向导 + 自然语言控件） |
| [specs/008-fault-degradation](specs/008-fault-degradation/) | 故障降级与紧急联络（不当众出丑） |
| [specs/009-fault-visibility](specs/009-fault-visibility/) | 故障可见性：会话名 ⚠️ 前缀 + 配置页置顶 |
| [docs/cache-analysis.md](docs/cache-analysis.md) | 缓存命中率与 token 成本账（新旧对比） |
| [docs/latency-analysis.md](docs/latency-analysis.md) | 响应延迟推算：新版 3~5.6s，旧版 14s |
| [docs/probe-2026-11-23.md](docs/probe-2026-11-23.md) | 三份探针的完整结果与错误原文 |
| [docs/probe-logs/](docs/probe-logs/) | 原始日志 |

---

**让 LLM 做它最擅长的事：说话。**
