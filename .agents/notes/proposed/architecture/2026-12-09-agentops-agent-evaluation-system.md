# Agent Note: AgentOps evaluation standards, agent discovery, and knowledge revision

Status: proposed

English | [中文](2026-12-09-agentops-agent-evaluation-system.zh.md)

## Problem

AgentOps can execute professional Agent work, but it has no first-class evaluation domain. DAG run reports, node states, Session events, and tool results expose fragments of what happened; they do not define a versioned evaluation standard, select the applicable path from trusted preconditions, or compare per-step duration without treating every run as identical.

A fixed golden path is wrong. A second business-system operation may reuse an authenticated session and legitimately omit login; a recovery branch may add a required verification step. Comparing its total duration to a cold-start path would double-penalize it: once for a different path and once for a duration baseline that includes work it correctly did not perform.

Current run evidence is weaker than a score needs. A DAG run keeps one parent Session, while node work happens in child Sessions that are disposed; `run_nodes` records no child Session identity. `dag_rerun` reuses and overwrites the original `runId`, so an evaluation cannot pin an immutable execution attempt. Tool-call timestamps include preparation, scheduling, and ordered result commit, so their outer span is not the tool's actual work duration.

The dispatcher also lacks an on-demand Agent directory. DSH already exposes `ctx.agentPresets.remoteExportList()` and `readDocument()`, but no model-facing tool lets the manager inspect the available presets before choosing one. The existing `list_agents` tool lists live child Sessions, not the preset catalogue. The `subagent` tool embeds preset descriptions in its parameter text, which preloads routing information and grows without bound as the catalogue grows.

A single score cannot explain whether the Agent, the manual, or the evaluation standard is wrong. A task may complete while omitting a step, follow a valid alternative path, or fail before doing any business work because a required Skill or tool is unavailable. The evaluation design must separate business outcome, process compliance, evidence sufficiency, standard validity, and dependency failure.

Knowledge revision needs a separate path. The current Wiki publisher creates `wiki_<draftId>` pages and has no API for publishing a revision to an existing document. Publishing one page per run would create duplicate guidance instead of cumulative knowledge.

## Proposal

Build a source-owned execution lifecycle first, then a separate evaluation domain over immutable execution attempts. Keep the Agent preset as the routing and execution unit. Do not add a Capability business layer. Add a read-only Agent preset catalogue tool, make evaluation standards the single scoring authority, add a visible rule-asset steward Agent, and separate Agent defects from standard defects and dependency failures. Reuse AgentOps schedules, Session Query, knowledge versions, and client infrastructure; do not begin scoring until the source evidence and authorization contracts below exist.

### Task center boundary

The task center is a self-hosted software-development task domain for requirement intake, solution decisions, decomposition, execution, acceptance, and development memory assets. It belongs to the delivery-orchestration domain, not the Agent business-evaluation domain.

The evaluation center must not read the task-center database, consume 	ask_attempts or 	ask_outbox, score development-task completion, decomposition quality, or code acceptance as Agent quality, or create a business association between task and evaluation records through its relay. The domains may share general platform capabilities such as Sessions, scheduling, client primitives, and knowledge versioning; shared infrastructure is not a business dependency.

If Agent software-development quality is evaluated later, it needs a separate standard, evidence, and governance model rather than the current business-operation standards.

### Source execution identity and evidence boundary

Add an immutable `ExecutionAttempt` identity to DAG run history. A logical run may have multiple attempts; every attempt records its root and parent attempt IDs, subject role, definition digest, input digest, parent Session, terminal status, start and end, and a terminal evidence digest. A rerun creates a new attempt and never rewrites an earlier attempt or its node results.

Only one top-level DAG business attempt is evaluable per binding; nested DAG attempts are evidence children unless the binding explicitly promotes one. Pre-V0 runs and attempts without durable evidence are `legacy_not_evaluable` and are never fabricated.

Each DAG node attempt records its `childSessionId`, business role, attempt ordinal, status, start, end, and output digest. The parent Session is invocation context only; evaluation scope is the node child Sessions and an explicit `throughSeq` plus persistence revision. Evidence assembly must wait for the source Session durability barrier.

`executionAttemptId`, not `runId` alone, becomes the evaluation subject. Evaluation jobs pin `(executionAttemptId, subjectRevision, bindingVersion, standardVersion, evaluatorVersion, evidenceDigest)`. A manual re-evaluation receives a separate request identity and appends a new evaluation version.

### Run lifecycle terminality

