/** SQLite persistence for evaluations, relay jobs, bindings, and revision proposals. @module @agentops/dsh-evaluation/store */

import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

import type { RunAttemptEvidenceSnapshot } from '@agentops/dsh-dag'

import type {
  AgentInvocationRecord,
  CreateEvaluationBindingInput,
  EvaluationBinding,
  EvaluationFinding,
  EvaluationJob,
  EvaluationJobStatus,
  EvaluationRecord,
  KnowledgePublicationReceipt,
  KnowledgeRevisionProposal,
} from './types.js'

/** Schema version recorded in `PRAGMA user_version`. */
export const EVALUATION_SCHEMA_VERSION = 4

const SCHEMA = `
CREATE TABLE IF NOT EXISTS evaluation_records (
  evaluation_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  invocation_id TEXT,
  workflow_id TEXT NOT NULL,
  agent_id TEXT,
  standard_id TEXT NOT NULL,
  standard_version INTEGER NOT NULL,
  task_family TEXT NOT NULL,
  variant_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('scored','insufficient_evidence','blocked_dependency')),
  result_status TEXT NOT NULL DEFAULT 'unverified' CHECK (result_status IN ('verified','partial','failed','unverified')),
  process_status TEXT NOT NULL DEFAULT 'insufficient_evidence' CHECK (process_status IN ('conformed','deviated','alternative_path','insufficient_evidence')),
  standard_status TEXT NOT NULL DEFAULT 'valid' CHECK (standard_status IN ('valid','disputed','needs_revision')),
  failure_attribution TEXT NOT NULL DEFAULT 'unknown' CHECK (failure_attribution IN ('agent_deviation','standard_defect','manual_defect','environment_variance','evidence_gap','dependency_failure','unknown')),
  evidence_score REAL,
  completion_score REAL,
  step_score REAL,
  time_score REAL,
  redundancy_score REAL,
  stability_score REAL,
  overall_score REAL,
  evidence_digest TEXT,
  evaluated_at TEXT NOT NULL,
  matched_actions_json TEXT NOT NULL,
  missing_actions_json TEXT NOT NULL,
  redundant_actions_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_invocations (
  invocation_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  child_session_id TEXT NOT NULL UNIQUE,
  parent_session_id TEXT,
  agent_id TEXT,
  label TEXT,
  mode TEXT NOT NULL CHECK (mode IN ('skill','workflow')),
  stop_reason TEXT NOT NULL CHECK (stop_reason IN ('completed','aborted','refusal','error','max-tokens')),
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  evidence_digest TEXT,
  last_assistant_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_agent_invocations_run ON agent_invocations(run_id, finished_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_invocations_agent ON agent_invocations(agent_id, finished_at DESC);
CREATE TABLE IF NOT EXISTS evaluation_findings (
  finding_id TEXT PRIMARY KEY,
  evaluation_id TEXT NOT NULL REFERENCES evaluation_records(evaluation_id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('info','warning','error')),
  message TEXT NOT NULL,
  action_id TEXT,
  evidence_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS evaluation_evidence (
  evaluation_id TEXT PRIMARY KEY REFERENCES evaluation_records(evaluation_id) ON DELETE CASCADE,
  evidence_json TEXT NOT NULL,
  evidence_digest TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_evaluation_records_run ON evaluation_records(run_id, evaluated_at DESC);
CREATE INDEX IF NOT EXISTS idx_evaluation_findings_evaluation ON evaluation_findings(evaluation_id);

CREATE TABLE IF NOT EXISTS knowledge_revision_proposals (
  proposal_id TEXT PRIMARY KEY,
  evaluation_id TEXT NOT NULL REFERENCES evaluation_records(evaluation_id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','rejected')),
  content TEXT NOT NULL,
  target_document_id TEXT,
  expected_document_version INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_knowledge_proposals_status ON knowledge_revision_proposals(status, updated_at DESC);

CREATE TABLE IF NOT EXISTS knowledge_publication_receipts (
  receipt_id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL UNIQUE REFERENCES knowledge_revision_proposals(proposal_id) ON DELETE RESTRICT,
  evaluation_id TEXT NOT NULL REFERENCES evaluation_records(evaluation_id) ON DELETE RESTRICT,
  document_id TEXT NOT NULL,
  expected_version INTEGER NOT NULL,
  published_version INTEGER NOT NULL,
  page_revision INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  published_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS evaluation_bindings (
  binding_id TEXT PRIMARY KEY,
  subject_kind TEXT NOT NULL CHECK (subject_kind IN ('agent','workflow')),
  subject_id TEXT NOT NULL,
  scope_key TEXT NOT NULL DEFAULT '',
  standard_id TEXT NOT NULL,
  standard_version INTEGER NOT NULL CHECK (standard_version >= 1),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(subject_kind, subject_id, scope_key)
);

CREATE INDEX IF NOT EXISTS idx_evaluation_bindings_standard ON evaluation_bindings(standard_id, standard_version);

CREATE TABLE IF NOT EXISTS evaluation_jobs (
  job_id TEXT PRIMARY KEY,
  source_outbox_id TEXT UNIQUE,
  source_attempt_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  invocation_id TEXT,
  standard_id TEXT,
  standard_version INTEGER,
  status TEXT NOT NULL CHECK (status IN ('queued','running','completed','insufficient','blocked','failed','dead')),
  evaluation_id TEXT REFERENCES evaluation_records(evaluation_id) ON DELETE SET NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at TEXT NOT NULL,
  claimed_by TEXT,
  lease_expires_at TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_evaluation_jobs_ready ON evaluation_jobs(status, available_at, created_at);
CREATE INDEX IF NOT EXISTS idx_evaluation_jobs_attempt ON evaluation_jobs(source_attempt_id);

CREATE TABLE IF NOT EXISTS evaluation_source_receipts (
  source_outbox_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  disposition TEXT NOT NULL,
  detail_json TEXT NOT NULL,
  received_at TEXT NOT NULL
);
`

