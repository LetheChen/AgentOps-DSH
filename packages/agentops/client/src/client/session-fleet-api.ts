/**
 * Browser client for the Session fleet detail endpoint.
 *
 * The endpoint returns bounded log-derived collaboration facts for a family of
 * Sessions. This module validates every field before the collaboration view
 * consumes it and retains HTTP status codes for localized recovery copy.
 *
 * @module @agentops/dsh-client/session-fleet-api
 */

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

/** Validated response for one requested Session family. */
export interface SessionFleetResult {
  readonly details: ReadonlyMap<string, SessionFleetDetail>
  readonly missing: readonly string[]
}

/** Optional transport controls for {@link loadSessionFleet}. */
export interface LoadSessionFleetOptions {
  readonly signal?: AbortSignal
  readonly fetchImpl?: typeof fetch
}

/** A non-success HTTP response from the Session fleet endpoint. */
export class SessionFleetRequestError extends Error {
  /** HTTP status returned by the endpoint. */
  readonly status: number

  /**
   * Create a status-only endpoint failure without copying untrusted response text.
   * @param status - HTTP response status.
   */
  constructor(status: number) {
    super(`session fleet request failed with HTTP ${status}`)
    this.name = 'SessionFleetRequestError'
    this.status = status
  }
}

/** A success response whose JSON did not match the fleet payload contract. */
export class SessionFleetResponseError extends Error {
  /** HTTP status paired with the invalid body. */
  readonly status: number

  /**
   * Create an invalid-response failure.
   * @param status - HTTP response status.
   * @param cause - optional JSON parsing failure.
   */
  constructor(status: number, cause?: unknown) {
    super('invalid session fleet response', cause === undefined ? undefined : { cause })
    this.name = 'SessionFleetResponseError'
    this.status = status
  }
}

const RESPONSE_FAILURE = 'invalid session fleet response'
const MESSAGE_KINDS: ReadonlySet<string> = new Set(['relay', 'mailbox', 'settled'])
const DELEGATION_MODES: ReadonlySet<string> = new Set(['one-shot', 'continuable', 'external', 'unknown'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value !== ''
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new Error(RESPONSE_FAILURE)
  return value
}

function optionalBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw new Error(RESPONSE_FAILURE)
  return value
}

function parseMessage(value: unknown): SessionFleetMessage {
  if (
    !isRecord(value)
    || !isFiniteNumber(value.seq)
    || !isFiniteNumber(value.time)
    || typeof value.kind !== 'string'
    || !MESSAGE_KINDS.has(value.kind)
    || typeof value.text !== 'string'
  ) {
    throw new Error(RESPONSE_FAILURE)
  }
  const from = optionalString(value, 'from')
  const fromName = optionalString(value, 'fromName')
  const to = optionalString(value, 'to')
  const summary = optionalString(value, 'summary')
  const report = optionalString(value, 'report')
  const structured = optionalString(value, 'structured')
  const diagnostic = optionalString(value, 'diagnostic')
  const clipped = optionalBoolean(value, 'clipped')
  return {
    seq: value.seq,
    time: value.time,
    kind: value.kind as SessionFleetMessage['kind'],
    text: value.text,
    ...(from === undefined ? {} : { from }),
    ...(fromName === undefined ? {} : { fromName }),
    ...(to === undefined ? {} : { to }),
    ...(summary === undefined ? {} : { summary }),
    ...(report === undefined ? {} : { report }),
    ...(structured === undefined ? {} : { structured }),
    ...(diagnostic === undefined ? {} : { diagnostic }),
    ...(clipped === undefined ? {} : { clipped }),
  }
}

function parseDelegation(value: unknown): SessionFleetDelegation {
  if (
    !isRecord(value)
    || !isFiniteNumber(value.seq)
    || !isFiniteNumber(value.time)
    || !isNonEmptyString(value.to)
    || typeof value.mode !== 'string'
    || !DELEGATION_MODES.has(value.mode)
  ) {
    throw new Error(RESPONSE_FAILURE)
  }
  const label = optionalString(value, 'label')
  return {
    seq: value.seq,
    time: value.time,
    to: value.to,
    mode: value.mode as SessionFleetDelegation['mode'],
    ...(label === undefined ? {} : { label }),
  }
}

