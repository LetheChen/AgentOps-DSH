import assert from 'node:assert/strict'
import test from 'node:test'

import { CapabilityStore } from '../src/store.ts'
import type { MasterKey } from '../../vault/src/crypto.ts'

const key: MasterKey = { key: Buffer.alloc(32, 9), source: 'env' }

function makeStore(): CapabilityStore {
  return new CapabilityStore(':memory:', key)
}

function seedChannel(subject: CapabilityStore): void {
  subject.saveInstance({
    instanceId: 'feishu_personal',
    capabilityId: 'feishu-im',
    name: 'Personal Feishu bot',
    config: { app_id: 'cli_test', base_url: 'https://open.feishu.cn', transport: 'webhook' },
    secret: JSON.stringify({ version: 1, app_secret: 'secret', verification_token: 'verify', encrypt_key: 'encrypt' }),
  })
  subject.saveChannelAppIdentity({
    platform: 'feishu',
    externalAppId: 'cli_test',
    channelInstanceId: 'feishu_personal',
  })
}

void test('persists a bot binding, channel session, inbound delivery and outbox', () => {
  const subject = makeStore()
  try {
    seedChannel(subject)
    assert.equal(subject.getChannelAppIdentity('feishu', 'cli_test')?.channelInstanceId, 'feishu_personal')

    const binding = subject.saveBotBinding({
      channelInstanceId: 'feishu_personal',
      agentPreset: 'manager',
      permissionPreset: 'standard',
      workspacePath: 'C:/workspace/manager',
      deploymentMode: 'personal',
      ownerExternalUserId: 'ou_owner',
    })
    assert.equal(binding.agentPreset, 'manager')
    assert.deepEqual(binding.allowedChatIds, [])

    const channel = subject.getOrCreateChannelSession({
      id: 'channel_a',
      channelInstanceId: 'feishu_personal',
      platform: 'feishu',
      externalChatId: 'oc_a',
      externalThreadId: 'omt_a',
      externalConversationKey: 'oc_a:omt_a',
      sessionId: 'session-a',
      agentPresetSnapshot: 'manager',
      title: '部署提醒',
    })
    assert.equal(channel.sessionId, 'session-a')
    assert.equal(channel.title, '部署提醒')
    assert.equal(subject.getOrCreateChannelSession({
      channelInstanceId: 'feishu_personal',
      platform: 'feishu',
      externalChatId: 'oc_a',
      externalThreadId: 'omt_a',
      externalConversationKey: 'oc_a:omt_a',
      sessionId: 'ignored',
      agentPresetSnapshot: 'manager',
    }).id, 'channel_a')

    const inbound = subject.recordChannelInbound({
      channelInstanceId: 'feishu_personal',
      platformEventId: 'event_1',
      platformMessageId: 'message_1',
      externalChatId: 'oc_a',
      externalThreadId: 'omt_a',
      externalUserId: 'ou_owner',
      source: { text: 'hello' },
    })
    assert.equal(inbound.duplicate, false)
    assert.equal(subject.recordChannelInbound({
      channelInstanceId: 'feishu_personal',
      platformEventId: 'event_1',
      platformMessageId: 'message_1',
      externalChatId: 'oc_a',
      externalThreadId: 'omt_a',
      externalUserId: 'ou_owner',
      source: { text: 'hello again' },
    }).duplicate, true)
    assert.equal(subject.listPendingChannelInbound().length, 1)
    assert.equal(subject.listRecoverableChannelInbound().length, 1)

    const turn = subject.saveChannelTurn({ inboundId: inbound.row.id, sessionId: 'session-a', turn: 1 })
    assert.equal(subject.listRecoverableChannelInbound().length, 0)
    assert.equal(turn.status, 'open')
    assert.equal(subject.completeChannelTurn(inbound.row.id, 'completed')?.status, 'completed')

    const outbox = subject.enqueueChannelOutbox({
      inboundId: inbound.row.id,
      sessionId: 'session-a',
      turn: 1,
      replyKey: 'session-a:1:message',
      platformMessageId: 'message_1',
      replyKind: 'final',
      payload: { text: 'world' },
    })
    assert.equal(outbox.status, 'pending')
    const due = subject.listDueChannelOutbox()
    assert.equal(due.length, 1)
    const claimed = subject.claimChannelOutbox(due[0]!.id)
    assert.equal(claimed?.status, 'sending')
    assert.equal(subject.completeChannelOutbox(due[0]!.id)?.status, 'sent')
  } finally {
    subject.close()
  }
})

