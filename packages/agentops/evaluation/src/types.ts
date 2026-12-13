/** Public contracts for conditional AgentOps execution evaluation. @module @agentops/dsh-evaluation/types */

/** JSON-safe facts used to select a conditional reference variant. */
export type EvaluationPreconditions = Readonly<Record<string, string | number | boolean | null>>

/** One expected business action in a reference variant. */
export interface EvaluationStepDefinition {
  /** Stable action identity; DAG node ids are the first supported producer. */
  readonly actionId: string
  /** Optional display label. */
  readonly label?: string
  /** Whether a missing action blocks step compliance. Defaults to true. */
  readonly required?: boolean
  /** Expected elapsed time for this action. Omit when no time score is available. */
  readonly baselineMs?: number
  /** Whether a missing step is a safety/authorization/audit hard gate. */
  readonly hardGate?: boolean
  /** Relative scoring weight for this step. */
  readonly weight?: number
}

/** One conditionally selected reference path. */
export interface EvaluationVariantDefinition {
  readonly id: string
  /** Exact precondition facts required for this variant. Empty means unconditional candidate. */
  readonly when?: EvaluationPreconditions
  /** Safe fallback variant when no conditioned variant matches. At most one variant may be default. */
  readonly default?: boolean
  readonly steps: readonly EvaluationStepDefinition[]
  /** Optional duration factor applied to this path (for example a warm path). */
  readonly timeFactor?: number
}

/** One scoring dimension declared by a standard. */
export interface EvaluationDimensionDefinition {
  readonly id: 'outcome' | 'stepCompliance' | 'evidence' | 'redundancy' | 'timeEfficiency'
  readonly label?: string
  readonly weight: number
  readonly maxPoints?: number
}

/** Human-readable rubric rule attached to one standard. */
export interface EvaluationRubricRule {
  readonly id: string
  readonly label: string
  readonly dimension: EvaluationDimensionDefinition['id']
  readonly points: number
  readonly condition: string
  /** Whether a matching rule awards or deducts points. Defaults to award. */
  readonly effect?: 'award' | 'deduct'
  readonly explanation?: string
}

/** A task-family evaluation standard authored in YAML. */
export interface EvaluationStandardDefinition {
  readonly id: string
  readonly version: number
  readonly taskFamily: string
  readonly agentId?: string
  readonly name?: string
  readonly description?: string
  /** Agent ids this standard can evaluate. */
  readonly appliesToAgents?: readonly string[]
  /** Workflow ids this standard can evaluate. */
  readonly appliesToWorkflows?: readonly string[]
  /** Task labels or operation names that identify this standard for Skill invocations. */
  readonly skillKeywords?: readonly string[]
  /** Declarative mapping from existing tool events to standard actions. */
  readonly skillEvidence?: SkillEvidencePolicy
  /** Human-readable operation/manual this standard governs. */
  readonly manual?: {
    readonly documentId: string
    readonly version?: number
  }
  /** Rubric and points. */
  readonly scoring?: {
    readonly totalPoints: number
    readonly dimensions: readonly EvaluationDimensionDefinition[]
    readonly rules?: readonly EvaluationRubricRule[]
    readonly minimum: number
    readonly target: number
    readonly excellent: number
    /** Maximum overall score for non-verified outcomes. */
    readonly caps?: {
      readonly partial?: number
      readonly failed?: number
      readonly hardGateFailure?: number
    }
    readonly calibration?: {
      readonly minimumValidRuns: number
      readonly windowDays: number
    }
  }
  readonly variants: readonly EvaluationVariantDefinition[]
}

/** Severity of one evaluation finding. */
export type EvaluationFindingSeverity = 'info' | 'warning' | 'error'

/** One evidence-backed evaluation finding. */
export interface EvaluationFinding {
  readonly id: string
  readonly code: string
  readonly severity: EvaluationFindingSeverity
  readonly message: string
  readonly actionId?: string
  readonly evidence: Readonly<Record<string, string | number | boolean | null>>
}

