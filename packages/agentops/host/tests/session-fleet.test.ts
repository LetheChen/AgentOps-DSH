import { test } from 'node:test'
import assert from 'node:assert/strict'

import { foldSessionFleet, selectSessionFleetProjections } from '../src/session-fleet.ts'

function event(seq: number, type: string, data: Record<string, unknown>, time = seq * 10): Record<string, unknown> {
  return { seq, time, type, data }
}

void test('foldSessionFleet：折叠委派、消息、回报与团队任务事件', () => {
  const detail = foldSessionFleet([
    { type: 'session', version: 4, id: 'root', createdAt: 5 },
    event(0, 'subagent/descriptor', { version: 3, mode: 'continuable', label: 'review', provider: 'local', agentModel: 'deepseek-chat' }),
    event(1, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'Initial task' }] }),
    event(2, 'subagent/catalog', { version: 0, childId: 'child-1', childCreatedAt: 20, mode: 'continuable', label: '审查员' }),
    event(3, 'user/message', {
      source: { kind: 'agent-message', form: 'relay', senderSessionId: 'child-1' },
      content: [{ type: 'text', text: 'Agent child-1 sent a message: found issue' }],
    }),
    event(4, 'user/message', {
      source: { kind: 'subagent-settled', form: 'notice', summary: 'Background subagent child-1 finished.', senderSessionId: 'child-1' },
      content: [
        { type: 'text', text: 'Background subagent child-1 finished.' },
        { type: 'text', text: 'It cannot receive follow-up messages.Its closing message: complete' },
        { type: 'text', text: 'Structured result: {"ok":true} done' },
      ],
    }),
    event(5, 'step/start', {}),
    event(5, 'assistant/message', {
      message: { content: [{ type: 'text', text: 'Received' }] },
      usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 50, cacheWriteTokens: 5 },
    }),
    event(9, 'step/start', {}),
    event(6, 'team/member', { version: 2, teamId: 'root', member: { id: 'child-2', name: 'analyst', description: 'Analyze logs', provider: 'local', context: 'fork', phase: 'active' } }),
    event(7, 'team/task', { version: 2, teamId: 'root', task: { id: 'task-1', subject: 'Inspect', description: 'Read logs', status: 'in_progress', ownerId: 'child-2', revision: 1, blockedBy: [], writeScopes: [] } }),
    event(8, 'team/message/queued', { version: 2, teamId: 'root', message: { id: 'msg-1', senderId: 'root', senderName: 'lead', targetId: 'child-2', content: [{ type: 'text', text: 'Start now' }] } }),
  ], 0, 'root')

  assert.deepEqual(detail.descriptor, { mode: 'continuable', label: 'review', provider: 'local', agentModel: 'deepseek-chat' })
  assert.equal(detail.createdAt, 5)
  assert.equal(detail.steps, 2)
  assert.deepEqual(detail.usagePoints, [{
    seq: 5,
    time: 50,
    tokens: 175,
    inputTokens: 100,
    outputTokens: 20,
    cacheReadTokens: 50,
    cacheWriteTokens: 5,
  }])
  assert.equal(detail.initialPrompt, 'Initial task')
  assert.deepEqual(detail.lastReply, { time: 50, text: 'Received' })
  assert.deepEqual(detail.delegations, [
    { seq: 2, time: 20, to: 'child-1', mode: 'continuable', label: '审查员' },
    { seq: 6, time: 60, to: 'child-2', mode: 'continuable', label: 'Analyze logs' },
  ])
  assert.deepEqual(detail.roster, [{ name: 'analyst', description: 'Analyze logs', provider: 'local', context: 'fork' }])
  assert.equal(detail.messages.length, 3)
  assert.equal(detail.messages[0]?.kind, 'relay')
  assert.equal(detail.messages[0]?.from, 'child-1')
  assert.equal(detail.messages[0]?.to, 'root')
  assert.equal(detail.messages[0]?.text, 'found issue')
  assert.equal(detail.messages[1]?.kind, 'settled')
  assert.equal(detail.messages[1]?.summary, 'Background subagent child-1 finished.')
  assert.equal(detail.messages[1]?.report, 'complete')
  assert.equal(detail.messages[1]?.structured, '{"ok":true}')
  assert.equal(detail.messages[1]?.diagnostic, 'done')
  assert.equal(detail.messages[2]?.kind, 'mailbox')
  assert.equal(detail.messages[2]?.fromName, 'lead')
  assert.equal(detail.messages[2]?.to, 'child-2')
  assert.deepEqual(detail.taskEvents, [{ seq: 7, time: 70, taskId: 'task-1', subject: 'Inspect', status: 'in_progress', ownerId: 'child-2' }])
})

void test('foldSessionFleet：忽略 fork 继承前缀，并保留有界截断信息', () => {
  const events: Record<string, unknown>[] = [
    event(0, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'inherited prompt' }] }),
    event(1, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'own prompt' }] }),
  ]
  for (let index = 0; index < 130; index += 1) {
    events.push(event(2 + index, 'user/message', {
      source: { kind: 'agent-message', senderSessionId: 'child' },
      content: [{ type: 'text', text: `Agent child sent a message: message ${index}` }],
    }))
  }
  const detail = foldSessionFleet(events, 1, 'root')
  assert.equal(detail.initialPrompt, 'own prompt')
  assert.equal(detail.messages.length, 120)
  assert.equal(detail.messagesTotal, 130)
  assert.equal(detail.truncated, true)
  assert.equal(detail.messages[0]?.text, 'message 10')
  assert.equal(detail.messages.at(-1)?.text, 'message 129')
})
void test('selectSessionFleetProjections：只保留 Fleet 卡片使用的投影键', () => {
  const selected = selectSessionFleetProjections({
    tokenUsage: { uncachedInputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 },
    contextPressure: { pressureTokens: 10, contextWindow: 100 },
    agentTeam: { members: [], tasks: [] },
    unrelated: 'ignored',
  })
  assert.deepEqual(Object.keys(selected ?? {}).sort(), ['agentTeam', 'contextPressure', 'tokenUsage'])
  assert.equal(selectSessionFleetProjections({ unrelated: true }), undefined)
  assert.equal(selectSessionFleetProjections(undefined), undefined)
})
