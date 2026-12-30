/**
 * Pure projections for the Session collaboration fleet cards.
 *
 * The model combines Session-list projections and bounded log details. It
 * never invents messages, task state, Token usage, or timestamps that the
 * sources do not provide.
 *
 * @module @agentops/dsh-client/session-fleet-model
 */

import type { SessionFleetDetail } from './session-fleet-api.js'
import type { SessionAgentFamily, SessionAgentNode, SessionFamilySummary } from './session-collaboration-family.js'

/** Session summary fields required by the fleet projection. */
export type FleetSessionSummary = SessionFamilySummary

/** Session-list fields required to derive one fleet snapshot. */
export interface FleetSessionList<Id extends string = string> {
  readonly ids: readonly Id[]
  readonly byId: Readonly<Record<Id, FleetSessionSummary>>
  readonly projectionsBySession?: Readonly<Record<Id, { readonly values: object }>>
}

/** Cumulative provider usage for one Agent. */
export interface FleetTokenUsage {
  readonly uncachedInputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly total: number
}

/** One assistant step's token usage placed on the execution timeline. */
export interface FleetUsagePoint {
  readonly time: number
  readonly tokens: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
}

/** Context occupancy reported by the token meter. */
export interface FleetContextUsage {
  readonly tokens?: number
  readonly window?: number
  readonly ratio?: number
}

/** One Agent rendered by the network, token ledger, and lane views. */
export interface FleetAgent {
  readonly id: string
  readonly name: string
  readonly sessionTitle: string
  readonly parentId?: string
  readonly origin?: 'subagent'
  readonly running: boolean
  readonly updatedAt: number
  readonly depth: number
  readonly current: boolean
  readonly role: 'lead' | 'teammate' | 'subagent' | 'agent'
  readonly teamPhase?: 'provisioning' | 'active' | 'failed'
  readonly model?: string
  readonly preset?: string
  readonly createdAt?: number
  readonly durationMs?: number
  readonly steps?: number
  readonly tokenUsage?: FleetTokenUsage
  readonly usagePoints?: readonly FleetUsagePoint[]
  readonly costUsd?: number
  readonly contextUsage?: FleetContextUsage
}

/** Normalized task phase used by the task-board filters. */
export type FleetTaskPhase = 'pending' | 'in_progress' | 'completed'

/** One shared Agent Team task or per-Agent work item. */
export interface FleetTask {
  readonly id: string
  readonly kind: 'team' | 'agent'
  readonly title: string
  readonly description: string
  readonly phase: FleetTaskPhase
  readonly rawStatus: string
  readonly ownerId?: string
  readonly ownerName?: string
  readonly blockedBy: readonly string[]
  readonly writeScopes: readonly string[]
  readonly ready: boolean
  readonly warnings: readonly string[]
  readonly revision?: number
}

/** Event groups offered by the event inspector. */
export type FleetEventKind = 'message' | 'report' | 'delegation' | 'task'

/** One normalized collaboration event. */
export interface FleetEvent {
  readonly id: string
  readonly kind: FleetEventKind
  readonly time: number
  readonly seq?: number
  readonly sessionId?: string
  readonly from?: string
  readonly fromName?: string
  readonly to?: string
  readonly toName?: string
  readonly mode?: string
  readonly taskId?: string
  readonly taskStatus?: string
  readonly text: string
  readonly summary?: string
  readonly report?: string
  readonly structured?: string
  readonly diagnostic?: string
  readonly error?: string
}

/** Complete data rendered by the Session fleet cards. */
export interface FleetSnapshot {
  readonly currentId: string
  readonly agents: readonly FleetAgent[]
  readonly tasks: readonly FleetTask[]
  readonly events: readonly FleetEvent[]
  readonly tokenTotal: number
  readonly costTotal: number
  readonly runningCount: number
  readonly teamFailure?: string
}

/** One horizontal Gantt row for an Agent. */
export interface FleetTimelineRow {
  readonly id: string
  readonly label: string
  readonly subtitle?: string
  readonly start: number
  readonly end: number
  readonly running: boolean
  readonly agentId: string
}

/** One time bucket of incremental Token usage across the Agent family. */
export interface FleetTokenBucket {
  readonly start: number
  readonly end: number
  readonly total: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
  readonly byAgent: Readonly<Record<string, number>>
}

/** Incremental Token timeline for the execution analysis card. */
export interface FleetTokenTimeline {
  readonly buckets: readonly FleetTokenBucket[]
  readonly total: number
  readonly currentTotal: number
  readonly otherTotal: number
  readonly peak: number
  readonly min: number
  readonly max: number
  readonly sampleCount: number
}

