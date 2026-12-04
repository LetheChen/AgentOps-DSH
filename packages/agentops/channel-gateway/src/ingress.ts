/**
 * Policy-controlled admission from normalized platform messages into DSH.
 *
 * Ingress runs before Agent submission. It enforces the bot deployment mode,
 * persists the inbound delivery, binds one external conversation to one DSH
 * Session, and starts the Agent turn without blocking platform acknowledgement.
 *
 * @module @agentops/dsh-channel-gateway/ingress
 */

import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { BotBinding, CapabilityStore, ChannelInbound, ChannelInboundInput, ChannelPlatform, ChannelSession } from '@agentops/dsh-capability'

import { channelUserMessage, type ChannelSessionEnsureInput } from './session.ts'

/** One normalized platform message ready for policy admission. */
export interface ChannelIngressMessage extends ChannelInboundInput {
  readonly platform: ChannelPlatform
  readonly text: string
  readonly conversationKey: string
}

/** Result of one ingress admission. */
export interface ChannelSessionSubmitter {
  /** Whether the Workspace archive owns this Session. */
  isArchived(sessionId: string): boolean
  ensure(input: ChannelSessionEnsureInput): Promise<Agent>
}

/** Result of one ingress admission. */
export interface ChannelIngressResult {
  readonly status: 'accepted' | 'duplicate' | 'ignored'
  readonly reason?: string
  readonly session?: ChannelSession
}

/**
 * Rebuild the normalized submission for a durable inbound row.
 * @param inbound - persisted platform delivery.
 * @returns the admission message, or null when its stored text is incomplete.
 */
export function channelIngressMessageFromInbound(inbound: ChannelInbound): ChannelIngressMessage | null {
  const text = typeof inbound.source.text === 'string' ? inbound.source.text.trim() : ''
  if (text === '') return null
  const platform: ChannelPlatform | null = inbound.source.kind === 'wecom'
    ? 'wecom'
    : inbound.source.kind === 'feishu'
      ? 'feishu'
      : null
  if (platform === null) return null
  return {
    id: inbound.id,
    channelInstanceId: inbound.channelInstanceId,
    platform,
    platformEventId: inbound.platformEventId,
    platformMessageId: inbound.platformMessageId,
    externalChatId: inbound.externalChatId,
    externalThreadId: inbound.externalThreadId,
    externalUserId: inbound.externalUserId,
    source: inbound.source,
    text,
    conversationKey: JSON.stringify([inbound.externalChatId, inbound.externalThreadId]),
  }
}

/**
 * Check whether one sender and chat may use a bot binding.
 * @param binding - configured bot deployment policy.
 * @param externalUserId - platform sender id.
 * @param externalChatId - platform chat id.
 * @returns a denial reason, or null when allowed.
 */
export function botDeploymentDenial(
  binding: BotBinding,
  externalUserId: string,
  externalChatId: string,
): string | null {
  if (!binding.enabled) return 'bot binding is disabled'
  if (binding.deploymentMode === 'personal') {
    return externalUserId === binding.ownerExternalUserId ? null : 'sender is not the personal bot owner'
  }
  return binding.allowedChatIds.includes(externalChatId) ? null : 'chat is not in the trusted group allowlist'
}
/** Maximum characters kept in a channel session title. */
const CHANNEL_SESSION_TITLE_MAX_LENGTH = 40

/**
 * Build a display title for a channel session from the first user message.
 * @param text - normalized user-visible message text.
 * @returns the trimmed, truncated title, or undefined when the text is empty.
 */
export function channelSessionTitle(text: string): string | undefined {
  const trimmed = text.trim()
  if (trimmed.length === 0) return undefined
  return trimmed.length > CHANNEL_SESSION_TITLE_MAX_LENGTH ? trimmed.slice(0, CHANNEL_SESSION_TITLE_MAX_LENGTH) : trimmed
}


/** Host-owned channel ingress and submission tracker. */
export class ChannelIngress {
  readonly #ctx: Context
  readonly #store: CapabilityStore
  readonly #sessions: ChannelSessionSubmitter
  readonly #active = new Set<Promise<void>>()
  readonly #controller = new AbortController()

  /**
   * @param ctx - host context used for diagnostics.
   * @param store - shared capability control-plane store.
   * @param sessions - Agent lifecycle bridge.
   */
  constructor(ctx: Context, store: CapabilityStore, sessions: ChannelSessionSubmitter) {
    this.#ctx = ctx
    this.#store = store
    this.#sessions = sessions
  }

