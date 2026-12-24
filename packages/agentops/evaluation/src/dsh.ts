/** Root plugin for the AgentOps conditional execution evaluation domain. @module @agentops/dsh-evaluation/dsh */

import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-query'
import { foldSubagentDescriptor } from '@deepseek-ai/dsh-subagent'
import type { SubagentRunEndInfo, SubagentRunInfo } from '@deepseek-ai/dsh-subagent'

import { seedEvaluationBindings } from './bindings.ts'
import { registerEvaluationRoutes } from './routes.ts'
import { createEvaluationWorkerId, EvaluationRelay, resolveInvocationStandard } from './relay.ts'
import type { SkillSessionSnapshot } from './relay.ts'
import { loadStandards } from './standards.ts'
import { SqliteEvaluationStore } from './store.ts'
import type { AgentInvocationRecord, AgentInvocationStopReason } from './types.ts'

export const name = 'agentops-evaluation'

export const inject: string[] = []

/** Deployment configuration for the evaluation domain. */
export interface EvaluationPluginConfig {
  /** Evaluation SQLite file. */
  readonly dbPath?: string
  /** DAG run database read as evaluation evidence. */
  readonly runDbPath?: string
  /** Directory holding reference-standard YAML files. */
  readonly standardsDir?: string
  /** Automatic source-outbox scan interval; `0` disables the relay. */
  readonly relayIntervalMs?: number
}

/**
 * Resolve the evaluation database path.
 * @param config - deployment configuration overriding the default path.
 * @param env - process environment supplying the deployment overrides.
 * @param home - home directory used to build the default path.
 * @returns the resolved evaluation database path.
 */
export function resolveEvaluationDbPath(
  config: EvaluationPluginConfig = {},
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  return firstPath(config.dbPath, env.AGENTOPS_EVALUATION_DB, join(env.DSH_HOME?.trim() ?? join(home, '.dsh'), 'agentops', 'evaluation.db'))
}

/**
 * Resolve the DAG run database path.
 * @param config - deployment configuration overriding the default path.
 * @param env - process environment supplying the deployment overrides.
 * @param home - home directory used to build the default path.
 * @returns the resolved DAG run database path.
 */
export function resolveEvaluationRunDbPath(
  config: EvaluationPluginConfig = {},
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  return firstPath(config.runDbPath, env.AGENTOPS_RUN_DB, join(env.DSH_HOME?.trim() ?? join(home, '.dsh'), 'agentops', 'runs.db'))
}

/**
 * Resolve the reference-standard directory.
 * @param config - deployment configuration overriding the default directory.
 * @param env - process environment supplying the deployment overrides.
 * @param home - home directory used to build the default directory.
 * @returns the resolved reference-standard directory.
 */
export function resolveEvaluationStandardsDir(
  config: EvaluationPluginConfig = {},
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  return firstPath(config.standardsDir, env.AGENTOPS_EVALUATION_STANDARDS_DIR, join(env.DSH_HOME?.trim() ?? join(home, '.dsh'), 'agentops', 'evaluation', 'standards'))
}

/** Mount the evaluation service and its authenticated routes. */
export function apply(ctx: Context, config: EvaluationPluginConfig = {}): void {
  const dbPath = resolveEvaluationDbPath(config)
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true })
  const store = new SqliteEvaluationStore(dbPath)
  ctx.effect(() => () => { store.close() }, 'agentops-evaluation: database')
  const standardsDir = resolveEvaluationStandardsDir(config)
  seedEvaluationBindings(store, standardsDir)
  const runDbPath = resolveEvaluationRunDbPath(config)
  const relay = new EvaluationRelay({
    store,
    standardsDir,
    runDbPath,
    workerId: createEvaluationWorkerId(),
  })
  const intervalMs = config.relayIntervalMs ?? 5_000
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 0) throw new Error('relayIntervalMs must be a non-negative integer')
  if (intervalMs > 0) {
    ctx.effect(() => () => { relay.stop() }, 'agentops-evaluation: relay')
  }
  ctx.inject(['sessionQuery', 'subagents'], (skillCtx) => {
    collectSkillInvocations(skillCtx, store, standardsDir)
  })
  ctx.inject(['connection', 'sessionQuery'], (connectionCtx) => {
    relay.setReadSession(async (childSessionId: string): Promise<SkillSessionSnapshot> =>
      connectionCtx.sessionQuery.readSession(childSessionId as SessionId))
    if (intervalMs > 0) relay.start(intervalMs)
    registerEvaluationRoutes(connectionCtx, {
      store,
      standardsDir,
      runDbPath,
      knowledgeWriter: () => ctx.get('knowledgeRevisionWriter'),
    })
  })
}

