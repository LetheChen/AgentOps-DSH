#!/usr/bin/env node
/**
 * Host-side image build agent.
 *
 * The Web container has no Docker CLI and no Docker socket, so builds run on
 * the Windows/macOS/Linux host that does. This agent watches a queue directory
 * shared with the container, resolves the artifact-build instance from the
 * capability database, runs the configured command, and appends structured
 * JSONL log lines the container can tail for SSE delivery.
 *
 * Modes:
 *   --check   verify host readiness (Docker reachable, queue writable) and exit
 *   (default) run every queued job once, then exit
 *   --watch   keep watching (opt-in; no long-running service by default)
 */

import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
const agentopsDir = join(dshHome, 'agentops')
const queueDir = process.env.AGENTOPS_BUILD_QUEUE_DIR?.trim() || join(agentopsDir, 'build-queue')
const logDir = process.env.AGENTOPS_BUILD_LOG_DIR?.trim() || join(agentopsDir, 'build-logs')
const dbPath = join(agentopsDir, 'capabilities.db')
const checkOnly = process.argv.includes('--check')
const watch = process.argv.includes('--watch')

const heartbeatFile = join(agentopsDir, 'build-agent-heartbeat.json')
mkdirSync(queueDir, { recursive: true })
mkdirSync(logDir, { recursive: true })

/** Publish liveness plus Docker reachability for the Web panel. */
async function writeHeartbeat() {
  const { execFile } = await import('node:child_process')
  const probe = await new Promise((resolvePromise) => {
    execFile('docker', ['version', '--format', '{{.Server.Version}}'], { timeout: 10_000 }, (error, stdout) => {
      resolvePromise(error === null
        ? { dockerAvailable: true, dockerDetail: `server ${stdout.trim()}` }
        : { dockerAvailable: false, dockerDetail: error.message.trim() })
    })
  })
  writeFileSync(heartbeatFile, JSON.stringify({ ...probe, pid: process.pid, at: new Date().toISOString() }))
}

/** Append one structured line to the job log. */
function logLine(jobId, stream, line) {
  appendFileSync(join(logDir, `${jobId}.jsonl`), `${JSON.stringify({ line, ts: new Date().toISOString(), stream })}\n`)
}

/** Read one artifact-build instance config from the capability database. */
function readBuildConfig(instanceId) {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const row = db.prepare('SELECT config_json FROM capability_instances WHERE instance_id = ?').get(instanceId)
    if (row === undefined) throw new Error(`artifact-build instance ${instanceId} does not exist`)
    return JSON.parse(row.config_json)
  } finally {
    db.close()
  }
}

/** Run one queued job to completion. */
async function runJob(jobId, instanceId) {
  const logPath = join(logDir, `${jobId}.jsonl`)
  try {
    const config = readBuildConfig(instanceId)
    const cwd = resolve(config.localRoot, config.cwd ?? '.')
    logLine(jobId, 'system', `host build started: ${instanceId}`)
    logLine(jobId, 'system', `cwd=${cwd}`)
    const [command, ...args] = config.command
    const child = spawn(command, args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, windowsHide: true })
    const forward = (stream, chunk) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        if (line !== '') logLine(jobId, stream, line)
      }
    }
    child.stdout.on('data', chunk => forward('stdout', chunk))
    child.stderr.on('data', chunk => forward('stderr', chunk))
    const timer = setTimeout(() => child.kill('SIGTERM'), config.timeoutMs ?? 1_800_000)
    const code = await new Promise((resolvePromise) => {
      child.on('exit', (exitCode, signal) => resolvePromise(exitCode ?? (signal === null ? null : 1)))
      child.on('error', (error) => { logLine(jobId, 'stderr', `spawn failed: ${error.message}`); resolvePromise(127) })
    })
    clearTimeout(timer)
    appendFileSync(logPath, `${JSON.stringify({ event: 'done', exitCode: code, ts: new Date().toISOString() })}\n`)
  } catch (error) {
    logLine(jobId, 'stderr', `build failed: ${error instanceof Error ? error.message : String(error)}`)
    appendFileSync(logPath, `${JSON.stringify({ event: 'done', exitCode: 1, ts: new Date().toISOString() })}\n`)
  }
}

/** Claim and run every queued request file. */
async function drain() {
  const pending = readdirSync(queueDir).filter(name => name.endsWith('.json'))
  for (const name of pending) {
    const source = join(queueDir, name)
    const claimed = join(queueDir, `${name}.running`)
    try {
      renameSync(source, claimed)
    } catch {
      continue
    }
    try {
      const request = JSON.parse(readFileSync(claimed, 'utf8'))
      console.log(`[host-build-agent] running ${request.jobId} (${request.instanceId})`)
      await runJob(request.jobId, request.instanceId)
    } finally {
      rmSync(claimed, { force: true })
    }
  }
}

async function main() {
  if (checkOnly) {
    await writeHeartbeat()
    const heartbeat = JSON.parse(readFileSync(heartbeatFile, 'utf8'))
    console.log(JSON.stringify(heartbeat))
    process.exit(heartbeat.dockerAvailable === true ? 0 : 1)
  }
  console.log(`[host-build-agent] draining ${queueDir}`)
  await drain()
  await writeHeartbeat()
  if (!watch) return
  console.log('[host-build-agent] watch mode; press Ctrl+C to stop')
  for (;;) {
    await new Promise(resolvePromise => setTimeout(resolvePromise, 3000))
    await drain()
    await writeHeartbeat()
  }
}

await main()
