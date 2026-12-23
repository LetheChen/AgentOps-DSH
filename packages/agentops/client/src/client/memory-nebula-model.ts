/**
 * Pure model for the remembered AgentOps star map.
 *
 * The nebula combines admitted tasks, durable Decision memories and searchable
 * knowledge pages. Knowledge points form a flat graph: shared tags pull them
 * into small star domains, explicit content references connect them into star
 * chains, and each knowledge point gets a role from its content degree, age and
 * retrieval heat. Layout is deterministic so visual position never changes
 * between refreshes for the same data.
 *
 * @module @agentops/dsh-client/memory-nebula-model
 */

import type { TaskCenterTask } from './task-center-model.ts'
import type { KnowledgeMemoryNode } from './knowledge-wiki-api.ts'

/** Kinds of records the nebula can show as nodes. */
export type MemoryKind = 'task' | 'memory' | 'knowledge'
/** Display modes that select which node kinds are visible. */
export type MemoryMode = 'overview' | 'tasks' | 'memories'

/** Chinese labels for each memory kind. */
export const MEMORY_KIND_LABELS: Readonly<Record<MemoryKind, string>> = {
  task: '任务',
  memory: '决策记忆',
  knowledge: '知识文档',
}

/** Knowledge-point roles ordered from core to isolated. */
export const STAR_ROLES = ['primary', 'star', 'planet', 'satellite', 'pulsar', 'dark'] as const
/** Role of one knowledge point in the star graph. */
export type StarRole = (typeof STAR_ROLES)[number]

/** Chinese labels for the knowledge-point roles. */
export const STAR_ROLE_LABELS: Readonly<Record<StarRole, string>> = {
  primary: '主星',
  star: '恒星',
  planet: '行星',
  satellite: '卫星',
  pulsar: '脉冲星',
  dark: '暗星/流浪星',
}

/** One durable decision memory record. */
export interface DecisionMemory {
  decisionId: string
  projectId: string
  decisionKey: string
  title: string
  status: string
  subjectType: string
  subjectId: string
  authorityScope: string
  authorityLevel: string
  problem: string
  proposal: string
  rationale: string
  alternatives: string
  acceptanceCriteria: string
  sourceTaskId: string | null
  noteClass: string
  version: number
  createdAt: string
  updatedAt: string
}

/** One record placed in the nebula, with its world position. */
export interface NebulaNode {
  id: string
  kind: MemoryKind
  title: string
  summary: string
  tags: readonly string[]
  status: string
  category: string
  risk: string
  timestamp: number
  importance: number
  lastViewedAt: number
  cluster: string
  categoryPath?: string
  sourceRef?: string
  taskId?: string
  starRole?: StarRole
  degree?: number
  retrievalCount?: number
  x: number
  y: number
  z: number
}

/** One directed relation between two nebula nodes. */
export interface NebulaLink {
  id: string
  source: string
  target: string
  kind: string
}

/** The nodes and links that make up one nebula. */
export interface MemoryNebula {
  nodes: readonly NebulaNode[]
  links: readonly NebulaLink[]
}

/** One canonical relation edge between two tasks. */
export interface MemoryGraphEdge {
  relation_type: string
  source_task_id: string
  target_task_id: string
}

/** Categories a decision memory can be sorted into. */
export const MEMORY_CATEGORIES = ['decision', 'constraint', 'convention', 'lesson', 'proposal'] as const

/** Chinese labels for each decision category. */
export const MEMORY_CATEGORY_LABELS: Record<string, string> = {
  decision: '决策',
  constraint: '约束',
  convention: '约定',
  lesson: '经验',
  proposal: '提议',
}

/** Chinese labels for each decision status. */
export const MEMORY_STATUS_LABELS: Record<string, string> = {
  proposed: '候选',
  implemented: '已上线',
  rejected: '已否决',
  archived: '已归档',
  active: '当前有效',
  superseded: '被取代',
  obsolete: '已过时',
}

const MEMORY_COLORS: Record<string, string> = {
  decision: '#5EEAD4',
  constraint: '#60A5FA',
  convention: '#A78BFA',
  lesson: '#F59E0B',
  proposal: '#F472B6',
}

