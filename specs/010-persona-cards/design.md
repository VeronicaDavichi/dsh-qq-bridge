# Design: 人设卡

> Related: [requirements.md](./requirements.md)

## Context

人设现在是 `llm.personaPrefix` 一个多行文本框。想试两种风格只能覆盖旧的，
换回去要凭记忆。本 Spec 把它改成**多份命名 markdown 文件**。

**与 007 的关系**：007 负责「配置怎么渲染」，本 Spec 负责「人设这一栏的数据形态」。
007 已经建好了 `/qq-bridge/config` 的读写通路和 schema→控件渲染器，
这里加一个 `persona` 配置组 + 三个卡片管理路由，复用它那套。

## Goals / Non-Goals

**Goals:** md 文件落盘 · 可命名 · 1 张自动多张必选 · 账号级可覆盖 · 配置页横向展示
**Non-Goals:** 模板库 · 版本历史（用 git）· 可视化编辑器 · 旧数据迁移

## Architecture

### 存储位置

```
<profileDir>/qq-bridge/personas/
    ├─ 毒舌鱼.md
    ├─ 正经助手.md
    └─ 群里的沙雕.md
```

**为什么是 profileDir 而不是插件目录**：

插件在 profile 里是 **symlink** 指向 `E:\NodeProjects\dsh-qq-bridge`。
如果人设放插件目录，`qqtest` 和 `desktop` 两个 profile 会共享同一批文件 ——
在测试 profile 里建一张卡，正式 profile 里也会冒出来。那是污染。

配置本来就写在 profile 里，人设跟着配置走才一致。

**为什么是文件不是 SQLite**：

| | md 文件 | SQLite |
|---|---|---|
| 用编辑器直接改 | ✅ | ❌ |
| git 跟踪改动 | ✅ | ❌（二进制） |
| 发给别人 / 备份 | ✅ 一个文件 | 要导出 |
| 结构化查询 | ❌（不需要） | ✅ |

人设是「作品」不是「数据」，文件形态更贴合。

### 命名与安全

用户输入的名字 → 文件名：

```
'毒舌鱼'        → 毒舌鱼.md
'我的/人设'     → 我的人设.md      （去掉路径分隔符）
'../../etc/x'   → ...etcx.md       （去掉点与分隔符，落不到目录外）
'   '           → 拒绝（空）
'a'.repeat(100) → 截断到 64 字符
```

实现要点：

1. 先 trim
2. 去掉 `/ \ : * ? " < > |` 和 `.` 开头的危险组合
3. 合并连续空白
4. 截断 64 字符
5. 结果为空 → 拒绝
6. 最终路径必须 `resolve()` 后仍以 `personas/` 开头（双保险防穿越）

**同名不覆盖**：保存已有卡片走「编辑」路径（明确指定旧名），
新建时撞名直接报错 —— 静默覆盖会让人丢了辛苦写的东西。

### 加载优先级

```
① accounts[].personaCard          账号级指定（多账号各演一个）
② persona.defaultName             全局默认（「初选」就是这个）
③ 目录里恰好 1 张 → 自动用它
④ llm.personaPrefix               手写临时兜底（还没建卡片时用）
⑤ DEFAULT_PERSONA                 内置兜底（约 560 字）
```

**③ 为什么要单独一档**：只有一张卡片时逼用户再点一次「设为默认」是多余的。
但**多于一张就不能猜** —— 猜错的表现是「它说话语气不对」，用户极难排查。

### 「多张但没选」的处理

这是本 Spec 最重要的行为决策：

- **不**偷偷用第一张
- 用 `DEFAULT_PERSONA` 兜底
- 在 `/qq-bridge/health` 的 `config` 段里报 `warn`
- 配置页人设区标红：「有 3 张人设，但还没选默认」

宁可用一个中性的内置人设，也不要让人以为在用 A 其实在用 B。

### 配置改动

