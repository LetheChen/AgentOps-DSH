/**
 * Card dashboard for Session-scoped Agent collaboration.
 *
 * The cards render only normalized fleet data: Agent Gantt rows, cumulative
 * Token usage, the parent-child network, cross-Agent lanes, shared tasks, and
 * the event inspector.
 *
 * @module @agentops/dsh-client/session-fleet-cards
 */

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'

import { COLLAB_NS, type CollaborationKey } from './collaboration-locales.js'
import {
  buildFleetTokenTimeline,
  dependencyChainOf,
  eventLaneId,
  formatCompactNumber,
  layoutAgentNetwork,
  neighborhoodOf,
  taskPhaseCounts,
  type FleetAgent,
  type FleetEvent,
  type FleetEventKind,
  type FleetSnapshot,
  type FleetTask,
  type FleetTaskPhase,
  type FleetTokenBucket,
  type FleetTokenTimeline,
} from './session-fleet-model.js'

const HUE_PALETTE = ['#D9A84F', '#3B82F6', '#10B981', '#A855F7', '#F97316', '#EC4899', '#06B6D4', '#84CC16']

const ROLE_KEYS: Readonly<Record<FleetAgent['role'], CollaborationKey>> = {
  lead: 'fleet.network.lead',
  teammate: 'fleet.network.teammate',
  subagent: 'fleet.network.subagent',
  agent: 'fleet.network.agent',
}

const EVENT_KIND_KEYS: Readonly<Record<FleetEventKind, CollaborationKey>> = {
  message: 'fleet.events.messages',
  report: 'fleet.events.reports',
  delegation: 'fleet.events.delegations',
  task: 'fleet.events.tasks',
}

const TASK_PHASE_KEYS: Readonly<Record<'all' | FleetTaskPhase, CollaborationKey>> = {
  all: 'fleet.tasks.all',
  pending: 'fleet.tasks.pending',
  in_progress: 'fleet.tasks.inProgress',
  completed: 'fleet.tasks.completed',
}

const MODE_KEYS: Readonly<Record<string, CollaborationKey>> = {
  'one-shot': 'fleet.mode.oneShot',
  continuable: 'fleet.mode.continuable',
  external: 'fleet.mode.external',
  unknown: 'fleet.mode.unknown',
}

function hueStyle(hue: string): CSSProperties {
  return { ['--fleet-hue' as string]: hue }
}

function hueOf(agent: FleetAgent, agents: readonly FleetAgent[], index: number): string {
  if (agent.current || agent.depth === 0) return HUE_PALETTE[0] ?? '#D9A84F'
  const root = agents.find(candidate => candidate.depth === 0)
  const byId = new Map(agents.map(candidate => [candidate.id, candidate]))
  let branch = agent
  const seen = new Set<string>()
  while (
    branch.parentId !== undefined
    && branch.parentId !== root?.id
    && !seen.has(branch.id)
  ) {
    seen.add(branch.id)
    const parent = byId.get(branch.parentId)
    if (parent === undefined) break
    branch = parent
  }
  const siblings = agents.filter(candidate => candidate.depth === 1)
  const branchIndex = siblings.findIndex(candidate => candidate.id === branch.id)
  const slot = branchIndex >= 0 ? branchIndex : index
  return HUE_PALETTE[(slot % Math.max(1, HUE_PALETTE.length - 1)) + 1] ?? '#3B82F6'
}

function formatTick(value: number, span: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—'
  if (span > 86_400_000) return formatDateTime(value).slice(5, 16)
  if (span > 10 * 60_000) return formatClock(value).slice(0, 5)
  return formatClock(value)
}

function formatCost(usd: number | undefined): string | undefined {
  if (usd === undefined || !Number.isFinite(usd) || usd < 0) return undefined
  const cny = typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('zh')
  const amount = cny ? usd / 0.15 : usd
  const symbol = cny ? '¥' : '$'
  return symbol + (amount >= 1 ? amount.toFixed(2) : amount.toPrecision(2))
}

function formatClock(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toISOString().slice(11, 19)
}

function formatDateTime(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toISOString().slice(0, 19).replace('T', ' ')
}

function formatDuration(milliseconds: number | undefined, t: PropsLocale<typeof COLLAB_NS>['t']): string {
  if (milliseconds === undefined || !Number.isFinite(milliseconds) || milliseconds < 0) return t('value.none')
  if (milliseconds < 1_000) return t('duration.milliseconds', { value: String(Math.round(milliseconds)) })
  if (milliseconds < 60_000) return t('duration.seconds', { value: (milliseconds / 1_000).toFixed(1) })
  return t('duration.minutes', { value: (milliseconds / 60_000).toFixed(1) })
}