const STAR_ROLE_COLORS: Record<StarRole, string> = {
  primary: '#FDE68A',
  star: '#22D3EE',
  planet: '#60A5FA',
  satellite: '#A78BFA',
  pulsar: '#F472B6',
  dark: '#64748B',
}

const STAR_ROLE_RADII: Record<StarRole, number> = {
  primary: 30,
  star: 22,
  planet: 15,
  satellite: 10,
  pulsar: 18,
  dark: 8,
}

const STAR_ROLE_OPACITY: Record<StarRole, number> = {
  primary: 1,
  star: 0.95,
  planet: 0.85,
  satellite: 0.7,
  pulsar: 1,
  dark: 0.42,
}

/**
 * Resolve the display color of one node.
 * @param node - the node whose kind, category and star role select the color.
 * @returns the hex color for the node.
 */
export function nodeColor(node: { kind: MemoryKind; category?: string; starRole?: StarRole }): string {
  if (node.kind === 'memory') return MEMORY_COLORS[node.category ?? ''] ?? '#5EEAD4'
  if (node.kind === 'knowledge') return STAR_ROLE_COLORS[node.starRole ?? 'planet']
  return '#F59E0B'
}

/**
 * Node radius in world units, shared by force collision and rendering.
 * @param node - the node whose kind, importance and role set the radius.
 * @returns the node radius in world units.
 */
export function nodeRadius(node: { kind: MemoryKind; importance: number; starRole?: StarRole }): number {
  if (node.kind === 'knowledge') return STAR_ROLE_RADII[node.starRole ?? 'planet']
  if (node.kind === 'task') return 13 + node.importance * 7
  return 8 + node.importance * 8
}

/**
 * Classify one decision memory into its display category.
 * @param decision - the decision memory to classify.
 * @returns the category key.
 */
export function memoryCategory(decision: DecisionMemory): string {
  if (decision.authorityLevel === 'hard_constraint') return 'constraint'
  if (decision.noteClass === 'process') return 'convention'
  if (decision.noteClass === 'testing' || decision.noteClass === 'bug-fix') return 'lesson'
  if (decision.status === 'proposed') return 'proposal'
  return 'decision'
}

/**
 * Score how strongly one decision memory weighs in the nebula.
 * @param decision - the decision memory to score.
 * @returns the importance weight between 0 and 1.
 */
export function memoryImportance(decision: DecisionMemory): number {
  if (decision.authorityLevel === 'hard_constraint') return 1
  if (decision.authorityLevel === 'policy') return 0.82
  if (decision.authorityLevel === 'implementation') return 0.68
  return 0.52
}

/**
 * Read the most recent timestamp of one decision memory.
 * @param decision - the decision memory whose update and creation times are read.
 * @returns the epoch milliseconds of the newer timestamp, or the current time when neither parses.
 */
export function memoryTimestamp(decision: Pick<DecisionMemory, 'updatedAt' | 'createdAt'>): number {
  const value = Date.parse(decision.updatedAt || decision.createdAt)
  return Number.isFinite(value) ? value : Date.now()
}

const EXPIRED_MS = 180 * 86_400_000
const PULSAR_MIN_RETRIEVAL = 3
const STAR_MIN_DEGREE = 3

function normalizedTag(tag: string): string {
  return tag.trim().toLocaleLowerCase()
}

function documentTags(document: KnowledgeMemoryNode): string[] {
  const raw = [...document.tags, document.spaceName, ...document.categoryPath.split('/')]
  const seen = new Set<string>()
  const tags: string[] = []
  for (const item of raw) {
    const label = item.trim()
    const key = normalizedTag(label)
    if (label === '' || key === '' || seen.has(key)) continue
    seen.add(key)
    tags.push(label)
  }
  return tags
}

function anchorTag(tags: readonly string[], frequencies: ReadonlyMap<string, number>): { key: string; label: string } {
  let label: string | null = null
  let key = ''
  let count = -1
  for (const tag of tags) {
    const tagKey = normalizedTag(tag)
    const tagCount = frequencies.get(tagKey) ?? 0
    if (label === null || tagCount > count || (tagCount === count && tagKey.localeCompare(key) < 0)) {
      label = tag
      key = tagKey
      count = tagCount
    }
  }
  return { key, label: label ?? '知识' }
}

