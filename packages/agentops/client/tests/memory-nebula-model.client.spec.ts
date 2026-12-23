import { describe, expect, it } from 'vitest'

import {
  buildMemoryNebula,
  memoryCategory,
  modeVisible,
  nodeColor,
  nodeMatches,
  precheckTask,
  type DecisionMemory,
} from '../src/client/memory-nebula-model.js'
import type { TaskCenterTask } from '../src/client/task-center-model.js'
import type { KnowledgeMemoryNode } from '../src/client/knowledge-wiki-api.js'
import { layoutNebula } from '../src/client/memory-nebula-3d.js'

const task = (id: string, status = 'in_progress', riskLevel = 'medium'): TaskCenterTask => ({
  taskId: id,
  projectId: 'p1',
  identifier: `AO-${id}`,
  title: `Task ${id}`,
  description: `Description ${id}`,
  status,
  taskType: 'code',
  riskLevel,
  version: 0,
  assigneeName: null,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-10T00:00:00Z',
  closedAt: null,
})

const decision = (id: string, authorityLevel = 'policy', noteClass = 'architecture'): DecisionMemory => ({
  decisionId: id,
  projectId: 'p1',
  decisionKey: id,
  title: `Decision ${id}`,
  status: 'implemented',
  subjectType: 'project',
  subjectId: '',
  authorityScope: 'project',
  authorityLevel,
  problem: 'Problem',
  proposal: 'Proposal',
  rationale: 'Rationale',
  alternatives: '',
  acceptanceCriteria: '',
  sourceTaskId: 't1',
  noteClass,
  version: 0,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-10T00:00:00Z',
})

const NOW = new Date().toISOString()

const knowledge = (id: string, sourceTaskId: string | null = 't1', overrides: Partial<KnowledgeMemoryNode> = {}): KnowledgeMemoryNode => ({
  documentId: id,
  spaceId: 'finance',
  spaceName: '财务制度',
  title: `Knowledge ${id}`,
  summary: 'Searchable knowledge summary',
  tags: ['知识库'],
  references: [],
  retrievalCount: 0,
  updatedAt: NOW,
  version: 1,
  categoryPath: '技术分析/本地部署',
  pageType: 'source',
  sourceTaskId,
  wikiPageId: `wp_${id}`,
  status: 'published',
  ...overrides,
})