`RunLifecycleService` owns `beginAttempt`, `settleAttempt`, `degradeAttempt`, and `reconcileStale`. DAG terminal status is authoritative; a Session `turn/end` alone never marks success. Explicit failure or cancellation wins, and a stale active attempt becomes `unknown`, never `succeeded`.

Before evaluation starts, the deployment adds a monotonic `DAG_RUN_SCHEMA_VERSION` to the DAG run database with a v0 to v1 migration and future-version refusal. Task-center database migration and lifecycle remain independently owned by the task domain and are not an evaluation prerequisite. DAG reconciliation after restart or restore applies the same rule; it never fabricates attempts or outboxes from damaged history.

### Source-owned completion outbox

The DAG run database owns a transactional outbox table. The terminal DAG attempt update and its outbox row commit in the same SQLite transaction. The evaluation relay leases only DAG source outbox rows, writes an idempotent receipt, and forwards them to `evaluation.db`.

Relay order is create the evaluation job with `sourceOutboxId` as idempotency key, persist its evaluation receipt, then acknowledge the source row. A crash may repeat any step, but the receipt and source row make delivery idempotent and loss-visible; no acknowledgement occurs before the job exists.

A scheduled sweep is a compensating scan, not the primary queue. If history persistence fails, the source run remains visibly history-degraded and is not silently considered evaluable. Loss, duplicate delivery, stale lease, and orphaned receipts all have explicit states and tests.

Evaluation failure, backlog, or cancellation never changes target run status. Resource isolation is a separate guarantee: the evaluator uses a separate Session, model quota or reserved capacity, low-priority concurrency lane, and bounded retries. Deployment must test that evaluation workload cannot starve normal Agent work; otherwise automatic evaluation stays disabled.

### Separate evaluation domain

Add `@agentops/dsh-evaluation` as the evaluation service and `evaluation.db` owner. The database path defaults to `$DSH_HOME/agentops/evaluation.db`, is overridable through a validated config field, and uses a monotonic `EVALUATION_SCHEMA_VERSION` with explicit migration, backup, refusal, and rollback behavior.

The first shipped producer is the local Skill invocation: one Manager-to-subagent execution whose child Session supplies ordered `tool/call` and `tool/result` events. The invocation is the evaluation subject, not the task-center development task and not a DAG attempt. Each `AgentInvocation` is immutable and pins the child Session, Agent preset, invocation label, stop reason, start, finish, and evidence digest. A Skill job is idempotent by invocation ID. Workflow-type Agent invocation and a general adapter layer are deferred until real tasks demonstrate that their evidence differs materially from this child-Session model.

Only an Agent with an enabled binding is collected. The invocation label must match a scoped binding or one of the pinned standard's Skill keywords. Ambiguous matches block scoring instead of choosing a standard. A standard declares the tool-to-action mapping, ignored observability tools, and duration baselines; unmapped tools remain explicit unresolved evidence and never become fabricated missing steps.

An invocation whose tool call has no persisted result is an evidence gap, not an Agent failure. A missing Skill, unavailable tool, denied permission, or missing declared dependency is a typed `blocked_dependency` result excluded from business-quality averages. Evaluation runs after the subagent settles and reads the child Session through `sessionQuery`; it does not alter the target Agent's prompt, tools, Skill, or execution path.

Task-center, DAG, knowledge, security, Session, and evaluation stores keep separate ownership. Evaluation references only DAG execution attempts and Agent invocation evidence; it does not read the task-center database and establishes no cross-database foreign keys. Reconciliation marks missing or changed source evidence as stale or insufficient instead of deleting history.

### Trusted precondition contract

A `PreconditionSnapshot` is not inferred from the target Agent's prose. DAG lifecycle owners and explicit business integrations publish typed `EvidenceClaim<T>` values with value, source, subject, scope, observed time, optional valid-until time, provenance digest, and confidence. Missing, expired, conflicting, or self-asserted facts become `unknown` or `insufficient_evidence`.

The target Agent cannot author trusted path-selection facts. A business integration may provide authentication or record state through an explicit provider, and volatile facts are revalidated at the step boundary when the standard requires it. `sessionReused` proves only that Session state was reused, never that remote authentication remains valid.

### Agent preset discovery and dispatch

The Agent preset registry remains the canonical catalogue. Its existing `remoteExportList()` and `readDocument()` service methods provide the roster and declaration data; AgentOps must not maintain a second hand-written routing list.