function preferPrimary(candidate: NebulaNode, current: NebulaNode): boolean {
  const candidateHeat = candidate.retrievalCount ?? 0
  const currentHeat = current.retrievalCount ?? 0
  if (candidateHeat !== currentHeat) return candidateHeat > currentHeat
  if (candidate.importance !== current.importance) return candidate.importance > current.importance
  return candidate.id.localeCompare(current.id) < 0
}

/**
 * Build the combined task/decision nebula.
 * @param tasks - admitted tasks in the selected project.
 * @param edges - canonical task relation edges.
 * @param decisions - decision memories in the selected project.
 * @param knowledge - readable knowledge and Wiki pages.
 * @returns deterministic nebula nodes and links.
 */
export function buildMemoryNebula(
  tasks: readonly TaskCenterTask[],
  edges: readonly MemoryGraphEdge[],
  decisions: readonly DecisionMemory[],
  knowledge: readonly KnowledgeMemoryNode[] = [],
): MemoryNebula {
  const taskNodes: NebulaNode[] = [...tasks]
    .sort((left, right) => left.taskId.localeCompare(right.taskId))
    .map((task) => {
      const timestamp = Date.parse(task.updatedAt || task.createdAt)
      return {
        id: `task:${task.taskId}`,
        kind: 'task',
        title: task.title,
        summary: task.description,
        tags: [],
        status: task.status,
        category: 'task',
        risk: task.riskLevel,
        timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
        importance: task.riskLevel === 'high' ? 1 : task.riskLevel === 'medium' ? 0.72 : 0.45,
        lastViewedAt: Number.isFinite(Date.parse(task.updatedAt)) ? Date.parse(task.updatedAt) : Date.now(),
        cluster: '任务执行',
        sourceRef: task.taskId,
        taskId: task.taskId,
        x: 0,
        y: 0,
        z: 0,
      }
    })

  const memoryNodes: NebulaNode[] = [...decisions]
    .sort((left, right) => left.decisionId.localeCompare(right.decisionId))
    .map((decision) => {
      const timestamp = memoryTimestamp(decision)
      const category = memoryCategory(decision)
      return {
        id: `memory:${decision.decisionId}`,
        kind: 'memory',
        title: decision.title,
        summary: decision.proposal || decision.problem || decision.rationale,
        tags: [],
        status: decision.status,
        category,
        risk: decision.authorityLevel === 'hard_constraint' ? 'high' : 'medium',
        timestamp,
        importance: memoryImportance(decision),
        lastViewedAt: timestamp,
        cluster: MEMORY_CATEGORY_LABELS[category] ?? category,
        sourceRef: decision.decisionId,
        x: 0,
        y: 0,
        z: 0,
      }
    })

  const knowledgeNodes: NebulaNode[] = [...knowledge]
    .sort((left, right) => left.documentId.localeCompare(right.documentId))
    .map((document) => {
      const timestamp = Date.parse(document.updatedAt)
      const safeTimestamp = Number.isFinite(timestamp) ? timestamp : Date.now()
      const importance = document.pageType === 'overview'
        ? 1
        : document.pageType === 'concept' || document.pageType === 'comparison'
          ? 0.82
          : document.pageType === 'source' || document.pageType === 'entity'
            ? 0.68
            : 0.5
      const tags = documentTags(document)
      return {
        id: `knowledge:${document.documentId}`,
        kind: 'knowledge',
        title: document.title,
        summary: document.summary,
        tags,
        status: document.status,
        category: document.pageType,
        risk: 'low',
        timestamp: safeTimestamp,
        importance,
        lastViewedAt: safeTimestamp,
        cluster: tags[0] ?? '知识',
        categoryPath: document.categoryPath,
        sourceRef: document.documentId,
        retrievalCount: document.retrievalCount,
        x: 0,
        y: 0,
        z: 0,
      }
    })

  const tagFrequencies = new Map<string, number>()
  for (const node of knowledgeNodes) {
    for (const tag of node.tags) {
      const key = normalizedTag(tag)
      tagFrequencies.set(key, (tagFrequencies.get(key) ?? 0) + 1)
    }
  }
  const anchorKeys = new Map<string, string>()
  for (const node of knowledgeNodes) {
    const anchor = anchorTag(node.tags, tagFrequencies)
    anchorKeys.set(node.id, anchor.key)
    node.cluster = anchor.label
  }

  const taskIds = new Map(tasks.map(task => [task.taskId, `task:${task.taskId}`]))
  const links: NebulaLink[] = []
  for (const edge of edges) {
    const source = taskIds.get(edge.source_task_id)
    const target = taskIds.get(edge.target_task_id)
    if (source === undefined || target === undefined) continue
    links.push({
      id: `task-link:${edge.relation_type}:${edge.source_task_id}:${edge.target_task_id}`,
      source,
      target,
      kind: edge.relation_type,
    })
  }
  for (const decision of decisions) {
    if (decision.sourceTaskId === null) continue
    const target = taskIds.get(decision.sourceTaskId)
    if (target === undefined) continue
    links.push({
      id: `memory-link:${decision.decisionId}:${decision.sourceTaskId}`,
      source: `memory:${decision.decisionId}`,
      target,
      kind: 'originated_from',
    })
  }

  const knowledgeIds = new Set(knowledgeNodes.map(node => node.id))
  const referencePairs = new Set<string>()
  for (const document of knowledge) {
    const source = `knowledge:${document.documentId}`
    if (document.sourceTaskId !== null) {
      const task = taskIds.get(document.sourceTaskId)
      if (task !== undefined) links.push({ id: `knowledge-task:${document.documentId}`, source, target: task, kind: 'originated_from' })
    }
    for (const targetId of document.references) {
      const target = `knowledge:${targetId}`
      if (target === source || !knowledgeIds.has(target)) continue
      const first = source < target ? source : target
      const second = source < target ? target : source
      const pair = `${first}\u001f${second}`
      if (referencePairs.has(pair)) continue
      referencePairs.add(pair)
      links.push({ id: `reference:${first}:${second}`, source: first, target: second, kind: 'references' })
    }
  }

  const degreeByNode = new Map<string, number>()
  for (const link of links) {
    if (link.kind !== 'references') continue
    degreeByNode.set(link.source, (degreeByNode.get(link.source) ?? 0) + 1)
    degreeByNode.set(link.target, (degreeByNode.get(link.target) ?? 0) + 1)
  }

  const maxDegreeByAnchor = new Map<string, number>()
  const candidateByAnchor = new Map<string, NebulaNode>()
  for (const node of knowledgeNodes) {
    const degree = degreeByNode.get(node.id) ?? 0
    node.degree = degree
    if (degree === 0) continue
    const anchorKey = anchorKeys.get(node.id) ?? ''
    const best = maxDegreeByAnchor.get(anchorKey) ?? 0
    const candidate = candidateByAnchor.get(anchorKey)
    if (degree > best) {
      maxDegreeByAnchor.set(anchorKey, degree)
      candidateByAnchor.set(anchorKey, node)
    } else if (degree === best && (candidate === undefined || preferPrimary(node, candidate))) {
      candidateByAnchor.set(anchorKey, node)
    }
  }
  const primaryIds = new Set<string>()
  for (const [anchorKey, degree] of maxDegreeByAnchor) {
    if (degree < 2) continue
    const candidate = candidateByAnchor.get(anchorKey)
    if (candidate !== undefined) primaryIds.add(candidate.id)
  }

  const now = Date.now()
  for (const node of knowledgeNodes) {
    const degree = node.degree ?? 0
    if (now - node.timestamp > EXPIRED_MS) {
      node.starRole = 'dark'
    } else if ((node.retrievalCount ?? 0) >= PULSAR_MIN_RETRIEVAL) {
      node.starRole = 'pulsar'
    } else if (degree === 0) {
      node.starRole = 'dark'
    } else if (primaryIds.has(node.id)) {
      node.starRole = 'primary'
    } else if (degree >= STAR_MIN_DEGREE) {
      node.starRole = 'star'
    } else if (degree === 1) {
      node.starRole = 'satellite'
    } else {
      node.starRole = 'planet'
    }
  }

  return { nodes: [...taskNodes, ...memoryNodes, ...knowledgeNodes], links }
}

