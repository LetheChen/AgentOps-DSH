/**
 * Root deployment plugin.
 * @module @agentops/dsh-deployment/dsh
 */

import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { Service, type Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import { CapabilityStore } from '@agentops/dsh-capability'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'

import { ArtifactBuildService } from './build.ts'
import { BuildJobService } from './build-job.ts'
import { SubprocessLocalCommandRunner } from './local-runner.ts'
import { DeploymentService } from './service.ts'
import { DeploymentStore } from './store.ts'
import { ReleaseApi } from './release-api.ts'
import { Ssh2DeploymentTransport, type DeploymentTransport } from './transport.ts'

export const name = 'agentops-deployment'

export const inject: string[] = []

/** Root plugin configuration. */
export interface DeploymentPluginConfig {
  readonly dbPath?: string
  readonly capabilityDbPath?: string
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    deployment: DeploymentRuntime
  }
}

/** Root-owned deployment journal and capability store. */
export class DeploymentRuntime extends Service {
  /** Durable release journal. */
  readonly journal: DeploymentStore
  /** Capability center store used to resolve deployment and SSH instances. */
  readonly capabilityStore: CapabilityStore
  /** SSH transport used for all remote release operations. */
  readonly transport: DeploymentTransport

  /**
   * @param ctx - root context.
   * @param journal - durable release journal.
   * @param capabilityStore - capability center store.
   * @param transport - SSH release transport.
   */
  constructor(ctx: Context, journal: DeploymentStore, capabilityStore: CapabilityStore, transport: DeploymentTransport) {
    super(ctx, 'deployment')
    this.journal = journal
    this.capabilityStore = capabilityStore
    this.transport = transport
  }
}

/**
 * Resolve the deployment journal path from config, environment, or the default home directory.
 * @param config - plugin config.
 * @returns deployment journal path.
 */
export function resolveDeploymentDbPath(config: DeploymentPluginConfig = {}): string {
  return config.dbPath?.trim() || process.env.AGENTOPS_DEPLOYMENT_DB?.trim() || dshHomePath('agentops', 'deployment.db')
}

/**
 * Mount the deployment journal and capability store.
 * @param ctx - root context.
 * @param config - database path overrides.
 */
export function apply(ctx: Context, config: DeploymentPluginConfig = {}): void {
  const dbPath = resolveDeploymentDbPath(config)
  mkdirSync(dirname(dbPath), { recursive: true })
  const db = new DatabaseSync(dbPath)
  const journal = new DeploymentStore(db)
  const capabilityStore = new CapabilityStore(
    config.capabilityDbPath?.trim() || dshHomePath('agentops', 'capabilities.db'),
  )
  new DeploymentRuntime(ctx, journal, capabilityStore, new Ssh2DeploymentTransport())
  const runCommandTemplate = process.env.AGENTOPS_BUILD_RUN_COMMAND?.trim()
  ctx.inject(['connection', 'subprocess'], (connectionCtx) => {
    const transport = new Ssh2DeploymentTransport()
    const deployment = new DeploymentService(journal, capabilityStore, transport)
    // Source mode runs on the host, so the build executes in-process against
    // the same Docker daemon the user already started.
    const artifactBuild = new ArtifactBuildService(capabilityStore, new SubprocessLocalCommandRunner(connectionCtx.subprocess))
    const builds = new BuildJobService({
      queueDir: dshHomePath('agentops', 'build-queue'),
      logDir: dshHomePath('agentops', 'build-logs'),
      local: {
        run: async (instanceId, onOutput) => {
          const result = await artifactBuild.build({ agentPreset: 'build_operator', instanceId, onOutput })
          return { releaseId: result.releaseId, manifestDigest: result.manifestDigest }
        },
      },
      ...(runCommandTemplate === undefined || runCommandTemplate === '' ? {} : { runCommandTemplate }),
    })
    const api = new ReleaseApi(deployment, builds)
    registerReleaseRoutes(connectionCtx, api)
    registerBuildStreamRoute(connectionCtx, builds)
  })
  ctx.effect(() => () => {
    db.close()
    capabilityStore.close()
  })
}

/**
 * Register the owner-only one-click release routes.
 * @param ctx - context carrying Connection.
 * @param api - release API sharing the deployment journal.
 */
export function registerReleaseRoutes(ctx: Context, api: ReleaseApi): void {
  for (const action of ['plan', 'release', 'status', 'build', 'build-status', 'build-latest', 'build-docker'] as const) {
    ctx.effect(() => ctx.connection.fetch.register({
      path: `/api/agentops/deployment/${action}`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request: Request) => {
        let body: unknown
        try {
          body = await request.json()
        } catch {
          return json({ status: 400, body: { ok: false, error: { code: 'invalid_request', message: 'body is not JSON' } } })
        }
        return json(await api.handle(action, body, true))
      },
    }), `agentops-deployment: /api/agentops/deployment/${action}`)
  }
}

/**
 * Register the SSE build log stream.
 *
 * The route is exact, so the job id travels in the query string. Every frame
 * is a JSON payload prefixed with `data: `; the final frame is `{event:"done"}`.
 *
 * @param ctx - context carrying Connection.
 * @param builds - build jobs owning the log buffers.
 */
export function registerBuildStreamRoute(ctx: Context, builds: BuildJobService): void {
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/agentops/deployment/build-stream',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: (request: Request) => {
      const jobId = new URL(request.url).searchParams.get('job_id')?.trim() ?? ''
      if (jobId === '') {
        return Promise.resolve(json({ status: 400, body: { ok: false, error: { code: 'invalid_request', message: 'job_id is required' } } }))
      }
      const encoder = new TextEncoder()
      const abort = new AbortController()
      request.signal.addEventListener('abort', () =>{  abort.abort() }, { once: true })
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const send = (payload: unknown): void => {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
          }
          let closed = false
          const close = (): void => {
            if (closed) return
            closed = true
            try { controller.close() } catch { /* already closed */ }
          }
          abort.signal.addEventListener('abort', close, { once: true })
          try {
            builds.subscribe(
              jobId,
              (line) => { if (!closed) send(line) },
              (frame) => { if (!closed) { send(frame); close() } },
              abort.signal,
            )
          } catch (error) {
            send({ event: 'error', message: error instanceof Error ? error.message : String(error) })
            close()
          }
        },
        cancel() { abort.abort() },
      })
      return Promise.resolve(new Response(stream, {
        status: 200,
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
          'x-accel-buffering': 'no',
        },
      }))
    },
  }), 'agentops-deployment: build log SSE')
}

function json(result: { readonly status: number; readonly body: unknown }): Response {
  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}
