/**
 * Durable outbound delivery for channel Agent replies.
 *
 * @module @agentops/dsh-channel-gateway/outbox
 */

import type { Context } from '@deepseek-ai/cordis'
import type {
  CapabilityStore,
  ChannelOutbox,
  ChannelInstanceRuntime,
} from '@agentops/dsh-capability'

import { parseChannelCredentials } from './credentials.ts'
import { FeishuApiClient } from './feishu.ts'
import { WeComApiClient } from './wecom.ts'
import type { WeComAiBotService } from './wecom-aibot-ws.ts'

/** Decrypted channel-instance lookup used by the outbox worker. */
export interface ChannelInstanceResolver {
  resolveChannelInstance(instanceId: string): ChannelInstanceRuntime
}

/** One outbound reply transport. */
export interface ChannelReplyTransport {
  /**
   * Deliver one reply.
   * @param runtime - decrypted destination instance.
   * @param target - platform conversation target.
   * @param sourceMessageId - inbound platform message id, when the platform supports threaded replies.
   * @param text - user-visible text.
   * @param streamId - stable stream identity for platforms whose outbox rows must not reuse the acknowledgement stream.
   * @returns completion after the platform accepts the message.
   */
  send(runtime: ChannelInstanceRuntime, target: string, sourceMessageId: string, text: string, streamId?: string): Promise<void>
}

/** Streaming card operations used by the channel reply collector. */
export interface ChannelStreamTransport {
  /**
   * Send one streaming card reply.
   * @returns the platform message id used by later updates, or empty when the platform has no card updates.
   */
  sendCard(runtime: ChannelInstanceRuntime, target: string, sourceMessageId: string, markdown: string): Promise<string>
  /** Replace the content of one streaming card. */
  updateCard(runtime: ChannelInstanceRuntime, messageId: string, markdown: string): Promise<void>
}

/** Production transport over Feishu and WeCom application-message APIs. */
export class PlatformReplyTransport implements ChannelReplyTransport, ChannelStreamTransport {
  readonly #feishu: FeishuApiClient
  readonly #wecom: WeComApiClient
  readonly #aibot: WeComAiBotService | undefined

  /**
   * @param feishu - Feishu HTTP client.
   * @param wecom - WeCom application-message HTTP client.
   * @param aibot - optional WeCom intelligent-robot long-connection service.
   */
  constructor(
    feishu: FeishuApiClient = new FeishuApiClient(),
    wecom: WeComApiClient = new WeComApiClient(),
    aibot?: WeComAiBotService,
  ) {
    this.#feishu = feishu
    this.#wecom = wecom
    this.#aibot = aibot
  }

  async send(
    runtime: ChannelInstanceRuntime,
    target: string,
    sourceMessageId: string,
    text: string,
    streamId?: string,
  ): Promise<void> {
    const credentials = parseChannelCredentials(runtime)
    if (credentials.platform === 'feishu') {
      await this.#feishu.replyText(credentials, runtime.credentialGeneration, sourceMessageId, text)
      return
    }
    if (credentials.platform === 'wecom-aibot') {
      await this.#aibotSend(runtime, target, sourceMessageId, text, streamId ?? 'outbox:' + sourceMessageId)
      return
    }
    await this.#wecom.sendText(credentials, runtime.credentialGeneration, target, text)
  }

  async sendCard(runtime: ChannelInstanceRuntime, target: string, sourceMessageId: string, markdown: string): Promise<string> {
    const credentials = parseChannelCredentials(runtime)
    if (credentials.platform === 'feishu') {
      return this.#feishu.replyCard(credentials, runtime.credentialGeneration, sourceMessageId, markdown)
    }
    if (credentials.platform === 'wecom-aibot') {
      await this.#aibotStream(sourceMessageId, 'outbox:' + sourceMessageId, markdown)
      return ''
    }
    await this.#wecom.sendText(credentials, runtime.credentialGeneration, target, markdown)
    return ''
  }

  async updateCard(runtime: ChannelInstanceRuntime, messageId: string, markdown: string): Promise<void> {
    const credentials = parseChannelCredentials(runtime)
    if (credentials.platform === 'feishu') {
      await this.#feishu.updateCard(credentials, runtime.credentialGeneration, messageId, markdown)
    }
  }