  /**
   * Admit one normalized message and acknowledge it immediately.
   * @param message - provider-normalized inbound message.
   * @returns whether the message was admitted, duplicated, or denied.
   */
  accept(message: ChannelIngressMessage): ChannelIngressResult {
    this.#controller.signal.throwIfAborted()
    const binding = this.#store.getBotBinding(message.channelInstanceId)
    if (binding === null) return { status: 'ignored', reason: 'bot binding is disabled or missing' }
    const denial = botDeploymentDenial(binding, message.externalUserId, message.externalChatId)
    if (denial !== null) return { status: 'ignored', reason: denial }

    const inbound = this.#store.recordChannelInbound(message)
    if (inbound.duplicate) return { status: 'duplicate', reason: 'platform delivery was already recorded' }

    const title = channelSessionTitle(message.text)
    let channel = this.#store.getOrCreateChannelSession({
      channelInstanceId: message.channelInstanceId,
      platform: message.platform,
      externalChatId: message.externalChatId,
      externalThreadId: message.externalThreadId,
      externalConversationKey: message.conversationKey,
      sessionId: `channel-${randomUUID()}`,
      agentPresetSnapshot: binding.agentPreset,
      ...(title === undefined ? {} : { title }),
    })
    if (this.#sessions.isArchived(channel.sessionId)) {
      channel = this.#store.recycleChannelSession(channel.id, 'channel-' + randomUUID(), title ?? null) ?? channel
    }
    this.#store.setChannelInboundStatus(inbound.row.id, 'processing')
    this.#store.enqueueChannelOutbox({
      inboundId: inbound.row.id,
      sessionId: channel.sessionId,
      turn: 1,
      replyKey: 'ack:' + inbound.row.id,
      platformMessageId: inbound.row.platformMessageId,
      replyKind: 'ack',
      payload: { text: '已收到，正在处理…' },
    })
    this.#start({
      message,
      inboundId: inbound.row.id,
      channel,
      workspacePath: binding.workspacePath,
      permissionPreset: binding.permissionPreset,
      agentPreset: binding.agentPreset,
    })
    return { status: 'accepted', session: channel }
  }

  /**
   * Retry durable deliveries that have no Agent turn yet.
   *
   * Recovery reconstructs the same bot policy and conversation binding before
   * starting the Agent submission. It is safe to run once during Host startup:
   * rows that already opened a turn are excluded.
   * @returns the number of deliveries admitted for recovery.
   */
  recover(): number {
    let recovered = 0
    for (const inbound of this.#store.listRecoverableChannelInbound()) {
      if (this.#controller.signal.aborted) break
      const message = channelIngressMessageFromInbound(inbound)
      if (message === null) {
        this.#store.setChannelInboundStatus(inbound.id, 'failed')
        continue
      }
      const binding = this.#store.getBotBinding(inbound.channelInstanceId)
      if (binding === null || !binding.enabled) {
        this.#store.setChannelInboundStatus(inbound.id, 'failed')
        continue
      }
      const denial = botDeploymentDenial(binding, inbound.externalUserId, inbound.externalChatId)
      if (denial !== null) {
        this.#store.setChannelInboundStatus(inbound.id, 'failed')
        continue
      }
      const title = channelSessionTitle(message.text)
      let channel = this.#store.getOrCreateChannelSession({
        channelInstanceId: inbound.channelInstanceId,
        platform: message.platform,
        externalChatId: inbound.externalChatId,
        externalThreadId: inbound.externalThreadId,
        externalConversationKey: message.conversationKey,
        sessionId: `channel-${randomUUID()}`,
        agentPresetSnapshot: binding.agentPreset,
        ...(title === undefined ? {} : { title }),
      })
      if (this.#sessions.isArchived(channel.sessionId)) {
        channel = this.#store.recycleChannelSession(channel.id, 'channel-' + randomUUID(), title ?? null) ?? channel
      }
      this.#store.setChannelInboundStatus(inbound.id, 'processing')
      this.#store.enqueueChannelOutbox({
        inboundId: inbound.id,
        sessionId: channel.sessionId,
        turn: 1,
        replyKey: 'ack:' + inbound.id,
        platformMessageId: inbound.platformMessageId,
        replyKind: 'ack',
        payload: { text: '已收到，正在处理…' },
      })
      this.#start({
        message,
        inboundId: inbound.id,
        channel,
        workspacePath: binding.workspacePath,
        permissionPreset: binding.permissionPreset,
        agentPreset: binding.agentPreset,
      })
      recovered += 1
    }
    return recovered
  }

  #start(input: {
    readonly message: ChannelIngressMessage
    readonly inboundId: string
    readonly channel: ChannelSession
    readonly workspacePath: string
    readonly permissionPreset: string
    readonly agentPreset: string
  }): void {
    const task = Promise.resolve().then(async () => {
      this.#controller.signal.throwIfAborted()
      const agent = await this.#sessions.ensure({
        channel: input.channel,
        workspacePath: input.workspacePath,
        title: input.channel.title ?? `飞书/企微 · ${input.agentPreset} · ${input.message.externalChatId}`,
        permissionPreset: input.permissionPreset,
      })
      this.#controller.signal.throwIfAborted()
      this.#store.setChannelSessionStatus(input.channel.id, 'ready')
      agent.followup(channelUserMessage(input.channel, input.message, input.message.text))
    }).catch((error: unknown) => {
      if (this.#controller.signal.aborted) return
      this.#store.setChannelSessionStatus(input.channel.id, 'error')
      this.#store.setChannelInboundStatus(input.inboundId, 'failed')
      this.#ctx.logger.warn(`channel ingress failed for ${input.channel.id}: ${error instanceof Error ? error.message : String(error)}`)
    }).finally(() => {
      this.#active.delete(task)
    })
    this.#active.add(task)
  }

  /**
   * Stop accepting messages and drain submission admission.
   * @returns completion after every active submission attempt settles.
   */
  async dispose(): Promise<void> {
    this.#controller.abort(new Error('channel ingress disposed'))
    await Promise.allSettled([...this.#active])
  }
}
