---
description: "The AgentOps Web GUI panels: agents, workflows, training, Session collaboration, Generative-UI run log, schedules, vault, security, knowledge, and task views."
kind: "package-reference"
---

# @agentops/dsh-client

English | [中文](README.zh.md)

## Summary

Every AgentOps screen in the Web GUI is one panel registered by this package. Panels read `/api/agentops/*` routes directly and render the host response; the workflow panel also keeps its open workflow, YAML draft, validation state, compiled preview, Agent node library, and current canvas selection. The `agentopsWorkflows`, `agentopsAgents`, `agentopsCollaboration`, `agentopsSecurity`, `agentopsEvaluation`, `agentopsMenu`, `agentopsTasks`, and `agentopsPage` locale namespaces cover English, Chinese, Japanese, Spanish, French, German, Russian, and Portuguese.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Use it when adding or changing an AgentOps screen; the host side lives in the sibling packages.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| File | Responsibility |
|---|---|
| `src/client/index.ts` | Slot registration, locale namespaces, and the sidebar entries driven by `menu.ts` |
| `src/client/menu.ts` | The sidebar groups and entries: one row per panel, with its dictionary namespace, key, and glyph |
| `src/client/menu-locales.ts` | Sidebar group and top-level panel labels for the eight registered languages |
| `src/client/task-locales.ts` | Task group and task panel labels for the eight registered languages |
| `src/index.ts`, `src/config.ts` | Host injection and validation of `__DSH_AGENTOPS_CLIENT_CONFIG__`; collaboration polling defaults to 3,000 ms with a range of 1–2,147,483,646 ms |
| `src/client/*-panel.tsx` | One module per screen |
| `src/client/agent-catalogue-api.ts` | Parsed Agent-directory responses for the canvas node library |
| `src/client/collaboration-locales.ts` | Collaboration and Session-scheduling dictionaries for the eight registered languages |
| `src/client/session-collaboration-family.ts` | Pure Session-list projection into the current Session's Agent scheduling family |
| `src/client/session-collaboration-panel.tsx` | Conversation View adapter that renders the Session fleet cards for every Session |
| `src/client/session-fleet-api.ts` | Strict parsing of `POST /api/agentops/session-fleet` details and missing Session ids |
| `src/client/session-fleet-model.ts` | Pure fleet projections for Agent metadata, cost, tasks, events, Gantt rows, and network layout |
| `src/client/session-fleet-panel.tsx` | Session fleet loader, polling, and header |
| `src/client/session-fleet-cards.tsx` | Fleet timeline, Token ledger, Agent network, collaboration lanes, tasks, and event inspector |
| `src/client/run-history-api.ts` | Paged workflow-run requests with status, workflow, and Session filters plus strict list/detail response parsing |
| `src/client/security-api.ts` | Strict parsing and request errors for the four read-only security endpoints |
| `src/client/security-locales.ts` | Security dictionaries for the eight registered languages |
| `src/client/evaluation-api.ts` | Typed evaluation requests, HTTP status errors, and plain-text route failure handling |
| `src/client/evaluation-panel.tsx` | Evaluation overview, standards, bindings, records, queue, and knowledge revision review |
| `src/client/evaluation-locales/` | Evaluation-center dictionaries for the eight registered languages |
| `src/client/workflow-editor-api.ts` | Typed browser-fetch wrappers and strict response parsing for the catalogue, source, validation, source-only edits, CAS save, run hints, and workflow launch |
| `src/client/workflow-editor-logic.ts` | Pure source selection, request ordering, and validation helpers |
| `src/client/workflow-yaml-editor.tsx` | YAML textarea, line gutter, issue list, and issue navigation |
| `src/client/workflow-dag-canvas.tsx` | Editable SVG DAG with issue-node highlighting and node/edge selection |
| `src/client/workflow-dag-layout.ts` | Deterministic node placement and edge routing |
| `src/client/workflow-run-form.tsx` | Host-declared run inputs, typed validation, and explicit workflow launch |
| `src/client/locales.ts` | Workflow-panel dictionaries for the eight registered languages |
| `src/panel.tsx` | Shared panel shell |

The sidebar has five groups and two top-level panels. **Monitoring center** is the first top-level AgentOps entry and **Knowledge management** is the other; group rows only expand and collapse their children and open no page of their own. **Agent management** contains workflow management, Agent management, and Agent training; **Capabilities** contains connector instances, log collection, deployments, skills, and schedules; **Task management** contains the task board, projects, and inbox; **Operations** contains the run log and control-plane audit; **Security management** contains users, roles, login sessions, and API tokens. The run log keeps only Generative-UI publication records. Collaboration is no longer a sidebar entry: it is a Conversation View tab after Chat and Trajectory on every Session. `menu.ts` is the only place that describes this layout, and it names the dictionary namespace and key behind every label, so a missing label or glyph is a compile error. The generative-UI panel renders A2UI surfaces, including safe HTTP(S) images and Host-served content-addressed image cards published through `present_content` with `content_type: "image"`. Cards are dragged with the mouse to reorder the board; the order persists, replacing a card keeps its slot, and a new card appends. The generative-UI screen also registers a localized entry on the native right-sidebar start page, so it can be opened without new content.

