// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'

import { zh } from '../src/client/evaluation-locales/zh.js'
import { EvaluationPanel } from '../src/client/evaluation-panel.js'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const t = makeTranslate(zh)

const overview = {
  standards: 1,
  evaluations: 3,
  scored: 2,
  insufficient: 1,
  blocked: 0,
  averageScore: 88.5,
  recent: [{
    runId: 'run-001',
    attemptId: 'attempt-001',
    workflowId: 'crm-reset-password',
    agentId: 'ops-agent',
    status: 'completed',
    startedAt: '2026-12-10T01:00:00.000Z',
    finishedAt: '2026-12-10T01:02:00.000Z',
  }],
}

const standard = {
  id: 'crm-reset',
  version: 2,
  name: 'CRM 密码重置评估标准',
  taskFamily: 'CRM account operations',
  agentId: 'ops-agent',
  description: 'Reset an account password after login',
  variantCount: 3,
}

const evaluation = {
  evaluationId: 'eval-001',
  runId: 'run-001',
  attemptId: 'attempt-001',
  workflowId: 'crm-reset-password',
  agentId: 'ops-agent',
  standardId: 'crm-reset',
  standardVersion: 2,
  taskFamily: 'CRM account operations',
  variantId: 'logged-in',
  status: 'scored',
  resultStatus: 'verified',
  processStatus: 'conformed',
  standardStatus: 'valid',
  failureAttribution: 'unknown',
  scores: {
    completion: 100,
    stepCompliance: 90,
    evidence: 95,
    timeEfficiency: 85,
    redundancy: 80,
    stability: 100,
    overall: 91,
  },
  evaluatedAt: '2026-12-10T01:03:00.000Z',
  matchedActions: ['login', 'reset-password'],
  missingActions: [],
  redundantActions: ['refresh-page'],
  findings: [{
    id: 'finding-1',
    code: 'redundant_action',
    severity: 'warning',
    message: '出现参考路径之外的动作 refresh-page',
  }],
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function installApi(overrides: (url: string, init: RequestInit | undefined) => Response | undefined): typeof fetch {
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const override = overrides(url, init)
    if (override !== undefined) return override
    if (url.endsWith('/overview')) return json(overview)
    if (url.endsWith('/standards')) return json({ standards: [standard] })
    if (url.includes('/standard?')) return json({ standard: { ...standard, standard: { ...standard, scoring: { totalPoints: 100, dimensions: [], minimum: 70, target: 85, excellent: 95 }, variants: [] } } })
    if (url.endsWith('/api/agentops/agents')) return json({ dir: '/agents', missing: false, entries: [] })
    if (url.endsWith('/api/agentops/workflows')) return json({ dir: '/workflows', missing: false, entries: [] })
    if (url.endsWith('/evaluations')) return json({ evaluations: [evaluation] })
    if (url.endsWith('/bindings')) return json({ bindings: [] })
    if (url.endsWith('/jobs')) return json({ jobs: [] })
    if (url.endsWith('/proposals')) return json({ proposals: [] })
    return json({}, 404)
  }
  vi.stubGlobal('fetch', fetchImpl)
  return fetchImpl
}

describe('evaluation center', () => {
  it('renders the score overview and a separate evaluation flow', async () => {
    installApi(() => undefined)
    render(<EvaluationPanel t={t} />)

    expect(await screen.findByText(t('page.flowTitle'))).toBeDefined()
    expect(screen.getByText(t('page.coverage'))).toBeDefined()
    expect(screen.getByText('88.50')).toBeDefined()
    expect(screen.getByText(t('page.flowTitle'))).toBeDefined()
    expect(screen.getByText(t('page.flowScoreHint'))).toBeDefined()
  })

  it('shows an actionable missing-service error for a plain-text 404 and retries', async () => {
    let attempts = 0
    installApi((url) => {
      if (!url.endsWith('/overview')) return undefined
      attempts += 1
      return attempts === 1 ? new Response('not found', { status: 404 }) : json(overview)
    })
    render(<EvaluationPanel t={t} />)

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(t('page.routeMissing'))
    expect(alert.textContent).not.toContain('Unexpected token')
    fireEvent.click(screen.getByRole('button', { name: t('page.retry') }))
    expect(await screen.findByText(t('page.flowTitle'))).toBeDefined()
  })

  it('shows dimension scores and findings on the evaluation record', async () => {
    installApi(() => undefined)
    render(<EvaluationPanel t={t} />)
    await screen.findByText(t('page.flowTitle'))
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(t('page.evaluations')) }))

    expect(await screen.findByText(t('page.dimensionCompletion'))).toBeDefined()
    expect(screen.getByText(t('page.dimensionRedundancy'))).toBeDefined()
    expect(screen.getByText('出现参考路径之外的动作 refresh-page')).toBeDefined()
  })
  it('previews a friendly standard name and shows separated evaluation states', async () => {
    installApi(() => undefined)
    render(<EvaluationPanel t={t} />)
    await screen.findByText(t('page.flowTitle'))

    fireEvent.click(screen.getByRole('tab', { name: new RegExp(t('page.standards')) }))
    expect((await screen.findAllByText('CRM 密码重置评估标准')).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: t('page.previewStandard') }))
    expect(await screen.findByRole('dialog', { name: t('page.previewStandard') })).toBeDefined()
    expect(screen.getByText(t('page.scoringDimensions'))).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: t('page.close') }))

    fireEvent.click(screen.getByRole('tab', { name: new RegExp(t('page.evaluations')) }))
    expect(await screen.findByText(new RegExp(t('page.result.verified')))).toBeDefined()
    expect(screen.getByText(new RegExp(t('page.process.conformed')))).toBeDefined()
    expect(screen.getAllByText(new RegExp(t('page.standardState.valid'))).length).toBeGreaterThan(0)
    expect(screen.getByText(t('page.dimensionEvidence'))).toBeDefined()
  })
})
