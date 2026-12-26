import assert from 'node:assert/strict'
import test from 'node:test'

import { Context } from '@deepseek-ai/cordis'
import { agentEvents, type Agent, type PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { MasterKey } from '../../vault/src/crypto.ts'
import { CapabilityStore } from '@agentops/dsh-capability'

import { channelContextMessage, installChannelContext } from '../src/context.ts'
import { channelUserMessage } from '../src/session.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'channel-context-test-continuation': { kind: 'channel-context-test-continuation' }
  }
}

const key: MasterKey = { key: Buffer.alloc(32, 9), source: 'env' }

function makeStore(): CapabilityStore {
  return new CapabilityStore(':memory:', key)
}

function seedChannel(store: CapabilityStore): void {
  store.saveInstance({
    instanceId: 'wecom_bot',
    capabilityId: 'wecom-aibot',
    name: 'WeCom bot',
    config: { bot_id: 'bot-1' },
    secret: 'raw-bot-secret',
  })
}

function seedSession(store: CapabilityStore, sessionId: string): void {
  seedChannel(store)
  store.getOrCreateChannelSession({
    id: 'channel_' + sessionId,
    channelInstanceId: 'wecom_bot',
    platform: 'wecom',
    externalChatId: 'group-1',
    externalThreadId: '',
    externalConversationKey: '["group-1",""]',
    sessionId,
    agentPresetSnapshot: 'manager',
  })
}

function fakeAgent(sessionId: string): Agent {
  return { id: sessionId, session: { id: sessionId } } as never
}

async function firePreStep(
  ctx: Context,
  agent: Agent,
  messages: UserMessage[],
  step = 1,
  turn = 1,
): Promise<PreStepDecision> {
  return agentEvents(ctx, agent).waterfall(
    'agent/pre-step',
    {
      messages,
      turn,
      step,
      signal: new AbortController().signal,
      modelSelection: { provider: 'mock', model: 'mock' },
    },
    () => Promise.resolve({ kind: 'enter' as const, messages }),
  )
}

function textOf(message: UserMessage): string {
  const block = message.content[0]
  assert.equal(block?.type, 'text')
  return block?.type === 'text' ? block.text : ''
}

void test('channel context snapshot precedes a channel request and names the platform and chat', async () => {
  const store = makeStore()
  const ctx = new Context()
  try {
    seedSession(store, 'session-1')
    const channel = store.getChannelSessionBySessionId('session-1')
    assert.ok(channel)
    const inbound = store.recordChannelInbound({
      channelInstanceId: 'wecom_bot',
      platformEventId: 'wecom-aibot:msg-1',
      platformMessageId: 'wecom-aibot:msg-1',
      externalChatId: 'group-1',
      externalThreadId: '',
      externalUserId: 'user-1',
      source: { kind: 'wecom', text: 'hello', chat_type: 'group' },
    }).row
    installChannelContext(ctx, store)
    const claimed = channelUserMessage(channel, inbound, 'hello')
    const decision = await firePreStep(ctx, fakeAgent('session-1'), [claimed])
    assert.equal(decision.kind, 'enter')
    if (decision.kind !== 'enter') return
    assert.equal(decision.messages.length, 2)
    const contextMessage = decision.messages[0]
    assert.equal(decision.messages[1], claimed)
    assert.ok(contextMessage)
    assert.equal(contextMessage.source.kind, 'channel-context')
    if (contextMessage.source.kind !== 'channel-context') return
    assert.equal(contextMessage.source.form, 'snapshot')
    assert.equal(contextMessage.source.externalChatId, 'group-1')
    assert.equal(contextMessage.source.externalUserId, 'user-1')
    assert.equal(contextMessage.source.sections.length, 3)
    const text = textOf(contextMessage)
    assert.match(text, /企业微信（WeCom）/)
    assert.match(text, /群聊/)
    assert.match(text, /group-1/)
    assert.match(text, /user-1/)
    assert.match(text, /本轮用户消息来自该渠道/)
    assert.match(text, /自动发送回该渠道会话/)
  } finally {
    await ctx.fiber.dispose()
    store.close()
  }
})

