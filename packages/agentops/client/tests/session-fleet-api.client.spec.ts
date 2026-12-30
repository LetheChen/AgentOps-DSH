import { describe, expect, it } from 'vitest'

import {
  SessionFleetRequestError,
  SessionFleetResponseError,
  loadSessionFleet,
  parseSessionFleetResponse,
} from '../src/client/session-fleet-api.js'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('session fleet API', () => {
  it('posts the requested Session ids and parses bounded details', async () => {
    let url = ''
    let method = ''
    let credentials: RequestCredentials | undefined
    let body = ''
    const fetchImpl: typeof fetch = async (input, init) => {
      url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      method = init?.method ?? ''
      credentials = init?.credentials
      body = typeof init?.body === 'string' ? init.body : ''
      return jsonResponse({
        details: {
          root: {
            messages: [{
              seq: 3,
              time: 30,
              kind: 'relay',
              from: 'child',
              fromName: '审查员',
              to: 'root',
              text: '发现一处问题',
              summary: '审查结果',
              clipped: true,
            }],
            delegations: [{ seq: 2, time: 20, to: 'child', mode: 'continuable', label: '审查员' }],
            taskEvents: [{ seq: 4, time: 40, taskId: 'task-1', subject: '检查日志', status: 'in_progress', ownerId: 'child' }],
            descriptor: { mode: 'continuable', label: '审查员', agentModel: 'deepseek-chat' },
            createdAt: 10,
            steps: 4,
            costUsd: 0.0123,
            initialPrompt: '检查日志',
            lastReply: { time: 50, text: '已完成' },
            projections: { tokenUsage: { uncachedInputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 } },
            roster: [{ name: '审查员', description: '检查日志', provider: 'local', context: 'fork' }],
            messagesTotal: 2,
            truncated: true,
          },
        },
        missing: ['gone'],
      })
    }

    const result = await loadSessionFleet(['root', 'gone'], { fetchImpl })
    expect(url).toBe('/api/agentops/session-fleet')
    expect(method).toBe('POST')
    expect(credentials).toBe('include')
    expect(JSON.parse(body)).toEqual({ sessionIds: ['root', 'gone'] })
    expect(result.missing).toEqual(['gone'])
    expect(result.details.get('root')).toMatchObject({
      descriptor: { mode: 'continuable', label: '审查员', agentModel: 'deepseek-chat' },
      createdAt: 10,
      steps: 4,
      costUsd: 0.0123,
      initialPrompt: '检查日志',
      lastReply: { time: 50, text: '已完成' },
      projections: { tokenUsage: { uncachedInputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 } },
      messagesTotal: 2,
      truncated: true,
    })
    expect(result.details.get('root')?.messages[0]).toMatchObject({
      kind: 'relay',
      fromName: '审查员',
      to: 'root',
      text: '发现一处问题',
      clipped: true,
    })
  })

  it('returns an empty result without requesting the endpoint for an empty family', async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new Error('fetch must not run')
    }
    const result = await loadSessionFleet([], { fetchImpl })
    expect(result.details.size).toBe(0)
    expect(result.missing).toEqual([])
  })

  it('retains HTTP status and rejects malformed payloads', async () => {
    const statusOnly: typeof fetch = async () => jsonResponse({ error: 'unavailable' }, 503)
    await expect(loadSessionFleet(['root'], { fetchImpl: statusOnly })).rejects.toBeInstanceOf(SessionFleetRequestError)

    const malformed: typeof fetch = async () => jsonResponse({ details: { root: { messages: 'bad', truncated: false } }, missing: [] })
    await expect(loadSessionFleet(['root'], { fetchImpl: malformed })).rejects.toBeInstanceOf(SessionFleetResponseError)

    expect(() => parseSessionFleetResponse({
      details: { root: { messages: [{ seq: 1, time: 1, kind: 'unknown', text: 'x' }], truncated: false } },
      missing: [],
    })).toThrow(/invalid session fleet response/i)
  })
})
