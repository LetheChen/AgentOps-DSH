---
description: "The AgentOps host routes: agent, schedule, archive, surface, and tool-catalogue endpoints behind one plugin."
kind: "package-reference"
---

# @agentops/dsh-host

English | [中文](README.zh.md)

## Summary

This package is the read side of the Agent management screens. It scans the legacy `config/agents/*.yaml` directory, exposes schedules and archive metadata, publishes the surface inventory and verified image assets the client renders, and serves the legacy tool catalogue with its DSH migration targets. Directory-backed routes register only when the deployment supplies the matching directory or file, so an unconfigured profile serves no data rather than failing at request time.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Use it when serving Agent management reads; writes go through the migration contracts package. Agents publish image cards with `present_content` and `content_type: "image"`; that path stores screenshot, workspace, or remote image bytes under a SHA-256 digest and serves only verified raster formats. `present_content` accepts `data`, `surface`, and `content` as objects; JSON-encoded object strings are decoded at the tool boundary for compatibility with model calls.

The package serves these routes:

| Route | Returns |
|---|---|
| `GET /api/agentops/agents` | The Agent catalogue read from the configured YAML directory |
| `GET /api/agentops/schedules` | Scheduled runs and their recorded archive metadata |
| `GET /api/agentops/archive` | Files the Agents produced |
| `GET /api/agentops/surfaces` | The generative-UI surface inventory |
| `GET /api/agentops/surfaces/asset?digest=<sha256>` | One content-addressed PNG, JPEG, WebP, or GIF published with a surface |
| `GET /api/agentops/tools` | The legacy tool catalogue and each tool's DSH migration target |
| `POST /api/agentops/session-fleet` | Bounded messages, delegations, reports, task events, step count, and estimated cost for requested Sessions |

Scheduled entries pin both `workflow_id` and `agent_preset`. A due entry creates a Session for that Agent preset and sends one fixed `dag_run` instruction with the stored inputs. It does not create the generic `agentops` dispatcher, and it tells the target Agent not to rerun nodes, start other workflows, query business data, or write knowledge. When `agent_preset` is empty, the runtime infers it only if every agent node in the workflow names the same preset; otherwise triggering fails visibly.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

| File | Responsibility |
|---|---|
| `src/agents.ts` | Agent catalogue route over the legacy YAML directory |
| `src/schedules.ts` | Schedule and archive reads |
| `src/tool-catalog.ts` | Tool catalogue and DSH migration targets for the permission matrix |
| `src/surfaces.ts` | Surface storage, image assets, publication routes, and the `present_content` tool |
| `src/dsh.ts` | Plugin entry and route registration |
| `src/session-fleet.ts` | Read-only Session fleet detail route and bounded log fold |
| `src/model-pricing.ts` | Background models.dev price catalogue for bounded Session cost estimates |
| `src/preset-catalog.ts` | Read-only Agent preset discovery and Skill dependency readiness |

Session fleet details include the Session creation time, `step/start` count, bounded per-assistant `usagePoints`, and an optional `costUsd` estimate. Cost multiplies cumulative `tokenUsage` by list prices from `https://models.dev/api.json` using `modelSelection`; a DeepSeek-family fallback is available before the catalogue fetch completes. The result is a reference estimate, not a provider invoice. The catalogue is refreshed in the background with a one-hour in-memory TTL.

The tool catalogue comes from `agentops/mappings/tool-map.yaml`, which lists each legacy tool's display name, description, allowed business domains, and approval requirement, plus the DSH plugin and tool that replaced it. A tool with no DSH equivalent carries a `note` saying why.

The `agent_preset_catalog` tool gives a dispatcher a bounded, read-only roster and routing summary. `list` omits hidden presets and reports broken or dependency-unready rows; `read` returns tools, knowledge bases, output artifacts, and Skill readiness without the full system prompt. The `system_ops` Agent declares `system-ops-guide` in `required_skills`, so a missing or disabled Skill is visible before delegation.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`../client/`](../client/README.md) — the panels that consume these routes

-----

<a id="model-experience"></a>
## Model Experience

None, as this package exposes routes, storage, and fixed tool definitions without constructing model input.

#### KV Cache effect

None; this package neither constructs nor sends model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Directory-backed routes need configuration** — `/agents`, `/schedules`, and `/archive` register only when `agentDir`, `schedulesFile`, and `archiveDir` are non-empty.
- **Tool catalogue route needs configuration** — `/tools` registers only when `toolMapFile` (or `AGENTOPS_TOOL_MAP_FILE`) is non-empty.
- **Malformed tool map serves an empty catalogue** — unreadable YAML reports an empty catalogue instead of a missing deployment, so the page shows no tools rather than claiming the deployment is absent.
- **Read-only** — the package never writes agent YAML; saving needs the migration contracts path. Surface images are removed when no remaining card references their digest.
- **Host-served images are raster only** — stored image assets serve PNG, JPEG, WebP, and GIF; SVG and HTML are excluded so the Host never publishes active content.
- **Surface order is user-owned** — new cards append, republishing a view id keeps its slot, and `/api/agentops/surfaces/reorder` writes the full drag order; a partial, duplicated, or unknown sequence is rejected.
- **Surface store is never closed** — the surface registry keeps its store for the process lifetime.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
