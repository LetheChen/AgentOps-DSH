/**
 * Read-only Session fleet projection for the Session collaboration view.
 *
 * The route folds the live-preferred Session logs into bounded Agent
 * collaboration facts: initial prompts, inter-Agent messages, settlement
 * reports, delegations, and shared task events. It never invents messages or
 * task state when the log does not contain them.
 *
 * @module @agentops/dsh-host/session-fleet
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import { SessionId } from '@deepseek-ai/dsh-session'

import {
  priceModelSelectionOf,
  priceTokenUsageOf,
  type ModelPricingService,
} from './model-pricing.ts'

const MESSAGES_MAX = 120
const MESSAGE_TEXT_MAX = 1_200
const PROMPT_TEXT_MAX = 1_600
const REPLY_TEXT_MAX = 400
const TASK_EVENTS_MAX = 120
const USAGE_POINTS_MAX = 256
const DELEGATIONS_MAX = 64
const BATCH_MAX = 32
const FLEET_PROJECTION_KEYS = [
  'tokenUsage',
  'contextPressure',
  'modelSelection',
  'agentPreset',
  'agentTeam',
  'subagentCatalog',
  'subagentTiming',
] as const

/** One durable inter-Agent message or runtime settlement notice. */
export interface SessionFleetMessage {
  readonly seq: number
  readonly time: number
  readonly kind: 'relay' | 'mailbox' | 'settled'
  readonly from?: string
  readonly fromName?: string
  readonly to?: string
  readonly text: string
  readonly summary?: string
  readonly report?: string
  readonly structured?: string
  readonly diagnostic?: string
  readonly clipped?: boolean
}

/** One durable delegation fact recorded by a parent Session. */
export interface SessionFleetDelegation {
  readonly seq: number
  readonly time: number
  readonly to: string
  readonly mode: 'one-shot' | 'continuable' | 'external' | 'unknown'
  readonly label?: string
}

/** One shared task snapshot recorded by an Agent Team. */
export interface SessionFleetTaskEvent {
  readonly seq: number
  readonly time: number
  readonly taskId: string
  readonly subject: string
  readonly status: string
  readonly ownerId?: string
}

/** One assistant step's token usage, used by the execution timeline. */
export interface SessionFleetUsagePoint {
  readonly seq: number
  readonly time: number
  readonly tokens: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
}

/** Durable descriptor of one subagent Session. */
export interface SessionFleetDescriptor {
  readonly mode: 'one-shot' | 'continuable'
  readonly label?: string
  readonly provider?: string
  readonly agentProvider?: string
  readonly agentModel?: string
  readonly agentReasoningEffort?: string
  readonly persona?: string
}

/** One roster member published by an Agent Team. */
export interface SessionFleetRosterMember {
  readonly name: string
  readonly description: string
  readonly provider?: string
  readonly context?: 'fresh' | 'fork'
}

/** Bounded collaboration facts folded from one Session log. */
export interface SessionFleetDetail {
  readonly descriptor?: SessionFleetDescriptor
  readonly projections?: Readonly<Record<string, unknown>>
  readonly createdAt?: number
  readonly steps?: number
  readonly costUsd?: number
  readonly initialPrompt?: string
  readonly lastReply?: { readonly time: number; readonly text: string }
  readonly roster?: readonly SessionFleetRosterMember[]
  readonly delegations?: readonly SessionFleetDelegation[]
  readonly messages: readonly SessionFleetMessage[]
  readonly messagesTotal?: number
  readonly taskEvents?: readonly SessionFleetTaskEvent[]
  readonly usagePoints?: readonly SessionFleetUsagePoint[]
  readonly truncated: boolean
}

/** Minimal Session observation lease consumed by the route. */
export interface SessionFleetObservation {
  readonly events: readonly unknown[]
  readonly inheritedEventCount?: number
  readonly projections?: { readonly values: object }
  [Symbol.dispose](): void
}

/** Minimal Session query surface consumed by the route. */
export interface SessionFleetQuery {
  observeSession(
    sessionId: SessionId,
    options?: { readonly signal?: AbortSignal; readonly projectionMode?: 'all' | 'none' },
  ): Promise<SessionFleetObservation>
}