/** One aggregate used by the dashboard. */
export interface EvaluationAggregate {
  readonly evaluations: number
  readonly scored: number
  readonly insufficient: number
  readonly blocked: number
  readonly averageScore: number | null
}

/** One source outbox delivery recorded by the evaluation relay. */
export interface EvaluationSourceReceipt {
  readonly sourceOutboxId: string
  readonly eventType: string
  readonly attemptId: string
  readonly disposition: string
  readonly detail: Readonly<Record<string, unknown>>
  readonly receivedAt: string
}

/** Input for a manually selected version-pinned standard. */
export interface EnqueueEvaluationJobInput {
  readonly sourceOutboxId?: string
  readonly sourceAttemptId: string
  readonly runId: string
  readonly invocationId?: string
  readonly standardId?: string
  readonly standardVersion?: number
}

/** Optional existing-document destination for a proposed revision. */
export interface ProposalDestination {
  readonly targetDocumentId?: string
  readonly expectedDocumentVersion?: number
}

/** Input for recording an already-completed knowledge publication. */
export interface PublicationReceiptInput {
  readonly proposalId: string
  readonly documentId: string
  readonly expectedVersion: number
  readonly publishedVersion: number
  readonly pageRevision: number
  readonly contentHash: string
  readonly publishedAt?: string
}

/** SQLite owner for the evaluation domain. */
export class SqliteEvaluationStore {
  readonly #db: DatabaseSync

