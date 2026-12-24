/**
 * Live Agent activity for the monitor center.
 *
 * Reads the DSH session controller's own session list and projects the
 * sessions that are running now into per-preset activity rows. The monitor
 * page uses this to show what each Agent is currently doing without guessing.
 *
 * @module @agentops/dsh-host/monitor-activity
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'

/** One live session as the monitor needs it. */
export interface LiveSession {
  readonly sessionId: string
  readonly running: boolean
  readonly agentAvailable: boolean
  readonly updatedAt: number
  readonly parentSessionId?: string
  readonly origin?: string
  readonly agentPreset?: string
  readonly title?: string
  readonly lastPrompt?: string
}

/** The slice of the session controller this route reads. */
export interface SessionControllerLike {
  list(request: unknown, signal: AbortSignal): Promise<{ readonly items: readonly unknown[] }>
}

/** One Agent activity row shown next to its card. */
export interface AgentActivity {
  readonly agentPreset: string
  readonly sessionId: string
  readonly title: string
  readonly running: boolean
  readonly isSubagent: boolean
  readonly updatedAt: number
}

/**
 * Register `GET /api/agentops/monitor/agent-activity`.
 *
 * @param ctx - context carrying Connection.
 * @param sessions - DSH session controller.
 */
export function registerAgentActivityRoute(ctx: Context, sessions: SessionControllerLike): void {
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/agentops/monitor/agent-activity',
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request: Request) => {
      const abort = new AbortController()
      request.signal.addEventListener('abort', () =>{  abort.abort() }, { once: true })
      try {
        const value = await sessions.list({}, abort.signal)
        const activities = projectActivity(value.items)
        return json({ activities })
      } catch (error) {
        return json({ activities: [], error: error instanceof Error ? error.message : String(error) })
      }
    },
  }), 'agentops-system: GET /api/agentops/monitor/agent-activity')
}

/**
 * Project raw session summaries into live activity rows.
 * @param items - session summaries from the controller.
 * @returns one row per running or attached session.
 */
export function projectActivity(items: readonly unknown[]): AgentActivity[] {
  const rows: AgentActivity[] = []
  for (const item of items) {
    const row = asRecord(item)
    if (row === null) continue
    const running = row.running === true
    const agentAvailable = row.agentAvailable === true
    if (!running && !agentAvailable) continue
    const projections = asRecord(row.projections)
    const values = projections === null ? null : asRecord(projections.values)
    const agentPreset = typeof values?.agentPreset === 'string' ? values.agentPreset : ''
    if (agentPreset === '') continue
    const title = typeof values?.title === 'string' ? values.title : ''
    const sessionId = typeof row.sessionId === 'string' ? row.sessionId : ''
    rows.push({
      agentPreset,
      sessionId,
      title,
      running,
      isSubagent: row.origin === 'subagent',
      updatedAt: typeof row.updatedAt === 'number' ? row.updatedAt : 0,
    })
  }
  rows.sort((left, right) => right.updatedAt - left.updatedAt)
  return rows
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}
