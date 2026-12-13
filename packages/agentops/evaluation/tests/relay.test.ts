import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'

import { SqliteRunStore } from '@agentops/dsh-dag'

import { relayEvaluationOnce } from '../src/relay.ts'
import { SqliteEvaluationStore } from '../src/store.ts'
import type { AgentInvocationRecord } from '../src/types.ts'

const STANDARD = `
id: smart-ops
version: 1
taskFamily: smart_ops
agentId: smart_ops
variants:
  - id: default
    default: true
    steps:
      - actionId: reset
        baselineMs: 2000
`

void test('relay 幂等投递且 degraded 来源不生成评分', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentops-evaluation-relay-'))
  try {
    const standardsDir = join(dir, 'standards')
    mkdirSync(standardsDir, { recursive: true })
    writeFileSync(join(standardsDir, 'smart-ops.yaml'), STANDARD)
    const runDbPath = join(dir, 'runs.db')
    const store = new SqliteEvaluationStore(':memory:')
    const source = new SqliteRunStore(runDbPath)
    const attempt = source.beginRun('run-ok', 'flow', '2026-12-10T00:00:00.000Z', {}, { agentId: 'smart_ops' })
    const nodeAttempt = source.startNodeAttempt({ attemptId: attempt.attemptId, nodeId: 'reset', startedAt: '2026-12-10T00:00:01.000Z' })
    source.settleNodeAttempt({
      nodeAttemptId: nodeAttempt.nodeAttemptId,
      childSessionId: 'child-reset',
      status: 'completed',
      finishedAt: '2026-12-10T00:00:02.000Z',
      childSessionThroughSeq: 4,
      persistenceRevision: 'rev-1',
      durability: 'durable',
      phases: [{ name: 'work', startedAt: '2026-12-10T00:00:01.000Z', finishedAt: '2026-12-10T00:00:02.000Z', durationMs: 2_000 }],
      outputDigest: 'out',
    })
    source.save({
      runId: 'run-ok',
      status: 'completed',
      nodes: { reset: { status: 'completed', attempts: 1 } },
      startedAt: '2026-12-10T00:00:00.000Z',
      finishedAt: '2026-12-10T00:00:03.000Z',
    }, 'flow', { agentId: 'smart_ops' }, attempt.attemptId)
    const degraded = source.beginRun('run-bad', 'flow', '2026-12-10T00:00:00.000Z', {}, { agentId: 'smart_ops' })
    source.degradeAttempt(degraded.attemptId, 'child flush failed', '2026-12-10T00:00:04.000Z')
    source.close()

    const options = {
      store,
      standardsDir,
      runDbPath,
      workerId: 'relay-test',
      now: () => '2026-12-11T00:00:00.000Z',
    }
    const first = await relayEvaluationOnce(options)
    assert.equal(first.sourceLeases, 2)
    assert.equal(first.evaluations, 0)
    assert.equal(first.blocked, 2)
    assert.equal(store.listJobs().filter(job => job.sourceOutboxId !== undefined).length, 1)
    assert.equal(store.listSourceReceipts().length, 2)
    assert.equal(store.listEvaluations().length, 0)

    const second = await relayEvaluationOnce(options)
    assert.equal(second.sourceLeases, 0)
    assert.equal(store.listJobs().filter(job => job.sourceOutboxId !== undefined).length, 1)
    assert.equal(store.listEvaluations().length, 0)
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

void test('Skill invocation 入队后由 relay 读取子 Session 并完成评分', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentops-evaluation-skill-relay-'))
  try {
    const standardsDir = join(dir, 'standards')
    mkdirSync(standardsDir, { recursive: true })
    writeFileSync(join(standardsDir, 'crm-reset.yaml'), `
id: crm-user-password-reset
version: 1
taskFamily: crm-user-password-reset
appliesToAgents: [system_ops]
skillKeywords: [重置密码]
skillEvidence:
  version: 1
  mappings:
    - toolName: click
      actionId: reset-password
variants:
  - id: default
    default: true
    steps:
      - actionId: reset-password
        baselineMs: 2000
`)
    const store = new SqliteEvaluationStore(':memory:')
    store.upsertBinding({
      subjectKind: 'agent', subjectId: 'system_ops', scopeKey: 'crm-user-password-reset',
      standardId: 'crm-user-password-reset', standardVersion: 1,
    })
    const invocation: AgentInvocationRecord = {
      invocationId: 'run-skill-relay', runId: 'run-skill-relay', childSessionId: 'child-skill-relay',
      agentId: 'system_ops', label: 'CRM密码重置', mode: 'skill', stopReason: 'completed',
      startedAt: '2026-12-11T00:00:00.000Z', finishedAt: '2026-12-11T00:00:03.000Z',
    }
    store.saveInvocation(invocation)
    store.enqueueJob({
      sourceAttemptId: invocation.childSessionId,
      runId: invocation.runId,
      invocationId: invocation.invocationId,
      standardId: 'crm-user-password-reset',
      standardVersion: 1,
    })
    const result = await relayEvaluationOnce({
      store,
      standardsDir,
      runDbPath: join(dir, 'runs.db'),
      workerId: 'skill-relay-test',
      readSession: async () => ({
        session: {
          id: SessionId(invocation.childSessionId),
          createdAt: Date.parse(invocation.startedAt),
          agentPreset: 'system_ops',
          origin: 'subagent',
          version: 4,
          isSeeded: false,
        },
        events: [
          event('tool/call', 1_000, {
            turn: 1, step: 1, callId: 'call-reset', name: 'click', arguments: '{"text":"重置密码"}',
          }),
          event('tool/result', 3_000, {
            turn: 1, step: 1, message: {
              id: 'message-reset', role: 'tool', source: { kind: 'tool', callId: 'call-reset' },
              toolCallId: 'call-reset', content: [{ type: 'text', text: '重置成功' }], isError: false,
            },
          }),
        ],
      }),
      now: () => '2026-12-11T00:00:04.000Z',
    })
    assert.equal(result.jobsClaimed, 1)
    assert.equal(result.evaluations, 1)
    assert.equal(store.listJobs()[0]?.status, 'completed')
    assert.equal(store.listEvaluations()[0]?.invocationId, invocation.invocationId)
    assert.equal(store.listEvaluations()[0]?.status, 'scored')
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

function event(type: string, time: number, data: Readonly<Record<string, unknown>>): SessionEvent {
  return { type, seq: SessionSeq(time), time, data, surfaceOp: 'append' } as SessionEvent
}
