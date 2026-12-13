import { test } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'

import type {
  RunAttemptEvidenceSnapshot,
  RunAttemptRecord,
  RunNodeAttemptRecord,
  RunTrustedEvidenceClaim,
} from '@agentops/dsh-dag'

import { evaluateRun } from '../src/evaluate.ts'
import { seedEvaluationBindings } from '../src/bindings.ts'
import { parseEvaluationStandard, selectVariant } from '../src/standards.ts'
import { SqliteEvaluationStore } from '../src/store.ts'

const STANDARD = `
id: smart-ops
version: 1
taskFamily: smart_ops
agentId: smart_ops
variants:
  - id: cold
    default: true
    steps:
      - actionId: login
        baselineMs: 1000
      - actionId: reset
        baselineMs: 2000
  - id: warm
    when:
      sessionReused: true
    steps:
      - actionId: reset
        baselineMs: 2000
`

function attempt(claims: readonly RunTrustedEvidenceClaim[] = []): RunAttemptRecord {
  return {
    attemptId: 'attempt-1',
    runId: 'run-1',
    rootAttemptId: 'attempt-1',
    subjectRole: 'business_root',
    attemptNo: 1,
    workflowId: 'flow',
    inputDigest: 'input',
    agentId: 'smart_ops',
    status: 'completed',
    startedAt: '2026-12-10T00:00:00.000Z',
    finishedAt: '2026-12-10T00:00:04.000Z',
    evidenceDigest: 'evidence',
    trustedClaims: claims,
    createdAt: '2026-12-10T00:00:00.000Z',
  }
}

function nodeAttempt(actionId: string, durationMs: number, status: RunNodeAttemptRecord['status'] = 'completed'): RunNodeAttemptRecord {
  return {
    nodeAttemptId: `node-${actionId}`,
    attemptId: 'attempt-1',
    nodeId: actionId,
    attemptNo: 1,
    childSessionId: `child-${actionId}`,
    status,
    startedAt: '2026-12-10T00:00:01.000Z',
    finishedAt: '2026-12-10T00:00:02.000Z',
    childSessionThroughSeq: 8,
    persistenceRevision: 'rev-1',
    durability: 'durable',
    phases: [{
      name: 'work', startedAt: '2026-12-10T00:00:01.000Z', finishedAt: '2026-12-10T00:00:02.000Z', durationMs,
    }],
    outputDigest: 'output',
  }
}

function evidence(
  actions: readonly RunNodeAttemptRecord[],
  claims: readonly RunTrustedEvidenceClaim[] = [],
  completedNodes = actions.map(action => action.nodeId),
): RunAttemptEvidenceSnapshot {
  return {
    attempt: attempt(claims),
    nodes: completedNodes.map(nodeId => ({
      attemptId: 'attempt-1',
      nodeId,
      status: 'completed',
      attempts: 1,
      startedAt: '2026-12-10T00:00:01.000Z',
      finishedAt: '2026-12-10T00:00:02.000Z',
      outputDigest: 'output',
    })),
    nodeAttempts: actions,
  }
}

void test('标准解析与变体选择：会话复用选择 warm，未知事实回退到安全的 cold', () => {
  const standard = parseEvaluationStandard(STANDARD)
  assert.equal(selectVariant(standard, { sessionReused: true }).id, 'warm')
  assert.equal(selectVariant(standard, {}).id, 'cold')
})

void test('warm 运行使用可信 claim，不把缺失登录计为缺失步骤', () => {
  const standard = parseEvaluationStandard(STANDARD)
  const result = evaluateRun(standard, evidence([nodeAttempt('reset', 2_000)], [{
    key: 'sessionReused', value: true, source: 'session-auth', observedAt: '2026-12-10T00:00:00.000Z',
  }]))
  assert.equal(result.status, 'scored')
  assert.equal(result.variantId, 'warm')
  assert.deepEqual(result.missingActions, [])
  assert.equal(result.scores.completion, 100)
  assert.equal(result.scores.timeEfficiency, 100)
  assert.ok((result.scores.overall ?? 0) > 0)
})

