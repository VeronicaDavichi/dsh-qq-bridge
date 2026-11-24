# 运维规范

> 本插件是 DSH 进程内插件，**没有独立进程**。运维 = 看 DSH 日志 + 查状态路由 +
> 必要时重启 QQ/SnowLuma。不做容器化、不上 Prometheus（除非显式开独立服务）。

## 故障分级

| 级别 | 含义 | 处理 | 通知紧急联络人 |
|---|---|---|---|
| `snowluma` | WS 断开 / `good=false` | 自动重连；`good=false` 需人工重启 QQ | ❌ |
| `llm` | 模型调用失败 | 自动重试下一轮；连续失败需看 provider 配置 | ✅ |
| `memory` | 记忆服务不可用 | 当作没记忆继续跑 | ❌ |
| `db` | SQLite 不可用 | 表情/游标停用，聊天继续 | ✅ |
| `embedding` | 向量服务不可用 | 退回倒排检索 | ✅ |

**通知策略**：
- 只在 `ok → down` **边沿**通知一次，避免重复轰炸
- 恢复通知**不节流**（宁可多报一次「好了」）
- 所有故障**绝不出现在 QQ 群里**

## 状态查询

```bash
# 健康快照（返回每组件状态 + 最近 10 条故障）
curl "http://127.0.0.1:<DSH端口>/qq-bridge/health?token=<DSH token>"

# 运行状态（每账号连接状态 + 群名单 + 会话数）
curl "http://127.0.0.1:<DSH端口>/qq-bridge/status?token=<DSH token>"
```

**注意**：DSH 的 token 每次重启会变。固定入口要么用 `dsh-reverse-proxy-gateway`，
要么开插件的 `server.enabled`（自带固定端口 + token）。

## 日志速查

统一前缀 `[qq-bridge]`，多账号带 `[<QQ>]`：

| 标记 | 看什么 |
|---|---|
| `[transport]` | 连没连上、重连退避到第几档 |
| `[in]` | **消息收到了吗**、为什么被忽略（白名单/唤醒） |
| `[turn]` | 本轮收敛了吗、耗时多少 |
| `[read]` | 读到几条消息、末条角色对不对 |
| `[compact]` | 压缩触发了吗、压了几条、估算剩余 |
| `[web]` | 状态路由挂上了吗 |
| `[fault]` | 什么故障、恢复了吗 |
| `[title]` / `[workspace]` | 命名与归组是否生效 |

**排查「消息没回复」的顺序**：
1. 有 `[in]` 吗？没有 ⇒ SnowLuma 没推过来（查 `good`）
2. 有 `[in] 不在白名单` 吗？⇒ 群号/私聊权限配错
3. 有 `[in] 未触发唤醒` 吗？⇒ 概率/冷却/关键词问题
4. 有 `[turn] 收敛` 吗？没有 ⇒ 超时，查 LLM
5. 有 `[read] ... 末条是 user` 吗？⇒ 本轮回复没落地，已放弃发送

## 常见故障处置

### 群消息完全没反应

```bash
# 1. 确认 SnowLuma 健康
curl -X POST http://127.0.0.1:3000/get_status \
  -H "Authorization: Bearer <httpToken>" -d '{}'
# good 必须为 true

# 2. 确认端口都在
# 3000 (HTTP) / 3001 (WS) / DSH web 端口

# 3. happy path：QQ 先登录完成 → 再启动 SnowLuma
```

### 端口 3100 被占用

旧 `qq-bridge` 用 3100。本插件默认**不开**独立服务（`server.enabled=false`），
所以正常情况下不会冲突。如果要开，改 `server.port`。

### 会话列表空了 / workspace 没激活

可能是 `sessions/` 下有损坏的 session 文件（`SessionFormatError`）。
**立即把损坏目录移出** `sessions/`（移到 `tmp/`），否则整个 workspace 都不激活。

### 上下文越滚越大

默认 `thresholdRatio: 0.75` / `targetRatio: 0.3`。如果模型窗口小（32k/8k），
确认 `requestContext().contextWindow` 拿得到——拿不到就**完全不压**。

## 发布检查清单

- [ ] `npm test` 全绿（当前 139 用例 / 12 文件）
- [ ] `node --check` 所有改动文件
- [ ] 真机冒烟：群里 @ 一次 + 私聊一次
- [ ] `/qq-bridge/health` 所有组件 `ok`
- [ ] `/qq-bridge/status` 的 `connected` 为 `true`
- [ ] 确认没有把 token 明文写进日志
