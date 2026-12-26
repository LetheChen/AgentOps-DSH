import assert from 'node:assert/strict'
import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import test from 'node:test'

import { Context } from '@deepseek-ai/cordis'
import { CapabilityStore, type BotBinding, type ChannelInstanceRuntime } from '@agentops/dsh-capability'

import type { MasterKey } from '../../vault/src/crypto.ts'
import { parseFeishuCredentials, parseWeComAiBotCredentials, parseWeComCredentials } from '../src/credentials.ts'
import {
  decodeFeishuCallback,
  encryptFeishuPayload,
  FeishuApiClient,
  feishuInbound,
  verifyFeishuSignature,
} from '../src/feishu.ts'
import { botDeploymentDenial, channelIngressMessageFromInbound } from '../src/ingress.ts'
import { ChannelOutboxWorker, PlatformReplyTransport, type ChannelInstanceResolver, type ChannelReplyTransport } from '../src/outbox.ts'
import { ChannelReplyCollector } from '../src/reply-collector.ts'
import { feishuSdkInbound, type FeishuSdkMessageEvent } from '../src/feishu-ws.ts'
import {
  decryptWeComMessage,
  normalizeWeComMessage,
  verifyWeComSignature,
  weComSignature,
} from '../src/wecom.ts'
import { wecomAiBotInbound } from '../src/wecom-aibot-ws.ts'

const key: MasterKey = { key: Buffer.alloc(32, 3), source: 'env' }

function feishuRuntime(secret: string): ChannelInstanceRuntime {
  return {
    instanceId: 'feishu_personal',
    capabilityId: 'feishu-im',
    name: 'Personal Feishu',
    config: { app_id: 'cli_test', base_url: 'https://open.feishu.cn', transport: 'webhook' },
    secret,
    credentialGeneration: 'generation-1',
  }
}

function feishuSocketRuntime(secret: string): ChannelInstanceRuntime {
  return {
    instanceId: 'feishu_socket',
    capabilityId: 'feishu-im',
    name: 'Socket Feishu',
    config: { app_id: 'cli_socket', base_url: 'https://open.feishu.cn', transport: 'websocket' },
    secret,
    credentialGeneration: 'generation-1',
  }
}

function wecomRuntime(secret: string): ChannelInstanceRuntime {
  return {
    instanceId: 'wecom_personal',
    capabilityId: 'wecom-app',
    name: 'Personal WeCom',
    config: { corp_id: 'ww_corp', agent_id: '100001' },
    secret,
    credentialGeneration: 'generation-1',
  }
}

function encryptWeCom(message: string, receiveId: string, encodingAesKey: string): string {
  const aesKey = Buffer.from(`${encodingAesKey}=`, 'base64')
  const length = Buffer.alloc(4)
  const payload = Buffer.from(message)
  length.writeUInt32BE(payload.length)
  const body = Buffer.concat([randomBytes(16), length, payload, Buffer.from(receiveId)])
  const padding = 32 - (body.length % 32)
  const padded = Buffer.concat([body, Buffer.alloc(padding, padding)])
  const cipher = createCipheriv('aes-256-cbc', aesKey, aesKey.subarray(0, 16))
  cipher.setAutoPadding(false)
  return Buffer.concat([cipher.update(padded), cipher.final()]).toString('base64')
}

void test('parses bot credential envelopes and rejects missing callback secrets', () => {
  const feishu = parseFeishuCredentials(feishuRuntime(JSON.stringify({
    version: 1,
    app_secret: 'secret',
    verification_token: 'verify',
    encrypt_key: 'encrypt',
  })))
  assert.equal(feishu.baseUrl, 'https://open.feishu.cn')
  assert.equal(feishu.verificationToken, 'verify')
  assert.throws(() => parseFeishuCredentials(feishuRuntime(JSON.stringify({ version: 1, app_secret: 'secret' }))), /verification_token/)
  const socket = parseFeishuCredentials(feishuSocketRuntime(JSON.stringify({ version: 1, app_secret: 'secret' })))
  assert.equal(socket.transport, 'websocket')
  assert.equal(socket.verificationToken, '')

  const wecom = parseWeComCredentials(wecomRuntime(JSON.stringify({
    version: 1,
    corp_secret: 'corp-secret',
    token: 'token',
    encoding_aes_key: 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG',
  })))
  assert.equal(wecom.agentId, '100001')
})

