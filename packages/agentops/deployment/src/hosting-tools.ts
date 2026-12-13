/**
 * Model-facing hosting-administration tools.
 *
 * These tools create and verify capability instances; they never release to
 * production. They are mounted only on the `hosting_operator` preset.
 *
 * @module @agentops/dsh-deployment/hosting-tools
 */

import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { snapshotJsonValue } from '@deepseek-ai/dsh-util-values'

import { HostingService, normalizeHostingDraft, type HostingInstanceDraft } from './hosting.ts'
import { DeploymentError } from './types.ts'

/** Tool names registered by the hosting plugin. */
export const HOSTING_TOOL_NAMES = [
  'deployment_instance_draft',
  'deployment_instance_create',
  'deployment_instance_bind',
  'deployment_instance_verify',
] as const

/** Shared JSON object schema. */
const OBJECT = { type: 'json' } as const

/**
 * Build the draft tool: validates both instance configs without writing.
 * @param _service - hosting service, unused because the draft tool validates without writing.
 * @returns the draft tool.
 */
export function createHostingDraftTool(_service: HostingService): ToolDefinition {
  return defineTool({
    name: 'deployment_instance_draft',
    description: 'Validate an artifact-build and deployment instance draft without writing it. Returns normalized ids, capability ids and warnings.',
    parameters: {
      build: { type: 'json', required: true, description: 'Artifact-build draft: kind, instanceId, name, config.' },
      deployment: { type: 'json', required: true, description: 'Deployment draft: kind, instanceId, name, config.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          build: OBJECT,
          deployment: OBJECT,
          error: OBJECT,
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute(args) {
      try {
        const build = draftOf(args.build)
        const deployment = draftOf(args.deployment)
        return Promise.resolve({
          ok: true,
          build: jsonValue(normalizeHostingDraft(build)),
          deployment: jsonValue(normalizeHostingDraft(deployment)),
        })
      } catch (error) {
        return Promise.resolve(failure(error))
      }
    },
  })
}

/**
 * Build the create tool: writes both instances disabled and binds the presets.
 * @param service - hosting service.
 * @returns the create tool.
 */
export function createHostingCreateTool(service: HostingService): ToolDefinition {
  return defineTool({
    name: 'deployment_instance_create',
    description: 'Create the artifact-build and deployment instances as disabled rows, then bind them to build_operator and deploy_operator. Requires a prior draft review.',
    parameters: {
      build: { type: 'json', required: true, description: 'Artifact-build draft: kind, instanceId, name, config.' },
      deployment: { type: 'json', required: true, description: 'Deployment draft: kind, instanceId, name, config.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          build_instance_id: { type: 'string' },
          deployment_instance_id: { type: 'string' },
          created: { type: 'array', items: { type: 'string' } },
          bindings: OBJECT,
          error: OBJECT,
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute(args) {
      try {
        const result = service.create(draftOf(args.build), draftOf(args.deployment))
        return Promise.resolve({
          ok: true,
          build_instance_id: result.buildInstanceId,
          deployment_instance_id: result.deploymentInstanceId,
          created: [...result.created],
          bindings: jsonValue(result.bindings),
        })
      } catch (error) {
        return Promise.resolve(failure(error))
      }
    },
  })
}

/**
 * Build the bind tool: rebinds one build and one deployment instance.
 * @param service - hosting service.
 * @returns the bind tool.
 */
export function createHostingBindTool(service: HostingService): ToolDefinition {
  return defineTool({
    name: 'deployment_instance_bind',
    description: 'Rebind build_operator to one artifact-build instance and deploy_operator to one deployment instance plus its SSH instance.',
    parameters: {
      build_instance_id: { type: 'string', required: true, description: 'Artifact-build instance id.' },
      deployment_instance_id: { type: 'string', required: true, description: 'Deployment instance id.' },
      ssh_instance_id: { type: 'string', required: true, description: 'Existing SSH capability instance id.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { ok: { type: 'boolean', required: true }, bindings: OBJECT, error: OBJECT },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute(args) {
      try {
        const result = service.bind(args.build_instance_id, args.deployment_instance_id, args.ssh_instance_id)
        return Promise.resolve({ ok: true, bindings: jsonValue(result.bindings) })
      } catch (error) {
        return Promise.resolve(failure(error))
      }
    },
  })
}

/**
 * Build the verify tool: read-only deployment plan plus optional enable.
 * @param service - hosting service.
 * @returns the verify tool.
 */
export function createHostingVerifyTool(service: HostingService): ToolDefinition {
  return defineTool({
    name: 'deployment_instance_verify',
    description: 'Run the read-only deployment plan for a hosting instance. Optionally enable the instance only after every preflight step passed.',
    parameters: {
      deployment_instance_id: { type: 'string', required: true, description: 'Deployment instance to verify.' },
      enable: { type: 'boolean', description: 'Enable the instance after a fully passing plan. Defaults to false.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          instance_id: { type: 'string' },
          release_id: { type: 'string' },
          manifest_digest: { type: 'string' },
          steps: { type: 'array', items: { type: 'string' } },
          enabled: { type: 'boolean' },
          error: OBJECT,
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args) {
      try {
        const result = await service.verify(args.deployment_instance_id)
        const enabled = args.enable === true
        if (enabled) service.enable(args.deployment_instance_id)
        return {
          ok: true,
          instance_id: result.instanceId,
          release_id: result.releaseId,
          manifest_digest: result.manifestDigest,
          steps: [...result.steps],
          enabled,
        }
      } catch (error) {
        return failure(error)
      }
    },
  })
}

function draftOf(value: unknown): HostingInstanceDraft {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new DeploymentError('DEPLOYMENT_CONFIG_INVALID', 'instance draft must be an object')
  }
  const row = value as Record<string, unknown>
  const kind = row.kind === 'build' || row.kind === 'deployment' ? row.kind : undefined
  if (kind === undefined) throw new DeploymentError('DEPLOYMENT_CONFIG_INVALID', 'draft.kind must be build or deployment')
  const instanceId = typeof row.instanceId === 'string' ? row.instanceId : ''
  const name = typeof row.name === 'string' ? row.name : ''
  const config = typeof row.config === 'object' && row.config !== null && !Array.isArray(row.config)
    ? row.config as Record<string, unknown>
    : undefined
  if (config === undefined) throw new DeploymentError('DEPLOYMENT_CONFIG_INVALID', 'draft.config must be an object')
  const status = row.status === 'enabled' || row.status === 'disabled' ? row.status : undefined
  return { kind, instanceId, name, config, ...(status === undefined ? {} : { status }) }
}

function jsonValue(value: unknown): JsonValue {
  const snapshot = snapshotJsonValue(value)
  if (snapshot === undefined) throw new DeploymentError('DEPLOYMENT_CONFIG_INVALID', 'value is not JSON-serializable')
  return snapshot as JsonValue
}

function failure(error: unknown): { ok: false; error: { code: string; message: string } } {
  return {
    ok: false,
    error: error instanceof DeploymentError
      ? { code: error.code, message: error.message }
      : { code: 'DEPLOYMENT_INTERNAL_ERROR', message: error instanceof Error ? error.message : String(error) },
  }
}
