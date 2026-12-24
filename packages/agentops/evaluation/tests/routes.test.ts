import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { SqliteRunStore } from '@agentops/dsh-dag'

import { registerEvaluationRoutes } from '../src/routes.ts'
import { relayEvaluationOnce } from '../src/relay.ts'
import { SqliteEvaluationStore } from '../src/store.ts'

const STANDARD = `
id: smart-ops
version: 1
taskFamily: smart_ops
agentId: smart_ops
variants:
  - id: warm
    when:
      sessionReused: true
    steps:
      - actionId: reset
        baselineMs: 2000
`

void test('HTTP 链路：不可变 attempt 评估、绑定、outbox relay、提案与发布回执', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentops-evaluation-routes-'))
  try {
    const standardsDir = join(dir, 'standards')
    mkdirSync(standardsDir, { recursive: true })
    const runDbPath = join(dir, 'runs.db')
    const evaluation = new SqliteEvaluationStore(':memory:')
    const source = new SqliteRunStore(runDbPath)
    const attempt = source.beginRun('run-1', 'flow', '2026-12-10T00:00:00.000Z', {}, {
      agentId: 'smart_ops',
      sessionId: 'parent-session',
    }, {
      evidenceClaims: [{
        key: 'sessionReused', value: true, source: 'session-auth', observedAt: '2026-12-10T00:00:00.000Z',
      }],
    })
    const nodeAttempt = source.startNodeAttempt({
      attemptId: attempt.attemptId,
      nodeId: 'reset',
      businessRole: 'password-reset',
      startedAt: '2026-12-10T00:00:01.000Z',
    })
    source.settleNodeAttempt({
      nodeAttemptId: nodeAttempt.nodeAttemptId,
      childSessionId: 'child-session',
      status: 'completed',
      finishedAt: '2026-12-10T00:00:02.000Z',
      childSessionThroughSeq: 9,
      persistenceRevision: 'rev-1',
      durability: 'durable',
      phases: [{
        name: 'work', startedAt: '2026-12-10T00:00:01.000Z', finishedAt: '2026-12-10T00:00:02.000Z', durationMs: 2_000,
      }],
      outputDigest: 'out',
    })
    source.save({
      runId: 'run-1',
      status: 'completed',
      nodes: {
        reset: {
          status: 'completed', attempts: 1,
          startedAt: '2026-12-10T00:00:01.000Z', finishedAt: '2026-12-10T00:00:02.000Z',
        },
      },
      startedAt: '2026-12-10T00:00:00.000Z',
      finishedAt: '2026-12-10T00:00:03.000Z',
    }, 'flow', { agentId: 'smart_ops', sessionId: 'parent-session' }, attempt.attemptId)
    source.close()
    writeFileSync(join(standardsDir, 'smart-ops.yaml'), STANDARD)

    const routes = new Map<string, (request: Request) => Promise<Response>>()
    const ctx = {
      effect: (factory: () => () => void) => factory(),
      connection: { fetch: { register: (definition: { path: string; fetch: (request: Request) => Promise<Response> }) => {
        routes.set(definition.path, definition.fetch)
        return () => {}
      } } },
    }
    registerEvaluationRoutes(ctx as never, {
      store: evaluation,
      standardsDir,
      runDbPath,
      knowledgeWriter: () => ({
        appendRevision: input => ({
          documentId: input.documentId,
          previousVersion: input.expectedVersion,
          publishedVersion: input.expectedVersion + 1,
          pageRevision: input.expectedVersion + 1,
          contentHash: 'hash-3',
          publishedAt: '2026-12-10T00:00:00.000Z',
        }),
      }),
    })

    const bindingRoute = routes.get('/api/agentops/evaluation/bindings')!
    const binding = await bindingRoute(new Request('http://localhost/api/agentops/evaluation/bindings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ subjectKind: 'workflow', subjectId: 'flow', standardId: 'smart-ops', standardVersion: 1 }),
    }))
    assert.equal(binding.status, 200)

    const previewRoute = routes.get('/api/agentops/evaluation/standard')!
    const preview = await previewRoute(new Request('http://localhost/api/agentops/evaluation/standard?id=smart-ops&version=1'))
    const previewBody = await preview.json() as { standard: { name?: string; standard: { id: string; variants: unknown[] } } }
    assert.equal(preview.status, 200)
    assert.equal(previewBody.standard.standard.id, 'smart-ops')
    assert.equal(previewBody.standard.standard.variants.length, 1)
    const evaluateRoute = routes.get('/api/agentops/evaluation/evaluate')!
    const evaluated = await evaluateRoute(new Request('http://localhost/api/agentops/evaluation/evaluate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ attemptId: attempt.attemptId, standardId: 'smart-ops' }),
    }))
    const evaluatedBody = await evaluated.json() as {
      evaluation: { evaluationId: string; variantId: string; status: string }
      job: { status: string }
    }
    assert.equal(evaluated.status, 200)
    assert.equal(evaluatedBody.evaluation.variantId, 'warm')
    assert.equal(evaluatedBody.evaluation.status, 'scored')
    assert.equal(evaluatedBody.job.status, 'completed')

    const overviewRoute = routes.get('/api/agentops/evaluation/overview')!
    const overviewBody = await (await overviewRoute(new Request('http://localhost/api/agentops/evaluation/overview'))).json() as {
      evaluations: number
      recent: { attemptId?: string }[]
    }
    assert.equal(overviewBody.evaluations, 1)
    assert.equal(overviewBody.recent[0]?.attemptId, attempt.attemptId)

    const relayed = await relayEvaluationOnce({
      store: evaluation,
      standardsDir,
      runDbPath,
      workerId: 'test-relay',
      now: () => '2026-12-11T00:00:00.000Z',
    })
    assert.equal(relayed.sourceLeases, 1)
    assert.equal(relayed.evaluations, 1)
    assert.equal(evaluation.listSourceReceipts().length, 1)
    assert.ok(evaluation.listJobs().some(job => job.sourceOutboxId !== undefined))

    const proposalRoute = routes.get('/api/agentops/evaluation/proposal')!
    const proposal = await proposalRoute(new Request('http://localhost/api/agentops/evaluation/proposal', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        evaluationId: evaluatedBody.evaluation.evaluationId,
        title: '运维手册修订',
        targetDocumentId: 'smart-ops-guide',
        expectedDocumentVersion: 2,
      }),
    }))
    const proposalBody = await proposal.json() as { proposal: { proposalId: string; status: string } }
    assert.equal(proposal.status, 200)
    assert.equal(proposalBody.proposal.status, 'draft')

    const reviewRoute = routes.get('/api/agentops/evaluation/proposal-review')!
    const reviewed = await reviewRoute(new Request('http://localhost/api/agentops/evaluation/proposal-review', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ proposalId: proposalBody.proposal.proposalId, decision: 'approved' }),
    }))
    assert.equal(reviewed.status, 200)

    const publicationRoute = routes.get('/api/agentops/evaluation/proposal-publication')!
    const publication = await publicationRoute(new Request('http://localhost/api/agentops/evaluation/proposal-publication', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        proposalId: proposalBody.proposal.proposalId,
        content: '## 评估修订\n\n复用会话时跳过登录。',
      }),
    }))
    assert.equal(publication.status, 200)
    evaluation.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
