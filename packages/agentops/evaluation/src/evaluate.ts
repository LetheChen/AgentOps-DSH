/** Deterministic conditional-path evaluation over immutable DAG evidence. @module @agentops/dsh-evaluation/evaluate */

import { randomUUID } from 'node:crypto'

import type {
  RunAttemptEvidenceSnapshot,
  RunAttemptRecord,
  RunNodeAttemptRecord,
  RunTrustedEvidenceClaim,
} from '@agentops/dsh-dag'

import { findDependencyFailure } from './dependency-failure.ts'
import { EvaluationStandardError, selectVariant } from './standards.js'
import type {
  EvaluationDimensionDefinition,
  EvaluationFailureAttribution,
  EvaluationFinding,
  EvaluationPreconditions,
  EvaluationProcessStatus,
  EvaluationRecord,
  EvaluationResultStatus,
  EvaluationScores,
  EvaluationStandardDefinition,
  EvaluationStandardStatus,
  AgentInvocationRecord,
  SkillInvocationEvidence,
} from './types.js'

interface ObservedAction {
  readonly nodeAttemptId: string
  readonly actionId: string
  readonly attemptNo: number
  readonly status: RunNodeAttemptRecord['status']
  readonly durationMs?: number
  readonly evidenceComplete: boolean
  readonly error?: string
}

interface DimensionResult {
  readonly scores: EvaluationScores
  readonly appliedRules: EvaluationFinding[]
  readonly invalidRules: EvaluationFinding[]
}

/** Matches actions that change durable business state. */
const STATE_CHANGING_PATTERN = new RegExp(
  '(create|update|delete|reset|disable|enable|submit|approve|write|change'
  + '|创建|更新|删除|重置|停用|启用|提交|审批)',
  'i',
)

const DEFAULT_DIMENSIONS: readonly EvaluationDimensionDefinition[] = [
  { id: 'outcome', weight: 40 },
  { id: 'stepCompliance', weight: 25 },
  { id: 'evidence', weight: 15 },
  { id: 'redundancy', weight: 10 },
  { id: 'timeEfficiency', weight: 10 },
]

/**
 * Score one settled execution attempt against a pinned conditional standard.
 * @param standard - version-pinned standard used for scoring.
 * @param evidence - immutable DAG evidence snapshot of the attempt.
 * @param now - evaluation timestamp.
 * @returns the scored record, or an explicit evidence or dependency block.
 */
