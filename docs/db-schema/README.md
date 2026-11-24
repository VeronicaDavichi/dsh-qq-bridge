# 数据库 Schema 文档

按表组织字段说明和关系。

```
docs/db-schema/
├── sticker.md        # 表情库 + 向量表（P1）
├── session-config.md # 会话级配置覆盖（P3）
└── README.md         # 本文件
```

建议每份包含：
- 表列表（用途、主键、关键字段）
- 枚举值字典
- 外键关系图（Mermaid 或 ASCII）
- 迁移历史索引

## 本项目的特殊情况

**本项目没有关系型业务库。** 数据分三处：

| 数据 | 存在哪 | 谁能改 |
|---|---|---|
| 会话历史 / 标题 / Workspace | **DSH 自己管理** | 只能通过 DSH service，禁止直接改文件 |
| 表情库 / 向量 / 游标 / 会话配置 | 本插件 SQLite（`qq-bridge.sqlite`，P1 起） | 本插件 |
| 账号 token | profile 配置（P0）→ `ctx.credentials`（P2） | 人工配置 |

**唯一需要建表的部分**是插件自己的 SQLite。schema 见
[../standards/data.md](../standards/data.md) 与
[`specs/001-dsh-qq-bridge-plugin/design.md`](../../specs/001-dsh-qq-bridge-plugin/design.md)。

## 迁移

所有 schema 变更通过**编号迁移脚本**执行，禁止手改已有库。
迁移脚本放在 `src/migrations/`（P1 建）。

## 选型实测结论

| 项 | 结果 |
|---|---|
| `node:sqlite` `DatabaseSync` | ✅ 需要 `{ allowExtension: true }` |
| `sqlite-vec` 0.1.9 | ✅ `vec0.dll` 可加载，KNN 查询正常 |
| FTS5 `unicode61` | ✅ 可用 |
| FTS5 `trigram` | ❌ 未编译，不要依赖 |
| bge-m3 嵌入维度 | **1024**（换模型要改 schema） |