/**
 * Test whether one node is shown in the given display mode.
 * @param node - the node to test.
 * @param mode - the active display mode.
 * @returns true when the node belongs to the mode.
 */
export function modeVisible(node: NebulaNode, mode: MemoryMode): boolean {
  if (mode === 'tasks') return node.kind === 'task'
  if (mode === 'memories') return node.kind === 'memory' || node.kind === 'knowledge'
  return true
}

/**
 * Compute how strongly one node decays with age.
 * @param node - the node whose age and importance set the factor.
 * @returns the decay factor between 0 and 1.
 */
export function decayFactor(node: Pick<NebulaNode, 'timestamp' | 'importance'>): number {
  const days = Math.max(0, (Date.now() - node.timestamp) / 86_400_000)
  const recency = Math.max(0.18, 1 - days / 365)
  return Math.min(1, recency * 0.72 + node.importance * 0.28)
}

/**
 * Compute the opacity of one node.
 * @param node - the node whose decay, importance and role set the opacity.
 * @returns the node opacity between 0 and 1.
 */
export function alphaFor(node: NebulaNode): number {
  const base = Math.max(0.16, 0.34 + decayFactor(node) * 0.66)
  if (node.kind !== 'knowledge') return base
  return Math.max(0.14, Math.min(1, base * STAR_ROLE_OPACITY[node.starRole ?? 'planet']))
}