export function evaluateRun(
  standard: EvaluationStandardDefinition,
  evidence: RunAttemptEvidenceSnapshot,
  now = new Date().toISOString(),
): EvaluationRecord {
  const { attempt } = evidence
  const agentId = attempt.agentId ?? standard.agentId
  const base = {
    evaluationId: `eval_${randomUUID()}`,
    runId: attempt.runId,
    attemptId: attempt.attemptId,
    workflowId: attempt.workflowId,
    ...(agentId === undefined ? {} : { agentId }),
    standardId: standard.id,
    standardVersion: standard.version,
    taskFamily: standard.taskFamily,
    ...(attempt.evidenceDigest === undefined ? {} : { evidenceDigest: attempt.evidenceDigest }),
    evaluatedAt: now,
  }

  if (attempt.status === 'running') {
    return unscored(base, 'insufficient_evidence', 'unverified', 'insufficient_evidence', 'valid', 'evidence_gap', [
      finding('run_running', 'error', '运行仍在执行，不能形成终态评分'),
    ])
  }

  const dependencyFailure = dependencyFailureOf(evidence)
  if (dependencyFailure !== undefined) {
    return unscored(base, 'blocked_dependency', 'failed', 'insufficient_evidence', 'valid', 'dependency_failure', [
      finding('dependency_failure', 'error', dependencyFailure, undefined, {
        attemptStatus: attempt.status,
      }),
    ])
  }

  if (attempt.status === 'unknown' || attempt.status === 'history_degraded' || attempt.status === 'legacy_not_evaluable') {
    return unscored(base, 'insufficient_evidence', 'unverified', 'insufficient_evidence', 'valid', 'evidence_gap', [
      finding(
        'attempt_not_evaluable',
        'error',
        `执行尝试 ${attempt.attemptId} 的证据状态为 ${attempt.status}，不能评分`,
        undefined,
        { attemptStatus: attempt.status },
      ),
    ])
  }

  const claimResult = activePreconditions(attempt.trustedClaims, now)
  if (claimResult.error !== undefined) {
    return unscored(base, 'insufficient_evidence', 'unverified', 'insufficient_evidence', 'disputed', 'evidence_gap', [
      finding('claim_conflict', 'error', claimResult.error),
    ])
  }

  let variant
  try {
    variant = selectVariant(standard, claimResult.preconditions)
  } catch (error) {
    if (error instanceof EvaluationStandardError) {
      return unscored(base, 'insufficient_evidence', 'unverified', 'insufficient_evidence', 'needs_revision', 'standard_defect', [
        finding(error.code, 'error', error.message),
      ])
    }
    throw error
  }

  const actions = observedActions(evidence.nodeAttempts)
  const used = new Set<number>()
  const matchedActions: string[] = []
  const missingActions: string[] = []
  const missingHardGates: string[] = []
  const redundantActions: string[] = []
  const findings: EvaluationFinding[] = [...claimResult.findings]
  const criticalEvidenceGaps: string[] = []
  const timingEvidenceGaps: string[] = []
  const timeScores: { score: number; weight: number }[] = []
  let requiredWeight = 0
  let matchedRequiredWeight = 0
  let hardGateFailed = false
  let failedActionCount = 0

  for (const step of variant.steps) {
    const required = step.required !== false
    const stepWeight = step.weight ?? 1
    if (required) requiredWeight += stepWeight
    const index = actions.findIndex((action, candidate) =>
      !used.has(candidate) && action.actionId === step.actionId)
    if (index < 0) {
      const snapshot = evidence.nodes.find(node => node.nodeId === step.actionId)
      if (snapshot?.status === 'completed' || snapshot?.status === 'failed') {
        criticalEvidenceGaps.push(step.actionId)
      } else if (required) {
        missingActions.push(step.actionId)
        if (step.hardGate === true) {
          hardGateFailed = true
          missingHardGates.push(step.actionId)
        }
      }
      continue
    }

    used.add(index)
    matchedActions.push(step.actionId)
    if (required) matchedRequiredWeight += stepWeight
    const action = actions[index]
    if (action === undefined) continue
    if (!action.evidenceComplete) {
      criticalEvidenceGaps.push(step.actionId)
      continue
    }
    if (action.status !== 'completed') {
      if (required) matchedRequiredWeight -= stepWeight
      if (action.status === 'failed') {
        failedActionCount += 1
        findings.push(finding('failed_action', 'error', `动作 ${step.actionId} 执行失败`, step.actionId, {
          status: action.status,
          ...(action.error === undefined ? {} : { error: action.error }),
        }))
        if (step.hardGate === true) {
          hardGateFailed = true
          missingHardGates.push(step.actionId)
        }
      }
      continue
    }
    if (step.baselineMs === undefined) continue
    if (action.durationMs === undefined) {
      timingEvidenceGaps.push(step.actionId)
      continue
    }
    const baseline = step.baselineMs * (variant.timeFactor ?? 1)
    const ratio = action.durationMs <= baseline
      ? 100
      : clamp((baseline / action.durationMs) * 100)
    timeScores.push({ score: ratio, weight: stepWeight })
    if (ratio < 80) {
      findings.push(finding('slow_action', 'warning', `动作 ${step.actionId} 超出参考耗时`, step.actionId, {
        durationMs: action.durationMs,
        baselineMs: baseline,
        ratio,
      }))
    }
  }

  if (criticalEvidenceGaps.length > 0) {
    for (const actionId of criticalEvidenceGaps) {
      findings.push(finding(
        'evidence_gap',
        'error',
        `动作 ${actionId} 缺少可追溯的持久子 Session、阶段证据或输出摘要`,
        actionId,
      ))
    }
    return unscored(base, 'insufficient_evidence', 'unverified', 'insufficient_evidence', 'valid', 'evidence_gap', findings)
  }

  for (const actionId of missingActions) {
    findings.push(finding(
      missingHardGates.includes(actionId) ? 'missing_hard_gate' : 'missing_required_action',
      'error',
      missingHardGates.includes(actionId) ? `缺少安全或授权硬门槛动作 ${actionId}` : `缺少必需动作 ${actionId}`,
      actionId,
    ))
  }

  const expected = new Set(variant.steps.map(step => step.actionId))
  for (let index = 0; index < actions.length; index += 1) {
    const action = actions[index]
    if (action === undefined || action.status === 'running') continue
    if (used.has(index)) continue
    if (!action.evidenceComplete) {
      criticalEvidenceGaps.push(action.actionId)
      continue
    }
    if (action.status === 'failed') {
      failedActionCount += 1
      continue
    }
    redundantActions.push(action.actionId)
    const penalty = redundancyPenalty(action, expected.has(action.actionId))
    findings.push(finding(
      expected.has(action.actionId) ? 'duplicate_action' : 'redundant_action',
      'warning',
      expected.has(action.actionId)
        ? `动作 ${action.actionId} 被重复执行`
        : `出现评估标准之外的动作 ${action.actionId}`,
      action.actionId,
      { penalty },
    ))
  }

  if (criticalEvidenceGaps.length > 0) {
    for (const actionId of criticalEvidenceGaps) {
      findings.push(finding('evidence_gap', 'error', `动作 ${actionId} 缺少完整持久证据`, actionId))
    }
    return unscored(base, 'insufficient_evidence', 'unverified', 'insufficient_evidence', 'valid', 'evidence_gap', findings)
  }

  for (const actionId of timingEvidenceGaps) {
    findings.push(finding('timing_evidence_gap', 'warning', `动作 ${actionId} 缺少可比对的工作阶段耗时`, actionId))
  }

  const completion = hardGateFailed
    ? 0
    : attempt.status === 'completed' && missingActions.length === 0
      ? 100
      : attempt.status === 'completed' && missingActions.length > 0
        ? 60
        : 0
  const stepCompliance = requiredWeight === 0 ? 100 : clamp((matchedRequiredWeight / requiredWeight) * 100)
  const evidenceScore = timingEvidenceGaps.length === 0
    ? 100
    : clamp(100 - (timingEvidenceGaps.length / Math.max(1, matchedActions.length)) * 30)
  const timeEfficiency = timeScores.length === 0
    ? null
    : clamp(weightedAverage(timeScores))
  const redundancy = clamp(100 - redundantActions.reduce((sum, actionId) => {
    const action = actions.find(item => item.actionId === actionId)
    return sum + (action === undefined ? 15 : redundancyPenalty(action, expected.has(actionId)))
  }, 0))
  const stability = clamp(100 - failedActionCount * 25)

  const baseScores: EvaluationScores = {
    completion,
    stepCompliance,
    evidence: evidenceScore,
    timeEfficiency,
    redundancy,
    stability,
    overall: null,
  }
  const dimensionResult = scoreDimensions(standard, baseScores, {
    attemptStatus: attempt.status,
    hardGateFailed,
    missingRequired: missingActions.length,
    redundantActions: redundantActions.length,
    evidenceGaps: timingEvidenceGaps.length,
    alternativePath: redundantActions.length > 0 && missingActions.length === 0,
    failedActions: failedActionCount,
    timeEfficiency,
    stepCompliance,
  })
  findings.push(...dimensionResult.appliedRules, ...dimensionResult.invalidRules)

  const resultStatus: EvaluationResultStatus = hardGateFailed
    ? 'failed'
    : attempt.status === 'completed' && missingActions.length === 0
      ? 'verified'
      : attempt.status === 'completed'
        ? 'partial'
        : 'failed'
  const processStatus: EvaluationProcessStatus = hardGateFailed || missingActions.length > 0
    ? 'deviated'
    : redundantActions.length > 0
      ? 'alternative_path'
      : 'conformed'
  const standardStatus: EvaluationStandardStatus = dimensionResult.invalidRules.length > 0
    ? 'disputed'
    : resultStatus === 'partial' || processStatus === 'alternative_path'
      ? 'needs_revision'
      : 'valid'
  const failureAttribution: EvaluationFailureAttribution = dimensionResult.invalidRules.length > 0
    ? 'standard_defect'
    : hardGateFailed || resultStatus === 'failed'
      ? 'agent_deviation'
      : 'unknown'

  let overall = dimensionResult.scores.overall
  if (overall !== null) {
    const caps = standard.scoring?.caps
    const cap = hardGateFailed
      ? caps?.hardGateFailure
      : resultStatus === 'partial'
        ? caps?.partial
        : resultStatus === 'failed'
          ? caps?.failed
          : undefined
    if (cap !== undefined) overall = Math.min(overall, cap)
    if (overall >= (standard.scoring?.excellent ?? 95)) {
      findings.push(finding('calibration_candidate', 'info', '本次结果达到优秀阈值，进入标准校准候选；不会自动修改评估标准'))
    }
  }

  return {
    ...base,
    variantId: variant.id,
    status: 'scored',
    resultStatus,
    processStatus,
    standardStatus,
    failureAttribution,
    scores: { ...dimensionResult.scores, overall },
    findings,
    matchedActions,
    missingActions,
    redundantActions,
  }
}