/** Positioned Gantt rows and their shared time bounds. */
export interface FleetTimelineModel {
  readonly rows: readonly FleetTimelineRow[]
  readonly min: number
  readonly max: number
}

/** One positioned Agent-network card. */
export interface FleetGraphPoint {
  readonly id: string
  readonly x: number
  readonly y: number
}

/** One parent-to-child link in the Agent network. */
export interface FleetGraphLink {
  readonly from: string
  readonly to: string
  readonly x1: number
  readonly y1: number
  readonly x2: number
  readonly y2: number
}

/** Deterministic Agent-network layout. */
export interface FleetGraphLayout {
  readonly width: number
  readonly height: number
  readonly cardWidth: number
  readonly nodes: readonly FleetAgent[]
  readonly points: ReadonlyMap<string, FleetGraphPoint>
  readonly links: readonly FleetGraphLink[]
}

interface TeamMemberProjection {
  readonly id: string
  readonly name: string
  readonly role: 'lead' | 'teammate'
  readonly phase: 'provisioning' | 'active' | 'failed'
}

interface TeamTaskProjection {
  readonly id: string
  readonly revision: number
  readonly subject: string
  readonly description: string
  readonly status: string
  readonly ownerName?: string
  readonly blockedBy: readonly string[]
  readonly writeScopes: readonly string[]
  readonly ready: boolean
  readonly warnings: readonly string[]
}

interface TeamProjection {
  readonly members: readonly TeamMemberProjection[]
  readonly tasks: readonly TeamTaskProjection[]
  readonly failure?: string
}