void test('cold 运行缺少非硬门槛登录时标记为部分完成并触发标准复核', () => {
  const standard = parseEvaluationStandard(STANDARD)
  const result = evaluateRun(standard, evidence([nodeAttempt('reset', 2_000)]))
  assert.equal(result.variantId, 'cold')
  assert.deepEqual(result.missingActions, ['login'])
  assert.equal(result.resultStatus, 'partial')
  assert.equal(result.processStatus, 'deviated')
  assert.equal(result.standardStatus, 'needs_revision')
  assert.equal(result.scores.completion, 60)
  assert.ok((result.scores.overall ?? 0) > 0)
  assert.ok(result.findings.some(item => item.code === 'missing_required_action'))
})

void test('硬门槛动作缺失时任务结果失败且总分被硬门槛封顶', () => {
  const standard = parseEvaluationStandard(STANDARD.replace('      - actionId: login\n', '      - actionId: login\n        hardGate: true\n'))
  const result = evaluateRun(standard, evidence([nodeAttempt('reset', 2_000)]))
  assert.equal(result.resultStatus, 'failed')
  assert.equal(result.failureAttribution, 'agent_deviation')
  assert.equal(result.scores.completion, 0)
  assert.ok(result.findings.some(item => item.code === 'missing_hard_gate'))
})

void test('过期 claim 不选择捷径，回退到 cold 路径', () => {
  const standard = parseEvaluationStandard(STANDARD)
  const result = evaluateRun(standard, evidence([nodeAttempt('reset', 2_000)], [{
    key: 'sessionReused',
    value: true,
    source: 'session-auth',
    observedAt: '2026-12-09T00:00:00.000Z',
    expiresAt: '2026-12-09T01:00:00.000Z',
  }]), '2026-12-10T00:00:04.000Z')
  assert.equal(result.variantId, 'cold')
  assert.deepEqual(result.missingActions, ['login'])
  assert.ok(result.findings.some(item => item.code === 'claim_expired'))
})

void test('节点快照存在但缺少持久子 Session 证据时返回证据不足', () => {
  const standard = parseEvaluationStandard(STANDARD)
  const result = evaluateRun(standard, {
    ...evidence([], [], ['login', 'reset']),
  })
  assert.equal(result.status, 'insufficient_evidence')
  assert.ok(result.findings.some(item => item.code === 'evidence_gap'))
})

void test('无安全回退且 trusted claim 不匹配时返回证据不足', () => {
  const standard = parseEvaluationStandard(STANDARD.replace('    default: true\n', ''))
  const result = evaluateRun(standard, evidence([nodeAttempt('reset', 2_000)]))
  assert.equal(result.status, 'insufficient_evidence')
  assert.equal(result.scores.overall, null)
})

void test('评估存储保存记录与证据、聚合、提案审核和发布回执', () => {
  const store = new SqliteEvaluationStore(':memory:')
  const standard = parseEvaluationStandard(STANDARD)
  const snapshot = evidence([nodeAttempt('reset', 2_000)], [{
    key: 'sessionReused', value: true, source: 'session-auth', observedAt: '2026-12-10T00:00:00.000Z',
  }])
  const evaluation = evaluateRun(standard, snapshot)
  store.saveEvaluation(evaluation, snapshot)
  assert.equal(store.getEvaluation(evaluation.evaluationId)?.variantId, 'warm')
  assert.deepEqual(store.aggregate(), {
    evaluations: 1,
    scored: 1,
    insufficient: 0,
    blocked: 0,
    averageScore: evaluation.scores.overall,
  })
  const proposal = store.createProposal(evaluation.evaluationId, '智能运维手册修订', {
    targetDocumentId: 'smart-ops-guide', expectedDocumentVersion: 3,
  })
  assert.equal(proposal.status, 'draft')
  assert.equal(proposal.targetDocumentId, 'smart-ops-guide')
  assert.equal(store.reviewProposal(proposal.proposalId, 'approved').status, 'approved')
  const receipt = store.recordPublication({
    proposalId: proposal.proposalId,
    documentId: 'smart-ops-guide',
    expectedVersion: 3,
    publishedVersion: 4,
    pageRevision: 9,
    contentHash: 'hash-4',
  })
  assert.equal(receipt.publishedVersion, 4)
  assert.deepEqual(store.getPublication(proposal.proposalId), receipt)
  store.close()
})

