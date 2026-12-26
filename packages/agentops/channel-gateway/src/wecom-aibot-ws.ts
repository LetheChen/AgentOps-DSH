/**
 * WeCom intelligent-robot (aibot) WebSocket long-connection adapter.
 *
 * The official SDK authenticates with a Bot ID and Secret over
 * openws.work.weixin.qq.com. Each inbound frame carries a request id that later
 * streaming replies must echo, so this service keeps a short-lived frame
 * registry keyed by inbound id and exposes streaming replies to the reply
 * collector.
 *
 * @module @agentops/dsh-channel-gateway/wecom-aibot-ws
 */

import type { Context } from '@deepseek-ai/cordis'
import type { CapabilityStore } from '@agentops/dsh-capability'

import { parseWeComAiBotCredentials } from './credentials.ts'
import type { ChannelIngress, ChannelIngressMessage } from './ingress.ts'

/** Minimal inbound frame shape the adapter reads, independent of SDK types. */
export interface WeComAiBotFrame {
  readonly cmd?: string
  readonly headers: { readonly req_id: string }
  readonly body?: {
    readonly msgid?: string
    readonly aibotid?: string
    readonly chatid?: string
    readonly chattype?: 'single' | 'group'
    readonly from?: { readonly userid?: string }
    readonly create_time?: number
    readonly msgtype?: string
    readonly text?: { readonly content?: string }
    readonly voice?: { readonly content?: string }
  }
}

/** Streaming reply operations the collector needs for one inbound frame. */
export interface WeComAiBotReplier {
  /** Push partial markdown into the stream (finish = false). */
  stream(streamId: string, markdown: string, finish: boolean): Promise<void>
}

/**
 * Normalize one aibot text or voice message into channel ingress input.
 * @param frame - inbound WebSocket frame.
 * @param channelInstanceId - capability instance receiving the frame.
 * @returns a normalized channel message, or null when it needs no Agent turn.
 */
export function wecomAiBotInbound(
  frame: WeComAiBotFrame,
  channelInstanceId: string,
): ChannelIngressMessage | null {
  if (frame.cmd !== 'aibot_msg_callback') return null
  const body = frame.body ?? {}
  const msgtype = body.msgtype ?? ''
  if (msgtype !== 'text' && msgtype !== 'voice') return null
  const text = (body.text?.content ?? body.voice?.content ?? '').trim()
  if (text === '') return null
  const externalUserId = (body.from?.userid ?? '').trim()
  if (externalUserId === '') return null
  const chatId = (body.chatid ?? externalUserId).trim()
  const msgId = (body.msgid ?? '').trim()
  if (msgId === '') return null
  return {
    channelInstanceId,
    platform: 'wecom',
    conversationKey: JSON.stringify([chatId, '']),
    platformEventId: 'wecom-aibot:' + msgId,
    platformMessageId: 'wecom-aibot:' + msgId,
    externalChatId: chatId,
    externalThreadId: '',
    externalUserId,
    source: {
      kind: 'wecom',
      message_type: 'text',
      text,
      aibot_id: body.aibotid ?? '',
      chat_type: body.chattype ?? 'single',
    },
    text,
  }
}

/** Markdown body accepted by the aibot proactive-send channel. */
interface WeComAiBotMarkdownBody {
  readonly msgtype: 'markdown'
  readonly markdown: { readonly content: string }
}

/** One owned aibot SDK client. */
interface OwnedClient {
  disconnect(): void
  replyStream(frame: { headers: { req_id: string } }, streamId: string, content: string, finish?: boolean): Promise<unknown>
  sendMessage(chatid: string, body: WeComAiBotMarkdownBody): Promise<unknown>
}

/**
 * Owns one aibot WebSocket client per configured instance and a frame registry
 * that lets the reply collector stream back to the originating request.
 */
export class WeComAiBotService {
  readonly #ctx: Context
  readonly #store: CapabilityStore
  readonly #ingress: ChannelIngress
  readonly #clients = new Map<string, OwnedClient>()
  readonly #frames = new Map<string, { frame: WeComAiBotFrame; client: OwnedClient; timer: NodeJS.Timeout }>()
  #stopped = false

  /**
   * @param ctx - host context for diagnostics.
   * @param store - capability store listing enabled instances.
   * @param ingress - normalized channel admission service.
   */
  constructor(ctx: Context, store: CapabilityStore, ingress: ChannelIngress) {
    this.#ctx = ctx
    this.#store = store
    this.#ingress = ingress
  }