function eventExcerpt(event: FleetEvent, max = 140): string {
  const text = event.report ?? event.summary ?? event.text
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function agentName(snapshot: FleetSnapshot, id: string | undefined, t: PropsLocale<typeof COLLAB_NS>['t']): string {
  if (id === undefined) return t('fleet.unknownAgent')
  return snapshot.agents.find(agent => agent.id === id)?.name ?? id
}

/** Props shared by the fleet card grid. */
export interface FleetCardsProps extends PropsLocale<typeof COLLAB_NS> {
  /** Normalized fleet data. */
  readonly snapshot: FleetSnapshot
  /** Currently selected Agent id. */
  readonly selectedAgentId: string | undefined
  /** Select or clear one Agent in the cards. */
  readonly onSelectAgent: (id: string) => void
}

/**
 * Render the six fleet cards in the responsive dashboard grid.
 * @param props - fleet snapshot, selection, and locale.
 * @returns the card grid.
 */
export function FleetCards({
  t,
  snapshot,
  selectedAgentId,
  onSelectAgent,
}: FleetCardsProps): ReactElement {
  const [selectedEventId, setSelectedEventId] = useState<string | undefined>(undefined)
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
  const timeline = useMemo(() => buildFleetTokenTimeline(snapshot), [snapshot])
  const hues = useMemo(
    () => new Map(snapshot.agents.map((agent, index) => [agent.id, hueOf(agent, snapshot.agents, index)])),
    [snapshot.agents],
  )

  return (
    <div className="fleet-grid">
      <div className="fleet-row">
        <FleetTimelineCard
          t={t}
          snapshot={snapshot}
          timeline={timeline}
          hues={hues}
        />
        <TokenUsageCard
          t={t}
          snapshot={snapshot}
          selectedAgentId={selectedAgentId}
          hues={hues}
          onSelectAgent={onSelectAgent}
        />
      </div>
      <div className="fleet-row fleet-row-split">
        <AgentNetworkCard
          t={t}
          snapshot={snapshot}
          selectedAgentId={selectedAgentId}
          hues={hues}
          onSelectAgent={onSelectAgent}
        />
        <div className="fleet-stack">
          <CollaborationLanesCard
            t={t}
            snapshot={snapshot}
            selectedAgentId={selectedAgentId}
            selectedEventId={selectedEventId}
            hues={hues}
            onSelectAgent={onSelectAgent}
            onSelectEvent={setSelectedEventId}
          />
          <CollaborationTasksCard
            t={t}
            snapshot={snapshot}
            hues={hues}
            selectedTaskId={selectedTaskId}
            onSelectTask={setSelectedTaskId}
            onSelectAgent={onSelectAgent}
          />
        </div>
      </div>
      <EventInspectionCard
        t={t}
        snapshot={snapshot}
        selectedEventId={selectedEventId}
        onSelectEvent={setSelectedEventId}
        onSelectAgent={onSelectAgent}
      />
    </div>
  )
}
function FleetTimelineCard({
  t,
  snapshot,
  timeline,
  hues,
}: {
  readonly t: PropsLocale<typeof COLLAB_NS>['t']
  readonly snapshot: FleetSnapshot
  readonly timeline: FleetTokenTimeline
  readonly hues: ReadonlyMap<string, string>
}): ReactElement {
  const [mode, setMode] = useState<'scope' | 'type'>('scope')
  const span = Math.max(1, timeline.max - timeline.min)
  const ticks = Array.from({ length: 5 }, (_, index) => timeline.min + span * (index / 4))
  const maxBucket = Math.max(1, timeline.peak)
  const segmentsFor = (bucket: FleetTokenBucket): { key: string; value: number; color: string }[] => {
    if (mode === 'type') {
      return [
        { key: 'input', value: bucket.inputTokens, color: 'var(--theme-chart-blue)' },
        { key: 'output', value: bucket.outputTokens, color: 'var(--state-success)' },
        { key: 'cache-read', value: bucket.cacheReadTokens, color: 'var(--theme-chart-purple)' },
        { key: 'cache-write', value: bucket.cacheWriteTokens, color: 'var(--theme-chart-orange)' },
      ].filter(segment => segment.value > 0)
    }
    const current = bucket.byAgent[snapshot.currentId] ?? 0
    const others = Math.max(0, bucket.total - current)
    return [
      { key: 'current', value: current, color: hues.get(snapshot.currentId) ?? HUE_PALETTE[0] ?? '#D9A84F' },
      { key: 'others', value: others, color: 'var(--theme-chart-blue)' },
    ].filter(segment => segment.value > 0)
  }
  const bucketTitle = (bucket: FleetTokenBucket): string => {
    const breakdown = mode === 'scope'
      ? segmentsFor(bucket)
        .map(segment => `${t(segment.key === 'current' ? 'fleet.timeline.currentAgent' : 'fleet.timeline.otherAgents')} ${formatCompactNumber(segment.value)}`)
        .join(' / ')
      : ''
    return [
      `${formatClock(bucket.start)}–${formatClock(bucket.end)}`,
      `${formatCompactNumber(bucket.total)} Token`,
      breakdown,
    ].filter(part => part !== '').join(' · ')
  }
  return (
    <section className="card fleet-card fleet-timeline-card" aria-label={t('fleet.timeline.title')}>
      <header className="fleet-card-head">
        <div>
          <h2>{t('fleet.timeline.title')}</h2>
          <p>{t('fleet.timeline.tokenSubtitle', {
            count: String(snapshot.agents.length),
            tokens: formatCompactNumber(timeline.total),
            samples: String(timeline.sampleCount),
          })}</p>
        </div>
        <div className="fleet-segmented" role="group" aria-label={t('fleet.timeline.viewAria')}>
          <button
            type="button"
            className={mode === 'scope' ? 'is-active' : ''}
            aria-pressed={mode === 'scope'}
            onClick={() => { setMode('scope') }}
          >
            {t('fleet.timeline.byScope')}
          </button>
          <button
            type="button"
            className={mode === 'type' ? 'is-active' : ''}
            aria-pressed={mode === 'type'}
            onClick={() => { setMode('type') }}
          >
            {t('fleet.timeline.byType')}
          </button>
        </div>
      </header>
      <p className="fleet-card-help">{t('fleet.timeline.help')}</p>
      {timeline.buckets.length === 0 ? (
        <p className="fleet-empty">{t('fleet.timeline.empty')}</p>
      ) : (
        <>
          <dl className="fleet-timeline-summary">
            <div>
              <dt>{t('fleet.timeline.currentAgent')}</dt>
              <dd>{formatCompactNumber(timeline.currentTotal)}</dd>
            </div>
            <div>
              <dt>{t('fleet.timeline.otherAgents')}</dt>
              <dd>{formatCompactNumber(timeline.otherTotal)}</dd>
            </div>
            <div>
              <dt>{t('fleet.timeline.peak')}</dt>
              <dd>{formatCompactNumber(timeline.peak)}</dd>
            </div>
          </dl>
          <div className="fleet-timeline-chart">
            <div className="fleet-timeline-yaxis" aria-hidden="true">
              <span>{formatCompactNumber(timeline.peak)}</span>
              <span>0</span>
            </div>
            <div className="fleet-timeline-bars" role="img" aria-label={t('fleet.timeline.title')}>
              {timeline.buckets.map((bucket) => {
                const height = Math.max(2, (bucket.total / maxBucket) * 100)
                return (
                  <div
                    key={`${bucket.start}:${bucket.end}`}
                    className="fleet-timeline-bucket"
                    title={bucketTitle(bucket)}
                  >
                    <span className="fleet-timeline-stack" style={{ height: `${height}%` }}>
                      {segmentsFor(bucket).map(segment => (
                        <i
                          key={segment.key}
                          style={{
                            height: `${(segment.value / Math.max(1, bucket.total)) * 100}%`,
                            background: segment.color,
                          }}
                        />
                      ))}
                    </span>
                  </div>
                )
              })}
            </div>
          </div>
          <div className="fleet-timeline-axis" aria-hidden="true">
            <span />
            <div className="fleet-timeline-ticks">
              {ticks.map((tick, index) => (
                <span key={index} style={{ left: `${(index / 4) * 100}%` }}>
                  {formatTick(tick, span)}
                </span>
              ))}
            </div>
          </div>
          {mode === 'type' ? (
            <div className="fleet-token-legend" aria-hidden="true">
              <span><i className="is-input" />{t('fleet.token.input')}</span>
              <span><i className="is-output" />{t('fleet.token.output')}</span>
              <span><i className="is-cache-read" />{t('fleet.token.cacheRead')}</span>
              <span><i className="is-cache-write" />{t('fleet.token.cacheWrite')}</span>
            </div>
          ) : (
            <div className="fleet-legend fleet-timeline-legend" aria-hidden="true">
              <span><i className="fleet-dot" style={{ background: hues.get(snapshot.currentId) ?? HUE_PALETTE[0] }} />{t('fleet.timeline.currentAgent')}</span>
              <span><i className="fleet-dot" style={{ background: 'var(--theme-chart-blue)' }} />{t('fleet.timeline.otherAgents')}</span>
            </div>
          )}
        </>
      )}
    </section>
  )
}
function TokenUsageCard({
  t,
  snapshot,
  selectedAgentId,
  hues,
  onSelectAgent,
}: {
  readonly t: PropsLocale<typeof COLLAB_NS>['t']
  readonly snapshot: FleetSnapshot
  readonly selectedAgentId: string | undefined
  readonly hues: ReadonlyMap<string, string>
  readonly onSelectAgent: (id: string) => void
}): ReactElement {
  const rows = snapshot.agents
    .filter(agent => agent.tokenUsage !== undefined)
    .slice()
    .sort((left, right) => (right.tokenUsage?.total ?? 0) - (left.tokenUsage?.total ?? 0))
  const max = Math.max(1, ...rows.map(agent => agent.tokenUsage?.total ?? 0))
  const totalCost = snapshot.costTotal > 0 ? formatCost(snapshot.costTotal) : undefined
  return (
    <aside className="card fleet-card fleet-token-card" aria-label={t('fleet.token.title')}>
      <header className="fleet-card-head fleet-token-head">
        <div>
          <h2>{t('fleet.token.title')}</h2>
          <p>{t('fleet.token.subtitle')}</p>
        </div>
        <div className="fleet-token-total">
          <b>{formatCompactNumber(snapshot.tokenTotal)}{totalCost === undefined ? '' : ` · ${totalCost}`}</b>
          <small>{t('fleet.token.total')}</small>
        </div>
      </header>
      {rows.length === 0 ? (
        <p className="fleet-empty">{t('fleet.token.empty')}</p>
      ) : (
        <>
          <div className="fleet-token-rows">
            {rows.map((agent) => {
              const usage = agent.tokenUsage
              if (usage === undefined) return null
              const total = Math.max(1, usage.total)
              const cost = formatCost(agent.costUsd)
              const selected = selectedAgentId === agent.id
              return (
                <button
                  key={agent.id}
                  type="button"
                  className={`fleet-token-row${selected ? ' is-selected' : ''}`}
                  style={hueStyle(hues.get(agent.id) ?? HUE_PALETTE[0] ?? '#D9A84F')}
                  aria-pressed={selected}
                  title={`${t('fleet.token.input')}: ${usage.uncachedInputTokens} · ${t('fleet.token.output')}: ${usage.outputTokens} · ${t('fleet.token.cacheRead')}: ${usage.cacheReadTokens} · ${t('fleet.token.cacheWrite')}: ${usage.cacheWriteTokens}`}
                  onClick={() => { onSelectAgent(agent.id) }}
                >
                  <i className="fleet-token-dot" aria-hidden="true" />
                  <span className="fleet-token-name">{agent.name}</span>
                  <span className="fleet-token-track" aria-hidden="true">
                    <span className="fleet-token-fill" style={{ width: usage.total > 0 ? `${Math.max(2, (usage.total / max) * 100)}%` : '0%' }}>
                      {usage.uncachedInputTokens > 0 ? <i className="is-input" style={{ width: `${(usage.uncachedInputTokens / total) * 100}%` }} /> : null}
                      {usage.outputTokens > 0 ? <i className="is-output" style={{ width: `${(usage.outputTokens / total) * 100}%` }} /> : null}
                      {usage.cacheReadTokens > 0 ? <i className="is-cache-read" style={{ width: `${(usage.cacheReadTokens / total) * 100}%` }} /> : null}
                      {usage.cacheWriteTokens > 0 ? <i className="is-cache-write" style={{ width: `${(usage.cacheWriteTokens / total) * 100}%` }} /> : null}
                    </span>
                  </span>
                  <b className="fleet-token-value">{formatCompactNumber(usage.total)}{cost === undefined ? '' : ` · ${cost}`}</b>
                </button>
              )
            })}
          </div>
          <div className="fleet-token-legend" aria-hidden="true">
            <span><i className="is-input" />{t('fleet.token.input')}</span>
            <span><i className="is-output" />{t('fleet.token.output')}</span>
            <span><i className="is-cache-read" />{t('fleet.token.cacheRead')}</span>
            <span><i className="is-cache-write" />{t('fleet.token.cacheWrite')}</span>
          </div>
        </>
      )}
    </aside>
  )
}
function AgentNetworkCard({
  t,
  snapshot,
  selectedAgentId,
  hues,
  onSelectAgent,
}: {
  readonly t: PropsLocale<typeof COLLAB_NS>['t']
  readonly snapshot: FleetSnapshot
  readonly selectedAgentId: string | undefined
  readonly hues: ReadonlyMap<string, string>
  readonly onSelectAgent: (id: string) => void
}): ReactElement {
  const [runningOnly, setRunningOnly] = useState(false)
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const [networkWidth, setNetworkWidth] = useState<number | undefined>(undefined)
  useEffect(() => {
    const element = scrollRef.current
    if (element === null) return
    const measure = (): void => { setNetworkWidth(Math.max(1, Math.floor(element.clientWidth))) }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [])
  const layout = useMemo(
    () => layoutAgentNetwork(snapshot.agents, runningOnly, networkWidth),
    [runningOnly, snapshot.agents, networkWidth],
  )
  const focusId = hoveredId ?? selectedAgentId ?? snapshot.currentId
  const lit = useMemo(
    () => neighborhoodOf(snapshot.agents, focusId),
    [focusId, snapshot.agents],
  )
  const hasSelection = hoveredId !== null || selectedAgentId !== undefined
  return (
    <section className="card fleet-card fleet-network-card" aria-label={t('fleet.network.title')}>
      <header className="fleet-card-head">
        <div>
          <h2>{t('fleet.network.title')}</h2>
          <p>{t('fleet.network.subtitle')}</p>
        </div>
        <button
          type="button"
          className={`fleet-filter-toggle${runningOnly ? ' is-active' : ''}`}
          aria-pressed={runningOnly}
          onClick={() => { setRunningOnly(value => !value) }}
        >
          {t('fleet.network.runningOnly')}
        </button>
      </header>
      {layout.nodes.length === 0 ? (
        <p className="fleet-empty">{t('fleet.network.empty')}</p>
      ) : (
        <div className="fleet-network-scroll" ref={scrollRef}>
          <div className="fleet-network-canvas" style={{ width: layout.width, height: layout.height }}>
            <svg
              className="fleet-network-links"
              width={layout.width}
              height={layout.height}
              viewBox={`0 0 ${layout.width} ${layout.height}`}
              aria-hidden="true"
            >
              {layout.links.map((link) => {
                const active = lit.has(link.from) && lit.has(link.to)
                const dim = hasSelection && !active
                const bend = Math.max(24, Math.min(96, (link.y2 - link.y1) * 0.5))
                const color = hues.get(link.to) ?? HUE_PALETTE[0] ?? '#D9A84F'
                return (
                  <path
                    key={`${link.from}:${link.to}`}
                    d={`M ${link.x1} ${link.y1} C ${link.x1} ${link.y1 + bend}, ${link.x2} ${link.y2 - bend}, ${link.x2} ${link.y2}`}
                    stroke={color}
                    className={`fleet-network-link${active ? ' is-lit' : ''}${dim ? ' is-dim' : ''}`}
                  />
                )
              })}
            </svg>
            {layout.nodes.map((agent) => {
              const point = layout.points.get(agent.id)
              if (point === undefined) return null
              const selected = selectedAgentId === agent.id
              const dim = hasSelection && !lit.has(agent.id)
              const usage = agent.tokenUsage
              const cost = formatCost(agent.costUsd)
              const ratio = agent.contextUsage?.ratio
              const contextPercent = ratio === undefined
                ? undefined
                : Math.round(Math.min(1, Math.max(0, ratio)) * 100)
              const contextTone = contextPercent === undefined
                ? undefined
                : contextPercent >= 85 ? 'var(--state-error)' : contextPercent >= 60 ? 'var(--state-warning)' : 'var(--state-success)'
              const segments = usage === undefined || usage.total <= 0
                ? []
                : [
                  { key: 'input', value: usage.uncachedInputTokens },
                  { key: 'output', value: usage.outputTokens },
                  { key: 'cache-read', value: usage.cacheReadTokens },
                  { key: 'cache-write', value: usage.cacheWriteTokens },
                ]
              return (
                <button
                  key={agent.id}
                  type="button"
                  className={`fleet-agent-card${agent.current ? ' is-current' : ''}${selected ? ' is-selected' : ''}${dim ? ' is-dim' : ''}`}
                  style={{ left: point.x, top: point.y, width: layout.cardWidth, ...hueStyle(hues.get(agent.id) ?? HUE_PALETTE[0] ?? '#D9A84F') }}
                  aria-pressed={selected}
                  aria-label={`${agent.name} · ${t(ROLE_KEYS[agent.role])}`}
                  onMouseEnter={() => { setHoveredId(agent.id) }}
                  onMouseLeave={() => { setHoveredId(null) }}
                  onFocus={() => { setHoveredId(agent.id) }}
                  onBlur={() => { setHoveredId(null) }}
                  onClick={() => { onSelectAgent(agent.id) }}
                >
                  <span className="fleet-agent-card-head">
                    <span className="fleet-agent-avatar" aria-hidden="true">{agent.name.slice(0, 1).toUpperCase()}</span>
                    <span className="fleet-agent-title">
                      <b title={agent.name}>{agent.name}</b>
                    </span>
                    {agent.current ? (
                      <span className="fleet-agent-current">{t('fleet.network.current')}</span>
                    ) : (
                      <span className={`fleet-status-dot${agent.running ? ' is-running' : ''}`} aria-hidden="true" />
                    )}
                  </span>
                  <span className="fleet-agent-metric-line">
                    {usage === undefined ? <span>—</span> : (
                      <>
                        <b>{formatCompactNumber(usage.total)}</b>
                        {cost === undefined ? null : <><em>·</em><span>{cost}</span></>}
                      </>
                    )}
                  </span>
                  <span className="fleet-agent-usage-track" aria-hidden="true">
                    {segments.map(segment => segment.value > 0 ? (
                      <i
                        key={segment.key}
                        className={`is-${segment.key}`}
                        style={{ width: `${(segment.value / Math.max(1, usage?.total ?? 1)) * 100}%` }}
                      />
                    ) : null)}
                  </span>
                  <span className="fleet-agent-foot">
                    <span>
                      {formatDuration(agent.durationMs, t)}
                      {agent.steps === undefined ? '' : ` · ${agent.steps} ${t('fleet.network.steps')}`}
                    </span>
                    {contextPercent === undefined ? null : (
                      <span className="fleet-agent-context-value" style={{ color: contextTone }}>{contextPercent}%</span>
                    )}
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      )}
      {snapshot.agents.length === 1 ? (
        <p className="fleet-network-note">{t('fleet.network.noChildren')}</p>
      ) : null}
    </section>
  )
}

function CollaborationLanesCard({
  t,
  snapshot,
  selectedAgentId,
  selectedEventId,
  hues,
  onSelectAgent,
  onSelectEvent,
}: {
  readonly t: PropsLocale<typeof COLLAB_NS>['t']
  readonly snapshot: FleetSnapshot
  readonly selectedAgentId: string | undefined
  readonly selectedEventId: string | undefined
  readonly hues: ReadonlyMap<string, string>
  readonly onSelectAgent: (id: string) => void
  readonly onSelectEvent: (id: string) => void
}): ReactElement {
  const [query, setQuery] = useState('')
  const [anchor, setAnchor] = useState<'earliest' | 'latest'>('earliest')
  const laneEvents = snapshot.events
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const lanes = snapshot.agents
    .map(agent => ({
      agent,
      events: laneEvents
        .filter(event => eventLaneId(event, snapshot.currentId) === agent.id)
        .slice()
        .sort((left, right) => left.time - right.time),
    }))
    .filter(lane => normalizedQuery === ''
      || lane.agent.name.toLocaleLowerCase().includes(normalizedQuery)
      || lane.agent.id.toLocaleLowerCase().includes(normalizedQuery))
  lanes.sort((left, right) => {
    const leftTime = anchor === 'earliest'
      ? left.events[0]?.time ?? Number.POSITIVE_INFINITY
      : left.events.at(-1)?.time ?? Number.NEGATIVE_INFINITY
    const rightTime = anchor === 'earliest'
      ? right.events[0]?.time ?? Number.POSITIVE_INFINITY
      : right.events.at(-1)?.time ?? Number.NEGATIVE_INFINITY
    return anchor === 'earliest' ? leftTime - rightTime : rightTime - leftTime
  })
  const times = [
    ...laneEvents.map(event => event.time),
    ...snapshot.agents.flatMap(agent => [agent.createdAt ?? 0, agent.updatedAt]),
  ].filter(time => Number.isFinite(time) && time > 0)
  const min = times.length === 0 ? 0 : Math.min(...times)
  const max = times.length === 0 ? 1 : Math.max(...times)
  const span = max > min ? max - min : 60_000
  const ticks = Array.from({ length: 5 }, (_, index) => min + span * (index / 4))
  const visibleEventCount = lanes.reduce((sum, lane) => sum + lane.events.length, 0)
  const selectedEvent = selectedEventId === undefined
    ? undefined
    : snapshot.events.find(event => event.id === selectedEventId)
  const markerGlyph = (event: FleetEvent): string => {
    if (event.kind === 'delegation') return '→'
    if (event.kind === 'report') return '✓'
    if (event.kind === 'task') return '#'
    return '·'
  }
  const eventRoute = (event: FleetEvent): string => {
    if (event.kind === 'task') return event.taskId ?? event.text
    const from = event.fromName ?? agentName(snapshot, event.from, t)
    const to = event.toName ?? agentName(snapshot, event.to, t)
    return `${from} → ${to}`
  }
  return (
    <section className="card fleet-card fleet-lanes-card" aria-label={t('fleet.lanes.title')}>
      <header className="fleet-card-head">
        <div>
          <h2>{t('fleet.lanes.title')}</h2>
          <p>{t('fleet.lanes.subtitle', {
            events: String(visibleEventCount),
            lanes: String(lanes.length),
          })}</p>
        </div>
        <div className="fleet-card-tools">
          <input
            type="search"
            className="fleet-search"
            value={query}
            placeholder={t('fleet.lanes.search')}
            aria-label={t('fleet.lanes.search')}
            onChange={(event) => { setQuery(event.target.value) }}
          />
          <div className="fleet-segmented" role="group" aria-label={t('fleet.lanes.earliest')}>
            <button
              type="button"
              className={anchor === 'earliest' ? 'is-active' : ''}
              aria-pressed={anchor === 'earliest'}
              onClick={() => { setAnchor('earliest') }}
            >
              {t('fleet.lanes.earliest')}
            </button>
            <button
              type="button"
              className={anchor === 'latest' ? 'is-active' : ''}
              aria-pressed={anchor === 'latest'}
              onClick={() => { setAnchor('latest') }}
            >
              {t('fleet.lanes.latest')}
            </button>
          </div>
        </div>
      </header>
      <p className="fleet-card-help">{t('fleet.lanes.help')}</p>
      {laneEvents.length === 0 ? <p className="fleet-empty">{t('fleet.lanes.empty')}</p> : null}
      {lanes.length === 0 ? (
        <p className="fleet-empty">{t('fleet.network.empty')}</p>
      ) : (
        <div className="fleet-lanes-scroll">
          <div className="fleet-lanes-axis" aria-hidden="true">
            <span />
            <div className="fleet-lanes-ticks">
              {ticks.map((tick, index) => (
                <span key={index} style={{ left: `${(index / 4) * 100}%` }}>
                  {formatTick(tick, span)}
                </span>
              ))}
            </div>
          </div>
          {lanes.map(({ agent, events }) => {
            const selected = selectedAgentId === agent.id
            const last = events.at(-1)
            return (
              <div key={agent.id} className={`fleet-lane${selected ? ' is-selected' : ''}`}>
                <button
                  type="button"
                  className="fleet-lane-label"
                  style={hueStyle(hues.get(agent.id) ?? HUE_PALETTE[0] ?? '#D9A84F')}
                  aria-pressed={selected}
                  onClick={() => { onSelectAgent(agent.id) }}
                >
                  <span className="fleet-agent-avatar" aria-hidden="true">{agent.name.slice(0, 1).toUpperCase()}</span>
                  <span className="fleet-lane-copy">
                    <b title={agent.name}>{agent.name}</b>
                    <small>
                      {t(ROLE_KEYS[agent.role])} · {events.length} {t('fleet.stats.events')}
                      {last === undefined ? '' : ` · ${formatClock(last.time)}`}
                    </small>
                  </span>
                  <span className={`fleet-status-dot${agent.running ? ' is-running' : ''}`} aria-hidden="true" />
                </button>
                <div className="fleet-lane-track">
                  {ticks.map((_, index) => (
                    <span
                      key={index}
                      className="fleet-lane-gridline"
                      style={{ left: `${(index / 4) * 100}%` }}
                      aria-hidden="true"
                    />
                  ))}
                  {events.map(event => (
                    <button
                      key={event.id}
                      type="button"
                      className={`fleet-lane-marker is-${event.kind}${event.id === selectedEventId ? ' is-selected' : ''}`}
                      style={{ left: `${Math.max(0, Math.min(100, ((event.time - min) / span) * 100))}%` }}
                      aria-label={`${t(EVENT_KIND_KEYS[event.kind])} · ${formatDateTime(event.time)}`}
                      title={`${formatClock(event.time)} · ${eventRoute(event)} · ${eventExcerpt(event, 60)}`}
                      onClick={() => { onSelectEvent(event.id) }}
                    >
                      <span aria-hidden="true">{markerGlyph(event)}</span>
                    </button>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      )}
      {selectedEvent === undefined ? null : (
        <div className="fleet-lane-caption" role="status">
          <time dateTime={new Date(selectedEvent.time).toISOString()}>{formatClock(selectedEvent.time)}</time>
          <span className={`fleet-kind-badge is-${selectedEvent.kind}`}>{t(EVENT_KIND_KEYS[selectedEvent.kind])}</span>
          <b>{eventRoute(selectedEvent)}</b>
          <span>{eventExcerpt(selectedEvent, 90)}</span>
        </div>
      )}
      <div className="fleet-legend fleet-lane-legend" aria-hidden="true">
        <span><i className="fleet-dot is-message" />{t('fleet.events.messages')}</span>
        <span><i className="fleet-dot is-report" />{t('fleet.events.reports')}</span>
        <span><i className="fleet-dot is-delegation" />{t('fleet.events.delegations')}</span>
        <span><i className="fleet-dot is-task" />{t('fleet.events.tasks')}</span>
      </div>
    </section>
  )
}

function CollaborationTasksCard({
  t,
  snapshot,
  hues,
  selectedTaskId,
  onSelectTask,
  onSelectAgent,
}: {
  readonly t: PropsLocale<typeof COLLAB_NS>['t']
  readonly snapshot: FleetSnapshot
  readonly hues: ReadonlyMap<string, string>
  readonly selectedTaskId: string | null
  readonly onSelectTask: (id: string | null) => void
  readonly onSelectAgent: (id: string) => void
}): ReactElement {
  const [phase, setPhase] = useState<'all' | FleetTaskPhase>('all')
  const [query, setQuery] = useState('')
  const counts = taskPhaseCounts(snapshot.tasks)
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const filtered = snapshot.tasks.filter((task) => {
    if (phase !== 'all' && task.phase !== phase) return false
    if (normalizedQuery === '') return true
    return `${task.id} ${task.title} ${task.description} ${task.ownerName ?? ''} ${task.rawStatus}`
      .toLocaleLowerCase()
      .includes(normalizedQuery)
  })
  const chain = dependencyChainOf(snapshot.tasks, selectedTaskId)
  const phases: readonly ('all' | FleetTaskPhase)[] = ['all', 'in_progress', 'pending', 'completed']
  const statusLabel = (task: FleetTask): string => t(TASK_PHASE_KEYS[task.phase])
  return (
    <section className="card fleet-card fleet-tasks-card" aria-label={t('fleet.tasks.title')}>
      <header className="fleet-card-head">
        <div>
          <h2>{t('fleet.tasks.title')}</h2>
          <p>{t('fleet.tasks.subtitle', { count: String(snapshot.tasks.length) })}</p>
        </div>
        <div className="fleet-card-tools">
          <input
            type="search"
            className="fleet-search"
            value={query}
            placeholder={t('fleet.tasks.search')}
            aria-label={t('fleet.tasks.search')}
            onChange={(event) => { setQuery(event.target.value) }}
          />
        </div>
      </header>
      {snapshot.teamFailure === undefined ? null : (
        <p className="fleet-task-failure" role="status">{snapshot.teamFailure}</p>
      )}
      <div className="fleet-task-filters" role="group" aria-label={t('fleet.tasks.title')}>
        {phases.map(key => (
          <button
            key={key}
            type="button"
            className={`fleet-filter-chip${phase === key ? ' is-active' : ''}`}
            aria-pressed={phase === key}
            onClick={() => { setPhase(key) }}
          >
            {t(TASK_PHASE_KEYS[key])}
            <span>{counts[key]}</span>
          </button>
        ))}
      </div>
      {snapshot.tasks.length === 0 ? (
        <p className="fleet-empty">{t('fleet.tasks.empty')}</p>
      ) : filtered.length === 0 ? (
        <p className="fleet-empty">{t('fleet.network.empty')}</p>
      ) : (
        <div className="fleet-task-list">
          {filtered.map((task) => {
            const selected = selectedTaskId === task.id
            const dim = selectedTaskId !== null && chain.size > 0 && !chain.has(task.id)
            const agentTask = task.kind === 'agent'
            const hasFoot = !agentTask || task.blockedBy.length > 0 || task.writeScopes.length > 0 || task.warnings.length > 0
            return (
              <article
                key={task.id}
                className={`fleet-task-card${agentTask ? ' is-agent' : ' is-team'}${selected ? ' is-selected' : ''}${dim ? ' is-dim' : ''}`}
                style={hueStyle(hues.get(task.ownerId ?? '') ?? HUE_PALETTE[0] ?? '#D9A84F')}
              >
                <button
                  type="button"
                  className="fleet-task-main"
                  aria-pressed={selected}
                  onClick={() => { onSelectTask(selected ? null : task.id) }}
                >
                  <span className="fleet-task-title-line">
                    <span className="fleet-task-title">{task.title}</span>
                    <span className="fleet-task-top">
                      <span className={`fleet-task-kind${agentTask ? ' is-agent' : ' is-team'}`}>
                        {t(agentTask ? 'fleet.tasks.agentWork' : 'fleet.tasks.sourceTeam')}
                      </span>
                      <span className={`fleet-task-status is-${task.phase}`}>{statusLabel(task)}</span>
                      {task.ready ? <span className="fleet-task-ready">{t('fleet.tasks.ready')}</span> : null}
                      {task.revision === undefined ? null : <span className="fleet-task-revision">v{task.revision}</span>}
                    </span>
                  </span>
                  {task.description === '' ? null : agentTask ? (
                    <span className="fleet-task-brief">
                      <span className="fleet-task-brief-label">{t('fleet.tasks.brief')}</span>
                      <span className="fleet-task-description">{task.description}</span>
                    </span>
                  ) : (
                    <span className="fleet-task-description">{task.description}</span>
                  )}
                </button>
                {hasFoot ? (
                  <div className="fleet-task-foot">
                    {agentTask ? null : task.ownerId === undefined ? (
                      <span className="fleet-task-owner is-unassigned">
                        {t('fleet.tasks.owner')}: {task.ownerName ?? t('fleet.tasks.unassigned')}
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="fleet-task-owner"
                        onClick={() => { onSelectAgent(task.ownerId ?? '') }}
                      >
                        {t('fleet.tasks.owner')}: {agentName(snapshot, task.ownerId, t)}
                      </button>
                    )}
                    {task.blockedBy.length === 0 ? null : (
                      <span className="fleet-task-dependencies">
                        <span>{t('fleet.tasks.blockedBy')}:</span>
                        {task.blockedBy.map(dependency => (
                          <button
                            key={dependency}
                            type="button"
                            className="fleet-task-chip"
                            onClick={() => {
                              setPhase('all')
                              onSelectTask(dependency)
                            }}
                          >
                            {dependency}
                          </button>
                        ))}
                      </span>
                    )}
                    {task.writeScopes.length === 0 ? null : (
                      <span className="fleet-task-scopes" title={task.writeScopes.join('\n')}>
                        {t('fleet.tasks.writeScopes')}: {task.writeScopes.slice(0, 3).join(' · ')}
                        {task.writeScopes.length > 3 ? ` +${task.writeScopes.length - 3}` : ''}
                      </span>
                    )}
                    {task.warnings.length === 0 ? null : (
                      <span className="fleet-task-warning">{task.warnings[0]}</span>
                    )}
                  </div>
                ) : null}
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}

function EventInspectionCard({
  t,
  snapshot,
  selectedEventId,
  onSelectEvent,
  onSelectAgent,
}: {
  readonly t: PropsLocale<typeof COLLAB_NS>['t']
  readonly snapshot: FleetSnapshot
  readonly selectedEventId: string | undefined
  readonly onSelectEvent: (id: string) => void
  readonly onSelectAgent: (id: string) => void
}): ReactElement {
  const [kind, setKind] = useState<'all' | FleetEventKind>('all')
  const [query, setQuery] = useState('')
  const normalizedQuery = query.trim().toLocaleLowerCase()
  const counts = useMemo(() => {
    const next: Record<'all' | FleetEventKind, number> = {
      all: snapshot.events.length,
      message: 0,
      report: 0,
      delegation: 0,
      task: 0,
    }
    for (const event of snapshot.events) next[event.kind] += 1
    return next
  }, [snapshot.events])
  const filtered = snapshot.events
    .filter((event) => {
      if (kind !== 'all' && event.kind !== kind) return false
      if (normalizedQuery === '') return true
      return [
        event.id,
        event.text,
        event.summary ?? '',
        event.report ?? '',
        event.structured ?? '',
        event.diagnostic ?? '',
        event.fromName ?? '',
        event.toName ?? '',
        event.taskId ?? '',
        event.taskStatus ?? '',
        event.mode ?? '',
      ].join(' ').toLocaleLowerCase().includes(normalizedQuery)
    })
    .slice()
    .sort((left, right) => right.time - left.time)
  const selected = filtered.find(event => event.id === selectedEventId) ?? filtered[0]
  const kinds: readonly ('all' | FleetEventKind)[] = ['all', 'message', 'report', 'delegation', 'task']
  const kindLabel = (key: 'all' | FleetEventKind): string =>
    key === 'all' ? t('fleet.events.all') : t(EVENT_KIND_KEYS[key])
  const titleOf = (event: FleetEvent): string => {
    if (event.kind === 'task') return `${t('fleet.events.tasks')} · ${event.taskId ?? event.text}`
    const from = event.fromName ?? agentName(snapshot, event.from, t)
    const to = event.toName ?? agentName(snapshot, event.to, t)
    return `${from} → ${to}`
  }
  const selectParty = (id: string | undefined): void => {
    if (id !== undefined && snapshot.agents.some(agent => agent.id === id)) onSelectAgent(id)
  }
  return (
    <section className="card fleet-card fleet-events-card" aria-label={t('fleet.events.title')}>
      <header className="fleet-card-head">
        <div>
          <h2>{t('fleet.events.title')}</h2>
          <p>{t('fleet.events.subtitle', {
            shown: String(filtered.length),
            total: String(snapshot.events.length),
          })}</p>
        </div>
        <div className="fleet-card-tools">
          <input
            type="search"
            className="fleet-search"
            value={query}
            placeholder={t('fleet.events.search')}
            aria-label={t('fleet.events.search')}
            onChange={(event) => { setQuery(event.target.value) }}
          />
        </div>
      </header>
      <div className="fleet-task-filters" role="group" aria-label={t('fleet.events.title')}>
        {kinds.map(key => (
          <button
            key={key}
            type="button"
            className={`fleet-filter-chip${kind === key ? ' is-active' : ''}`}
            aria-pressed={kind === key}
            onClick={() => { setKind(key) }}
          >
            {kindLabel(key)}
            <span>{counts[key]}</span>
          </button>
        ))}
      </div>
      {snapshot.events.length === 0 ? (
        <p className="fleet-empty">{t('fleet.events.empty')}</p>
      ) : filtered.length === 0 ? (
        <p className="fleet-empty">{t('fleet.network.empty')}</p>
      ) : (
        <div className="fleet-event-layout">
          <div className="fleet-event-stream">
            {filtered.map(event => (
              <button
                key={event.id}
                type="button"
                className={`fleet-event-row is-${event.kind}${selected?.id === event.id ? ' is-selected' : ''}`}
                aria-pressed={selected?.id === event.id}
                onClick={() => { onSelectEvent(event.id) }}
              >
                <span className="fleet-event-row-top">
                  <time dateTime={new Date(event.time).toISOString()}>{formatClock(event.time)}</time>
                  <span className={`fleet-kind-badge is-${event.kind}`}>{t(EVENT_KIND_KEYS[event.kind])}</span>
                  <span className="fleet-event-route">{titleOf(event)}</span>
                </span>
                <span className="fleet-event-excerpt">{eventExcerpt(event)}</span>
              </button>
            ))}
          </div>
          <aside className="fleet-event-detail" aria-label={t('fleet.events.title')}>
            {selected === undefined ? (
              <p className="fleet-empty">{t('fleet.events.select')}</p>
            ) : (
              <>
                <header className="fleet-event-detail-head">
                  <span className={`fleet-kind-badge is-${selected.kind}`}>{t(EVENT_KIND_KEYS[selected.kind])}</span>
                  <h3>{titleOf(selected)}</h3>
                  <time dateTime={new Date(selected.time).toISOString()}>{formatDateTime(selected.time)}</time>
                </header>
                <dl className="fleet-event-meta">
                  <div>
                    <dt>{t('fleet.events.source')}</dt>
                    <dd><code>{selected.sessionId ?? t('value.none')}</code></dd>
                  </div>
                  <div>
                    <dt>{t('fleet.events.seq')}</dt>
                    <dd>{selected.seq ?? t('value.none')}</dd>
                  </div>
                  <div>
                    <dt>{t('fleet.events.from')}</dt>
                    <dd>
                      {selected.from === undefined ? t('value.none') : (
                        <button type="button" className="fleet-link-button" onClick={() => { selectParty(selected.from) }}>
                          {selected.fromName ?? selected.from}
                        </button>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt>{t('fleet.events.to')}</dt>
                    <dd>
                      {selected.to === undefined ? t('value.none') : (
                        <button type="button" className="fleet-link-button" onClick={() => { selectParty(selected.to) }}>
                          {selected.toName ?? selected.to}
                        </button>
                      )}
                    </dd>
                  </div>
                  {selected.mode === undefined ? null : (
                    <div>
                      <dt>{t('fleet.events.mode')}</dt>
                      <dd>{t(MODE_KEYS[selected.mode] ?? 'fleet.mode.unknown')}</dd>
                    </div>
                  )}
                  {selected.taskId === undefined ? null : (
                    <div>
                      <dt>{t('fleet.events.taskId')}</dt>
                      <dd><code>{selected.taskId}</code></dd>
                    </div>
                  )}
                  {selected.taskStatus === undefined ? null : (
                    <div>
                      <dt>{t('fleet.events.status')}</dt>
                      <dd>{selected.taskStatus}</dd>
                    </div>
                  )}
                </dl>
                {selected.text === '' || (selected.kind === 'report' && (selected.summary !== undefined || selected.report !== undefined)) ? null : (
                  <section className="fleet-event-section">
                    <h4>{t('fleet.events.brief')}</h4>
                    <pre>{selected.text}</pre>
                  </section>
                )}
                {selected.summary === undefined ? null : (
                  <section className="fleet-event-section">
                    <h4>{t('fleet.events.summary')}</h4>
                    <pre>{selected.summary}</pre>
                  </section>
                )}
                {selected.report === undefined ? null : (
                  <section className="fleet-event-section">
                    <h4>{t('fleet.events.report')}</h4>
                    <pre>{selected.report}</pre>
                  </section>
                )}
                {selected.structured === undefined ? null : (
                  <section className="fleet-event-section">
                    <h4>{t('fleet.events.structured')}</h4>
                    <pre>{selected.structured}</pre>
                  </section>
                )}
                {selected.diagnostic === undefined ? null : (
                  <section className="fleet-event-section">
                    <h4>{t('fleet.events.diagnostic')}</h4>
                    <pre>{selected.diagnostic}</pre>
                  </section>
                )}
                {selected.error === undefined ? null : (
                  <section className="fleet-event-section is-error">
                    <h4>{t('field.error')}</h4>
                    <pre>{selected.error}</pre>
                  </section>
                )}
              </>
            )}
          </aside>
        </div>
      )}
    </section>
  )
}
