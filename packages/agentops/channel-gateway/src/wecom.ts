/**
 * WeCom encrypted callback handling and application-message delivery.
 *
 * @module @agentops/dsh-channel-gateway/wecom
 */

import { createDecipheriv, createHash, timingSafeEqual } from 'node:crypto'
import { XMLParser } from 'fast-xml-parser'


import type { WeComAppCredentials } from './credentials.ts'
import type { ChannelIngressMessage } from './ingress.ts'

/** One decrypted WeCom callback message. */
export interface WeComDecryptedMessage {
  readonly message: string
  readonly receiveId: string
}

/** One normalized WeCom text message. */
export interface WeComInbound extends ChannelIngressMessage {
  readonly platform: 'wecom'
}

/** One WeCom API failure with a safe diagnostic. */
export class WeComApiError extends Error {
  /**
   * @param message - safe diagnostic.
   * @param code - WeCom `errcode` when available.
   */
  constructor(message: string, readonly code?: number) {
    super(message)
    this.name = 'WeComApiError'
  }
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`)
  }
  return value as Record<string, unknown>
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function parser(): XMLParser {
  return new XMLParser({
    ignoreAttributes: true,
    processEntities: false,
    parseTagValue: false,
    trimValues: false,
  })
}

function parseXml(xml: string): Record<string, unknown> {
  const parsed: unknown = parser().parse(xml)
  return record(record(parsed, 'WeCom XML document').xml, 'WeCom XML root')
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
 * Compute the WeCom callback signature.
 * @param token - callback token.
 * @param timestamp - callback timestamp.
 * @param nonce - callback nonce.
 * @param encrypted - encrypted payload or challenge.
 * @returns lowercase SHA-1 hex digest.
 */
export function weComSignature(token: string, timestamp: string, nonce: string, encrypted: string): string {
  return createHash('sha1').update([token, timestamp, nonce, encrypted].sort().join('')).digest('hex')
}

/**
 * Verify a WeCom callback signature.
 * @param token - callback token.
 * @param timestamp - callback timestamp.
 * @param nonce - callback nonce.
 * @param encrypted - encrypted payload or challenge.
 * @param signature - callback-provided signature.
 * @returns whether the signature matches.
 */
export function verifyWeComSignature(
  token: string,
  timestamp: string,
  nonce: string,
  encrypted: string,
  signature: string,
): boolean {
  if (token === '' || timestamp === '' || nonce === '' || encrypted === '' || signature === '') return false
  return constantTimeEqual(weComSignature(token, timestamp, nonce, encrypted), signature.trim().toLowerCase())
}

/**
 * Decrypt one WeCom callback payload or URL-verification challenge.
 * @param encrypted - base64 ciphertext.
 * @param encodingAesKey - 43-character EncodingAESKey.
 * @returns decrypted message and receive id.
 */
export function decryptWeComMessage(encrypted: string, encodingAesKey: string): WeComDecryptedMessage {
  const key = Buffer.from(`${encodingAesKey}=`, 'base64')
  if (key.length !== 32) throw new TypeError('WeCom EncodingAESKey must decode to 32 bytes')
  const decipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16))
  decipher.setAutoPadding(false)
  const plain = Buffer.concat([decipher.update(Buffer.from(encrypted, 'base64')), decipher.final()])
  const padding = plain.at(-1)
  if (padding === undefined || padding < 1 || padding > 32 || padding > plain.length) {
    throw new TypeError('WeCom ciphertext has invalid PKCS#7 padding')
  }
  const unpadded = plain.subarray(0, plain.length - padding)
  if (unpadded.length < 20) throw new TypeError('WeCom ciphertext is too short')
  const messageLength = unpadded.readUInt32BE(16)
  const end = 20 + messageLength
  if (end > unpadded.length) throw new TypeError('WeCom ciphertext message length is invalid')
  return {
    message: unpadded.subarray(20, end).toString('utf8'),
    receiveId: unpadded.subarray(end).toString('utf8'),
  }
}

/**
 * Read the encrypted node from a WeCom callback envelope.
 * @param xml - callback request body.
 * @returns the ciphertext.
 */
export function readWeComEncryptedBody(xml: string): string {
  const encrypted = text(parseXml(xml).Encrypt)
  if (encrypted === '') throw new TypeError('WeCom callback body has no Encrypt value')
  return encrypted
}

/**
 * Normalize one decrypted WeCom text message.
 * @param xml - decrypted callback XML.
 * @param channelInstanceId - capability instance id.
 * @param corpId - configured corporation id.
 * @param agentId - configured application agent id.
 * @returns normalized text, or null for unsupported or foreign messages.
 */
export function normalizeWeComMessage(
  xml: string,
  channelInstanceId: string,
  corpId: string,
  agentId: string,
): WeComInbound | null {
  const body = parseXml(xml)
  if (text(body.ToUserName) !== corpId || text(body.AgentID) !== agentId) return null
  if (text(body.MsgType) !== 'text') return null
  const externalUserId = text(body.FromUserName)
  const content = text(body.Content)
  if (externalUserId === '' || content === '') return null
  const msgId = text(body.MsgId)
  const createTime = text(body.CreateTime)
  const stableId = msgId === ''
    ? createHash('sha256').update(JSON.stringify([externalUserId, createTime, content])).digest('hex')
    : msgId
  return {
    channelInstanceId,
    platform: 'wecom',
    conversationKey: JSON.stringify([externalUserId, '']),
    platformEventId: `wecom:${stableId}`,
    platformMessageId: `wecom:${stableId}`,
    externalChatId: externalUserId,
    externalThreadId: '',
    externalUserId,
    source: {
      kind: 'wecom',
      message_type: 'text',
      text: content,
      create_time: createTime,
      agent_id: agentId,
    },
    text: content,
  }
}

/**
 * Truncate UTF-8 text to a byte ceiling without splitting a code point.
 * @param value - input text.
 * @param maxBytes - positive byte ceiling.
 * @returns the longest prefix within the ceiling.
 */
export function truncateUtf8(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value
  let end = Math.min(value.length, maxBytes)
  while (end > 0 && Buffer.byteLength(value.slice(0, end), 'utf8') > maxBytes) end -= 1
  return value.slice(0, end)
}

/** Cached access token and expiry for one WeCom application. */
export class WeComApiClient {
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

  async #token(credentials: WeComAppCredentials, credentialGeneration: string): Promise<string> {
    const key = `${credentials.corpId}:${credentials.agentId}:${credentialGeneration}`
    const cached = this.#tokens.get(key)
    if (cached !== undefined && cached.expiresAt > this.#now()) return cached.token
    const url = new URL(`${credentials.baseUrl}/cgi-bin/gettoken`)
    url.searchParams.set('corpid', credentials.corpId)
    url.searchParams.set('corpsecret', credentials.corpSecret)
    const response = await this.#fetch(url, { method: 'GET' })
    const body = record(await response.json(), 'WeCom token response')
    if (!response.ok || body.errcode !== 0 || text(body.access_token) === '') {
      throw new WeComApiError(`WeCom token request failed: ${scalar(body.errcode, response.status)} ${text(body.errmsg)}`, typeof body.errcode === 'number' ? body.errcode : undefined)
    }
    const expiresIn = typeof body.expires_in === 'number' && Number.isFinite(body.expires_in) ? body.expires_in : 7200
    const token = text(body.access_token)
    this.#tokens.set(key, { token, expiresAt: this.#now() + Math.max(60, expiresIn - 60) * 1000 })
    return token
  }

  /**
   * Send one plain-text application message.
   * @param credentials - app identity.
   * @param credentialGeneration - credential revision used for token caching.
   * @param userId - target enterprise member id.
   * @param textBody - user-visible text.
   * @returns completion after WeCom accepts the message.
   */
  async sendText(
    credentials: WeComAppCredentials,
    credentialGeneration: string,
    userId: string,
    textBody: string,
  ): Promise<void> {
    const token = await this.#token(credentials, credentialGeneration)
    const url = new URL(`${credentials.baseUrl}/cgi-bin/message/send`)
    url.searchParams.set('access_token', token)
    const response = await this.#fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        touser: userId,
        msgtype: 'text',
        agentid: Number(credentials.agentId),
        text: { content: truncateUtf8(textBody, 2048) },
      }),
    })
    const body = record(await response.json(), 'WeCom send response')
    if (!response.ok || body.errcode !== 0) {
      throw new WeComApiError(`WeCom send failed: ${scalar(body.errcode, response.status)} ${text(body.errmsg)}`, typeof body.errcode === 'number' ? body.errcode : undefined)
    }
  }
}