/** Result state: a score is present only for `scored`. */
export type EvaluationStatus = 'scored' | 'insufficient_evidence' | 'blocked_dependency'

/** Whether the business result itself was verified. */
export type EvaluationResultStatus = 'verified' | 'partial' | 'failed' | 'unverified'

/** Whether the observed process conformed to the selected standard. */
export type EvaluationProcessStatus = 'conformed' | 'deviated' | 'alternative_path' | 'insufficient_evidence'

/** Whether the standard is considered valid after this run. */
export type EvaluationStandardStatus = 'valid' | 'disputed' | 'needs_revision'

/** Why a deviation or failure occurred. */
export type EvaluationFailureAttribution =
  | 'agent_deviation'
  | 'standard_defect'
  | 'manual_defect'
  | 'environment_variance'
  | 'evidence_gap'
  | 'dependency_failure'
  | 'unknown'

/** Dimension scores. `null` means the evidence did not permit a comparable score. */
export interface EvaluationScores {
  readonly completion: number | null
  readonly stepCompliance: number | null
  readonly evidence: number | null
  readonly timeEfficiency: number | null
  readonly redundancy: number | null
  readonly stability: number | null
  readonly overall: number | null
}

/** Complete durable evaluation record. */
export interface EvaluationRecord {
  readonly evaluationId: string
  readonly runId: string
  readonly attemptId: string
  /** Skill invocation that produced this result, when evaluation used Session evidence. */
  readonly invocationId?: string
  readonly workflowId: string
  readonly agentId?: string
  readonly standardId: string
  readonly standardVersion: number
  readonly taskFamily: string
  readonly variantId?: string
  readonly status: EvaluationStatus
  readonly resultStatus: EvaluationResultStatus
  readonly processStatus: EvaluationProcessStatus
  readonly standardStatus: EvaluationStandardStatus
  readonly failureAttribution: EvaluationFailureAttribution
  readonly scores: EvaluationScores
  readonly evidenceDigest?: string
  readonly evaluatedAt: string
  readonly findings: readonly EvaluationFinding[]
  readonly matchedActions: readonly string[]
  readonly missingActions: readonly string[]
  readonly redundantActions: readonly string[]
}

/** Durable execution mode represented by one Agent invocation. */
export type AgentInvocationMode = 'skill' | 'workflow'

/** Terminal outcome reported by the subagent lifecycle for one invocation. */
export type AgentInvocationStopReason = 'completed' | 'aborted' | 'refusal' | 'error' | 'max-tokens'

/**
 * One immutable Manager-to-subagent execution. A skill invocation is the
 * evaluation subject itself; a workflow invocation may also reference a DAG
 * attempt, which then supplies the finer-grained evidence.
 */
export interface AgentInvocationRecord {
  readonly invocationId: string
  readonly runId: string
  readonly childSessionId: string
  readonly parentSessionId?: string
  readonly agentId?: string
  readonly label?: string
  readonly mode: AgentInvocationMode
  readonly stopReason: AgentInvocationStopReason
  readonly startedAt: string
  readonly finishedAt: string
  readonly evidenceDigest?: string
  readonly lastAssistantMessage?: string
}
/** Request accepted by the evaluation API. */
export interface EvaluateRunRequest {
  /** Immutable execution attempt. Preferred over the legacy run-only selector. */
  readonly attemptId?: string
  /** Logical run used to select its latest attempt when `attemptId` is omitted. */
  readonly runId?: string
  readonly standardId: string
  /** Exact pinned standard version; omitted selects the newest version. */
  readonly standardVersion?: number
}

/** One bounded action observed in a Skill child Session. */
export interface SkillInvocationAction {
  readonly toolCallId: string
  readonly actionId: string
  readonly startedAt: string
  readonly finishedAt: string
  readonly durationMs?: number
  readonly status: 'completed' | 'failed' | 'skipped'
  readonly evidenceComplete: boolean
  readonly toolName: string
  readonly error?: string
}