/**
 * Score one Skill invocation against its bound standard using only child-Session evidence.
 * @param standard - version-pinned standard selected for this invocation.
 * @param invocation - immutable Manager-to-subagent invocation identity.
 * @param evidence - normalized tool actions extracted from the child Session.
 * @param now - evaluation timestamp.
 * @returns a scored record or an explicit evidence/dependency block.
 */
export function evaluateSkillInvocation(
  standard: EvaluationStandardDefinition,
  invocation: AgentInvocationRecord,
  evidence: SkillInvocationEvidence,
  now = new Date().toISOString(),
): EvaluationRecord {
  const base = {
    evaluationId: `eval_${randomUUID()}`,
    runId: invocation.runId,
    attemptId: invocation.invocationId,
    invocationId: invocation.invocationId,
    workflowId: standard.taskFamily,
    ...(invocation.agentId === undefined ? {} : { agentId: invocation.agentId }),
    standardId: standard.id,
    standardVersion: standard.version,
    taskFamily: standard.taskFamily,
    evidenceDigest: evidence.evidenceDigest,
    evaluatedAt: now,
  }
  if (evidence.dependencyFailure !== undefined) {
    return unscored(base, 'blocked_dependency', 'failed', 'insufficient_evidence', 'valid', 'dependency_failure', [
      finding('dependency_failure', 'error', evidence.dependencyFailure),
    ])
  }
  if (evidence.actions.length === 0) {
    return unscored(base, 'insufficient_evidence', 'unverified', 'insufficient_evidence', 'valid', 'evidence_gap', [
      finding('no_observable_actions', 'error', '子 Session 中没有可映射为评估动作的工具调用'),
    ])
  }
  const attemptStatus: RunAttemptRecord['status'] = invocation.stopReason === 'completed' ? 'completed' : 'failed'
  const nodeAttempts: RunNodeAttemptRecord[] = evidence.actions.map(action => ({
    nodeAttemptId: action.toolCallId,
    attemptId: invocation.invocationId,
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
      name: 'work',
      startedAt: action.startedAt,
      finishedAt: action.finishedAt,
      durationMs: action.durationMs,
    }],
    ...(action.error === undefined ? {} : { error: action.error }),
  }))
  const snapshot: RunAttemptEvidenceSnapshot = {
    attempt: {
      attemptId: invocation.invocationId,
      runId: invocation.runId,
      rootAttemptId: invocation.invocationId,
      subjectRole: 'business_root',
      attemptNo: 1,
      workflowId: standard.taskFamily,
      inputDigest: evidence.evidenceDigest,
      ...(invocation.parentSessionId === undefined ? {} : { parentSessionId: invocation.parentSessionId }),
      ...(invocation.agentId === undefined ? {} : { agentId: invocation.agentId }),
      status: attemptStatus,
      startedAt: invocation.startedAt,
      finishedAt: invocation.finishedAt,
      evidenceDigest: evidence.evidenceDigest,
      trustedClaims: [],
      createdAt: invocation.startedAt,
      ...(invocation.stopReason === 'completed' ? {} : { error: `subagent stopped: ${invocation.stopReason}` }),
    },
    nodes: nodeAttempts.map(action => ({
      attemptId: invocation.invocationId,
      nodeId: action.nodeId,
      status: action.status === 'completed' ? 'completed' : 'failed',
      attempts: 1,
      startedAt: action.startedAt,
      ...(action.error === undefined ? {} : { error: action.error }),
    })),
    nodeAttempts,
  }
  const record = evaluateRun(standard, snapshot, now)
  const recordWithSkillDigest: EvaluationRecord = record.status === 'scored'
    ? { ...record, evidenceDigest: evidence.evidenceDigest }
    : record
  const skillFindings = evidence.unresolvedToolNames.length > 0
    ? [finding(
      'unresolved_tool_evidence',
      'warning',
      '部分工具调用未映射到评估动作，未把它们当作缺失步骤扣分',
      undefined,
      { count: evidence.unresolvedToolNames.length, toolNames: evidence.unresolvedToolNames.join(', ') },
    )]
    : []
  return {
    ...recordWithSkillDigest,
    invocationId: invocation.invocationId,
    findings: [...recordWithSkillDigest.findings, ...skillFindings],
  }
}
function scoreDimensions(
  standard: EvaluationStandardDefinition,
  scores: EvaluationScores,
  facts: Readonly<Record<string, string | number | boolean | null>>,
): DimensionResult {
  const dimensions = standard.scoring?.dimensions ?? DEFAULT_DIMENSIONS
  const adjusted: Record<EvaluationDimensionDefinition['id'], number | null> = {
    outcome: scores.completion,
    stepCompliance: scores.stepCompliance,
    evidence: scores.evidence,
    redundancy: scores.redundancy,
    timeEfficiency: scores.timeEfficiency,
  }
  const appliedRules: EvaluationFinding[] = []
  const invalidRules: EvaluationFinding[] = []
  const ruleFacts: Record<string, string | number | boolean | null> = {
    ...facts,
    outcome: scores.completion,
    stepCompliance: scores.stepCompliance,
    evidence: scores.evidence,
    redundancy: scores.redundancy,
    timeEfficiency: scores.timeEfficiency,
    resultStatus: scores.completion === 100 ? 'verified' : scores.completion === 60 ? 'partial' : 'failed',
  }
  for (const rule of standard.scoring?.rules ?? []) {
    let matches: boolean
    try {
      matches = evaluateCondition(rule.condition, ruleFacts)
    } catch (error) {
      invalidRules.push(finding(
        'invalid_rule_condition',
        'error',
        `评分规则 ${rule.id} 的条件无法执行：${error instanceof Error ? error.message : String(error)}`,
        undefined,
        { ruleId: rule.id, condition: rule.condition },
      ))
      continue
    }
    if (!matches) continue
    const current = adjusted[rule.dimension]
    if (current === null) continue
    const delta = rule.effect === 'deduct' ? -rule.points : rule.points
    adjusted[rule.dimension] = clamp(current + delta)
    appliedRules.push(finding(
      'rubric_rule_applied',
      rule.effect === 'deduct' ? 'warning' : 'info',
      `${rule.label}：${delta >= 0 ? '+' : ''}${delta} 分`,
      undefined,
      { ruleId: rule.id, dimension: rule.dimension, points: delta },
    ))
  }

  const available = dimensions.flatMap((dimension) => {
    const score = adjusted[dimension.id]
    return score === null ? [] : [{ score, weight: dimension.maxPoints ?? dimension.weight }]
  })
  const totalWeight = available.reduce((sum, item) => sum + item.weight, 0)
  const overall = totalWeight === 0 ? null : clamp(available.reduce((sum, item) => sum + item.score * item.weight, 0) / totalWeight)
  return {
    scores: {
      ...scores,
      completion: adjusted.outcome,
      stepCompliance: adjusted.stepCompliance,
      evidence: adjusted.evidence,
      redundancy: adjusted.redundancy,
      timeEfficiency: adjusted.timeEfficiency,
      stability: scores.stability,
      overall,
    },
    appliedRules,
    invalidRules,
  }
}

