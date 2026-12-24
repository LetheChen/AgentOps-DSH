---
description: "AgentOps execution evaluation: standard-owned rubrics, conditional paths, evidence-backed scores, SQLite records, and knowledge revision drafts."
kind: "package-reference"
---

# @agentops/dsh-evaluation

English | [中文](README.zh.md)

## Summary

Evaluate immutable DAG attempts and local Skill invocations against one versioned standard for dimensions, rules, hard gates, thresholds, caps, conditional paths, duration baselines, and manual references. Skill evidence comes from child Session tool calls and results; workflow bindings take precedence and scoped Agent bindings support one-to-many operation standards. Results separate outcome, process, evidence, standard validity, and failure attribution. Dependency failures are excluded and high scores only create calibration candidates. The task center is a separate software-development domain and is not an evaluation source.
## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Mount the root plugin through an AgentOps profile. The default database is `$DSH_HOME/agentops/evaluation.db`, the source run database is `$DSH_HOME/agentops/runs.db`, and evaluation standards are YAML files under `$DSH_HOME/agentops/evaluation/standards`. Optional default bindings live in the sibling `evaluation/bindings.yaml`; startup adds only absent bindings and never overwrites operator changes. `relayIntervalMs` controls the background source-outbox scan; `0` disables it.

The authenticated API exposes overview, standards, full standard preview, version-pinned bindings, evaluations, jobs, source receipts, proposals, review, and publication. `POST /api/agentops/evaluation/evaluate` accepts an immutable `attemptId`, `standardId`, and optional `standardVersion`; `runId` remains a convenience selector for its latest attempt. Preconditions come only from trusted claims stored with the attempt. Missing, expired, or conflicting claims never select a shortcut unless the standard explicitly marks a safe default.

An approved proposal targeted at `documentId` plus `expectedVersion` publishes through `knowledgeRevisionWriter`. The writer appends the reviewed content under compare-and-swap, creates a new searchable knowledge version, and returns the receipt stored by the evaluation database.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| File | Responsibility |
|---|---|
| `src/standards.ts` | YAML validation, catalogue summaries, scoring metadata, and deterministic variant selection |
| `src/evaluate.ts` | Conditional path alignment, weighted rubric scoring, hard gates, evidence checks, redundancy, timing, and attribution |
| `src/store.ts` | Schema v4 records, v2/v3-to-v4 migrations, findings, aggregates, scoped bindings, invocations, and revision drafts |
| `src/relay.ts` | Source-outbox leasing, binding resolution, idempotent receipts, job claiming, Skill evidence evaluation, and DAG evaluation execution |
| `src/skill-evidence.ts` | Call/result pairing, declared tool-to-action mapping, elapsed time, unresolved tools, and dependency-failure detection |
| `src/routes.ts` | Authenticated HTTP routes over evaluation state, standard previews, and the DAG run store |
| `src/dsh.ts` | Profile configuration, path resolution, store lifecycle, and route mounting |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`../dag/`](../dag/README.md) — immutable run attempts and source evidence used here
- [`../knowledge/`](../knowledge/README.md) — destination for reviewed manual revisions

-----

<a id="model-experience"></a>
## Model Experience

None, as this package evaluates durable DAG records and creates revision drafts without constructing target-Agent model input.

#### KV Cache effect

None; evaluation runs outside the target Agent request and does not change its prompt.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **DAG nodes and declared Skill tool mappings are the supported action producers** — unlisted Skill tools remain unresolved evidence, and PTC sub-action alignment remains future work.
- **Workflow-type Agent invocation is deferred** — the current pilot evaluates local Skill invocations whose child Session has a durable descriptor and an enabled Agent binding.
- **Trusted claims require an upstream producer** — the package consumes attempt claims but does not authenticate the Session or business state that produced them.
- **Knowledge revisions append normalized text** — publication preserves versions, but the target baseline is reconstructed from existing chunks.
- **Adjudication is not yet a separate workflow** — disputed standards and manual defects are recorded, but a dedicated reviewer queue remains future work.
- **Owner-only HTTP access** — the existing Connection route guard is used until AgentOps principal-to-role authorization ships.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
