// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'

import { zh } from '../src/client/collaboration-locales.js'
import { SessionFleetOverview } from '../src/client/session-fleet-panel.js'
import type { FleetSessionList } from '../src/client/session-fleet-model.js'
import { buildSessionAgentFamily } from '../src/client/session-collaboration-family.js'

const t = makeTranslate(zh)

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const list: FleetSessionList = {
  ids: ['root', 'child'],
  byId: {
    root: {
      id: 'root',
      displayTitle: 'Root task',
      running: true,
      updatedAt: 1_000,
      projectionValues: {
        subagentCatalog: [{ id: 'child', createdAt: 100, mode: 'continuable', label: '审查员' }],
      },
    },
    child: {
      id: 'child',
      displayTitle: 'Child task',
      parentId: 'root',
      origin: 'subagent',
      running: true,
      updatedAt: 900,
      projectionValues: {
        tokenUsage: { uncachedInputTokens: 1_000, outputTokens: 300, cacheReadTokens: 150, cacheWriteTokens: 50 },
      },
    },
  },
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('session fleet overview', () => {
  it('loads family details and renders the card dashboard', async () => {
    let requestBody = ''
    const fetchImpl: typeof fetch = async (_input, init) => {
      requestBody = typeof init?.body === 'string' ? init.body : ''
      return jsonResponse({
        details: {
          root: {
            messages: [],
            delegations: [{ seq: 1, time: 100, to: 'child', mode: 'continuable', label: '审查员' }],
            truncated: false,
          },
          child: {
            messages: [{
              seq: 2,
              time: 300,
              kind: 'relay',
              from: 'child',
              to: 'root',
              text: '发现一处问题',
            }],
            truncated: false,
          },
        },
        missing: [],
      })
    }

    render(
      <SessionFleetOverview
        t={t}
        sessionId="root"
        sessionList={list}
        family={buildSessionAgentFamily(list, 'root')}
        pollIntervalMs={60_000}
        fetchImpl={fetchImpl}
      />,
    )

    expect(screen.getByText(t('fleet.eyebrow'))).toBeTruthy()
    expect(screen.getByText(t('fleet.title'))).toBeTruthy()
    expect(await screen.findByRole('button', { name: /发现一处问题/ })).toBeTruthy()
    expect(screen.getAllByText('1.5k').length).toBeGreaterThanOrEqual(1)
    await waitFor(() => {
      expect(JSON.parse(requestBody)).toEqual({ sessionIds: ['root', 'child'] })
    })
  })

  it('keeps the card dashboard and shows a retryable notice when the detail route fails', async () => {
    const fetchImpl: typeof fetch = async () => jsonResponse({ error: 'unavailable' }, 503)
    render(
      <SessionFleetOverview
        t={t}
        sessionId="root"
        sessionList={list}
        family={buildSessionAgentFamily(list, 'root')}
        pollIntervalMs={60_000}
        fetchImpl={fetchImpl}
      />,
    )

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(t('fleet.loadFailed', { message: '' }).slice(0, 8))
    expect(screen.getByText(t('fleet.timeline.title'))).toBeTruthy()
    expect(screen.getByRole('button', { name: t('run.retry') })).toBeTruthy()
  })
})