```js
persona: z.object({
  defaultName: z.string().default('')
    .description('默认人设卡片名。留空 = 只有一张时自动用那张；多张时必须选。'),
}).extra('volatile', true)

accounts: z.array(z.object({
  ...
  personaCard: z.string().default('')
    .description('这个账号用哪张人设卡片。留空 = 用全局默认。'),
  // personPrefix 删除（不做旧数据兼容）
}))
```

### API（复用 007 的通路）

在 `/qq-bridge/` 下新增三条，风格与 `/config` 一致：

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/qq-bridge/personas` | 列出所有卡片 `[{ name, bytes, updatedAt, isDefault }]` |
| GET | `/qq-bridge/personas/:name` | 读一张卡的正文（纯文本） |
| POST | `/qq-bridge/personas` | `{ name, content, renameFrom? }` → 保存/改名 |
| DELETE | `/qq-bridge/personas/:name` | 删除 |

**为什么不做成 `/config` 的一部分**：卡片正文可能有几 KB，
塞进配置的 JSON 里会让每次刷新配置都拖着全部人设正文。分开更轻。

### 配置页 UI

```
┌─────────────────────────────────────────────┐
│ 全局人设                    [+ 新建人设]     │
├─────────────────────────────────────────────┤
│ 已保存（3 张，默认：毒舌鱼）                  │
│ ┌────────┐ ┌──────────┐ ┌──────────┐        │
│ │毒舌鱼 ★│ │正经助手   │ │群里的沙雕 │        │
│ │1.2KB   │ │0.8KB     │ │2.1KB     │        │
│ └────────┘ └──────────┘ └──────────┘        │
├─────────────────────────────────────────────┤
│ 名字 [毒舌鱼            ]                    │
│ ┌─────────────────────────────────────────┐ │
│ │ # 你是一条毒舌的鱼                        │ │
│ │ 说话冲，但不恶毒…                          │ │
│ │                                         │ │
│ │                          (min 200px 高)  │ │
│ └─────────────────────────────────────────┘ │
│ [保存]  [设为默认]  [删除]                    │
└─────────────────────────────────────────────┘
```

- 卡片横向排列（`flex-wrap`），当前默认那张带 ★
- 点卡片 → 内容载入下方编辑区
- 编辑区 `min-height: 200px`、`resize: vertical`、等宽字体（markdown 源文）
- 只有 1 张时显示「只有一张，已自动使用」，不显示「设为默认」

## Atomic write

保存用「临时文件 + rename」：

```js
const tmp = `${file}.${process.pid}.tmp`;
await fs.writeFile(tmp, content, 'utf8');
await fs.rename(tmp, file);
```

`rename` 在同一文件系统内是原子的，避免写一半断电留下半个文件。

## Testing Strategy

- **Unit**（`test/persona-cards.test.mjs`）：
  命名安全化（穿越 / 空 / 超长 / 重复）、初选规则（0/1/多张）、
  加载优先级五层、原子写入后内容一致
- **E2E**（`e2e/qq-bridge-persona.spec.ts`）：
  配置页横向列表出现 → 新建一张 → 保存后列表 +1 → 点开能载入 → 删除后 -1
- **手工**：用 VS Code 改 `.md` → 重启 → 生效

**没有视觉对照**：本 Spec 无 UI 原型，按 DSH 控件惯例实现。

## Decisions & Trade-offs

| Decision | Rationale | Trade-off |
|---|---|---|
| md 文件而非 SQLite | 用户要能直接编辑、git 跟踪 | 没有事务/并发保护（单用户场景够） |
| 放 profileDir | 防止多 profile 互相污染 | 换 profile 时人设不跟着走 |
| 多张必选不猜 | 猜错的表现极难排查 | 多一步操作 |
| 同名不覆盖 | 静默覆盖会丢作品 | 改名要显式走「renameFrom」 |
| 卡片正文不走 `/config` | 配置刷新不必拖全部正文 | 多三条路由 |
| 保留 `llm.personaPrefix` | 快速试一句话不必先建文件 | 多一个优先级层次要讲清 |