/** Response returned by `POST /api/agentops/session-fleet`. */
export interface SessionFleetResponse {
  readonly details: Readonly<Record<string, SessionFleetDetail>>
  readonly missing: readonly string[]
}

interface FleetCaps {
  readonly messagesMax: number
  readonly messageTextMax: number
  readonly promptTextMax: number
  readonly replyTextMax: number
  readonly taskEventsMax: number
  readonly delegationsMax: number
}

const DEFAULT_CAPS: FleetCaps = {
  messagesMax: MESSAGES_MAX,
  messageTextMax: MESSAGE_TEXT_MAX,
  promptTextMax: PROMPT_TEXT_MAX,
  replyTextMax: REPLY_TEXT_MAX,
  taskEventsMax: TASK_EVENTS_MAX,
  delegationsMax: DELEGATIONS_MAX,
}

const REMINDER_PREFIX = /^\s*<system-reminder>[\s\S]*?<\/system-reminder>\s*/
const RELAY_PREFIX = /^Agent \S+ sent a message:\s*/
const MAILBOX_PREFIX = /^Team message \S+ from ([^:\n]{1,64}):\s*/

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

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function clip(text: string, max: number): { readonly text: string; readonly cut: boolean } {
  return text.length > max ? { text: `${text.slice(0, max)}…`, cut: true } : { text, cut: false }
}

function textOfContent(content: unknown): string {
  if (!Array.isArray(content)) return ''
  let out = ''
  for (const block of content) {
    const record = isRecord(block) ? block : null
    if (record?.type === 'text' && typeof record.text === 'string') out += record.text
  }
  return out
}

function descriptorOf(data: Record<string, unknown>): SessionFleetDescriptor | null {
  const mode = data.mode
  if (mode !== 'one-shot' && mode !== 'continuable') return null
  const descriptor: { -readonly [K in keyof SessionFleetDescriptor]: SessionFleetDescriptor[K] } = { mode }
  for (const key of ['label', 'provider', 'agentProvider', 'agentModel', 'agentReasoningEffort', 'persona'] as const) {
    const value = nonEmptyString(data[key])
    if (value !== undefined) descriptor[key] = value
  }
  return descriptor
}

function jsonSpan(text: string): number {
  const first = text[0]
  if (first !== '{' && first !== '[') return 0
  let depth = 0
  let quoted = false
  let escaped = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quoted) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') quoted = false
      continue
    }
    if (char === '"') quoted = true
    else if (char === '{' || char === '[') depth += 1
    else if (char === '}' || char === ']') {
      depth -= 1
      if (depth === 0) return index + 1
    }
  }
  return text.length
}

interface SettledFields {
  readonly summary: string
  readonly report?: string
  readonly structured?: string
  readonly diagnostic?: string
  readonly clipped: boolean
}

function settledFields(summary: string, text: string, max: number): SettledFields {
  let clipped = false
  const put = (value: string): string | undefined => {
    const trimmed = value.trim()
    if (trimmed === '') return undefined
    const cut = clip(trimmed, max)
    if (cut.cut) clipped = true
    return cut.text
  }
  const rest = text.slice(summary.length).trim()
  const structuredAt = rest.indexOf('Structured result: ')
  let before = structuredAt >= 0 ? rest.slice(0, structuredAt).trim() : rest
  if (before.startsWith('It cannot receive follow-up messages.')) {
    before = before.slice('It cannot receive follow-up messages.'.length).trim()
  }
  if (before === 'It left no closing message.' || before === 'It sent you a message just before finishing, so its closing message is omitted.') {
    before = ''
  } else if (before.startsWith('Its closing message:')) {
    before = before.slice('Its closing message:'.length).trim()
  }
  let structured: string | undefined
  let diagnostic: string | undefined
  if (structuredAt >= 0) {
    const raw = rest.slice(structuredAt + 'Structured result: '.length).trim()
    const end = jsonSpan(raw)
    structured = put(end > 0 ? raw.slice(0, end) : raw)
    if (end > 0) diagnostic = put(raw.slice(end))
  }
  const summaryCut = clip(summary, max)
  if (summaryCut.cut) clipped = true
  const report = put(before)
  return {
    summary: summaryCut.text,
    ...(report === undefined ? {} : { report }),
    ...(structured === undefined ? {} : { structured }),
    ...(diagnostic === undefined ? {} : { diagnostic }),
    clipped,
  }
}

