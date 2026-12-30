/**
 * Durable run state for the DAG engine.
 *
 * One row per run plus one row per node, so a crashed host can show what was
 * running and resume can reuse completed node outputs. Uses `node:sqlite`
 * (no native dependency), matching the knowledge repository.
 */

import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

import type { NodeState, NodeStatus, RunState } from './types.js'

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS runs (
  run_id      TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  status      TEXT NOT NULL,
  inputs      TEXT,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  error       TEXT,
  agent_id    TEXT,
  session_id  TEXT
);

CREATE TABLE IF NOT EXISTS run_nodes (
  run_id      TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
  node_id     TEXT NOT NULL,
  status      TEXT NOT NULL,
  attempts    INTEGER NOT NULL,
  started_at  TEXT,
  finished_at TEXT,
  error       TEXT,
  chosen_port TEXT,
  outputs     TEXT,
  actor       TEXT,
  PRIMARY KEY (run_id, node_id)
);
`

/** Schema generation written to `PRAGMA user_version`. */
export const DAG_RUN_SCHEMA_VERSION = 1

const ATTEMPT_SCHEMA = `
CREATE TABLE IF NOT EXISTS run_attempts (
  attempt_id        TEXT PRIMARY KEY,
  run_id            TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
  root_attempt_id   TEXT NOT NULL,
  parent_attempt_id TEXT,
  subject_role      TEXT NOT NULL CHECK (subject_role IN ('business_root','nested_dag')),
  attempt_no        INTEGER NOT NULL CHECK (attempt_no >= 1),
  workflow_id       TEXT NOT NULL,
  definition_digest TEXT,
  input_digest      TEXT NOT NULL,
  parent_session_id TEXT,
  agent_id          TEXT,
  status            TEXT NOT NULL CHECK (status IN (
    'running','completed','failed','cancelled','unknown','history_degraded','legacy_not_evaluable'
  )),
  started_at        TEXT NOT NULL,
  finished_at       TEXT,
  error             TEXT,
  evidence_digest   TEXT,
  trusted_claims_json TEXT NOT NULL DEFAULT '[]',
  created_at        TEXT NOT NULL,
  UNIQUE(run_id, attempt_no)
);

CREATE INDEX IF NOT EXISTS idx_run_attempts_run ON run_attempts(run_id, attempt_no);
CREATE INDEX IF NOT EXISTS idx_run_attempts_parent ON run_attempts(parent_attempt_id);

CREATE TABLE IF NOT EXISTS run_attempt_nodes (
  attempt_id        TEXT NOT NULL REFERENCES run_attempts(attempt_id) ON DELETE CASCADE,
  node_id           TEXT NOT NULL,
  status            TEXT NOT NULL,
  attempts          INTEGER NOT NULL CHECK (attempts >= 0),
  started_at        TEXT,
  finished_at       TEXT,
  error             TEXT,
  chosen_port       TEXT,
  actor             TEXT,
  output_digest     TEXT,
  PRIMARY KEY (attempt_id, node_id)
);

CREATE INDEX IF NOT EXISTS idx_run_attempt_nodes_attempt ON run_attempt_nodes(attempt_id, node_id);

CREATE TABLE IF NOT EXISTS run_node_attempts (
  node_attempt_id      TEXT PRIMARY KEY,
  attempt_id           TEXT NOT NULL REFERENCES run_attempts(attempt_id) ON DELETE CASCADE,
  node_id              TEXT NOT NULL,
  attempt_no           INTEGER NOT NULL CHECK (attempt_no >= 1),
  business_role        TEXT,
  child_session_id     TEXT,
  status               TEXT NOT NULL CHECK (status IN ('running','completed','failed','skipped')),
  started_at           TEXT NOT NULL,
  finished_at          TEXT,
  child_session_through_seq INTEGER,
  persistence_revision TEXT,
  durability           TEXT NOT NULL CHECK (durability IN ('pending','durable','history_degraded')),
  phases_json          TEXT NOT NULL DEFAULT '[]',
  output_digest        TEXT,
  error                TEXT,
  created_at           TEXT NOT NULL,
  UNIQUE(attempt_id, node_id, attempt_no)
);

CREATE INDEX IF NOT EXISTS idx_run_node_attempts_attempt ON run_node_attempts(attempt_id, node_id, attempt_no);

CREATE TABLE IF NOT EXISTS run_outbox (
  event_id         TEXT PRIMARY KEY,
  attempt_id       TEXT NOT NULL REFERENCES run_attempts(attempt_id) ON DELETE CASCADE,
  event_type       TEXT NOT NULL,
  payload          TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','dead')),
  available_at     TEXT NOT NULL,
  claimed_by       TEXT,
  lease_expires_at TEXT,
  attempts         INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  delivered_at     TEXT,
  last_error       TEXT,
  created_at       TEXT NOT NULL,
  UNIQUE(attempt_id, event_type)
);