/**
 * Test whether one node matches a search query.
 * @param node - the node whose text fields are searched.
 * @param query - the case-insensitive search text.
 * @returns true when the node matches or the query is empty.
 */
export function nodeMatches(node: NebulaNode, query: string): boolean {
  const q = query.trim().toLocaleLowerCase()
  if (q === '') return true
  const role = node.starRole === undefined ? '' : STAR_ROLE_LABELS[node.starRole]
  return `${node.title} ${node.summary} ${node.category} ${node.categoryPath ?? ''} ${node.status} ${node.cluster} ${node.tags.join(' ')} ${role}`.toLocaleLowerCase().includes(q)
}

/**
 * Collect the links that touch one focused node.
 * @param links - every link in the nebula.
 * @param focusId - the identifier of the focused node.
 * @returns copies of the links incident to the focused node.
 */
export function relationSummary(links: readonly NebulaLink[], focusId: string): NebulaLink[] {
  return links.filter(link => link.source === focusId || link.target === focusId).map(link => ({ ...link }))
}

/**
 * Collect the pre-execution checks that apply to one node.
 * @param node - the node to check.
 * @param graph - the nebula holding the node's links and neighbours.
 * @returns the check findings, ordered by severity.
 */
export function precheckTask(node: NebulaNode, graph: MemoryNebula): Array<{ level: 'block' | 'warn' | 'info'; text: string }> {
  const checks: Array<{ level: 'block' | 'warn' | 'info'; text: string }> = []
  if (node.kind !== 'task') return [{ level: 'info', text: '非任务节点无需执行预检。' }]
  const byId = new Map(graph.nodes.map(item => [item.id, item]))
  for (const link of graph.links) {
    if (link.kind !== 'blocks' || link.target !== node.id) continue
    const source = byId.get(link.source)
    if (source !== undefined && source.status !== 'closed') {
      checks.push({ level: 'block', text: `阻塞前置未完成：${source.title}（${source.status}）` })
    }
  }
  if (node.status === 'closed') checks.push({ level: 'warn', text: '任务已关闭，继续执行需要 retry / continuation。' })
  if (node.risk === 'high') checks.push({ level: 'warn', text: '高风险任务需要人工确认后执行。' })
  if (checks.length === 0) checks.push({ level: 'info', text: '未发现确定性冲突。' })
  return checks
}