function messageOf(
  seq: number,
  time: number,
  data: Record<string, unknown>,
  max: number,
  recipient: string | undefined,
): SessionFleetMessage | null {
  const source = isRecord(data.source) ? data.source : null
  const kind = source?.kind
  let message: SessionFleetMessage | null = null
  if (kind === 'agent-message' || kind === 'team-message') {
    const raw = textOfContent(data.content)
    const prefix = kind === 'team-message' ? MAILBOX_PREFIX : RELAY_PREFIX
    const framed = prefix.exec(raw)
    const text = raw.replace(prefix, '')
    if (text.trim() === '') return null
    message = {
      seq,
      time,
      kind: kind === 'agent-message' ? 'relay' : 'mailbox',
      text,
      ...(recipient === undefined ? {} : { to: recipient }),
    }
    const from = kind === 'agent-message' ? source?.senderSessionId : source?.senderId
    if (typeof from === 'string' && from !== '') message = { ...message, from }
    const fromName = typeof source?.senderName === 'string' && source.senderName !== '' ? source.senderName : framed?.[1]
    if (fromName !== undefined && fromName !== '') message = { ...message, fromName }
  } else if (kind === 'subagent-settled') {
    const summary = typeof source?.summary === 'string' ? source.summary.trim() : ''
    const content = textOfContent(data.content).trim()
    const text = summary !== '' && !content.startsWith(summary) ? summary : content !== '' ? content : summary
    if (text.trim() === '') return null
    message = {
      seq,
      time,
      kind: 'settled',
      text,
      ...(recipient === undefined ? {} : { to: recipient }),
    }
    const from = source?.senderSessionId
    if (typeof from === 'string' && from !== '') message = { ...message, from }
    if (summary !== '') {
      const fields = settledFields(summary, text, max)
      message = {
        ...message,
        summary: fields.summary,
        ...(fields.clipped ? { clipped: true } : {}),
        ...(fields.report === undefined ? {} : { report: fields.report }),
        ...(fields.structured === undefined ? {} : { structured: fields.structured }),
        ...(fields.diagnostic === undefined ? {} : { diagnostic: fields.diagnostic }),
      }
    }
  }
  if (message === null) return null
  const cut = clip(message.text, max)
  return cut.cut ? { ...message, text: cut.text, clipped: true } : { ...message, text: cut.text }
}

function delegationOf(seq: number, data: Record<string, unknown>): SessionFleetDelegation | null {
  const childId = nonEmptyString(data.childId)
  const childCreatedAt = finiteNumber(data.childCreatedAt)
  if (childId === undefined || childCreatedAt === undefined) return null
  const mode = data.mode
  if (mode !== 'one-shot' && mode !== 'continuable' && mode !== 'external' && mode !== 'unknown') return null
  const label = nonEmptyString(data.label)
  return {
    seq,
    time: childCreatedAt,
    to: childId,
    mode,
    ...(label === undefined ? {} : { label }),
  }
}

function teamMemberOf(data: Record<string, unknown>, time: number, seq: number): SessionFleetDelegation | null {
  const member = isRecord(data.member) ? data.member : null
  if (member === null || member.phase !== 'active') return null
  const id = nonEmptyString(member.id)
  if (id === undefined || id === data.teamId) return null
  const label = nonEmptyString(member.description)
  return {
    seq,
    time,
    to: id,
    mode: 'continuable',
    ...(label === undefined ? {} : { label }),
  }
}

