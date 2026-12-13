/** Deterministic extraction of Skill actions from one persisted child Session. @module @agentops/dsh-evaluation/skill-evidence */

import { createHash } from 'node:crypto'

import type { SessionEvent } from '@deepseek-ai/dsh-session'

import { DEPENDENCY_FAILURE_PATTERN } from './dependency-failure.ts'
import type { SkillSessionSnapshot } from './relay.ts'
import type {
  AgentInvocationRecord,
  EvaluationStandardDefinition,
  SkillActionMappingRule,
  SkillInvocationAction,
  SkillInvocationEvidence,
} from './types.ts'

interface ToolCall {
  readonly callId: string
  readonly name: string
  readonly arguments: string
  readonly time: number
  readonly turn: number
  readonly step: number
}

interface ToolResult {
  readonly callId: string
  readonly time: number
  readonly turn: number
  readonly step: number
  readonly text: string
  readonly isError: boolean
  readonly error?: string
}

interface ObservedTool {
  readonly call: ToolCall
  readonly result?: ToolResult
}


/**
 * Pair tool calls with results and map only declared actions.
 * @param invocation - immutable invocation identity.
 * @param snapshot - persisted child Session header and raw events.
 * @param standard - standard whose policy owns the mapping.
 * @returns normalized evidence with unresolved tools kept explicit.
 */
export function readSkillInvocationEvidence(
  invocation: AgentInvocationRecord,
  snapshot: SkillSessionSnapshot,
  standard: EvaluationStandardDefinition,
): SkillInvocationEvidence {
  const calls = new Map<string, ToolCall>()
  const results = new Map<string, ToolResult>()
  for (const event of snapshot.events) {
    if (event.type === 'tool/call') {
      const call = parseToolCall(event)
      if (call !== undefined) calls.set(call.callId, call)
    } else if (event.type === 'tool/result') {
      const result = parseToolResult(event)
      if (result !== undefined) results.set(result.callId, result)
    }
  }

  const observed: ObservedTool[] = [...calls.values()]
    .sort((left, right) => left.time - right.time || left.callId.localeCompare(right.callId))
    .map((call): ObservedTool => {
      const result = results.get(call.callId)
      return { call, ...(result === undefined ? {} : { result }) }
    })
  const policy = standard.skillEvidence
  const ignored = new Set(policy?.ignoredToolNames ?? [])
  const actions: SkillInvocationAction[] = []
  const unresolved = new Set<string>()
  let dependencyFailure: string | undefined

  for (const item of observed) {
    const toolName = shortToolName(item.call.name)
    if (ignored.has(toolName)) continue
    const resultText = item.result?.text ?? ''
    const error = item.result?.error ?? (item.result?.isError === true ? resultText : undefined)
    if (error !== undefined && DEPENDENCY_FAILURE_PATTERN.test(error)) {
      dependencyFailure ??= `执行依赖不可用，未将故障计入 Agent 业务质量：${error}`
    }
    const mapping = policy?.mappings.find(rule => mappingMatches(rule, item.call, resultText))
    if (mapping === undefined) {
      unresolved.add(toolName)
      continue
    }
    const startedAt = new Date(item.call.time).toISOString()
    const finishedAt = new Date(item.result?.time ?? item.call.time).toISOString()
    actions.push({
      toolCallId: item.call.callId,
      actionId: mapping.actionId,
      startedAt,
      finishedAt,
      ...(item.result === undefined ? {} : { durationMs: Math.max(0, item.result.time - item.call.time) }),
      status: item.result === undefined ? 'skipped' : item.result.isError ? 'failed' : 'completed',
      evidenceComplete: item.result !== undefined,
      toolName,
      ...(error === undefined ? {} : { error }),
    })
  }

  const unresolvedToolNames = [...unresolved].sort()
  const childSessionThroughSeq = snapshot.events.at(-1)?.seq ?? 0
  const digest = createHash('sha256').update(JSON.stringify({
    invocationId: invocation.invocationId,
    childSessionId: invocation.childSessionId,
    childSessionThroughSeq,
    actions,
    unresolvedToolNames,
    ...(dependencyFailure === undefined ? {} : { dependencyFailure }),
  })).digest('hex')
  return {
    invocationId: invocation.invocationId,
    runId: invocation.runId,
    childSessionId: invocation.childSessionId,
    ...(invocation.agentId === undefined ? {} : { agentId: invocation.agentId }),
    ...(invocation.label === undefined ? {} : { label: invocation.label }),
    startedAt: new Date(snapshot.session.createdAt).toISOString(),
    finishedAt: invocation.finishedAt,
    actions,
    evidenceDigest: digest,
    childSessionThroughSeq,
    unresolvedToolNames,
    ...(dependencyFailure === undefined ? {} : { dependencyFailure }),
  }
}

function parseToolCall(event: SessionEvent): ToolCall | undefined {
  if (event.type !== 'tool/call') return undefined
  const callId = stringValue(event.data.callId)
  const name = stringValue(event.data.name)
  if (callId === undefined || name === undefined) return undefined
  return {
    callId,
    name,
    arguments: typeof event.data.arguments === 'string' ? event.data.arguments : '',
    time: event.time,
    turn: numberValue(event.data.turn),
    step: numberValue(event.data.step),
  }
}

function parseToolResult(event: SessionEvent): ToolResult | undefined {
  if (event.type !== 'tool/result') return undefined
  const message = event.data.message
  if (!isRecord(message)) return undefined
  const callId = stringValue(message.toolCallId) ?? stringValue(isRecord(message.source) ? message.source.callId : undefined)
  if (callId === undefined) return undefined
  const text = Array.isArray(message.content)
    ? message.content.flatMap(block => isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? [block.text] : []).join('\n')
    : ''
  const structuredError = isRecord(event.data.error)
    ? [stringValue(event.data.error.name), stringValue(event.data.error.code), stringValue(event.data.error.reason)].filter((value): value is string => value !== undefined).join(': ')
    : undefined
  return {
    callId,
    time: event.time,
    turn: numberValue(event.data.turn),
    step: numberValue(event.data.step),
    text,
    isError: message.isError === true,
    ...(structuredError === undefined || structuredError === '' ? {} : { error: structuredError }),
  }
}

function mappingMatches(rule: SkillActionMappingRule, call: ToolCall, resultText: string): boolean {
  if (shortToolName(call.name) !== rule.toolName && call.name !== rule.toolName) return false
  const context = `${call.arguments}\n${resultText}`
  return (rule.argumentContains === undefined || call.arguments.includes(rule.argumentContains))
    && (rule.resultContains === undefined || resultText.includes(rule.resultContains))
    && (rule.contextContains === undefined || context.includes(rule.contextContains))
}

function shortToolName(name: string): string {
  return name.split('__').at(-1) ?? name
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}