Add a model-facing, read-only `agent_preset_catalog` tool for dispatchers. Its `list` action returns visible, delegable preset rows with `id`, display name, bounded routing description, execution mode, domain, workflow ownership, dependency readiness, and broken state. Its `read` action returns the same row plus the Agent's operating scope, required inputs, output expectations, and declared runtime dependencies. It does not return the full system prompt or scoring rules.

The manager's generic dispatch protocol is:

1. Call `agent_preset_catalog` with `action: "list"`.
2. Match the natural-language task against bounded descriptions.
3. Call `agent_preset_catalog` with `action: "read"` for ambiguous or high-impact candidates.
4. Dispatch with `subagent` using the selected `agent_preset` and a self-contained prompt.
5. If no candidate matches, ask the user or route to `evaluation_steward`; never invent an Agent.

The existing `list_agents` tool is not the catalogue: it lists live child Sessions and must keep that meaning. The existing `subagent.agent_preset` enum remains the dispatch contract. The catalogue tool is an on-demand discovery layer, not a new business object and not a Capability layer.

Adding an operation inside an existing business domain changes the operation manual, evaluation standard, and binding only. It does not change the Agent system prompt. Adding a new business domain changes the Agent description, system prompt, tool permissions, knowledge permissions, and runtime dependencies. For example, a new Feishu calendar maintenance responsibility is a new Agent domain decision; CRM password reset, user creation, and user disablement are operations inside the existing `system_ops` domain.

### Evaluation standards are the single scoring authority

An evaluation standard is the complete scoring authority for one task family or atomic operation. There is no separate EvaluationTemplate business object. The standard owns its rubric, dimension weights, points, deductions, hard gates, evidence requirements, thresholds, conditional variants, duration baselines, and calibration policy.

A standard is authored as YAML under `$DSH_HOME/agentops/evaluation/standards`, compiled into an immutable published graph, and pinned by every evaluation. YAML is the reviewable source; the evaluation database stores the published snapshot, checksum, approval receipt, and runtime references. The shared `EvaluationStandardDefinition` types and validation rules live in `@agentops/dsh-contracts`; evaluation must not create a second edge and dependency vocabulary.

An atomic rule asset groups one `manual.md`, one `standard.yaml`, and one `manifest.yaml` for one operation. The relationships are: manual to standard is 1:1; workflow to standard is 1:1; Agent to standards is 1:N; one execution attempt selects exactly one standard. A workflow that spans several operations must be split, or it needs an explicitly reviewed composite standard.

Each standard declares canonical business action IDs, tool mappings, required, optional, repeatable, conditional, forbidden, and recovery steps, graph edges, variants, duration distributions, variant evidence, dimension weights, per-step deductions, hard gates, minimum evidence, and minimum, target, and excellent score bands. A reasonable default rubric is outcome 40, step compliance 25, evidence quality 15, redundancy 10, and time efficiency 10, but the standard owns the final values.

The standard preview shows the friendly name, version, status, linked manual and version, applicable Agents and workflows, scoring dimensions, weights, hard gates, thresholds, conditional paths, step baselines, evidence requirements, recent results, and change history. Friendly names do not contain `@version`; the internal standard ID and version are separate fields.

Standards live in a restricted evaluation knowledge space. The target Agent reads the manual projection from `ops` but does not read its own scoring weights, deductions, or calibration thresholds. The evaluation engine reads the immutable published snapshot. The knowledge base may render a read-only standard projection for review; it is not a second editable scoring source.

### Action spans and normalization

The collector reads run and node attempts, child Session events through `ctx.sessionQuery`, task acceptance results, approval events, and optional provider-produced action metadata. It never scans Session JSONL files directly and never treats the parent Session's later turns as part of a DAG run.

Node activation requests `persistence: 'required'` and returns `childSessionId`, terminal `persistenceRevision`, and a `durable` or `history_degraded` outcome. An ephemeral Session or failed terminal flush creates no evaluable attempt and no evaluation job.

The tool pipeline and PTC executor produce bounded phase facts: call seen, prepared, dispatched, work started, work ended, settled, and committed, with parent, root, retry, and PTC ancestry. Phase durations use a monotonic clock where available; clock rollback, missing phases, and nested ambiguity become `insufficient_evidence` rather than zero-duration claims.

Deterministic mapping converts observations into canonical business actions. A single black-box tool that covers several business actions must supply action metadata or remain one unmapped segment. An LLM may classify an unmatched item only as an advisory annotation with quoted evidence, confidence, and opposing-evidence fields; that annotation never enters required-step, missing-step, forbidden-action, or duration inputs.

