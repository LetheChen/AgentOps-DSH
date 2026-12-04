/**
 * Pure Feishu event normalization for the inbound channel gateway.
 *
 * This module does not verify signatures, open a connection, or send network
 * requests. The adapter owns those effects; this layer keeps platform payloads
 * out of the session bridge and gives both a tested normalization contract.
 *
 * @module @agentops/dsh-capability/feishu-channel
 */

import type { ChannelInboundInput } from './types.ts'

/** A URL verification request sent by Feishu before event delivery starts. */
export interface FeishuChallenge {
  readonly challenge: string
}

/** One normalized Feishu text or rich-text message. */
export interface FeishuMessage extends ChannelInboundInput {
  readonly text: string
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}

function flattenPost(value: unknown): string {
  if (Array.isArray(value)) return value.map(flattenPost).filter(Boolean).join('')
  const item = record(value)
  if (item === null) return typeof value === 'string' ? value : ''
  const tag = text(item.tag)
  if (tag === 'text' || tag === 'a') return text(item.text) || text(item.content)
  if (tag === 'at') return text(item.user_name) === '' ? '' : `@${text(item.user_name)}`
  return flattenPost(item.text) || flattenPost(item.content) || flattenPost(item.children)
}

function messageText(messageType: string, rawContent: unknown): string {
  const content = parseJson(rawContent)
  if (messageType === 'text') {
    return text(record(content)?.text).trim()
  }
  if (messageType === 'post') {
    const post = record(content)?.post
    const localized = post === undefined ? undefined : record(post)?.zh_cn ?? record(post)?.en_us
    const body = record(localized)
    if (body !== null) {
      return [text(body.title), flattenPost(body.content)].filter(Boolean).join('\n').trim()
    }
  }
  return ''
}

/**
 * Extract the URL-verification challenge when the payload is a challenge event.
 * @param payload - decoded event body.
 * @returns the challenge token, or null for a normal event.
 */
export function readFeishuChallenge(payload: unknown): FeishuChallenge | null {
  const body = record(payload)
  if (body === null || text(body.type) !== 'url_verification') return null
  const challenge = text(body.challenge).trim()
  return challenge === '' ? null : { challenge }
}

/**
 * Normalize one Feishu `im.message.receive_v1` event for the local gateway.
 *
 * Bot senders, unsupported message types, missing identities, and empty text
 * return null so the adapter can acknowledge them without creating a turn.
 * @param payload - decrypted event body.
 * @param channelInstanceId - capability instance receiving the event.
 * @returns a durable inbound input, or null when the event needs no Agent turn.
 */
export function normalizeFeishuMessage(payload: unknown, channelInstanceId: string): FeishuMessage | null {
  const body = record(payload)
  if (body === null) return null
  const header = record(body.header)
  if (header === null || text(header.event_type) !== 'im.message.receive_v1') return null
  const event = record(body.event)
  if (event === null) return null
  const sender = record(event.sender)
  if (sender === null || text(sender.sender_type) !== 'user') return null
  const senderId = record(sender.sender_id)
  const message = record(event.message)
  if (senderId === null || message === null) return null
  const messageId = text(message.message_id).trim()
  const eventId = text(header.event_id).trim()
  const chatId = text(message.chat_id).trim()
  const externalUserId = text(senderId.open_id).trim()
  if (messageId === '' || eventId === '' || chatId === '' || externalUserId === '') return null
  const messageType = text(message.message_type).trim()
  const content = messageText(messageType, message.content)
  if (content === '') return null
  return {
    channelInstanceId,
    platformEventId: eventId,
    platformMessageId: messageId,
    externalChatId: chatId,
    externalThreadId: text(message.thread_id).trim(),
    externalUserId,
    source: {
      kind: 'feishu',
      message_type: messageType,
      text: content,
      chat_type: text(message.chat_type),
      tenant_key: text(header.tenant_key),
    },
    text: content,
  }
}

/**
 * Build a stable key for one external conversation.
 * @param chatId - Feishu chat id.
 * @param threadId - optional topic id; empty for a non-thread message.
 * @returns a collision-safe JSON tuple.
 */
export function feishuConversationKey(chatId: string, threadId: string): string {
  return JSON.stringify([chatId.trim(), threadId.trim()])
}

/**
 * Build the JSON message content for a Feishu text reply.
 * @param content - user-visible text.
 * @returns the reply API message body.
 */
export function feishuTextReply(content: string): { readonly msg_type: 'text'; readonly content: string } {
  return { msg_type: 'text', content: JSON.stringify({ text: content }) }
}

/**
 * Build the JSON message content for a Feishu rich-text reply.
 * @param content - user-visible text.
 * @param title - card title.
 * @returns the reply API message body.
 */
export function feishuPostReply(
  content: string,
  title: string,
): { readonly msg_type: 'post'; readonly content: string } {
  return {
    msg_type: 'post',
    content: JSON.stringify({
      post: {
        zh_cn: {
          title,
          content: [[{ tag: 'text', text: content }]],
        },
      },
    }),
  }
}

/**
 * Build the JSON message content for a Feishu interactive Markdown card reply.
 * The card v2 markdown element renders headings, lists, emphasis, links, and code blocks.
 * @param content - Markdown source rendered by the card.
 * @returns the reply API message body.
 */
export function feishuMarkdownReply(content: string): { readonly msg_type: 'interactive'; readonly content: string } {
  return {
    msg_type: 'interactive',
    content: JSON.stringify({
      schema: '2.0',
      config: { wide_screen_mode: true },
      body: {
        elements: [
          { tag: 'markdown', content },
        ],
      },
    }),
  }
}
