/** Durable source-outbox relay and evaluation worker. @module @agentops/dsh-evaluation/relay */

import { randomUUID } from 'node:crypto'

import { SqliteRunStore } from '@agentops/dsh-dag'
import type { RunAttemptEvidenceSnapshot, RunAttemptRecord } from '@agentops/dsh-dag'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionLogSnapshot } from '@deepseek-ai/dsh-session-query'

import { evaluateRun, evaluateSkillInvocation } from './evaluate.ts'
import { readSkillInvocationEvidence } from './skill-evidence.ts'
import { loadStandards } from './standards.ts'
import type { SqliteEvaluationStore } from './store.ts'
import type { AgentInvocationRecord, EvaluationJob, EvaluationRecord, EvaluationStandardDefinition, SkillInvocationEvidence } from './types.ts'

/** Runtime dependencies for one relay pass. */
export interface EvaluationRelayOptions {
  readonly store: SqliteEvaluationStore
  readonly runDbPath: string
  readonly standardsDir: string
  readonly workerId: string
  readonly maxOutbox?: number
  readonly maxJobs?: number
  readonly leaseMs?: number
  /** Clock used by deterministic tests and replay. */
  readonly now?: () => string
  /** Resolve one child Session log for Skill evaluation. */
  readonly readSession?: (childSessionId: string) => Promise<SkillSessionSnapshot>
}

/** The Session log fields consumed by Skill evidence extraction. */
export type SkillSessionSnapshot = Pick<SessionLogSnapshot, 'session' | 'events'>

/** One Session event consumed as Skill evidence. */
export type SessionEvidenceEvent = SessionEvent

/** Observable outcome of one relay pass. */
export interface EvaluationRelayResult {
  readonly sourceLeases: number
  readonly jobsClaimed: number
  readonly evaluations: number
  readonly blocked: number
  readonly errors: readonly string[]
}

/**
 * Immutable evaluation request bound to one source attempt.
 * @param standard - version-pinned standard used for scoring.
 * @param evidence - immutable DAG evidence snapshot of the attempt.
 * @param now - evaluation timestamp.
 * @returns the evaluation record for the attempt.
 */
export function evaluateEvidence(
  standard: EvaluationStandardDefinition,
  evidence: RunAttemptEvidenceSnapshot,
  now = new Date().toISOString(),
): EvaluationRecord {
  return evaluateRun(standard, evidence, now)
}

/**
 * Relay one batch of source completion events and run one batch of queued jobs.
 * Source acknowledgement occurs only after the evaluation receipt and job exist.
 * @param options - stores, standards, worker identity, and bounded batch sizes.
 * @returns counts for operators and tests.
 */
