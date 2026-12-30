import { describe, expect, it } from 'vitest'

import {
  buildSessionAgentFamily,
  type SessionFamilyList,
} from '../src/client/session-collaboration-family.js'

function list(
  entries: readonly {
    id: string
    parentId?: string
    origin?: 'subagent'
    running?: boolean
    updatedAt?: number
  }[],
): SessionFamilyList {
  return {
    ids: entries.map(entry => entry.id),
    byId: Object.fromEntries(entries.map(entry => [entry.id, {
      id: entry.id,
      displayTitle: `title:${entry.id}`,
      ...(entry.parentId === undefined ? {} : { parentId: entry.parentId }),
      ...(entry.origin === undefined ? {} : { origin: entry.origin }),
      running: entry.running ?? false,
      updatedAt: entry.updatedAt ?? 0,
    }])),
  }
}

describe('session collaboration family', () => {
  it('roots a child session at its parent and includes siblings', () => {
    const family = buildSessionAgentFamily(list([
      { id: 'root', running: true, updatedAt: 10 },
      { id: 'child-a', parentId: 'root', origin: 'subagent', updatedAt: 30 },
      { id: 'child-b', parentId: 'root', origin: 'subagent', running: true, updatedAt: 20 },
      { id: 'grandchild', parentId: 'child-a', origin: 'subagent', updatedAt: 40 },
    ]), 'child-a')

    expect(family.currentId).toBe('child-a')
    expect(family.nodes.map(node => [node.id, node.depth, node.current])).toEqual([
      ['root', 0, false],
      ['child-a', 1, true],
      ['child-b', 1, false],
      ['grandchild', 2, false],
    ])
    expect(family.nodes.find(node => node.id === 'child-b')?.running).toBe(true)
  })

  it('orders siblings by the parent subagentCatalog dispatch time', () => {
    const base = list([
      { id: 'root', updatedAt: 10 },
      { id: 'late', parentId: 'root', origin: 'subagent', updatedAt: 40 },
      { id: 'early', parentId: 'root', origin: 'subagent', updatedAt: 20 },
      { id: 'middle', parentId: 'root', origin: 'subagent', updatedAt: 30 },
    ])
    const ordered: SessionFamilyList = {
      ...base,
      projectionsBySession: {
        root: {
          values: {
            subagentCatalog: [
              { id: 'early', createdAt: 100 },
              { id: 'middle', createdAt: 200 },
              { id: 'late', createdAt: 300 },
            ],
          },
        },
      },
    }
    const family = buildSessionAgentFamily(ordered, 'root')
    expect(family.nodes.filter(node => node.depth === 1).map(node => node.id)).toEqual([
      'early', 'middle', 'late',
    ])
  })

  it('returns a stable current-session card when the list has not arrived yet', () => {
    expect(buildSessionAgentFamily<string>({ ids: [], byId: {} }, 'missing')).toEqual({
      currentId: 'missing',
      nodes: [{
        id: 'missing',
        title: 'missing',
        running: false,
        updatedAt: 0,
        depth: 0,
        current: true,
      }],
    })
  })

  it('breaks parent cycles without dropping the current session', () => {
    const family = buildSessionAgentFamily(list([
      { id: 'a', parentId: 'b' },
      { id: 'b', parentId: 'a' },
    ]), 'a')

    expect(family.nodes.map(node => node.id)).toEqual(['b', 'a'])
    expect(family.nodes.find(node => node.current)?.id).toBe('a')
  })
})
