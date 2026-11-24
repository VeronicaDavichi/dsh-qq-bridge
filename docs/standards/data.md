# 数据规范

> 本项目的数据分两类：**DSH 管理的会话历史**（不可直接改）与
> **插件自己的 SQLite**（`qq-bridge.sqlite`，P1 起）。

## 数据归属

| 数据 | 归属 | 说明 |
|---|---|---|
| 会话历史（events） | DSH | 只能通过 `session.append()` 写入，不可直接改文件 |
| 会话标题 | DSH（`sessionTitle`） | 通过 service 改，不碰存储 |
| Workspace 归组 | DSH（`workspaceRegistry`） | 必须 `attachSession()` |
| 表情库 / 向量 / 游标 / 会话配置 | 本插件 SQLite | 插件数据目录 |
| 账号 token | profile 配置（P0）→ `ctx.credentials`（P2） | 最终目标是不落明文 |

## SQLite 约定

- 驱动：`node:sqlite` 的 `DatabaseSync`，**必须** `{ allowExtension: true }` 才能加载 `sqlite-vec`
- 扩展：`sqlite-vec` 0.1.9，`vec0.dll`；KNN 用虚表
- FTS5：`unicode61` 可用；**`trigram` 未编译**，不要依赖
- 嵌入维度：bge-m3 = **1024**（实测），换模型要同步改 schema

## 表设计原则

- 主键：业务主键用自然键（如 `sticker.md5`），关联表用复合主键
- 时间：一律存 **Unix 毫秒整数**（不存字符串），便于比较与索引
- JSON 字段（如 `tags`）：存 TEXT，由应用层序列化；需要查询时用 FTS5 或另建索引表
- 布尔：存 INTEGER 0/1
- 向量字段：单独建 `*_vec` 虚表，与业务表用 id 关联，**不要**把 embedding 塞进业务表
- 迁移：所有 schema 变更通过编号迁移脚本执行，**禁止**手改已有库

## 当前 schema（P1 计划）

```sql
sticker(id PK, res_id, url, md5, remark, note, tags JSON, use_count, last_used_at)
sticker_vec(id INTEGER PK, embedding BLOB)   -- note 的向量
session_config(session_id PK, json)          -- 会话级配置覆盖
cursor(session_id PK, last_seq)              -- 增量消息游标
```

## 不落盘的数据（刻意）

- `state: Map<key, {lastSpokeAt, busy, lastCompactedUsage}>` —— 运行态，重启即失忆
- `pendingMessages` —— 增量消息队列，重启重建
- `workspaces` —— 从 DSH registry 重新取

**为什么刻意不落盘**：这些是「本进程当前状态」，持久化反而会带来不一致
（例如重启后旧的 busy 标记会让会话永远卡住）。
