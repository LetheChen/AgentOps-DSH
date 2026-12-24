/**
 * Hosting-instance administration: draft, create, bind, and verify the
 * artifact-build and deployment capability instances that make one project
 * buildable and releasable.
 *
 * This service owns no production mutation. `verify` is the read-only
 * `DeploymentService.plan` call; release and rollback stay on the deploy
 * operator preset.
 *
 * @module @agentops/dsh-deployment/hosting
 */

import { parseArtifactBuildConfig, parseDeploymentConfig } from './config.ts'
import type { DeploymentService } from './service.ts'
import { DeploymentError } from './types.ts'

/** Capability ids owned by the hosting workflow. */
export const ARTIFACT_BUILD_CAPABILITY_ID = 'artifact-build'
/** Capability id of a deployment instance. */
export const DEPLOYMENT_CAPABILITY_ID = 'deployment'
/** Capability id of an SSH instance. */
export const SSH_CAPABILITY_ID = 'ssh'

/** One requested instance to create. */
export interface HostingInstanceDraft {
  readonly kind: 'build' | 'deployment'
  readonly instanceId: string
  readonly name: string
  readonly config: Readonly<Record<string, unknown>>
  /** Defaults to disabled so a draft cannot be used before verification. */
  readonly status?: 'enabled' | 'disabled'
}

/** Normalized draft accepted by `create`. */
export interface HostingDraftResult {
  readonly kind: 'build' | 'deployment'
  readonly instanceId: string
  readonly name: string
  readonly capabilityId: string
  readonly config: Readonly<Record<string, unknown>>
  readonly warnings: readonly string[]
}

/** Result of creating both instances and their bindings. */
export interface HostingCreateResult {
  readonly buildInstanceId: string
  readonly deploymentInstanceId: string
  readonly created: readonly string[]
  readonly bindings: Readonly<Record<string, readonly string[]>>
}

/** Result of binding presets to instances. */
export interface HostingBindResult {
  readonly bindings: Readonly<Record<string, readonly string[]>>
}

/** Result of the read-only hosting verification. */
export interface HostingVerifyResult {
  readonly instanceId: string
  readonly releaseId: string
  readonly manifestDigest: string
  readonly steps: readonly string[]
}

/** Minimal capability store surface this service needs. */
export interface HostingCapabilityStore {
  getInstance(instanceId: string): {
    readonly instanceId: string
    readonly capabilityId: string
    readonly name: string
    readonly status: string
    readonly config: Readonly<Record<string, unknown>>
  } | null
  saveInstance(input: {
    readonly instanceId?: string
    readonly capabilityId: string
    readonly name: string
    readonly config: Readonly<Record<string, unknown>>
    readonly status?: 'enabled' | 'disabled'
  }, actor?: string): unknown
  replaceBindings(
    agentPreset: string,
    bindings: readonly { readonly capabilityId: string; readonly instanceId: string; readonly enabled: boolean }[],
    actor?: string,
  ): readonly unknown[]
  listBindings(agentPreset: string): readonly {
    readonly capabilityId: string
    readonly instanceId: string
    readonly enabled: boolean
  }[]
}

const INSTANCE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

/**
 * Whether an id is safe to use as a capability instance id.
 * @param value - candidate id.
 * @returns true when the id uses only allowed characters.
 */
export function isHostingInstanceId(value: string): boolean {
  return INSTANCE_ID.test(value)
}

/**
 * Normalize one draft and validate its configuration without touching the store.
 *
 * @param draft - requested instance.
 * @returns the validated draft plus warnings.
 */
