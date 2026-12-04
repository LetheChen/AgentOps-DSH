import assert from 'node:assert/strict'
import test from 'node:test'

import { CapabilityHttpApi } from '../src/http.ts'
import { CapabilityStore } from '../src/store.ts'
import type { MasterKey } from '../../vault/src/crypto.ts'

const key: MasterKey = { key: Buffer.alloc(32, 3), source: 'env' }

void test('channel control-plane routes persist app identity and bot binding', async () => {
  const store = new CapabilityStore(':memory:', key)
  const api = new CapabilityHttpApi(store)
  try {
    const instance = await api.handle({
      method: 'POST',
      path: '/api/agentops/capabilities/integrations',
      body: {
        instanceId: 'feishu_personal',
        capability_id: 'feishu-im',
        name: 'Personal Feishu',
        config: { app_id: 'cli_test', base_url: 'https://open.feishu.cn' },
        secret: JSON.stringify({ version: 1, app_secret: 'secret', verification_token: 'verify', encrypt_key: 'encrypt' }),
      },
    })
    assert.equal(instance.status, 201)

    const identity = await api.handle({
      method: 'POST',
      path: '/api/agentops/capabilities/channel-app-identities',
      body: { platform: 'feishu', external_app_id: 'cli_test', channel_instance_id: 'feishu_personal' },
    })
    assert.equal(identity.status, 201)
    assert.equal((identity.body as { app_identity: { platform: string } }).app_identity.platform, 'feishu')

    const binding = await api.handle({
      method: 'PUT',
      path: '/api/agentops/capabilities/bot-bindings/feishu_personal',
      body: {
        agent_preset: 'manager',
        permission_preset: 'standard',
        workspace_path: 'C:/workspace/manager',
        deployment_mode: 'personal',
        owner_external_user_id: 'ou_owner',
      },
    })
    assert.equal(binding.status, 200)
    assert.equal((binding.body as { binding: { agentPreset: string } }).binding.agentPreset, 'manager')

    const listed = await api.handle({ method: 'GET', path: '/api/agentops/capabilities/bot-bindings' })
    assert.equal(listed.status, 200)
    assert.equal((listed.body as { bindings: unknown[] }).bindings.length, 1)

    store.getOrCreateChannelSession({
      channelInstanceId: 'feishu_personal',
      platform: 'feishu',
      externalChatId: 'oc_a',
      externalThreadId: '',
      externalConversationKey: 'oc_a:',
      sessionId: 'session-a',
      agentPresetSnapshot: 'manager',
    })
    const sessions = await api.handle({
      method: 'GET',
      path: '/api/agentops/capabilities/channel-sessions',
      query: { channel_instance_id: 'feishu_personal' },
    })
    assert.equal(sessions.status, 200)
    assert.equal((sessions.body as { sessions: unknown[] }).sessions.length, 1)
  } finally {
    store.close()
  }
})
