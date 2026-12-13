import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { BuildJobService } from '../src/build-job.ts'
import { DeploymentError } from '../src/types.ts'

function dirs(): { root: string; queueDir: string; logDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'dsh-build-job-'))
  return { root, queueDir: join(root, 'queue'), logDir: join(root, 'logs') }
}

function appendLog(logDir: string, jobId: string, entries: readonly object[]): void {
  writeFileSync(join(logDir, `${jobId}.jsonl`), entries.map(entry => JSON.stringify(entry)).join('\n') + '\n')
}

void test('enqueues a request file for the host agent', () => {
  const { root, queueDir, logDir } = dirs()
  try {
    const service = new BuildJobService({ queueDir, logDir, probeDocker: async () => ({ available: true, detail: 'ok' }) })
    const started = service.start('build-app')
    assert.equal(started.state, 'queued')
    const request = JSON.parse(readFileSyncText(join(queueDir, `${started.jobId}.json`))) as { instanceId: string }
    assert.equal(request.instanceId, 'build-app')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

void test('rejects a second concurrent build for the same instance', () => {
  const { root, queueDir, logDir } = dirs()
  try {
    const service = new BuildJobService({ queueDir, logDir })
    service.start('build-app')
    assert.throws(
      () => service.start('build-app'),
      (error: unknown) => error instanceof DeploymentError && error.code === 'DEPLOYMENT_LEASE_HELD',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

void test('streams backlog then a done frame', async () => {
  const { root, queueDir, logDir } = dirs()
  try {
    const service = new BuildJobService({ queueDir, logDir })
    const started = service.start('build-app')
    appendLog(logDir, started.jobId, [
      { line: 'line one', ts: '2026-12-12T00:00:00.000Z', stream: 'stdout' },
      { line: 'line two', ts: '2026-12-12T00:00:01.000Z', stream: 'stdout' },
      { event: 'done', exitCode: 0, ts: '2026-12-12T00:00:02.000Z' },
    ])
    const lines: string[] = []
    let done: string | null = null
    service.subscribe(started.jobId, line => lines.push(line.line), (frame) => { done = frame.state })
    assert.deepEqual(lines, ['line one', 'line two'])
    assert.equal(done, 'succeeded')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

void test('records a failed build from the host log', async () => {
  const { root, queueDir, logDir } = dirs()
  try {
    const service = new BuildJobService({ queueDir, logDir })
    const started = service.start('build-app')
    appendLog(logDir, started.jobId, [
      { line: 'docker build failed', ts: '2026-12-12T00:00:00.000Z', stream: 'stderr' },
      { event: 'done', exitCode: 1, ts: '2026-12-12T00:00:01.000Z' },
    ])
    const snapshot = service.read(started.jobId)
    assert.equal(snapshot.state, 'failed')
    assert.ok(snapshot.lines.some(line => line.line.includes('docker build failed')))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

void test('reads the latest persisted build log after the process forgets the job', () => {
  const { root, queueDir, logDir } = dirs()
  try {
    const first = new BuildJobService({ queueDir, logDir })
    const started = first.start('build-app')
    appendLog(logDir, started.jobId, [
      { line: 'host build started: build-app', ts: '2026-12-12T00:00:00.000Z', stream: 'system' },
      { line: 'image saved', ts: '2026-12-12T00:00:01.000Z', stream: 'stdout' },
      { event: 'done', exitCode: 0, ts: '2026-12-12T00:00:02.000Z' },
    ])
    const restarted = new BuildJobService({ queueDir, logDir })
    const snapshot = restarted.latest('build-app')
    assert.equal(snapshot?.jobId, started.jobId)
    assert.equal(snapshot?.state, 'succeeded')
    assert.ok(snapshot?.lines.some(line => line.line === 'image saved'))
    assert.equal(restarted.latest('another-build'), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

void test('replays a completed job to a late subscriber', () => {
  const { root, queueDir, logDir } = dirs()
  try {
    const service = new BuildJobService({ queueDir, logDir })
    const started = service.start('build-app')
    appendLog(logDir, started.jobId, [
      { line: 'done line', ts: '2026-12-12T00:00:00.000Z', stream: 'system' },
      { event: 'done', exitCode: 0, ts: '2026-12-12T00:00:01.000Z' },
    ])
    const lines: string[] = []
    let done = false
    service.subscribe(started.jobId, line => lines.push(line.line), () => { done = true })
    assert.deepEqual(lines, ['done line'])
    assert.equal(done, true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

function readFileSyncText(path: string): string {
  return readFileSync(path, 'utf8')
}
