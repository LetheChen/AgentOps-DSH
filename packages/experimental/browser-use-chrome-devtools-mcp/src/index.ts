/** Chromium inspection and automation through the pinned Chrome DevTools MCP server. @module */

import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { BrowserMcpAttachConfigSchema, BrowserMcpLaunchConfigSchema, mountSessionMcp, validateBrowserMcpConfig } from '@deepseek-ai/dsh-experimental-browser-use-runtime/mcp'
import type { BrowserMcpAttachConfig, BrowserMcpLaunchConfig } from '@deepseek-ai/dsh-experimental-browser-use-runtime/mcp'
import type {} from '@deepseek-ai/dsh-working-directory'

/** Cordis identity for the Chrome DevTools MCP browser provider. */
export const name = 'experimental-browser-use-chrome-devtools-mcp'

/** Services required for scoped MCP startup and prompt readiness checks. */
export const inject = ['browserUse', 'agents', 'tools', 'systemPrompt', 'workingDirectory']

/** Launch settings with additional Chromium command-line arguments. */
export interface ChromeDevToolsMcpLaunchConfig extends BrowserMcpLaunchConfig {
  /** Chromium arguments passed to Chrome DevTools MCP, one argument per item. */
  launchArgs: string[]
  /** Enable the upstream experimental page screencast tools. */
  screencast?: boolean
}

/** Fixed Chromium launch or existing-browser attachment settings. */
export type Config = ChromeDevToolsMcpLaunchConfig | BrowserMcpAttachConfig

/** Validate the launch or attachment configuration before activation. */
export const Config: Schema<BrowserMcpAttachConfig | (Omit<ChromeDevToolsMcpLaunchConfig, 'headless' | 'launchArgs'> & { headless?: boolean; launchArgs?: string[] }), Config> = Schema.union([
  Schema.intersect([
    BrowserMcpLaunchConfigSchema,
    Schema.object({
      launchArgs: Schema.array(Schema.string().pattern(/\S/u)).default([]),
      screencast: Schema.boolean(),
    }),
  ]),
  BrowserMcpAttachConfigSchema,
])

/**
 * Expose Chrome DevTools' upstream catalog through one MCP process per live Session.
 * Attached browsers remain externally owned; the server disables usage statistics.
 * @param ctx - provider context supplying browser use, Agents, and tools.
 * @param config - validated browser choice, optional tool timeout, and Chromium launch arguments.
 */
export function apply(ctx: Context, config: Config): void {
  validateBrowserMcpConfig(config)
  const cli = fileURLToPath(import.meta.resolve('chrome-devtools-mcp/build/src/bin/chrome-devtools-mcp.js'))
  const args = [cli, '--no-usage-statistics']
  if (config.mode === 'attach') {
    args.push(/^wss?:/u.test(config.endpoint) ? '--ws-endpoint' : '--browser-url', config.endpoint)
  } else {
    args.push('--isolated', `--headless=${String(config.headless)}`)
    if (config.executablePath !== undefined) args.push('--executable-path', config.executablePath)
    for (const arg of config.launchArgs) args.push(`--chrome-arg=${arg}`)
    if (config.screencast === true) args.push('--experimental-screencast')
  }
  mountSessionMcp(ctx, {
    name: 'chrome-devtools-mcp',
    exclusive: config.mode === 'attach',
    command: process.execPath,
    args,
    ...config.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: config.toolCallTimeoutMs },
  })
}