interface CatalogEntry {
  readonly id: string
  readonly createdAt: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function nonNegativeNumber(value: unknown): number | undefined {
  const number = finiteNumber(value)
  return number !== undefined && number >= 0 ? number : undefined
}

function positiveNumber(value: unknown): number | undefined {
  const number = finiteNumber(value)
  return number !== undefined && number > 0 ? number : undefined
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((entry): entry is string => typeof entry === 'string')
}

function readObjectProperty(value: object | undefined, key: string): unknown {
  if (value === undefined) return undefined
  const record = value as Record<string, unknown>
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined
}

function readProjection(
  list: FleetSessionList,
  id: string,
  key: string,
  details?: ReadonlyMap<string, SessionFleetDetail>,
): unknown {
  const liveValue = readObjectProperty(details?.get(id)?.projections, key)
  if (liveValue !== undefined) return liveValue
  const full = list.projectionsBySession?.[id]?.values
  const summary = list.byId[id]?.projectionValues
  const fullValue = readObjectProperty(full, key)
  if (fullValue !== undefined) return fullValue
  return readObjectProperty(summary, key)
}

function parseTokenUsage(value: unknown): FleetTokenUsage | undefined {
  if (!isRecord(value)) return undefined
  const uncachedInputTokens = nonNegativeNumber(value.uncachedInputTokens)
  const outputTokens = nonNegativeNumber(value.outputTokens)
  const cacheReadTokens = nonNegativeNumber(value.cacheReadTokens)
  const cacheWriteTokens = nonNegativeNumber(value.cacheWriteTokens)
  if (uncachedInputTokens === undefined || outputTokens === undefined || cacheReadTokens === undefined || cacheWriteTokens === undefined) {
    return undefined
  }
  return {
    uncachedInputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    total: uncachedInputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
  }
}

function parseContextUsage(value: unknown): FleetContextUsage | undefined {
  if (!isRecord(value)) return undefined
  const pressureTokens = nonNegativeNumber(value.projectedTokens) ?? nonNegativeNumber(value.pressureTokens)
  const window = positiveNumber(value.contextWindow)
  if (pressureTokens === undefined && window === undefined) return undefined
  return {
    ...(pressureTokens === undefined ? {} : { tokens: pressureTokens }),
    ...(window === undefined ? {} : { window }),
    ...(pressureTokens === undefined || window === undefined ? {} : { ratio: pressureTokens / window }),
  }
}

function parseModelSelection(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined
  const selection = isRecord(value.next) ? value.next : isRecord(value.lastUsed) ? value.lastUsed : null
  if (selection === null) return undefined
  const model = nonEmptyString(selection.model)
  const provider = nonEmptyString(selection.provider)
  if (model === undefined) return undefined
  return provider === undefined ? model : `${provider}/${model}`
}

function parseDuration(value: unknown): number | undefined {
  if (!isRecord(value)) return undefined
  const settled = nonNegativeNumber(value.settledMs)
  const active = isRecord(value.active) ? value.active : null
  const since = active === null ? undefined : finiteNumber(active.since)
  const through = active === null ? undefined : finiteNumber(active.through)
  const activeMs = since !== undefined && through !== undefined ? Math.max(0, through - since) : 0
  if (settled === undefined && activeMs === 0) return undefined
  return (settled ?? 0) + activeMs
}

function parseCatalog(value: unknown): CatalogEntry[] {
  if (!Array.isArray(value)) return []
  const entries: CatalogEntry[] = []
  for (const entry of value) {
    if (!isRecord(entry)) continue
    const id = nonEmptyString(entry.id)
    const createdAt = finiteNumber(entry.createdAt)
    if (id !== undefined && createdAt !== undefined) entries.push({ id, createdAt })
  }
  return entries
}

function parseTeamProjection(value: unknown): TeamProjection | undefined {
  if (!isRecord(value) || !Array.isArray(value.members) || !Array.isArray(value.tasks)) return undefined
  const members: TeamMemberProjection[] = []
  for (const entry of value.members) {
    if (!isRecord(entry)) continue
    const id = nonEmptyString(entry.id)
    const name = nonEmptyString(entry.name)
    const role = entry.role
    const phase = entry.phase
    if (id === undefined || name === undefined) continue
    if (role !== 'lead' && role !== 'teammate') continue
    if (phase !== 'provisioning' && phase !== 'active' && phase !== 'failed') continue
    members.push({ id, name, role, phase })
  }
  const tasks: TeamTaskProjection[] = []
  for (const entry of value.tasks) {
    if (!isRecord(entry)) continue
    const id = nonEmptyString(entry.id)
    const subject = nonEmptyString(entry.subject)
    const status = nonEmptyString(entry.status)
    if (id === undefined || subject === undefined || status === undefined || status === 'deleted') continue
    const revision = nonNegativeNumber(entry.revision)
    const ownerName = nonEmptyString(entry.ownerName)
    tasks.push({
      id,
      revision: revision ?? 0,
      subject,
      description: typeof entry.description === 'string' ? entry.description : '',
      status,
      ...(ownerName === undefined ? {} : { ownerName }),
      blockedBy: stringArray(entry.blockedBy),
      writeScopes: stringArray(entry.writeScopes),
      ready: entry.ready === true,
      warnings: stringArray(entry.writeScopeWarnings),
    })
  }
  const failure = nonEmptyString(value.failure)
  return { members, tasks, ...(failure === undefined ? {} : { failure }) }
}
function phaseOfTeamTask(status: string): FleetTaskPhase {
  if (status === 'pending') return 'pending'
  if (status === 'in_progress') return 'in_progress'
  return 'completed'
}

function buildAgents(
  list: FleetSessionList,
  family: SessionAgentFamily,
  details: ReadonlyMap<string, SessionFleetDetail>,
  team: TeamProjection | undefined,
): FleetAgent[] {
  const teamMembers = new Map<string, TeamMemberProjection>()
  for (const member of team?.members ?? []) teamMembers.set(member.id, member)
  const leadId = family.nodes.find(node => node.depth === 0)?.id
  const catalog = new Map<string, number>()
  for (const node of family.nodes) {
    for (const entry of parseCatalog(readProjection(list, node.id, 'subagentCatalog', details))) {
      catalog.set(entry.id, entry.createdAt)
    }
  }
  return family.nodes.map((node: SessionAgentNode) => {
    const detail = details.get(node.id)
    const teamMember = teamMembers.get(node.id)
    const role: FleetAgent['role'] = teamMember?.role === 'lead' || node.id === leadId
      ? 'lead'
      : teamMember?.role === 'teammate'
        ? 'teammate'
        : node.origin === 'subagent'
          ? 'subagent'
          : 'agent'
    const name = teamMember?.name ?? detail?.descriptor?.label ?? node.title
    const preset = nonEmptyString(readProjection(list, node.id, 'agentPreset', details)) ?? undefined
    const model = parseModelSelection(readProjection(list, node.id, 'modelSelection', details))
      ?? detail?.descriptor?.agentModel
    const tokenUsage = parseTokenUsage(readProjection(list, node.id, 'tokenUsage', details))
    const contextUsage = parseContextUsage(readProjection(list, node.id, 'contextPressure', details))
    const createdAt = catalog.get(node.id) ?? detail?.createdAt
    const detailLatest = Math.max(
      detail?.lastReply?.time ?? 0,
      ...(detail?.messages ?? []).map(message => message.time),
      ...(detail?.delegations ?? []).map(delegation => delegation.time),
    )
    const recordedDuration = parseDuration(readProjection(list, node.id, 'subagentTiming', details))
    const durationMs = node.depth === 0
      && (recordedDuration === undefined || recordedDuration === 0)
      && createdAt !== undefined
      ? Math.max(0, Math.max(node.updatedAt, detailLatest) - createdAt)
      : recordedDuration
    const steps = detail?.steps
    const costUsd = detail?.costUsd
    const usagePoints = detail?.usagePoints?.map(point => ({
      time: point.time,
      tokens: point.tokens,
      inputTokens: point.inputTokens,
      outputTokens: point.outputTokens,
      cacheReadTokens: point.cacheReadTokens,
      cacheWriteTokens: point.cacheWriteTokens,
    }))
    return {
      id: node.id,
      name,
      sessionTitle: node.title,
      ...(node.parentId === undefined ? {} : { parentId: node.parentId }),
      ...(node.origin === undefined ? {} : { origin: node.origin }),
      running: node.running,
      updatedAt: node.updatedAt,
      depth: node.depth,
      current: node.current,
      role,
      ...(teamMember === undefined ? {} : { teamPhase: teamMember.phase }),
      ...(model === undefined ? {} : { model }),
      ...(preset === undefined ? {} : { preset }),
      ...(createdAt === undefined ? {} : { createdAt }),
      ...(durationMs === undefined ? {} : { durationMs }),
      ...(steps === undefined ? {} : { steps }),
      ...(tokenUsage === undefined ? {} : { tokenUsage }),
      ...(usagePoints === undefined || usagePoints.length === 0 ? {} : { usagePoints }),
      ...(costUsd === undefined ? {} : { costUsd }),
      ...(contextUsage === undefined ? {} : { contextUsage }),
    }
  })
}

function buildTeamTasks(
  team: TeamProjection | undefined,
  agents: readonly FleetAgent[],
): FleetTask[] {
  if (team === undefined) return []
  const lead = agents.find(agent => agent.role === 'lead')
  const memberByName = new Map(agents.map(agent => [agent.name, agent]))
  return team.tasks.map((task) => {
    const owner = task.ownerName === 'lead' ? lead : task.ownerName === undefined ? undefined : memberByName.get(task.ownerName)
    return {
      id: task.id,
      kind: 'team',
      title: task.subject,
      description: task.description,
      phase: phaseOfTeamTask(task.status),
      rawStatus: task.status,
      ...(owner === undefined ? {} : { ownerId: owner.id }),
      ...(task.ownerName === undefined ? {} : { ownerName: task.ownerName }),
      blockedBy: task.blockedBy,
      writeScopes: task.writeScopes,
      ready: task.ready,
      warnings: task.warnings,
      revision: task.revision,
    }
  })
}

function buildAgentWorkItems(
  agents: readonly FleetAgent[],
  currentId: string,
  details: ReadonlyMap<string, SessionFleetDetail>,
): FleetTask[] {
  const workItems: FleetTask[] = []
  for (const agent of agents) {
    if (agent.id === currentId || agent.teamPhase !== undefined) continue
    const detail = details.get(agent.id)
    const phase: FleetTaskPhase = agent.running
      ? 'in_progress'
      : detail?.lastReply !== undefined || agent.durationMs !== undefined ? 'completed' : 'pending'
    const brief = detail?.initialPrompt ?? detail?.lastReply?.text ?? ''
    workItems.push({
      id: `agent:${agent.id}`,
      kind: 'agent',
      title: agent.name,
      description: brief,
      phase,
      rawStatus: agent.running ? 'running' : phase === 'completed' ? 'completed' : 'idle',
      ownerId: agent.id,
      ownerName: agent.name,
      blockedBy: [],
      writeScopes: [],
      ready: false,
      warnings: [],
    })
  }
  return workItems
}

function eventKindOfMessage(message: SessionFleetDetail['messages'][number]): FleetEventKind {
  return message.kind === 'settled' ? 'report' : 'message'
}
function buildEvents(
  details: ReadonlyMap<string, SessionFleetDetail>,
  agents: readonly FleetAgent[],
): FleetEvent[] {
  const names = new Map(agents.map(agent => [agent.id, agent.name]))
  const nameOf = (id: string | undefined): string | undefined => id === undefined ? undefined : names.get(id) ?? id
  const events: FleetEvent[] = []
  for (const [sessionId, detail] of details) {
    for (const message of detail.messages) {
      const kind = eventKindOfMessage(message)
      const from = message.from
      const to = message.to ?? sessionId
      const fromName = message.fromName ?? nameOf(from)
      const toName = nameOf(to)
      events.push({
        id: `${sessionId}:message:${message.seq}:${message.kind}`,
        kind,
        time: message.time,
        seq: message.seq,
        sessionId,
        ...(from === undefined ? {} : { from }),
        ...(fromName === undefined ? {} : { fromName }),
        ...(to === '' ? {} : { to }),
        ...(toName === undefined ? {} : { toName }),
        text: message.text,
        ...(message.summary === undefined ? {} : { summary: message.summary }),
        ...(message.report === undefined ? {} : { report: message.report }),
        ...(message.structured === undefined ? {} : { structured: message.structured }),
        ...(message.diagnostic === undefined ? {} : { diagnostic: message.diagnostic }),
      })
    }
    for (const delegation of detail.delegations ?? []) {
      const fromName = nameOf(sessionId)
      const toName = nameOf(delegation.to)
      events.push({
        id: `${sessionId}:delegation:${delegation.to}`,
        kind: 'delegation',
        time: delegation.time,
        seq: delegation.seq,
        sessionId,
        from: sessionId,
        ...(fromName === undefined ? {} : { fromName }),
        to: delegation.to,
        ...(toName === undefined ? {} : { toName }),
        mode: delegation.mode,
        text: delegation.label ?? '',
      })
    }
    for (const taskEvent of detail.taskEvents ?? []) {
      const from = taskEvent.ownerId ?? sessionId
      const fromName = nameOf(from)
      events.push({
        id: `${sessionId}:task:${taskEvent.seq}:${taskEvent.taskId}`,
        kind: 'task',
        time: taskEvent.time,
        seq: taskEvent.seq,
        sessionId,
        from,
        ...(fromName === undefined ? {} : { fromName }),
        taskId: taskEvent.taskId,
        taskStatus: taskEvent.status,
        text: taskEvent.subject,
      })
    }
  }
  return dedupeEvents(events)
}

function detailScore(event: FleetEvent): number {
  return (event.report === undefined ? 0 : 4)
    + (event.structured === undefined ? 0 : 3)
    + (event.summary === undefined ? 0 : 2)
    + (event.diagnostic === undefined ? 0 : 1)
    + (event.fromName === undefined ? 0 : 1)
}

function mergeEvent(left: FleetEvent, right: FleetEvent): FleetEvent {
  const primary = detailScore(right) > detailScore(left) ? right : left
  const secondary = primary === left ? right : left
  const fromName = primary.fromName ?? secondary.fromName
  const toName = primary.toName ?? secondary.toName
  return {
    ...secondary,
    ...primary,
    ...(fromName === undefined ? {} : { fromName }),
    ...(toName === undefined ? {} : { toName }),
  }
}

const KIND_ORDER: Readonly<Record<FleetEventKind, number>> = {
  message: 0,
  report: 1,
  delegation: 2,
  task: 3,
}

function dedupeEvents(events: readonly FleetEvent[]): FleetEvent[] {
  const byId = new Map<string, FleetEvent>()
  const messageKeys = new Map<string, string>()
  for (const event of events) {
    if (event.kind === 'message' && event.from !== undefined && event.to !== undefined) {
      const key = `${event.from}\u0000${event.to}\u0000${event.text}\u0000${Math.round(event.time / 1_000)}`
      const existingId = messageKeys.get(key)
      if (existingId !== undefined) {
        const existing = byId.get(existingId)
        if (existing !== undefined) byId.set(existingId, mergeEvent(existing, event))
        continue
      }
      messageKeys.set(key, event.id)
    }
    const existing = byId.get(event.id)
    byId.set(event.id, existing === undefined ? event : mergeEvent(existing, event))
  }
  return [...byId.values()].sort((left, right) => {
    if (left.time !== right.time) return left.time - right.time
    const kind = KIND_ORDER[left.kind] - KIND_ORDER[right.kind]
    return kind === 0 ? left.id.localeCompare(right.id) : kind
  })
}

/**
 * Build the fleet snapshot consumed by all collaboration cards.
 * @param input - Session list, Agent family, and log details.
 * @returns normalized Agents, tasks, events, and totals.
 */
export function buildFleetSnapshot(input: {
  readonly list: FleetSessionList
  readonly family: SessionAgentFamily
  readonly currentId: string
  readonly details: ReadonlyMap<string, SessionFleetDetail>
}): FleetSnapshot {
  const leadId = input.family.nodes.find(node => node.depth === 0)?.id ?? input.currentId
  const team = parseTeamProjection(readProjection(input.list, leadId, 'agentTeam', input.details))
  const agents = buildAgents(input.list, input.family, input.details, team)
  const teamTasks = buildTeamTasks(team, agents)
  const tasks = teamTasks.length > 0
    ? teamTasks
    : buildAgentWorkItems(agents, input.currentId, input.details)
  const events = buildEvents(input.details, agents)
  const tokenTotal = agents.reduce((sum, agent) => sum + (agent.tokenUsage?.total ?? 0), 0)
  const costTotal = agents.reduce((sum, agent) => sum + (agent.costUsd ?? 0), 0)
  return {
    currentId: input.currentId,
    agents,
    tasks,
    events,
    tokenTotal,
    costTotal,
    runningCount: agents.filter(agent => agent.running).length,
    ...(team?.failure === undefined ? {} : { teamFailure: team.failure }),
  }
}

function rowBounds(rows: readonly FleetTimelineRow[], events: readonly FleetEvent[]): FleetTimelineModel {
  if (rows.length === 0) return { rows: [], min: 0, max: 1 }
  const times = rows.flatMap(row => [row.start, row.end])
  for (const event of events) {
    if (Number.isFinite(event.time) && event.time > 0) times.push(event.time)
  }
  const min = Math.min(...times)
  const max = Math.max(...times)
  return { rows, min, max: max > min ? max : min + 60_000 }
}

/**
 * Build the Gantt rows for Agents.
 * @param snapshot - fleet snapshot.
 * @returns rows and shared time bounds.
 */
export function buildFleetTimeline(snapshot: FleetSnapshot): FleetTimelineModel {
  const rows: FleetTimelineRow[] = []
  for (const agent of snapshot.agents) {
    const related = snapshot.events.filter(event =>
      event.from === agent.id || event.to === agent.id || event.sessionId === agent.id)
    const eventTimes = related.map(event => event.time).filter(time => Number.isFinite(time) && time > 0)
    const firstEvent = eventTimes.length === 0 ? undefined : Math.min(...eventTimes)
    const lastEvent = eventTimes.length === 0 ? undefined : Math.max(...eventTimes)
    const start = agent.createdAt ?? firstEvent ?? agent.updatedAt
    const end = Math.max(agent.updatedAt, lastEvent ?? 0, start)
    if (!Number.isFinite(start) || !Number.isFinite(end) || (start <= 0 && end <= 0)) continue
    rows.push({
      id: `agent:${agent.id}`,
      label: agent.name,
      subtitle: agent.role,
      start,
      end: Math.max(start, end),
      running: agent.running,
      agentId: agent.id,
    })
  }
  return rowBounds(rows, snapshot.events)
}

/**
 * Build time buckets of incremental Token usage from each Agent's assistant
 * step records. The buckets use an adaptive minute-aligned width so a short
 * Session shows step-level bursts and a long Session still fits the chart.
 * @param snapshot - fleet snapshot with per-Agent usage points.
 * @returns bucketed totals, current/other Agent splits, and peak usage.
 */
export function buildFleetTokenTimeline(snapshot: FleetSnapshot): FleetTokenTimeline {
  const points = snapshot.agents.flatMap(agent =>
    (agent.usagePoints ?? [])
      .filter(point => Number.isFinite(point.time) && point.time > 0 && point.tokens > 0)
      .map(point => ({ ...point, agentId: agent.id })),
  )
  if (points.length === 0) {
    return {
      buckets: [],
      total: 0,
      currentTotal: 0,
      otherTotal: 0,
      peak: 0,
      min: 1,
      max: 2,
      sampleCount: 0,
    }
  }
  const min = Math.min(...points.map(point => point.time))
  const max = Math.max(...points.map(point => point.time))
  const span = Math.max(1, max - min)
  const bucketMs = Math.max(60_000, Math.ceil(span / 48 / 60_000) * 60_000)
  const bucketCount = Math.max(1, Math.min(96, Math.floor((max - min) / bucketMs) + 1))
  const buckets = Array.from({ length: bucketCount }, (_, index) => ({
    start: min + index * bucketMs,
    end: min + (index + 1) * bucketMs,
    total: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    byAgent: {} as Record<string, number>,
  }))
  let total = 0
  let currentTotal = 0
  for (const point of points) {
    const index = Math.min(bucketCount - 1, Math.max(0, Math.floor((point.time - min) / bucketMs)))
    const bucket = buckets[index]
    if (bucket === undefined) continue
    bucket.total += point.tokens
    bucket.inputTokens += point.inputTokens
    bucket.outputTokens += point.outputTokens
    bucket.cacheReadTokens += point.cacheReadTokens
    bucket.cacheWriteTokens += point.cacheWriteTokens
    bucket.byAgent[point.agentId] = (bucket.byAgent[point.agentId] ?? 0) + point.tokens
    total += point.tokens
    if (point.agentId === snapshot.currentId) currentTotal += point.tokens
  }
  const peak = Math.max(0, ...buckets.map(bucket => bucket.total))
  return {
    buckets,
    total,
    currentTotal,
    otherTotal: Math.max(0, total - currentTotal),
    peak,
    min,
    max: Math.max(max, min + bucketMs),
    sampleCount: points.length,
  }
}

/**
 * Resolve the lane that owns one collaboration event.
 * @param event - normalized collaboration event.
 * @param currentId - Session whose view is open.
 * @returns the owning Agent Session id.
 */
export function eventLaneId(event: FleetEvent, currentId: string): string {
  if (event.kind === 'delegation') return event.from ?? event.to ?? event.sessionId ?? currentId
  if (event.from !== undefined) return event.from
  if (event.sessionId !== undefined) return event.sessionId
  if (event.to !== undefined) return event.to
  return currentId
}
/**
 * Return the selected Agent, its ancestors, and all descendants.
 * @param agents - fleet Agents.
 * @param selectedId - hovered or pinned Agent id.
 * @returns the highlighted Agent ids; empty when nothing is selected.
 */
export function neighborhoodOf(agents: readonly FleetAgent[], selectedId: string | null): ReadonlySet<string> {
  if (selectedId === null) return new Set()
  const byId = new Map(agents.map(agent => [agent.id, agent]))
  const children = new Map<string, string[]>()
  for (const agent of agents) {
    if (agent.parentId === undefined) continue
    const current = children.get(agent.parentId)
    if (current === undefined) children.set(agent.parentId, [agent.id])
    else current.push(agent.id)
  }
  const lit = new Set<string>()
  let current = byId.get(selectedId)
  const seen = new Set<string>()
  while (current !== undefined && !seen.has(current.id)) {
    seen.add(current.id)
    lit.add(current.id)
    current = current.parentId === undefined ? undefined : byId.get(current.parentId)
  }
  const stack = [selectedId]
  while (stack.length > 0) {
    const id = stack.pop()
    if (id === undefined) continue
    for (const child of children.get(id) ?? []) {
      if (lit.has(child)) continue
      lit.add(child)
      stack.push(child)
    }
  }
  return lit
}

const GRAPH_CARD_WIDTH = 208
const GRAPH_CARD_MIN_WIDTH = 132
const GRAPH_CARD_HEIGHT = 112
const GRAPH_GAP_X = 14
const GRAPH_GAP_Y = 48
const GRAPH_PADDING = 14
const GRAPH_MIN_WIDTH = 520

/**
 * Layout the Agent family as a parent-to-child network.
 *
 * Each depth layer wraps into as many lines as the available width fits, so
 * the canvas never needs horizontal scrolling; taller content stays inside
 * the network scrollport.
 * @param agents - fleet Agents in breadth-first order.
 * @param runningOnly - keep running Agents and their ancestors only.
 * @param availableWidth - measured content width of the network scrollport.
 * @returns positioned cards and links.
 */
export function layoutAgentNetwork(
  agents: readonly FleetAgent[],
  runningOnly: boolean,
  availableWidth = GRAPH_MIN_WIDTH,
): FleetGraphLayout {
  const runningIds = new Set(agents.filter(agent => agent.running).map(agent => agent.id))
  const visible = new Set<string>()
  if (runningOnly) {
    const byId = new Map(agents.map(agent => [agent.id, agent]))
    for (const id of runningIds) {
      let current = byId.get(id)
      const seen = new Set<string>()
      while (current !== undefined && !seen.has(current.id)) {
        seen.add(current.id)
        visible.add(current.id)
        current = current.parentId === undefined ? undefined : byId.get(current.parentId)
      }
    }
  } else {
    for (const agent of agents) visible.add(agent.id)
  }
  const nodes = agents.filter(agent => visible.has(agent.id))
  const width = Math.max(GRAPH_CARD_MIN_WIDTH + GRAPH_PADDING * 2, Math.floor(availableWidth))
  const available = width - GRAPH_PADDING * 2
  if (nodes.length === 0) {
    return {
      width,
      height: GRAPH_CARD_HEIGHT + GRAPH_PADDING * 2,
      cardWidth: Math.max(GRAPH_CARD_MIN_WIDTH, Math.min(GRAPH_CARD_WIDTH, available)),
      nodes: [],
      points: new Map(),
      links: [],
    }
  }
  const nodeIds = new Set(nodes.map(agent => agent.id))
  const depths = new Map<string, number>()
  const byId = new Map(nodes.map(agent => [agent.id, agent]))
  const depthOf = (agent: FleetAgent, seen = new Set<string>()): number => {
    const cached = depths.get(agent.id)
    if (cached !== undefined) return cached
    if (agent.parentId === undefined || !nodeIds.has(agent.parentId) || seen.has(agent.id)) {
      depths.set(agent.id, 0)
      return 0
    }
    seen.add(agent.id)
    const parent = byId.get(agent.parentId)
    const depth = parent === undefined ? 0 : depthOf(parent, seen) + 1
    depths.set(agent.id, depth)
    return depth
  }
  const rows = new Map<number, FleetAgent[]>()
  for (const agent of nodes) {
    const depth = depthOf(agent)
    const row = rows.get(depth)
    if (row === undefined) rows.set(depth, [agent])
    else row.push(agent)
  }
  const widestLayer = Math.max(...[...rows.values()].map(row => row.length))
  const fitted = Math.floor((available - (widestLayer - 1) * GRAPH_GAP_X) / widestLayer)
  const cardWidth = Math.max(GRAPH_CARD_MIN_WIDTH, Math.min(GRAPH_CARD_WIDTH, fitted))
  const perRow = Math.max(1, Math.floor((available + GRAPH_GAP_X) / (cardWidth + GRAPH_GAP_X)))
  const points = new Map<string, FleetGraphPoint>()
  let cursorY = GRAPH_PADDING
  for (const depth of [...rows.keys()].sort((left, right) => left - right)) {
    const row = rows.get(depth) ?? []
    for (let start = 0; start < row.length; start += perRow) {
      const chunk = row.slice(start, start + perRow)
      const rowWidth = chunk.length * cardWidth + (chunk.length - 1) * GRAPH_GAP_X
      const startX = GRAPH_PADDING + Math.max(0, (width - GRAPH_PADDING * 2 - rowWidth) / 2)
      chunk.forEach((agent, index) => {
        points.set(agent.id, { id: agent.id, x: startX + index * (cardWidth + GRAPH_GAP_X), y: cursorY })
      })
      cursorY += GRAPH_CARD_HEIGHT + GRAPH_GAP_Y
    }
  }
  const height = cursorY - GRAPH_GAP_Y + GRAPH_PADDING
  const links: FleetGraphLink[] = []
  for (const agent of nodes) {
    if (agent.parentId === undefined) continue
    const from = points.get(agent.parentId)
    const to = points.get(agent.id)
    if (from === undefined || to === undefined) continue
    links.push({
      from: agent.parentId,
      to: agent.id,
      x1: from.x + cardWidth / 2,
      y1: from.y + GRAPH_CARD_HEIGHT,
      x2: to.x + cardWidth / 2,
      y2: to.y,
    })
  }
  return { width, height, cardWidth, nodes, points, links }
}

/**
 * Return the selected task, its blockers, and tasks that depend on it.
 * @param tasks - normalized task list.
 * @param selectedId - selected task id.
 * @returns the highlighted task ids; empty when nothing is selected.
 */
export function dependencyChainOf(tasks: readonly FleetTask[], selectedId: string | null): ReadonlySet<string> {
  if (selectedId === null) return new Set()
  const byId = new Map(tasks.map(task => [task.id, task]))
  const lit = new Set<string>()
  const queue = [selectedId]
  while (queue.length > 0) {
    const id = queue.pop()
    if (id === undefined || lit.has(id) || !byId.has(id)) continue
    lit.add(id)
    const task = byId.get(id)
    if (task === undefined) continue
    for (const blocker of task.blockedBy) if (!lit.has(blocker)) queue.push(blocker)
    for (const candidate of tasks) {
      if (candidate.blockedBy.includes(id) && !lit.has(candidate.id)) queue.push(candidate.id)
    }
  }
  return lit
}

/**
 * Count tasks by normalized phase.
 * @param tasks - normalized task list.
 * @returns counts for all, pending, in-progress, and completed phases.
 */
export function taskPhaseCounts(tasks: readonly FleetTask[]): Record<'all' | FleetTaskPhase, number> {
  const counts: Record<'all' | FleetTaskPhase, number> = {
    all: tasks.length,
    pending: 0,
    in_progress: 0,
    completed: 0,
  }
  for (const task of tasks) counts[task.phase] += 1
  return counts
}

/**
 * Format a token count with compact suffixes.
 * @param value - non-negative token count.
 * @returns compact numeric text.
 */
export function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0'
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)}B`
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`
  return String(Math.round(value))
}
