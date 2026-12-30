/**
 * Run-log page: Generative-UI publication records.
 *
 * DAG run details moved to each Session's Collaboration view, and Session
 * replay is no longer exposed as a product surface.
 *
 * @module @agentops/dsh-client/client
 */

import type { ReactElement } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'

import { A2uiPanel } from './a2ui-panel.tsx'
import { PAGE_NS } from './page-locales.js'

/** Browser-supplied settings for the run-log page. */
export type RunLogPanelProps = PropsLocale<typeof PAGE_NS> & {
  /** Fetch implementation, injectable for tests. */
  readonly fetchImpl?: typeof fetch
}

/**
 * Render the read-only Generative-UI publication log.
 * @param props - page translator and optional test fetch implementation.
 * @returns the run-log page.
 */
export function RunLogPanel({ t, fetchImpl }: RunLogPanelProps): ReactElement {
  return (
    <div className="ao-runlog-shell agentops-theme-scope">
      <header className="ao-page-header ao-runlog-header">
        <div className="ao-page-heading">
          <div className="ao-runlog-title-row">
            <h1 className="ao-page-title">{t('runlog.title')}</h1>
            <span className="ao-runlog-badge">{t('runlog.readonly')}</span>
          </div>
          <p className="ao-page-description">{t('runlog.description.surfaces')}</p>
        </div>
      </header>
      <div className="ao-runlog-content">
        <A2uiPanel
          t={t}
          embedded
          {...(fetchImpl === undefined ? {} : { fetchImpl })}
        />
      </div>
    </div>
  )
}
