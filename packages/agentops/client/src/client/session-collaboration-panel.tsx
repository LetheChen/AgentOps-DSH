/**
 * Conversation View for Session-scoped Agent collaboration analysis.
 *
 * The view receives the standard Session scope, turns the Session list into an
 * Agent family, and renders the Session fleet cards for every Session. All
 * Sessions use the same Agent network, collaboration lanes, tasks, Token
 * usage, and event inspection: there is no separate workflow-only panel.
 *
 * @module @agentops/dsh-client/session-collaboration-panel
 */

import { useLayoutEffect, useMemo, useRef, type ReactElement } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ConvViewProps } from '@deepseek-ai/dsh-client-ui-conversation/client'

import { SessionFleetOverview } from './session-fleet-panel.tsx'
import { COLLAB_NS } from './collaboration-locales.js'
import { buildSessionAgentFamily } from './session-collaboration-family.js'

/** Browser-injected dependencies for one Session Collaboration view. */
export interface SessionCollaborationInjected {
  /** Delay between settled fleet detail polls. */
  readonly pollIntervalMs: number
  /** Fetch implementation, injectable for tests. */
  readonly fetchImpl?: typeof fetch
}

/** Full props supplied to the Session Collaboration view. */
export type SessionCollaborationPanelProps =
  ConvViewProps
  & PropsLocale<typeof COLLAB_NS>
  & SessionCollaborationInjected

/**
 * Render the Session-scoped Agent collaboration dashboard.
 * @param props - Conversation View scope, locale, and collaboration services.
 * @returns the Session-scoped collaboration panel.
 */
export function SessionCollaborationPanel({
  t,
  sessionId,
  useSessions,
  pollIntervalMs,
  fetchImpl,
}: SessionCollaborationPanelProps): ReactElement {
  const sessionList = useSessions(snapshot => snapshot)
  const family = useMemo(
    () => buildSessionAgentFamily(sessionList, sessionId),
    [sessionList, sessionId],
  )
  const pageRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // The Conversation View scrollport is shared across tabs, so start this
    // view at its top instead of inheriting the previous tab's scroll offset.
    const host = pageRef.current?.closest<HTMLElement>('[data-conversation-scroll]')
    if (host !== null && host !== undefined) host.scrollTop = 0
  }, [sessionId])
  return (
    <div ref={pageRef} className="ao-page agentops-surface collab-page collab-session-page">
      <SessionFleetOverview
        t={t}
        sessionId={sessionId}
        sessionList={sessionList}
        family={family}
        pollIntervalMs={pollIntervalMs}
        {...(fetchImpl === undefined ? {} : { fetchImpl })}
      />
    </div>
  )
}