  constructor(path: string) {
    this.#db = new DatabaseSync(path)
    try {
      this.#db.exec('PRAGMA foreign_keys = ON')
      const version = readVersion(this.#db)
      if (version > EVALUATION_SCHEMA_VERSION) {
        throw new Error(`evaluation schema version ${version} is newer than supported ${EVALUATION_SCHEMA_VERSION}`)
      }
      this.#db.exec('BEGIN')
      try {
        this.#db.exec(SCHEMA)
        if (version <= 1) {
          addColumnIfMissing(this.#db, 'knowledge_revision_proposals', 'target_document_id', 'TEXT')
          addColumnIfMissing(this.#db, 'knowledge_revision_proposals', 'expected_document_version', 'INTEGER')
        }

        if (version <= 2) migrateEvaluationToV3(this.#db)
        if (version <= 3) migrateEvaluationToV4(this.#db)
        this.#db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_evaluation_jobs_invocation ON evaluation_jobs(invocation_id) WHERE invocation_id IS NOT NULL')
        this.#db.exec(`PRAGMA user_version = ${EVALUATION_SCHEMA_VERSION}`)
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

  /** Close the database handle. */
  close(): void {
    this.#db.close()
  }

  /**
   * Persist one immutable evaluation, its findings, and its evidence snapshot.
   * @param record - the immutable evaluation result to store.
   * @param evidence - the DAG evidence snapshot the result was derived from.
   */
  saveEvaluation(record: EvaluationRecord, evidence: RunAttemptEvidenceSnapshot): void {
    this.#db.exec('BEGIN')
    try {
      this.#insertEvaluation(record, evidence)
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * List newest evaluation records.
   * @param limit - maximum number of records to return.
   * @returns the newest evaluation records.
   */
  listEvaluations(limit = 50): EvaluationRecord[] {
    assertLimit(limit, 'evaluation')
    return this.#db.prepare('SELECT * FROM evaluation_records ORDER BY evaluated_at DESC, evaluation_id DESC LIMIT ?')
      .all(limit)
      .map(row => this.#record(row))
  }

  /**
   * Read one evaluation by id.
   * @param evaluationId - identity of the evaluation to read.
   * @returns the stored evaluation, or null when no record exists.
   */
  getEvaluation(evaluationId: string): EvaluationRecord | null {
    const row = this.#db.prepare('SELECT * FROM evaluation_records WHERE evaluation_id = ?').get(evaluationId)
    return row === undefined ? null : this.#record(row)
  }

  /**
   * Read dashboard counts and the average scored result.
   * @returns the evaluation counts and the average overall score.
   */
  aggregate(): EvaluationAggregate {
    const raw = this.#db.prepare(`
      SELECT
        COUNT(*) AS evaluations,
        SUM(CASE WHEN status = 'scored' THEN 1 ELSE 0 END) AS scored,
        SUM(CASE WHEN status = 'insufficient_evidence' AND failure_attribution != 'dependency_failure' THEN 1 ELSE 0 END) AS insufficient,
        SUM(CASE WHEN status = 'blocked_dependency' OR failure_attribution = 'dependency_failure' THEN 1 ELSE 0 END) AS blocked,
        AVG(CASE WHEN status = 'scored' THEN overall_score END) AS average_score
      FROM evaluation_records
    `).get() as Record<string, unknown>
    return {
      evaluations: numberValue(raw.evaluations),
      scored: nullableNumber(raw.scored) ?? 0,
      insufficient: nullableNumber(raw.insufficient) ?? 0,
      blocked: nullableNumber(raw.blocked) ?? 0,
      averageScore: raw.average_score === null ? null : numberValue(raw.average_score),
    }
  }

  /**
   * Create one draft knowledge revision proposal from an evaluation.
   * @param evaluationId - identity of the evaluation the proposal revises.
   * @param title - human-readable proposal title.
   * @param destination - optional target document and its expected version.
   * @returns the persisted draft proposal.
   */
  createProposal(
    evaluationId: string,
    title: string,
    destination: ProposalDestination = {},
  ): KnowledgeRevisionProposal {
    const evaluation = this.getEvaluation(evaluationId)
    if (evaluation === null) throw new Error(`unknown evaluation: ${evaluationId}`)
    if ((destination.targetDocumentId === undefined) !== (destination.expectedDocumentVersion === undefined)) {
      throw new Error('targetDocumentId and expectedDocumentVersion must be provided together')
    }
    const now = new Date().toISOString()
    const proposal: KnowledgeRevisionProposal = {
      proposalId: `proposal_${randomUUID()}`,
      evaluationId,
      title: title.trim(),
      status: 'draft',
      content: proposalContent(evaluation, destination),
      ...(destination.targetDocumentId === undefined ? {} : { targetDocumentId: destination.targetDocumentId }),
      ...(destination.expectedDocumentVersion === undefined ? {} : { expectedDocumentVersion: destination.expectedDocumentVersion }),
      createdAt: now,
      updatedAt: now,
    }
    if (proposal.title === '') throw new Error('proposal title is required')
    this.#db.prepare(`
      INSERT INTO knowledge_revision_proposals(
        proposal_id, evaluation_id, title, status, content,
        target_document_id, expected_document_version, created_at, updated_at
      ) VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?)
    `).run(
      proposal.proposalId,
      evaluationId,
      proposal.title,
      proposal.content,
      proposal.targetDocumentId ?? null,
      proposal.expectedDocumentVersion ?? null,
      now,
      now,
    )
    return proposal
  }

  /**
   * List newest knowledge revision proposals.
   * @param limit - maximum number of proposals to return.
   * @returns the newest proposals, most recently updated first.
   */
  listProposals(limit = 50): KnowledgeRevisionProposal[] {
    assertLimit(limit, 'proposal')
    return this.#db.prepare('SELECT * FROM knowledge_revision_proposals ORDER BY updated_at DESC LIMIT ?')
      .all(limit)
      .map(row => proposalFromRow(row))
  }

  /**
   * Read one proposal.
   * @param proposalId - identity of the proposal to read.
   * @returns the stored proposal, or null when no proposal exists.
   */
  getProposal(proposalId: string): KnowledgeRevisionProposal | null {
    const row = this.#db.prepare('SELECT * FROM knowledge_revision_proposals WHERE proposal_id = ?').get(proposalId)
    return row === undefined ? null : proposalFromRow(row)
  }

  /**
   * Approve or reject a draft revision proposal.
   * @param proposalId - identity of the proposal to review.
   * @param decision - the review outcome recorded for the proposal.
   * @returns the updated proposal.
   */
  reviewProposal(proposalId: string, decision: 'approved' | 'rejected'): KnowledgeRevisionProposal {
    const proposal = this.getProposal(proposalId)
    if (proposal === null) throw new Error(`unknown proposal: ${proposalId}`)
    if (proposal.status !== 'draft') throw new Error(`proposal is ${proposal.status}, not draft`)
    this.#db.prepare('UPDATE knowledge_revision_proposals SET status = ?, updated_at = ? WHERE proposal_id = ?')
      .run(decision, new Date().toISOString(), proposalId)
    const updated = this.getProposal(proposalId)
    if (updated === null) throw new Error(`proposal ${proposalId} disappeared`)
    return updated
  }

  /**
   * Record an idempotent knowledge publication receipt.
   * @param input - the published document identity, versions, and content hash.
   * @returns the receipt for the proposal, or the earlier one when already recorded.
   */
  recordPublication(input: PublicationReceiptInput): KnowledgePublicationReceipt {
    const existing = this.getPublication(input.proposalId)
    if (existing !== null) return existing
    const proposal = this.getProposal(input.proposalId)
    if (proposal === null) throw new Error(`unknown proposal: ${input.proposalId}`)
    if (proposal.status !== 'approved') throw new Error(`proposal is ${proposal.status}, not approved`)
    if (proposal.targetDocumentId !== undefined && proposal.targetDocumentId !== input.documentId) {
      throw new Error('publication document does not match proposal target')
    }
    if (proposal.expectedDocumentVersion !== undefined && proposal.expectedDocumentVersion !== input.expectedVersion) {
      throw new Error('publication expected version does not match proposal')
    }
    const receipt: KnowledgePublicationReceipt = {
      receiptId: `receipt_${randomUUID()}`,
      proposalId: input.proposalId,
      evaluationId: proposal.evaluationId,
      documentId: input.documentId,
      expectedVersion: input.expectedVersion,
      publishedVersion: input.publishedVersion,
      pageRevision: input.pageRevision,
      contentHash: input.contentHash,
      publishedAt: input.publishedAt ?? new Date().toISOString(),
    }
    this.#db.prepare(`
      INSERT INTO knowledge_publication_receipts(
        receipt_id, proposal_id, evaluation_id, document_id, expected_version,
        published_version, page_revision, content_hash, published_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      receipt.receiptId,
      receipt.proposalId,
      receipt.evaluationId,
      receipt.documentId,
      receipt.expectedVersion,
      receipt.publishedVersion,
      receipt.pageRevision,
      receipt.contentHash,
      receipt.publishedAt,
    )
    return receipt
  }

  /**
   * Read a publication receipt by proposal id.
   * @param proposalId - identity of the proposal whose receipt is read.
   * @returns the receipt, or null when the proposal was never published.
   */
  getPublication(proposalId: string): KnowledgePublicationReceipt | null {
    const row = this.#db.prepare('SELECT * FROM knowledge_publication_receipts WHERE proposal_id = ?').get(proposalId)
    return row === undefined ? null : publicationFromRow(row)
  }

  /**
   * Create or replace one Agent/workflow binding.
   * @param input - the bound subject, pinned standard, and scope of the binding.
   * @returns the persisted binding.
   */
  upsertBinding(input: CreateEvaluationBindingInput): EvaluationBinding {
    const now = new Date().toISOString()
    const enabled = input.enabled === false ? 0 : 1
    const scopeKey = input.scopeKey?.trim() ?? ''
    const existing = this.getBinding(input.subjectKind, input.subjectId, scopeKey)
    const bindingId = existing?.bindingId ?? `binding_${randomUUID()}`
    this.#db.prepare(`
      INSERT INTO evaluation_bindings(
        binding_id, subject_kind, subject_id, scope_key, standard_id, standard_version, enabled, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(subject_kind, subject_id, scope_key) DO UPDATE SET
        standard_id = excluded.standard_id,
        standard_version = excluded.standard_version,
        enabled = excluded.enabled,
        updated_at = excluded.updated_at
    `).run(
      bindingId,
      input.subjectKind,
      input.subjectId,
      scopeKey,
      input.standardId,
      input.standardVersion,
      enabled,
      existing?.createdAt ?? now,
      now,
    )
    const binding = this.getBinding(input.subjectKind, input.subjectId, scopeKey)
    if (binding === null) throw new Error('binding disappeared after save')
    return binding
  }

  /**
   * Read the binding for one scoped Agent or workflow subject.
   * @param subjectKind - whether the subject is an Agent or a workflow.
   * @param subjectId - identity of the bound Agent or workflow.
   * @param scopeKey - scope narrowing the binding to one operation.
   * @returns the matching binding, or null when none exists.
   */
  getBinding(subjectKind: 'agent' | 'workflow', subjectId: string, scopeKey = ''): EvaluationBinding | null {
    const row = this.#db.prepare('SELECT * FROM evaluation_bindings WHERE subject_kind = ? AND subject_id = ? AND scope_key = ?')
      .get(subjectKind, subjectId, scopeKey)
    return row === undefined ? null : bindingFromRow(row)
  }

  /**
   * List enabled bindings for one Agent or workflow subject.
   * @param subjectKind - whether the subject is an Agent or a workflow.
   * @param subjectId - identity of the bound Agent or workflow.
   * @returns the enabled bindings registered for the subject.
   */
  listSubjectBindings(subjectKind: 'agent' | 'workflow', subjectId: string): EvaluationBinding[] {
    return this.#db.prepare(`
      SELECT * FROM evaluation_bindings
      WHERE subject_kind = ? AND subject_id = ? AND enabled = 1
      ORDER BY scope_key, updated_at DESC
    `).all(subjectKind, subjectId).map(row => bindingFromRow(row))
  }

  /**
   * List bindings newest first.
   * @returns every binding, most recently updated first.
   */
  listBindings(): EvaluationBinding[] {
    return this.#db.prepare('SELECT * FROM evaluation_bindings ORDER BY updated_at DESC')
      .all()
      .map(row => bindingFromRow(row))
  }

  /**
   * Persist one immutable Skill invocation; duplicate child deliveries are idempotent.
   * @param record - the invocation record to store.
   * @returns the stored invocation, or the earlier one for a repeated child Session.
   */
  saveInvocation(record: AgentInvocationRecord): AgentInvocationRecord {
    const existing = this.getInvocationByChildSession(record.childSessionId)
    if (existing !== null) return existing
    this.#db.prepare(`
      INSERT INTO agent_invocations(
        invocation_id, run_id, child_session_id, parent_session_id, agent_id, label,
        mode, stop_reason, started_at, finished_at, evidence_digest, last_assistant_message
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(child_session_id) DO NOTHING
    `).run(
      record.invocationId,
      record.runId,
      record.childSessionId,
      record.parentSessionId ?? null,
      record.agentId ?? null,
      record.label ?? null,
      record.mode,
      record.stopReason,
      record.startedAt,
      record.finishedAt,
      record.evidenceDigest ?? null,
      record.lastAssistantMessage ?? null,
    )
    const stored = this.getInvocationByChildSession(record.childSessionId)
    if (stored === null) throw new Error(`invocation ${record.invocationId} was not stored`)
    return stored
  }

  /**
   * Read one invocation by child Session id.
   * @param childSessionId - child Session identity of the invocation.
   * @returns the stored invocation, or null when none exists.
   */
  getInvocationByChildSession(childSessionId: string): AgentInvocationRecord | null {
    const row = this.#db.prepare('SELECT * FROM agent_invocations WHERE child_session_id = ?').get(childSessionId)
    return row === undefined ? null : invocationFromRow(row)
  }

  /**
   * List newest Skill invocations.
   * @param limit - maximum number of invocations to return.
   * @returns the newest invocation records.
   */
  listInvocations(limit = 100): AgentInvocationRecord[] {
    assertLimit(limit, 'invocation')
    return this.#db.prepare('SELECT * FROM agent_invocations ORDER BY finished_at DESC, invocation_id DESC LIMIT ?')
      .all(limit)
      .map(row => invocationFromRow(row))
  }
  /**
   * Create an idempotent queued evaluation job.
   * @param input - the source attempt, run, and optional standard selection.
   * @returns the queued job, or the earlier one for a repeated source or invocation.
   */
  enqueueJob(input: EnqueueEvaluationJobInput): EvaluationJob {
    if (input.sourceOutboxId !== undefined) {
      const existing = this.#db.prepare('SELECT * FROM evaluation_jobs WHERE source_outbox_id = ?').get(input.sourceOutboxId)
      if (existing !== undefined) return jobFromRow(existing)
    }
    if (input.invocationId !== undefined) {
      const existing = this.#db.prepare('SELECT * FROM evaluation_jobs WHERE invocation_id = ?').get(input.invocationId)
      if (existing !== undefined) return jobFromRow(existing)
    }
    const now = new Date().toISOString()
    const job: EvaluationJob = {
      jobId: `job_${randomUUID()}`,
      ...(input.sourceOutboxId === undefined ? {} : { sourceOutboxId: input.sourceOutboxId }),
      sourceAttemptId: input.sourceAttemptId,
      runId: input.runId,
      ...(input.invocationId === undefined ? {} : { invocationId: input.invocationId }),
      ...(input.standardId === undefined ? {} : { standardId: input.standardId }),
      ...(input.standardVersion === undefined ? {} : { standardVersion: input.standardVersion }),
      status: 'queued',
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    }
    try {
      this.#db.prepare(`
        INSERT INTO evaluation_jobs(
          job_id, source_outbox_id, source_attempt_id, run_id, invocation_id, standard_id, standard_version,
          status, attempts, available_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', 0, ?, ?, ?)
      `).run(
        job.jobId,
        job.sourceOutboxId ?? null,
        job.sourceAttemptId,
        job.runId,
        job.invocationId ?? null,
        job.standardId ?? null,
        job.standardVersion ?? null,
        now,
        now,
        now,
      )
      return job
    } catch (error) {
      if (input.invocationId !== undefined) {
        const existing = this.#db.prepare('SELECT * FROM evaluation_jobs WHERE invocation_id = ?').get(input.invocationId)
        if (existing !== undefined) return jobFromRow(existing)
      }
      throw error
    }
  }

  /**
   * List newest evaluation jobs.
   * @param limit - maximum number of jobs to return.
   * @returns the newest job records.
   */
  listJobs(limit = 100): EvaluationJob[] {
    assertLimit(limit, 'job')
    return this.#db.prepare('SELECT * FROM evaluation_jobs ORDER BY created_at DESC LIMIT ?')
      .all(limit)
      .map(row => jobFromRow(row))
  }

  /**
   * Claim queued or expired job leases for one worker.
   * @param workerId - identity of the worker taking the lease.
   * @param limit - maximum number of jobs to claim.
   * @param leaseMs - lease duration in milliseconds.
   * @param now - timestamp used to compare lease expiry.
   * @returns the jobs claimed with a running lease.
   */
  claimJobs(workerId: string, limit = 20, leaseMs = 30_000, now = new Date().toISOString()): EvaluationJob[] {
    assertLimit(limit, 'job')
    if (!Number.isSafeInteger(leaseMs) || leaseMs < 1) throw new Error('job lease must be a positive integer')
    const leaseExpiresAt = new Date(Date.parse(now) + leaseMs).toISOString()
    this.#db.exec('BEGIN')
    try {
      const rows = this.#db.prepare(`
        SELECT * FROM evaluation_jobs
        WHERE status = 'queued' OR (status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?)
        ORDER BY available_at, created_at LIMIT ?
      `).all(now, limit)
      const update = this.#db.prepare(`
        UPDATE evaluation_jobs
        SET status = 'running', attempts = attempts + 1, claimed_by = ?, lease_expires_at = ?, updated_at = ?
        WHERE job_id = ? AND (status = 'queued' OR (status = 'running' AND lease_expires_at <= ?))
      `)
      const claimed: EvaluationJob[] = []
      for (const row of rows) {
        const job = jobFromRow(row)
        if (update.run(workerId, leaseExpiresAt, now, job.jobId, now).changes === 1) {
          claimed.push({ ...job, status: 'running', attempts: job.attempts + 1, updatedAt: now })
        }
      }
      this.#db.exec('COMMIT')
      return claimed
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  /**
   * Attach the immutable evaluation result to a running job and complete it.
   * @param jobId - identity of the job to complete.
   * @param record - the evaluation result produced for the job.
   * @param evidence - the DAG evidence snapshot the result was derived from.
   * @returns the completed job.
   */
  completeJob(jobId: string, record: EvaluationRecord, evidence: RunAttemptEvidenceSnapshot): EvaluationJob {
    this.#db.exec('BEGIN')
    try {
      this.#insertEvaluation(record, evidence)
      const status = record.status === 'scored'
        ? 'completed'
        : record.status === 'blocked_dependency'
          ? 'blocked'
          : 'insufficient'
      this.#db.prepare(`
        UPDATE evaluation_jobs
        SET status = ?, evaluation_id = ?, claimed_by = NULL, lease_expires_at = NULL, error = NULL, updated_at = ?
        WHERE job_id = ? AND status IN ('queued','running')
      `).run(status, record.evaluationId, new Date().toISOString(), jobId)
      this.#db.exec('COMMIT')
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
    return this.#job(jobId)
  }

  /**
   * Block a job with a durable, operator-visible reason.
   * @param jobId - identity of the job to block.
   * @param error - operator-visible reason the job cannot proceed.
   * @param status - terminal status recorded for the job.
   * @returns the updated job.
   */
  blockJob(jobId: string, error: string, status: 'blocked' | 'failed' | 'dead' = 'blocked'): EvaluationJob {
    this.#db.prepare(`
      UPDATE evaluation_jobs
      SET status = ?, error = ?, claimed_by = NULL, lease_expires_at = NULL, updated_at = ?
      WHERE job_id = ? AND status IN ('queued','running')
    `).run(status, error, new Date().toISOString(), jobId)
    return this.#job(jobId)
  }

  /**
   * Record one source delivery receipt before acknowledging the source row.
   * @param sourceOutboxId - identity of the delivered source outbox row.
   * @param eventType - type of the delivered source event.
   * @param attemptId - execution attempt the delivery refers to.
   * @param disposition - how the relay handled the delivery.
   * @param detail - structured detail recorded with the receipt.
   * @param now - timestamp recorded as the receipt time.
   * @returns the stored receipt.
   */
  recordSourceReceipt(
    sourceOutboxId: string,
    eventType: string,
    attemptId: string,
    disposition: string,
    detail: Readonly<Record<string, unknown>>,
    now = new Date().toISOString(),
  ): EvaluationSourceReceipt {
    this.#db.prepare(`
      INSERT INTO evaluation_source_receipts(
        source_outbox_id, event_type, attempt_id, disposition, detail_json, received_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(source_outbox_id) DO NOTHING
    `).run(sourceOutboxId, eventType, attemptId, disposition, JSON.stringify(detail), now)
    const row = this.#db.prepare('SELECT * FROM evaluation_source_receipts WHERE source_outbox_id = ?').get(sourceOutboxId)
    if (row === undefined) throw new Error(`source receipt ${sourceOutboxId} was not stored`)
    return receiptFromRow(row)
  }

  /**
   * List newest source delivery receipts.
   * @param limit - maximum number of receipts to return.
   * @returns the newest receipts, most recently received first.
   */
  listSourceReceipts(limit = 100): EvaluationSourceReceipt[] {
    assertLimit(limit, 'source receipt')
    return this.#db.prepare('SELECT * FROM evaluation_source_receipts ORDER BY received_at DESC LIMIT ?')
      .all(limit)
      .map(row => receiptFromRow(row))
  }

  #job(jobId: string): EvaluationJob {
    const row = this.#db.prepare('SELECT * FROM evaluation_jobs WHERE job_id = ?').get(jobId)
    if (row === undefined) throw new Error(`unknown evaluation job: ${jobId}`)
    return jobFromRow(row)
  }

  #insertEvaluation(record: EvaluationRecord, evidence: RunAttemptEvidenceSnapshot): void {
    this.#db.prepare(`
      INSERT INTO evaluation_records(
        evaluation_id, run_id, attempt_id, invocation_id, workflow_id, agent_id, standard_id, standard_version,
        task_family, variant_id, status, result_status, process_status, standard_status,
        failure_attribution, completion_score, step_score, evidence_score, time_score,
        redundancy_score, stability_score, overall_score, evidence_digest, evaluated_at,
        matched_actions_json, missing_actions_json, redundant_actions_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.evaluationId,
      record.runId,
      record.attemptId,
      record.invocationId ?? null,
      record.workflowId,
      record.agentId ?? null,
      record.standardId,
      record.standardVersion,
      record.taskFamily,
      record.variantId ?? null,
      persistedStatus(record.status),
      record.resultStatus,
      record.processStatus,
      record.standardStatus,
      record.failureAttribution,
      record.scores.completion,
      record.scores.stepCompliance,
      record.scores.evidence,
      record.scores.timeEfficiency,
      record.scores.redundancy,
      record.scores.stability,
      record.scores.overall,
      record.evidenceDigest ?? null,
      record.evaluatedAt,
      JSON.stringify(record.matchedActions),
      JSON.stringify(record.missingActions),
      JSON.stringify(record.redundantActions),
    )
    const finding = this.#db.prepare(`
      INSERT INTO evaluation_findings(finding_id, evaluation_id, code, severity, message, action_id, evidence_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)
    for (const item of record.findings) {
      finding.run(
        item.id,
        record.evaluationId,
        item.code,
        item.severity,
        item.message,
        item.actionId ?? null,
        JSON.stringify(item.evidence),
      )
    }
    this.#db.prepare(`
      INSERT INTO evaluation_evidence(evaluation_id, evidence_json, evidence_digest)
      VALUES (?, ?, ?)
    `).run(record.evaluationId, JSON.stringify(evidence), record.evidenceDigest ?? '')
  }

  #record(row: Readonly<Record<string, unknown>>): EvaluationRecord {
    const findings = this.#db.prepare('SELECT * FROM evaluation_findings WHERE evaluation_id = ? ORDER BY finding_id')
      .all(stringValue(row.evaluation_id))
      .map(raw => findingFromRow(raw))
    const agentId = nullableString(row.agent_id)
    const variantId = nullableString(row.variant_id)
    const evidenceDigest = nullableString(row.evidence_digest)
    const persisted = stringValue(row.status)
    if (persisted !== 'scored' && persisted !== 'insufficient_evidence') {
      throw new Error(`invalid evaluation status: ${persisted}`)
    }
    const resultStatus = stringValue(row.result_status)
    if (resultStatus !== 'verified' && resultStatus !== 'partial' && resultStatus !== 'failed' && resultStatus !== 'unverified') {
      throw new Error(`invalid evaluation result status: ${resultStatus}`)
    }
    const processStatus = stringValue(row.process_status)
    if (processStatus !== 'conformed' && processStatus !== 'deviated'
      && processStatus !== 'alternative_path' && processStatus !== 'insufficient_evidence') {
      throw new Error(`invalid evaluation process status: ${processStatus}`)
    }
    const standardStatus = stringValue(row.standard_status)
    if (standardStatus !== 'valid' && standardStatus !== 'disputed' && standardStatus !== 'needs_revision') {
      throw new Error(`invalid evaluation standard status: ${standardStatus}`)
    }
    const failureAttribution = stringValue(row.failure_attribution)
    if (failureAttribution !== 'agent_deviation' && failureAttribution !== 'standard_defect'
      && failureAttribution !== 'manual_defect' && failureAttribution !== 'environment_variance'
      && failureAttribution !== 'evidence_gap' && failureAttribution !== 'dependency_failure'
      && failureAttribution !== 'unknown') {
      throw new Error(`invalid evaluation failure attribution: ${failureAttribution}`)
    }
    const status: EvaluationRecord['status'] = persisted === 'scored'
      ? 'scored'
      : failureAttribution === 'dependency_failure'
        ? 'blocked_dependency'
        : 'insufficient_evidence'
    return {
      evaluationId: stringValue(row.evaluation_id),
      runId: stringValue(row.run_id),
      attemptId: stringValue(row.attempt_id),
      ...(nullableString(row.invocation_id) === null ? {} : { invocationId: stringValue(row.invocation_id) }),
      workflowId: stringValue(row.workflow_id),
      ...(agentId === null ? {} : { agentId }),
      standardId: stringValue(row.standard_id),
      standardVersion: numberValue(row.standard_version),
      taskFamily: stringValue(row.task_family),
      ...(variantId === null ? {} : { variantId }),
      status,
      resultStatus,
      processStatus,
      standardStatus,
      failureAttribution,
      scores: {
        completion: nullableNumber(row.completion_score),
        stepCompliance: nullableNumber(row.step_score),
        evidence: nullableNumber(row.evidence_score),
        timeEfficiency: nullableNumber(row.time_score),
        redundancy: nullableNumber(row.redundancy_score),
        stability: nullableNumber(row.stability_score),
        overall: nullableNumber(row.overall_score),
      },
      ...(evidenceDigest === null ? {} : { evidenceDigest }),
      evaluatedAt: stringValue(row.evaluated_at),
      findings,
      matchedActions: stringArray(row.matched_actions_json),
      missingActions: stringArray(row.missing_actions_json),
      redundantActions: stringArray(row.redundant_actions_json),
    }
  }
}

function proposalContent(evaluation: EvaluationRecord, destination: ProposalDestination): string {
  const lines = [
    `# ${evaluation.taskFamily} evaluation ${evaluation.evaluationId}`,
    '',
    `- Run: ${evaluation.runId}`,
    `- Attempt: ${evaluation.attemptId}`,
    `- Standard: ${evaluation.standardId} version ${evaluation.standardVersion}`,
    `- Variant: ${evaluation.variantId ?? '(unresolved)'}`,
    `- Status: ${evaluation.status}`,
    `- Overall score: ${evaluation.scores.overall ?? '(insufficient evidence)'}`,
    ...(destination.targetDocumentId === undefined
      ? []
      : [`- Target document: ${destination.targetDocumentId}@${destination.expectedDocumentVersion}`]),
    '',
    '## Findings',
    ...evaluation.findings.map(item => `- [${item.severity}] ${item.message}`),
  ]
  return `${lines.join('\n')}\n`
}

function proposalFromRow(row: Readonly<Record<string, unknown>>): KnowledgeRevisionProposal {
  const status = stringValue(row.status)
  if (status !== 'draft' && status !== 'approved' && status !== 'rejected') throw new Error(`invalid proposal status: ${status}`)
  const targetDocumentId = nullableString(row.target_document_id)
  const expectedDocumentVersion = nullableNumber(row.expected_document_version)
  return {
    proposalId: stringValue(row.proposal_id),
    evaluationId: stringValue(row.evaluation_id),
    title: stringValue(row.title),
    status,
    content: stringValue(row.content),
    ...(targetDocumentId === null ? {} : { targetDocumentId }),
    ...(expectedDocumentVersion === null ? {} : { expectedDocumentVersion }),
    createdAt: stringValue(row.created_at),
    updatedAt: stringValue(row.updated_at),
  }
}

function publicationFromRow(row: Readonly<Record<string, unknown>>): KnowledgePublicationReceipt {
  return {
    receiptId: stringValue(row.receipt_id),
    proposalId: stringValue(row.proposal_id),
    evaluationId: stringValue(row.evaluation_id),
    documentId: stringValue(row.document_id),
    expectedVersion: numberValue(row.expected_version),
    publishedVersion: numberValue(row.published_version),
    pageRevision: numberValue(row.page_revision),
    contentHash: stringValue(row.content_hash),
    publishedAt: stringValue(row.published_at),
  }
}

function bindingFromRow(row: Readonly<Record<string, unknown>>): EvaluationBinding {
  const subjectKind = stringValue(row.subject_kind)
  if (subjectKind !== 'agent' && subjectKind !== 'workflow') throw new Error(`invalid binding subject: ${subjectKind}`)
  return {
    bindingId: stringValue(row.binding_id),
    subjectKind,
    subjectId: stringValue(row.subject_id),
    ...(stringValue(row.scope_key) === '' ? {} : { scopeKey: stringValue(row.scope_key) }),
    standardId: stringValue(row.standard_id),
    standardVersion: numberValue(row.standard_version),
    enabled: numberValue(row.enabled) === 1,
    createdAt: stringValue(row.created_at),
    updatedAt: stringValue(row.updated_at),
  }
}

function jobFromRow(row: Readonly<Record<string, unknown>>): EvaluationJob {
  const status = stringValue(row.status)
  if (!isJobStatus(status)) throw new Error(`invalid evaluation job status: ${status}`)
  const sourceOutboxId = nullableString(row.source_outbox_id)
  const invocationId = nullableString(row.invocation_id)
  const standardId = nullableString(row.standard_id)
  const standardVersion = nullableNumber(row.standard_version)
  const evaluationId = nullableString(row.evaluation_id)
  const error = nullableString(row.error)
  return {
    jobId: stringValue(row.job_id),
    ...(sourceOutboxId === null ? {} : { sourceOutboxId }),
    sourceAttemptId: stringValue(row.source_attempt_id),
    runId: stringValue(row.run_id),
    ...(invocationId === null ? {} : { invocationId }),
    ...(standardId === null ? {} : { standardId }),
    ...(standardVersion === null ? {} : { standardVersion }),
    status,
    ...(evaluationId === null ? {} : { evaluationId }),
    attempts: numberValue(row.attempts),
    ...(error === null ? {} : { error }),
    createdAt: stringValue(row.created_at),
    updatedAt: stringValue(row.updated_at),
  }
}

function receiptFromRow(row: Readonly<Record<string, unknown>>): EvaluationSourceReceipt {
  return {
    sourceOutboxId: stringValue(row.source_outbox_id),
    eventType: stringValue(row.event_type),
    attemptId: stringValue(row.attempt_id),
    disposition: stringValue(row.disposition),
    detail: objectValue(row.detail_json),
    receivedAt: stringValue(row.received_at),
  }
}

function findingFromRow(row: Readonly<Record<string, unknown>>): EvaluationFinding {
  const severity = stringValue(row.severity)
  if (severity !== 'info' && severity !== 'warning' && severity !== 'error') throw new Error(`invalid finding severity: ${severity}`)
  const actionId = nullableString(row.action_id)
  return {
    id: stringValue(row.finding_id),
    code: stringValue(row.code),
    severity,
    message: stringValue(row.message),
    ...(actionId === null ? {} : { actionId }),
    evidence: objectValue(row.evidence_json),
  }
}

function invocationFromRow(row: Readonly<Record<string, unknown>>): AgentInvocationRecord {
  const mode = stringValue(row.mode)
  if (mode !== 'skill' && mode !== 'workflow') throw new Error(`invalid invocation mode: ${mode}`)
  const stopReason = stringValue(row.stop_reason)
  if (stopReason !== 'completed' && stopReason !== 'aborted' && stopReason !== 'refusal'
    && stopReason !== 'error' && stopReason !== 'max-tokens') {
    throw new Error(`invalid invocation stop reason: ${stopReason}`)
  }
  const parentSessionId = nullableString(row.parent_session_id)
  const agentId = nullableString(row.agent_id)
  const label = nullableString(row.label)
  const evidenceDigest = nullableString(row.evidence_digest)
  const lastAssistantMessage = nullableString(row.last_assistant_message)
  return {
    invocationId: stringValue(row.invocation_id),
    runId: stringValue(row.run_id),
    childSessionId: stringValue(row.child_session_id),
    ...(parentSessionId === null ? {} : { parentSessionId }),
    ...(agentId === null ? {} : { agentId }),
    ...(label === null ? {} : { label }),
    mode,
    stopReason,
    startedAt: stringValue(row.started_at),
    finishedAt: stringValue(row.finished_at),
    ...(evidenceDigest === null ? {} : { evidenceDigest }),
    ...(lastAssistantMessage === null ? {} : { lastAssistantMessage }),
  }
}
function persistedStatus(status: EvaluationRecord['status']): 'scored' | 'insufficient_evidence' {
  return status === 'scored' ? 'scored' : 'insufficient_evidence'
}

function isJobStatus(value: string): value is EvaluationJobStatus {
  return value === 'queued' || value === 'running' || value === 'completed' || value === 'insufficient'
    || value === 'blocked' || value === 'failed' || value === 'dead'
}


function migrateEvaluationToV4(db: DatabaseSync): void {
  addColumnIfMissing(db, 'evaluation_records', 'invocation_id', 'TEXT')
  addColumnIfMissing(db, 'evaluation_jobs', 'invocation_id', 'TEXT')
  addColumnIfMissing(db, 'evaluation_jobs', 'standard_version', 'INTEGER')
  db.exec(`
    CREATE TABLE IF NOT EXISTS agent_invocations (
      invocation_id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      child_session_id TEXT NOT NULL UNIQUE,
      parent_session_id TEXT,
      agent_id TEXT,
      label TEXT,
      mode TEXT NOT NULL CHECK (mode IN ('skill','workflow')),
      stop_reason TEXT NOT NULL CHECK (stop_reason IN ('completed','aborted','refusal','error','max-tokens')),
      started_at TEXT NOT NULL,
      finished_at TEXT NOT NULL,
      evidence_digest TEXT,
      last_assistant_message TEXT
    )
  `)
  db.exec('CREATE INDEX IF NOT EXISTS idx_agent_invocations_run ON agent_invocations(run_id, finished_at DESC)')
  db.exec('CREATE INDEX IF NOT EXISTS idx_agent_invocations_agent ON agent_invocations(agent_id, finished_at DESC)')
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_evaluation_jobs_invocation ON evaluation_jobs(invocation_id) WHERE invocation_id IS NOT NULL')
}

function migrateEvaluationToV3(db: DatabaseSync): void {
  addColumnIfMissing(db, 'evaluation_records', 'result_status', "TEXT NOT NULL DEFAULT 'unverified'")
  addColumnIfMissing(db, 'evaluation_records', 'process_status', "TEXT NOT NULL DEFAULT 'insufficient_evidence'")
  addColumnIfMissing(db, 'evaluation_records', 'standard_status', "TEXT NOT NULL DEFAULT 'valid'")
  addColumnIfMissing(db, 'evaluation_records', 'failure_attribution', "TEXT NOT NULL DEFAULT 'unknown'")
  addColumnIfMissing(db, 'evaluation_records', 'evidence_score', 'REAL')

  const columns = db.prepare('PRAGMA table_info(evaluation_bindings)').all()
  const hasScope = columns.some(entry => 'name' in entry && entry.name === 'scope_key')
  if (!hasScope) {
    db.exec('ALTER TABLE evaluation_bindings RENAME TO evaluation_bindings_v2')
    db.exec(`
      CREATE TABLE evaluation_bindings (
        binding_id TEXT PRIMARY KEY,
        subject_kind TEXT NOT NULL CHECK (subject_kind IN ('agent','workflow')),
        subject_id TEXT NOT NULL,
        scope_key TEXT NOT NULL DEFAULT '',
        standard_id TEXT NOT NULL,
        standard_version INTEGER NOT NULL CHECK (standard_version >= 1),
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(subject_kind, subject_id, scope_key)
      )
    `)
    db.exec(`
      INSERT INTO evaluation_bindings(
        binding_id, subject_kind, subject_id, scope_key, standard_id, standard_version,
        enabled, created_at, updated_at
      )
      SELECT binding_id, subject_kind, subject_id, '', standard_id, standard_version,
        enabled, created_at, updated_at
      FROM evaluation_bindings_v2
    `)
    db.exec('DROP TABLE evaluation_bindings_v2')
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_evaluation_bindings_standard ON evaluation_bindings(standard_id, standard_version)')
}
function addColumnIfMissing(db: DatabaseSync, table: string, column: string, type: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all()
  if (columns.some(entry => 'name' in entry && entry.name === column)) return
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
}

function readVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as Record<string, number> | undefined
  const value = row === undefined ? 0 : Object.values(row)[0]
  return typeof value === 'number' ? value : 0
}

function assertLimit(value: number, noun: string): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > 200) throw new Error(`${noun} limit must be 1..200`)
}

function stringValue(value: unknown): string {
  if (typeof value !== 'string') throw new Error('invalid evaluation text column')
  return value
}

function nullableString(value: unknown): string | null {
  if (value === null || value === undefined) return null
  return stringValue(value)
}

function numberValue(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('invalid evaluation number column')
  return value
}

function nullableNumber(value: unknown): number | null {
  return value === null || value === undefined ? null : numberValue(value)
}

function stringArray(value: unknown): string[] {
  const parsed: unknown = JSON.parse(stringValue(value))
  if (!Array.isArray(parsed)) throw new Error('invalid evaluation string array')
  const result: string[] = []
  for (const item of parsed as readonly unknown[]) {
    if (typeof item !== 'string') throw new Error('invalid evaluation string array')
    result.push(item)
  }
  return result
}

function objectValue(value: unknown): Record<string, string | number | boolean | null> {
  const parsed: unknown = JSON.parse(stringValue(value))
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid evaluation object')
  const result: Record<string, string | number | boolean | null> = {}
  for (const [key, item] of Object.entries(parsed as Record<string, unknown>)) {
    if (item === null || typeof item === 'string' || typeof item === 'boolean'
      || (typeof item === 'number' && Number.isFinite(item))) result[key] = item
    else throw new Error('invalid evaluation object value')
  }
  return result
}
