// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'

import { zh as pageZh } from '../src/client/page-locales.js'
import { RunLogPanel } from '../src/client/run-log-panel.js'

const t = makeTranslate(pageZh)

afterEach(() => {
  cleanup()
})

describe('run log panel', () => {
  it('shows only Generative-UI publication records', async () => {
    const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({ views: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })

    render(<RunLogPanel t={t} fetchImpl={fetchImpl} />)

    expect(screen.getByRole('heading', { name: t('runlog.title') })).toBeTruthy()
    expect(screen.getByText(t('runlog.description.surfaces'))).toBeTruthy()
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(await screen.findByText(t('a2ui.empty'))).toBeTruthy()
  })
})
