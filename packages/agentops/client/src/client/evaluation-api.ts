/** Browser requests for the AgentOps evaluation panel. @module @agentops/dsh-client/evaluation-api */

/** One row in the evaluation overview. */
export interface EvaluationOverview {
  readonly standards: number
  readonly evaluations: number
  readonly scored: number
  readonly insufficient: number
  readonly blocked: number
  readonly averageScore: number | null
  readonly recent: readonly EvaluationCandidate[]
}

/** One recent DAG run candidate. */
export interface EvaluationCandidate {
  readonly runId: string
  readonly attemptId?: string
  readonly workflowId: string
  readonly agentId?: string
  readonly status: string
  readonly startedAt: string
  readonly finishedAt?: string
}

/** One evaluation-standard summary. */
export interface EvaluationStandardSummary {
  readonly id: string
  readonly version: number
  readonly taskFamily: string
  readonly name?: string
  readonly agentId?: string
  readonly appliesToAgents?: readonly string[]
  readonly appliesToWorkflows?: readonly string[]
  readonly description?: string
  readonly manualDocumentId?: string
  readonly variantCount: number
  readonly totalPoints?: number
  readonly thresholds?: { readonly minimum: number; readonly target: number; readonly excellent: number }
}

/** One step in a conditional standard path. */
export interface EvaluationStandardStep {
  readonly actionId: string
  readonly label?: string
  readonly required?: boolean
  readonly baselineMs?: number
  readonly hardGate?: boolean
  readonly weight?: number
}

/** One conditional path in an evaluation standard. */
export interface EvaluationStandardVariant {
  readonly id: string
  readonly when?: Readonly<Record<string, string | number | boolean | null>>
  readonly default?: boolean
  readonly steps: readonly EvaluationStandardStep[]
  readonly timeFactor?: number
}

/** One weighted scoring dimension. */
export interface EvaluationStandardDimension {
  readonly id: 'outcome' | 'stepCompliance' | 'evidence' | 'redundancy' | 'timeEfficiency'
  readonly label?: string
  readonly weight: number
  readonly maxPoints?: number
}

/** One machine-evaluated rubric rule. */
export interface EvaluationStandardRule {
  readonly id: string
  readonly label: string
  readonly dimension: EvaluationStandardDimension['id']
  readonly points: number
  readonly condition: string
  readonly effect?: 'award' | 'deduct'
  readonly explanation?: string
}

/** Full read-only evaluation standard returned for preview. */
export interface EvaluationStandardDefinition {
  readonly id: string
  readonly version: number
  readonly taskFamily: string
  readonly name?: string
  readonly description?: string
  readonly appliesToAgents?: readonly string[]
  readonly appliesToWorkflows?: readonly string[]
  readonly manual?: { readonly documentId: string; readonly version?: number }
  readonly scoring?: {
    readonly totalPoints: number
    readonly dimensions: readonly EvaluationStandardDimension[]
    readonly rules?: readonly EvaluationStandardRule[]
    readonly minimum: number
    readonly target: number
    readonly excellent: number
    readonly caps?: {
      readonly partial?: number
      readonly failed?: number
      readonly hardGateFailure?: number
    }
    readonly calibration?: { readonly minimumValidRuns: number; readonly windowDays: number }
  }
  readonly variants: readonly EvaluationStandardVariant[]
}