describe('memory nebula model', () => {
  it('builds deterministic task and memory positions', () => {
    const first = buildMemoryNebula([task('t1')], [], [decision('d1')], [knowledge('k1')])
    const second = buildMemoryNebula([task('t1')], [], [decision('d1')], [knowledge('k1')])
    expect(first.nodes).toEqual(second.nodes)
    expect(first.nodes.map(node => node.kind)).toEqual(['task', 'memory', 'knowledge'])
  })

  it('links memory to its source task', () => {
    const graph = buildMemoryNebula([task('t1')], [], [decision('d1')], [knowledge('k1')])
    expect(graph.links).toContainEqual(expect.objectContaining({
      source: 'memory:d1',
      target: 'task:t1',
      kind: 'originated_from',
    }))
    expect(graph.links).toContainEqual(expect.objectContaining({
      source: 'knowledge:k1',
      target: 'task:t1',
      kind: 'originated_from',
    }))
  })

  it('filters task and memory modes independently', () => {
    const graph = buildMemoryNebula([task('t1')], [], [decision('d1')], [knowledge('k1')])
    expect(graph.nodes.filter(node => modeVisible(node, 'tasks')).map(node => node.kind)).toEqual(['task'])
    expect(graph.nodes.filter(node => modeVisible(node, 'memories')).map(node => node.kind)).toEqual(['memory', 'knowledge'])
  })

  it('derives tags from directories and links content references', () => {
    const graph = buildMemoryNebula([], [], [], [
      knowledge('k1', null, { tags: ['知识库'], references: ['k2'] }),
      knowledge('k2', null, { categoryPath: '智能审批' }),
    ])
    expect(graph.nodes.map(node => node.kind)).toEqual(['knowledge', 'knowledge'])
    expect(graph.nodes.find(node => node.id === 'knowledge:k1')?.tags).toEqual(['知识库', '财务制度', '技术分析', '本地部署'])
    expect(graph.links).toContainEqual(expect.objectContaining({
      source: 'knowledge:k1',
      target: 'knowledge:k2',
      kind: 'references',
    }))
  })

  it('deduplicates reciprocal content references', () => {
    const graph = buildMemoryNebula([], [], [], [
      knowledge('k1', null, { references: ['k2'] }),
      knowledge('k2', null, { references: ['k1'] }),
    ])
    expect(graph.links.filter(link => link.kind === 'references')).toHaveLength(1)
  })

  it('matches a knowledge document through its category path', () => {
    const graph = buildMemoryNebula([], [], [], [{ ...knowledge('k1', null), tags: [] }])
    expect(nodeMatches(graph.nodes.find(node => node.id === 'knowledge:k1')!, '本地部署')).toBe(true)
  })

  it('classifies knowledge points by reference degree, heat and age', () => {
    const graph = buildMemoryNebula([], [], [], [
      knowledge('core', null, { categoryPath: '', tags: [], references: ['hub', 'c', 'd'] }),
      knowledge('hub', null, { categoryPath: '', tags: [], references: ['core', 'a', 'b'] }),
      knowledge('a', null, { categoryPath: '', tags: [] }),
      knowledge('b', null, { categoryPath: '', tags: [] }),
      knowledge('c', null, { categoryPath: '', tags: [] }),
      knowledge('d', null, { categoryPath: '', tags: [] }),
      knowledge('e', null, { categoryPath: '', tags: [] }),
      knowledge('pulse', null, { categoryPath: '', tags: [], retrievalCount: 3 }),
      knowledge('expired', null, { categoryPath: '', tags: [], updatedAt: '2000-01-01T00:00:00Z', references: ['pulse'] }),
    ])
    const role = (id: string): string | undefined => graph.nodes.find(node => node.id === `knowledge:${id}`)?.starRole
    expect(role('core')).toBe('primary')
    expect(role('hub')).toBe('star')
    expect(role('a')).toBe('satellite')
    expect(role('e')).toBe('dark')
    expect(role('pulse')).toBe('pulsar')
    expect(role('expired')).toBe('dark')
  })

  it('lays knowledge points on a deterministic flat plane', () => {
    const graph = buildMemoryNebula([], [], [], [
      knowledge('k1', null, { references: ['k2'] }),
      knowledge('k2', null),
    ])
    const first = layoutNebula(graph)
    const second = layoutNebula(graph)
    expect(first.nodes.map(node => [node.x, node.y, node.z])).toEqual(second.nodes.map(node => [node.x, node.y, node.z]))
    expect(first.nodes.every(node => node.y === 0)).toBe(true)
    expect(first.nodes.every(node => Number.isFinite(node.x) && Number.isFinite(node.z))).toBe(true)
  })

  it('maps decision authority and note class to memory categories', () => {
    expect(memoryCategory(decision('d1', 'hard_constraint', 'architecture'))).toBe('constraint')
    expect(memoryCategory(decision('d2', 'policy', 'process'))).toBe('convention')
    expect(memoryCategory(decision('d3', 'policy', 'testing'))).toBe('lesson')
    expect(nodeColor({ kind: 'memory', category: 'constraint' })).toBe('#60A5FA')
    expect(nodeColor({ kind: 'knowledge', starRole: 'primary' })).toBe('#FDE68A')
    expect(nodeColor({ kind: 'knowledge', starRole: 'dark' })).toBe('#64748B')
  })

  it('blocks precheck when a blocking dependency is unfinished', () => {
    const graph = buildMemoryNebula([task('t1'), task('t2')], [{
      relation_type: 'blocks', source_task_id: 't1', target_task_id: 't2',
    }], [])
    const checks = precheckTask(graph.nodes.find(node => node.id === 'task:t2')!, graph)
    expect(checks).toContainEqual(expect.objectContaining({ level: 'block' }))
  })
})
