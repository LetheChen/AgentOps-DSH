/**
 * Read-only Agent preset discovery for dispatchers.
 *
 * The preset registry owns the canonical roster and activation diagnostics.
 * This adapter projects selectable rows and adds routing metadata from the
 * Agent definition without exposing the full prompt.
 *
 * @module @agentops/dsh-host/preset-catalog
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Context } from '@deepseek-ai/cordis'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { load } from 'js-yaml'

import { readAgent, scanAgents, type AgentSummary } from './agents.ts'
import { readDisabledSkills } from './skills.ts'

/** Configuration for the preset catalogue projection. */
export interface PresetCatalogConfig {
  /** Directory holding AgentOps YAML definitions. */
  readonly agentDir?: string
  /** Directory holding installed Skill directories. */
  readonly skillsDir?: string
  /** JSON file listing disabled skills. */
  readonly disabledSkillsFile?: string
}

/** Dependency state for one declared runtime Skill. */
export interface PresetSkillDependency {
  readonly kind: 'skill'
  readonly id: string
  readonly state: 'ready' | 'missing' | 'disabled'
}

/** One catalogue entry returned to a dispatcher. */
export interface PresetCatalogEntry {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly hidden: boolean
  readonly broken?: string
  readonly execution: 'skill' | 'workflow'
  readonly workflow?: string
  readonly domain?: string
  readonly readiness: 'ready' | 'broken' | 'not_declared'
  readonly requiredSkills: string[]
  readonly systemPromptSummary: string
  readonly allowedTools: string[]
  readonly knowledgeBases: string[]
  readonly outputArtifacts: string[]
  readonly dependencyStatus: PresetSkillDependency[]
}

/** One registry row consumed by the catalogue. */
export interface CatalogPreset {
  readonly id: string
  readonly name?: string
  readonly description?: string
  readonly hidden?: boolean
  readonly broken?: string
}

/** Registry projection consumed by the tool. */
export interface PresetCatalogSource {
  list(): Promise<readonly CatalogPreset[]>
  readDocument(id: string): Promise<{
    readonly agentPreset: string
    readonly name?: string
    readonly description?: string
  }>
}

/**
 * Build the model-facing catalogue tool.
 *
 * Hidden presets are internal execution details and never appear as dispatcher
 * choices. The detailed read is bounded routing metadata, not the system prompt.
 * @param presets - live preset registry.
 * @param config - Agent definition and Skill dependency locations.
 * @returns the read-only tool definition.
 */
export function createPresetCatalogTool(
  presets: PresetCatalogSource,
  config: PresetCatalogConfig = {},
): ToolDefinition {
  return defineTool({
    name: 'agent_preset_catalog',
    description:
      'Discover the Agent presets available to this dispatcher before delegation. '
      + 'Use action=list for the flat roster, then action=read for routing scope and runtime dependency readiness. '
      + 'The result never includes full system prompts or scoring rules.',
    parameters: {
      action: { type: 'string', required: true, enum: ['list', 'read'] },
      agent_preset: { type: 'string', description: 'Visible preset id required when action=read.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: { type: 'string', required: true, enum: ['list', 'read'] },
          presets: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                description: { type: 'string', required: true },
                hidden: { type: 'boolean', required: true },
                execution: { type: 'string', required: true, enum: ['skill', 'workflow'] },
                readiness: { type: 'string', required: true, enum: ['ready', 'broken', 'not_declared'] },
                requiredSkills: { type: 'array', required: true, items: { type: 'string' } },
                workflow: { type: 'string' },
                domain: { type: 'string' },
                broken: { type: 'string' },
                systemPromptSummary: { required: true, type: 'string' },
                allowedTools: { required: true, type: 'array', items: { type: 'string' } },
                knowledgeBases: { required: true, type: 'array', items: { type: 'string' } },
                outputArtifacts: { required: true, type: 'array', items: { type: 'string' } },
                dependencyStatus: {
                  required: true,
                  type: 'array',
                  items: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {
                      kind: { type: 'string', required: true, const: 'skill' },
                      id: { type: 'string', required: true },
                      state: { type: 'string', required: true, enum: ['ready', 'missing', 'disabled'] },
                    },
                  },
                },
              },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.action === 'list'
          ? renderList(value.presets)
          : renderDetail(value.presets[0]),
      }],
      presentationMeta: (_args, value) => ({
        action: value.action,
        count: value.presets.length,
        ready: value.presets.filter(row => row.readiness === 'ready').length,
      }),
    },
    async execute(args) {
      if (args.action === 'list') {
        return { action: 'list' as const, presets: await listRows(presets, config) }
      }
      const id = args.agent_preset?.trim() ?? ''
      if (id === '') throw new Error('agent_preset is required when action=read')
      const row = await readRow(presets, config, id)
      return { action: 'read' as const, presets: [row] }
    },
    presentCall: args => ({ card: 'generic', title: `Discover Agent presets: ${args.action}`, kind: 'read' }),
  })
}

/**
 * Register the catalogue tool for a dispatcher scope.
 * @param ctx - Agent-scoped context carrying the tool registry.
 * @param presets - live preset registry.
 * @param config - Agent definition and Skill dependency locations.
 * @returns the registration disposer.
 */
export function applyPresetCatalog(
  ctx: Context,
  presets: PresetCatalogSource,
  config: PresetCatalogConfig = {},
): () => void {
  return ctx.tools.register(createPresetCatalogTool(presets, config))
}

