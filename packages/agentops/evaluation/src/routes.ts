/** Authenticated HTTP routes for the AgentOps evaluation surface. @module @agentops/dsh-evaluation/routes */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import { SqliteRunStore } from '@agentops/dsh-dag'
import type { KnowledgeRevisionWriter } from '@agentops/dsh-knowledge'

import { createEvaluationWorkerId, evaluateAttemptNow, relayEvaluationOnce } from './relay.ts'
import { loadStandards, summarizeStandard } from './standards.ts'
import type { SqliteEvaluationStore } from './store.ts'
import type {
  CreateEvaluationBindingInput,
  EvaluationCandidate,
  EvaluationOverview,
} from './types.js'

/** Dependencies shared by evaluation routes. */
export interface EvaluationRouteOptions {
  readonly store: SqliteEvaluationStore
  readonly standardsDir: string
  readonly runDbPath: string
  readonly knowledgeWriter?: () => KnowledgeRevisionWriter | undefined
}

/**
 * Register the exact evaluation routes on the authenticated Connection bridge.
 * @param ctx - plugin context owning the Connection bridge.
 * @param options - store, standards directory, run database, and knowledge writer.
 */
export function registerEvaluationRoutes(ctx: Context, options: EvaluationRouteOptions): void {
  route(ctx, '/api/agentops/evaluation/overview', () => {
    const aggregate = options.store.aggregate()
    const standards = loadStandards(options.standardsDir)
    const overview: EvaluationOverview = {
      standards: standards.length,
      ...aggregate,
      recent: recentCandidates(options.runDbPath),
    }
    return json(200, overview)
  })

  route(ctx, '/api/agentops/evaluation/standards', () =>
    json(200, { standards: loadStandards(options.standardsDir).map(summarizeStandard) }))

  route(ctx, '/api/agentops/evaluation/standard', (request) => {
    const url = new URL(request.url)
    const id = url.searchParams.get('id')?.trim() ?? ''
    const versionText = url.searchParams.get('version')?.trim() ?? ''
    const version = versionText === '' ? undefined : Number(versionText)
    if (id === '' || (version !== undefined && (!Number.isSafeInteger(version) || version < 1))) {
      return error(400, 'invalid_request', 'standard id and a positive integer version are required')
    }
    const matches = loadStandards(options.standardsDir)
      .filter(item => item.id === id && (version === undefined || item.version === version))
      .sort((left, right) => right.version - left.version)
    const standard = matches[0]
    return standard === undefined
      ? error(404, 'standard_not_found', 'standard not found')
      : json(200, { standard: { ...summarizeStandard(standard), standard } })
  })
  route(ctx, '/api/agentops/evaluation/evaluations', () =>
    json(200, { evaluations: options.store.listEvaluations(100) }))

  route(ctx, '/api/agentops/evaluation/evaluation', (request) => {
    const id = new URL(request.url).searchParams.get('id')?.trim() ?? ''
    if (id === '') return error(400, 'invalid_request', 'evaluation id is required')
    const evaluation = options.store.getEvaluation(id)
    return evaluation === null ? error(404, 'not_found', 'evaluation not found') : json(200, { evaluation })
  })

  route(ctx, '/api/agentops/evaluation/proposals', () =>
    json(200, { proposals: options.store.listProposals(100) }))

  route(ctx, '/api/agentops/evaluation/bindings', async (request) => {
    if (request.method === 'GET') return json(200, { bindings: options.store.listBindings() })
    if (request.method !== 'POST') return error(405, 'method_not_allowed', 'GET or POST required')
    const parsed = await recordBody(request)
    if (parsed instanceof Response) return parsed
    const binding = parseBinding(parsed)
    if (binding instanceof Response) return binding
    const standard = loadStandards(options.standardsDir)
      .find(item => item.id === binding.standardId && item.version === binding.standardVersion)
    if (standard === undefined) return error(404, 'standard_not_found', 'pinned standard version not found')
    return json(200, { binding: options.store.upsertBinding(binding) })
  })

  route(ctx, '/api/agentops/evaluation/jobs', () =>
    json(200, { jobs: options.store.listJobs(200) }))

  route(ctx, '/api/agentops/evaluation/receipts', () =>
    json(200, { receipts: options.store.listSourceReceipts(200) }))

  route(ctx, '/api/agentops/evaluation/evaluate', async (request) => {
    if (request.method !== 'POST') return error(405, 'method_not_allowed', 'POST required')
    const parsed = await recordBody(request)
    if (parsed instanceof Response) return parsed
    const attemptIdInput = nonEmpty(parsed.attemptId)
    const runIdInput = nonEmpty(parsed.runId)
    const standardId = nonEmpty(parsed.standardId)
    const standardVersion = parsed.standardVersion === undefined ? undefined : positiveInteger(parsed.standardVersion)
    if (standardId === undefined || (attemptIdInput === undefined && runIdInput === undefined)
      || (parsed.standardVersion !== undefined && standardVersion === undefined)) {
      return error(400, 'invalid_request', 'standardId, a valid standardVersion, and attemptId or runId are required')
    }
    const standard = loadStandards(options.standardsDir)
      .filter(item => item.id === standardId && (standardVersion === undefined || item.version === standardVersion))
      .sort((left, right) => right.version - left.version)[0]
    if (standard === undefined) return error(404, 'standard_not_found', `standard not found: ${standardId}`)
    const source = new SqliteRunStore(options.runDbPath)
    let attemptId = attemptIdInput
    let runId = runIdInput
    try {
      if (attemptId === undefined && runId !== undefined) attemptId = source.latestAttempt(runId)?.attemptId
      if (attemptId === undefined) return error(409, 'attempt_missing', 'run has no immutable execution attempt')
      if (runId === undefined) {
        const evidence = source.loadAttemptEvidence(attemptId)
        if (evidence === null) return error(404, 'attempt_not_found', 'execution attempt not found')
        runId = evidence.attempt.runId
      }
    } finally {
      source.close()
    }
    const outcome = evaluateAttemptNow(relayOptions(options), attemptId, standard, runId)
    return json(200, { evaluation: outcome.record, job: outcome.job })
  })

  route(ctx, '/api/agentops/evaluation/relay', async (request) => {
    if (request.method !== 'POST') return error(405, 'method_not_allowed', 'POST required')
    return json(200, { result: await relayEvaluationOnce(relayOptions(options)) })
  })

  route(ctx, '/api/agentops/evaluation/proposal', async (request) => {
    if (request.method !== 'POST') return error(405, 'method_not_allowed', 'POST required')
    const parsed = await recordBody(request)
    if (parsed instanceof Response) return parsed
    const evaluationId = nonEmpty(parsed.evaluationId)
    const title = nonEmpty(parsed.title)
    if (evaluationId === undefined || title === undefined) {
      return error(400, 'invalid_request', 'evaluationId and title are required')
    }
    const targetDocumentId = nonEmpty(parsed.targetDocumentId)
    const expectedDocumentVersion = positiveInteger(parsed.expectedDocumentVersion)
    if ((targetDocumentId === undefined) !== (expectedDocumentVersion === undefined)) {
      return error(400, 'invalid_request', 'targetDocumentId and expectedDocumentVersion must be provided together')
    }
    try {
      return json(200, {
        proposal: options.store.createProposal(evaluationId, title, {
          ...(targetDocumentId === undefined ? {} : { targetDocumentId }),
          ...(expectedDocumentVersion === undefined ? {} : { expectedDocumentVersion }),
        }),
      })
    } catch (reason) {
      return error(404, 'proposal_failed', messageOf(reason))
    }
  })

  route(ctx, '/api/agentops/evaluation/proposal-review', async (request) => {
    if (request.method !== 'POST') return error(405, 'method_not_allowed', 'POST required')
    const parsed = await recordBody(request)
    if (parsed instanceof Response) return parsed
    const proposalId = nonEmpty(parsed.proposalId)
    const decision = parsed.decision
    if (proposalId === undefined || (decision !== 'approved' && decision !== 'rejected')) {
      return error(400, 'invalid_request', 'proposalId and approved/rejected decision are required')
    }
    try {
      return json(200, { proposal: options.store.reviewProposal(proposalId, decision) })
    } catch (reason) {
      return error(409, 'review_failed', messageOf(reason))
    }
  })

  route(ctx, '/api/agentops/evaluation/proposal-publication', async (request) => {
    if (request.method !== 'POST') return error(405, 'method_not_allowed', 'POST required')
    const parsed = await recordBody(request)
    if (parsed instanceof Response) return parsed
    const proposalId = nonEmpty(parsed.proposalId)
    if (proposalId === undefined) return error(400, 'invalid_request', 'proposalId is required')
    const proposal = options.store.getProposal(proposalId)
    if (proposal === null) return error(404, 'proposal_not_found', 'proposal not found')
    if (proposal.status !== 'approved') return error(409, 'proposal_not_approved', 'proposal must be approved before publication')
    if (proposal.targetDocumentId === undefined || proposal.expectedDocumentVersion === undefined) {
      return error(409, 'target_missing', 'proposal has no target knowledge document')
    }
    const writer = options.knowledgeWriter?.()
    if (writer === undefined) {
      return error(503, 'knowledge_unavailable', 'knowledge revision writer is unavailable')
    }
    const content = nonEmpty(parsed.content) ?? proposal.content
    try {
      const publication = writer.appendRevision({
        documentId: proposal.targetDocumentId,
        expectedVersion: proposal.expectedDocumentVersion,
        content,
      })
      const receipt = options.store.recordPublication({
        proposalId,
        documentId: publication.documentId,
        expectedVersion: publication.previousVersion,
        publishedVersion: publication.publishedVersion,
        pageRevision: publication.pageRevision,
        contentHash: publication.contentHash,
        publishedAt: publication.publishedAt,
      })
      return json(200, { receipt })
    } catch (reason) {
      return error(409, 'publication_failed', messageOf(reason))
    }
  })
}