void test('空评估库的概览聚合返回零而不是把 NULL 当数字', () => {
  const store = new SqliteEvaluationStore(':memory:')
  assert.deepEqual(store.aggregate(), {
    evaluations: 0,
    scored: 0,
    insufficient: 0,
    blocked: 0,
    averageScore: null,
  })
  store.close()
})

void test('Agent 同一主体可按 scopeKey 保存多个标准，工作流绑定保持单值', () => {
  const store = new SqliteEvaluationStore(':memory:')
  store.upsertBinding({
    subjectKind: 'agent',
    subjectId: 'system_ops',
    scopeKey: 'crm-user-create',
    standardId: 'crm-user-create',
    standardVersion: 1,
  })
  store.upsertBinding({
    subjectKind: 'agent',
    subjectId: 'system_ops',
    scopeKey: 'crm-user-disable',
    standardId: 'crm-user-disable',
    standardVersion: 1,
  })
  store.upsertBinding({
    subjectKind: 'workflow',
    subjectId: 'crm-user-create',
    standardId: 'crm-user-create',
    standardVersion: 1,
  })
  assert.equal(store.listSubjectBindings('agent', 'system_ops').length, 2)
  assert.equal(store.getBinding('agent', 'system_ops', 'crm-user-create')?.standardId, 'crm-user-create')
  assert.equal(store.getBinding('workflow', 'crm-user-create')?.standardId, 'crm-user-create')
  store.close()
})
void test('v2 评估库迁移到 v4 保留历史记录和绑定并增加 invocation 表', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentops-evaluation-migration-'))
  const dbPath = join(dir, 'evaluation.db')
  try {
    const legacy = new DatabaseSync(dbPath)
    legacy.exec(`
      CREATE TABLE evaluation_records (
        evaluation_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        attempt_id TEXT NOT NULL,
        workflow_id TEXT NOT NULL,
        agent_id TEXT,
        standard_id TEXT NOT NULL,
        standard_version INTEGER NOT NULL,
        task_family TEXT NOT NULL,
        variant_id TEXT,
        status TEXT NOT NULL CHECK (status IN ('scored','insufficient_evidence')),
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
      CREATE TABLE evaluation_bindings (
        binding_id TEXT PRIMARY KEY,
        subject_kind TEXT NOT NULL CHECK (subject_kind IN ('agent','workflow')),
        subject_id TEXT NOT NULL,
        standard_id TEXT NOT NULL,
        standard_version INTEGER NOT NULL CHECK (standard_version >= 1),
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(subject_kind, subject_id)
      );
      INSERT INTO evaluation_records VALUES (
        'eval-legacy','run-1','attempt-1','flow-1','system_ops','crm-user-create',1,
        'crm-user-create','cold','scored',100,100,100,100,100,100,'digest',
        '2026-12-10T00:00:00.000Z','[]','[]','[]'
      );
      INSERT INTO evaluation_bindings VALUES (
        'binding-legacy','workflow','flow-1','crm-user-create',1,1,
        '2026-12-10T00:00:00.000Z','2026-12-10T00:00:00.000Z'
      );
      PRAGMA user_version = 2;
    `)
    legacy.close()
    const migrated = new SqliteEvaluationStore(dbPath)
    assert.equal(migrated.getEvaluation('eval-legacy')?.resultStatus, 'unverified')
    assert.equal(migrated.getBinding('workflow', 'flow-1')?.standardId, 'crm-user-create')
    migrated.upsertBinding({
      subjectKind: 'workflow',
      subjectId: 'flow-2',
      standardId: 'crm-user-disable',
      standardVersion: 1,
    })
    assert.equal(migrated.listBindings().length, 2)
    migrated.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

void test('v3 评估库迁移补齐 job 标准版本和 invocation 唯一索引', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentops-evaluation-v3-migration-'))
  const dbPath = join(dir, 'evaluation.db')
  try {
    const legacy = new DatabaseSync(dbPath)
    legacy.exec(`
      CREATE TABLE evaluation_records (
        evaluation_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        attempt_id TEXT NOT NULL,
        workflow_id TEXT NOT NULL,
        agent_id TEXT,
        standard_id TEXT NOT NULL,
        standard_version INTEGER NOT NULL,
        task_family TEXT NOT NULL,
        variant_id TEXT,
        status TEXT NOT NULL CHECK (status IN ('scored','insufficient_evidence')),
        result_status TEXT NOT NULL DEFAULT 'unverified',
        process_status TEXT NOT NULL DEFAULT 'insufficient_evidence',
        standard_status TEXT NOT NULL DEFAULT 'valid',
        failure_attribution TEXT NOT NULL DEFAULT 'unknown',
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
      );
      CREATE TABLE evaluation_jobs (
        job_id TEXT PRIMARY KEY,
        source_outbox_id TEXT UNIQUE,
        source_attempt_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        standard_id TEXT,
        status TEXT NOT NULL,
        evaluation_id TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        available_at TEXT NOT NULL,
        claimed_by TEXT,
        lease_expires_at TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      PRAGMA user_version = 3;
    `)
    legacy.close()

    const migrated = new SqliteEvaluationStore(dbPath)
    const first = migrated.enqueueJob({
      sourceAttemptId: 'child-session-1',
      runId: 'invocation-1',
      invocationId: 'invocation-1',
      standardId: 'crm-user-create',
      standardVersion: 1,
    })
    const duplicate = migrated.enqueueJob({
      sourceAttemptId: 'child-session-1',
      runId: 'invocation-1',
      invocationId: 'invocation-1',
      standardId: 'crm-user-create',
      standardVersion: 1,
    })
    assert.equal(first.jobId, duplicate.jobId)
    assert.equal(duplicate.standardVersion, 1)
    assert.equal(migrated.getInvocationByChildSession('missing'), null)
    migrated.close()

    const verify = new DatabaseSync(dbPath)
    const columns = verify.prepare('PRAGMA table_info(evaluation_jobs)').all() as Array<{ name?: string }>
    assert.ok(columns.some(column => column.name === 'standard_version'))
    assert.ok(columns.some(column => column.name === 'invocation_id'))
    const indexes = verify.prepare('PRAGMA index_list(evaluation_jobs)').all() as Array<{ name?: string }>
    assert.ok(indexes.some(index => index.name === 'idx_evaluation_jobs_invocation'))
    verify.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

void test('默认绑定种子只补充缺失绑定并保留运维修改', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentops-evaluation-binding-seed-'))
  try {
    const standardsDir = join(dir, 'standards')
    mkdirSync(standardsDir, { recursive: true })
    writeFileSync(join(standardsDir, 'crm-user-create.yaml'), STANDARD.replace('id: smart-ops', 'id: crm-user-create'))
    writeFileSync(join(dir, 'bindings.yaml'), `
- subjectKind: agent
  subjectId: system_ops
  scopeKey: crm-user-create
  standardId: crm-user-create
  standardVersion: 1
`)
    const store = new SqliteEvaluationStore(':memory:')
    store.upsertBinding({
      subjectKind: 'agent', subjectId: 'system_ops', scopeKey: 'crm-user-create',
      standardId: 'crm-user-create', standardVersion: 1, enabled: false,
    })
    seedEvaluationBindings(store, standardsDir)
    assert.equal(store.getBinding('agent', 'system_ops', 'crm-user-create')?.standardId, 'crm-user-create')
    assert.equal(store.getBinding('agent', 'system_ops', 'crm-user-create')?.enabled, false)
    store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