CREATE INDEX IF NOT EXISTS idx_run_outbox_pending ON run_outbox(status, available_at, created_at);
`

/**
 * Which Agent and session a run belongs to.
 *
 * Attribution is what lets the supervision panel group runs by Agent instead of
 * by workflow id, so a bubble names the Agent that owns the workflow rather
 * than an anonymous run.
 */
export interface RunAttribution {
  /** Agent preset id that owns the workflow. */
  readonly agentId?: string
  /** Session the run executes in. */
  readonly sessionId?: string
  /** Node id to the business role it ran as, for supervision grouping. */
  readonly actors?: Readonly<Record<string, string>>
}

/** Identity and status of one persisted run. */
export interface RunSummary {
  runId: string
  workflowId: string
  status: RunState['status']
  startedAt: string
  finishedAt?: string
  error?: string
  /** Agent preset that owns the workflow, when the run recorded one. */
  agentId?: string
}

/** Optional predicates for paged run listing. */
export interface RunListFilter {
  offset?: number
  status?: RunState['status']
  workflowId?: string
  agentId?: string
  /** Root or child Session identity attributed to the run. */
  sessionId?: string
}

/** One run with its workflow identity and full node state. */
export interface RunRecord {
  workflowId: string
  state: RunState
}

/** Role one execution attempt plays in the attempt tree. */
export type RunAttemptSubjectRole = 'business_root' | 'nested_dag'

/** Durable lifecycle of one execution attempt. */
export type RunAttemptStatus =
  | RunState['status']
  | 'unknown'
  | 'history_degraded'
  | 'legacy_not_evaluable'

/** Optional lineage and definition facts for a new execution attempt. */
export interface BeginAttemptOptions {
  /** Parent attempt in the same run; omitted for the first attempt. */
  readonly parentAttemptId?: string
  /** Root business attempt; defaults to the new attempt for a root activation. */
  readonly rootAttemptId?: string
  /** Role this attempt plays in the attempt tree. */
  readonly subjectRole?: RunAttemptSubjectRole
  /** Digest of the exact workflow definition used by this attempt. */
  readonly definitionDigest?: string
  /** Trusted, source-owned facts available to conditional evaluation. */
  readonly evidenceClaims?: readonly RunTrustedEvidenceClaim[]
}

/** One source-owned fact used to select a conditional evaluation variant. */
export interface RunTrustedEvidenceClaim {
  readonly key: string
  readonly value: string | number | boolean | null
  /** Identity of the trusted provider that observed the fact. */
  readonly source: string
  readonly observedAt: string
  /** Expiry after which this fact cannot select a variant. */
  readonly expiresAt?: string
}

/** One immutable attempt identity and its terminal evidence. */
export interface RunAttemptRecord {
  readonly attemptId: string
  readonly runId: string
  readonly rootAttemptId: string
  readonly parentAttemptId?: string
  readonly subjectRole: RunAttemptSubjectRole
  readonly attemptNo: number
  readonly workflowId: string
  readonly definitionDigest?: string
  readonly inputDigest: string
  readonly parentSessionId?: string
  readonly agentId?: string
  readonly status: RunAttemptStatus
  readonly startedAt: string
  readonly finishedAt?: string
  readonly error?: string
  readonly evidenceDigest?: string
  readonly trustedClaims: readonly RunTrustedEvidenceClaim[]
  readonly createdAt: string
}

/** One immutable node-state snapshot belonging to a terminal attempt. */
export interface RunAttemptNodeRecord {
  readonly attemptId: string
  readonly nodeId: string
  readonly status: NodeStatus
  readonly attempts: number
  readonly startedAt?: string
  readonly finishedAt?: string
  readonly error?: string
  readonly chosenPort?: string
  readonly actor?: string
  readonly outputDigest?: string
}

/** One monotonic node phase, paired with wall-clock ordering facts. */
export interface RunNodePhaseSpan {
  readonly name: 'activation' | 'work' | 'durability' | 'teardown'
  readonly startedAt: string
  readonly finishedAt: string
  /** Elapsed time measured with a monotonic clock. */
  readonly durationMs: number
}

/** Lifecycle of one node activation inside an immutable run attempt. */
export type RunNodeAttemptStatus = 'running' | 'completed' | 'failed' | 'skipped'

/** Persistence result for a node child Session. */
export type RunNodeDurability = 'pending' | 'durable' | 'history_degraded'

/** One DAG node activation and its durable Session evidence. */
export interface RunNodeAttemptRecord {
  readonly nodeAttemptId: string
  readonly attemptId: string
  readonly nodeId: string
  readonly attemptNo: number
  readonly businessRole?: string
  readonly childSessionId?: string
  readonly status: RunNodeAttemptStatus
  readonly startedAt: string
  readonly finishedAt?: string
  readonly childSessionThroughSeq?: number
  readonly persistenceRevision?: string
  readonly durability: RunNodeDurability
  readonly phases: readonly RunNodePhaseSpan[]
  readonly outputDigest?: string
  readonly error?: string
}

/** Input that starts one node activation before child work begins. */
export interface StartRunNodeAttemptInput {
  readonly nodeAttemptId?: string
  readonly attemptId: string
  readonly nodeId: string
  readonly businessRole?: string
  readonly startedAt: string
}

/** Terminal evidence for one node activation. */
export interface SettleRunNodeAttemptInput {
  readonly nodeAttemptId: string
  readonly childSessionId?: string
  readonly status: Exclude<RunNodeAttemptStatus, 'running'>
  readonly finishedAt: string
  readonly childSessionThroughSeq?: number
  readonly persistenceRevision?: string
  readonly durability: Exclude<RunNodeDurability, 'pending'>
  readonly phases: readonly RunNodePhaseSpan[]
  readonly outputDigest?: string
  readonly error?: string
}

/** All immutable evidence stored for one execution attempt. */
export interface RunAttemptEvidenceSnapshot {
  readonly attempt: RunAttemptRecord
  readonly nodes: readonly RunAttemptNodeRecord[]
  readonly nodeAttempts: readonly RunNodeAttemptRecord[]
}

/** One source-owner event waiting for the evaluation relay. */
export interface RunOutboxRecord {
  readonly eventId: string
  readonly attemptId: string
  readonly eventType: string
  readonly payload: string
  readonly status: 'pending' | 'delivered' | 'dead'
  readonly availableAt: string
  readonly attempts: number
  readonly createdAt: string
}

interface RunRow {
  run_id: string
  workflow_id: string
  status: string
  started_at: string
  finished_at: string | null
  error: string | null
  inputs: string | null
  agent_id: string | null
}

interface NodeRow {
  node_id: string
  status: string
  attempts: number
  started_at: string | null
  finished_at: string | null
  error: string | null
  chosen_port: string | null
  outputs: string | null
  actor: string | null
}

interface CountRow {
  count: number
}

/** SQLite-backed storage for run states and their node states. */
export class SqliteRunStore {
  readonly #db: DatabaseSync

  constructor(path: string) {
    this.#db = new DatabaseSync(path)
    try {
      this.#db.exec('PRAGMA foreign_keys = ON')
      const version = readRunSchemaVersion(this.#db)
      if (version > DAG_RUN_SCHEMA_VERSION) {
        throw new Error(
          `DAG run database schema version ${version} is newer than supported ${DAG_RUN_SCHEMA_VERSION}`,
        )
      }
      this.#db.exec('BEGIN')
      try {
        this.#db.exec(SCHEMA)
        // Older databases predate attribution and inputs; add what is missing
        // so an upgrade never drops an existing run history.
        this.#addColumnIfMissing('runs', 'inputs', 'TEXT')
        this.#addColumnIfMissing('runs', 'agent_id', 'TEXT')
        this.#addColumnIfMissing('runs', 'session_id', 'TEXT')
        this.#addColumnIfMissing('run_nodes', 'actor', 'TEXT')
        this.#db.exec(ATTEMPT_SCHEMA)
        this.#addColumnIfMissing('run_attempts', 'trusted_claims_json', "TEXT NOT NULL DEFAULT '[]'")
        if (version === 0) this.#db.exec(`PRAGMA user_version = ${DAG_RUN_SCHEMA_VERSION}`)
        assertAttemptSchema(this.#db)
        this.#db.exec('COMMIT')
      } catch (error) {
        this.#db.exec('ROLLBACK')
        throw error
      }
    } catch (error) {
      this.#db.close()
      throw error
    }
  }

  #addColumnIfMissing(table: string, column: string, type: string): void {
    const columns = this.#db.prepare(`PRAGMA table_info(${table})`).all()
    const present = columns.some((entry) => {
      if (!('name' in entry)) return false
      return entry.name === column
    })
    if (!present) this.#db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
  }

  /** Close the database handle. */
  close(): void {
    this.#db.close()
  }

  /**
   * Upsert a run and all of its node states inside one transaction. When an
   * attempt is supplied, its terminal state and the source outbox row commit in
   * the same transaction as the run snapshot.
   * @param state - settled or in-progress run state.
   * @param workflowId - the definition identity (may differ from runId).
   * @param attribution - Agent and session the run belongs to.
   * @param attemptId - immutable attempt receiving this snapshot.
   * @param attemptStatus - source-owned settlement status override, used when durable node evidence is incomplete.
   */
  save(
    state: RunState,
    workflowId: string = state.runId,
    attribution: RunAttribution = {},
    attemptId?: string,
    attemptStatus?: RunAttemptStatus,
  ): void {
    const terminal = state.status !== 'running'
    const settledStatus = attemptStatus ?? state.status
    const nodeAttempts = attemptId === undefined ? [] : this.#nodeAttempts(attemptId)
    const evidenceDigest = terminal ? evidenceDigestOf(state, workflowId, settledStatus, nodeAttempts) : undefined
    this.#db.exec('BEGIN')
    try {
      if (attemptId !== undefined) {
        const currentRaw = this.#db.prepare('SELECT * FROM run_attempts WHERE attempt_id = ?').get(attemptId)
        if (currentRaw === undefined) throw new Error(`unknown run attempt: ${attemptId}`)
        const current = readAttemptRow(currentRaw)
        if (current.status !== 'running') {
          if (state.status !== 'running' && current.status === settledStatus && current.evidenceDigest === evidenceDigest) {
            this.#db.exec('COMMIT')
            return
          }
          throw new Error(`run attempt ${attemptId} is already settled as ${current.status}`)
        }
      }
      this.#db.prepare(`
        INSERT INTO runs(run_id, workflow_id, status, inputs, started_at, finished_at, error, agent_id, session_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id) DO UPDATE SET
          status = excluded.status, inputs = excluded.inputs,
          finished_at = excluded.finished_at, error = excluded.error,
          agent_id = COALESCE(excluded.agent_id, runs.agent_id),
          session_id = COALESCE(excluded.session_id, runs.session_id)
      `).run(
        state.runId, workflowId, state.status, JSON.stringify(state.inputs ?? {}), state.startedAt,
        state.finishedAt ?? null, state.error ?? null,
        attribution.agentId ?? null, attribution.sessionId ?? null,
      )

      const upsert = this.#db.prepare(`
        INSERT INTO run_nodes(run_id, node_id, status, attempts, started_at, finished_at, error, chosen_port, outputs, actor)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(run_id, node_id) DO UPDATE SET
          status = excluded.status, attempts = excluded.attempts,
          started_at = excluded.started_at, finished_at = excluded.finished_at,
          error = excluded.error, chosen_port = excluded.chosen_port, outputs = excluded.outputs,
          actor = COALESCE(excluded.actor, run_nodes.actor)
      `)
      for (const [nodeId, node] of Object.entries(state.nodes)) {
        upsert.run(
          state.runId, nodeId, node.status, node.attempts,
          node.startedAt ?? null, node.finishedAt ?? null,
          node.error ?? null, node.chosenPort ?? null,
          node.outputs === undefined ? null : JSON.stringify(node.outputs),
          attribution.actors?.[nodeId] ?? null,
        )
      }

      if (attemptId !== undefined) {
        if (terminal) {
          const snapshot = this.#db.prepare(`
            INSERT INTO run_attempt_nodes(
              attempt_id, node_id, status, attempts, started_at, finished_at,
              error, chosen_port, actor, output_digest
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(attempt_id, node_id) DO NOTHING
          `)
          for (const [nodeId, node] of Object.entries(state.nodes)) {
            snapshot.run(
              attemptId,
              nodeId,
              node.status,
              node.attempts,
              node.startedAt ?? null,
              node.finishedAt ?? null,
              node.error ?? null,
              node.chosenPort ?? null,
              attribution.actors?.[nodeId] ?? null,
              node.outputs === undefined ? null : digestJson(node.outputs),
            )
          }
        }
        const updated = this.#db.prepare(`
          UPDATE run_attempts
          SET status = ?, finished_at = ?, error = ?, evidence_digest = ?
          WHERE attempt_id = ? AND status = 'running'
        `).run(
          settledStatus,
          state.finishedAt ?? null,
          state.error ?? null,
          evidenceDigest ?? null,
          attemptId,
        )
        if (updated.changes !== 1) throw new Error(`run attempt ${attemptId} was settled concurrently`)
        if (terminal) {
          const eventType = settledStatus === 'history_degraded' ? 'execution.degraded' : 'execution.settled'
          const eventId = `outbox_${digestJson({ attemptId, eventType }).slice(0, 24)}`
          const createdAt = state.finishedAt ?? new Date().toISOString()
          this.#db.prepare(`
            INSERT INTO run_outbox(event_id, attempt_id, event_type, payload, available_at, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(attempt_id, event_type) DO NOTHING
          `).run(
            eventId,
            attemptId,
            eventType,
            JSON.stringify({
              attemptId,
              runId: state.runId,
              workflowId,
              status: settledStatus,
              evidenceDigest,
              finishedAt: state.finishedAt ?? null,
            }),
            createdAt,
            createdAt,
          )
        }
      }
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Record a run that has started but has no settled node yet.
   *
   * Live progress needs a run row before the first node settles, otherwise the
   * supervision view has nothing to attach node events to while the workflow is
   * still running.
   * @param runId - run identity.
   * @param workflowId - owning workflow id.
   * @param startedAt - ISO start timestamp.
   * @param inputs - resolved run inputs.
   * @param attribution - Agent and session the run belongs to.
   * @param options - parent/root lineage and definition facts.
   * @returns the created immutable attempt.
   */
  beginRun(
    runId: string,
    workflowId: string,
    startedAt: string,
    inputs: Readonly<Record<string, unknown>>,
    attribution: RunAttribution = {},
    options: BeginAttemptOptions = {},
  ): RunAttemptRecord {
    return this.#beginAttempt(false, runId, workflowId, startedAt, inputs, attribution, options)
  }

  /**
   * Append an immutable attempt to an existing logical run. Used by reruns.
   * @param runId - existing logical run identity.
   * @param workflowId - owning workflow id.
   * @param startedAt - ISO start timestamp of this attempt.
   * @param inputs - resolved run inputs.
   * @param attribution - Agent and session for this attempt.
   * @param options - parent/root lineage and definition facts.
   * @returns the created immutable attempt.
   */
  beginAttempt(
    runId: string,
    workflowId: string,
    startedAt: string,
    inputs: Readonly<Record<string, unknown>>,
    attribution: RunAttribution = {},
    options: BeginAttemptOptions = {},
  ): RunAttemptRecord {
    return this.#beginAttempt(true, runId, workflowId, startedAt, inputs, attribution, options)
  }

  #beginAttempt(
    existingRun: boolean,
    runId: string,
    workflowId: string,
    startedAt: string,
    inputs: Readonly<Record<string, unknown>>,
    attribution: RunAttribution,
    options: BeginAttemptOptions,
  ): RunAttemptRecord {
    const attemptId = `attempt_${randomUUID()}`
    const subjectRole = options.subjectRole ?? 'business_root'
    const rootAttemptId = options.rootAttemptId ?? attemptId
    const inputDigest = digestJson(inputs)
    const createdAt = new Date().toISOString()
    let attemptNo = 0
    this.#db.exec('BEGIN')
    try {
      if (existingRun) {
        const existing = this.#db.prepare('SELECT 1 AS ok FROM runs WHERE run_id = ?').get(runId)
        if (existing === undefined) throw new Error(`unknown run: ${runId}`)
        this.#db.prepare(`
          UPDATE runs
          SET workflow_id = ?, status = 'running', inputs = ?, finished_at = NULL, error = NULL,
              agent_id = COALESCE(?, agent_id), session_id = COALESCE(?, session_id)
          WHERE run_id = ?
        `).run(
          workflowId, JSON.stringify(inputs),
          attribution.agentId ?? null, attribution.sessionId ?? null, runId,
        )
      } else {
        this.#db.prepare(`
          INSERT INTO runs(run_id, workflow_id, status, inputs, started_at, agent_id, session_id)
          VALUES (?, ?, 'running', ?, ?, ?, ?)
        `).run(
          runId, workflowId, JSON.stringify(inputs), startedAt,
          attribution.agentId ?? null, attribution.sessionId ?? null,
        )
      }
      const raw = this.#db.prepare(`
        SELECT COALESCE(MAX(attempt_no), 0) AS attempt_no FROM run_attempts WHERE run_id = ?
      `).get(runId)
      if (raw === undefined) throw new Error(`run attempt counter query returned no row for ${runId}`)
      attemptNo = readNumber(raw, 'attempt_no') + 1
      this.#db.prepare(`
        INSERT INTO run_attempts(
          attempt_id, run_id, root_attempt_id, parent_attempt_id, subject_role,
          attempt_no, workflow_id, definition_digest, input_digest, parent_session_id,
          agent_id, status, started_at, trusted_claims_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?)
      `).run(
        attemptId,
        runId,
        rootAttemptId,
        options.parentAttemptId ?? null,
        subjectRole,
        attemptNo,
        workflowId,
        options.definitionDigest ?? null,
        inputDigest,
        attribution.sessionId ?? null,
        attribution.agentId ?? null,
        startedAt,
        JSON.stringify(options.evidenceClaims ?? []),
        createdAt,
      )
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
    return {
      attemptId,
      runId,
      rootAttemptId,
      ...(options.parentAttemptId === undefined ? {} : { parentAttemptId: options.parentAttemptId }),
      subjectRole,
      attemptNo,
      workflowId,
      ...(options.definitionDigest === undefined ? {} : { definitionDigest: options.definitionDigest }),
      inputDigest,
      ...(attribution.sessionId === undefined ? {} : { parentSessionId: attribution.sessionId }),
      ...(attribution.agentId === undefined ? {} : { agentId: attribution.agentId }),
      status: 'running',
      startedAt,
      trustedClaims: options.evidenceClaims ?? [],
      createdAt,
    }
  }
  /**
   * Upsert one node's state while the run is still executing.
   * @param runId - run identity.
   * @param nodeId - node identity.
   * @param node - settled node state.
   * @param actor - business role the node executed as.
   */
  saveNode(runId: string, nodeId: string, node: NodeState, actor?: string): void {
    this.#db.prepare(`
      INSERT INTO run_nodes(run_id, node_id, status, attempts, started_at, finished_at, error, chosen_port, outputs, actor)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(run_id, node_id) DO UPDATE SET
        status = excluded.status, attempts = excluded.attempts,
        started_at = excluded.started_at, finished_at = excluded.finished_at,
        error = excluded.error, chosen_port = excluded.chosen_port, outputs = excluded.outputs,
        actor = COALESCE(excluded.actor, run_nodes.actor)
    `).run(
      runId, nodeId, node.status, node.attempts,
      node.startedAt ?? null, node.finishedAt ?? null,
      node.error ?? null, node.chosenPort ?? null,
      node.outputs === undefined ? null : JSON.stringify(node.outputs),
      actor ?? null,
    )
  }

  /**
   * Record a node activation before its child completes. A process crash leaves
   * the running row visible for reconciliation instead of fabricating success.
   * @param input - attempt, node identity, and wall-clock start.
   * @returns the persisted running node activation.
   */
  startNodeAttempt(input: StartRunNodeAttemptInput): RunNodeAttemptRecord {
    const attemptRaw = this.#db.prepare('SELECT * FROM run_attempts WHERE attempt_id = ?').get(input.attemptId)
    if (attemptRaw === undefined) throw new Error(`unknown run attempt: ${input.attemptId}`)
    const attempt = readAttemptRow(attemptRaw)
    if (attempt.status !== 'running') throw new Error(`run attempt ${input.attemptId} is ${attempt.status}, not running`)
    const raw = this.#db.prepare(`
      SELECT COALESCE(MAX(attempt_no), 0) AS attempt_no
      FROM run_node_attempts WHERE attempt_id = ? AND node_id = ?
    `).get(input.attemptId, input.nodeId)
    if (raw === undefined) throw new Error(`node attempt counter query returned no row for ${input.nodeId}`)
    const attemptNo = readNumber(raw, 'attempt_no') + 1
    const nodeAttemptId = input.nodeAttemptId ?? `node_attempt_${randomUUID()}`
    const createdAt = new Date().toISOString()
    this.#db.prepare(`
      INSERT INTO run_node_attempts(
        node_attempt_id, attempt_id, node_id, attempt_no, business_role,
        status, started_at, durability, phases_json, created_at
      ) VALUES (?, ?, ?, ?, ?, 'running', ?, 'pending', '[]', ?)
    `).run(
      nodeAttemptId,
      input.attemptId,
      input.nodeId,
      attemptNo,
      input.businessRole ?? null,
      input.startedAt,
      createdAt,
    )
    const created = this.#db.prepare('SELECT * FROM run_node_attempts WHERE node_attempt_id = ?').get(nodeAttemptId)
    if (created === undefined) throw new Error(`run node attempt ${nodeAttemptId} was not stored`)
    return readNodeAttemptRow(created)
  }

  /**
   * Settle one node activation with its child Session and monotonic phase
   * evidence. Repeating the exact terminal value is idempotent.
   * @param input - terminal node evidence.
   * @returns the persisted node activation.
   */
  settleNodeAttempt(input: SettleRunNodeAttemptInput): RunNodeAttemptRecord {
    this.#db.exec('BEGIN')
    try {
      const raw = this.#db.prepare('SELECT * FROM run_node_attempts WHERE node_attempt_id = ?').get(input.nodeAttemptId)
      if (raw === undefined) throw new Error(`unknown run node attempt: ${input.nodeAttemptId}`)
      const current = readNodeAttemptRow(raw)
      const phasesJson = JSON.stringify(input.phases)
      if (current.status !== 'running') {
        if (current.status === input.status && current.outputDigest === input.outputDigest
          && JSON.stringify(current.phases) === phasesJson && current.error === input.error) {
          this.#db.exec('COMMIT')
          return current
        }
        throw new Error(`run node attempt ${input.nodeAttemptId} is already settled as ${current.status}`)
      }
      this.#db.prepare(`
        UPDATE run_node_attempts
        SET child_session_id = ?, status = ?, finished_at = ?, child_session_through_seq = ?,
            persistence_revision = ?, durability = ?, phases_json = ?, output_digest = ?, error = ?
        WHERE node_attempt_id = ? AND status = 'running'
      `).run(
        input.childSessionId ?? null,
        input.status,
        input.finishedAt,
        input.childSessionThroughSeq ?? null,
        input.persistenceRevision ?? null,
        input.durability,
        phasesJson,
        input.outputDigest ?? null,
        input.error ?? null,
        input.nodeAttemptId,
      )
      const settled = this.#db.prepare('SELECT * FROM run_node_attempts WHERE node_attempt_id = ?')
        .get(input.nodeAttemptId)
      if (settled === undefined) throw new Error(`run node attempt ${input.nodeAttemptId} disappeared`)
      this.#db.exec('COMMIT')
      return readNodeAttemptRow(settled)
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Read immutable evidence for one attempt. The mutable `runs` and
   * `run_nodes` snapshots are deliberately not consulted.
   * @param attemptId - immutable execution attempt.
   * @returns the attempt, terminal node snapshots, and durable node activations.
   */
  loadAttemptEvidence(attemptId: string): RunAttemptEvidenceSnapshot | null {
    const raw = this.#db.prepare('SELECT * FROM run_attempts WHERE attempt_id = ?').get(attemptId)
    if (raw === undefined) return null
    return {
      attempt: readAttemptRow(raw),
      nodes: this.#db.prepare('SELECT * FROM run_attempt_nodes WHERE attempt_id = ? ORDER BY node_id')
        .all(attemptId)
        .map(row => readAttemptNodeRow(row)),
      nodeAttempts: this.#nodeAttempts(attemptId),
    }
  }

  /**
   * Mark an attempt whose source evidence cannot be trusted. No settled
   * evaluation event is emitted; a degraded event preserves visibility.
   * @param attemptId - attempt to degrade.
   * @param error - durable reason.
   * @param finishedAt - terminal timestamp.
   */
  degradeAttempt(attemptId: string, error: string, finishedAt = new Date().toISOString()): void {
    this.#db.exec('BEGIN')
    try {
      const updated = this.#db.prepare(`
        UPDATE run_attempts SET status = 'history_degraded', finished_at = ?, error = ?
        WHERE attempt_id = ? AND status = 'running'
      `).run(finishedAt, error, attemptId)
      if (updated.changes === 1) this.#insertOutbox(attemptId, 'execution.degraded', { attemptId, status: 'history_degraded', finishedAt, error }, finishedAt)
      this.#db.exec('COMMIT')
    } catch (cause) {
      this.#db.exec('ROLLBACK')
      throw cause
    }
  }

  /**
   * Reconcile attempts left active past the deployment threshold as unknown.
   * @param staleBefore - exclusive start-time cutoff.
   * @param finishedAt - reconciliation timestamp.
   * @returns the reconciled attempt ids.
   */
  reconcileRunningAttempts(staleBefore: string, finishedAt = new Date().toISOString()): string[] {
    const rows = this.#db.prepare("SELECT attempt_id FROM run_attempts WHERE status = 'running' AND started_at < ? ORDER BY started_at")
      .all(staleBefore) as { attempt_id: string }[]
    this.#db.exec('BEGIN')
    try {
      for (const row of rows) {
        this.#db.prepare("UPDATE run_attempts SET status = 'unknown', finished_at = ?, error = ? WHERE attempt_id = ? AND status = 'running'")
          .run(finishedAt, 'execution attempt exceeded the stale threshold', row.attempt_id)
        this.#insertOutbox(row.attempt_id, 'execution.degraded', {
          attemptId: row.attempt_id,
          status: 'unknown',
          finishedAt,
          error: 'execution attempt exceeded the stale threshold',
        }, finishedAt)
      }
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
    return rows.map(row => row.attempt_id)
  }

  /**
   * Lease pending outbox rows to one relay worker.
   * @param workerId - stable lease owner.
   * @param limit - maximum rows, 1 through 200.
   * @param leaseMs - lease duration in milliseconds.
   * @param now - current ISO timestamp.
   * @returns leased rows in availability order.
   */
  claimOutbox(workerId: string, limit = 50, leaseMs = 30_000, now = new Date().toISOString()): RunOutboxRecord[] {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new Error('outbox limit must be 1..200')
    if (!Number.isSafeInteger(leaseMs) || leaseMs < 1) throw new Error('outbox lease must be a positive integer')
    const leaseExpiresAt = new Date(Date.parse(now) + leaseMs).toISOString()
    this.#db.exec('BEGIN')
    try {
      const rows = this.#db.prepare(`
        SELECT * FROM run_outbox
        WHERE status = 'pending' AND available_at <= ?
          AND (claimed_by IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?)
        ORDER BY available_at, created_at LIMIT ?
      `).all(now, now, limit)
      const update = this.#db.prepare(`
        UPDATE run_outbox SET claimed_by = ?, lease_expires_at = ?, attempts = attempts + 1
        WHERE event_id = ? AND status = 'pending'
          AND (claimed_by IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?)
      `)
      const claimed: RunOutboxRecord[] = []
      for (const row of rows) {
        const record = readOutboxRow(row)
        const result = update.run(workerId, leaseExpiresAt, record.eventId, now)
        if (result.changes === 1) claimed.push(record)
      }
      this.#db.exec('COMMIT')
      return claimed
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Acknowledge a delivered outbox row.
   * @param eventId - leased event identity.
   * @param deliveredAt - delivery timestamp.
   */
  ackOutbox(eventId: string, deliveredAt = new Date().toISOString()): void {
    this.#db.prepare(`
      UPDATE run_outbox SET status = 'delivered', delivered_at = ?, claimed_by = NULL, lease_expires_at = NULL
      WHERE event_id = ? AND status = 'pending'
    `).run(deliveredAt, eventId)
  }

  /**
   * Release a failed delivery for retry or mark it dead after the attempt cap.
   * @param eventId - leased event identity.
   * @param error - delivery failure.
   * @param retryAt - next availability timestamp.
   * @param maxAttempts - terminal attempt cap.
   */
  failOutbox(eventId: string, error: string, retryAt = new Date().toISOString(), maxAttempts = 5): void {
    this.#db.prepare(`
      UPDATE run_outbox
      SET status = CASE WHEN attempts >= ? THEN 'dead' ELSE 'pending' END,
          available_at = ?, claimed_by = NULL, lease_expires_at = NULL, last_error = ?
      WHERE event_id = ? AND status = 'pending'
    `).run(maxAttempts, retryAt, error, eventId)
  }

  /**
   * Load one run with its node states.
   * @param runId - run identity.
   * @returns the state, or null when unknown.
   */
  load(runId: string): RunState | null {
    const raw = this.#db.prepare('SELECT * FROM runs WHERE run_id = ?').get(runId)
    if (raw === undefined) return null
    return this.#stateFromRow(readRunRow(raw))
  }

  /**
   * Load one run together with the workflow identity needed by the detail API.
   * @param runId - run identity.
   * @returns the record, or null when unknown.
   */
  loadRecord(runId: string): RunRecord | null {
    const raw = this.#db.prepare('SELECT * FROM runs WHERE run_id = ?').get(runId)
    if (raw === undefined) return null
    const row = readRunRow(raw)
    return { workflowId: row.workflow_id, state: this.#stateFromRow(row) }
  }

  /**
   * List one page of runs, newest first.
   * @param limit - maximum rows to return.
   * @param filter - optional status and workflow predicates plus row offset.
   * @returns matching run summaries.
   */
  listPage(limit = 20, filter: RunListFilter = {}): RunSummary[] {
    const { where, parameters } = buildFilter(filter)
    const rows = this.#db.prepare(`
      SELECT * FROM runs
      ${where}
      ORDER BY started_at DESC, run_id DESC
      LIMIT ? OFFSET ?
    `).all(...parameters, limit, filter.offset ?? 0)
    return rows.map(row => toSummary(readRunRow(row)))
  }

  /**
   * Count runs matching the same predicates as {@link listPage}.
   * @param filter - optional status and workflow predicates.
   * @returns matching run count.
   */
  count(filter: Omit<RunListFilter, 'offset'> = {}): number {
    const { where, parameters } = buildFilter(filter)
    const raw = this.#db.prepare(`SELECT COUNT(*) AS count FROM runs ${where}`).get(...parameters)
    if (raw === undefined) throw new Error('run count query returned no row')
    return readCountRow(raw).count
  }

  /**
   * List the newest run summaries.
   * @param limit - maximum rows to return.
   * @returns run summaries, newest first.
   */
  list(limit = 20): RunSummary[] {
    return this.listPage(limit)
  }

  /**
   * List immutable attempts for one logical run in creation order.
   * @param runId - logical run identity.
   * @returns stored attempt records.
   */
  listAttempts(runId: string): RunAttemptRecord[] {
    return this.#db.prepare('SELECT * FROM run_attempts WHERE run_id = ? ORDER BY attempt_no')
      .all(runId)
      .map(row => readAttemptRow(row))
  }

  /**
   * Read the newest attempt for one logical run.
   * @param runId - logical run identity.
   * @returns the newest attempt, or null when none exists.
   */
  latestAttempt(runId: string): RunAttemptRecord | null {
    const raw = this.#db.prepare('SELECT * FROM run_attempts WHERE run_id = ? ORDER BY attempt_no DESC LIMIT 1').get(runId)
    return raw === undefined ? null : readAttemptRow(raw)
  }

  /**
   * List source outbox events by status.
   * @param status - delivery state to read.
   * @param limit - maximum rows, 1 through 200.
   * @returns outbox rows ordered by availability and creation.
   */
  listOutbox(status: RunOutboxRecord['status'] = 'pending', limit = 100): RunOutboxRecord[] {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new Error('outbox limit must be 1..200')
    return this.#db.prepare(`
      SELECT * FROM run_outbox WHERE status = ? ORDER BY available_at, created_at LIMIT ?
    `).all(status, limit).map(row => readOutboxRow(row))
  }

  #nodeAttempts(attemptId: string): RunNodeAttemptRecord[] {
    return this.#db.prepare(`
      SELECT * FROM run_node_attempts WHERE attempt_id = ? ORDER BY node_id, attempt_no
    `).all(attemptId).map(row => readNodeAttemptRow(row))
  }

  #insertOutbox(
    attemptId: string,
    eventType: string,
    payload: Readonly<Record<string, unknown>>,
    createdAt: string,
  ): void {
    const eventId = `outbox_${digestJson({ attemptId, eventType }).slice(0, 24)}`
    this.#db.prepare(`
      INSERT INTO run_outbox(event_id, attempt_id, event_type, payload, available_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(attempt_id, event_type) DO NOTHING
    `).run(eventId, attemptId, eventType, JSON.stringify(payload), createdAt, createdAt)
  }

  #stateFromRow(row: RunRow): RunState {
    const nodes: Record<string, NodeState> = {}
    for (const raw of this.#db.prepare('SELECT * FROM run_nodes WHERE run_id = ? ORDER BY node_id').all(row.run_id)) {
      const node = readNodeRow(raw)
      nodes[node.node_id] = {
        status: normalizeStatus(node.status),
        attempts: node.attempts,
        ...(node.started_at === null ? {} : { startedAt: node.started_at }),
        ...(node.finished_at === null ? {} : { finishedAt: node.finished_at }),
        ...(node.error === null ? {} : { error: node.error }),
        ...(node.chosen_port === null ? {} : { chosenPort: node.chosen_port }),
        ...(node.outputs === null ? {} : { outputs: parseOutputs(node.outputs) }),
      }
    }
    return {
      runId: row.run_id,
      status: normalizeRunStatus(row.status),
      inputs: row.inputs === null ? {} : parseOutputs(row.inputs),
      nodes,
      startedAt: row.started_at,
      ...(row.finished_at === null ? {} : { finishedAt: row.finished_at }),
      ...(row.error === null ? {} : { error: row.error }),
    }
  }
}

function buildFilter(filter: Omit<RunListFilter, 'offset'>): { where: string; parameters: string[] } {
  const clauses: string[] = []
  const parameters: string[] = []
  if (filter.status !== undefined) {
    clauses.push('status = ?')
    parameters.push(filter.status)
  }
  if (filter.workflowId !== undefined) {
    clauses.push('workflow_id = ?')
    parameters.push(filter.workflowId)
  }
  if (filter.agentId !== undefined) {
    clauses.push('agent_id = ?')
    parameters.push(filter.agentId)
  }
  if (filter.sessionId !== undefined) {
    clauses.push(`(
      session_id = ? OR EXISTS (
        SELECT 1
        FROM run_attempts AS attempt
        INNER JOIN run_node_attempts AS node_attempt ON node_attempt.attempt_id = attempt.attempt_id
        WHERE attempt.run_id = runs.run_id
          AND (attempt.parent_session_id = ? OR node_attempt.child_session_id = ?)
      )
    )`)
    parameters.push(filter.sessionId, filter.sessionId, filter.sessionId)
  }
  return {
    where: clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`,
    parameters,
  }
}

function toSummary(row: RunRow): RunSummary {
  return {
    runId: row.run_id,
    workflowId: row.workflow_id,
    status: normalizeRunStatus(row.status),
    startedAt: row.started_at,
    ...(row.finished_at === null ? {} : { finishedAt: row.finished_at }),
    ...(row.error === null ? {} : { error: row.error }),
    ...(row.agent_id === null ? {} : { agentId: row.agent_id }),
  }
}

function normalizeStatus(value: string): NodeStatus {
  return value === 'ready' || value === 'running' || value === 'completed' || value === 'failed' || value === 'skipped'
    ? value
    : 'pending'
}

function normalizeRunStatus(value: string): RunState['status'] {
  return value === 'completed' || value === 'failed' || value === 'cancelled' ? value : 'running'
}

function parseOutputs(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw)
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function readRunSchemaVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as Record<string, number> | undefined
  const value = row === undefined ? 0 : Object.values(row)[0]
  return typeof value === 'number' ? value : 0
}

