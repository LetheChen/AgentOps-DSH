import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { DAG_RUN_SCHEMA_VERSION, SqliteRunStore } from '../src/run-store.ts'
import { RunLifecycleService } from '../src/lifecycle.ts'
import type { RunState } from '../src/types.ts'

const NOW = '2026-12-10T00:00:00.000Z'
const FINISHED = '2026-12-10T00:00:01.000Z'

function withTempDb(run: (path: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), 'agentops-run-attempts-'))
  try {
    run(join(directory, 'runs.db'))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

function completedState(runId: string): RunState {
  return {
    runId,
    status: 'completed',
    inputs: { request: 'reset-password' },
    nodes: {
      reset: {
        status: 'completed',
        attempts: 1,
        startedAt: NOW,
        finishedAt: FINISHED,
        outputs: { ok: true },
      },
    },
    startedAt: NOW,
    finishedAt: FINISHED,
  }
}

void test('运行库 v0→v1：保留旧运行，写入 schema version 并创建 attempt/outbox 表', () => {
  withTempDb((path) => {
    const legacy = new DatabaseSync(path)
    legacy.exec(`
      CREATE TABLE runs (
        run_id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL,
        status TEXT NOT NULL,
        inputs TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        error TEXT,
        agent_id TEXT,
        session_id TEXT
      );
      CREATE TABLE run_nodes (
        run_id TEXT NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
        node_id TEXT NOT NULL,
        status TEXT NOT NULL,
        attempts INTEGER NOT NULL,
        started_at TEXT,
        finished_at TEXT,
        error TEXT,
        chosen_port TEXT,
        outputs TEXT,
        actor TEXT,
        PRIMARY KEY (run_id, node_id)
      );
      INSERT INTO runs(run_id, workflow_id, status, started_at) VALUES ('legacy', 'flow', 'completed', '${NOW}');
      INSERT INTO run_nodes(run_id, node_id, status, attempts) VALUES ('legacy', 'node', 'completed', 1);
      PRAGMA user_version = 0;
    `)
    legacy.close()

    const store = new SqliteRunStore(path)
    assert.deepEqual(store.load('legacy')?.nodes.node?.status, 'completed')
    store.close()

    const upgraded = new DatabaseSync(path)
    const version = upgraded.prepare('PRAGMA user_version').get() as Record<string, number>
    assert.equal(Object.values(version)[0], DAG_RUN_SCHEMA_VERSION)
    for (const name of ['run_attempts', 'run_outbox']) {
      assert.ok(upgraded.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(name))
    }
    upgraded.close()
  })
})

void test('运行库拒绝未来 schema version', () => {
  withTempDb((path) => {
    const db = new DatabaseSync(path)
    db.exec('PRAGMA user_version = 2')
    db.close()
    assert.throws(() => new SqliteRunStore(path), /newer than supported/)
  })
})

void test('beginRun 创建不可变 attempt，终态 save 同事务写 outbox 且重复保存幂等', () => {
  withTempDb((path) => {
    const store = new SqliteRunStore(path)
    const attempt = store.beginRun('run-1', 'flow', NOW, { request: 'reset-password' }, {
      agentId: 'smart_ops',
      sessionId: 'session-parent',
    }, { definitionDigest: 'flow-digest' })
    assert.equal(attempt.attemptNo, 1)
    assert.equal(attempt.rootAttemptId, attempt.attemptId)
    assert.equal(attempt.status, 'running')

    const state = completedState('run-1')
    store.save(state, 'flow', { agentId: 'smart_ops', sessionId: 'session-parent' }, attempt.attemptId)
    store.save(state, 'flow', { agentId: 'smart_ops', sessionId: 'session-parent' }, attempt.attemptId)

    const stored = store.listAttempts('run-1')
    assert.equal(stored.length, 1)
    assert.equal(stored[0]?.status, 'completed')
    assert.ok(stored[0]?.evidenceDigest)
    const outbox = store.listOutbox()
    assert.equal(outbox.length, 1)
    assert.equal(outbox[0]?.attemptId, attempt.attemptId)
    assert.equal((JSON.parse(outbox[0]?.payload ?? '{}') as { status?: unknown }).status, 'completed')
    store.close()
  })
})

void test('第二次 beginRun 记录 parent/root attempt 并保留第一次', () => {
  withTempDb((path) => {
    const store = new SqliteRunStore(path)
    const first = store.beginRun('run-2', 'flow', NOW, { step: 1 })
    store.save(completedState('run-2'), 'flow', {}, first.attemptId)
    const second = store.beginAttempt('run-2', 'flow', FINISHED, { step: 2 }, {}, {
      parentAttemptId: first.attemptId,
      rootAttemptId: first.rootAttemptId,
      subjectRole: first.subjectRole,
    })
    assert.equal(second.attemptNo, 2)
    assert.equal(second.parentAttemptId, first.attemptId)
    assert.equal(second.rootAttemptId, first.attemptId)
    assert.deepEqual(store.listAttempts('run-2').map(item => item.status), ['completed', 'running'])
    store.close()
  })
})

void test('未知 attempt 的终态保存回滚 run 与 node，且不产生 outbox', () => {
  withTempDb((path) => {
    const store = new SqliteRunStore(path)
    store.beginRun('run-3', 'flow', NOW, {})
    assert.throws(
      () => { store.save(completedState('run-3'), 'flow', {}, 'attempt_missing') },
      /unknown run attempt/,
    )
    assert.equal(store.load('run-3')?.status, 'running')
    assert.equal(store.listOutbox().length, 0)
    store.close()
  })
})
void test('新运行不得复用已存在的 runId，重跑必须显式 beginAttempt', () => {
  withTempDb((path) => {
    const store = new SqliteRunStore(path)
    const first = store.beginRun('run-collision', 'flow', NOW, {})
    assert.throws(
      () => store.beginRun('run-collision', 'flow', FINISHED, {}),
      /UNIQUE constraint failed|constraint/i,
    )
    assert.equal(store.listAttempts('run-collision').length, 1)
    const rerun = store.beginAttempt('run-collision', 'flow', FINISHED, {}, {}, {
      parentAttemptId: first.attemptId,
      rootAttemptId: first.rootAttemptId,
      subjectRole: first.subjectRole,
    })
    assert.equal(rerun.attemptNo, 2)
    store.close()
  })
})
void test('终态 attempt 不可被不同结果改写', () => {
  withTempDb((path) => {
    const store = new SqliteRunStore(path)
    const attempt = store.beginRun('run-immutable', 'flow', NOW, {})
    store.save(completedState('run-immutable'), 'flow', {}, attempt.attemptId)
    const changed = completedState('run-immutable')
    const reset = changed.nodes.reset
    assert.ok(reset)
    reset.outputs = { ok: false }
    assert.throws(
      () => { store.save(changed, 'flow', {}, attempt.attemptId) },
      /already settled as completed/,
    )
    assert.deepEqual(store.load('run-immutable')?.nodes.reset?.outputs, { ok: true })
    assert.equal(store.listOutbox().length, 1)
    store.close()
  })
})

void test('RunLifecycleService 把超时运行标记 unknown 并发出 degraded outbox', () => {
  withTempDb((path) => {
    const store = new SqliteRunStore(path)
    let now = '2026-12-10T01:00:00.000Z'
    const lifecycle = new RunLifecycleService(store, () => now)
    try {
      lifecycle.beginRun('run-stale', 'flow', {}, {})
      now = '2026-12-10T02:00:00.000Z'
      const reconciled = lifecycle.reconcileStale(1_000)
      assert.deepEqual(reconciled.length, 1)
      assert.equal(store.latestAttempt('run-stale')?.status, 'unknown')
      assert.equal(store.listOutbox()[0]?.eventType, 'execution.degraded')
    } finally {
      store.close()
    }
  })
})
