/**
 * Model-visible channel context and the pre-step injection that keeps each
 * channel-bound Session aware of the external conversation it serves.
 *
 * The injected snapshot lands as a durable `user/message`, so every model
 * request that references it is reconstructable from the Session log.
 *
 * @module @agentops/dsh-channel-gateway/context
 */

import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage, type ContextSnapshotSection, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { CapabilityStore, ChannelInbound, ChannelPlatform, ChannelSession } from '@agentops/dsh-capability'
import './source.ts'

/** Where the current turn's input originated. */
export type ChannelContextOrigin = 'channel' | 'continuation' | 'web'

/** Facts rendered into one model-visible channel-context snapshot. */
export interface ChannelContextInput {
  /** Channel binding that owns the Session. */
  readonly channel: ChannelSession
  /** Inbound delivery describing the conversation participant, when known. */
  readonly inbound: ChannelInbound | null
  /** Origin of the turn being prepared. */
  readonly origin: ChannelContextOrigin
}

const PLATFORM_LABELS: Record<ChannelPlatform, string> = {
  wecom: '企业微信（WeCom）',
  feishu: '飞书（Feishu）',
}

const DELIVERY_TEXT: Record<ChannelContextOrigin, string> = {
  channel: '本轮用户消息来自该渠道；你的最终回复会被渠道网关自动发送回该渠道会话。',
  continuation: '本轮由后台任务或子代理回报触发；你的最终回复会被渠道网关自动发送回该渠道会话。',
  web: '本轮由 Web 端直接输入触发；你的最终回复只在 Web 端显示，不会发送到该渠道会话。',
}

function chatTypeLabel(inbound: ChannelInbound | null): string | null {
  const raw = inbound?.source['chat_type']
  if (raw === 'group') return '群聊'
  if (raw === 'single' || raw === 'p2p') return '单聊'
  return null
}

/**
 * Build the durable context snapshot for one channel-bound turn.
 * @param input - channel binding, conversation facts, and turn origin.
 * @returns the model-visible user message carrying the snapshot sections.
 */
export function channelContextMessage(input: ChannelContextInput): UserMessage {
  const { channel, inbound, origin } = input
  const platform = PLATFORM_LABELS[channel.platform]
  const chatType = chatTypeLabel(inbound)
  const conversation: string[] = []
  if (chatType !== null) conversation.push(`会话类型：${chatType}。`)
  conversation.push(`${chatType === '群聊' ? '群聊' : '会话'} ID：${channel.externalChatId}。`)
  if (channel.externalThreadId !== '') conversation.push(`话题 ID：${channel.externalThreadId}。`)
  if (inbound !== null && inbound.externalUserId !== '') {
    conversation.push(`当前/最近发送者外部用户 ID：${inbound.externalUserId}。`)
  }
  const sections: ContextSnapshotSection[] = [
    {
      name: 'channel:binding',
      text: `本会话绑定到 ${platform} 渠道（渠道实例 ID：${channel.channelInstanceId}）。系统提示中的 Web GUI 描述只是 DSH 的通用运行时说明；本会话的外部用户对话发生在该渠道中。`,
    },
    {
      name: 'channel:conversation',
      text: conversation.join(''),
    },
    {
      name: 'channel:delivery',
      text: DELIVERY_TEXT[origin],
    },
  ]
  const text = [
    'Channel context. This snapshot supersedes earlier channel-context snapshots.',
    ...sections.map(section => section.text),
  ].join('\n\n')
  return createUserMessage({
    content: [{ type: 'text', text }],
    source: {
      kind: 'channel-context',
      form: 'snapshot',
      sections,
      channelInstanceId: channel.channelInstanceId,
      platform: channel.platform,
      externalChatId: channel.externalChatId,
      externalThreadId: channel.externalThreadId,
      externalUserId: inbound?.externalUserId ?? null,
    },
  })
}

function resolveOrigin(messages: readonly UserMessage[]): ChannelContextOrigin {
  let origin: ChannelContextOrigin = 'continuation'
  for (const message of messages) {
    if (message.source.kind === 'channel') return 'channel'
    if (message.source.kind === 'user') origin = 'web'
  }
  return origin
}

function resolveInbound(
  store: CapabilityStore,
  channel: ChannelSession,
  messages: readonly UserMessage[],
  origin: ChannelContextOrigin,
): ChannelInbound | null {
  if (origin === 'channel') {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const source = messages[index]?.source
      if (source?.kind === 'channel' && source.channelInstanceId === channel.channelInstanceId) {
        const inbound = store.getChannelInboundByPlatformMessage(source.channelInstanceId, source.externalMessageId)
        if (inbound !== null) return inbound
      }
    }
  }
  return store.getLatestChannelInboundBySession(channel.sessionId)
}

/**
 * Register the pre-step listener that gives a channel-bound Session its
 * model-visible channel snapshot at the start of each turn.
 * @param ctx - host context whose lifetime owns the listener.
 * @param store - capability store that maps DSH Sessions to channel conversations.
 */
export function installChannelContext(ctx: Context, store: CapabilityStore): void {
  ctx.effect(() => ctx.on('agent/pre-step', async (
    { agent, messages, step, signal },
    next,
  ): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted || step !== 1) return decision
    // A step with no admitted message spends no model call; injecting context
    // there would manufacture one.
    if (messages.length === 0 || decision.messages.length === 0) return decision
    const channel = store.getChannelSessionBySessionId(agent.session.id)
    if (channel === null) return decision
    const origin = resolveOrigin(messages)
    const inbound = resolveInbound(store, channel, messages, origin)
    return {
      ...decision,
      messages: [channelContextMessage({ channel, inbound, origin }), ...decision.messages],
    }
  }, { prepend: true }), 'agentops-channel-gateway: channel context')
}