### Conditional alignment and duration scoring

The path aligner matches observations against the selected standard variant and emits matched steps, missing required steps, legal conditional steps, repeated no-progress actions, unrelated, forbidden, or out-of-order actions, recovery branches, unmapped segments, and evidence gaps. The output must be replayable from the pinned standard, observations, and configuration.

Duration is compared per applicable path segment. For an authenticated second run with valid evidence, the applicable baseline excludes login and the omission is neither a missing step nor a time saving. Without that evidence, login remains required or the result becomes insufficient evidence.

Each matched step is compared with its own environment-conditioned distribution. The time score aggregates comparable step ratios with the standard's weights. Whole-run duration is reported only when action sets are equivalent; otherwise it is marked non-comparable. Human approval wait, platform retry, sibling parallel wait, and Agent or tool work are separate dimensions; `approval/asked` and `approval/decided` are required evidence sources for approval wait.

### Outcome, process, evidence, and standard validity

Every evaluation reports four independent states rather than one score:

- `resultStatus`: `verified`, `partial`, `failed`, or `unverified`.
- `processStatus`: `conformed`, `deviated`, `alternative_path`, or `insufficient_evidence`.
- `standardStatus`: `valid`, `disputed`, or `needs_revision`.
- `failureAttribution`: `agent_deviation`, `standard_defect`, `manual_defect`, `environment_variance`, `evidence_gap`, `dependency_failure`, or `unknown`.

A legitimate conditional omission, such as reusing a valid authenticated session, is not a missing step and is not penalized. A valid alternative path that reaches the same verified outcome is marked `alternative_path`, not automatically scored as a deviation; repeated evidence may justify adding the path to the standard. A missing non-critical step after a verified outcome produces `partial` and a standard-review candidate. A missing safety, authorization, or audit step fails its hard gate even when the business outcome succeeds. Missing evidence produces `insufficient_evidence`; it is neither a missing step nor a zero score. Extra actions are scored as redundancy, with greater weight for actions that change business state than for harmless repeated reads.

A standard is not presumed correct. When execution and the standard disagree, adjudication freezes the evidence and the pinned standard, classifies the disagreement, and records the result. `standard_defect` and `manual_defect` produce a revision proposal, not an Agent penalty. `agent_deviation` feeds Agent or workflow optimization. `dependency_failure` is excluded from business scoring. `unknown` cannot enter calibration. The current implementation records these states and creates review candidates; the dedicated adjudication queue remains deferred.

### Scoring, calibration, and adjudication

Deterministic metrics own counts, durations, required steps, and scores. The read-only evaluator Agent produces advisory findings, explanations, and distillation candidates with citations to observation IDs or source events. Citation validity proves only that the cited data exists; the finding must also state supporting and opposing evidence and cannot mutate deterministic metrics.

Each standard defines minimum, target, and excellent score bands. A score below the minimum creates an Agent, workflow, or manual optimization proposal. A score in the target band is healthy. A score above excellent creates a calibration candidate only after the configured minimum sample count and stability window; it never mutates the standard automatically. A calibration approval creates a new standard version and leaves historical evaluations pinned to the old version.

Stored evaluations are immutable. Reviewer corrections are append-only overrides with actor, reason, original finding, and permission evidence. Re-evaluation appends a new version. Any downstream Agent selection, human decision, or automation that consumes evaluation results records an `evaluation_decision` pinning the evaluation version, overrides applied, standard, evaluator, calibration cohort, and rollback target.

The steward may author and explain a standard, but it cannot be the final approver of its own standard or adjudication. Authoring, evaluation execution, adjudication, and publication are separate roles or at least separate Sessions with independent review. A dedicated judge Agent can be split out later if dispute volume justifies it; it is not a prerequisite for the first release.

### Evaluator, steward, jobs, workflows, and schedules

Add a hidden `performance_evaluator` preset with read-only evidence tools. It runs in a fresh Session, receives only fail-closed redacted evidence, cannot call business write tools, and cannot publish knowledge. Trace text is untrusted data, and hidden instructions in logs cannot redirect its output contract.

Add a visible, delegable `evaluation_steward` preset, displayed as "流程标准官". It is a skill Agent responsible for onboarding new operations, drafting manuals and standards, maintaining rule assets, and producing periodic evaluation summaries. It cannot execute CRM or OA business writes, cannot approve its own standard changes, and cannot read hidden scoring details on behalf of a target Agent.

