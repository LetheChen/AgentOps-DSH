/**
 * Root Cordis plugin for inbound Feishu and WeCom bot conversations.
 *
 * @module @agentops/dsh-channel-gateway/dsh
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-host-webserver'

import { ChannelIngress } from './ingress.ts'
import { ChannelSessionService } from './session.ts'
import { createChannelHttpHandler } from './http.ts'
import { FeishuLongConnectionService } from './feishu-ws.ts'
import { WeComAiBotService } from './wecom-aibot-ws.ts'
import { ChannelOutboxWorker, PlatformReplyTransport } from './outbox.ts'
import { installChannelContext } from './context.ts'
import { ChannelReplyCollector } from './reply-collector.ts'

/** Stable plugin name. */
export const name = 'agentops-channel-gateway'

/** Host services required before channel routes and workers can start. */
export const inject = [
  'agents',
  'agentDefaultModel',
  'agentPresets',
  'capabilityRuntime',
  'permissionPresets',
  'sessionTitle',
  'webServer',
  'workspaceRegistry',
]

/** Channel gateway deployment configuration. */
export interface Config {
  /** Public callback prefix. Routes append `/:instanceId/feishu` or `/:instanceId/wecom`. */
  readonly basePath: string
  /** Maximum raw callback body in bytes. */
  readonly maxBodyBytes: number
  /** Outbox scan interval in milliseconds. */
  readonly outboxIntervalMs: number
  /** Delivery attempts before an outbox row is dead-lettered. */
  readonly outboxMaxAttempts: number
  /** Outbox claim lease in milliseconds. */
  readonly outboxLeaseMs: number
}

export const Config: z<Config> = z.object({
  basePath: z.string().default('/agentops/channels'),
  maxBodyBytes: z.number().step(1).min(1024).max(16 * 1024 * 1024).default(1024 * 1024),
  outboxIntervalMs: z.number().step(1).min(100).max(300_000).default(2_000),
  outboxMaxAttempts: z.number().step(1).min(1).max(100).default(5),
  outboxLeaseMs: z.number().step(1).min(1_000).max(3_600_000).default(60_000),
})

function assertConfig(config: Config): void {
  if (!config.basePath.startsWith('/') || config.basePath === '/' || config.basePath.endsWith('/')
    || config.basePath.includes('?') || config.basePath.includes('#')) {
    throw new Error('channel gateway basePath must be an absolute non-root pathname without a trailing slash, query, or fragment')
  }
}

/**
 * Mount the channel ingress, reply collector, callbacks, and outbox worker.
 * @param ctx - host context carrying Agent, capability, and WebServer services.
 * @param config - resolved route and outbox configuration.
 */
export function apply(ctx: Context, config: Config = {
  basePath: '/agentops/channels',
  maxBodyBytes: 1024 * 1024,
  outboxIntervalMs: 2_000,
  outboxMaxAttempts: 5,
  outboxLeaseMs: 60_000,
}): void {
  assertConfig(config)
  const store = ctx.capabilityRuntime.store
  installChannelContext(ctx, store)
  const sessions = new ChannelSessionService(ctx)
  const ingress = new ChannelIngress(ctx, store, sessions)
  const aiBots = new WeComAiBotService(ctx, store, ingress)
  const transport = new PlatformReplyTransport(undefined, undefined, aiBots)
  const recovered = ingress.recover()
  if (recovered > 0) ctx.logger.info(`agentops-channel-gateway: recovering ${recovered} inbound delivery(s)`)
  const longConnections = new FeishuLongConnectionService(ctx, store, ingress)
  new ChannelReplyCollector(ctx, store, ctx.capabilityRuntime, transport, aiBots)
  const worker = new ChannelOutboxWorker(
    ctx,
    store,
    ctx.capabilityRuntime,
    transport,
    {
      intervalMs: config.outboxIntervalMs,
      maxAttempts: config.outboxMaxAttempts,
      leaseMs: config.outboxLeaseMs,
    },
  )
  ctx.effect(() => {
    worker.start()
    return () => worker.dispose()
  }, 'agentops-channel-gateway: outbox worker')
  ctx.effect(() => () => ingress.dispose(), 'agentops-channel-gateway: ingress')
  ctx.effect(() => {
    void longConnections.start().catch((error: unknown) => {
      ctx.logger.warn(`agentops-channel-gateway: Feishu websocket startup failed: ${error instanceof Error ? error.message : String(error)}`)
    })
    ctx.effect(() => {
      void aiBots.start().catch((error: unknown) => {
        ctx.logger.warn('agentops-channel-gateway: WeCom aibot startup failed: ' + (error instanceof Error ? error.message : String(error)))
      })
      return () => { aiBots.stop() }
    }, 'agentops-channel-gateway: WeCom aibot')
    return () => { longConnections.stop() }
  }, 'agentops-channel-gateway: Feishu websocket')
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: config.basePath,
    handler: createChannelHttpHandler(ctx, ctx.capabilityRuntime, ingress, config),
  }), `agentops-channel-gateway: ${config.basePath}`)
}
