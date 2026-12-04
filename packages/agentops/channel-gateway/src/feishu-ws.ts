/**
 * Feishu WebSocket long-connection adapters for bot event delivery.
 *
 * The platform authenticates the SDK connection with the app id and secret, so
 * no public callback URL or Encryption Key is required in this mode.
 *
 * @module @agentops/dsh-channel-gateway/feishu-ws
 */

import type { Context } from '@deepseek-ai/cordis'
import type { CapabilityStore } from '@agentops/dsh-capability'
import type { EventHandles } from '@larksuiteoapi/node-sdk'

import { parseFeishuCredentials } from './credentials.ts'
import { feishuInbound } from './feishu.ts'
import type { ChannelIngress, ChannelIngressMessage } from './ingress.ts'

/** Event payload delivered by the official Feishu SDK event dispatcher. */
export type FeishuSdkMessageEvent = Parameters<NonNullable<EventHandles['im.message.receive_v1']>>[0]

/**
 * Convert the SDK's flattened event into the canonical v2 callback payload.
 * @param data - SDK-delivered message event.
 * @param channelInstanceId - capability instance receiving the event.
 * @returns a normalized channel message, or null when it needs no Agent turn.
 */
export function feishuSdkInbound(
  data: FeishuSdkMessageEvent,
  channelInstanceId: string,
): ChannelIngressMessage | null {
  return feishuInbound({
    schema: '2.0',
    header: {
      event_id: data.event_id,
      event_type: data.event_type,
      create_time: data.create_time,
      token: data.token,
      app_id: data.app_id,
      tenant_key: data.tenant_key,
    },
    event: {
      sender: data.sender,
      message: data.message,
    },
  }, channelInstanceId)
}

/** SDK client surface the service needs to own and close. */
interface LongConnectionClient {
  close(params?: { force?: boolean }): void
}

/** Owns one WebSocket client per configured Feishu application. */
export class FeishuLongConnectionService {
  readonly #ctx: Context
  readonly #store: CapabilityStore
  readonly #ingress: ChannelIngress
  readonly #clients = new Map<string, LongConnectionClient>()
  #stopped = false

  /**
   * @param ctx - host context used for diagnostics.
   * @param store - shared capability store that supplies enabled bot instances.
   * @param ingress - normalized channel admission service.
   */
  constructor(ctx: Context, store: CapabilityStore, ingress: ChannelIngress) {
    this.#ctx = ctx
    this.#store = store
    this.#ingress = ingress
  }

  /** Start long connections for every enabled `feishu-im` instance using websocket delivery. */
  async start(): Promise<void> {
    const sdk = await import('@larksuiteoapi/node-sdk')
    const startedApps = new Set<string>()
    for (const instance of this.#store.listInstances()) {
      if (this.#stopped) return
      if (instance.capabilityId !== 'feishu-im' || instance.status !== 'enabled') continue
      try {
        const runtime = this.#store.getChannelInstanceRuntime(instance.instanceId)
        const credentials = parseFeishuCredentials(runtime)
        if (credentials.transport !== 'websocket') continue
        if (startedApps.has(credentials.appId)) {
          this.#ctx.logger.warn(`channel gateway skipped duplicate Feishu app ${credentials.appId} on ${instance.instanceId}`)
          continue
        }
        startedApps.add(credentials.appId)
        const dispatcher = new sdk.EventDispatcher({}).register({
          'im.message.receive_v1': (data: FeishuSdkMessageEvent) => {
            const message = feishuSdkInbound(data, instance.instanceId)
            if (message !== null) this.#ingress.accept(message)
          },
        })
        const client = new sdk.WSClient({
          appId: credentials.appId,
          appSecret: credentials.appSecret,
          onReady: () => {
            this.#ctx.logger.info(`channel gateway connected Feishu websocket app ${credentials.appId}`)
          },
          onError: (error: Error) => {
            this.#ctx.logger.warn(`channel gateway Feishu websocket app ${credentials.appId} failed: ${error.message}`)
          },
        })
        this.#clients.set(instance.instanceId, client)
        try {
          await client.start({ eventDispatcher: dispatcher })
        } catch (error) {
          this.#clients.delete(instance.instanceId)
          throw error
        }
      } catch (error: unknown) {
        this.#ctx.logger.warn(`channel gateway Feishu websocket ${instance.instanceId} did not start: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  /** Close every long connection owned by this service. */
  stop(): void {
    this.#stopped = true
    for (const client of this.#clients.values()) client.close({ force: true })
    this.#clients.clear()
  }
}
