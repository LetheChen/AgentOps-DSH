/**
 * Public platform callback routes for Feishu and WeCom.
 *
 * These routes are intentionally separate from the authenticated Web GUI API:
 * platform servers authenticate with callback signatures over the exact raw
 * body rather than a browser session.
 *
 * @module @agentops/dsh-channel-gateway/http
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { CapabilityRuntimeService } from '@agentops/dsh-capability'
import type { WebRoute } from '@deepseek-ai/dsh-host-webserver'

import { parseFeishuCredentials, parseWeComCredentials } from './credentials.ts'
import {
  decodeFeishuCallback,
  feishuAppIdMatches,
  feishuInbound,
  feishuVerificationTokenMatches,
  readFeishuVerificationToken,
  verifyFeishuSignature,
} from './feishu.ts'
import type { ChannelIngress } from './ingress.ts'
import {
  decryptWeComMessage,
  normalizeWeComMessage,
  readWeComEncryptedBody,
  verifyWeComSignature,
} from './wecom.ts'

/** HTTP adapter configuration. */
export interface ChannelHttpConfig {
  readonly basePath: string
  readonly maxBodyBytes: number
}

/** A request rejected with an HTTP status and safe message. */
export class ChannelHttpError extends Error {
  /**
   * @param status - response status.
   * @param message - safe client-facing message.
   */
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'ChannelHttpError'
  }
}

/**
 * Read one bounded UTF-8 request body.
 * @param request - incoming request.
 * @param maxBytes - maximum accepted bytes.
 * @returns the exact decoded body.
 */
export async function readBoundedUtf8Body(request: IncomingMessage, maxBytes: number): Promise<string> {
  const declared = request.headers['content-length']
  if (declared !== undefined) {
    if (!/^[0-9]+$/.test(declared)) throw new ChannelHttpError(400, 'invalid content-length')
    if (Number(declared) > maxBytes) throw new ChannelHttpError(413, 'request body is too large')
  }
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    bytes += buffer.length
    if (bytes > maxBytes) throw new ChannelHttpError(413, 'request body is too large')
    chunks.push(buffer)
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
  } catch {
    throw new ChannelHttpError(400, 'request body is not UTF-8')
  }
}

function header(request: IncomingMessage, name: string): string {
  const value = request.headers[name]
  if (typeof value !== 'string' || value.trim() === '') throw new ChannelHttpError(401, `missing ${name}`)
  return value.trim()
}

function query(url: URL, name: string): string {
  const value = url.searchParams.get(name)?.trim() ?? ''
  if (value === '') throw new ChannelHttpError(401, `missing ${name}`)
  return value
}

function respond(response: ServerResponse, status: number, contentType: string, body: string): void {
  response.writeHead(status, { 'content-type': contentType })
  response.end(body)
}

function routeParts(pathname: string, basePath: string): readonly [string, 'feishu' | 'wecom'] | null {
  if (pathname !== basePath && !pathname.startsWith(`${basePath}/`)) return null
  const parts = pathname.slice(basePath.length).split('/').filter(Boolean)
  if (parts.length !== 2) return null
  const [instanceId, platform] = parts
  if (instanceId === undefined || (platform !== 'feishu' && platform !== 'wecom')) return null
  return [decodeURIComponent(instanceId), platform]
}

/**
 * Create one public callback handler.
 * @param ctx - host context for diagnostics.
 * @param runtime - decrypted bot instance resolver.
 * @param ingress - policy and Agent admission service.
 * @param config - route prefix and body ceiling.
 * @returns a WebServer route handler.
 */
export function createChannelHttpHandler(
  ctx: Context,
  runtime: CapabilityRuntimeService,
  ingress: ChannelIngress,
  config: ChannelHttpConfig,
): WebRoute['handler'] {
  return async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://localhost')
      const route = routeParts(url.pathname, config.basePath)
      if (route === null) throw new ChannelHttpError(404, 'not found')
      const [instanceId, platform] = route
      if (platform === 'feishu') {
        await handleFeishu(request, response, url, instanceId, runtime, ingress, config.maxBodyBytes)
        return
      }
      await handleWeCom(request, response, url, instanceId, runtime, ingress, config.maxBodyBytes)
    } catch (error: unknown) {
      if (error instanceof ChannelHttpError) {
        respond(response, error.status, 'text/plain; charset=utf-8', error.message)
        return
      }
      ctx.logger.warn(`channel callback failed: ${error instanceof Error ? error.message : String(error)}`)
      respond(response, 503, 'text/plain; charset=utf-8', 'channel callback unavailable')
    }
  }
}

