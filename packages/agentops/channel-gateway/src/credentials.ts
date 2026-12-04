/**
 * Credential-envelope and connector-config parsing for channel adapters.
 *
 * The capability store seals one JSON string per bot instance. Platform
 * adapters receive only the parsed app identity needed to verify callbacks and
 * send replies.
 *
 * @module @agentops/dsh-channel-gateway/credentials
 */

import type { ChannelInstanceRuntime, FeishuSubscriptionMode } from '@agentops/dsh-capability'

/** Feishu application identity and callback secret. */
export interface FeishuAppCredentials {
  readonly platform: 'feishu'
  readonly transport: FeishuSubscriptionMode
  readonly appId: string
  readonly appSecret: string
  readonly verificationToken: string
  readonly encryptKey: string
  readonly baseUrl: string
}

/** WeCom application identity and callback secret. */
export interface WeComAppCredentials {
  readonly platform: 'wecom'
  readonly corpId: string
  readonly agentId: string
  readonly corpSecret: string
  readonly token: string
  readonly encodingAesKey: string
  readonly baseUrl: string
}

/** WeCom intelligent-robot (aibot) long-connection identity. */
export interface WeComAiBotCredentials {
  readonly platform: 'wecom-aibot'
  readonly botId: string
  readonly secret: string
  readonly wsUrl: string
}

/** One parsed bot application identity. */
export type ChannelAppCredentials = FeishuAppCredentials | WeComAppCredentials | WeComAiBotCredentials

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be a JSON object`)
  }
  return value as Record<string, unknown>
}

function requiredString(record: Record<string, unknown>, field: string): string {
  const value = record[field]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`channel credential field ${field} must be a non-empty string`)
  }
  return value.trim()
}

function configString(runtime: ChannelInstanceRuntime, field: string): string {
  return requiredString(runtime.config, field)
}

function configText(runtime: ChannelInstanceRuntime, field: string): string {
  const value = runtime.config[field]
  return typeof value === 'string' ? value.trim() : ''
}

function secretObject(secret: string | null): Record<string, unknown> {
  if (secret === null || secret.trim() === '') throw new TypeError('channel instance credential is missing')
  let parsed: unknown
  try {
    parsed = JSON.parse(secret)
  } catch {
    throw new TypeError('channel instance credential envelope is not JSON')
  }
  const value = object(parsed, 'channel instance credential envelope')
  if (value.version !== 1) throw new TypeError('channel instance credential envelope version must be 1')
  return value
}

/**
 * Parse one Feishu bot instance.
 * @param runtime - decrypted instance configuration and credential envelope.
 * @returns the Feishu app identity.
 */
export function parseFeishuCredentials(runtime: ChannelInstanceRuntime): FeishuAppCredentials {
  if (runtime.capabilityId !== 'feishu-im') throw new TypeError(`${runtime.instanceId} is not a feishu-im instance`)
  const secret = secretObject(runtime.secret)
  const requestedTransport = configText(runtime, 'transport') || 'websocket'
  if (requestedTransport !== 'websocket' && requestedTransport !== 'webhook') {
    throw new TypeError('Feishu transport must be websocket or webhook')
  }
  const webhook = requestedTransport === 'webhook'
  return {
    platform: 'feishu',
    transport: requestedTransport,
    appId: configString(runtime, 'app_id'),
    appSecret: requiredString(secret, 'app_secret'),
    verificationToken: webhook ? requiredString(secret, 'verification_token') : '',
    encryptKey: webhook ? requiredString(secret, 'encrypt_key') : '',
    baseUrl: configString(runtime, 'base_url').replace(/\/+$/, ''),
  }
}

/**
 * Parse one WeCom bot instance.
 * @param runtime - decrypted instance configuration and credential envelope.
 * @returns the WeCom app identity.
 */
export function parseWeComCredentials(runtime: ChannelInstanceRuntime): WeComAppCredentials {
  if (runtime.capabilityId !== 'wecom-app') throw new TypeError(`${runtime.instanceId} is not a wecom-app instance`)
  const secret = secretObject(runtime.secret)
  const agentId = configString(runtime, 'agent_id')
  if (!/^[1-9][0-9]*$/.test(agentId) || !Number.isSafeInteger(Number(agentId))) {
    throw new TypeError('WeCom agent_id must be a positive safe integer')
  }
  return {
    platform: 'wecom',
    corpId: configString(runtime, 'corp_id'),
    agentId,
    corpSecret: requiredString(secret, 'corp_secret'),
    token: requiredString(secret, 'token'),
    encodingAesKey: requiredString(secret, 'encoding_aes_key'),
    baseUrl: 'https://qyapi.weixin.qq.com',
  }
}

/**
 * Parse a bot instance according to its capability id.
 * @param runtime - decrypted instance configuration and credential envelope.
 * @returns the matching platform identity.
 */
/**
 * Parse one WeCom intelligent-robot (aibot) long-connection instance.
 * @param runtime - decrypted instance configuration and credential envelope.
 * @returns the bot id, secret, and WebSocket endpoint.
 */
export function parseWeComAiBotCredentials(runtime: ChannelInstanceRuntime): WeComAiBotCredentials {
  if (runtime.capabilityId !== 'wecom-aibot') throw new TypeError(`${runtime.instanceId} is not a wecom-aibot instance`)
  const secret = secretObject(runtime.secret)
  const wsUrl = configText(runtime, 'ws_url')
  return {
    platform: 'wecom-aibot',
    botId: configString(runtime, 'bot_id'),
    secret: requiredString(secret, 'secret'),
    wsUrl: wsUrl === '' ? 'wss://openws.work.weixin.qq.com' : wsUrl,
  }
}

/**
 * Parse the credential envelope for any supported inbound channel instance.
 * @param runtime - decrypted channel instance.
 * @returns platform-specific credentials.
 */
export function parseChannelCredentials(runtime: ChannelInstanceRuntime): ChannelAppCredentials {
  if (runtime.capabilityId === 'feishu-im') return parseFeishuCredentials(runtime)
  if (runtime.capabilityId === 'wecom-aibot') return parseWeComAiBotCredentials(runtime)
  return parseWeComCredentials(runtime)
}