/** Catalogue metadata plus the full standard document. */
export interface EvaluationStandardPreview extends EvaluationStandardSummary {
  readonly standard: EvaluationStandardDefinition
}
/** One stored evaluation row. */
export interface EvaluationRecord {
  readonly evaluationId: string
  readonly runId: string
  readonly attemptId: string
  readonly workflowId: string
  readonly agentId?: string
  readonly standardId: string
  readonly standardVersion: number
  readonly taskFamily: string
  readonly variantId?: string
  readonly status: 'scored' | 'insufficient_evidence' | 'blocked_dependency'
  readonly resultStatus: 'verified' | 'partial' | 'failed' | 'unverified'
  readonly processStatus: 'conformed' | 'deviated' | 'alternative_path' | 'insufficient_evidence'
  readonly standardStatus: 'valid' | 'disputed' | 'needs_revision'
  readonly failureAttribution:
    | 'agent_deviation'
    | 'standard_defect'
    | 'manual_defect'
    | 'environment_variance'
    | 'evidence_gap'
    | 'dependency_failure'
    | 'unknown'
  readonly scores: {
    readonly completion: number | null
    readonly stepCompliance: number | null
    readonly evidence: number | null
    readonly timeEfficiency: number | null
    readonly redundancy: number | null
    readonly stability: number | null
    readonly overall: number | null
  }
  readonly evaluatedAt: string
  readonly matchedActions: readonly string[]
  readonly missingActions: readonly string[]
  readonly redundantActions: readonly string[]
  readonly findings: readonly {
    readonly id: string
    readonly code: string
    readonly severity: string
    readonly message: string
  }[]
}
/** One version-pinned evaluation binding. */
export interface EvaluationBinding {
  readonly bindingId: string
  readonly subjectKind: 'agent' | 'workflow'
  readonly subjectId: string
  readonly scopeKey?: string
  readonly standardId: string
  readonly standardVersion: number
  readonly enabled: boolean
  readonly createdAt: string
  readonly updatedAt: string
}

/** One source or evaluation job. */
export interface EvaluationJob {
  readonly jobId: string
  readonly sourceOutboxId?: string
  readonly sourceAttemptId: string
  readonly runId: string
  readonly standardId?: string
  readonly status: string
  readonly evaluationId?: string
  readonly attempts: number
  readonly error?: string
  readonly createdAt: string
  readonly updatedAt: string
}

/** One knowledge revision proposal. */
export interface KnowledgeRevisionProposal {
  readonly proposalId: string
  readonly evaluationId: string
  readonly title: string
  readonly status: 'draft' | 'approved' | 'rejected'
  readonly content: string
  readonly targetDocumentId?: string
  readonly expectedDocumentVersion?: number
  readonly createdAt: string
  readonly updatedAt: string
}

/** Idempotent knowledge publication receipt. */
export interface KnowledgePublicationReceipt {
  readonly receiptId: string
  readonly proposalId: string
  readonly evaluationId: string
  readonly documentId: string
  readonly expectedVersion: number
  readonly publishedVersion: number
  readonly pageRevision: number
  readonly contentHash: string
  readonly publishedAt: string
}

/** A non-success HTTP response from an evaluation route. */
export class EvaluationRequestError extends Error {
  /**
   * @param status - HTTP status returned by the host.
   * @param message - localized-safe server detail, when the route supplied one.
   */
  public constructor(
    public readonly status: number,
    message?: string,
  ) {
    super(message ?? `evaluation request failed with HTTP ${status}`)
    this.name = 'EvaluationRequestError'
  }
}

/** A successful HTTP response whose body is not valid JSON. */
export class EvaluationResponseError extends Error {
  /**
   * @param cause - JSON parser error, when available.
   */
  public constructor(cause?: unknown) {
    super('evaluation response has an invalid format', { cause })
    this.name = 'EvaluationResponseError'
  }
}

/**
 * Load overview and recent candidates.
 *
 * @param signal - Abort signal that cancels the in-flight request.
 * @returns Overview counters and the most recent run candidates.
 */
export async function loadEvaluationOverview(signal?: AbortSignal): Promise<EvaluationOverview> {
  return request<EvaluationOverview>('/api/agentops/evaluation/overview', withSignal({}, signal))
}

/**
 * Load the evaluation-standard catalogue.
 *
 * @param signal - Abort signal that cancels the in-flight request.
 * @returns Summaries of every registered evaluation standard.
 */
