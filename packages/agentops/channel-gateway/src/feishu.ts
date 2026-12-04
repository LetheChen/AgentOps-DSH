/**
 * Feishu callback authentication, event decoding, and outbound text delivery.
 *
 * @module @agentops/dsh-channel-gateway/feishu
 */

import { createCipheriv, createDecipheriv, createHash, timingSafeEqual } from 'node:crypto'

import {
  feishuConversationKey,
  feishuTextReply,
  feishuMarkdownReply,
  normalizeFeishuMessage,
  readFeishuChallenge,
  type FeishuChallenge,
} from '@agentops/dsh-capability/feishu-channel'

import type { FeishuAppCredentials } from './credentials.ts'
import type { ChannelIngressMessage } from './ingress.ts'

/** Parsed callback body and the URL-verification challenge, when present. */
export interface FeishuDecodedCallback {
  readonly payload: Readonly<Record<string, unknown>>
  readonly challenge: FeishuChallenge | null
}

/** One Feishu API failure with a safe diagnostic message. */
export class FeishuApiError extends Error {
  /**
   * @param message - safe diagnostic.
   * @param status - HTTP status when available.
   */
  constructor(message: string, readonly status?: number) {
    super(message)
    this.name = 'FeishuApiError'
  }
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be a JSON object`)
  }
  return value as Record<string, unknown>
}

function string(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function scalar(value: unknown, fallback: number): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : String(fallback)
}

function constantTimeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * Verify Feishu's callback signature over the exact request body.
 * @param timestamp - `X-Lark-Request-Timestamp` header.
 * @param nonce - `X-Lark-Request-Nonce` header.
 * @param encryptKey - app event encryption key.
 * @param rawBody - exact UTF-8 body received from Feishu.
 * @param signature - `X-Lark-Signature` header.
 * @returns whether the signature is valid.
 */
export function verifyFeishuSignature(
  timestamp: string,
  nonce: string,
  encryptKey: string,
  rawBody: string,
  signature: string,
): boolean {
  if (timestamp === '' || nonce === '' || encryptKey === '' || signature === '') return false
  const expected = createHash('sha256')
    .update(`${timestamp}${nonce}${encryptKey}${rawBody}`)
    .digest('hex')
  return constantTimeEqual(expected, signature.trim().toLowerCase())
}

/**
 * Decrypt one Feishu encrypted callback payload.
 * @param encrypted - base64 ciphertext.
 * @param encryptKey - app event encryption key.
 * @returns decrypted UTF-8 JSON text.
 */
export function decryptFeishuPayload(encrypted: string, encryptKey: string): string {
  const key = createHash('sha256').update(encryptKey).digest()
  const ciphertext = Buffer.from(encrypted, 'base64')
  if (ciphertext.length <= 16 || ciphertext.length % 16 !== 0) {
    throw new TypeError('encrypted Feishu payload has an invalid length')
  }
  const iv = ciphertext.subarray(0, 16)
  const decipher = createDecipheriv('aes-256-cbc', key, iv)
  const plaintext = Buffer.concat([decipher.update(ciphertext.subarray(16)), decipher.final()])
  return plaintext.toString('utf8')
}

/**
 * Encrypt a test or diagnostic Feishu payload with the documented callback format.
 * @param plaintext - UTF-8 payload.
 * @param encryptKey - app event encryption key.
 * @returns base64 IV-prefixed ciphertext.
 */
export function encryptFeishuPayload(plaintext: string, encryptKey: string): string {
  const key = createHash('sha256').update(encryptKey).digest()
  const iv = Buffer.alloc(16, 7)
  const cipher = createCipheriv('aes-256-cbc', key, iv)
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return Buffer.concat([iv, ciphertext]).toString('base64')
}

/**
 * Decode a Feishu callback body after signature verification.
 * @param rawBody - exact callback body.
 * @param encryptKey - app event encryption key.
 * @returns the decrypted payload and challenge when this is URL verification.
 */
export function decodeFeishuCallback(rawBody: string, encryptKey: string): FeishuDecodedCallback {
  let outer: unknown
  try {
    outer = JSON.parse(rawBody)
  } catch {
    throw new TypeError('Feishu callback body is not JSON')
  }
  const envelope = object(outer, 'Feishu callback body')
  const encrypted = string(envelope.encrypt)
  const decoded = encrypted === '' ? envelope : object(JSON.parse(decryptFeishuPayload(encrypted, encryptKey)), 'Feishu callback payload')
  return { payload: decoded, challenge: readFeishuChallenge(decoded) }
}

/**
 * Read the verification token from a decrypted Feishu callback.
 * @param payload - callback payload.
 * @returns the event or challenge token.
 */
export function readFeishuVerificationToken(payload: Readonly<Record<string, unknown>>): string {
  const header = payload.header === undefined ? null : object(payload.header, 'Feishu event header')
  return string(payload.token) || (header === null ? '' : string(header.token))
}

/**
 * Compare the callback verification token without early string exits.
 * @param actual - token carried by the decrypted callback.
 * @param expected - configured verification token.
 * @returns whether the tokens match.
 */
export function feishuVerificationTokenMatches(actual: string, expected: string): boolean {
  return actual !== '' && expected !== '' && constantTimeEqual(actual, expected)
}

/**
 * Validate the app id carried by one event when present.
 * @param payload - decrypted callback payload.
 * @param expectedAppId - configured Feishu app id.
 * @returns true for URL verification or a matching app id.
 */
export function feishuAppIdMatches(payload: Readonly<Record<string, unknown>>, expectedAppId: string): boolean {
  if (readFeishuChallenge(payload) !== null) return true
  const header = payload.header === undefined ? null : object(payload.header, 'Feishu event header')
  const appId = header === null ? '' : string(header.app_id)
  return appId === '' || appId === expectedAppId
}

/**
 * Normalize a supported Feishu message.
 * @param payload - decrypted callback payload.
 * @param channelInstanceId - capability instance id.
 * @returns normalized inbound text, or null for an ignored event.
 */
export function feishuInbound(payload: unknown, channelInstanceId: string): ChannelIngressMessage | null {
  const message = normalizeFeishuMessage(payload, channelInstanceId)
  if (message === null) return null
  return {
    ...message,
    platform: 'feishu',
    conversationKey: feishuConversationKey(message.externalChatId, message.externalThreadId),
  }
}

/** Cached tenant token and expiry for one Feishu app. */
interface FeishuReplyPayload {
  readonly msg_type: string
  readonly content: string
}

/** Feishu HTTP client with per-application tenant-token caching. */
export class FeishuApiClient {
  readonly #fetch: typeof fetch
  readonly #now: () => number
  readonly #tokens = new Map<string, { token: string; expiresAt: number }>()

  /**
   * @param fetchImpl - HTTP transport.
   * @param now - clock used to expire cached tokens.
   */
  constructor(fetchImpl: typeof fetch = fetch, now: () => number = Date.now) {
    this.#fetch = fetchImpl
    this.#now = now
  }

  async #token(credentials: FeishuAppCredentials, credentialGeneration: string): Promise<string> {
    const key = `${credentials.appId}:${credentialGeneration}`
    const cached = this.#tokens.get(key)
    if (cached !== undefined && cached.expiresAt > this.#now()) return cached.token
    const response = await this.#fetch(`${credentials.baseUrl}/open-apis/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app_id: credentials.appId, app_secret: credentials.appSecret }),
    })
    const body = object(await response.json(), 'Feishu token response')
    if (!response.ok || body.code !== 0 || string(body.tenant_access_token) === '') {
      throw new FeishuApiError(`Feishu token request failed: ${scalar(body.code, response.status)} ${string(body.msg) || string(body.message)}`, response.status)
    }
    const expiresIn = typeof body.expire === 'number' && Number.isFinite(body.expire) ? body.expire : 7200
    const token = string(body.tenant_access_token)
    this.#tokens.set(key, { token, expiresAt: this.#now() + Math.max(60, expiresIn - 60) * 1000 })
    return token
  }

  /**
   * Reply to one Feishu message so thread and chat attribution stay intact.
   * @param credentials - app identity and API origin.
   * @param credentialGeneration - credential revision used for token caching.
   * @param messageId - inbound message id.
   * @param text - user-visible text.
   * @returns completion after Feishu accepts the reply.
   */
  async replyText(
    credentials: FeishuAppCredentials,
    credentialGeneration: string,
    messageId: string,
    text: string,
  ): Promise<void> {
    const token = await this.#token(credentials, credentialGeneration)
    const send = async (payload: FeishuReplyPayload): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> => {
      const response = await this.#fetch(
        `${credentials.baseUrl}/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reply`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(payload),
        },
      )
      const body = object(await response.json(), 'Feishu send response')
      return { ok: response.ok && body.code === 0, status: response.status, body }
    }
    const rich = await send(feishuMarkdownReply(text))
    if (rich.ok) return
    const fallback = await send(feishuTextReply(text))
    if (fallback.ok) return
    throw new FeishuApiError(`Feishu send failed: ${scalar(fallback.body.code, fallback.status)} ${String(fallback.body.msg)}`, fallback.status)
  }

  /**
   * Reply with one interactive Markdown card and return its platform message id.
   * @param credentials - app identity and API origin.
   * @param credentialGeneration - credential revision used for token caching.
   * @param messageId - inbound message id to reply to.
   * @param markdown - Markdown source rendered by the card.
   * @returns the sent message id used for later card updates.
   */
  async replyCard(
    credentials: FeishuAppCredentials,
    credentialGeneration: string,
    messageId: string,
    markdown: string,
  ): Promise<string> {
    const token = await this.#token(credentials, credentialGeneration)
    const response = await this.#fetch(
      `${credentials.baseUrl}/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reply`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(feishuMarkdownReply(markdown)),
      },
    )
    const body = object(await response.json(), 'Feishu card reply response')
    if (!response.ok || body.code !== 0) {
      throw new FeishuApiError(`Feishu send failed: ${scalar(body.code, response.status)} ${string(body.msg)}`, response.status)
    }
    const data = body.data === undefined ? undefined : object(body.data, 'Feishu card reply data')
    const sent = data === undefined ? '' : string(data.message_id)
    if (sent === '') throw new FeishuApiError('Feishu card reply response has no message id', response.status)
    return sent
  }

  /**
   * Replace the content of one interactive card message.
   * @param credentials - app identity and API origin.
   * @param credentialGeneration - credential revision used for token caching.
   * @param messageId - card message id returned by replyCard.
   * @param markdown - new Markdown source.
   * @returns completion after Feishu accepts the update.
   */
  async updateCard(
    credentials: FeishuAppCredentials,
    credentialGeneration: string,
    messageId: string,
    markdown: string,
  ): Promise<void> {
    const token = await this.#token(credentials, credentialGeneration)
    const response = await this.#fetch(
      `${credentials.baseUrl}/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`,
      {
        method: 'PATCH',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ content: feishuMarkdownReply(markdown).content }),
      },
    )
    const body = object(await response.json(), 'Feishu card update response')
    if (!response.ok || body.code !== 0) {
      throw new FeishuApiError(`Feishu update failed: ${scalar(body.code, response.status)} ${string(body.msg)}`, response.status)
    }
  }
}