  async #aibotStream(sourceMessageId: string, streamId: string, text: string): Promise<void> {
    const replier = this.#aibot?.replier(sourceMessageId, streamId)
    if (replier === undefined) throw new Error('WeCom aibot reply frame is unavailable for ' + sourceMessageId)
    await replier.stream('', text, true)
  }

  async #aibotSend(
    runtime: ChannelInstanceRuntime,
    target: string,
    sourceMessageId: string,
    text: string,
    streamId: string,
  ): Promise<void> {
    try {
      await this.#aibotStream(sourceMessageId, streamId, text)
      return
    } catch (_error: unknown) {
      // A passive frame may have expired or been rejected; proactive chat delivery preserves the outbox row.
    }
    if (this.#aibot === undefined) {
      throw new Error('WeCom aibot service is unavailable for ' + runtime.instanceId)
    }
    await this.#aibot.sendMarkdown(runtime.instanceId, target, text)
  }
}

/** Configuration for the background reply delivery loop. */
export interface ChannelOutboxWorkerConfig {
  readonly intervalMs: number
  readonly maxAttempts: number
  readonly leaseMs: number
}

/** Lease-scanned outbox worker with retry and dead-letter behavior. */
export class ChannelOutboxWorker {
  readonly #ctx: Context
  readonly #store: CapabilityStore
  readonly #runtime: ChannelInstanceResolver
  readonly #transport: ChannelReplyTransport
  readonly #config: ChannelOutboxWorkerConfig
  readonly #controller = new AbortController()
  #timer: NodeJS.Timeout | undefined
  #active: Promise<void> | undefined

  /**
   * @param ctx - host context used for diagnostics and lifecycle ownership.
   * @param store - shared capability control-plane store.
   * @param runtime - decrypted channel instance resolver.
   * @param transport - platform message sender.
   * @param config - polling, retry, and lease bounds.
   */
  constructor(
    ctx: Context,
    store: CapabilityStore,
    runtime: ChannelInstanceResolver,
    transport: ChannelReplyTransport,
    config: ChannelOutboxWorkerConfig,
  ) {
    this.#ctx = ctx
    this.#store = store
    this.#runtime = runtime
    this.#transport = transport
    this.#config = config
  }

  /** Start periodic delivery. */
  start(): void {
    if (this.#timer !== undefined) return
    this.#timer = setInterval(() => { this.trigger() }, this.#config.intervalMs)
    this.#timer.unref()
    this.trigger()
  }

  /** Wake the worker without overlapping an active scan. */
  trigger(): void {
    if (this.#active !== undefined || this.#controller.signal.aborted) return
    this.#active = this.runOnce().catch((error: unknown) => {
      if (!this.#controller.signal.aborted) {
        this.#ctx.logger.warn(`channel outbox scan failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }).finally(() => {
      this.#active = undefined
    })
  }

  /**
   * Process every currently due reply once.
   * @returns completion after the due set settles.
   */
  async runOnce(): Promise<void> {
    this.#controller.signal.throwIfAborted()
    for (const due of this.#store.listDueChannelOutbox()) {
      const claimed = this.#store.claimChannelOutbox(due.id, this.#config.leaseMs)
      if (claimed === null) continue
      await this.#deliver(claimed)
    }
  }

  async #deliver(outbox: ChannelOutbox): Promise<void> {
    try {
      const channel = this.#store.getChannelSessionBySessionId(outbox.sessionId)
      if (channel === null) throw new Error(`channel Session is missing for ${outbox.sessionId}`)
      const inbound = this.#store.getChannelInboundById(outbox.inboundId)
      if (inbound === null) throw new Error(`channel inbound is missing for ${outbox.inboundId}`)
      const runtime = this.#runtime.resolveChannelInstance(channel.channelInstanceId)
      const text = outbox.payload.text
      if (typeof text !== 'string' || text.trim() === '') throw new Error('channel reply payload has no text')
      await this.#transport.send(runtime, inbound.externalChatId, inbound.platformMessageId, text, 'outbox:' + outbox.id)
      this.#store.completeChannelOutbox(outbox.id)
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      this.#store.failChannelOutbox(outbox.id, message, this.#config.maxAttempts)
      this.#ctx.logger.warn(`channel outbox ${outbox.id} delivery failed: ${message}`)
    }
  }

  /**
   * Stop polling and drain any active scan.
   * @returns completion after the active scan settles.
   */
  async dispose(): Promise<void> {
    this.#controller.abort(new Error('channel outbox worker disposed'))
    if (this.#timer !== undefined) clearInterval(this.#timer)
    this.#timer = undefined
    await this.#active
  }
}
