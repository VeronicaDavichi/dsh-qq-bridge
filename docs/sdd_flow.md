# 方法论：规约驱动开发（Spec-Driven Development）

本项目以 Spec-Driven Development（SDD，规约驱动开发）为核心方法论。其要点是：

1. **以 Spec 文档驱动研发**。每个功能需求 / 技术设计 / Bug 修复对应一组 Spec 文档，AI 基于 Spec 逐步推进编码，人类负责关键节点的审查。
2. **渐进式披露**。工程规范不是一次性全量灌入 AI 上下文，而是通过 AGENTS.md 作为"地图"，引导 AI 在需要时按需加载详细文档。控制上下文窗口占用，提高生成质量。
3. **代码是唯一真理源**。Spec 文档作为一次性产物服务于开发过程，不强制归档维护。所有设计决策最终沉淀在代码和工程结构中，而非文档。
4. **三种 Spec 类型覆盖全场景**。支持 Requirements-first（需求驱动）、Design-first（设计驱动）、Bugfix（Bug 防回归）三种 Spec 类型，由 AI 根据意图自动识别。
5. **LeanSpec + DSH Skills 工具链**。采用 LeanSpec 作为 Spec 框架（轻量级、自定义模板、.lean-spec/config.json 管理），通过 DSH 的 leanspec-propose / leanspec-apply / leanspec-archive Skills 实现端到端自动化。

---

# 三种 Spec 类型

## Requirements-first（需求驱动）

**适用场景**：知道「要做什么」但不确定「怎么做」。新功能开发、用户故事实现。

```
specs/NNN-feature-name/
├── requirements.md   ← EARS 格式需求（User Story + GIVEN/WHEN/THEN SHALL 验收条件）
├── design.md         ← 技术设计（架构、数据模型、API、安全、测试策略）
└── tasks.md          ← 分 Phase 实施任务，每个 task 引用 REQ-N
```

**流程**：需求 → 设计 → 任务 → 编码

## Design-first（设计驱动）

**适用场景**：知道「怎么做」（技术方案已定）。迁移、重构、基于已知架构的实现。

```
specs/NNN-feature-name/
├── design.md         ← 先写技术设计
├── requirements.md   ← 再反推需求（Derived Requirements）
└── tasks.md
```

**流程**：设计 → 反推需求 → 任务 → 编码

## Bugfix（Bug 防回归）

**适用场景**：修复 Bug，需要防止回归。

```
specs/NNN-bug-name/
└── README.md         ← 当前行为 / 期望行为 / 不变行为 / 根因 / 修复任务
```

**流程**：定义行为 → 根因分析 → 修复设计 → 编码（先写复现测试 → 修复 → 验证回归）

**关键创新**：Unchanged Behavior 段 — 明确列出「不应被修改影响的行为」，强制生成回归测试，防止修 A 坏 B。

---

# Spec 生命周期（Skill 驱动）

```
┌──────────────┐     ┌──────────────┐     ┌──────────────┐     ┌──────────────┐
│   Explore     │     │   Propose     │     │    Apply      │     │   Archive     │
│ /leanspec-    │ ──→ │ /leanspec-    │ ──→ │ /leanspec-    │ ──→ │ /leanspec-    │
│  explore      │     │  propose      │     │  apply        │     │  archive      │
│ 思考，不编码   │     │ 创建 Spec     │     │ 逐任务实施    │     │ 归档完成      │
└──────────────┘     └──────────────┘     └──────────────┘     └──────────────┘
```

### Step 0 — 探索（可选）`/leanspec-explore`
需求模糊、需要方案对比时使用。纯思考模式，不写应用代码。

### Step 1 — 创建 Spec `/leanspec-propose`
AI 自动识别 Spec 类型（Requirements-first / Design-first / Bugfix），读取对应模板（`.lean-spec/templates/`），生成结构化文档。

### Step 2 — 逐任务实施 `/leanspec-apply`
逐个任务编码，完成后更新 checkbox。每个任务完成后必须自验证：

```bash
./harness/test-backend.sh -v                  # 单元测试
./harness/verify-api.sh <module>              # 端到端 API 验证
./harness/verify-frontend.sh                  # 前端冒烟
```

### Step 3 — 归档 `/leanspec-archive`
检查任务完成度，更新状态为 complete。Spec 保留在原路径，保持跨文档引用稳定。

### 会话管理原则

一个 Spec 对应一个会话，完成后关闭。不同需求之间不共享会话——混在一起只会污染上下文。

---

# 工具链架构

## LeanSpec — Spec 框架

```
.lean-spec/
├── config.json                    # 配置：模板注册、aiAgents: true、验证阈值
└── templates/
    ├── requirements-template.md
    ├── design-template.md
    ├── tasks-template.md
    ├── design-first-template.md
    ├── design-first-design-template.md
    ├── design-first-requirements-template.md
    └── bugfix-template.md
```

## Qoder Skills — 工作流自动化

| Skill | 触发命令 | 职责 |
|---|---|---|
| leanspec-explore | `/leanspec-explore` | 纯思考模式，不写代码 |
| leanspec-propose | `/leanspec-propose` | 自动识别 Spec 类型并创建文档 |
| leanspec-apply | `/leanspec-apply` | 逐任务实施 + 每任务自验证 |
| leanspec-archive | `/leanspec-archive` | 检查完成度，更新状态 |

## spec-test-generator — 测试生成 Subagent

从 Spec 验收条件自动生成测试用例（`.claude/agents/spec-test-generator.md`）。按当前项目技术栈生成对应框架测试（pytest / JUnit / jest / go test）。

## Hooks — 自动质量门禁

Spec 文件修改后自动触发 `lean-spec validate`（`.claude/hooks/validate-spec.sh`）。

---

# Spec 管理策略

Spec 文档作为一次性产物，服务于当次开发过程，不强制长期归档维护。

**理由**：
1. 代码是唯一真理源——设计决策最终体现在代码结构和注释中
2. Spec 的核心价值在于开发过程中的需求澄清和设计约束引导
3. 维护 Spec 与代码的同步成本高，收益不成比例

**归档策略**：
- 功能完成后通过 `/leanspec-archive` 归档，Spec 保留在 `specs/` 目录
- 归档的 Spec 不要求与最新代码保持同步
- 如需了解某功能的设计决策，优先看代码和注释
