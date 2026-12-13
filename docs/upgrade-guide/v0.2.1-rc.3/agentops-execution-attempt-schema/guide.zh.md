---
kind: upgrade-guide
description: "AgentOps 任务域与 DAG 运行域分别新增不可变执行尝试；只有 DAG 运行证据进入 Agent 业务评估，任务中心不接入评估。"
---

# AgentOps 以执行尝试替代可变运行证据

[English](guide.md) | 中文

## 变更

AgentOps 任务数据库从 schema v3 升级到 v4；DAG 运行数据库从 `DAG_RUN_SCHEMA_VERSION` 0 升级到 1。升级后新增 `task_attempts`、`task_outbox`、`run_attempts`、`run_attempt_nodes`、`run_node_attempts` 与 `run_outbox`。`task_attempts` 与 `task_outbox` 只服务任务中心自身的生命周期、审计和异步编排，不由评估 relay 消费，也不产生评估记录。DAG 领域新增的尝试和 outbox 才是业务 Agent 评估来源；没有执行尝试的旧 DAG 运行不会生成评估任务。

评估数据库升级到 schema v4。版本 2 新增绑定、证据快照、任务、来源回执与发布回执；版本 3 分开记录结果、过程、证据、标准和归因状态；版本 4 新增不可变 Agent 调用、按调用固定的任务，以及 Skill 评估使用的标准版本。`@agentops/dsh-evaluation` 新增 `relayIntervalMs` 配置；设置为 `0` 可关闭后台来源 outbox 扫描。

## 迁移

1. 将 `agentops.db`、`runs.db`、`evaluation.db`、`knowledge.db` 与 `agentops/evaluation/standards/` 作为一个备份组一起备份。
2. 如要继续使用任务中心，执行 `pnpm migrate:task --db <agentops.db 路径>`。该迁移只处理任务域历史，不是启用评估的前置条件，也不产生评估任务。
3. 启用 DAG 与评估插件后启动一次升级后的宿主。DAG 存储会补建 v1 attempt 表与 outbox；评估存储会迁移到 v4，并补建调用证据表和索引。评估链路不读取任务数据库。
4. 继续让 `runDbPath` 与 `standardsDir` 指向原来的运行时路径。需要偏离默认 5000 ms 扫描间隔时，显式设置 `relayIntervalMs`。
5. 确认 `agentops.db` 的 `PRAGMA user_version` 为 4、`runs.db` 为 1、`evaluation.db` 为 4。确认 `evaluation_jobs` 有 `invocation_id` 与 `standard_version`，且 `agent_invocations` 存在。确认旧 DAG 运行仍在列表中，并且升级后的新终态 DAG 运行会写入评估来源 outbox；不要从任务中心 `task_outbox` 验证评估链路。

只有升级后完成的 DAG 运行才具有持久节点子 Session 证据。对旧工作流进行评分前，请先重新运行以生成新的执行尝试。只有评估插件同时观察到开始与结束、子 Session 具有受支持的子 Agent 描述符，且 Agent 已启用标准绑定并通过范围或关键词匹配时，才会采集本地 Skill 调用。