export async function loadEvaluationStandards(signal?: AbortSignal): Promise<EvaluationStandardSummary[]> {
  const value = await request<{ standards: EvaluationStandardSummary[] }>('/api/agentops/evaluation/standards', withSignal({}, signal))
  return value.standards
}

/**
 * Load one pinned standard with its full preview content.
 *
 * @param standardId - Identity of the evaluation standard to load.
 * @param standardVersion - Version of the standard to pin, or the latest version when omitted.
 * @param signal - Abort signal that cancels the in-flight request.
 * @returns Catalogue metadata together with the full standard document.
 */
export async function loadEvaluationStandardPreview(
  standardId: string,
  standardVersion?: number,
  signal?: AbortSignal,
): Promise<EvaluationStandardPreview> {
  const params = new URLSearchParams({ id: standardId })
  if (standardVersion !== undefined) params.set('version', String(standardVersion))
  const value = await request<{ standard: EvaluationStandardPreview }>(
    `/api/agentops/evaluation/standard?${params.toString()}`,
    withSignal({}, signal),
  )
  return value.standard
}
/**
 * Load stored evaluation records.
 *
 * @param signal - Abort signal that cancels the in-flight request.
 * @returns Every stored evaluation record.
 */
export async function loadEvaluations(signal?: AbortSignal): Promise<EvaluationRecord[]> {
  const value = await request<{ evaluations: EvaluationRecord[] }>('/api/agentops/evaluation/evaluations', withSignal({}, signal))
  return value.evaluations
}

/**
 * Load version-pinned Agent and workflow bindings.
 *
 * @param signal - Abort signal that cancels the in-flight request.
 * @returns Every binding that pins a subject to a standard version.
 */
export async function loadEvaluationBindings(signal?: AbortSignal): Promise<EvaluationBinding[]> {
  const value = await request<{ bindings: EvaluationBinding[] }>('/api/agentops/evaluation/bindings', withSignal({}, signal))
  return value.bindings
}

/**
 * Create or replace one version-pinned binding.
 *
 * @param input - Binding fields to store; identity and timestamps are assigned by the host.
 * @param signal - Abort signal that cancels the in-flight request.
 * @returns The stored binding with its assigned identity and timestamps.
 */
export async function saveEvaluationBinding(
  input: Omit<EvaluationBinding, 'bindingId' | 'createdAt' | 'updatedAt'>,
  signal?: AbortSignal,
): Promise<EvaluationBinding> {
  const value = await request<{ binding: EvaluationBinding }>('/api/agentops/evaluation/bindings', withSignal({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  }, signal))
  return value.binding
}

/**
 * Load evaluation jobs.
 *
 * @param signal - Abort signal that cancels the in-flight request.
 * @returns Every queued or finished evaluation job.
 */
export async function loadEvaluationJobs(signal?: AbortSignal): Promise<EvaluationJob[]> {
  const value = await request<{ jobs: EvaluationJob[] }>('/api/agentops/evaluation/jobs', withSignal({}, signal))
  return value.jobs
}

/**
 * Load reviewed and draft knowledge revision proposals.
 *
 * @param signal - Abort signal that cancels the in-flight request.
 * @returns Every knowledge revision proposal with its review status.
 */
export async function loadEvaluationProposals(signal?: AbortSignal): Promise<KnowledgeRevisionProposal[]> {
  const value = await request<{ proposals: KnowledgeRevisionProposal[] }>('/api/agentops/evaluation/proposals', withSignal({}, signal))
  return value.proposals
}

/**
 * Evaluate one immutable attempt against the selected standard.
 *
 * @param attemptId - Identity of the immutable attempt to evaluate.
 * @param standardId - Identity of the evaluation standard to score against.
 * @param standardVersion - Version of the standard to pin, or the latest version when omitted.
 * @param signal - Abort signal that cancels the in-flight request.
 * @returns The stored evaluation record produced by the host.
 */
