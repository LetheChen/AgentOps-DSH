/**
 * Owner-only HTTP surface for the one-click release path.
 *
 * The page performs `plan` first; that response carries a short-lived,
 * single-use approval token bound to the instance and the manifest digest.
 * `release` refuses without that token and re-checks the digest before any
 * remote mutation. No model turn participates in this path.
 *
 * @module @agentops/dsh-deployment/release-api
 */

import { randomUUID } from 'node:crypto'

import type { BuildJobService } from './build-job.ts'
import type {
  DeploymentActionResult,
  DeploymentPlanResult,
  DeploymentRequest,
} from './service.ts'
import type { DeploymentStatus } from './types.ts'
import { DeploymentError } from './types.ts'

/**
 * Deployment operations the one-click release surface consumes.
 *
 * The release path needs a plan, a release, and a status read; the rest of
 * `DeploymentService` stays owned by the deployment package.
 */
export interface ReleaseOperations {
  plan(request: DeploymentRequest): Promise<DeploymentPlanResult>
  release(request: DeploymentRequest): Promise<DeploymentActionResult>
  status(request: DeploymentRequest): Promise<DeploymentStatus & { readonly liveImageId: string | null }>
}

/** Prefix below the connection `/api` channel. */
export const RELEASE_ENDPOINT_PREFIX = 'agentops/deployment'

/** One approval token and its binding. */
interface ApprovalGrant {
  readonly instanceId: string
  readonly manifestDigest: string
  readonly expiresAt: number
}

/** Token lifetime. Short enough that a stale page cannot release. */
const TOKEN_TTL_MS = 10 * 60 * 1000

/** Request body accepted by the plan route. */
export interface ReleasePlanBody {
  readonly deployment_instance_id?: unknown
  readonly mode?: unknown
}

/** Request body accepted by the release route. */
export interface ReleaseExecuteBody extends ReleasePlanBody {
  readonly approval_token?: unknown
}

/** Result returned to the page. */
export type ReleaseApiResult =
  | { readonly status: number; readonly body: unknown }

/**
 * Serve the deterministic one-click deployment endpoints.
 *
 * Routes:
 * - `POST /api/agentops/deployment/plan`
 * - `POST /api/agentops/deployment/release`
 * - `POST /api/agentops/deployment/status`
 */
export class ReleaseApi {
  readonly #service: ReleaseOperations
  readonly #builds: BuildJobService | undefined
  readonly #grants = new Map<string, ApprovalGrant>()

  /**
   * @param service - deployment service shared with the Agent tools.
   * @param builds - optional build jobs for the image build endpoint.
   */
  constructor(service: ReleaseOperations, builds?: BuildJobService) {
    this.#service = service
    this.#builds = builds
  }

  /**
   * Handle one request below the release prefix.
   * @param action - `plan`, `release`, or `status`.
   * @param body - parsed JSON body.
   * @param owner - whether the transport authenticated the owner.
   * @returns the HTTP status and JSON body.
   */
  async handle(action: string, body: unknown, owner: boolean): Promise<ReleaseApiResult> {
    if (!owner) return { status: 403, body: { error: { code: 'forbidden', message: 'owner only' } } }
    try {
      switch (action) {
        case 'plan': return await this.#plan(body)
        case 'release': return await this.#release(body)
        case 'status': return await this.#status(body)
        case 'build': return this.#startBuild(body)
        case 'build-status': return this.#buildStatus(body)
        case 'build-latest': return this.#latestBuild(body)
        case 'build-docker': return await this.#buildDocker()
        default: return { status: 404, body: { error: { code: 'not_found', message: `unknown action ${action}` } } }
      }
    } catch (error) {
      return failure(error)
    }
  }