void test('verifies and decrypts Feishu challenge callbacks', () => {
  const encryptKey = 'encrypt-key'
  const plaintext = JSON.stringify({ type: 'url_verification', challenge: 'challenge-1', token: 'verify' })
  const encrypted = encryptFeishuPayload(plaintext, encryptKey)
  const body = JSON.stringify({ encrypt: encrypted })
  const timestamp = '1700000000'
  const nonce = 'nonce-1'
  const signature = createHash('sha256').update(`${timestamp}${nonce}${encryptKey}${body}`).digest('hex')
  assert.equal(verifyFeishuSignature(timestamp, nonce, encryptKey, body, signature), true)
  assert.equal(verifyFeishuSignature(timestamp, nonce, encryptKey, `${body} `, signature), false)
  assert.deepEqual(decodeFeishuCallback(body, encryptKey).challenge, { challenge: 'challenge-1' })
})

void test('normalizes Feishu messages into a channel conversation key', () => {
  const payload = {
    schema: '2.0',
    header: { event_id: 'event_1', event_type: 'im.message.receive_v1', app_id: 'cli_test' },
    event: {
      sender: { sender_type: 'user', sender_id: { open_id: 'ou_1' } },
      message: {
        message_id: 'om_1',
        chat_id: 'oc_1',
        thread_id: 'omt_1',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: 'hello' }),
      },
    },
  }
  const message = feishuInbound(payload, 'feishu_personal')
  assert.equal(message?.platform, 'feishu')
  assert.equal(message?.conversationKey, '["oc_1","omt_1"]')
  assert.equal(message?.text, 'hello')
})

void test('normalizes flattened Feishu SDK websocket events', () => {
  const event: FeishuSdkMessageEvent = {
    event_id: 'event_socket',
    event_type: 'im.message.receive_v1',
    app_id: 'cli_test',
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_socket' } },
    message: {
      message_id: 'om_socket',
      create_time: '1700000000',
      chat_id: 'oc_socket',
      chat_type: 'p2p',
      message_type: 'text',
      content: JSON.stringify({ text: 'socket hello' }),
    },
  }
  const message = feishuSdkInbound(event, 'feishu_socket')
  assert.equal(message?.platform, 'feishu')
  assert.equal(message?.externalUserId, 'ou_socket')
  assert.equal(message?.platformMessageId, 'om_socket')
  assert.equal(message?.text, 'socket hello')
})

void test('Feishu replies to the source message with the normalized text', async () => {
  const calls: { url: string; init?: RequestInit }[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ url: input instanceof Request ? input.url : input.toString(), ...(init === undefined ? {} : { init }) })
    return new Response(JSON.stringify({ code: 0, msg: 'ok', tenant_access_token: 'tenant-token', expire: 7200 }), { status: 200 })
  }
  const client = new FeishuApiClient(fetchImpl, () => 1_000)
  const credentials = parseFeishuCredentials(feishuRuntime(JSON.stringify({
    version: 1,
    app_secret: 'secret',
    verification_token: 'verify',
    encrypt_key: 'encrypt',
  })))
  await client.replyText(credentials, 'generation-1', 'om_1', 'hello')
  assert.equal(calls[0]?.url.endsWith('/open-apis/auth/v3/tenant_access_token/internal'), true)
  assert.equal(calls[1]?.url.endsWith('/open-apis/im/v1/messages/om_1/reply'), true)
  const body = calls[1]?.init?.body
  if (typeof body !== 'string') throw new Error('Feishu reply request body was not text')
  const parsed: unknown = JSON.parse(body)
  assert.equal(typeof parsed, 'object')
  assert.ok(parsed !== null)
  const sent = parsed as { msg_type: string; content: string }
  assert.equal(sent.msg_type, 'interactive')
  const card = JSON.parse(sent.content) as { schema: string; body: { elements: { tag: string; content: string }[] } }
  assert.equal(card.schema, '2.0')
  assert.equal(card.body.elements[0]?.tag, 'markdown')
  assert.equal(card.body.elements[0]?.content, 'hello')
})