function tableExists(db: DatabaseSync, name: string): boolean {
  const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)
  return row !== undefined
}

function assertAttemptSchema(db: DatabaseSync): void {
  for (const table of ['run_attempts', 'run_attempt_nodes', 'run_node_attempts', 'run_outbox']) {
    if (!tableExists(db, table)) throw new Error(`DAG run database is missing required table: ${table}`)
  }
}

function digestJson(value: unknown): string {
  return createHash('sha256').update(stableJson(value)).digest('hex')
}

function stableJson(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map(item => stableJson(item)).join(',')}]`
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
  }
  return 'null'
}

function evidenceDigestOf(
  state: RunState,
  workflowId: string,
  attemptStatus: RunAttemptStatus,
  nodeAttempts: readonly RunNodeAttemptRecord[],
): string {
  return digestJson({
    workflowId,
    runId: state.runId,
    status: attemptStatus,
    inputs: state.inputs ?? {},
    nodes: Object.keys(state.nodes).sort().map(nodeId => ({ nodeId, ...state.nodes[nodeId] })),
    nodeAttempts,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt ?? null,
    error: state.error ?? null,
  })
}

function readAttemptRow(row: Readonly<Record<string, unknown>>): RunAttemptRecord {
  const parentAttemptId = readNullableString(row, 'parent_attempt_id')
  const definitionDigest = readNullableString(row, 'definition_digest')
  const parentSessionId = readNullableString(row, 'parent_session_id')
  const agentId = readNullableString(row, 'agent_id')
  const finishedAt = readNullableString(row, 'finished_at')
  const error = readNullableString(row, 'error')
  const evidenceDigest = readNullableString(row, 'evidence_digest')
  const subjectRole = readString(row, 'subject_role')
  if (subjectRole !== 'business_root' && subjectRole !== 'nested_dag') {
    throw new Error(`invalid run attempt subject role: ${subjectRole}`)
  }
  return {
    attemptId: readString(row, 'attempt_id'),
    runId: readString(row, 'run_id'),
    rootAttemptId: readString(row, 'root_attempt_id'),
    ...(parentAttemptId === null ? {} : { parentAttemptId }),
    subjectRole,
    attemptNo: readNumber(row, 'attempt_no'),
    workflowId: readString(row, 'workflow_id'),
    ...(definitionDigest === null ? {} : { definitionDigest }),
    inputDigest: readString(row, 'input_digest'),
    ...(parentSessionId === null ? {} : { parentSessionId }),
    ...(agentId === null ? {} : { agentId }),
    status: normalizeAttemptStatus(readString(row, 'status')),
    startedAt: readString(row, 'started_at'),
    ...(finishedAt === null ? {} : { finishedAt }),
    ...(error === null ? {} : { error }),
    ...(evidenceDigest === null ? {} : { evidenceDigest }),
    trustedClaims: parseTrustedClaims(readString(row, 'trusted_claims_json')),
    createdAt: readString(row, 'created_at'),
  }
}

function readAttemptNodeRow(row: Readonly<Record<string, unknown>>): RunAttemptNodeRecord {
  const startedAt = readNullableString(row, 'started_at')
  const finishedAt = readNullableString(row, 'finished_at')
  const error = readNullableString(row, 'error')
  const chosenPort = readNullableString(row, 'chosen_port')
  const actor = readNullableString(row, 'actor')
  const outputDigest = readNullableString(row, 'output_digest')
  return {
    attemptId: readString(row, 'attempt_id'),
    nodeId: readString(row, 'node_id'),
    status: normalizeStatus(readString(row, 'status')),
    attempts: readNumber(row, 'attempts'),
    ...(startedAt === null ? {} : { startedAt }),
    ...(finishedAt === null ? {} : { finishedAt }),
    ...(error === null ? {} : { error }),
    ...(chosenPort === null ? {} : { chosenPort }),
    ...(actor === null ? {} : { actor }),
    ...(outputDigest === null ? {} : { outputDigest }),
  }
}

function readNodeAttemptRow(row: Readonly<Record<string, unknown>>): RunNodeAttemptRecord {
  const businessRole = readNullableString(row, 'business_role')
  const childSessionId = readNullableString(row, 'child_session_id')
  const finishedAt = readNullableString(row, 'finished_at')
  const persistenceRevision = readNullableString(row, 'persistence_revision')
  const outputDigest = readNullableString(row, 'output_digest')
  const error = readNullableString(row, 'error')
  const childSessionThroughSeq = readNullableNumber(row, 'child_session_through_seq')
  const status = readString(row, 'status')
  if (status !== 'running' && status !== 'completed' && status !== 'failed' && status !== 'skipped') {
    throw new Error(`invalid run node attempt status: ${status}`)
  }
  const durability = readString(row, 'durability')
  if (durability !== 'pending' && durability !== 'durable' && durability !== 'history_degraded') {
    throw new Error(`invalid run node durability: ${durability}`)
  }
  return {
    nodeAttemptId: readString(row, 'node_attempt_id'),
    attemptId: readString(row, 'attempt_id'),
    nodeId: readString(row, 'node_id'),
    attemptNo: readNumber(row, 'attempt_no'),
    ...(businessRole === null ? {} : { businessRole }),
    ...(childSessionId === null ? {} : { childSessionId }),
    status,
    startedAt: readString(row, 'started_at'),
    ...(finishedAt === null ? {} : { finishedAt }),
    ...(childSessionThroughSeq === null ? {} : { childSessionThroughSeq }),
    ...(persistenceRevision === null ? {} : { persistenceRevision }),
    durability,
    phases: parsePhases(readString(row, 'phases_json')),
    ...(outputDigest === null ? {} : { outputDigest }),
    ...(error === null ? {} : { error }),
  }
}

function parseTrustedClaims(raw: string): RunTrustedEvidenceClaim[] {
  const parsed: unknown = JSON.parse(raw)
  if (!Array.isArray(parsed)) throw new Error('invalid trusted evidence claims')
  return parsed.map((item) => {
    if (!isRecord(item) || typeof item.key !== 'string' || item.key.trim() === ''
      || typeof item.source !== 'string' || item.source.trim() === ''
      || typeof item.observedAt !== 'string' || item.observedAt.trim() === '') {
      throw new Error('invalid trusted evidence claim')
    }
    const value = item.value
    if (value !== null && typeof value !== 'string' && typeof value !== 'boolean'
      && (typeof value !== 'number' || !Number.isFinite(value))) {
      throw new Error('trusted evidence claim value must be a JSON scalar')
    }
    if (item.expiresAt !== undefined && typeof item.expiresAt !== 'string') {
      throw new Error('trusted evidence claim expiry must be a timestamp')
    }
    return {
      key: item.key,
      value,
      source: item.source,
      observedAt: item.observedAt,
      ...(item.expiresAt === undefined ? {} : { expiresAt: item.expiresAt }),
    }
  })
}

function parsePhases(raw: string): RunNodePhaseSpan[] {
  const parsed: unknown = JSON.parse(raw)
  if (!Array.isArray(parsed)) throw new Error('invalid run node phases')
  return parsed.map((item) => {
    if (!isRecord(item) || (item.name !== 'activation' && item.name !== 'work'
      && item.name !== 'durability' && item.name !== 'teardown')
      || typeof item.startedAt !== 'string' || typeof item.finishedAt !== 'string'
      || typeof item.durationMs !== 'number' || !Number.isFinite(item.durationMs) || item.durationMs < 0) {
      throw new Error('invalid run node phase')
    }
    return { name: item.name, startedAt: item.startedAt, finishedAt: item.finishedAt, durationMs: item.durationMs }
  })
}

function readOutboxRow(row: Readonly<Record<string, unknown>>): RunOutboxRecord {
  const status = readString(row, 'status')
  if (status !== 'pending' && status !== 'delivered' && status !== 'dead') {
    throw new Error(`invalid run outbox status: ${status}`)
  }
  return {
    eventId: readString(row, 'event_id'),
    attemptId: readString(row, 'attempt_id'),
    eventType: readString(row, 'event_type'),
    payload: readString(row, 'payload'),
    status,
    availableAt: readString(row, 'available_at'),
    attempts: readNumber(row, 'attempts'),
    createdAt: readString(row, 'created_at'),
  }
}

function normalizeAttemptStatus(value: string): RunAttemptStatus {
  return value === 'completed' || value === 'failed' || value === 'cancelled'
    ? value
    : value === 'unknown' || value === 'history_degraded' || value === 'legacy_not_evaluable'
      ? value
      : 'running'
}

function readRunRow(row: Readonly<Record<string, unknown>>): RunRow {
  return {
    run_id: readString(row, 'run_id'),
    workflow_id: readString(row, 'workflow_id'),
    status: readString(row, 'status'),
    started_at: readString(row, 'started_at'),
    finished_at: readNullableString(row, 'finished_at'),
    error: readNullableString(row, 'error'),
    inputs: readNullableString(row, 'inputs'),
    agent_id: readNullableString(row, 'agent_id'),
  }
}

function readNodeRow(row: Readonly<Record<string, unknown>>): NodeRow {
  return {
    node_id: readString(row, 'node_id'),
    status: readString(row, 'status'),
    attempts: readNumber(row, 'attempts'),
    started_at: readNullableString(row, 'started_at'),
    finished_at: readNullableString(row, 'finished_at'),
    error: readNullableString(row, 'error'),
    chosen_port: readNullableString(row, 'chosen_port'),
    outputs: readNullableString(row, 'outputs'),
    actor: readNullableString(row, 'actor'),
  }
}

function readCountRow(row: Readonly<Record<string, unknown>>): CountRow {
  return { count: readNumber(row, 'count') }
}

function readString(row: Readonly<Record<string, unknown>>, column: string): string {
  const value = row[column]
  if (typeof value !== 'string') throw new Error(`invalid run store text column: ${column}`)
  return value
}

function readNullableString(row: Readonly<Record<string, unknown>>, column: string): string | null {
  const value = row[column]
  if (value === null) return null
  if (typeof value !== 'string') throw new Error(`invalid run store text column: ${column}`)
  return value
}

function readNumber(row: Readonly<Record<string, unknown>>, column: string): number {
  const value = row[column]
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new Error(`invalid run store integer column: ${column}`)
  }
  return value
}

function readNullableNumber(row: Readonly<Record<string, unknown>>, column: string): number | null {
  const value = row[column]
  if (value === null || value === undefined) return null
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new Error(`invalid run store integer column: ${column}`)
  }
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