void test('channel context keeps a Web-originated turn on the Web and skips unbound Sessions', async () => {
  const store = makeStore()
  const ctx = new Context()
  try {
    seedSession(store, 'session-1')
    installChannelContext(ctx, store)
    const webMessage = createUserMessage({
      content: [{ type: 'text', text: 'from web' }],
      source: { kind: 'user' },
    })
    const decision = await firePreStep(ctx, fakeAgent('session-1'), [webMessage])
    assert.equal(decision.kind, 'enter')
    if (decision.kind !== 'enter') return
    assert.equal(decision.messages.length, 2)
    const contextMessage = decision.messages[0]
    assert.ok(contextMessage)
    assert.equal(contextMessage.source.kind, 'channel-context')
    assert.match(textOf(contextMessage), /只在 Web 端显示/)
    assert.doesNotMatch(textOf(contextMessage), /自动发送回该渠道会话/)

    const stepTwo = await firePreStep(ctx, fakeAgent('session-1'), [webMessage], 2)
    assert.equal(stepTwo.kind, 'enter')
    if (stepTwo.kind !== 'enter') return
    assert.deepEqual(stepTwo.messages, [webMessage])

    const unbound = await firePreStep(ctx, fakeAgent('session-unbound'), [webMessage])
    assert.equal(unbound.kind, 'enter')
    if (unbound.kind !== 'enter') return
    assert.deepEqual(unbound.messages, [webMessage])
  } finally {
    await ctx.fiber.dispose()
    store.close()
  }
})

void test('channel context marks a continuation turn and resolves its latest inbound', async () => {
  const store = makeStore()
  const ctx = new Context()
  try {
    seedSession(store, 'session-1')
    const inbound = store.recordChannelInbound({
      channelInstanceId: 'wecom_bot',
      platformEventId: 'wecom-aibot:msg-1',
      platformMessageId: 'wecom-aibot:msg-1',
      externalChatId: 'group-1',
      externalThreadId: '',
      externalUserId: 'user-1',
      source: { kind: 'wecom', text: 'hello', chat_type: 'group' },
    }).row
    store.saveChannelTurn({ inboundId: inbound.id, sessionId: 'session-1', turn: 1 })
    installChannelContext(ctx, store)
    const notice = createUserMessage({
      content: [{ type: 'text', text: 'Background subagent finished.' }],
      source: { kind: 'channel-context-test-continuation' },
    })
    const decision = await firePreStep(ctx, fakeAgent('session-1'), [notice], 1, 2)
    assert.equal(decision.kind, 'enter')
    if (decision.kind !== 'enter') return
    assert.equal(decision.messages.length, 2)
    const contextMessage = decision.messages[0]
    assert.ok(contextMessage)
    assert.equal(contextMessage.source.kind, 'channel-context')
    const text = textOf(contextMessage)
    assert.match(text, /后台任务或子代理回报/)
    assert.match(text, /自动发送回该渠道会话/)
    assert.match(text, /群聊 ID：group-1/)
    assert.match(text, /user-1/)
  } finally {
    await ctx.fiber.dispose()
    store.close()
  }
})

void test('channel context renders Feishu thread facts and omits unknown sender facts', () => {
  const message = channelContextMessage({
    channel: {
      id: 'channel_feishu',
      channelInstanceId: 'feishu_bot',
      platform: 'feishu',
      externalChatId: 'oc_1',
      externalThreadId: 'omt_1',
      externalConversationKey: '["oc_1","omt_1"]',
      sessionId: 'session-f',
      agentPresetSnapshot: 'manager',
      title: null,
      status: 'ready',
      lastActiveAt: '2026-11-29T00:00:00.000Z',
      createdAt: '2026-11-29T00:00:00.000Z',
      updatedAt: '2026-11-29T00:00:00.000Z',
    },
    inbound: null,
    origin: 'continuation',
  })
  const text = textOf(message)
  assert.match(text, /飞书（Feishu）/)
  assert.match(text, /话题 ID：omt_1/)
  assert.doesNotMatch(text, /会话类型/)
})
