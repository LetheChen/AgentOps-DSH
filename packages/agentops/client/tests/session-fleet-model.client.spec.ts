import { describe, expect, it } from 'vitest'

import type { SessionFleetDetail } from '../src/client/session-fleet-api.js'
import {
  buildFleetSnapshot,
  buildFleetTimeline,
  buildFleetTokenTimeline,
  dependencyChainOf,
  formatCompactNumber,
  layoutAgentNetwork,
  taskPhaseCounts,
  type FleetSessionList,
} from '../src/client/session-fleet-model.js'
import { buildSessionAgentFamily } from '../src/client/session-collaboration-family.js'

const team = {
  members: [
    { id: 'root', name: 'lead', role: 'lead', phase: 'active' },
    { id: 'child', name: '审查员', role: 'teammate', phase: 'active' },
  ],
  tasks: [
    {
      id: 'task-1',
      revision: 1,
      subject: '检查日志',
      description: '检查最近一小时的日志',
      status: 'pending',
      blockedBy: [],
      writeScopes: ['reports/patrol.md'],
      ready: true,
      writeScopeWarnings: [],
    },
    {
      id: 'task-2',
      revision: 2,
      subject: '生成报告',
      description: '汇总发现并输出报告',
      status: 'in_progress',
      ownerName: '审查员',
      blockedBy: ['task-1'],
      writeScopes: ['reports/'],
      ready: false,
      writeScopeWarnings: ['write scopes overlap with task-1'],
    },
  ],
}

const list: FleetSessionList = {
  ids: ['root', 'child', 'grand'],
  byId: {
    root: {
      id: 'root',
      displayTitle: 'Root task',
      running: true,
      updatedAt: 1_000,
      projectionValues: {
        agentTeam: team,
        subagentCatalog: [{ id: 'child', createdAt: 100, mode: 'continuable', label: '审查员' }],
      },
    },
    child: {
      id: 'child',
      displayTitle: 'Child task',
      parentId: 'root',
      origin: 'subagent',
      running: true,
      updatedAt: 900,
      projectionValues: {
        tokenUsage: { uncachedInputTokens: 1_000, outputTokens: 300, cacheReadTokens: 150, cacheWriteTokens: 50 },
        contextPressure: { projectedTokens: 32_000, contextWindow: 128_000 },
        modelSelection: { lastUsed: null, next: { provider: 'deepseek', model: 'chat' } },
        subagentTiming: { settledMs: 500, active: { since: 800, through: 1_000 } },
      },
    },
    grand: {
      id: 'grand',
      displayTitle: 'Grandchild task',
      parentId: 'child',
      origin: 'subagent',
      running: false,
      updatedAt: 700,
    },
  },
  projectionsBySession: {
    root: { values: { agentTeam: team } },
    child: {
      values: {
        tokenUsage: { uncachedInputTokens: 1_000, outputTokens: 300, cacheReadTokens: 150, cacheWriteTokens: 50 },
        contextPressure: { projectedTokens: 32_000, contextWindow: 128_000 },
        modelSelection: { lastUsed: null, next: { provider: 'deepseek', model: 'chat' } },
        subagentTiming: { settledMs: 500, active: { since: 800, through: 1_000 } },
      },
    },
  },
}

const details = new Map<string, SessionFleetDetail>([
  ['root', {
    messages: [{
      seq: 5,
      time: 500,
      kind: 'settled',
      from: 'child',
      to: 'root',
      text: 'Background subagent child finished. Its closing message: complete',
      summary: 'Background subagent child finished.',
      report: 'complete',
      structured: '{"ok":true}',
    }],
    delegations: [{ seq: 2, time: 100, to: 'child', mode: 'continuable', label: '审查员' }],
    taskEvents: [{ seq: 4, time: 400, taskId: 'task-2', subject: '生成报告', status: 'in_progress', ownerId: 'child' }],
    createdAt: 50,
    truncated: false,
  }],
  ['child', {
    messages: [{
      seq: 3,
      time: 300,
      kind: 'relay',
      from: 'child',
      to: 'root',
      text: '发现一处问题',
    }],
    steps: 4,
    costUsd: 0.0123,
    usagePoints: [
      { seq: 1, time: 200, tokens: 100, inputTokens: 80, outputTokens: 10, cacheReadTokens: 10, cacheWriteTokens: 0 },
      { seq: 2, time: 260, tokens: 200, inputTokens: 100, outputTokens: 40, cacheReadTokens: 60, cacheWriteTokens: 0 },
    ],
    truncated: false,
  }],
])