void test('falls back to a plain text reply when the Markdown card is rejected', async () => {
  let replies = 0
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString()
    if (url.includes('/tenant_access_token/internal')) {
      return new Response(JSON.stringify({ code: 0, msg: 'ok', tenant_access_token: 'tenant-token', expire: 7200 }), { status: 200 })
    }
    replies += 1
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as { msg_type?: string } : {}
    return body.msg_type === 'interactive'
      ? new Response(JSON.stringify({ code: 230001, msg: 'card invalid' }), { status: 200 })
      : new Response(JSON.stringify({ code: 0, msg: 'ok' }), { status: 200 })
  }
  const client = new FeishuApiClient(fetchImpl, () => 1_000)
  const credentials = parseFeishuCredentials(feishuRuntime(JSON.stringify({
    version: 1,
    app_secret: 'secret',
    verification_token: 'verify',
    encrypt_key: 'encrypt',
  })))
  await client.replyText(credentials, 'generation-1', 'om_1', 'hello')
  assert.equal(replies, 2)
})

void test('verifies and decrypts WeCom callbacks', () => {
  const encodingAesKey = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'
  const message = '<xml><ToUserName><![CDATA[ww_corp]]></ToUserName><FromUserName><![CDATA[zhangsan]]></FromUserName><CreateTime>1700000000</CreateTime><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[hello]]></Content><MsgId>42</MsgId><AgentID>100001</AgentID></xml>'
  const encrypted = encryptWeCom(message, 'ww_corp', encodingAesKey)
  const signature = weComSignature('token', '1700000000', 'nonce', encrypted)
  assert.equal(verifyWeComSignature('token', '1700000000', 'nonce', encrypted, signature), true)
  const decrypted = decryptWeComMessage(encrypted, encodingAesKey)
  assert.equal(decrypted.receiveId, 'ww_corp')
  assert.equal(decrypted.message, message)
  const inbound = normalizeWeComMessage(decrypted.message, 'wecom_personal', 'ww_corp', '100001')
  assert.equal(inbound?.text, 'hello')
  assert.equal(inbound?.externalUserId, 'zhangsan')
  assert.equal(inbound?.platformEventId, 'wecom:42')
})

void test('rebuilds a durable inbound delivery for startup recovery', () => {
  const inbound = {
    id: 'inbound_recovery',
    channelInstanceId: 'feishu_personal',
    platformEventId: 'event_recovery',
    platformMessageId: 'om_recovery',
    externalChatId: 'oc_recovery',
    externalThreadId: 'omt_recovery',
    externalUserId: 'ou_owner',
    source: { kind: 'feishu', text: 'recover me' },
    status: 'processing' as const,
    createdAt: '2026-11-29T00:00:00.000Z',
    updatedAt: '2026-11-29T00:00:00.000Z',
  }
  const message = channelIngressMessageFromInbound(inbound)
  assert.equal(message?.platform, 'feishu')
  assert.equal(message?.text, 'recover me')
  assert.equal(message?.conversationKey, '["oc_recovery","omt_recovery"]')
})

void test('bot deployment policy limits personal and trusted-group access', () => {
  const personal: BotBinding = {
    channelInstanceId: 'feishu_personal',
    agentPreset: 'manager',
    permissionPreset: 'standard',
    workspacePath: 'C:/workspace/manager',
    deploymentMode: 'personal',
    ownerExternalUserId: 'ou_owner',
    allowedChatIds: [],
    enabled: true,
    createdAt: '2026-11-29T00:00:00.000Z',
    updatedAt: '2026-11-29T00:00:00.000Z',
  }
  assert.equal(botDeploymentDenial(personal, 'ou_owner', 'oc_any'), null)
  assert.match(botDeploymentDenial(personal, 'ou_other', 'oc_any') ?? '', /owner/)
  const trusted = { ...personal, deploymentMode: 'trusted_group' as const, ownerExternalUserId: null, allowedChatIds: ['oc_team'] }
  assert.equal(botDeploymentDenial(trusted, 'ou_any', 'oc_team'), null)
  assert.match(botDeploymentDenial(trusted, 'ou_any', 'oc_public') ?? '', /allowlist/)
})

