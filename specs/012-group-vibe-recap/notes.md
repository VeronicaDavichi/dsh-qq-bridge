# 012 探针笔记

> 记录 Phase 0 的三条前提验证结论。**做实现前必须先填这张表** ——
> 这些是「我以为」和「实际」的差别最容易出事的地方。

## 0.1 QQ 历史消息 API

| 项 | 结论 | 证据 |
|---|---|---|
| 接口名 | `get_group_msg_history` | 2026-11-26 手工 curl 通过 |
| 请求参数 | `{ group_id, count }` | 同上 |
| 返回路径 | `data.messages[]`（**是对象里的数组，不是 `data` 直接是数组**） | 第一次探针误判成 1 条，就是这个坑 |
| 单条字段 | `time`(秒) / `user_id` / `message_id` / `message_seq` / `message[{type,data}]` / `raw_message` / `sender{user_id,nickname,card,role}` | 同上 |
| **`count` 上限** | 待测 | — |
| **返回顺序**（最新N条 vs 最老N条） | 待测 | — |
| 是否支持游标/倒序 | 待测 | — |
| 失败形态 | 待测（retcode 非 0 还是 HTTP 非 200？） | — |

## 0.2 「无人设小调用」的最小可行参数

| 项 | 结论 | 证据 |
|---|---|---|
| 现有 `quickDecide` 用不用 QQ 人设 | 待测（看 `buildQuickSystem` 是否只拼分类，不注入人设） | — |
| `maxTokens=200` 能否稳定出 3 行 | 待测 | — |
| `timeoutMs=3000` 够不够 | 待测 | — |
| 输出格式遵循度 | 待测（要求 `气氛: … / 话题: …` 时的实际稳定性） | — |

## 0.3 休眠的自动化验证

| 项 | 结论 |
|---|---|
| 休眠是时间条件，E2E 等不起 | 需要「回拨 `lastActivityAt`」的测试钩子 |
| 钩子生效条件 | 仅 `dryRun === true` 或 `recap.debugForce === true` |
| 钩子能力边界 | **只读诊断 + 回拨内存值**，不写库、不改配置、不影响其它会话 |
| 单测要求 | 断言「钩子关闭时无法回拨」 |

### 已确认的事实（来自本次探针）

- `POST /get_group_msg_history { group_id: 914841492, count: 10 }` 返回
  `{"status":"ok","retcode":0,"data":{"messages":[ … 10 条 … ]}}`
- 单条样例（真实）：
  ```json
  {"time":1795652903,"message_type":"group","message_id":-1626966126,
   "message_seq":768,"group_id":914841492,"group_name":"苏维埃社会主义共和国联盟",
   "user_id":505456846,"message":[{"type":"text","data":{"text":"123"}}],
   "raw_message":"123","sender":{"user_id":505456846,"nickname":"Veronica Davichi",
   "card":"苏维埃社会主义共和国联盟球","role":"owner"}}
  ```
- 结论：`time` 是**秒**，要 `*1000`；`sender.card` 是群名片，比 `nickname` 更适合展示。
