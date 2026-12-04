import assert from 'node:assert/strict'
import test from 'node:test'

import type { ChannelInbound, ChannelSession } from '@agentops/dsh-capability'
import { channelUserMessage } from '../src/session.ts'

const channel: ChannelSession = {
  id: 'channel_a',
  channelInstanceId: 'feishu_personal',
  platform: 'feishu',
  externalChatId: 'oc_a',
  externalThreadId: 'omt_a',
  externalConversationKey: '["oc_a","omt_a"]',
  sessionId: 'session-a',
  agentPresetSnapshot: 'manager',
  title: null,
  status: 'ready',
  lastActiveAt: '2026-11-29T00:00:00.000Z',
  createdAt: '2026-11-29T00:00:00.000Z',
  updatedAt: '2026-11-29T00:00:00.000Z',
}

const inbound: ChannelInbound = {
  id: 'inbound_a',
  channelInstanceId: 'feishu_personal',
  platformEventId: 'event_a',
  platformMessageId: 'message_a',
  externalChatId: 'oc_a',
  externalThreadId: 'omt_a',
  externalUserId: 'ou_a',
  source: { kind: 'feishu', text: 'hello' },
  status: 'received',
  createdAt: '2026-11-29T00:00:00.000Z',
  updatedAt: '2026-11-29T00:00:00.000Z',
}

void test('channelUserMessage preserves channel request metadata', () => {
  const message = channelUserMessage(channel, inbound, 'hello')
  assert.deepEqual(message.content, [{ type: 'text', text: 'hello' }])
  assert.deepEqual(message.source, {
    kind: 'channel',
    form: 'request',
    platform: 'feishu',
    channelInstanceId: 'feishu_personal',
    externalChatId: 'oc_a',
    externalThreadId: 'omt_a',
    externalUserId: 'ou_a',
    externalMessageId: 'message_a',
  })
})
