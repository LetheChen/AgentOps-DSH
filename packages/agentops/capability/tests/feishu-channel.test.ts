import assert from 'node:assert/strict'
import test from 'node:test'

import {
  feishuConversationKey,
  feishuMarkdownReply,
  feishuPostReply,
  feishuTextReply,
  normalizeFeishuMessage,
  readFeishuChallenge,
} from '../src/feishu-channel.ts'

function jsonObject(value: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(value)
  assert.equal(typeof parsed, 'object')
  assert.ok(parsed !== null)
  return parsed as Record<string, unknown>
}

function makeEvent(messageType: string, content: unknown, senderType = 'user') {
  return {
    schema: '2.0',
    header: { event_id: 'event_1', event_type: 'im.message.receive_v1', tenant_key: 'tenant_1' },
    event: {
      sender: { sender_type: senderType, sender_id: { open_id: 'ou_1' } },
      message: {
        message_id: 'om_1',
        chat_id: 'oc_1',
        thread_id: 'omt_1',
        chat_type: 'p2p',
        message_type: messageType,
        content: JSON.stringify(content),
      },
    },
  }
}

void test('reads the url verification challenge', () => {
  assert.deepEqual(readFeishuChallenge({ type: 'url_verification', challenge: 'abc' }), { challenge: 'abc' })
  assert.equal(readFeishuChallenge({ type: 'event' }), null)
})

void test('normalizes text and rich-text messages', () => {
  const text = normalizeFeishuMessage(makeEvent('text', { text: 'hello' }), 'feishu_personal')
  assert.equal(text?.text, 'hello')
  assert.equal(text?.externalUserId, 'ou_1')
  assert.equal(text?.externalThreadId, 'omt_1')
  assert.equal(feishuConversationKey(' oc_1 ', ' omt_1 '), '["oc_1","omt_1"]')

  const post = normalizeFeishuMessage(makeEvent('post', {
    post: { zh_cn: { title: 'Title', content: [[{ tag: 'text', text: 'body' }]] } },
  }), 'feishu_personal')
  assert.equal(post?.text, 'Title\nbody')
})

void test('ignores bot senders and non-message events', () => {
  assert.equal(normalizeFeishuMessage(makeEvent('text', { text: 'hello' }, 'app'), 'feishu_personal'), null)
  assert.equal(normalizeFeishuMessage({ header: { event_type: 'im.chat.updated_v1' } }, 'feishu_personal'), null)
})

void test('builds text and post reply payloads', () => {
  const text = feishuTextReply('hello')
  assert.equal(text.msg_type, 'text')
  assert.equal(jsonObject(text.content).text, 'hello')
  const post = feishuPostReply('body', 'Title')
  assert.equal(post.msg_type, 'post')
  const markdown = feishuMarkdownReply('**bold**')
  assert.equal(markdown.msg_type, 'interactive')
  const card = JSON.parse(markdown.content) as { schema: string; body: { elements: { tag: string; content: string }[] } }
  assert.equal(card.schema, '2.0')
  assert.equal(card.body.elements[0]?.tag, 'markdown')
  assert.equal(card.body.elements[0]?.content, '**bold**')
  const postContent = jsonObject(post.content).post as Record<string, unknown>
  const localized = postContent.zh_cn as Record<string, unknown>
  assert.equal(localized.title, 'Title')
})