function evaluateCondition(condition: string, facts: Readonly<Record<string, string | number | boolean | null>>): boolean {
  const match = /^\s*([A-Za-z][A-Za-z0-9]*)\s*(==|!=|>=|<=|>|<)\s*(.+?)\s*$/.exec(condition)
  if (match === null) throw new Error('expected "<fact> <operator> <literal>"')
  const [, key, operator, raw] = match
  if (key === undefined || operator === undefined || raw === undefined) throw new Error('invalid condition')
  if (!Object.prototype.hasOwnProperty.call(facts, key)) throw new Error(`unknown fact ${key}`)
  const actual = facts[key]
  const expected = parseLiteral(raw)
  if (actual === null || actual === undefined) return false
  switch (operator) {
    case '==': return actual === expected
    case '!=': return actual !== expected
    case '>': return typeof actual === 'number' && typeof expected === 'number' && actual > expected
    case '<': return typeof actual === 'number' && typeof expected === 'number' && actual < expected
    case '>=': return typeof actual === 'number' && typeof expected === 'number' && actual >= expected
    case '<=': return typeof actual === 'number' && typeof expected === 'number' && actual <= expected
    default: throw new Error(`unsupported operator ${operator}`)
  }
}

function parseLiteral(raw: string): string | number | boolean {
  const value = raw.trim()
  if (value === 'true') return true
  if (value === 'false') return false
  if (value === 'null') throw new Error('null comparisons are not supported')
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1)
  }
  const number = Number(value)
  if (Number.isFinite(number)) return number
  return value
}