function rosterMemberOf(data: Record<string, unknown>): SessionFleetRosterMember | null {
  const member = isRecord(data.member) ? data.member : null
  if (member === null) return null
  const name = nonEmptyString(member.name)
  if (name === undefined) return null
  const out: { -readonly [K in keyof SessionFleetRosterMember]: SessionFleetRosterMember[K] } = {
    name,
    description: typeof member.description === 'string' ? member.description : '',
  }
  const provider = nonEmptyString(member.provider)
  if (provider !== undefined) out.provider = provider
  if (member.context === 'fresh' || member.context === 'fork') out.context = member.context
  return out
}

function taskEventOf(seq: number, time: number, data: Record<string, unknown>): SessionFleetTaskEvent | null {
  const task = isRecord(data.task) ? data.task : null
  if (task === null) return null
  const taskId = nonEmptyString(task.id)
  const subject = nonEmptyString(task.subject)
  const status = nonEmptyString(task.status)
  if (taskId === undefined || subject === undefined || status === undefined) return null
  const ownerId = nonEmptyString(task.ownerId)
  return {
    seq,
    time,
    taskId,
    subject,
    status,
    ...(ownerId === undefined ? {} : { ownerId }),
  }
}

function queuedMessageOf(seq: number, time: number, data: Record<string, unknown>, max: number): SessionFleetMessage | null {
  const message = isRecord(data.message) ? data.message : null
  if (message === null) return null
  const text = textOfContent(message.content).trim()
  if (text === '') return null
  const cut = clip(text, max)
  const from = nonEmptyString(message.senderId)
  const fromName = nonEmptyString(message.senderName)
  const to = nonEmptyString(message.targetId)
  return {
    seq,
    time,
    kind: 'mailbox',
    text: cut.text,
    ...(from === undefined ? {} : { from }),
    ...(fromName === undefined ? {} : { fromName }),
    ...(to === undefined ? {} : { to }),
    ...(cut.cut ? { clipped: true } : {}),
  }
}

class FleetFold {
  private descriptor: SessionFleetDescriptor | undefined
  private initialPrompt: string | undefined
  private lastReply: { time: number; text: string } | undefined
  private readonly messages: SessionFleetMessage[] = []
  private readonly delegations = new Map<string, SessionFleetDelegation>()
  private readonly roster = new Map<string, SessionFleetRosterMember>()
  private readonly taskEvents: SessionFleetTaskEvent[] = []
  private readonly usagePoints: SessionFleetUsagePoint[] = []
  private totalMessages = 0
  private createdAt: number | undefined
  private firstEventTime: number | undefined
  private steps = 0
  private truncated = false

  constructor(private readonly caps: FleetCaps, private readonly sessionId?: string) {}

  apply(events: readonly unknown[], inheritedEventCount: number): void {
    for (const entry of events) {
      const event = isRecord(entry) ? entry : null
      if (event === null) continue
      const type = event.type
      if (typeof type !== 'string') continue
      const eventTime = finiteNumber(event.time)
      if (eventTime !== undefined && this.firstEventTime === undefined) this.firstEventTime = eventTime
      const seq = finiteNumber(event.seq) ?? 0
      if (seq < inheritedEventCount) continue
      if (type === 'session') {
        const createdAt = finiteNumber(event.createdAt)
        if (createdAt !== undefined && this.createdAt === undefined) this.createdAt = createdAt
        continue
      }
      const time = finiteNumber(event.time) ?? 0
      const data = isRecord(event.data) ? event.data : null
      if (data === null) continue
      this.applyEvent(type, seq, time, data)
    }
  }

