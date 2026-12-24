---
kind: upgrade-guide
description: "AgentOps task and DAG domains gain immutable execution attempts independently; only DAG evidence feeds Agent business evaluation, and the task center is not an evaluation source."
---

# AgentOps execution attempts replace mutable run evidence

English | [中文](guide.zh.md)

## Change

The AgentOps task database advances from schema v3 to v4. The DAG run database advances from `DAG_RUN_SCHEMA_VERSION` 0 to 1. Upgraded stores gain `task_attempts`, `task_outbox`, `run_attempts`, `run_attempt_nodes`, `run_node_attempts`, and `run_outbox`. Task-domain attempts and outbox serve task-center lifecycle, audit, and asynchronous orchestration only; the evaluation relay does not consume them and they create no evaluation records. DAG execution attempts and outbox are the business-Agent evaluation source. DAG runs without an attempt cannot produce an evaluation job.

The evaluation database advances to schema v4. Version 2 added bindings, evidence snapshots, jobs, source receipts, and publication receipts; version 3 added separate outcome, process, evidence, standard, and attribution states; version 4 adds immutable Agent invocations, invocation-pinned jobs, and the standard version used by a Skill evaluation. `@agentops/dsh-evaluation` also accepts `relayIntervalMs`; `0` disables the background source-outbox scan.

## Migration

1. Back up `agentops.db`, `runs.db`, `evaluation.db`, `knowledge.db`, and `agentops/evaluation/standards/` together.
2. If the task center remains in use, run `pnpm migrate:task --db <path-to-agentops.db>`. This migration handles task-domain history only; it is not an evaluation prerequisite and creates no evaluation jobs.
3. Start the upgraded host once with the DAG and evaluation plugins enabled. The DAG store adds its v1 attempt tables and outbox; the evaluation store migrates through v4 and adds invocation evidence tables and indexes. Evaluation does not read the task database.
4. Keep `runDbPath` and `standardsDir` pointed at those same live paths. Set `relayIntervalMs` explicitly when the deployment must change the default 5000 ms scan interval.
5. Confirm `PRAGMA user_version` reports 4 for `agentops.db`, 1 for `runs.db`, and 4 for `evaluation.db`. Confirm `evaluation_jobs` has `invocation_id` and `standard_version`, and `agent_invocations` exists. Confirm old DAG runs remain listed and new terminal DAG runs create evaluation-source outbox rows; do not verify the evaluation path through task-center `task_outbox`.

Only DAG runs completed after this upgrade have durable node child-Session evidence. Re-run older workflows before using them for scored evaluation. Local Skill invocations are collected only after the evaluation plugin observes both their start and end, the child Session has a supported subagent descriptor, and the Agent has an enabled standard binding whose scope or keywords match the invocation label.