The normal evaluation path is source outbox relay to an evaluation job. A scheduled sweep may discover unreconciled source records but is not the correctness queue. Schedules call a deterministic pinned workflow-runner entry point and record actual workflow run identity and terminal status; they do not issue a model prompt that merely asks the model to run a workflow.

`evaluation-onboarding` creates a first manual, standard, binding proposal, and permission or knowledge-change proposal for a new operation. `agent-evaluation-sweep` leases jobs with fencing tokens, collects deterministic evidence, optionally invokes the evaluator, validates output, and writes results. `agent-quality-consolidation` groups findings by root evidence, evaluator version, run lineage, and sampling lineage before creating guide-revision candidates. `evaluation-maintenance-sweep` reviews recurring gaps, standard drift, dependency health, and periodic summaries. Each workflow has separate retry, concurrency, and cadence.

### Dependency readiness and failure attribution

Agent definitions declare runtime dependencies separately from business responsibilities: required Skills, required tools, required knowledge spaces, and required capability instances. A task-start readiness check verifies that each dependency exists, is enabled, is model-invocable where applicable, and can be read by the target Agent's composition.

A declared dependency failure fails closed before any business write. The attempt records `blocked_dependency` and returns a structured error naming the dependency and whether retry is meaningful. The evaluation status excludes it from the Agent's average score and from calibration samples. Dependency failures are counted in platform reliability metrics instead.

The `system-ops-guide` Skill is a concrete required dependency for `system_ops`. If it is unknown, disabled, unreadable, or not mounted by the preset, `system_ops` must not continue from memory. The manager reports a dependency incident, not a business execution failure. A bounded retry is allowed only for transient provider failures; a missing or disabled Skill is not retried as though it were a task failure.

Agent publication gates verify that every Skill named in a system prompt exists, matches its directory name, is not disabled, is discoverable by `skills.list()`, is model-invocable, and is readable through the Agent's composed provider. A post-deployment smoke test loads each required Skill in a fresh Session. Dependency health and repair time are separate operational metrics from business quality.

### Data model and APIs

DAG source storage adds execution attempts, attempt node records, child Session references, evidence digests, and a transactional outbox. The evaluation database owns bindings and versions, published standard snapshots, jobs and attempts, evidence snapshots, action observations, evaluation records, score items, findings and evidence, outcome/process/standard states, adjudications, overrides, downstream decisions, distillation candidates, knowledge revision proposals, and aggregate read models.

An `EvaluationBinding` uses `(subject_kind, subject_id, scope_key)` for uniqueness so an Agent can bind to many operation standards while a workflow can bind to exactly one standard. The binding resolver prefers a workflow-specific binding, then an Agent binding for the operation or task family. It never scores one attempt against multiple unrelated standards; an unresolved or ambiguous binding produces `needs_binding`, not an arbitrary score.

The Agent preset catalogue is a read-only projection over the existing preset registry and Agent definitions. It adds no persistent routing database. The catalogue tool and the `subagent` dispatch contract share the same preset IDs, and every dispatch records the catalogue revision used for selection.

The API uses authenticated `/api` RPC handlers for exact resources and methods, with pagination, stale-version responses, and authoritative stored records. It does not assume a Fetch prefix route. The handler receives the authenticated principal and calls an `evaluationAccess` policy for viewer, operator, standard author, reviewer, adjudicator, and administrator actions.

### Web evaluation surface

The evaluation menu contains overview, Agent bindings, evaluation standards, evaluations, adjudications, dependency health, knowledge review, and audit. Overview reports enrolled Agents, run volume, evidence coverage, completion, score trends, dependency failures, backlog, and workflow health. Bindings configure enablement, Agent or workflow selection, operation scope, standard, sampling, triggers, redaction, and recent results.

Agent, workflow, and standard fields are populated from their authoritative catalogues; users do not type IDs. The standard selector displays friendly names and a separate version field. Standards provide structured editing, validation, graph preview, variant matrix, scoring preview, duration baselines, and publication history. Evaluations show the observed path overlaid on the selected variant, phase durations, hard gates, dimension points, deductions, findings, evidence, confidence, outcome/process/standard states, attribution, and non-comparable segments.

UI state is split into job lifecycle, result status, process status, evidence status, standard status, dependency status, and revision capability. The panel distinguishes queued, running, retry-wait, lease-expired, cancelled, failed, blocked dependency, settled, partial, insufficient evidence, non-comparable, stale, disputed, needs revision, and needs binding states. All copy is locale-owned and tested, and GUI changes add the required keyless snapshot, Web test, and recorded GIF evidence.