The workflow editor validates a changed draft after 350 ms without accepting a stale response for a newer draft. Selecting an issue moves the textarea to its one-based YAML line; a cycle issue also highlights every node in the reported cycle on the canvas. Save is compare-and-swap: a 409 preserves the draft, disables save, and requires an explicit reload from disk before another save.

The compiled tab renders generated source, zero-based scheduling layers, and the artifact digest. A successful validation replaces the preview with the artifact produced from that draft. A changed draft or failed validation keeps the last successful artifact and marks it stale. Request ordering prevents an older validation response from replacing a newer preview.

The workflow canvas combines an Agent node library, the DAG, and a node/edge inspector. Nodes and edges are selectable by pointer or Enter/Space. Schedule edges are solid; data edges are dashed and labelled with their output port. Every structural edit is applied to the current YAML draft through the host, and the returned candidate is not written until Save. A rejected edit keeps the draft, graph, and selection so the source and issue list stay aligned.

Canvas edits use the `compiled` artifact returned with the edit response and issue no extra preview request. The browser response parser rejects a successful validation or edit response when `source`, `layers`, or `digest` is missing or malformed.

The run form treats the host run hint as the authority for input names, types, defaults, and descriptions. It starts a session only after an explicit submit. A failed launch keeps the entered values visible with the host reason, so the user can correct the problem and retry.

Run queries read `GET /api/agentops/runs` with server-side status, workflow, and Session filters, offset paging, and a matching total; `GET /api/agentops/run` returns one run's node state and outputs. The Session filter matches the root run attribution, attempt parent Session, and node child Session. Browser parsing rejects unknown run or node states, negative or unsafe counts, and non-JSON output values; an HTTP failure retains its status for the caller.

The Collaboration view renders the same Session fleet cards for every Session; there is no workflow-only view or Session mode. It reads Session-list projections for `tokenUsage`, `contextPressure`, `agentTeam`, `subagentCatalog`, and `subagentTiming`, and posts the visible Agent family to `POST /api/agentops/session-fleet` for bounded log details. The cards show an Agent execution timeline of bucketed per-step Token increments with current/other Agent and Token-type views, a cumulative Token and cost ledger, an Agent relationship topology with branch-colored edges, collaboration lanes on a time axis, shared tasks or per-Agent work items, and an event inspector. They poll only while an Agent in the family is running and keep prior data when a poll fails. A missing Session log stays absent rather than being replaced with fabricated messages.

Security management contains four independent read-only panels. Each panel requests only its own endpoint: `GET /api/agentops/security/users`, `/roles`, `/sessions`, or `/tokens`. The users page renders the assigned role ids returned with each user. The token page renders only the stored descriptor fields (`id`, `userId`, `name`, `prefix`, `createdAt`, and `revokedAt`); the endpoint exposes neither plaintext nor a hash. These panels have no create, edit, delete, issue, or revoke controls.

The dependency graph opens first and shares one node inspector with the swimlane view. A rerun opens a confirmation dialog with **Only this node** selected by default; the other option also reruns every transitive scheduling downstream node. The request reuses the selected run's `inputs` from the activity response, and the dialog, close controls, and scope options are locked while it is pending. Success closes the dialog, publishes a localized Toast through `shell.overlay`, then refreshes activity. The Toast remains after a run switch or panel unmount. Failures render only a localized error code and never copy the server `message`, `issues`, paths, or `sessionId` into the UI.

Run activity is the only source for the swimlane board, dependency graph, timeline, and Gantt. Schedule levels and solid edges use only `scheduleEdges`; dashed data edges use only `dataEdges` and never change topology. Timeline and Gantt times use persisted timestamps and durations, never the current clock.

The dependency graph accepts at most 200 nodes and shows an explicit message instead of drawing over that limit; the swimlane view still lists every activity node.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`../dag/`](../dag/README.md) — the workflow editor routes
- [`../workflow-catalog/`](../workflow-catalog/README.md) — exact source reads and CAS writes

-----

<a id="model-experience"></a>
## Model Experience

None, as this package renders the AgentOps screens without constructing model input.

#### KV Cache effect

None; this package neither constructs nor sends model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Browser fetch, not Remote** — panels call `fetch` directly, so responses have no shared typed contract and bypass per-method authorization.
- **Canvas edits are structural** — the canvas adds and removes nodes and schedule/data edges. Dragging a node template onto the canvas only selects that template; you still configure it in the node library and click **Add node**. The canvas does not edit every node field or place nodes at arbitrary positions.
- **UI tests use jsdom** — rendering and interaction are covered, but this package has no real-browser or responsive-layout assertion.
- **Run inventory has no usage totals** — the run list exposes status, workflow, start, finish, error, and attribution, but no token or cost totals, human-in-the-loop events, or node input payloads.
- **Session collaboration details are bounded** — the log route returns at most 120 messages, 64 delegations, and 120 task events per Session; larger histories are clipped and marked `truncated`.
- **Cost is an estimate** — the Host prices cumulative Session usage from models.dev list rates and a DeepSeek-family fallback; the card value is not a provider invoice.
- **Security screens are read-only** — they expose no mutation UI or HTTP writes. Token issuance runs through the audited `security_token_issue` Agent tool mounted by the AgentOps tools preset and deployment, and its plaintext is shown once.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