void test('reply collector correlates channel messages and enqueues final text', () => {
  const store = new CapabilityStore(':memory:', key)
  const ctx = new Context()
  try {
    store.saveInstance({
      instanceId: 'feishu_personal',
      capabilityId: 'feishu-im',
      name: 'Personal Feishu',
      config: { app_id: 'cli_test', base_url: 'https://open.feishu.cn', transport: 'webhook' },
      secret: JSON.stringify({ version: 1, app_secret: 'secret', verification_token: 'verify', encrypt_key: 'encrypt' }),
    })
    store.saveBotBinding({
      channelInstanceId: 'feishu_personal',
      agentPreset: 'manager',
      permissionPreset: 'standard',
      workspacePath: 'C:/workspace/manager',
      deploymentMode: 'personal',
      ownerExternalUserId: 'ou_owner',
    })
    const channel = store.getOrCreateChannelSession({
      channelInstanceId: 'feishu_personal',
      platform: 'feishu',
      externalChatId: 'oc_1',
      externalThreadId: '',
      externalConversationKey: '["oc_1",""]',
      sessionId: 'session-1',
      agentPresetSnapshot: 'manager',
    })
    const inbound = store.recordChannelInbound({
      channelInstanceId: 'feishu_personal',
      platformEventId: 'event-1',
      platformMessageId: 'om_1',
      externalChatId: 'oc_1',
      externalThreadId: '',
      externalUserId: 'ou_owner',
      source: { text: 'hello' },
    }).row
    new ChannelReplyCollector(ctx, store)
    const session = { id: channel.sessionId }
    ctx.emit('session/event', session as never, {
      type: 'turn/start', seq: 0, time: 1, data: { turn: 1 },
    } as never)
    ctx.emit('session/event', session as never, {
      type: 'user/message',
      seq: 1,
      time: 2,
      data: {
        source: {
          kind: 'channel',
          channelInstanceId: 'feishu_personal',
          externalMessageId: 'om_1',
        },
      },
    } as never)
    ctx.emit('session/event', session as never, {
      type: 'assistant/message',
      seq: 2,
      time: 3,
      data: { turn: 1, step: 0, message: { content: [{ type: 'text', text: 'world' }] }, stream: [] },
    } as never)
    ctx.emit('session/event', session as never, {
      type: 'turn/end', seq: 3, time: 4, data: { turn: 1, reason: { kind: 'completed' } },
    } as never)
    const due = store.listDueChannelOutbox()
    assert.equal(due.length, 1)
    assert.equal(due[0]?.payload.text, 'world')
    assert.equal(due[0]?.platformMessageId, 'om_1')
    assert.equal(store.getChannelInboundById(inbound.id)?.status, 'done')
    assert.equal(store.getChannelTurnByInbound(inbound.id)?.status, 'completed')
  } finally {
    void ctx.fiber.dispose()
    store.close()
  }
})