### Knowledge assets and revision

Evaluation records stay in `evaluation.db`. The knowledge base receives reusable conclusions after a support threshold or a high-severity finding that requires immediate guidance review. Support comes from independent root evidence, evaluator versions, run lineage, and sampled candidates; repeated outputs from one biased evaluator are not independent observations.

Operational manuals are atomic by operation and live under `ops`. Evaluation standards live in a restricted evaluation space and are projected as read-only documents for review. A revision proposal targets `documentId`, `baseVersion`, and source evaluation IDs. It stores the proposed content or section diff, evidence, and conflict findings. Publication runs inside the knowledge database in one transaction with an expected-version check, appends a new document version under the same document ID, updates the Wiki page revision mapping atomically, and returns a typed stale-version conflict.

The knowledge database is authoritative for revision proposal state and returns an immutable publication receipt: proposal ID, document ID, previous and new version, page revision, evidence digest, and timestamp. Evaluation rows store only the proposal reference and cached status reconciled from that receipt.

A stale proposal is retained and may be rebased against the current version. If rebase conflicts, it enters a human conflict queue instead of being discarded. A new knowledge page is allowed only when no existing page owns the task family or the topic is genuinely new. The curated Markdown sync is offline import only and cannot substitute for runtime compare-and-swap revision or review.

Publication is a separate human review action. The evaluator, steward, and consolidation workflow may create proposals but may not approve them. The steward maintains the asset lifecycle; the reviewer owns publication.

### Security, backup, migration, and operation

Authorization uses an authenticated `agentops-user` principal mapped to the AgentOps security database while the local owner maps to a seeded administrator. Hosted authentication exchanges the Web session or token for that principal; role bootstrap and principal-to-user mapping are deployment-owned. Standard publication, overrides, re-evaluations, adjudications, downstream decisions, and knowledge revisions require separate permissions and audit records.

Evidence is redacted fail-closed before persistence in the evaluation database, evaluator input, API output, and distillation. Redaction combines tool-schema allowlists, structured field policies, and pattern rules for credentials, cookies, tokens, connection strings, and sensitive result content. A redaction failure blocks evaluation; it never falls back to raw data.

Backups include every required AgentOps database, the evaluation database, the Agent preset catalogue projection, and the standards directory. A snapshot group records a common generation. Restore writes a staging generation, closes live SQLite handles, fsyncs and validates every required hash and schema, then atomically switches a generation pointer and reopens consumers; one required failure leaves the live pointer and files untouched. After restore, reconciliation verifies source attempt, preset, and knowledge proposal references before automatic evaluation resumes.

Configuration fields own database paths, standards directory, worker concurrency, lease time, retry limits, retention, sampling policy, redaction policy, and resource quotas. Retention, migration, source deletion, stale evidence, backup retention, and audit history have typed behavior. Operational metrics cover queue age, attempts, evidence coverage, variant ambiguity, unmapped actions, clock gaps, evaluator latency, cost, override rate, dependency failures, repair time, isolation violations, and knowledge-revision acceptance.

### Delivery order

1. **V0 evidence substrate:** add attempt lineage and evaluable-subject rules, RunLifecycle terminality, durable child-Session activation, phase spans, trusted preconditions, Session durability boundaries, transactional source outboxes, legacy-run classification, and release migrations. No scoring is enabled.
2. **V1 discovery and readiness:** add the read-only Agent preset catalogue tool, generic manager discovery protocol, runtime dependency declarations, readiness checks, and Skill/tool/KB publication gates. Keep business routing out of manager prompts.
3. **V2 deterministic evaluation:** add evaluation-standard schema and compiler ownership, evaluation database, evidence snapshots, path alignment, hard-gate providers, outcome/process/standard states, non-comparable behavior, and read-only APIs.
4. **V3 Web inspection:** add overview, bindings, evaluation standards, evaluations, adjudications, dependency health, evidence, states, locale ownership, RPC access policy, snapshots, and browser tests.
5. **V4 knowledge and stewardship:** add compare-and-swap revision, page-version mapping, rebase, conflict queue, review UI, visible `evaluation_steward`, onboarding and maintenance workflows, and all-or-nothing backup support.
6. **V5 advisory evaluation:** add the hidden evaluator, fail-closed redaction, scheduled sweep, consolidation, sampling lineage, and cost or isolation gates.
7. **V6 automatic consequences:** add the decision ledger, calibration cohorts, rollback, and a second adversarial review before any score can affect Agent selection or human workflow.