/** Immutable normalized evidence extracted from one Skill child Session. */
export interface SkillInvocationEvidence {
  readonly invocationId: string
  readonly runId: string
  readonly childSessionId: string
  readonly agentId?: string
  readonly label?: string
  readonly startedAt: string
  readonly finishedAt: string
  readonly actions: readonly SkillInvocationAction[]
  readonly evidenceDigest: string
  readonly childSessionThroughSeq: number
  readonly unresolvedToolNames: readonly string[]
  /** A missing or failed execution dependency, excluded from business-quality scoring. */
  readonly dependencyFailure?: string
}

/** One mapping rule, optionally narrowed by an argument substring. */
export interface SkillActionMappingRule {
  readonly toolName: string
  readonly actionId: string
  readonly argumentContains?: string
  readonly resultContains?: string
  readonly contextContains?: string
}

/** Declarative rules for recognizing Skill actions from existing tool events. */
export interface SkillEvidencePolicy {
  readonly version: number
  /** Tool names that are observability plumbing rather than business actions. */
  readonly ignoredToolNames?: readonly string[]
  /** Ordered mappings; the first matching rule wins. */
  readonly mappings: readonly SkillActionMappingRule[]
}

/** One recent run attempt displayed as an evaluation candidate. */
export interface EvaluationCandidate {
  readonly runId: string
  readonly attemptId?: string
  readonly workflowId: string
  readonly agentId?: string
  readonly status: string
  readonly startedAt: string
  readonly finishedAt?: string
}

/** Dashboard aggregate plus recent candidates. */
export interface EvaluationOverview {
  readonly standards: number
  readonly evaluations: number
  readonly scored: number
  readonly insufficient: number
  readonly blocked: number
  readonly averageScore: number | null
  readonly recent: readonly EvaluationCandidate[]
}

/** Proposal for updating an existing knowledge document from one evaluation. */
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

/** Idempotent result of publishing a reviewed revision to a knowledge document. */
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

/** Standard catalogue entry returned to the client. */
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

/** Full read-only standard preview returned by the API. */
export interface EvaluationStandardPreview extends EvaluationStandardSummary {
  readonly standard: EvaluationStandardDefinition
}

/** A version-pinned mapping from an Agent or workflow to one standard. */
export interface EvaluationBinding {
  readonly bindingId: string
  readonly subjectKind: 'agent' | 'workflow'
  readonly subjectId: string
  /** Operation/task-family scope for Agent 1:N bindings. */
  readonly scopeKey?: string
  readonly standardId: string
  readonly standardVersion: number
  readonly enabled: boolean
  readonly createdAt: string
  readonly updatedAt: string
}

/** Source delivery or evaluation work visible in the evaluation audit page. */
export type EvaluationJobStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'insufficient'
  | 'blocked'
  | 'failed'
  | 'dead'

/** One idempotent evaluation job created from a source execution outbox row. */
export interface EvaluationJob {
  readonly jobId: string
  readonly sourceOutboxId?: string
  readonly sourceAttemptId: string
  readonly runId: string
  readonly invocationId?: string
  readonly standardId?: string
  readonly standardVersion?: number
  readonly status: EvaluationJobStatus
  readonly evaluationId?: string
  readonly attempts: number
  readonly error?: string
  readonly createdAt: string
  readonly updatedAt: string
}

/** Relay operator input for a new version-pinned binding. */
export interface CreateEvaluationBindingInput {
  readonly subjectKind: 'agent' | 'workflow'
  readonly subjectId: string
  /** Operation/task-family scope required for Agent 1:N bindings. */
  readonly scopeKey?: string
  readonly standardId: string
  readonly standardVersion: number
  readonly enabled?: boolean
}
