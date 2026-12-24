---
description: "AgentOps 执行评估：标准自有评分规则、条件路径、证据支撑评分、SQLite 记录与知识修订草稿。"
kind: "package-reference"
---

# @agentops/dsh-evaluation

[English](README.md) | 中文

## 概述

按一个版本化评估标准评估不可变 DAG 执行尝试和本地 Skill 调用。任务中心是独立的软件开发任务管理域，不属于本评估域：本包不读取 	asks.db，不消费 	ask_attempts 或 	ask_outbox，也不把开发任务完成情况、拆解质量或代码验收结果记入 Agent 业务评分。标准自身定义评分维度、规则、硬门槛、阈值、封顶分、条件路径、耗时基线和手册引用。Skill 调用以一次 Manager 到子 Agent 的执行作为评估对象，子 Session 提供有序工具调用、结果和耗时；只有已启用绑定且任务标签匹配的 Agent 才会采集。结果分开记录业务结果、执行过程、证据质量、标准有效性和失败归因。工作流绑定优先，按任务范围限定的 Agent 绑定支持一对多操作标准；匹配不唯一时阻断评分。依赖故障不计入业务质量平均分，高分只生成校准候选。
## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## 使用本包

通过 AgentOps profile 挂载根插件。默认数据库是 `$DSH_HOME/agentops/evaluation.db`，来源运行数据库是 `$DSH_HOME/agentops/runs.db`，评估标准是 `$DSH_HOME/agentops/evaluation/standards` 下的 YAML 文件。可选默认绑定位于同级的 `evaluation/bindings.yaml`；启动时只补充不存在的绑定，绝不覆盖运维人员的修改。`relayIntervalMs` 控制后台来源 outbox 扫描；设置为 `0` 可关闭。

认证 API 提供概览、标准目录、完整标准预览、版本固定绑定、评估、任务、来源回执、提案、审核与发布。`POST /api/agentops/evaluation/evaluate` 接收不可变 `attemptId`、`standardId` 和可选 `standardVersion`；`runId` 仅作为选择最新 attempt 的兼容入口。前置条件只来自随 attempt 保存的可信 claim。缺失、过期或冲突的 claim 不会选择最短路径，除非标准明确标记安全默认路径。

已通过且指向 `documentId` 与 `expectedVersion` 的提案通过 `knowledgeRevisionWriter` 发布。写入器在比较后交换保护下追加审核内容，创建新的可检索知识版本，并返回评估库保存的发布回执。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部 — 点击展开</summary>

| 文件 | 职责 |
|---|---|
| `src/standards.ts` | YAML 校验、目录摘要、评分元数据和确定性变体选择 |
| `src/evaluate.ts` | 条件路径对齐、加权规则评分、硬门槛、证据检查、冗余、耗时和归因 |
| `src/store.ts` | schema v4 记录、v2/v3 到 v4 迁移、发现、聚合、范围绑定、调用记录和修订草稿 |
| `src/relay.ts` | 来源 outbox 租约、绑定解析、幂等回执、任务领取、Skill 证据评估与 DAG 评估执行 |
| `src/skill-evidence.ts` | 调用/结果配对、声明式工具到动作映射、耗时、未识别工具与依赖故障识别 |
| `src/routes.ts` | 评估状态、标准预览和 DAG 运行存储的精确认证 HTTP 路由 |
| `src/dsh.ts` | profile 配置、路径解析、存储生命周期和路由挂载 |

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [`../dag/`](../dag/README.zh.md) — 本包使用的不可变运行尝试与来源证据
- [`../knowledge/`](../knowledge/README.zh.md) — 经评审手册修订的目标

-----

<a id="model-experience"></a>
## 模型体验

None, as this package evaluates durable DAG records and creates revision drafts without constructing target-Agent model input.

#### KV 缓存影响

无；评估在目标 Agent 请求之外运行，不改变其提示。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **DAG 节点与标准声明的 Skill 工具映射是当前动作生产者** — 未列出的 Skill 工具保持为未解析证据，PTC 子动作对齐仍待实现。
- **Workflow 型 Agent 调用暂缓** — 当前试点只评估具有持久描述符和启用 Agent 绑定的本地 Skill 调用。
- **可信 claim 需要上游生产者** — 本包消费 attempt claim，但不认证产生这些事实的 Session 或业务状态。
- **知识修订追加规范化文本** — 发布会保留版本，但目标基线由已有切片重建。
- **裁决还不是独立工作流** — 标准争议和手册缺陷会被记录，专门复核队列仍待实现。
- **HTTP 仅限 owner** — 在 AgentOps 主体到角色授权落地前使用现有 Connection 路由守卫。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

None.

</details>