function parseTaskEvent(value: unknown): SessionFleetTaskEvent {
  if (
    !isRecord(value)
    || !isFiniteNumber(value.seq)
    || !isFiniteNumber(value.time)
    || !isNonEmptyString(value.taskId)
    || !isNonEmptyString(value.subject)
    || !isNonEmptyString(value.status)
  ) {
    throw new Error(RESPONSE_FAILURE)
  }
  const ownerId = optionalString(value, 'ownerId')
  return {
    seq: value.seq,
    time: value.time,
    taskId: value.taskId,
    subject: value.subject,
    status: value.status,
    ...(ownerId === undefined ? {} : { ownerId }),
  }
}

function parseDescriptor(value: unknown): SessionFleetDescriptor {
  if (!isRecord(value) || (value.mode !== 'one-shot' && value.mode !== 'continuable')) {
    throw new Error(RESPONSE_FAILURE)
  }
  const label = optionalString(value, 'label')
  const provider = optionalString(value, 'provider')
  const agentProvider = optionalString(value, 'agentProvider')
  const agentModel = optionalString(value, 'agentModel')
  const agentReasoningEffort = optionalString(value, 'agentReasoningEffort')
  const persona = optionalString(value, 'persona')
  return {
    mode: value.mode,
    ...(label === undefined ? {} : { label }),
    ...(provider === undefined ? {} : { provider }),
    ...(agentProvider === undefined ? {} : { agentProvider }),
    ...(agentModel === undefined ? {} : { agentModel }),
    ...(agentReasoningEffort === undefined ? {} : { agentReasoningEffort }),
    ...(persona === undefined ? {} : { persona }),
  }
}

function parseRosterMember(value: unknown): SessionFleetRosterMember {
  if (
    !isRecord(value)
    || !isNonEmptyString(value.name)
    || typeof value.description !== 'string'
  ) {
    throw new Error(RESPONSE_FAILURE)
  }
  const provider = optionalString(value, 'provider')
  const context = value.context
  if (context !== undefined && context !== 'fresh' && context !== 'fork') throw new Error(RESPONSE_FAILURE)
  return {
    name: value.name,
    description: value.description,
    ...(provider === undefined ? {} : { provider }),
    ...(context === undefined ? {} : { context }),
  }
}

function parseUsagePoint(value: unknown): SessionFleetUsagePoint {
  if (
    !isRecord(value)
    || !isFiniteNumber(value.seq)
    || !isFiniteNumber(value.time)
    || !isFiniteNumber(value.tokens)
    || !isFiniteNumber(value.inputTokens)
    || !isFiniteNumber(value.outputTokens)
    || !isFiniteNumber(value.cacheReadTokens)
    || !isFiniteNumber(value.cacheWriteTokens)
    || value.tokens < 0
    || value.time < 0
  ) {
    throw new Error(RESPONSE_FAILURE)
  }
  return {
    seq: value.seq,
    time: value.time,
    tokens: value.tokens,
    inputTokens: value.inputTokens,
    outputTokens: value.outputTokens,
    cacheReadTokens: value.cacheReadTokens,
    cacheWriteTokens: value.cacheWriteTokens,
  }
}