## Alternatives considered

**Add a Capability business object between Agent and task.** Rejected because the Agent system prompt already defines execution discipline and the operation manual defines the task procedure. A Capability layer would duplicate routing and permission truth and become another thing to keep synchronized.

**Keep detailed Agent routing in the manager system prompt.** Rejected because every new Agent or operation would require prompt edits, context growth, and a second catalogue that drifts from the preset registry.

**Reuse `list_agents` as the Agent catalogue.** Rejected because it lists live child Sessions, not available presets. Giving it catalogue semantics would make one tool mean two unrelated things.

**Preload all preset descriptions in the `subagent` parameter.** Rejected as the primary discovery mechanism because it grows with the catalogue and cannot support on-demand reading, filtering, or readiness state.

**Keep a separate EvaluationTemplate object.** Rejected because the standard must be the single scoring authority. A template and a standard with overlapping weights and thresholds would create two editable sources of truth.

**Treat every missing step as an Agent defect.** Rejected because legitimate conditional omissions, valid alternative paths, stale manuals, and evidence gaps require different outcomes.

**Treat every completed task as a full success.** Rejected because a verified business outcome does not excuse missing safety, authorization, or audit steps.

**Raise a standard automatically after a high score.** Rejected because one easy run, incomplete evidence, or a lucky environment can inflate the score. Calibration requires repeated evidence and independent approval.

**Score dependency failures as zero.** Rejected because a missing Skill, tool, or knowledge space is a platform or configuration failure, not evidence of poor Agent behavior.

**Create one evaluator per business domain.** Rejected because lifecycle and output schema are shared; domain differences belong in versioned standards and rubrics.

## Acceptance criteria

### Delivered in this implementation

- The evaluation database migrates through schema v4 and preserves existing records, bindings, jobs, and receipts.
- Local Skill invocations with an observed start and end, a supported child descriptor, an enabled Agent binding, and one unambiguous standard are persisted immutably and evaluated after settlement.
- Skill jobs are idempotent by invocation ID; a missing tool result is insufficient evidence, and a missing Skill or tool dependency is blocked rather than scored against the Agent.
- Each delivered result reports independent outcome, process, evidence, standard, and attribution states; high scores only create calibration candidates.
- Default bindings are seeded only when absent, so operator changes are preserved.
- The evaluation API, standard preview, knowledge revision proposal, publication receipt, migration tests, Skill evidence tests, build checks, and documentation gates pass.

### Later production phases

- A rerun creates a new immutable execution attempt; the prior attempt, node results, evaluation, and evidence digest remain unchanged.
- Every attempt records root and parent attempt IDs and subject role; exactly one binding-selected root business attempt enqueues evaluation, while nested attempts remain evidence.
- RunLifecycle settles on authoritative business or DAG terminal status, reconciles stale and legacy attempts, and never treats Session `turn/end` alone as success.
- DAG node activation requires durable child-Session persistence; ephemeral or failed flush yields history-degraded and no evaluation job.
- Every DAG node attempt records its child Session, phase facts, definition digest, and explicit evidence `throughSeq` and persistence revision.
- Terminal source state and its outbox entry commit atomically; a crash, duplicate delivery, or relay retry cannot lose or double-settle an evaluation job.
- Evaluation workload cannot change target run status and passes a measured isolation gate for model quota, host resources, and queue priority.
- The manager discovers presets through the read-only catalogue tool and dispatches with the selected `agent_preset`; it does not contain a per-Agent routing table.
- The catalogue lists only visible, delegable presets and exposes broken and dependency states; hidden evaluator presets never appear to the manager.
- Adding an operation in an existing business domain requires no Agent system-prompt change; adding a new business domain updates the Agent definition, permissions, knowledge spaces, and dependencies through review.
- A cold-start run and a later authenticated run select different evidence-backed variants; the authenticated baseline excludes login and does not reward or penalize its omission.
- Missing, expired, conflicting, or self-asserted preconditions yield `insufficient_evidence` or preserve login as required; they never select the shortest path.
- A step duration uses complete phase facts; parallel wait, preparation, commit delay, platform retry, and human wait are separated, and incomplete spans are non-comparable.
- Deterministic alignment does not consume LLM classifications; advisory findings cite evidence, expose confidence and opposing evidence, and cannot change a hard gate or score.
- Each hard gate has an independent evidence provider; without one, the result is partial instead of falsely failed or passed.
- A valid conditional omission and a valid alternative path are not automatically penalized as missing steps.
- A verified outcome with a missing non-critical step produces `partial` and a standard-review candidate; a missing safety or authorization step fails its hard gate.
- A standard dispute creates an adjudication and revision proposal; the target Agent is not penalized for a confirmed standard or manual defect.
- The steward can author and explain standards but cannot approve its own standard, adjudication, or publication.
- Agent, workflow, and standard selectors use authoritative catalogues and never accept free-text IDs; friendly names do not include `@version`.
- The Web surface exposes overview, bindings, evaluation standards, evaluations, adjudications, dependency health, knowledge review, and audit with localized states.
- Required Skills and tools are checked before business execution; a missing `system-ops-guide` blocks `system_ops` and is excluded from business scoring.
- A dependency failure records a structured error, does not retry a permanently missing Skill, and appears in platform reliability metrics.
- Agent publication gates verify every named Skill exists, is enabled, is model-invocable, and is readable through the composed provider.
- Evaluation-derived model input is reconstructable from a Session log; any new `SessionEventMap` member updates the TypeScript and Python SDK expected outputs in the same change.
- Existing AgentOps and DSH tests remain green; new schema, path alignment, API, UI, migration, backup, isolation, security, snapshot, and browser tests run under their applicable gates.