export function normalizeHostingDraft(draft: HostingInstanceDraft): HostingDraftResult {
  if (!isHostingInstanceId(draft.instanceId)) {
    throw new DeploymentError('DEPLOYMENT_CONFIG_INVALID', `invalid instance id: ${draft.instanceId}`, {
      action: 'Use letters, digits, dot, underscore or hyphen, starting with a letter or digit.',
    })
  }
  if (draft.name.trim() === '') {
    throw new DeploymentError('DEPLOYMENT_CONFIG_INVALID', 'instance name is required')
  }
  if (draft.kind === 'build') {
    parseArtifactBuildConfig(draft.config, draft.instanceId)
    return {
      kind: 'build',
      instanceId: draft.instanceId,
      name: draft.name.trim(),
      capabilityId: ARTIFACT_BUILD_CAPABILITY_ID,
      config: draft.config,
      warnings: [],
    }
  }
  parseDeploymentConfig(draft.config, draft.instanceId)
  const warnings = draft.status === 'enabled'
    ? ['deployment instances should stay disabled until verify passes']
    : []
  return {
    kind: 'deployment',
    instanceId: draft.instanceId,
    name: draft.name.trim(),
    capabilityId: DEPLOYMENT_CAPABILITY_ID,
    config: draft.config,
    warnings,
  }
}

/**
 * Create the build and deployment instances for one project and bind them to
 * the operator presets. Instances are written disabled; `enable` is a separate
 * decision after verification.
 */
export class HostingService {
  readonly #capabilities: HostingCapabilityStore
  readonly #deployment: DeploymentService

  /**
   * @param capabilities - capability store that owns instance rows.
   * @param deployment - read-only verification path.
   */
  constructor(capabilities: HostingCapabilityStore, deployment: DeploymentService) {
    this.#capabilities = capabilities
    this.#deployment = deployment
  }