export async function relayEvaluationOnce(options: EvaluationRelayOptions): Promise<EvaluationRelayResult> {
  const standards = loadStandards(options.standardsDir)
  const source = new SqliteRunStore(options.runDbPath)
  let sourceLeases = 0
  let evaluations = 0
  let blocked = 0
  const errors: string[] = []
  try {
    const events = source.claimOutbox(
      options.workerId,
      options.maxOutbox ?? 50,
      options.leaseMs ?? 30_000,
      options.now?.() ?? new Date().toISOString(),
    )
    sourceLeases = events.length
    for (const event of events) {
      try {
        const payload = parseEventPayload(event.payload)
        const attemptId = stringField(payload, 'attemptId')
        if (event.eventType === 'execution.degraded') {
          options.store.recordSourceReceipt(event.eventId, event.eventType, attemptId, 'blocked', {
            status: stringField(payload, 'status'),
            ...(optionalString(payload.runId) === undefined ? {} : { runId: optionalString(payload.runId) }),
          })
          source.ackOutbox(event.eventId)
          blocked += 1
          continue
        }
        const runId = stringField(payload, 'runId')
        if (event.eventType !== 'execution.settled') {
          options.store.recordSourceReceipt(event.eventId, event.eventType, attemptId, 'ignored', { runId })
          source.ackOutbox(event.eventId)
          continue
        }
        const evidence = source.loadAttemptEvidence(attemptId)
        if (evidence === null) {
          const job = options.store.enqueueJob({
            sourceOutboxId: event.eventId,
            sourceAttemptId: attemptId,
            runId,
          })
          options.store.blockJob(job.jobId, 'source attempt evidence is missing')
          options.store.recordSourceReceipt(event.eventId, event.eventType, attemptId, 'blocked', {
            runId,
            reason: 'source attempt evidence is missing',
          })
          source.ackOutbox(event.eventId)
          blocked += 1
          continue
        }
        const resolution = resolveStandard(options.store, standards, evidence)
        const job = options.store.enqueueJob({
          sourceOutboxId: event.eventId,
          sourceAttemptId: attemptId,
          runId,
          ...(resolution.standard === undefined ? {} : { standardId: resolution.standard.id }),
        })
        if (resolution.standard === undefined) {
          options.store.blockJob(job.jobId, resolution.error)
          options.store.recordSourceReceipt(event.eventId, event.eventType, attemptId, 'blocked', {
            runId,
            reason: resolution.error,
          })
          blocked += 1
        } else {
          options.store.recordSourceReceipt(event.eventId, event.eventType, attemptId, 'queued', {
            runId,
            standardId: resolution.standard.id,
            standardVersion: resolution.standard.version,
          })
        }
        source.ackOutbox(event.eventId)
      } catch (error) {
        const message = errorMessage(error)
        errors.push(`source ${event.eventId}: ${message}`)
        try {
          options.store.recordSourceReceipt(event.eventId, event.eventType, event.attemptId, 'failed', { error: message })
          source.failOutbox(event.eventId, message)
        } catch (receiptError) {
          errors.push(`source ${event.eventId} receipt: ${errorMessage(receiptError)}`)
        }
      }
    }
  } finally {
    source.close()
  }

  const jobs = options.store.claimJobs(
    options.workerId,
    options.maxJobs ?? 20,
    options.leaseMs ?? 30_000,
    options.now?.() ?? new Date().toISOString(),
  )
  for (const job of jobs) {
    try {
      const outcome = await evaluateJob(options, standards, job)
      if (outcome === 'completed') evaluations += 1
      else blocked += 1
    } catch (error) {
      const message = errorMessage(error)
      errors.push(`job ${job.jobId}: ${message}`)
      options.store.blockJob(job.jobId, message, 'failed')
      blocked += 1
    }
  }
  return { sourceLeases, jobsClaimed: jobs.length, evaluations, blocked, errors }
}

/** Interval wrapper that never overlaps relay passes. */
export class EvaluationRelay {
  #timer: NodeJS.Timeout | undefined
  #running = false
  #options: EvaluationRelayOptions