function collectSkillInvocations(ctx: Context, store: SqliteEvaluationStore, standardsDir: string): void {
  const startedAt = new Map<string, string>()
  ctx.on('subagent/start', (info: SubagentRunInfo) => {
    if (!info.local) return
    startedAt.set(info.runId, new Date().toISOString())
  })
  ctx.on('subagent/end', (info: SubagentRunEndInfo) => {
    if (!info.local) return
    const start = startedAt.get(info.runId)
    if (start === undefined) {
      ctx.logger.warn(`agentops-evaluation: Skill invocation start is missing for ${info.runId}`)
      return
    }
    startedAt.delete(info.runId)
    void collectSkillInvocation(ctx, store, standardsDir, info, start).catch((error: unknown) => {
      ctx.logger.warn(`agentops-evaluation: Skill invocation collection failed: ${error instanceof Error ? error.message : String(error)}`)
    })
  })
}

async function collectSkillInvocation(
  ctx: Context,
  store: SqliteEvaluationStore,
  standardsDir: string,
  info: SubagentRunEndInfo,
  startedAt: string,
): Promise<void> {
  const snapshot = await ctx.sessionQuery.readSession(info.id)
  const agentId = snapshot.session.agentPreset
  if (agentId === undefined) return
  const standards = loadStandards(standardsDir)
  const candidates = standards.filter(standard => standard.appliesToAgents?.includes(agentId) === true || standard.agentId === agentId)
  if (candidates.length === 0) return
  const label = foldSubagentDescriptor(snapshot.events)?.label
  if (label === undefined) return
  const bindings = store.listSubjectBindings('agent', agentId)
  const matched = bindings.some((binding) => {
    const standard = standards.find(item => item.id === binding.standardId && item.version === binding.standardVersion)
    return (binding.scopeKey !== undefined && binding.scopeKey !== '' && label.includes(binding.scopeKey))
      || standard?.skillKeywords?.some(keyword => label.toLowerCase().includes(keyword.toLowerCase())) === true
  })
  if (!matched) return
  const lastAssistantMessage = lastAssistantText(info)
  const invocation: AgentInvocationRecord = {
    invocationId: info.runId,
    runId: info.runId,
    childSessionId: info.id,
    ...(snapshot.session.parentSession === undefined ? {} : { parentSessionId: snapshot.session.parentSession }),
    agentId,
    label,
    mode: 'skill',
    stopReason: stopReason(info.stopReason),
    startedAt,
    finishedAt: new Date().toISOString(),
    ...(lastAssistantMessage === undefined ? {} : { lastAssistantMessage }),
  }
  const stored = store.saveInvocation(invocation)
  const resolution = resolveInvocationStandard(store, standards, stored)
  const job = store.enqueueJob({
    sourceAttemptId: stored.childSessionId,
    runId: stored.runId,
    invocationId: stored.invocationId,
    ...(resolution.standard === undefined ? {} : {
      standardId: resolution.standard.id,
      standardVersion: resolution.standard.version,
    }),
  })
  if (resolution.standard === undefined) store.blockJob(job.jobId, resolution.error)
}

function stopReason(value: SubagentRunEndInfo['stopReason']): AgentInvocationStopReason {
  switch (value) {
    case 'completed':
    case 'aborted':
    case 'refusal':
    case 'error':
    case 'max-tokens':
      return value
    default:
      return 'error'
  }
}

function lastAssistantText(info: SubagentRunEndInfo): string | undefined {
  const text = info.lastAssistantMessage?.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim()
  return text === undefined || text === '' ? undefined : text
}

function firstPath(...values: Array<string | undefined>): string {
  for (const value of values) {
    const normalized = value?.trim()
    if (normalized !== undefined && normalized !== '') return normalized
  }
  throw new Error('evaluation path resolution received no value')
}