  /**
   * Validate both drafts, persist them as disabled instances, and bind them.
   *
   * @param build - artifact-build instance draft.
   * @param deployment - deployment instance draft.
   * @returns created ids and the resulting bindings.
   */
  create(build: HostingInstanceDraft, deployment: HostingInstanceDraft): HostingCreateResult {
    if (build.kind !== 'build') throw new DeploymentError('DEPLOYMENT_CONFIG_INVALID', 'build draft must have kind=build')
    if (deployment.kind !== 'deployment') throw new DeploymentError('DEPLOYMENT_CONFIG_INVALID', 'deployment draft must have kind=deployment')
    const normalizedBuild = normalizeHostingDraft(build)
    const normalizedDeployment = normalizeHostingDraft(deployment)

    const sshInstanceId = text(normalizedDeployment.config.sshInstanceId)
    const ssh = this.#capabilities.getInstance(sshInstanceId)
    if (ssh === null || ssh.capabilityId !== SSH_CAPABILITY_ID) {
      throw new DeploymentError('DEPLOYMENT_SSH_AUTH_FAILED', `SSH instance ${sshInstanceId} does not exist`, {
        action: 'Create the SSH connector in the capability center first; hosting never creates SSH instances.',
      })
    }

    this.#capabilities.saveInstance({
      instanceId: normalizedBuild.instanceId,
      capabilityId: normalizedBuild.capabilityId,
      name: normalizedBuild.name,
      config: normalizedBuild.config,
      status: 'disabled',
    }, 'hosting_operator')
    this.#capabilities.saveInstance({
      instanceId: normalizedDeployment.instanceId,
      capabilityId: normalizedDeployment.capabilityId,
      name: normalizedDeployment.name,
      config: normalizedDeployment.config,
      status: 'disabled',
    }, 'hosting_operator')

    this.#replaceBindings(normalizedBuild.instanceId, normalizedDeployment.instanceId, sshInstanceId, false)
    return {
      buildInstanceId: normalizedBuild.instanceId,
      deploymentInstanceId: normalizedDeployment.instanceId,
      created: [normalizedBuild.instanceId, normalizedDeployment.instanceId],
      bindings: {
        build_operator: [normalizedBuild.instanceId],
        deploy_operator: [normalizedDeployment.instanceId, sshInstanceId],
      },
    }
  }

  /**
   * Bind the build instance to `build_operator` and the deployment plus SSH
   * instances to `deploy_operator`, replacing each preset's binding set.
   *
   * @param buildInstanceId - artifact-build instance.
   * @param deploymentInstanceId - deployment instance.
   * @param sshInstanceId - SSH instance referenced by the deployment config.
   * @returns the resulting bindings.
   */
  bind(buildInstanceId: string, deploymentInstanceId: string, sshInstanceId: string): HostingBindResult {
    this.#replaceBindings(buildInstanceId, deploymentInstanceId, sshInstanceId, true)
    return {
      bindings: {
        build_operator: [buildInstanceId],
        deploy_operator: [deploymentInstanceId, sshInstanceId],
      },
    }
  }

  #replaceBindings(
    buildInstanceId: string,
    deploymentInstanceId: string,
    sshInstanceId: string,
    enabled: boolean,
  ): void {
    this.#capabilities.replaceBindings('build_operator', [
      { capabilityId: ARTIFACT_BUILD_CAPABILITY_ID, instanceId: buildInstanceId, enabled },
    ], 'hosting_operator')
    this.#capabilities.replaceBindings('deploy_operator', [
      { capabilityId: DEPLOYMENT_CAPABILITY_ID, instanceId: deploymentInstanceId, enabled },
      { capabilityId: SSH_CAPABILITY_ID, instanceId: sshInstanceId, enabled },
    ], 'hosting_operator')
  }

  /**
   * Enable one hosting instance after its verification passed.
   *
   * @param instanceId - instance to enable.
   * @returns nothing.
   */
  enable(instanceId: string): void {
    this.#enable(instanceId)
    const instance = this.#capabilities.getInstance(instanceId)
    if (instance?.capabilityId === DEPLOYMENT_CAPABILITY_ID) {
      const sshInstanceId = text(instance.config.sshInstanceId)
      this.#capabilities.replaceBindings('deploy_operator', [
        { capabilityId: DEPLOYMENT_CAPABILITY_ID, instanceId, enabled: true },
        { capabilityId: SSH_CAPABILITY_ID, instanceId: sshInstanceId, enabled: true },
      ], 'hosting_operator')
    } else if (instance?.capabilityId === ARTIFACT_BUILD_CAPABILITY_ID) {
      this.#capabilities.replaceBindings('build_operator', [
        { capabilityId: ARTIFACT_BUILD_CAPABILITY_ID, instanceId, enabled: true },
      ], 'hosting_operator')
    }
  }

  #enable(instanceId: string): void {
    const instance = this.#capabilities.getInstance(instanceId)
    if (instance === null) throw new DeploymentError('DEPLOYMENT_INSTANCE_NOT_FOUND', `instance ${instanceId} does not exist`)
    if (instance.capabilityId === DEPLOYMENT_CAPABILITY_ID) parseDeploymentConfig(instance.config, instanceId)
    else parseArtifactBuildConfig(instance.config, instanceId)
    this.#capabilities.saveInstance({
      instanceId,
      capabilityId: instance.capabilityId,
      name: instance.name,
      config: instance.config,
      status: 'enabled',
    }, 'hosting_operator')
  }

  /**
   * Run the read-only deployment plan for a hosting instance.
   *
   * @param instanceId - deployment instance to verify.
   * @returns the plan evidence.
   */
  async verify(instanceId: string): Promise<HostingVerifyResult> {
    const instance = this.#capabilities.getInstance(instanceId)
    if (instance === null || instance.capabilityId !== DEPLOYMENT_CAPABILITY_ID) {
      throw new DeploymentError('DEPLOYMENT_INSTANCE_NOT_FOUND', `deployment instance ${instanceId} does not exist`)
    }
    const wasEnabled = instance.status === 'enabled'
    if (!wasEnabled) {
      this.#capabilities.saveInstance({
        instanceId,
        capabilityId: instance.capabilityId,
        name: instance.name,
        config: instance.config,
        status: 'enabled',
      }, 'hosting_operator')
    }
    try {
      const plan = await this.#deployment.plan({
        agentPreset: 'hosting_operator',
        instanceId,
        mode: 'update',
      })
      return {
        instanceId: plan.instanceId,
        releaseId: plan.manifest.releaseId,
        manifestDigest: plan.manifestDigest,
        steps: [...plan.steps],
      }
    } finally {
      if (!wasEnabled) {
        this.#capabilities.saveInstance({
          instanceId,
          capabilityId: instance.capabilityId,
          name: instance.name,
          config: instance.config,
          status: 'disabled',
        }, 'hosting_operator')
      }
    }
  }
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}