void test('reads the newest inbound correlated with one channel Session', () => {
  const subject = makeStore()
  try {
    seedChannel(subject)
    subject.getOrCreateChannelSession({
      id: 'channel_a',
      channelInstanceId: 'feishu_personal',
      platform: 'feishu',
      externalChatId: 'oc_a',
      externalThreadId: '',
      externalConversationKey: '["oc_a",""]',
      sessionId: 'session-a',
      agentPresetSnapshot: 'manager',
    })
    subject.getOrCreateChannelSession({
      id: 'channel_b',
      channelInstanceId: 'feishu_personal',
      platform: 'feishu',
      externalChatId: 'oc_b',
      externalThreadId: '',
      externalConversationKey: '["oc_b",""]',
      sessionId: 'session-b',
      agentPresetSnapshot: 'manager',
    })
    const first = subject.recordChannelInbound({
      channelInstanceId: 'feishu_personal',
      platformEventId: 'event_a1',
      platformMessageId: 'message_a1',
      externalChatId: 'oc_a',
      externalThreadId: '',
      externalUserId: 'ou_owner',
      source: { text: 'first' },
    }).row
    const second = subject.recordChannelInbound({
      channelInstanceId: 'feishu_personal',
      platformEventId: 'event_a2',
      platformMessageId: 'message_a2',
      externalChatId: 'oc_a',
      externalThreadId: '',
      externalUserId: 'ou_owner',
      source: { text: 'second' },
    }).row
    const other = subject.recordChannelInbound({
      channelInstanceId: 'feishu_personal',
      platformEventId: 'event_b1',
      platformMessageId: 'message_b1',
      externalChatId: 'oc_b',
      externalThreadId: '',
      externalUserId: 'ou_owner',
      source: { text: 'other' },
    }).row
    assert.equal(subject.getLatestChannelInboundBySession('session-a'), null)
    subject.saveChannelTurn({ inboundId: first.id, sessionId: 'session-a', turn: 1 })
    subject.saveChannelTurn({ inboundId: second.id, sessionId: 'session-a', turn: 2 })
    subject.saveChannelTurn({ inboundId: other.id, sessionId: 'session-b', turn: 1 })
    assert.equal(subject.getLatestChannelInboundBySession('session-a')?.id, second.id)
    assert.equal(subject.getLatestChannelInboundBySession('session-b')?.id, other.id)
    assert.equal(subject.getLatestChannelInboundBySession('session-missing'), null)
  } finally {
    subject.close()
  }
})

void test('rejects unsafe bot deployment policies before writing', () => {
  const subject = makeStore()
  try {
    seedChannel(subject)
    assert.throws(
      () => subject.saveBotBinding({
        channelInstanceId: 'feishu_personal',
        agentPreset: 'manager',
        permissionPreset: 'standard',
        workspacePath: 'C:/workspace/manager',
        deploymentMode: 'personal',
      }),
      /owner external user id/,
    )
    assert.throws(
      () => subject.saveBotBinding({
        channelInstanceId: 'feishu_personal',
        agentPreset: 'manager',
        permissionPreset: 'standard',
        workspacePath: 'C:/workspace/manager',
        deploymentMode: 'trusted_group',
      }),
      /allowed chat ids/,
    )
    assert.equal(subject.getBotBinding('feishu_personal'), null)
  } finally {
    subject.close()
  }
})