void test('reply collector streams assistant deltas into one card and skips the final outbox row', async () => {
  const store = new CapabilityStore(':memory:', key)
  const ctx = new Context()
  const sent: { source: string; markdown: string }[] = []
  const updates: { messageId: string; markdown: string }[] = []
  try {
    store.saveInstance({
      instanceId: 'feishu_personal',
      capabilityId: 'feishu-im',
      name: 'Personal Feishu',
      config: { app_id: 'cli_test', base_url: 'https://open.feishu.cn', transport: 'webhook' },
      secret: JSON.stringify({ version: 1, app_secret: 'secret', verification_token: 'verify', encrypt_key: 'encrypt' }),
    })
    store.saveBotBinding({
      channelInstanceId: 'feishu_personal',
      agentPreset: 'manager',
      permissionPreset: 'standard',
      workspacePath: 'C:/workspace/manager',
      deploymentMode: 'personal',
      ownerExternalUserId: 'ou_owner',
    })
    const channel = store.getOrCreateChannelSession({
      channelInstanceId: 'feishu_personal',
      platform: 'feishu',
      externalChatId: 'oc_1',
      externalThreadId: '',
      externalConversationKey: '[ oc_1,\]',
      sessionId: 'session-1',
      agentPresetSnapshot: 'manager',
    })
    store.recordChannelInbound({
      channelInstanceId: 'feishu_personal',
      platformEventId: 'event-1',
      platformMessageId: 'om_1',
      externalChatId: 'oc_1',
      externalThreadId: '',
      externalUserId: 'ou_owner',
      source: { text: 'hello' },
    })
    const runtime = { resolveChannelInstance: () => ({ instanceId: 'feishu_personal' }) }
    new ChannelReplyCollector(ctx, store, runtime as never, {
      sendCard: async (_runtime, _target, source, markdown) => { sent.push({ source, markdown }); return 'om_card_1' },
      updateCard: async (_runtime, messageId, markdown) => { updates.push({ messageId, markdown }) },
    })
    const session = { id: channel.sessionId }
    ctx.emit('session/event', session as never, { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } } as never)
    ctx.emit('session/event', session as never, {
      type: 'user/message', seq: 1, time: 2,
      data: { source: { kind: 'channel', channelInstanceId: 'feishu_personal', externalMessageId: 'om_1' } },
    } as never)
    ctx.emit('agent/assistant-stream', { agent: { session }, frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'Hello ' } } } as never)
    await new Promise(resolve => setTimeout(resolve, 900))
    assert.equal(sent.length, 1)
    assert.equal(sent[0]?.source, 'om_1')
    assert.equal(sent[0]?.markdown, 'Hello')
    ctx.emit('session/event', session as never, {
      type: 'assistant/message', seq: 2, time: 3,
      data: { turn: 1, step: 0, message: { content: [{ type: 'text', text: 'Hello world' }] }, stream: [] },
    } as never)
    ctx.emit('session/event', session as never, { type: 'turn/end', seq: 3, time: 4, data: { turn: 1, reason: { kind: 'completed' } } } as never)
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(updates.length, 1)
    assert.equal(updates[0]?.messageId, 'om_card_1')
    assert.equal(updates[0]?.markdown, 'Hello world')
    assert.equal(store.listDueChannelOutbox().length, 0)
  } finally {
    void ctx.fiber.dispose()
    store.close()
  }
})

void test('reply collector finishes one WeCom aibot stream with the same stream id', async () => {
  const store = new CapabilityStore(':memory:', key)
  const ctx = new Context()
  const calls: { sourceMessageId: string; streamId: string; markdown: string; finish: boolean }[] = []
  try {
    store.saveInstance({
      instanceId: 'wecom_bot',
      capabilityId: 'wecom-aibot',
      name: 'WeCom bot',
      config: { bot_id: 'bot-1' },
      secret: 'raw-bot-secret',
    })
    store.saveBotBinding({
      channelInstanceId: 'wecom_bot',
      agentPreset: 'manager',
      permissionPreset: 'standard',
      workspacePath: 'C:/workspace/manager',
      deploymentMode: 'personal',
      ownerExternalUserId: 'user-1',
    })
    const channel = store.getOrCreateChannelSession({
      channelInstanceId: 'wecom_bot',
      platform: 'wecom',
      externalChatId: 'user-1',
      externalThreadId: '',
      externalConversationKey: '["user-1",""]',
      sessionId: 'session-1',
      agentPresetSnapshot: 'manager',
    })
    store.recordChannelInbound({
      channelInstanceId: 'wecom_bot',
      platformEventId: 'wecom-aibot:msg-1',
      platformMessageId: 'wecom-aibot:msg-1',
      externalChatId: 'user-1',
      externalThreadId: '',
      externalUserId: 'user-1',
      source: { text: 'hello' },
    })
    const aibot = {
      replier(sourceMessageId: string, streamId: string) {
        return {
          stream: async (_id: string, markdown: string, finish: boolean): Promise<void> => {
            calls.push({ sourceMessageId, streamId, markdown, finish })
          },
        }
      },
    }
    new ChannelReplyCollector(
      ctx,
      store,
      { resolveChannelInstance: () => ({ instanceId: 'wecom_bot' }) } as never,
      { sendCard: async () => '', updateCard: async () => void 0 },
      aibot as never,
    )
    const session = { id: channel.sessionId }
    ctx.emit('session/event', session as never, { type: 'turn/start', seq: 0, time: 1, data: { turn: 1 } } as never)
    ctx.emit('session/event', session as never, {
      type: 'user/message', seq: 1, time: 2,
      data: { source: { kind: 'channel', channelInstanceId: 'wecom_bot', externalMessageId: 'wecom-aibot:msg-1' } },
    } as never)
    ctx.emit('agent/assistant-stream', {
      agent: { session },
      frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'Hello ' } },
    } as never)
    await new Promise(resolve => setTimeout(resolve, 900))
    ctx.emit('session/event', session as never, {
      type: 'assistant/message', seq: 2, time: 3,
      data: { turn: 1, step: 0, message: { content: [{ type: 'text', text: 'Hello world' }] }, stream: [] },
    } as never)
    ctx.emit('session/event', session as never, {
      type: 'turn/end', seq: 3, time: 4, data: { turn: 1, reason: { kind: 'completed' } },
    } as never)
    await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(calls.length, 2)
    assert.equal(calls[0]?.streamId, calls[1]?.streamId)
    assert.deepEqual(calls.map(call => call.finish), [false, true])
    assert.equal(store.listDueChannelOutbox().length, 0)
  } finally {
    await ctx.fiber.dispose()
    store.close()
  }
})