function relayOptions(options: EvaluationRouteOptions): Parameters<typeof relayEvaluationOnce>[0] {
  return {
    store: options.store,
    runDbPath: options.runDbPath,
    standardsDir: options.standardsDir,
    workerId: createEvaluationWorkerId(),
  }
}

function recentCandidates(runDbPath: string): EvaluationCandidate[] {
  const source = new SqliteRunStore(runDbPath)
  try {
    return source.list(20).flatMap((run) => {
      const attempt = source.latestAttempt(run.runId)
      return [{
        runId: run.runId,
        ...(attempt === null ? {} : { attemptId: attempt.attemptId }),
        workflowId: run.workflowId,
        ...(run.agentId === undefined ? {} : { agentId: run.agentId }),
        status: run.status,
        startedAt: run.startedAt,
        ...(run.finishedAt === undefined ? {} : { finishedAt: run.finishedAt }),
      }]
    })
  } finally {
    source.close()
  }
}

function parseBinding(body: Readonly<Record<string, unknown>>): CreateEvaluationBindingInput | Response {
  const subjectKind = body.subjectKind
  const subjectId = nonEmpty(body.subjectId)
  const scopeKey = nonEmpty(body.scopeKey)
  const standardId = nonEmpty(body.standardId)
  const standardVersion = positiveInteger(body.standardVersion)
  if ((subjectKind !== 'agent' && subjectKind !== 'workflow') || subjectId === undefined
    || standardId === undefined || standardVersion === undefined) {
    return error(400, 'invalid_request', 'subjectKind, subjectId, standardId and standardVersion are required')
  }
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
    return error(400, 'invalid_request', 'enabled must be a boolean')
  }
  return {
    subjectKind,
    subjectId,
    ...(scopeKey === undefined ? {} : { scopeKey }),
    standardId,
    standardVersion,
    ...(body.enabled === undefined ? {} : { enabled: body.enabled }),
  }
}

async function recordBody(request: Request): Promise<Readonly<Record<string, unknown>> | Response> {
  let body: unknown
  try { body = await request.json() } catch { return error(400, 'invalid_json', 'request body must be JSON') }
  return isRecord(body) ? body : error(400, 'invalid_request', 'request body must be an object')
}

function route(
  ctx: Context,
  path: string,
  handle: (request: Request) => Promise<Response> | Response,
): void {
  ctx.effect(() => ctx.connection.fetch.register({
    path,
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    fetch: async request => handle(request),
  }), `agentops-evaluation: ${path}`)
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

function error(status: number, code: string, message: string): Response {
  return json(status, { error: { code, message } })
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : undefined
}

function messageOf(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
