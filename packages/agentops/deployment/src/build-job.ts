/**
 * Owner-driven image build jobs with SSE log streaming.
 *
 * Two executors share one job model:
 * - `local`: this process can reach Docker directly (source mode on the host),
 *   so the build runs in-process and streams its output immediately.
 * - `queue`: this process cannot reach Docker (container mode), so a job file
 *   is handed to the one-shot host runner and its JSONL log is tailed.
 *
 * @module @agentops/dsh-deployment/build-job
 */

import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { DeploymentError } from './types.ts'

/** One structured build log line. */
export interface BuildLogLine {
  readonly line: string
  readonly ts: string
  readonly stream: 'stdout' | 'stderr' | 'system'
}

/** Terminal frame sent after the final log line. */
export interface BuildDoneFrame {
  readonly event: 'done'
  readonly state: 'succeeded' | 'failed'
  readonly exitCode: number | null
  readonly releaseId?: string
  readonly manifestDigest?: string
  readonly error?: { readonly code: string; readonly message: string }
}

/** Snapshot returned to polling callers. */
export interface BuildJobSnapshot {
  readonly jobId: string
  readonly instanceId: string
  readonly state: 'queued' | 'running' | 'succeeded' | 'failed'
  readonly startedAt: string
  readonly finishedAt?: string
  readonly releaseId?: string
  readonly manifestDigest?: string
  readonly lines: readonly BuildLogLine[]
  /** Present only in queue mode: the host command that drains the job. */
  readonly runCommand?: string
}

/** Docker reachability reported to the panel. */
export interface DockerProbe {
  readonly available: boolean
  readonly detail: string
  /** `local` builds run on click; `queue` needs the host runner. */
  readonly executor?: 'local' | 'queue'
}

/** One subscriber receives backlog then live lines, then a terminal frame. */
interface BuildSubscriber {
  readonly onLine: (line: BuildLogLine) => void
  readonly onDone: (frame: BuildDoneFrame) => void
}

interface JobRecord {
  readonly jobId: string
  readonly instanceId: string
  readonly startedAt: string
  state: 'queued' | 'running' | 'succeeded' | 'failed'
  finishedAt?: string
  exitCode: number | null
  releaseId?: string
  manifestDigest?: string
  error?: { readonly code: string; readonly message: string }
  readonly lines: BuildLogLine[]
  readonly subscribers: Set<BuildSubscriber>
}

/** Local build result mirrored from the artifact-build service. */
export interface LocalBuildResult {
  readonly releaseId: string
  readonly manifestDigest: string
}

/** Local executor backed by the artifact-build service. */
export interface LocalBuildExecutor {
  run(
    instanceId: string,
    onOutput: (chunk: { stream: 'stdout' | 'stderr'; text: string }) => void,
  ): Promise<LocalBuildResult>
}

/** Configuration for build jobs. */
export interface BuildJobConfig {
  /** Directory shared with the host build agent (queue mode only). */
  readonly queueDir: string
  /** Directory where the host agent writes `<jobId>.jsonl` (queue mode only). */
  readonly logDir: string
  /** Probe used by the panel to explain why a build cannot start. */
  readonly probeDocker?: () => Promise<DockerProbe>
  /** Host command template for queue mode; `{jobId}` is replaced. */
  readonly runCommandTemplate?: string
  /** Present when this process can build directly. */
  readonly local?: LocalBuildExecutor
}

/** Retained jobs are bounded so a long-lived panel cannot grow without limit. */
const MAX_JOBS = 20
/** Retained in-memory lines per local job. */
const MAX_LINES = 5_000

/** Start and observe one owner-triggered image build. */
export class BuildJobService {
  readonly #config: BuildJobConfig
  readonly #jobs = new Map<string, JobRecord>()
  readonly #running = new Map<string, string>()

  /**
   * @param config - executors and shared directories.
   */
  constructor(config: BuildJobConfig) {
    this.#config = config
    if (config.local === undefined) {
      mkdirSync(config.queueDir, { recursive: true })
      mkdirSync(config.logDir, { recursive: true })
    }
  }