void test('outbox worker delivers a claimed reply and marks it sent', async () => {
  const store = new CapabilityStore(':memory:', key)
  const ctx = new Context()
  try {
    store.saveInstance({
      instanceId: 'feishu_personal',
      capabilityId: 'feishu-im',
      name: 'Personal Feishu',
      config: { app_id: 'cli_test', base_url: 'https://open.feishu.cn' },
      secret: JSON.stringify({ version: 1, app_secret: 'secret', verification_token: 'verify', encrypt_key: 'encrypt' }),
    })
    const channel = store.getOrCreateChannelSession({
      channelInstanceId: 'feishu_personal',
      platform: 'feishu',
      externalChatId: 'oc_1',
      externalThreadId: '',
      externalConversationKey: '["oc_1",""]',
      sessionId: 'session-1',
      agentPresetSnapshot: 'manager',
    })
    const inbound = store.recordChannelInbound({
      channelInstanceId: 'feishu_personal',
      platformEventId: 'event-1',
      platformMessageId: 'om_1',
      externalChatId: 'oc_1',
      externalThreadId: '',
      externalUserId: 'ou_owner',
      source: { text: 'hello' },
    }).row
    const outbox = store.enqueueChannelOutbox({
      inboundId: inbound.id,
      sessionId: channel.sessionId,
      turn: 1,
      replyKey: 'session-1:1:final',
      platformMessageId: inbound.platformMessageId,
      replyKind: 'final',
      payload: { text: 'world' },
    })
    const delivered: { runtime: ChannelInstanceRuntime; target: string; source: string; text: string; streamId: string | undefined }[] = []
    const transport: ChannelReplyTransport = {
      async send(runtime, target, source, text, streamId) { delivered.push({ runtime, target, source, text, streamId }) },
    }
    const resolver: ChannelInstanceResolver = {
      resolveChannelInstance: () => feishuRuntime(JSON.stringify({ version: 1, app_secret: 'secret', verification_token: 'verify', encrypt_key: 'encrypt' })),
    }
    const worker = new ChannelOutboxWorker(ctx, store, resolver, transport, {
      intervalMs: 1_000,
      maxAttempts: 5,
      leaseMs: 60_000,
    })
    await worker.runOnce()
    assert.deepEqual(delivered.map(item => [item.target, item.source, item.text]), [['oc_1', 'om_1', 'world']])
    assert.equal(delivered[0]?.streamId, 'outbox:' + outbox.id)
    assert.equal(store.listDueChannelOutbox().length, 0)
  } finally {
    await ctx.fiber.dispose()
    store.close()
  }
})


void test('normalizes a WeCom intelligent-robot text frame', () => {
  const message = wecomAiBotInbound({
    cmd: 'aibot_msg_callback',
    headers: { req_id: 'req-1' },
    body: {
      msgid: 'msg-1',
      aibotid: 'bot-1',
      chatid: 'chat-1',
      chattype: 'single',
      from: { userid: 'user-1' },
      create_time: 1,
      msgtype: 'text',
      text: { content: 'hello' },
    },
  }, 'wecom_bot')
  assert.equal(message?.platform, 'wecom')
  assert.equal(message?.externalUserId, 'user-1')
  assert.equal(message?.externalChatId, 'chat-1')
  assert.equal(message?.platformEventId, 'wecom-aibot:msg-1')
  assert.equal(message?.text, 'hello')
})