## Risks

**Source history changes are externally perceptible.** Execution attempts, child Session references, and outboxes change the DAG run database contract. They need migrations, upgrade guidance, retained old generations, and snapshot updates before evaluation work begins.

**Agent preset discovery can become stale or over-broad.** The catalogue must read the live registry and Agent definitions, apply visibility and delegation policy, and record the catalogue revision used for dispatch. A broken preset must remain visible as broken, not silently disappear.

**Manager routing can still become a hidden policy layer.** The generic discovery protocol must not be replaced by per-Agent prompt branches. Catalogue descriptions need bounded, maintained metadata, and ambiguous tasks must be clarified instead of guessed.

**Variant selection can silently weaken assessment.** Authentication and record state expire or change. Trusted claims need scope and validity, volatile facts need revalidation, and tests must prove unknown state never selects a shortcut.

**Tool traces may still hide business steps.** One `ssh_exec` can cover login, reset, and verification. The first release must show evidence gaps and require provider action metadata before per-step claims are trusted.

**Phase instrumentation adds overhead and clock complexity.** Preparing, dispatch, work, settlement, and commit are not one duration. Instrumentation must be bounded and asynchronous where possible, and clock rollback or missing phases must degrade to insufficient evidence.

**Duration baselines drift.** Agent versions, tools, environment, and data volume change. Baselines require versioned calibration windows, sample counts, and explicit recalibration; a stale baseline becomes non-comparable.

**Path alignment has ambiguous mappings.** Repeated similar actions, nested PTC calls, and parallel calls can match more than one reference step. The aligner must expose alternatives and confidence rather than choosing silently.

**Advisory findings can be injected or biased.** Trace text can contain instructions aimed at the evaluator. Structured evidence, delimited data, citations, opposing evidence, and separation from scoring reduce but do not eliminate this risk; human review remains required.

**A standard can be wrong.** Initial manuals and standards are hypotheses. The design must retain disputes, alternative paths, and standard revisions instead of treating every deviation as Agent error.

**Automatic calibration can cause standard drift.** Repeated high scores can reflect easy tasks or incomplete evidence. Calibration needs sample windows, independence, and review; no single high score changes a standard.

**Evaluation cost can outgrow value.** Raw Session logs are large. Sampling, bounded evidence, bounded execution, and resource isolation are required; full evaluation of every call would harm both cost and normal workload.

**Knowledge CAS can lose concurrent good revisions.** A stale proposal can be rebased incorrectly or dropped. The system needs retain-and-rebase behavior, conflict queues, and reviewer visibility into which evidence survived.

**A separate database weakens referential integrity.** Source attempts, tasks, Sessions, and knowledge documents can outlive or disappear independently. Reconciliation must mark missing evidence and preserve historical references instead of cascading deletion.

**Dependency failures can be misattributed.** A missing Skill, tool, or knowledge space must be a typed blocked state, not a low score. Readiness checks and publication gates are required before business execution.

**Evaluation can become an unreviewed authority.** Scores can influence future Agent selection or human judgment. Calibration, override audit, score explanations, adjudication records, and rollback are required before automatic consequences.

**Cross-language and UI scope can hide correctness gaps.** A polished dashboard can display a plausible but untraceable score. API contracts and acceptance tests must prioritize evidence-backed values over visual completeness.