void test('rejects unsafe inbound bot configuration and credential envelopes', () => {
  const subject = makeStore()
  try {
    assert.throws(
      () => subject.saveInstance({
        instanceId: 'feishu_bad_url',
        capabilityId: 'feishu-im',
        name: 'Bad URL',
        config: { app_id: 'cli_bad', base_url: 'https://example.com' },
        secret: JSON.stringify({ version: 1, app_secret: 'secret', verification_token: 'verify', encrypt_key: 'encrypt' }),
      }),
      /飞书 API 地址仅支持/,
    )
    assert.throws(
      () => subject.saveInstance({
        instanceId: 'feishu_bad_secret',
        capabilityId: 'feishu-im',
        name: 'Bad secret',
        config: { app_id: 'cli_bad', transport: 'webhook' },
        secret: JSON.stringify({ version: 1, app_secret: 'secret' }),
      }),
      /应用凭证缺少 verification_token/,
    )
    const websocket = subject.saveInstance({
      instanceId: 'feishu_websocket',
      capabilityId: 'feishu-im',
      name: 'WebSocket bot',
      config: { app_id: 'cli_socket', transport: 'websocket' },
      secret: JSON.stringify({ version: 1, app_secret: 'secret' }),
    })
    assert.equal(websocket.config.transport, 'websocket')
  } finally {
    subject.close()
  }
})

void test('rebinds a conversation to a fresh Session when the previous one is archived', () => {
  const subject = makeStore()
  try {
    seedChannel(subject)
    subject.saveBotBinding({
      channelInstanceId: 'feishu_personal',
      agentPreset: 'manager',
      permissionPreset: 'standard',
      workspacePath: 'C:/workspace/manager',
      deploymentMode: 'personal',
      ownerExternalUserId: 'ou_owner',
    })
    const created = subject.getOrCreateChannelSession({
      id: 'channel_recycle',
      channelInstanceId: 'feishu_personal',
      platform: 'feishu',
      externalChatId: 'oc_r',
      externalThreadId: '',
      externalConversationKey: 'oc_r:',
      sessionId: 'session-old',
      agentPresetSnapshot: 'manager',
      title: '旧对话',
    })
    const recycled = subject.recycleChannelSession(created.id, 'session-new', '新对话')
    assert.equal(recycled?.id, 'channel_recycle')
    assert.equal(recycled?.sessionId, 'session-new')
    assert.equal(recycled?.title, '新对话')
    assert.equal(recycled?.status, 'creating')
  } finally {
    subject.close()
  }
})


void test('binds a WeCom aibot instance as an inbound bot', () => {
  const subject = makeStore()
  try {
    subject.saveInstance({
      instanceId: 'wecom_bot',
      capabilityId: 'wecom-aibot',
      name: 'WeCom bot',
      config: { bot_id: 'bot-1' },
      secret: 'raw-bot-secret',
    })
    const binding = subject.saveBotBinding({
      channelInstanceId: 'wecom_bot',
      agentPreset: 'manager',
      permissionPreset: 'standard',
      workspacePath: 'C:/workspace/manager',
      deploymentMode: 'personal',
      ownerExternalUserId: 'user-1',
    })
    assert.equal(binding.channelInstanceId, 'wecom_bot')
    assert.equal(binding.agentPreset, 'manager')
  } finally {
    subject.close()
  }
})

void test('wraps a raw WeCom aibot secret into the sealed envelope', () => {
  const subject = makeStore()
  try {
    subject.saveInstance({
      instanceId: 'wecom_bot',
      capabilityId: 'wecom-aibot',
      name: 'WeCom bot',
      config: { bot_id: 'bot-1' },
      secret: 'raw-bot-secret',
    })
    const runtime = subject.getChannelInstanceRuntime('wecom_bot')
    assert.equal(runtime.secret, JSON.stringify({ version: 1, secret: 'raw-bot-secret' }))
  } finally {
    subject.close()
  }
})