describe('session fleet model', () => {
  it('combines Session projections and log details without inventing data', () => {
    const family = buildSessionAgentFamily(list, 'child')
    const snapshot = buildFleetSnapshot({
      list,
      family,
      currentId: 'child',
      details,
    })

    expect(snapshot.agents.map(agent => [agent.id, agent.role, agent.name])).toEqual([
      ['root', 'lead', 'lead'],
      ['child', 'teammate', '审查员'],
      ['grand', 'subagent', 'Grandchild task'],
    ])
    const child = snapshot.agents.find(agent => agent.id === 'child')
    expect(child?.tokenUsage).toEqual({
      uncachedInputTokens: 1_000,
      outputTokens: 300,
      cacheReadTokens: 150,
      cacheWriteTokens: 50,
      total: 1_500,
    })
    expect(child?.contextUsage).toEqual({ tokens: 32_000, window: 128_000, ratio: 0.25 })
    expect(child?.model).toBe('deepseek/chat')
    expect(child?.durationMs).toBe(700)
    expect(child?.steps).toBe(4)
    expect(child?.costUsd).toBe(0.0123)
    expect(child?.createdAt).toBe(100)
    expect(snapshot.agents.find(agent => agent.id === 'root')?.createdAt).toBe(50)
    expect(snapshot.tokenTotal).toBe(1_500)
    expect(snapshot.costTotal).toBeCloseTo(0.0123)
    expect(snapshot.runningCount).toBe(2)
    expect(snapshot.tasks).toHaveLength(2)
    expect(snapshot.tasks[1]?.ownerId).toBe('child')
    expect(snapshot.tasks[1]?.blockedBy).toEqual(['task-1'])
    expect(snapshot.events.map(event => event.kind)).toEqual(['delegation', 'message', 'task', 'report'])
    expect(snapshot.events.find(event => event.kind === 'report')?.structured).toBe('{"ok":true}')
    expect(snapshot.events.find(event => event.kind === 'task')?.taskId).toBe('task-2')
  })

  it('builds incremental Token buckets for the execution timeline', () => {
    const family = buildSessionAgentFamily(list, 'child')
    const snapshot = buildFleetSnapshot({ list, family, currentId: 'child', details })
    const timeline = buildFleetTokenTimeline(snapshot)
    expect(timeline.total).toBe(300)
    expect(timeline.currentTotal).toBe(300)
    expect(timeline.otherTotal).toBe(0)
    expect(timeline.peak).toBe(300)
    expect(timeline.sampleCount).toBe(2)
    expect(timeline.buckets.reduce((sum, bucket) => sum + bucket.total, 0)).toBe(300)
  })

  it('builds Gantt rows for Agents and layouts the family network', () => {
    const family = buildSessionAgentFamily(list, 'root')
    const snapshot = buildFleetSnapshot({ list, family, currentId: 'root', details })
    const timeline = buildFleetTimeline(snapshot)
    expect(timeline.rows.some(row => row.agentId === 'child')).toBe(true)
    expect(timeline.max).toBeGreaterThan(timeline.min)

    const layout = layoutAgentNetwork(snapshot.agents, false)
    expect(layout.nodes).toHaveLength(3)
    const root = layout.points.get('root')
    const child = layout.points.get('child')
    const grand = layout.points.get('grand')
    expect(root?.y).toBeLessThan(child?.y ?? 0)
    expect(child?.y).toBeLessThan(grand?.y ?? 0)
    expect(layout.links.map(link => `${link.from}->${link.to}`)).toEqual(['root->child', 'child->grand'])

    const running = layoutAgentNetwork(snapshot.agents, true)
    expect(running.nodes.map(agent => agent.id)).toEqual(['root', 'child'])
  })

  it('wraps a wide Agent layer into the measured width instead of overflowing horizontally', () => {
    const wideList: FleetSessionList = {
      ids: ['root', 'a', 'b', 'c', 'd'],
      byId: {
        root: { id: 'root', displayTitle: 'Root', running: false, updatedAt: 1_000 },
        a: { id: 'a', displayTitle: 'A', parentId: 'root', origin: 'subagent', running: false, updatedAt: 900 },
        b: { id: 'b', displayTitle: 'B', parentId: 'root', origin: 'subagent', running: false, updatedAt: 900 },
        c: { id: 'c', displayTitle: 'C', parentId: 'root', origin: 'subagent', running: false, updatedAt: 900 },
        d: { id: 'd', displayTitle: 'D', parentId: 'root', origin: 'subagent', running: false, updatedAt: 900 },
      },
    }
    const family = buildSessionAgentFamily(wideList, 'root')
    const snapshot = buildFleetSnapshot({ list: wideList, family, currentId: 'root', details: new Map() })
    const narrow = layoutAgentNetwork(snapshot.agents, false, 520)
    expect(narrow.width).toBe(520)
    expect(new Set([...narrow.points.values()].map(point => point.y)).size).toBe(3)
    for (const point of narrow.points.values()) {
      expect(point.x).toBeGreaterThanOrEqual(0)
      expect(point.x + narrow.cardWidth).toBeLessThanOrEqual(narrow.width)
    }
    const wide = layoutAgentNetwork(snapshot.agents, false, 1200)
    expect(new Set([...wide.points.values()].map(point => point.y)).size).toBe(2)
  })

  it('falls back to Agent work items when the family has no shared task board', () => {
    const workList: FleetSessionList = {
      ids: ['root', 'child', 'done'],
      byId: {
        root: { id: 'root', displayTitle: 'Root task', running: false, updatedAt: 1_000 },
        child: {
          id: 'child', displayTitle: 'Child task', parentId: 'root', origin: 'subagent',
          running: true, updatedAt: 900,
        },
        done: {
          id: 'done', displayTitle: 'Done task', parentId: 'root', origin: 'subagent',
          running: false, updatedAt: 800,
          projectionValues: { subagentTiming: { settledMs: 500 } },
        },
      },
    }
    const family = buildSessionAgentFamily(workList, 'root')
    const workDetails = new Map<string, SessionFleetDetail>([
      ['child', { messages: [], initialPrompt: '检查最近的日志', truncated: false }],
    ])
    const snapshot = buildFleetSnapshot({ list: workList, family, currentId: 'root', details: workDetails })
    expect(snapshot.tasks.map(task => task.title)).toEqual(['Child task', 'Done task'])
    expect(snapshot.tasks.map(task => task.phase)).toEqual(['in_progress', 'completed'])
    expect(snapshot.tasks.map(task => task.kind)).toEqual(['agent', 'agent'])
    expect(snapshot.tasks[0]?.description).toBe('检查最近的日志')
    expect(snapshot.tasks[0]?.ownerId).toBe('child')
  })

  it('highlights dependency chains and counts task phases', () => {
    const family = buildSessionAgentFamily(list, 'root')
    const snapshot = buildFleetSnapshot({ list, family, currentId: 'root', details })
    expect([...dependencyChainOf(snapshot.tasks, 'task-2')]).toEqual(['task-2', 'task-1'])
    expect(taskPhaseCounts(snapshot.tasks)).toEqual({ all: 2, pending: 1, in_progress: 1, completed: 0 })
    expect(formatCompactNumber(1_500)).toBe('1.5k')
    expect(formatCompactNumber(2_000_000)).toBe('2.0M')
  })

  it('prefers live fleet projections returned with Session details', () => {
    const liveDetails = new Map<string, SessionFleetDetail>([
      ['root', {
        messages: [],
        projections: {
          agentTeam: {
            members: [{ id: 'root', name: 'lead', role: 'lead', phase: 'active' }],
            tasks: [{
              id: 'live-task', revision: 3, subject: '实时任务', description: '来自投影',
              status: 'pending', blockedBy: [], writeScopes: [], ready: true, writeScopeWarnings: [],
            }],
          },
        },
        truncated: false,
      }],
      ['child', {
        messages: [],
        projections: {
          tokenUsage: { uncachedInputTokens: 2_000, outputTokens: 400, cacheReadTokens: 100, cacheWriteTokens: 0 },
          contextPressure: { pressureTokens: 64_000, contextWindow: 128_000 },
        },
        truncated: false,
      }],
    ])
    const family = buildSessionAgentFamily(list, 'root')
    const snapshot = buildFleetSnapshot({ list, family, currentId: 'root', details: liveDetails })
    expect(snapshot.tasks.map(task => task.id)).toEqual(['live-task'])
    expect(snapshot.agents.find(agent => agent.id === 'child')?.tokenUsage?.total).toBe(2_500)
    expect(snapshot.agents.find(agent => agent.id === 'child')?.contextUsage?.ratio).toBe(0.5)
  })
})