async function handleFeishu(
  request: IncomingMessage,
  response: ServerResponse,
  _url: URL,
  instanceId: string,
  runtime: CapabilityRuntimeService,
  ingress: ChannelIngress,
  maxBodyBytes: number,
): Promise<void> {
  if (request.method !== 'POST') throw new ChannelHttpError(405, 'method not allowed')
  const credentials = parseFeishuCredentials(runtime.resolveChannelInstance(instanceId))
  if (credentials.transport !== 'webhook') throw new ChannelHttpError(409, 'Feishu instance uses websocket delivery')
  const body = await readBoundedUtf8Body(request, maxBodyBytes)
  if (!verifyFeishuSignature(
    header(request, 'x-lark-request-timestamp'),
    header(request, 'x-lark-request-nonce'),
    credentials.encryptKey,
    body,
    header(request, 'x-lark-signature'),
  )) throw new ChannelHttpError(401, 'invalid Feishu signature')
  const decoded = decodeFeishuCallback(body, credentials.encryptKey)
  if (!feishuVerificationTokenMatches(readFeishuVerificationToken(decoded.payload), credentials.verificationToken)) {
    throw new ChannelHttpError(403, 'invalid Feishu verification token')
  }
  if (!feishuAppIdMatches(decoded.payload, credentials.appId)) throw new ChannelHttpError(403, 'Feishu app id mismatch')
  if (decoded.challenge !== null) {
    respond(response, 200, 'application/json; charset=utf-8', JSON.stringify({ challenge: decoded.challenge.challenge }))
    return
  }
  const message = feishuInbound(decoded.payload, instanceId)
  if (message !== null) ingress.accept(message)
  respond(response, 200, 'application/json; charset=utf-8', JSON.stringify({ code: 0, msg: 'success' }))
}

async function handleWeCom(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  instanceId: string,
  runtime: CapabilityRuntimeService,
  ingress: ChannelIngress,
  maxBodyBytes: number,
): Promise<void> {
  const credentials = parseWeComCredentials(runtime.resolveChannelInstance(instanceId))
  if (request.method === 'GET') {
    const timestamp = query(url, 'timestamp')
    const nonce = query(url, 'nonce')
    const encrypted = query(url, 'echostr')
    if (!verifyWeComSignature(credentials.token, timestamp, nonce, encrypted, query(url, 'msg_signature'))) {
      throw new ChannelHttpError(403, 'invalid WeCom signature')
    }
    const plain = decryptWeComMessage(encrypted, credentials.encodingAesKey)
    if (plain.receiveId !== credentials.corpId) throw new ChannelHttpError(403, 'WeCom corporation mismatch')
    respond(response, 200, 'text/plain; charset=utf-8', plain.message)
    return
  }
  if (request.method !== 'POST') throw new ChannelHttpError(405, 'method not allowed')
  const timestamp = query(url, 'timestamp')
  const nonce = query(url, 'nonce')
  const encrypted = readWeComEncryptedBody(await readBoundedUtf8Body(request, maxBodyBytes))
  if (!verifyWeComSignature(credentials.token, timestamp, nonce, encrypted, query(url, 'msg_signature'))) {
    throw new ChannelHttpError(403, 'invalid WeCom signature')
  }
  const plain = decryptWeComMessage(encrypted, credentials.encodingAesKey)
  if (plain.receiveId !== credentials.corpId) throw new ChannelHttpError(403, 'WeCom corporation mismatch')
  const message = normalizeWeComMessage(plain.message, instanceId, credentials.corpId, credentials.agentId)
  if (message !== null) ingress.accept(message)
  respond(response, 200, 'text/plain; charset=utf-8', 'success')
}