void test('parses WeCom intelligent-robot credentials with the default long-connection URL', () => {
  const credentials = parseWeComAiBotCredentials({
    instanceId: 'wecom_bot',
    capabilityId: 'wecom-aibot',
    name: 'WeCom bot',
    config: { bot_id: 'bot-1' },
    secret: JSON.stringify({ version: 1, secret: 'bot-secret' }),
    credentialGeneration: 'g1',
  })
  assert.equal(credentials.platform, 'wecom-aibot')
  assert.equal(credentials.botId, 'bot-1')
  assert.equal(credentials.secret, 'bot-secret')
  assert.equal(credentials.wsUrl, 'wss://openws.work.weixin.qq.com')
})

function wecomAiBotRuntime(): ChannelInstanceRuntime {
  return {
    instanceId: 'wecom_bot',
    capabilityId: 'wecom-aibot',
    name: 'WeCom bot',
    config: { bot_id: 'bot-1' },
    secret: JSON.stringify({ version: 1, secret: 'bot-secret' }),
    credentialGeneration: 'g1',
  }
}

function seedWeComChannelSession(store: CapabilityStore): { channelSessionId: string; inboundId: string; platformMessageId: string } {
  store.saveInstance({
    instanceId: 'wecom_bot',
    capabilityId: 'wecom-aibot',
    name: 'WeCom bot',
    config: { bot_id: 'bot-1' },
    secret: 'raw-bot-secret',
  })
  store.saveBotBinding({
    channelInstanceId: 'wecom_bot',
    agentPreset: 'manager',
    permissionPreset: 'standard',
    workspacePath: 'C:/workspace/manager',
    deploymentMode: 'personal',
    ownerExternalUserId: 'user-1',
  })
  const channel = store.getOrCreateChannelSession({
    channelInstanceId: 'wecom_bot',
    platform: 'wecom',
    externalChatId: 'group-1',
    externalThreadId: '',
    externalConversationKey: '["group-1",""]',
    sessionId: 'session-1',
    agentPresetSnapshot: 'manager',
  })
  const inbound = store.recordChannelInbound({
    channelInstanceId: 'wecom_bot',
    platformEventId: 'wecom-aibot:msg-1',
    platformMessageId: 'wecom-aibot:msg-1',
    externalChatId: 'group-1',
    externalThreadId: '',
    externalUserId: 'user-1',
    source: { text: 'hello' },
  }).row
  const turn = store.saveChannelTurn({ inboundId: inbound.id, sessionId: channel.sessionId, turn: 1 })
  store.completeChannelTurn(turn.inboundId, 'completed')
  store.setChannelInboundStatus(inbound.id, 'done')
  return { channelSessionId: channel.sessionId, inboundId: inbound.id, platformMessageId: inbound.platformMessageId }
}

void test('reply collector routes subagent continuation turns to the latest channel inbound', () => {
  const store = new CapabilityStore(':memory:', key)
  const ctx = new Context()
  try {
    const seeded = seedWeComChannelSession(store)
    new ChannelReplyCollector(ctx, store)
    const session = { id: seeded.channelSessionId }
    for (const turn of [2, 3]) {
      ctx.emit('session/event', session as never, { type: 'turn/start', seq: turn, time: turn, data: { turn } } as never)
      ctx.emit('session/event', session as never, {
        type: 'user/message', seq: turn, time: turn, data: { source: { kind: 'subagent-settled' } },
      } as never)
      ctx.emit('session/event', session as never, {
        type: 'assistant/message', seq: turn, time: turn,
        data: { turn, step: 0, message: { content: [{ type: 'text', text: 'report ' + String(turn) }] }, stream: [] },
      } as never)
      ctx.emit('session/event', session as never, {
        type: 'turn/end', seq: turn, time: turn, data: { turn, reason: { kind: 'completed' } },
      } as never)
    }
    const due = store.listDueChannelOutbox().sort((left, right) => left.turn - right.turn)
    assert.equal(due.length, 2)
    assert.deepEqual(due.map(row => row.payload.text), ['report 2', 'report 3'])
    assert.deepEqual(due.map(row => row.inboundId), [seeded.inboundId, seeded.inboundId])
    assert.deepEqual(due.map(row => row.platformMessageId), [seeded.platformMessageId, seeded.platformMessageId])
    assert.notEqual(due[0]?.replyKey, due[1]?.replyKey)
    assert.equal(store.getChannelInboundById(seeded.inboundId)?.status, 'done')
    assert.equal(store.getChannelTurnByInbound(seeded.inboundId)?.status, 'completed')
  } finally {
    void ctx.fiber.dispose()
    store.close()
  }
})