  private applyEvent(type: string, seq: number, time: number, data: Record<string, unknown>): void {
    if (type === 'step/start') {
      this.steps += 1
      return
    }
    if (type === 'subagent/catalog') {
      const delegation = delegationOf(seq, data)
      if (delegation !== null) this.setDelegation(delegation)
      return
    }
    if (type === 'subagent/descriptor') {
      const descriptor = descriptorOf(data)
      if (descriptor !== null) this.descriptor = descriptor
      return
    }
    if (type === 'team/member') {
      const delegation = teamMemberOf(data, time, seq)
      if (delegation !== null) this.setDelegation(delegation)
      const member = rosterMemberOf(data)
      if (member !== null) this.roster.set(member.name, member)
      return
    }
    if (type === 'team/task') {
      const taskEvent = taskEventOf(seq, time, data)
      if (taskEvent !== null) this.pushTaskEvent(taskEvent)
      return
    }
    if (type === 'team/message/queued') {
      const message = queuedMessageOf(seq, time, data, this.caps.messageTextMax)
      if (message !== null) this.pushMessage(message)
      return
    }
    if (type === 'assistant/message') {
      this.replyOf(time, data)
      this.usageOf(seq, time, data)
      return
    }
    if (type !== 'user/message') return
    const message = messageOf(seq, time, data, this.caps.messageTextMax, this.sessionId)
    if (message !== null) {
      this.pushMessage(message)
      return
    }
    const source = isRecord(data.source) ? data.source : null
    if (this.initialPrompt !== undefined || (source !== null && source.kind !== 'user')) return
    const text = textOfContent(data.content).replace(REMINDER_PREFIX, '')
    if (text.trim() === '') return
    const cut = clip(text, this.caps.promptTextMax)
    this.initialPrompt = cut.text
    if (cut.cut) this.truncated = true
  }

  private setDelegation(delegation: SessionFleetDelegation): void {
    if (this.delegations.has(delegation.to)) return
    if (this.delegations.size >= this.caps.delegationsMax) {
      this.truncated = true
      return
    }
    this.delegations.set(delegation.to, delegation)
  }

  private usageOf(seq: number, time: number, data: Record<string, unknown>): void {
    const usage = isRecord(data.usage) ? data.usage : null
    if (usage === null) return
    const inputTokens = nonNegativeNumber(usage.inputTokens) ?? 0
    const outputTokens = nonNegativeNumber(usage.outputTokens) ?? 0
    const cacheReadTokens = nonNegativeNumber(usage.cacheReadTokens) ?? 0
    const cacheWriteTokens = nonNegativeNumber(usage.cacheWriteTokens) ?? 0
    const tokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens
    if (tokens <= 0) return
    this.usagePoints.push({
      seq,
      time,
      tokens,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
    })
    if (this.usagePoints.length > USAGE_POINTS_MAX) {
      this.usagePoints.shift()
      this.truncated = true
    }
  }

  private replyOf(time: number, data: Record<string, unknown>): void {
    const message = isRecord(data.message) ? data.message : null
    const text = textOfContent(message?.content)
    if (text.trim() === '') return
    const cut = clip(text, this.caps.replyTextMax)
    this.lastReply = { time, text: cut.text }
    if (cut.cut) this.truncated = true
  }

  private pushMessage(message: SessionFleetMessage): void {
    this.totalMessages += 1
    this.messages.push(message)
    if (this.messages.length > this.caps.messagesMax) {
      this.messages.shift()
      this.truncated = true
    }
    if (message.clipped === true) this.truncated = true
  }

  private pushTaskEvent(event: SessionFleetTaskEvent): void {
    this.taskEvents.push(event)
    if (this.taskEvents.length > this.caps.taskEventsMax) {
      this.taskEvents.shift()
      this.truncated = true
    }
  }

  serve(): SessionFleetDetail {
    const messages = this.messages.slice().sort((left, right) => left.seq - right.seq)
    const delegations = [...this.delegations.values()].sort((left, right) => left.seq - right.seq)
    const taskEvents = this.taskEvents.slice().sort((left, right) => left.seq - right.seq)
    const createdAt = this.createdAt ?? this.firstEventTime
    return {
      ...(this.descriptor === undefined ? {} : { descriptor: this.descriptor }),
      ...(createdAt === undefined ? {} : { createdAt }),
      ...(this.steps === 0 ? {} : { steps: this.steps }),
      ...(this.initialPrompt === undefined ? {} : { initialPrompt: this.initialPrompt }),
      ...(this.lastReply === undefined ? {} : { lastReply: this.lastReply }),
      ...(this.roster.size === 0 ? {} : { roster: [...this.roster.values()] }),
      ...(delegations.length === 0 ? {} : { delegations }),
      messages,
      ...(this.totalMessages > messages.length ? { messagesTotal: this.totalMessages } : {}),
      ...(taskEvents.length === 0 ? {} : { taskEvents }),
      ...(this.usagePoints.length === 0 ? {} : { usagePoints: this.usagePoints.slice().sort((left, right) => left.seq - right.seq) }),
      truncated: this.truncated,
    }
  }
}

