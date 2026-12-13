/**
 * Agent-scoped hosting-administration tools.
 *
 * Mounted only on the `hosting_operator` preset. The plugin requires the
 * deployment runtime for its read-only verification path and never receives
 * release or rollback tools.
 *
 * @module @agentops/dsh-deployment/hosting-tools-plugin
 */

import type { Context } from '@deepseek-ai/cordis'

import { DeploymentService } from './service.ts'
import { HostingService } from './hosting.ts'
import {
  createHostingBindTool,
  createHostingCreateTool,
  createHostingDraftTool,
  createHostingVerifyTool,
  HOSTING_TOOL_NAMES,
} from './hosting-tools.ts'

export const name = 'agentops-deployment-hosting-tools'

export const inject = ['tools', 'deployment']

export { HOSTING_TOOL_NAMES } from './hosting-tools.ts'

/** Agent-scoped hosting tool configuration. */
export interface HostingToolsConfig {
  /** Preset owning these tools; omission fails the registration. */
  readonly agentPreset?: string
  readonly only?: readonly string[]
}

/**
 * Register hosting administration tools for one preset.
 * @param ctx - Agent-scoped context.
 * @param config - preset identity and optional tool filter.
 */
export function apply(ctx: Context, config: HostingToolsConfig): void {
  const agentPreset = config.agentPreset?.trim() ?? ''
  if (agentPreset !== 'hosting_operator') {
    throw new Error('@agentops/dsh-deployment/hosting-tools may only mount on hosting_operator')
  }
  const only = config.only === undefined ? undefined : new Set(config.only)
  for (const tool of config.only ?? []) {
    if (!(HOSTING_TOOL_NAMES as readonly string[]).includes(tool)) {
      throw new Error(`only contains unknown hosting tool "${tool}"; known: ${HOSTING_TOOL_NAMES.join(', ')}`)
    }
  }
  const deployment = new DeploymentService(ctx.deployment.journal, ctx.deployment.capabilityStore, ctx.deployment.transport)
  const service = new HostingService(ctx.deployment.capabilityStore, deployment)
  const include = (tool: string): boolean => only === undefined || only.has(tool)
  if (include('deployment_instance_draft')) ctx.tools.register(createHostingDraftTool(service))
  if (include('deployment_instance_create')) ctx.tools.register(createHostingCreateTool(service))
  if (include('deployment_instance_bind')) ctx.tools.register(createHostingBindTool(service))
  if (include('deployment_instance_verify')) ctx.tools.register(createHostingVerifyTool(service))
}