  constructor(options: EvaluationRelayOptions) { this.#options = options }

  /**
   * Attach the live Session reader after both services become available.
   * @param readSession - reader resolving one child Session log.
   */
  setReadSession(readSession: (childSessionId: string) => Promise<SkillSessionSnapshot>): void {
    this.#options = { ...this.#options, readSession }
  }

  /**
   * Start the configured interval; repeated calls are idempotent.
   * @param intervalMs - delay between relay passes in milliseconds.
   */
  start(intervalMs: number): void {
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 100) throw new Error('evaluation relay interval must be at least 100ms')
    if (this.#timer !== undefined) return
    this.#timer = setInterval(() => { void this.runOnce() }, intervalMs)
    this.#timer.unref()
    void this.runOnce()
  }

  /** Stop future passes. */
  stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer)
    this.#timer = undefined
  }

  /**
   * Run one non-overlapping pass.
   * @returns null; the pass runs asynchronously and reports through the store.
   */
  runOnce(): EvaluationRelayResult | null {
    if (this.#running) return null
    this.#running = true
    void relayEvaluationOnce(this.#options).finally(() => { this.#running = false })
    return null
  }
}

/**
 * Evaluate and persist one manually selected attempt through the job ledger.
 * @param options - stores, standards, worker identity, and bounded batch sizes.
 * @param attemptId - execution attempt to evaluate.
 * @param standard - version-pinned standard used for scoring.
 * @param runId - run that owns the attempt.
 * @returns the completed job and the evaluation record it carries.
 */
export function evaluateAttemptNow(
  options: EvaluationRelayOptions,
  attemptId: string,
  standard: EvaluationStandardDefinition,
  runId: string,
): { job: EvaluationJob; record: EvaluationRecord } {
  const source = new SqliteRunStore(options.runDbPath)
  try {
    const evidence = source.loadAttemptEvidence(attemptId)
    if (evidence === null) throw new Error(`unknown execution attempt: ${attemptId}`)
    const job = options.store.enqueueJob({ sourceAttemptId: attemptId, runId, standardId: standard.id })
    const record = evaluateRun(standard, evidence)
    const completed = options.store.completeJob(job.jobId, record, evidence)
    return { job: completed, record }
  } finally {
    source.close()
  }
}

async function evaluateJob(
  options: EvaluationRelayOptions,
  standards: readonly EvaluationStandardDefinition[],
  job: EvaluationJob,
): Promise<'completed' | 'blocked'> {
  if (job.invocationId !== undefined) return evaluateSkillJob(options, standards, job)
  const source = new SqliteRunStore(options.runDbPath)
  try {
    const evidence = source.loadAttemptEvidence(job.sourceAttemptId)
    if (evidence === null) {
      options.store.blockJob(job.jobId, 'source attempt evidence is missing')
      return 'blocked'
    }
    const standard = job.standardId === undefined
      ? resolveStandard(options.store, standards, evidence).standard
      : findStandard(standards, job.standardId)
    if (standard === undefined) {
      options.store.blockJob(job.jobId, job.standardId === undefined ? 'no enabled standard binding' : `standard not found: ${job.standardId}`)
      return 'blocked'
    }
    const record = evaluateRun(standard, evidence)
    options.store.completeJob(job.jobId, record, evidence)
    return 'completed'
  } finally {
    source.close()
  }
}

async function evaluateSkillJob(
  options: EvaluationRelayOptions,
  standards: readonly EvaluationStandardDefinition[],
  job: EvaluationJob,
): Promise<'completed' | 'blocked'> {
  const invocation = options.store.getInvocationByChildSession(job.sourceAttemptId)
  if (invocation === null) {
    options.store.blockJob(job.jobId, 'Skill invocation evidence is missing')
    return 'blocked'
  }
  if (options.readSession === undefined) {
    options.store.blockJob(job.jobId, 'Session query is unavailable for Skill evaluation')
    return 'blocked'
  }
  const snapshot = await options.readSession(invocation.childSessionId)
  const resolved = job.standardId === undefined ? resolveInvocationStandard(options.store, standards, invocation) : undefined
  const standard = job.standardId === undefined
    ? resolved?.standard
    : findPinnedStandard(standards, job.standardId, job.standardVersion ?? 1)
  if (standard === undefined) {
    options.store.blockJob(job.jobId, resolved?.error ?? `standard not found: ${job.standardId ?? '(unbound)'}`)
    return 'blocked'
  }
  const evidence = readSkillInvocationEvidence(invocation, snapshot, standard)
  const record = evaluateSkillInvocation(standard, invocation, evidence)
  options.store.completeJob(job.jobId, record, skillSnapshotEvidence(evidence))
  return 'completed'
}

/**
 * Resolve the standard bound to one settled attempt, or explain why scoring must wait.
 * @param store - evaluation store holding the bindings.
 * @param standards - loaded standards eligible for selection.
 * @param evidence - immutable DAG evidence snapshot of the attempt.
 * @returns the resolved standard, or the reason none could be resolved.
 */
export function resolveStandard(
  store: SqliteEvaluationStore,
  standards: readonly EvaluationStandardDefinition[],
  evidence: RunAttemptEvidenceSnapshot,
): { standard?: EvaluationStandardDefinition; error: string } {
  const workflowId = evidence.attempt.workflowId
  const agentId = evidence.attempt.agentId

  const workflowBinding = store.getBinding('workflow', workflowId)
  if (workflowBinding?.enabled === true) {
    const standard = findPinnedStandard(standards, workflowBinding.standardId, workflowBinding.standardVersion)
    return standard === undefined
      ? { error: `bound standard is missing: ${workflowBinding.standardId} version ${workflowBinding.standardVersion}` }
      : { standard, error: '' }
  }

  if (agentId !== undefined) {
    const bindings = store.listSubjectBindings('agent', agentId)
    const scoped = bindings.filter(binding => binding.scopeKey === workflowId)
    if (scoped.length === 1) {
      const binding = scoped[0]
      const standard = binding === undefined ? undefined : findPinnedStandard(standards, binding.standardId, binding.standardVersion)
      return standard === undefined
        ? { error: `bound standard is missing for ${agentId}/${workflowId}` }
        : { standard, error: '' }
    }
    if (scoped.length > 1) {
      return { error: `agent ${agentId} has multiple bindings for ${workflowId}; keep exactly one enabled binding per operation` }
    }

    const declared = bindings.filter((binding) => {
      const standard = findPinnedStandard(standards, binding.standardId, binding.standardVersion)
      return standard !== undefined && (standard.appliesToWorkflows?.includes(workflowId) === true || standard.taskFamily === workflowId)
    })
    if (declared.length === 1) {
      const binding = declared[0]
      const standard = binding === undefined ? undefined : findPinnedStandard(standards, binding.standardId, binding.standardVersion)
      return standard === undefined
        ? { error: `bound standard is missing for ${agentId}/${workflowId}` }
        : { standard, error: '' }
    }
    if (declared.length > 1) {
      return { error: `agent ${agentId} has multiple standards declaring workflow ${workflowId}; add an explicit scopeKey binding` }
    }

    const unscoped = bindings.filter(binding => binding.scopeKey === undefined || binding.scopeKey === '')
    if (bindings.length === 1 && unscoped.length === 1) {
      const binding = unscoped[0]
      const standard = binding === undefined ? undefined : findPinnedStandard(standards, binding.standardId, binding.standardVersion)
      return standard === undefined
        ? { error: `bound standard is missing for agent ${agentId}` }
        : { standard, error: '' }
    }
    if (bindings.length > 1) {
      return { error: `agent ${agentId} has multiple standards; add a binding whose scopeKey is ${workflowId}` }
    }

    const candidates = standards.filter(standard =>
      standard.agentId === agentId
      || standard.appliesToAgents?.includes(agentId) === true)
    const matching = candidates.filter(standard =>
      standard.appliesToWorkflows?.includes(workflowId) === true || standard.taskFamily === workflowId)
    if (matching.length === 1 && matching[0] !== undefined) return { standard: matching[0], error: '' }
    if (matching.length > 1) {
      return { error: `agent ${agentId} matches multiple standards for ${workflowId}; add an explicit scoped binding` }
    }
  }

  return { error: `no standard binding for workflow ${workflowId}${agentId === undefined ? '' : ` and agent ${agentId}`}` }
}

/**
 * Resolve the only enabled standard for one Skill invocation, or explain why scoring must wait.
 * @param store - evaluation store holding the bindings.
 * @param standards - loaded standards eligible for selection.
 * @param invocation - the Skill invocation to resolve a standard for.
 * @returns the resolved standard, or the reason none could be resolved.
 */
export function resolveInvocationStandard(
  store: SqliteEvaluationStore,
  standards: readonly EvaluationStandardDefinition[],
  invocation: AgentInvocationRecord,
): { standard?: EvaluationStandardDefinition; error: string } {
  const agentId = invocation.agentId
  if (agentId === undefined) return { error: 'Skill invocation has no Agent preset attribution' }
  const bindings = store.listSubjectBindings('agent', agentId)
  if (bindings.length === 0) return { error: `no enabled standard binding for agent ${agentId}` }
  const label = invocation.label?.trim() ?? ''
  const pinned = bindings.flatMap((binding) => {
    const standard = findPinnedStandard(standards, binding.standardId, binding.standardVersion)
    return standard === undefined ? [] : [{ binding, standard }]
  })
  if (pinned.length !== bindings.length) {
    const missing = bindings.find(binding => !pinned.some(item => item.binding.bindingId === binding.bindingId))
    return { error: `bound standard is missing: ${missing?.standardId ?? 'unknown'} version ${missing?.standardVersion ?? '?'}` }
  }
  const scoped = pinned.filter(({ binding, standard }) =>
    binding.scopeKey !== undefined
    && binding.scopeKey !== ''
    && (keywordMatches(binding.scopeKey, label)
      || standard.skillKeywords?.some(keyword => keywordMatches(keyword, label)) === true))
  if (scoped.length === 1) {
    const standard = scoped[0]?.standard
    if (standard !== undefined) return { standard, error: '' }
  }
  if (scoped.length > 1) {
    return { error: `agent ${agentId} matches multiple Skill bindings for "${label}"; refine scopeKey` }
  }
  const keywordMatchesList = pinned.filter(({ standard }) =>
    standard.skillKeywords?.some(keyword => keywordMatches(keyword, label)) === true)
  if (keywordMatchesList.length === 1) {
    const standard = keywordMatchesList[0]?.standard
    if (standard !== undefined) return { standard, error: '' }
  }
  if (keywordMatchesList.length > 1) {
    return { error: `agent ${agentId} matches multiple Skill standards for "${label}"; add a more specific binding` }
  }
  const only = pinned[0]
  if (pinned.length === 1 && only !== undefined && (only.binding.scopeKey === undefined || only.binding.scopeKey === '')) {
    return { standard: only.standard, error: '' }
  }
  return { error: `no unique Skill standard for agent ${agentId} and invocation "${label}"` }
}

function keywordMatches(keyword: string, label: string): boolean {
  return keyword.trim() !== '' && label.toLowerCase().includes(keyword.trim().toLowerCase())
}

function skillSnapshotEvidence(evidence: SkillInvocationEvidence): RunAttemptEvidenceSnapshot {
  const evidenceIncomplete = evidence.actions.some(action => !action.evidenceComplete)
  const attempt: RunAttemptRecord = {
    attemptId: evidence.invocationId,
    runId: evidence.runId,
    rootAttemptId: evidence.invocationId,
    subjectRole: 'business_root',
    attemptNo: 1,
    workflowId: 'skill',
    inputDigest: evidence.evidenceDigest,
    status: evidenceIncomplete ? 'history_degraded' : 'completed',
    startedAt: evidence.startedAt,
    finishedAt: evidence.finishedAt,
    evidenceDigest: evidence.evidenceDigest,
    trustedClaims: [],
    createdAt: evidence.startedAt,
  }
  return {
    attempt,
    nodes: evidence.actions.map(action => ({
      attemptId: evidence.invocationId,
      nodeId: action.actionId,
      status: action.status,
      attempts: 1,
      startedAt: action.startedAt,
      finishedAt: action.finishedAt,
      ...(action.error === undefined ? {} : { error: action.error }),
    })),
    nodeAttempts: evidence.actions.map(action => ({
      nodeAttemptId: action.toolCallId,
      attemptId: evidence.invocationId,
      nodeId: action.actionId,
      attemptNo: 1,
      status: action.status,
      startedAt: action.startedAt,
      finishedAt: action.finishedAt,
      childSessionId: evidence.childSessionId,
      childSessionThroughSeq: evidence.childSessionThroughSeq,
      persistenceRevision: evidence.evidenceDigest,
      durability: action.evidenceComplete ? 'durable' : 'history_degraded',
      outputDigest: evidence.evidenceDigest,
      phases: action.durationMs === undefined ? [] : [{
        name: 'work', startedAt: action.startedAt, finishedAt: action.finishedAt, durationMs: action.durationMs,
      }],
      ...(action.error === undefined ? {} : { error: action.error }),
    })),
  }
}
function findPinnedStandard(
  standards: readonly EvaluationStandardDefinition[],
  standardId: string,
  standardVersion: number,
): EvaluationStandardDefinition | undefined {
  return standards.find(item => item.id === standardId && item.version === standardVersion)
}

function findStandard(
  standards: readonly EvaluationStandardDefinition[],
  standardId: string,
): EvaluationStandardDefinition | undefined {
  return standards.find(item => item.id === standardId)
}

function parseEventPayload(raw: string): Readonly<Record<string, unknown>> {
  const value: unknown = JSON.parse(raw)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid source outbox payload')
  return value as Record<string, unknown>
}

function stringField(value: Readonly<Record<string, unknown>>, key: string): string {
  const field = value[key]
  if (typeof field !== 'string' || field.trim() === '') throw new Error(`source outbox field ${key} is required`)
  return field
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function errorMessage(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}

/**
 * Build a process-stable worker id for relay leases.
 * @returns a worker identity unique to this process.
 */
export function createEvaluationWorkerId(): string {
  return `evaluation-relay-${process.pid}-${randomUUID().slice(0, 8)}`
}