async function listRows(
  presets: PresetCatalogSource,
  config: PresetCatalogConfig,
): Promise<PresetCatalogEntry[]> {
  const declared = declaredAgents(config.agentDir)
  const dependencies = dependencyStates(config)
  return (await presets.list())
    .filter(preset => preset.hidden !== true)
    .map(preset => projectRow(preset, declared.get(preset.id), dependencies))
    .sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id))
}

async function readRow(
  presets: PresetCatalogSource,
  config: PresetCatalogConfig,
  id: string,
): Promise<PresetCatalogEntry> {
  const preset = (await presets.list()).find(row => row.id === id)
  if (preset === undefined) throw new Error(`unknown agent preset: ${id}`)
  if (preset.hidden === true) throw new Error(`agent preset ${id} is not visible to dispatchers`)
  const document = await presets.readDocument(id)
  const summary = config.agentDir === undefined ? undefined : scanAgents(config.agentDir).entries.find(entry => entry.id === id)
  const read = config.agentDir === undefined ? undefined : readAgent(config.agentDir, id)
  const definition = read?.ok === true ? read.value : undefined
  const dependencies = dependencyStates(config)
  const row = projectRow(preset, summary, dependencies)
  return {
    ...row,
    systemPromptSummary: boundedPrompt(definition?.systemPrompt ?? document.description ?? ''),
    allowedTools: [...(definition?.permissions.allowedTools ?? [])],
    knowledgeBases: [...(definition?.knowledgeBases ?? [])],
    outputArtifacts: Object.keys(definition?.outputFiles ?? {}),
    dependencyStatus: [...(definition?.requiredSkills ?? [])].map(skill => dependencies.get(skill) ?? {
      kind: 'skill' as const,
      id: skill,
      state: 'missing' as const,
    }),
  }
}

function projectRow(
  preset: CatalogPreset,
  agent: AgentSummary | undefined,
  dependencies: ReadonlyMap<string, PresetSkillDependency>,
): PresetCatalogEntry {
  const requiredSkills = agent?.required_skills ?? []
  const dependencyBroken = requiredSkills.some(skill => (dependencies.get(skill)?.state ?? 'missing') !== 'ready')
  const readiness = preset.broken !== undefined
    ? 'broken' as const
    : agent === undefined
      ? 'not_declared' as const
      : dependencyBroken
        ? 'broken' as const
        : 'ready' as const
  return {
    id: preset.id,
    name: preset.name ?? preset.id,
    description: preset.description ?? agent?.description ?? '',
    hidden: preset.hidden === true,
    ...(preset.broken === undefined ? {} : { broken: preset.broken }),
    execution: agent?.execution ?? 'skill',
    ...(agent?.workflow === undefined || agent.workflow === '' ? {} : { workflow: agent.workflow }),
    ...(agent?.domain === undefined ? {} : { domain: agent.domain }),
    readiness,
    requiredSkills: [...requiredSkills],
    systemPromptSummary: '',
    allowedTools: [],
    knowledgeBases: [],
    outputArtifacts: [],
    dependencyStatus: [],
  }
}

function declaredAgents(dir: string | undefined): ReadonlyMap<string, AgentSummary> {
  if (dir === undefined || dir.trim() === '') return new Map()
  return new Map(scanAgents(dir).entries.map(entry => [entry.id, entry]))
}

function dependencyStates(config: PresetCatalogConfig): ReadonlyMap<string, PresetSkillDependency> {
  const skillsDir = config.skillsDir ?? join(resolveDshHome(undefined), 'agentops', 'skills')
  const disabledFile = config.disabledSkillsFile
    ?? join(resolveDshHome(undefined), 'agentops', 'skills-disabled.json')
  const disabled = readDisabledSafely(disabledFile)
  const states = new Map<string, PresetSkillDependency>()
  for (const agent of declaredAgents(config.agentDir).values()) {
    for (const skill of agent.required_skills) {
      states.set(skill, {
        kind: 'skill',
        id: skill,
        state: disabled.has(skill) ? 'disabled' : skillFileState(skillsDir, skill),
      })
    }
  }
  return states
}

function readDisabledSafely(file: string): ReadonlySet<string> {
  try {
    return readDisabledSkills(file)
  } catch {
    return new Set()
  }
}

function skillFileState(skillsDir: string, name: string): 'ready' | 'missing' {
  const file = join(skillsDir, name, 'SKILL.md')
  if (!existsSync(file)) return 'missing'
  try {
    const text = readFileSync(file, 'utf8')
    const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)
    if (match === null) return 'missing'
    const frontmatter = load(match[1] ?? '') as { name?: unknown } | undefined
    return frontmatter?.name === name ? 'ready' : 'missing'
  } catch {
    return 'missing'
  }
}

function boundedPrompt(text: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  return normalized.length <= 320 ? normalized : `${normalized.slice(0, 317)}...`
}

function renderList(rows: readonly PresetCatalogEntry[]): string {
  if (rows.length === 0) return '(no visible Agent presets)'
  return rows.map(row => `${row.id} — ${row.name} [${row.execution}, ${row.readiness}] ${row.description}`).join('\n')
}

function renderDetail(row: PresetCatalogEntry | undefined): string {
  if (row === undefined) return '(no Agent preset)'
  const dependencies = row.dependencyStatus.length === 0
    ? 'none'
    : row.dependencyStatus.map(dependency => `${dependency.id}:${dependency.state}`).join(', ')
  return `${row.id} — ${row.name}\n${row.description}\nreadiness=${row.readiness}; execution=${row.execution}; dependencies=${dependencies}`
}