function observedActions(nodeAttempts: readonly RunNodeAttemptRecord[]): ObservedAction[] {
  return nodeAttempts
    .filter(attempt => attempt.status !== 'running')
    .sort((left, right) => left.nodeId.localeCompare(right.nodeId) || left.attemptNo - right.attemptNo)
    .map((attempt) => {
      const work = attempt.phases.filter(phase => phase.name === 'work')
      const singleWork = work.length === 1 ? work[0] : undefined
      return {
        nodeAttemptId: attempt.nodeAttemptId,
        actionId: attempt.nodeId,
        attemptNo: attempt.attemptNo,
        status: attempt.status,
        ...(singleWork === undefined ? {} : { durationMs: singleWork.durationMs }),
        evidenceComplete: attempt.durability === 'durable'
          && attempt.childSessionId !== undefined
          && attempt.childSessionThroughSeq !== undefined
          && attempt.persistenceRevision !== undefined
          && attempt.outputDigest !== undefined,
        ...(attempt.error === undefined ? {} : { error: attempt.error }),
      }
    })
}

function activePreconditions(
  claims: readonly RunTrustedEvidenceClaim[],
  now: string,
): { preconditions: EvaluationPreconditions; findings: EvaluationFinding[]; error?: string } {
  const preconditions: Record<string, string | number | boolean | null> = {}
  const findings: EvaluationFinding[] = []
  for (const claim of claims) {
    if (claim.expiresAt !== undefined && claim.expiresAt <= now) {
      findings.push(finding('claim_expired', 'info', `前置事实 ${claim.key} 已过期，未用于选择路径`, undefined, {
        source: claim.source,
        expiresAt: claim.expiresAt,
      }))
      continue
    }
    if (Object.prototype.hasOwnProperty.call(preconditions, claim.key) && preconditions[claim.key] !== claim.value) {
      return {
        preconditions: {},
        findings,
        error: `前置事实 ${claim.key} 存在冲突值`,
      }
    }
    preconditions[claim.key] = claim.value
  }
  return { preconditions, findings }
}