function parseDetail(value: unknown): SessionFleetDetail {
  if (!isRecord(value) || !Array.isArray(value.messages) || typeof value.truncated !== 'boolean') {
    throw new Error(RESPONSE_FAILURE)
  }
  const messages = value.messages.map(parseMessage)
  const descriptor = value.descriptor === undefined ? undefined : parseDescriptor(value.descriptor)
  const projections = value.projections === undefined
    ? undefined
    : isRecord(value.projections) ? value.projections : null
  if (projections === null) throw new Error(RESPONSE_FAILURE)
  const createdAt = value.createdAt
  if (createdAt !== undefined && (!isFiniteNumber(createdAt) || createdAt < 0)) throw new Error(RESPONSE_FAILURE)
  const steps = value.steps
  if (steps !== undefined && (!isFiniteNumber(steps) || steps < 0)) throw new Error(RESPONSE_FAILURE)
  const costUsd = value.costUsd
  if (costUsd !== undefined && (!isFiniteNumber(costUsd) || costUsd < 0)) throw new Error(RESPONSE_FAILURE)
  const initialPrompt = optionalString(value, 'initialPrompt')
  const messagesTotal = value.messagesTotal
  if (messagesTotal !== undefined && (!isFiniteNumber(messagesTotal) || messagesTotal < messages.length)) {
    throw new Error(RESPONSE_FAILURE)
  }
  let lastReply: SessionFleetDetail['lastReply']
  if (value.lastReply !== undefined) {
    if (
      !isRecord(value.lastReply)
      || !isFiniteNumber(value.lastReply.time)
      || typeof value.lastReply.text !== 'string'
    ) {
      throw new Error(RESPONSE_FAILURE)
    }
    lastReply = { time: value.lastReply.time, text: value.lastReply.text }
  }
  const roster = value.roster === undefined ? undefined : Array.isArray(value.roster) ? value.roster.map(parseRosterMember) : null
  if (roster === null) throw new Error(RESPONSE_FAILURE)
  const delegations = value.delegations === undefined
    ? undefined
    : Array.isArray(value.delegations) ? value.delegations.map(parseDelegation) : null
  if (delegations === null) throw new Error(RESPONSE_FAILURE)
  const taskEvents = value.taskEvents === undefined
    ? undefined
    : Array.isArray(value.taskEvents) ? value.taskEvents.map(parseTaskEvent) : null
  if (taskEvents === null) throw new Error(RESPONSE_FAILURE)
  const usagePoints = value.usagePoints === undefined
    ? undefined
    : Array.isArray(value.usagePoints) ? value.usagePoints.map(parseUsagePoint) : null
  if (usagePoints === null) throw new Error(RESPONSE_FAILURE)
  return {
    messages,
    truncated: value.truncated,
    ...(descriptor === undefined ? {} : { descriptor }),
    ...(projections === undefined ? {} : { projections }),
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(steps === undefined ? {} : { steps }),
    ...(costUsd === undefined ? {} : { costUsd }),
    ...(initialPrompt === undefined ? {} : { initialPrompt }),
    ...(lastReply === undefined ? {} : { lastReply }),
    ...(roster === undefined ? {} : { roster }),
    ...(delegations === undefined ? {} : { delegations }),
    ...(messagesTotal === undefined ? {} : { messagesTotal }),
    ...(taskEvents === undefined ? {} : { taskEvents }),
    ...(usagePoints === undefined ? {} : { usagePoints }),
  }
}

/**
 * Validate one Session fleet response body.
 * @param value - decoded JSON body.
 * @returns the validated detail map and missing Session ids.
 */
export function parseSessionFleetResponse(value: unknown): SessionFleetResult {
  if (!isRecord(value) || !isRecord(value.details) || !Array.isArray(value.missing)) {
    throw new Error(RESPONSE_FAILURE)
  }
  const details = new Map<string, SessionFleetDetail>()
  for (const [id, detail] of Object.entries(value.details)) {
    if (id === '') throw new Error(RESPONSE_FAILURE)
    details.set(id, parseDetail(detail))
  }
  if (!value.missing.every(isNonEmptyString)) throw new Error(RESPONSE_FAILURE)
  return { details, missing: value.missing }
}

/**
 * Load bounded collaboration details for one Session family.
 * @param sessionIds - Session identities to observe.
 * @param options - optional cancellation and fetch implementation.
 * @returns the validated detail map and missing Session ids.
 */
export async function loadSessionFleet(
  sessionIds: readonly string[],
  options: LoadSessionFleetOptions = {},
): Promise<SessionFleetResult> {
  if (sessionIds.length === 0) return { details: new Map(), missing: [] }
  const fetchImpl = options.fetchImpl ?? fetch
  const response = await fetchImpl('/api/agentops/session-fleet', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionIds }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  })
  if (!response.ok) throw new SessionFleetRequestError(response.status)
  let body: unknown
  try {
    body = await response.json()
  } catch (reason) {
    throw new SessionFleetResponseError(response.status, reason)
  }
  try {
    return parseSessionFleetResponse(body)
  } catch (reason) {
    throw new SessionFleetResponseError(response.status, reason)
  }
}
