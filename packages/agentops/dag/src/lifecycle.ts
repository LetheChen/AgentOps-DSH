/** Source-owned terminality and reconciliation for DAG execution attempts. @module @agentops/dsh-dag/lifecycle */

import type {
  BeginAttemptOptions,
  RunAttemptRecord,
  RunAttemptStatus,
  RunAttribution,
  SettleRunNodeAttemptInput,
  StartRunNodeAttemptInput,
} from './run-store.ts'
import { SqliteRunStore } from './run-store.ts'
import type { RunState } from './types.ts'

/** One owner for attempt beginning, settlement, degradation, and stale reconciliation. */
export class RunLifecycleService {
  constructor(
    private readonly store: SqliteRunStore,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  /**
   * Begin the first attempt of a new logical run.
   * @param runId - logical run identity.
   * @param workflowId - owning workflow definition id.
   * @param inputs - resolved run inputs.
   * @param attribution - Agent and session the run belongs to.
   * @param options - parent/root lineage and definition facts.
   * @returns the created immutable attempt.
   */
  beginRun(
    runId: string,
    workflowId: string,
    inputs: Readonly<Record<string, unknown>>,
    attribution: RunAttribution,
    options: BeginAttemptOptions = {},
  ): RunAttemptRecord {
    return this.store.beginRun(runId, workflowId, this.now(), inputs, attribution, options)
  }

  /**
   * Begin a successor attempt of an existing logical run.
   * @param runId - existing logical run identity.
   * @param workflowId - owning workflow definition id.
   * @param inputs - resolved run inputs.
   * @param attribution - Agent and session for this attempt.
   * @param options - parent/root lineage and definition facts.
   * @returns the created immutable attempt.
   */
  beginAttempt(
    runId: string,
    workflowId: string,
    inputs: Readonly<Record<string, unknown>>,
    attribution: RunAttribution,
    options: BeginAttemptOptions = {},
  ): RunAttemptRecord {
    return this.store.beginAttempt(runId, workflowId, this.now(), inputs, attribution, options)
  }

  /**
   * Start one node activation under its immutable attempt.
   * @param input - attempt, node identity, and wall-clock start.
   * @returns the node attempt identity.
   */
  startNode(input: StartRunNodeAttemptInput): string {
    return this.store.startNodeAttempt(input).nodeAttemptId
  }

  /**
   * Settle one node activation from durable child evidence.
   * @param input - terminal node evidence.
   */
  settleNode(input: SettleRunNodeAttemptInput): void {
    this.store.settleNodeAttempt(input)
  }

  /**
   * Settle the run from authoritative workflow status, not `turn/end`.
   * @param state - settled or in-progress run state.
   * @param workflowId - definition identity (may differ from the run id).
   * @param attribution - Agent and session the run belongs to.
   * @param attemptId - immutable attempt receiving this snapshot.
   * @param attemptStatus - source-owned settlement status override, used when durable node evidence is incomplete.
   */
  settle(
    state: RunState,
    workflowId: string,
    attribution: RunAttribution,
    attemptId: string,
    attemptStatus?: RunAttemptStatus,
  ): void {
    this.store.save(state, workflowId, attribution, attemptId, attemptStatus)
  }

  /**
   * Degrade an attempt whose evidence cannot be trusted.
   * @param attemptId - attempt to degrade.
   * @param reason - durable reason for the degraded status.
   * @param finishedAt - terminal timestamp.
   */
  degrade(attemptId: string, reason: string, finishedAt = this.now()): void {
    this.store.degradeAttempt(attemptId, reason, finishedAt)
  }

  /**
   * Reconcile attempts that remained active beyond the deployment threshold.
   * @param maxAgeMs - maximum active duration before becoming `unknown`.
   * @returns reconciled attempt ids.
   */
  reconcileStale(maxAgeMs: number): string[] {
    if (!Number.isSafeInteger(maxAgeMs) || maxAgeMs < 1) throw new Error('maxAgeMs must be a positive integer')
    const finishedAt = this.now()
    const staleBefore = new Date(Date.parse(finishedAt) - maxAgeMs).toISOString()
    return this.store.reconcileRunningAttempts(staleBefore, finishedAt)
  }
}
