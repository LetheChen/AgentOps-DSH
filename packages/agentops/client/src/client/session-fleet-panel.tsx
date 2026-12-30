/**
 * Session-scoped fleet overview: the whole Agent collaboration dashboard.
 *
 * The overview loads bounded log details for the current Agent family, combines
 * them with Session-list projections, and renders the cards shared by every
 * Session.
 *
 * @module @agentops/dsh-client/session-fleet-panel
 */

import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'

import { COLLAB_NS } from './collaboration-locales.js'
import { loadSessionFleet, type SessionFleetDetail } from './session-fleet-api.js'
import { FleetCards } from './session-fleet-cards.js'
import { buildFleetSnapshot, type FleetSessionList } from './session-fleet-model.js'
import type { SessionAgentFamily } from './session-collaboration-family.js'

/** Dependencies supplied by the Conversation View adapter. */
export interface SessionFleetOverviewProps extends PropsLocale<typeof COLLAB_NS> {
  /** Current Session identity. */
  readonly sessionId: string
  /** Current Session-list snapshot, including projection values. */
  readonly sessionList: FleetSessionList
  /** Agent family derived from the Session list. */
  readonly family: SessionAgentFamily
  /** Delay between settled detail polls while an Agent is running. */
  readonly pollIntervalMs: number
  /** Fetch implementation, injectable for tests. */
  readonly fetchImpl?: typeof fetch
}

/**
 * Render the Session fleet header and card dashboard.
 * @param props - Session family, locale, and transport services.
 * @returns the fleet overview.
 */
export function SessionFleetOverview({
  t,
  sessionId,
  sessionList,
  family,
  pollIntervalMs,
  fetchImpl,
}: SessionFleetOverviewProps): ReactElement {
  const [details, setDetails] = useState<ReadonlyMap<string, SessionFleetDetail>>(new Map())
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(undefined)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [selectedAgentId, setSelectedAgentId] = useState<string | undefined>(undefined)

  const ids = useMemo(() => family.nodes.slice(0, 64).map(node => node.id), [family.nodes])
  const refresh = useCallback(() => {
    setRefreshVersion(value => value + 1)
  }, [])

  useEffect(() => {
    if (ids.length === 0) {
      setDetails(new Map())
      setLoading(false)
      return
    }
    const controller = new AbortController()
    let active = true
    setLoading(true)
    setError(undefined)
    void loadSessionFleet(ids, {
      ...(fetchImpl === undefined ? {} : { fetchImpl }),
      signal: controller.signal,
    }).then((result) => {
      if (!active) return
      setDetails(result.details)
    }).catch((reason: unknown) => {
      if (!active || (reason instanceof Error && reason.name === 'AbortError')) return
      setError(reason)
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => {
      active = false
      controller.abort()
    }
  }, [fetchImpl, ids, refreshVersion])

  const hasRunning = family.nodes.some(node => node.running)
  useEffect(() => {
    if (!hasRunning || ids.length === 0) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const controller = new AbortController()
    const schedule = (): void => {
      if (disposed) return
      timer = setTimeout(() => {
        if (disposed) return
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
          schedule()
          return
        }
        void loadSessionFleet(ids, {
          ...(fetchImpl === undefined ? {} : { fetchImpl }),
          signal: controller.signal,
        }).then((result) => {
          if (!disposed) {
            setDetails(result.details)
            setError(undefined)
          }
        }, (reason: unknown) => {
          if (!disposed && !(reason instanceof Error && reason.name === 'AbortError')) setError(reason)
        }).finally(() => {
          if (!disposed) schedule()
        })
      }, pollIntervalMs)
    }
    schedule()
    return () => {
      disposed = true
      if (timer !== undefined) clearTimeout(timer)
      controller.abort()
    }
  }, [fetchImpl, hasRunning, ids, pollIntervalMs])

  const snapshot = useMemo(
    () => buildFleetSnapshot({
      list: sessionList,
      family,
      currentId: sessionId,
      details,
    }),
    [details, family, sessionId, sessionList],
  )

  const selectedAgent = selectedAgentId === undefined
    ? undefined
    : snapshot.agents.find(agent => agent.id === selectedAgentId)
  const selectAgent = useCallback((id: string) => {
    setSelectedAgentId(current => current === id ? undefined : id)
  }, [])

  const stats = [
    ['agents', snapshot.agents.length, t('fleet.stats.agents')],
    ['running', snapshot.runningCount, t('fleet.stats.running')],
    ['tasks', snapshot.tasks.length, t('fleet.stats.tasks')],
    ['events', snapshot.events.length, t('fleet.stats.events')],
  ] as const

  return (
    <div className="fleet-overview">
      <header className="fleet-pulse-header">
        <div className="fleet-pulse-heading">
          <div className="fleet-pulse-eyebrow">{t('fleet.eyebrow')}</div>
          <div className="fleet-pulse-title-row">
            <span className="fleet-pulse-beacon" aria-hidden="true"><i /><i /><i /></span>
            <h2>{t('fleet.title')}</h2>
            {selectedAgent === undefined || selectedAgent.id === sessionId ? null : (
              <button
                type="button"
                className="fleet-selection-pill"
                aria-label={t('fleet.clearSelection')}
                onClick={() => { setSelectedAgentId(undefined) }}
              >
                {selectedAgent.name} ×
              </button>
            )}
          </div>
          <p>{t('fleet.subtitle')}</p>
        </div>
        <dl className="fleet-pulse-stats">
          {stats.map(([key, value, label]) => (
            <div key={key} className={`fleet-pulse-stat fleet-pulse-stat-${key}`}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <div className="fleet-pulse-actions">
          <button
            type="button"
            className="btn-sm btn-secondary"
            disabled={loading}
            onClick={refresh}
          >
            {t('run.refresh')}
          </button>
        </div>
      </header>

      {error === undefined ? null : (
        <div className="fleet-notice" role="alert">
          <span>{t('fleet.loadFailed', { message: error instanceof Error ? error.message : t('value.none') })}</span>
          <button type="button" className="btn-sm btn-secondary" onClick={refresh}>
            {t('run.retry')}
          </button>
        </div>
      )}

      {loading && details.size === 0 ? (
        <p className="fleet-loading" role="status">{t('fleet.loading')}</p>
      ) : null}

      <FleetCards
        t={t}
        snapshot={snapshot}
        selectedAgentId={selectedAgentId}
        onSelectAgent={selectAgent}
      />
    </div>
  )
}