/**
 * Fold raw Session events into the bounded collaboration facts shown by the
 * Session fleet view.
 * @param events - raw events from one live or persisted Session log.
 * @param inheritedEventCount - fork-inherited prefix length to ignore.
 * @param sessionId - recipient Session identity attached to inbound messages.
 * @returns the bounded fleet detail for one Session.
 */
export function foldSessionFleet(
  events: readonly unknown[],
  inheritedEventCount = 0,
  sessionId?: string,
): SessionFleetDetail {
  const fold = new FleetFold(DEFAULT_CAPS, sessionId)
  fold.apply(events, Math.max(0, inheritedEventCount))
  return fold.serve()
}

/**
 * Select the Session projections consumed by the fleet cards.
 * @param values - projection values from one Session observation.
 * @returns the selected projection values, or undefined when none are present.
 */
export function selectSessionFleetProjections(values: object | undefined): Readonly<Record<string, unknown>> | undefined {
  if (values === undefined) return undefined
  const record = values as Record<string, unknown>
  const selected: Record<string, unknown> = {}
  for (const key of FLEET_PROJECTION_KEYS) {
    if (Object.prototype.hasOwnProperty.call(record, key)) selected[key] = record[key]
  }
  return Object.keys(selected).length === 0 ? undefined : selected
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

function requestIds(value: unknown): string[] | null {
  const record = isRecord(value) ? value : null
  const raw = record?.sessionIds
  if (!Array.isArray(raw)) return null
  const ids: string[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    if (typeof entry !== 'string' || entry === '' || seen.has(entry)) continue
    seen.add(entry)
    ids.push(entry)
    if (ids.length >= BATCH_MAX) break
  }
  return ids
}

/**
 * Register the read-only Session fleet detail route.
 * @param ctx - context carrying the connection route registry.
 * @param query - Session query service used to observe live-preferred logs.
 * @param pricing - optional models.dev cost estimator for Session usage.
 */
export function registerSessionFleetRoute(
  ctx: Context,
  query: SessionFleetQuery,
  pricing?: ModelPricingService,
): void {
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/agentops/session-fleet',
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request: Request): Promise<Response> => {
      let body: unknown
      try {
        body = await request.json()
      } catch (_malformed) {
        return json({ error: 'invalid_request' }, 400)
      }
      const ids = requestIds(body)
      if (ids === null) return json({ error: 'invalid_request' }, 400)
      const details: Record<string, SessionFleetDetail> = {}
      const missing: string[] = []
      for (const id of ids) {
        try {
          const observation = await query.observeSession(SessionId(id), {
            projectionMode: 'all',
            signal: request.signal,
          })
          try {
            const inherited = finiteNumber(observation.inheritedEventCount) ?? 0
            const projections = selectSessionFleetProjections(observation.projections?.values)
            const detail = foldSessionFleet(observation.events, inherited, id)
            const costUsd = pricing?.estimateUsd(
              priceTokenUsageOf(projections?.tokenUsage),
              priceModelSelectionOf(projections?.modelSelection),
            )
            const withProjections = projections === undefined ? detail : { ...detail, projections }
            details[id] = costUsd === undefined ? withProjections : { ...withProjections, costUsd }
          } finally {
            observation[Symbol.dispose]()
          }
        } catch (_unavailable) {
          // Missing or unreadable Sessions stay absent; the client renders the
          // remaining family without inventing a log record.
          missing.push(id)
        }
      }
      return json({ details, missing })
    },
  }), 'agentops-system: POST /api/agentops/session-fleet')
}