void test('reply collector leaves a Web-originated turn in a channel-bound Session on the Web', () => {
  const store = new CapabilityStore(':memory:', key)
  const ctx = new Context()
  try {
    const seeded = seedWeComChannelSession(store)
    new ChannelReplyCollector(ctx, store)
    const session = { id: seeded.channelSessionId }
    ctx.emit('session/event', session as never, { type: 'turn/start', seq: 2, time: 2, data: { turn: 2 } } as never)
    ctx.emit('session/event', session as never, {
      type: 'user/message', seq: 2, time: 2, data: { source: { kind: 'user' } },
    } as never)
    ctx.emit('session/event', session as never, {
      type: 'assistant/message', seq: 2, time: 2,
      data: { turn: 2, step: 0, message: { content: [{ type: 'text', text: 'web answer' }] }, stream: [] },
    } as never)
    ctx.emit('session/event', session as never, {
      type: 'turn/end', seq: 2, time: 2, data: { turn: 2, reason: { kind: 'completed' } },
    } as never)
    assert.equal(store.listDueChannelOutbox().length, 0)
  } finally {
    void ctx.fiber.dispose()
    store.close()
  }
})

void test('WeCom aibot transport falls back to proactive chat delivery when the reply frame is gone', async () => {
  const proactive: { instanceId: string; chatId: string; markdown: string }[] = []
  const transport = new PlatformReplyTransport(undefined, undefined, {
    replier: () => undefined,
    sendMarkdown: async (instanceId: string, chatId: string, markdown: string) => {
      proactive.push({ instanceId, chatId, markdown })
    },
  } as never)
  await transport.send(wecomAiBotRuntime(), 'group-1', 'wecom-aibot:msg-1', '巡检报告', 'outbox:row-1')
  assert.deepEqual(proactive, [{ instanceId: 'wecom_bot', chatId: 'group-1', markdown: '巡检报告' }])
})

void test('WeCom aibot transport keeps the passive stream id and falls back after rejection', async () => {
  const streams: { sourceMessageId: string; streamId: string; text: string; finish: boolean }[] = []
  const proactive: { chatId: string; markdown: string }[] = []
  const transport = new PlatformReplyTransport(undefined, undefined, {
    replier: (sourceMessageId: string, streamId: string) => ({
      stream: async (_id: string, text: string, finish: boolean) => {
        streams.push({ sourceMessageId, streamId, text, finish })
        throw new Error('reply window closed')
      },
    }),
    sendMarkdown: async (_instanceId: string, chatId: string, markdown: string) => {
      proactive.push({ chatId, markdown })
    },
  } as never)
  await transport.send(wecomAiBotRuntime(), 'group-1', 'wecom-aibot:msg-1', '巡检报告', 'outbox:row-1')
  assert.deepEqual(streams, [{
    sourceMessageId: 'wecom-aibot:msg-1',
    streamId: 'outbox:row-1',
    text: '巡检报告',
    finish: true,
  }])
  assert.deepEqual(proactive, [{ chatId: 'group-1', markdown: '巡检报告' }])
})

void test('WeCom aibot transport returns after a successful passive reply', async () => {
  const streams: { streamId: string; text: string }[] = []
  let proactive = 0
  const transport = new PlatformReplyTransport(undefined, undefined, {
    replier: (_sourceMessageId: string, streamId: string) => ({
      stream: async (_id: string, text: string) => { streams.push({ streamId, text }) },
    }),
    sendMarkdown: async () => { proactive += 1 },
  } as never)
  await transport.send(wecomAiBotRuntime(), 'group-1', 'wecom-aibot:msg-1', 'hello', 'outbox:row-1')
  assert.deepEqual(streams, [{ streamId: 'outbox:row-1', text: 'hello' }])
  assert.equal(proactive, 0)
})