  async #plan(body: unknown): Promise<ReleaseApiResult> {
    const request = requestOf(body)
    const plan = await this.#service.plan({
      agentPreset: 'deploy_operator',
      instanceId: request.instanceId,
      mode: request.mode,
    })
    const token = randomUUID()
    this.#grants.set(token, {
      instanceId: plan.instanceId,
      manifestDigest: plan.manifestDigest,
      expiresAt: Date.now() + TOKEN_TTL_MS,
    })
    this.#prune()
    return {
      status: 200,
      body: {
        ok: true,
        instance_id: plan.instanceId,
        release_id: plan.manifest.releaseId,
        manifest_digest: plan.manifestDigest,
        steps: [...plan.steps],
        approval_token: token,
        approval_expires_at: new Date(Date.now() + TOKEN_TTL_MS).toISOString(),
      },
    }
  }

  async #release(body: unknown): Promise<ReleaseApiResult> {
    const request = requestOf(body)
    const token = typeof (body as { approval_token?: unknown }).approval_token === 'string'
      ? (body as { approval_token: string }).approval_token
      : ''
    const grant = this.#grants.get(token)
    if (grant === undefined) {
      throw new DeploymentError('DEPLOYMENT_APPROVAL_REQUIRED', 'approval token is missing or unknown', {
        action: 'Run plan again and confirm the fresh release.',
      })
    }
    if (grant.expiresAt < Date.now()) {
      this.#grants.delete(token)
      throw new DeploymentError('DEPLOYMENT_APPROVAL_DENIED', 'approval token expired', {
        action: 'Run plan again and confirm the fresh release.',
      })
    }
    if (grant.instanceId !== request.instanceId) {
      throw new DeploymentError('DEPLOYMENT_APPROVAL_DENIED', 'approval token belongs to another instance')
    }
    // The token is single-use even when the release fails, so a retry has to
    // re-plan and re-confirm against a freshly verified manifest.
    this.#grants.delete(token)
    const fresh = await this.#service.plan({
      agentPreset: 'deploy_operator',
      instanceId: request.instanceId,
      mode: request.mode,
    })
    if (fresh.manifestDigest !== grant.manifestDigest) {
      throw new DeploymentError('DEPLOYMENT_MANIFEST_INVALID', 'manifest changed after approval', {
        action: 'Review the new manifest and run plan again.',
      })
    }
    const result = await this.#service.release({
      agentPreset: 'deploy_operator',
      instanceId: request.instanceId,
      mode: request.mode,
    })
    return { status: 200, body: { ok: true, ...result } }
  }

  async #status(body: unknown): Promise<ReleaseApiResult> {
    const request = requestOf(body)
    const result = await this.#service.status({
      agentPreset: 'deploy_operator',
      instanceId: request.instanceId,
    })
    return {
      status: 200,
      body: {
        ok: true,
        instance_id: request.instanceId,
        current: result.current,
        previous_healthy: result.previousHealthy,
        live_image_id: result.liveImageId,
        journal: result.journal,
      },
    }
  }

  #latestBuild(body: unknown): ReleaseApiResult {
    const builds = this.#requireBuilds()
    const row = typeof body === 'object' && body !== null ? body as Record<string, unknown> : {}
    const instanceId = typeof row.build_instance_id === 'string' ? row.build_instance_id.trim() : ''
    if (instanceId === '') {
      throw new DeploymentError('DEPLOYMENT_CONFIG_INVALID', 'build_instance_id is required')
    }
    return { status: 200, body: { ok: true, snapshot: builds.latest(instanceId) } }
  }

  #startBuild(body: unknown): ReleaseApiResult {
    const builds = this.#requireBuilds()
    const row = typeof body === 'object' && body !== null ? body as Record<string, unknown> : {}
    const instanceId = typeof row.build_instance_id === 'string' ? row.build_instance_id.trim() : ''
    if (instanceId === '') {
      throw new DeploymentError('DEPLOYMENT_CONFIG_INVALID', 'build_instance_id is required')
    }
    const snapshot = builds.start(instanceId)
    return { status: 202, body: { ok: true, ...snapshot } }
  }

  #buildStatus(body: unknown): ReleaseApiResult {
    const builds = this.#requireBuilds()
    const row = typeof body === 'object' && body !== null ? body as Record<string, unknown> : {}
    const jobId = typeof row.job_id === 'string' ? row.job_id.trim() : ''
    if (jobId === '') throw new DeploymentError('DEPLOYMENT_CONFIG_INVALID', 'job_id is required')
    return { status: 200, body: { ok: true, ...builds.read(jobId) } }
  }

  async #buildDocker(): Promise<ReleaseApiResult> {
    const builds = this.#requireBuilds()
    const probe = await builds.dockerStatus()
    return { status: 200, body: { ok: true, ...probe } }
  }

  #requireBuilds(): BuildJobService {
    if (this.#builds === undefined) {
      throw new DeploymentError('DEPLOYMENT_UNSUPPORTED', 'build jobs are not mounted')
    }
    return this.#builds
  }

  #prune(): void {
    const now = Date.now()
    for (const [token, grant] of this.#grants) {
      if (grant.expiresAt < now) this.#grants.delete(token)
    }
  }
}

function requestOf(body: unknown): { readonly instanceId: string; readonly mode: 'update' | 'first_install' } {
  const row = typeof body === 'object' && body !== null ? body as Record<string, unknown> : {}
  const instanceId = typeof row.deployment_instance_id === 'string' ? row.deployment_instance_id.trim() : ''
  if (instanceId === '') {
    throw new DeploymentError('DEPLOYMENT_CONFIG_INVALID', 'deployment_instance_id is required')
  }
  const mode = row.mode === 'first_install' ? 'first_install' : 'update'
  return { instanceId, mode }
}

function failure(error: unknown): ReleaseApiResult {
  if (error instanceof DeploymentError) {
    return {
      status: error.code === 'DEPLOYMENT_APPROVAL_REQUIRED' || error.code === 'DEPLOYMENT_APPROVAL_DENIED' ? 403 : 400,
      body: { ok: false, error: { code: error.code, message: error.message } },
    }
  }
  return {
    status: 500,
    body: { ok: false, error: { code: 'DEPLOYMENT_INTERNAL_ERROR', message: error instanceof Error ? error.message : String(error) } },
  }
}