export async function evaluateAttempt(
  attemptId: string,
  standardId: string,
  standardVersion?: number,
  signal?: AbortSignal,
): Promise<EvaluationRecord> {
  const value = await request<{ evaluation: EvaluationRecord }>('/api/agentops/evaluation/evaluate', withSignal({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ attemptId, standardId, ...(standardVersion === undefined ? {} : { standardVersion }) }),
  }, signal))
  return value.evaluation
}

/**
 * Trigger one compensating source-outbox scan.
 *
 * @param signal - Abort signal that cancels the in-flight request.
 */
export async function relayEvaluationQueue(signal?: AbortSignal): Promise<void> {
  await request('/api/agentops/evaluation/relay', withSignal({ method: 'POST' }, signal))
}

/**
 * Create a knowledge revision draft from one evaluation.
 *
 * @param evaluationId - Identity of the evaluation the revision is derived from.
 * @param title - Human-readable title of the revision proposal.
 * @param targetDocumentId - Knowledge document the revision targets, when a specific one is chosen.
 * @param expectedDocumentVersion - Document version the revision was authored against, for optimistic concurrency.
 * @param signal - Abort signal that cancels the in-flight request.
 * @returns The created draft revision proposal.
 */
export async function createEvaluationProposal(
  evaluationId: string,
  title: string,
  targetDocumentId?: string,
  expectedDocumentVersion?: number,
  signal?: AbortSignal,
): Promise<KnowledgeRevisionProposal> {
  const value = await request<{ proposal: KnowledgeRevisionProposal }>('/api/agentops/evaluation/proposal', withSignal({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      evaluationId,
      title,
      ...(targetDocumentId === undefined ? {} : { targetDocumentId }),
      ...(expectedDocumentVersion === undefined ? {} : { expectedDocumentVersion }),
    }),
  }, signal))
  return value.proposal
}

/**
 * Approve or reject a draft revision proposal.
 *
 * @param proposalId - Identity of the revision proposal under review.
 * @param decision - Review outcome to record.
 * @param signal - Abort signal that cancels the in-flight request.
 * @returns The proposal with its updated review status.
 */
export async function reviewEvaluationProposal(
  proposalId: string,
  decision: 'approved' | 'rejected',
  signal?: AbortSignal,
): Promise<KnowledgeRevisionProposal> {
  const value = await request<{ proposal: KnowledgeRevisionProposal }>('/api/agentops/evaluation/proposal-review', withSignal({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ proposalId, decision }),
  }, signal))
  return value.proposal
}

/**
 * Record an idempotent publication receipt for an approved proposal.
 *
 * @param input - Proposal identity and the published content, when it differs from the proposal body.
 * @param signal - Abort signal that cancels the in-flight request.
 * @returns The stored publication receipt.
 */
export async function recordEvaluationPublication(
  input: { readonly proposalId: string; readonly content?: string },
  signal?: AbortSignal,
): Promise<KnowledgePublicationReceipt> {
  const value = await request<{ receipt: KnowledgePublicationReceipt }>('/api/agentops/evaluation/proposal-publication', withSignal({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  }, signal))
  return value.receipt
}

async function request<T = unknown>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, init)
  const text = await response.text()
  let value: unknown
  if (text.trim() !== '') {
    try {
      value = JSON.parse(text)
    } catch (reason) {
      if (response.ok) throw new EvaluationResponseError(reason)
      throw new EvaluationRequestError(response.status)
    }
  }
  if (!response.ok) {
    const message = isRecord(value) && isRecord(value.error) && typeof value.error.message === 'string'
      ? value.error.message
      : undefined
    throw new EvaluationRequestError(response.status, message)
  }
  if (text.trim() === '') throw new EvaluationResponseError()
  return value as T
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function withSignal(init: RequestInit, signal: AbortSignal | undefined): RequestInit {
  return signal === undefined ? init : { ...init, signal }
}