  /**
   * Report whether builds can run and which executor serves them.
   * @returns the Docker probe result annotated with the active executor.
   */
  async dockerStatus(): Promise<DockerProbe> {
    const probe = await (this.#config.probeDocker ?? defaultDockerProbe)()
    return { ...probe, executor: this.#config.local === undefined ? 'queue' : 'local' }
  }

  /**
   * Start a build unless the same instance is already building.
   *
   * @param instanceId - artifact-build instance to run.
   * @returns the new job snapshot.
   */
  start(instanceId: string): BuildJobSnapshot {
    const active = this.#running.get(instanceId)
    if (active !== undefined) {
      throw new DeploymentError('DEPLOYMENT_LEASE_HELD', `build instance ${instanceId} is already running as ${active}`)
    }
    const job: JobRecord = {
      jobId: randomUUID(),
      instanceId,
      startedAt: new Date().toISOString(),
      state: 'queued',
      exitCode: null,
      lines: [],
      subscribers: new Set(),
    }
    this.#jobs.set(job.jobId, job)
    this.#running.set(instanceId, job.jobId)
    this.#prune()

    if (this.#config.local !== undefined) {
      void this.#runLocal(job, this.#config.local)
      return this.#snapshot(job)
    }

    writeFileSync(
      join(this.#config.queueDir, `${job.jobId}.json`),
      JSON.stringify({ jobId: job.jobId, instanceId, startedAt: job.startedAt }),
    )
    const template = this.#config.runCommandTemplate
    return {
      ...this.#snapshot(job),
      ...(template === undefined ? {} : { runCommand: template.replaceAll('{jobId}', job.jobId) }),
    }
  }

  /**
   * Read the most recent job for one instance, if any.
   *
   * @param instanceId - artifact-build instance.
   * @returns the latest snapshot, or null when the instance never built here.
   */
  latest(instanceId: string): BuildJobSnapshot | null {
    let found: JobRecord | undefined
    for (const job of this.#jobs.values()) {
      if (job.instanceId !== instanceId) continue
      if (found === undefined || job.startedAt > found.startedAt) found = job
    }
    if (found !== undefined) {
      const snapshot = this.#snapshot(found)
      if (snapshot.instanceId === instanceId) return snapshot
    }
    if (this.#config.local !== undefined) return null
    return this.#latestFromDisk(instanceId)
  }

  #latestFromDisk(instanceId: string): BuildJobSnapshot | null {
    let best: { jobId: string; mtime: number } | undefined
    let names: string[] = []
    try {
      names = readdirSync(this.#config.logDir).filter(name => name.endsWith('.jsonl'))
    } catch {
      return null
    }
    for (const name of names) {
      const jobId = name.slice(0, -'.jsonl'.length)
      const requestPath = join(this.#config.queueDir, `${jobId}.json`)
      if (!existsSync(requestPath)) continue
      try {
        const request = JSON.parse(readFileSync(requestPath, 'utf8')) as { instanceId?: string }
        if (request.instanceId !== instanceId) continue
      } catch {
        continue
      }
      const mtime = statSync(join(this.#config.logDir, name)).mtimeMs
      if (best === undefined || mtime > best.mtime) best = { jobId, mtime }
    }
    if (best === undefined) return null
    const job: JobRecord = {
      jobId: best.jobId,
      instanceId,
      startedAt: new Date(best.mtime).toISOString(),
      state: 'queued',
      exitCode: null,
      lines: [],
      subscribers: new Set(),
    }
    this.#readQueueLog(job)
    return this.#snapshot(job)
  }

  /**
   * Read a job snapshot without subscribing.
   * @param jobId - job identity.
   * @returns the current snapshot of that job.
   */
  read(jobId: string): BuildJobSnapshot {
    return this.#snapshot(this.#require(jobId))
  }

  /**
   * Stream a job: backlog first, then live lines, then a terminal frame.
   *
   * @param jobId - job identity.
   * @param onLine - receives every backlog and live line.
   * @param onDone - receives the terminal frame exactly once.
   * @param signal - closes the subscription when the caller disconnects.
   * @returns a disposer that unsubscribes.
   */
  subscribe(
    jobId: string,
    onLine: (line: BuildLogLine) => void,
    onDone: (frame: BuildDoneFrame) => void,
    signal?: AbortSignal,
  ): () => void {
    const job = this.#require(jobId)
    const emitted = new Set<number>()
    let closed = false

    const flush = (): void => {
      const lines = this.#linesOf(job)
      for (let index = 0; index < lines.length; index += 1) {
        if (emitted.has(index)) continue
        emitted.add(index)
        onLine(lines[index] as BuildLogLine)
      }
    }
    const subscriber: BuildSubscriber = { onLine, onDone }
    job.subscribers.add(subscriber)
    const timer = setInterval(() => {
      if (closed) return
      flush()
      finish()
    }, 400)
    const finish = (): boolean => {
      if (job.state !== 'succeeded' && job.state !== 'failed') return false
      closed = true
      clearInterval(timer)
      job.subscribers.delete(subscriber)
      onDone(this.#doneFrame(job))
      return true
    }
    flush()
    if (finish()) return () => {}
    const close = (): void => {
      closed = true
      clearInterval(timer)
      job.subscribers.delete(subscriber)
    }
    signal?.addEventListener('abort', close, { once: true })
    return close
  }

  async #runLocal(job: JobRecord, local: LocalBuildExecutor): Promise<void> {
    job.state = 'running'
    this.#append(job, 'system', `build started: ${job.instanceId}`)
    const pending: Record<'stdout' | 'stderr', string> = { stdout: '', stderr: '' }
    const flushStream = (stream: 'stdout' | 'stderr', final: boolean): void => {
      const parts = pending[stream].split(/\r?\n/)
      const rest = parts.pop() ?? ''
      for (const line of parts) if (line !== '') this.#append(job, stream, line)
      pending[stream] = final ? '' : rest
      if (final && rest !== '') this.#append(job, stream, rest)
    }
    try {
      const result = await local.run(job.instanceId, (chunk) => {
        pending[chunk.stream] += chunk.text
        flushStream(chunk.stream, false)
      })
      flushStream('stdout', true)
      flushStream('stderr', true)
      job.state = 'succeeded'
      job.exitCode = 0
      job.releaseId = result.releaseId
      job.manifestDigest = result.manifestDigest
      this.#append(job, 'system', `build complete release=${result.releaseId}`)
    } catch (error) {
      flushStream('stdout', true)
      flushStream('stderr', true)
      job.state = 'failed'
      job.exitCode = 1
      job.error = error instanceof DeploymentError
        ? { code: error.code, message: error.message }
        : { code: 'DEPLOYMENT_BUILD_FAILED', message: error instanceof Error ? error.message : String(error) }
      this.#append(job, 'stderr', `build failed ${job.error.code}: ${job.error.message}`)
    } finally {
      job.finishedAt = new Date().toISOString()
      this.#running.delete(job.instanceId)
      const frame = this.#doneFrame(job)
      for (const subscriber of [...job.subscribers]) {
        job.subscribers.delete(subscriber)
        subscriber.onDone(frame)
      }
    }
  }

  #append(job: JobRecord, stream: BuildLogLine['stream'], line: string): void {
    const entry: BuildLogLine = { line, ts: new Date().toISOString(), stream }
    job.lines.push(entry)
    if (job.lines.length > MAX_LINES) job.lines.splice(0, job.lines.length - MAX_LINES)
    for (const subscriber of job.subscribers) subscriber.onLine(entry)
  }

  #linesOf(job: JobRecord): readonly BuildLogLine[] {
    if (this.#config.local !== undefined) return job.lines
    return this.#readQueueLog(job).lines
  }

  #readQueueLog(job: JobRecord): { lines: readonly BuildLogLine[]; done: BuildDoneFrame | null } {
    const path = join(this.#config.logDir, `${job.jobId}.jsonl`)
    if (!existsSync(path)) return { lines: [], done: null }
    const raw = readFileSync(path, 'utf8')
    const lines: BuildLogLine[] = []
    for (const text of raw.split('\n')) {
      if (text.trim() === '') continue
      try {
        const entry = JSON.parse(text) as BuildLogLine & { event?: string; exitCode?: number }
        if (entry.event === 'done') {
          const failed = (entry.exitCode ?? 1) !== 0
          job.state = failed ? 'failed' : 'succeeded'
          job.exitCode = entry.exitCode ?? null
          job.finishedAt ??= entry.ts
          this.#running.delete(job.instanceId)
        } else if (typeof entry.line === 'string') {
          lines.push({ line: entry.line, ts: entry.ts, stream: entry.stream })
          if (job.state === 'queued') job.state = 'running'
        }
      } catch {
        // Ignore a partially written trailing line.
      }
    }
    return { lines, done: null }
  }

  #require(jobId: string): JobRecord {
    const job = this.#jobs.get(jobId)
    if (job === undefined) {
      throw new DeploymentError('DEPLOYMENT_RELEASE_NOT_FOUND', `build job ${jobId} does not exist`)
    }
    return job
  }

  #snapshot(job: JobRecord): BuildJobSnapshot {
    // Read first: queue mode derives state from the log file.
    const lines = this.#linesOf(job)
    return {
      jobId: job.jobId,
      instanceId: job.instanceId,
      state: job.state,
      startedAt: job.startedAt,
      ...(job.finishedAt === undefined ? {} : { finishedAt: job.finishedAt }),
      ...(job.releaseId === undefined ? {} : { releaseId: job.releaseId }),
      ...(job.manifestDigest === undefined ? {} : { manifestDigest: job.manifestDigest }),
      lines,
    }
  }

  #doneFrame(job: JobRecord): BuildDoneFrame {
    return {
      event: 'done',
      state: job.state === 'succeeded' ? 'succeeded' : 'failed',
      exitCode: job.exitCode,
      ...(job.releaseId === undefined ? {} : { releaseId: job.releaseId }),
      ...(job.manifestDigest === undefined ? {} : { manifestDigest: job.manifestDigest }),
      ...(job.error === undefined ? {} : { error: job.error }),
    }
  }

  #prune(): void {
    if (this.#jobs.size <= MAX_JOBS) return
    for (const [id, job] of this.#jobs) {
      if (job.state === 'queued' || job.state === 'running') continue
      this.#jobs.delete(id)
      if (this.#jobs.size <= MAX_JOBS) return
    }
  }
}

/** Probe Docker from this process. */
async function defaultDockerProbe(): Promise<DockerProbe> {
  const { execFile } = await import('node:child_process')
  return await new Promise<DockerProbe>((resolvePromise) => {
    execFile('docker', ['version', '--format', '{{.Server.Version}}'], { timeout: 10_000 }, (error, stdout) => {
      if (error !== null) {
        resolvePromise({ available: false, detail: error.message.includes('ENOENT') ? 'docker CLI is not installed in this process' : `docker daemon is not reachable: ${error.message.trim()}` })
        return
      }
      resolvePromise({ available: true, detail: `server ${stdout.trim()}` })
    })
  })
}