function dependencyFailureOf(evidence: RunAttemptEvidenceSnapshot): string | undefined {
  const messages = [
    evidence.attempt.error,
    ...evidence.nodeAttempts.map(attempt => attempt.error),
  ].filter((value): value is string => value !== undefined && value.trim() !== '')
  const match = findDependencyFailure(messages)
  return match === undefined ? undefined : `执行依赖不可用，未将故障计入 Agent 业务质量：${match}`
}

function redundancyPenalty(action: ObservedAction, expectedAction: boolean): number {
  if (action.status === 'failed') return 5
  if (!expectedAction) return 15
  const stateChanging = STATE_CHANGING_PATTERN.test(action.actionId)
  return stateChanging ? 20 : 8
}

function weightedAverage(values: readonly { score: number; weight: number }[]): number {
  const weight = values.reduce((sum, item) => sum + item.weight, 0)
  return weight === 0 ? 0 : values.reduce((sum, item) => sum + item.score * item.weight, 0) / weight
}

function unscored(
  base: Omit<EvaluationRecord, 'status' | 'resultStatus' | 'processStatus' | 'standardStatus' | 'failureAttribution' | 'scores' | 'findings' | 'matchedActions' | 'missingActions' | 'redundantActions' | 'variantId'>,
  status: EvaluationRecord['status'],
  resultStatus: EvaluationResultStatus,
  processStatus: EvaluationProcessStatus,
  standardStatus: EvaluationStandardStatus,
  failureAttribution: EvaluationFailureAttribution,
  findings: readonly EvaluationFinding[],
): EvaluationRecord {
  return {
    ...base,
    status,
    resultStatus,
    processStatus,
    standardStatus,
    failureAttribution,
    scores: {
      completion: null,
      stepCompliance: null,
      evidence: null,
      timeEfficiency: null,
      redundancy: null,
      stability: null,
      overall: null,
    },
    findings,
    matchedActions: [],
    missingActions: [],
    redundantActions: [],
  }
}

function finding(
  code: string,
  severity: EvaluationFinding['severity'],
  message: string,
  actionId?: string,
  evidence: EvaluationFinding['evidence'] = {},
): EvaluationFinding {
  return {
    id: `finding_${randomUUID()}`,
    code,
    severity,
    message,
    ...(actionId === undefined ? {} : { actionId }),
    evidence,
  }
}

function clamp(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10))
}