  /** Start a long connection for every enabled wecom-aibot instance. */
  async start(): Promise<void> {
    const sdk = await import('@wecom/aibot-node-sdk')
    const startedBots = new Set<string>()
    for (const instance of this.#store.listInstances()) {
      if (this.#stopped) return
      if (instance.capabilityId !== 'wecom-aibot' || instance.status !== 'enabled') continue
      try {
        const credentials = parseWeComAiBotCredentials(this.#store.getChannelInstanceRuntime(instance.instanceId))
        if (startedBots.has(credentials.botId)) {
          this.#ctx.logger.warn('channel gateway skipped duplicate WeCom aibot ' + credentials.botId + ' on ' + instance.instanceId)
          continue
        }
        startedBots.add(credentials.botId)
        this.#startOne(sdk, instance.instanceId, credentials)
      } catch (error: unknown) {
        this.#ctx.logger.warn('channel gateway WeCom aibot ' + instance.instanceId + ' did not start: ' + (error instanceof Error ? error.message : String(error)))
      }
    }
  }

  #startOne(sdk: typeof import('@wecom/aibot-node-sdk'), instanceId: string, credentials: { botId: string; secret: string; wsUrl: string }): void {
    const client = new sdk.WSClient({ botId: credentials.botId, secret: credentials.secret, wsUrl: credentials.wsUrl })
    const owned: OwnedClient = client
    this.#clients.set(instanceId, owned)
    client.on('authenticated', () => {
      this.#ctx.logger.info('channel gateway connected WeCom aibot ' + instanceId)
    })
    client.on('error', (error: Error) => {
      this.#ctx.logger.warn('channel gateway WeCom aibot ' + instanceId + ' error: ' + error.message)
    })
    const handle = (frame: WeComAiBotFrame): void => {
      const sender = frame.body?.from?.userid ?? '?'
      const chatType = frame.body?.chattype ?? '?'
      this.#ctx.logger.info('WeCom aibot ' + instanceId + ' message from ' + sender + ' (' + chatType + ')')
      const message = wecomAiBotInbound(frame, instanceId)
      if (message === null) return
      this.#registerFrame(message.platformMessageId, frame, owned)
      const result = this.#ingress.accept(message)
      if (result.status === 'ignored') {
        this.#ctx.logger.warn('WeCom aibot ' + instanceId + ' ignored message: ' + (result.reason ?? 'unspecified reason'))
      }
    }
    client.on('message.text', handle)
    client.on('message.voice', handle)
    client.connect()
  }

  #registerFrame(inboundPlatformMessageId: string, frame: WeComAiBotFrame, client: OwnedClient): void {
    const key = inboundPlatformMessageId
    const existing = this.#frames.get(key)
    if (existing !== undefined) clearTimeout(existing.timer)
    const timer = setTimeout(() => { this.#frames.delete(key) }, 30 * 60 * 1000)
    timer.unref()
    this.#frames.set(key, { frame, client, timer })
  }

  /**
   * Proactively send one Markdown message to a chat over the bound long connection.
   * @param instanceId - channel instance owning the aibot connection.
   * @param chatId - single-chat user id or group chat id.
   * @param markdown - message content.
   * @returns completion after the server acknowledges the message.
   */
  async sendMarkdown(instanceId: string, chatId: string, markdown: string): Promise<void> {
    const client = this.#clients.get(instanceId)
    if (client === undefined) {
      throw new Error('WeCom aibot client is not connected for ' + instanceId)
    }
    await client.sendMessage(chatId, { msgtype: 'markdown', markdown: { content: markdown } })
  }

  /**
   * Build a streaming replier for one inbound platform message id.
   * @param inboundPlatformMessageId - platform message id stored on the inbound row.
   * @param streamId - stable stream id for this turn.
   * @returns a replier, or undefined when no frame is registered.
   */
  replier(inboundPlatformMessageId: string, streamId: string): WeComAiBotReplier | undefined {
    const entry = this.#frames.get(inboundPlatformMessageId)
    if (entry === undefined) return undefined
    return {
      stream: async (id: string, markdown: string, finish: boolean): Promise<void> => {
        await entry.client.replyStream(entry.frame, id === '' ? streamId : id, markdown, finish)
      },
    }
  }

  /** Close every owned long connection. */
  stop(): void {
    this.#stopped = true
    for (const entry of this.#frames.values()) clearTimeout(entry.timer)
    this.#frames.clear()
    for (const client of this.#clients.values()) {
      try { client.disconnect() } catch { /* best-effort shutdown */ }
    }
    this.#clients.clear()
  }
}
