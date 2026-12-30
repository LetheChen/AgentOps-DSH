// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'

import { zh } from '../src/client/collaboration-locales.js'
import { FleetCards } from '../src/client/session-fleet-cards.js'
import type { FleetSnapshot } from '../src/client/session-fleet-model.js'

const t = makeTranslate(zh)
const fleetCss = readFileSync(
  resolve(import.meta.dirname, '../src/client/styles/collaboration.css'),
  'utf8',
)

function snapshot(overrides: Partial<FleetSnapshot> = {}): FleetSnapshot {
  return {
    currentId: 'root',
    agents: [
      {
        id: 'root',
        name: 'lead',
        sessionTitle: 'Root task',
        running: true,
        updatedAt: 1_000,
        depth: 0,
        current: true,
        role: 'lead',
        createdAt: 100,
        tokenUsage: { uncachedInputTokens: 600, outputTokens: 200, cacheReadTokens: 150, cacheWriteTokens: 50, total: 1_000 },
        usagePoints: [
          { time: 100, tokens: 400, inputTokens: 300, outputTokens: 50, cacheReadTokens: 50, cacheWriteTokens: 0 },
          { time: 500, tokens: 600, inputTokens: 300, outputTokens: 150, cacheReadTokens: 150, cacheWriteTokens: 0 },
        ],
        contextUsage: { tokens: 20_000, window: 128_000, ratio: 0.156 },
      },
      {
        id: 'child',
        name: '审查员',
        sessionTitle: 'Child task',
        parentId: 'root',
        origin: 'subagent',
        running: true,
        updatedAt: 900,
        depth: 1,
        current: false,
        role: 'teammate',
        createdAt: 200,
        model: 'deepseek/chat',
        tokenUsage: { uncachedInputTokens: 1_000, outputTokens: 300, cacheReadTokens: 150, cacheWriteTokens: 50, total: 1_500 },
        usagePoints: [
          { time: 200, tokens: 700, inputTokens: 450, outputTokens: 150, cacheReadTokens: 100, cacheWriteTokens: 0 },
          { time: 400, tokens: 800, inputTokens: 550, outputTokens: 150, cacheReadTokens: 100, cacheWriteTokens: 0 },
        ],
      },
      {
        id: 'grand',
        name: 'Grandchild',
        sessionTitle: 'Grandchild task',
        parentId: 'child',
        origin: 'subagent',
        running: false,
        updatedAt: 700,
        depth: 2,
        current: false,
        role: 'subagent',
        createdAt: 300,
      },
    ],
    tasks: [
      {
        id: 'task-1',
        kind: 'team',
        title: '检查日志',
        description: '检查最近一小时的日志',
        phase: 'pending',
        rawStatus: 'pending',
        blockedBy: [],
        writeScopes: ['reports/patrol.md'],
        ready: true,
        warnings: [],
        revision: 1,
      },
      {
        id: 'task-2',
        kind: 'team',
        title: '生成报告',
        description: '汇总发现并输出报告',
        phase: 'in_progress',
        rawStatus: 'in_progress',
        ownerId: 'child',
        ownerName: '审查员',
        blockedBy: ['task-1'],
        writeScopes: ['reports/'],
        ready: false,
        warnings: ['write scopes overlap with task-1'],
        revision: 2,
      },
    ],
    events: [
      {
        id: 'delegation-1',
        kind: 'delegation',
        time: 100,
        from: 'root',
        fromName: 'lead',
        to: 'child',
        toName: '审查员',
        mode: 'continuable',
        text: '审查员',
      },
      {
        id: 'message-1',
        kind: 'message',
        time: 300,
        from: 'child',
        fromName: '审查员',
        to: 'root',
        toName: 'lead',
        text: '发现一处问题',
      },
      {
        id: 'task-event-1',
        kind: 'task',
        time: 400,
        from: 'child',
        fromName: '审查员',
        taskId: 'task-2',
        taskStatus: 'in_progress',
        text: '生成报告',
      },
      {
        id: 'report-1',
        kind: 'report',
        time: 500,
        from: 'child',
        fromName: '审查员',
        to: 'root',
        toName: 'lead',
        text: 'complete',
        summary: 'Background subagent child finished.',
        report: 'complete',
        structured: '{"ok":true}',
      },
    ],
    tokenTotal: 2_500,
    costTotal: 0,
    runningCount: 2,
    ...overrides,
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('session fleet cards', () => {
  it('renders all six cards and links token, task, and event selection', () => {
    const onSelectAgent = vi.fn()
    const { container } = render(
      <FleetCards
        t={t}
        snapshot={snapshot()}
        selectedAgentId={undefined}
        onSelectAgent={onSelectAgent}
      />,
    )

    for (const key of [
      'fleet.timeline.title',
      'fleet.token.title',
      'fleet.network.title',
      'fleet.lanes.title',
      'fleet.tasks.title',
      'fleet.events.title',
    ] as const) {
      expect(screen.getByText(t(key))).toBeTruthy()
    }
    expect(screen.getAllByText('1.5k').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('检查日志')).toBeTruthy()
    expect(container.querySelectorAll('.fleet-task-card')).toHaveLength(2)
    expect(container.querySelectorAll('.fleet-timeline-bucket').length).toBeGreaterThan(0)
    expect(container.querySelector('.fleet-row-split .fleet-network-card')).not.toBeNull()
    expect(container.querySelector('.fleet-stack .fleet-lanes-card')).not.toBeNull()
    expect(container.querySelector('.fleet-stack .fleet-tasks-card')).not.toBeNull()
    expect(t('fleet.network.title')).toBe('Agent 关系拓扑')

    const childCard = Array.from(container.querySelectorAll<HTMLElement>('.fleet-agent-card'))
      .find(element => element.textContent?.includes('审查员'))
    expect(childCard).toBeDefined()
    fireEvent.click(childCard as HTMLElement)
    expect(onSelectAgent).toHaveBeenCalledWith('child')

    const reportRow = container.querySelector('.fleet-event-row.is-report')
    expect(reportRow).not.toBeNull()
    fireEvent.click(reportRow as HTMLElement)
    expect(container.querySelector('.fleet-event-detail')?.textContent).toContain('{"ok":true}')

    const messageRow = container.querySelector('.fleet-event-row.is-message')
    expect(messageRow).not.toBeNull()
    fireEvent.click(messageRow as HTMLElement)
    expect(container.querySelector('.fleet-event-detail')?.textContent).toContain('发现一处问题')
  })

  it('filters the network by running state and filters tasks and events by kind', () => {
    const { container } = render(
      <FleetCards
        t={t}
        snapshot={snapshot()}
        selectedAgentId={undefined}
        onSelectAgent={vi.fn()}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: t('fleet.network.runningOnly') }))
    expect(container.querySelector('.fleet-network-canvas')?.textContent).not.toContain('Grandchild task')

    const progressFilter = Array.from(container.querySelectorAll<HTMLButtonElement>('.fleet-tasks-card .fleet-filter-chip'))
      .find(button => button.textContent?.startsWith(t('fleet.tasks.inProgress')))
    expect(progressFilter).toBeDefined()
    fireEvent.click(progressFilter as HTMLButtonElement)
    expect(container.querySelectorAll('.fleet-task-card')).toHaveLength(1)
    expect(container.querySelector('.fleet-task-card')?.textContent).toContain('生成报告')

    const reportFilter = Array.from(container.querySelectorAll<HTMLButtonElement>('.fleet-events-card .fleet-filter-chip'))
      .find(button => button.textContent?.startsWith(t('fleet.events.reports')))
    expect(reportFilter).toBeDefined()
    fireEvent.click(reportFilter as HTMLButtonElement)
    expect(container.querySelectorAll('.fleet-event-row')).toHaveLength(1)
    expect(container.querySelector('.fleet-event-row')?.textContent).toContain('complete')
  })

  it('places task kind and status badges after the task title', () => {
    const { container } = render(
      <FleetCards
        t={t}
        snapshot={snapshot({
          tasks: [{
            id: 'agent-task-1',
            kind: 'agent',
            title: '汇总审核结果',
            description: '',
            phase: 'completed',
            rawStatus: 'completed',
            blockedBy: [],
            writeScopes: [],
            ready: false,
            warnings: [],
            revision: 3,
          }],
        })}
        selectedAgentId={undefined}
        onSelectAgent={vi.fn()}
      />,
    )

    const card = container.querySelector('.fleet-task-card')
    const titleLine = card?.querySelector('.fleet-task-title-line')
    expect(titleLine?.firstElementChild?.textContent).toBe('汇总审核结果')
    expect(titleLine?.children[1]?.classList.contains('fleet-task-top')).toBe(true)
    expect(titleLine?.querySelector('.fleet-task-kind')?.textContent).toBe(t('fleet.tasks.agentWork'))
    expect(titleLine?.querySelector('.fleet-task-status')?.textContent).toBe(t('fleet.tasks.completed'))
    expect(titleLine?.querySelector('.fleet-task-revision')?.textContent).toBe('v3')
  })

  it('shows explicit empty states when no token, task, or event data exists', () => {
    render(
      <FleetCards
        t={t}
        snapshot={snapshot({
          agents: [{
            id: 'root',
            name: 'lead',
            sessionTitle: 'Root task',
            running: false,
            updatedAt: 0,
            depth: 0,
            current: true,
            role: 'lead',
          }],
          tasks: [],
          events: [],
          tokenTotal: 0,
          costTotal: 0,
          runningCount: 0,
        })}
        selectedAgentId={undefined}
        onSelectAgent={vi.fn()}
      />,
    )

    expect(screen.getByText(t('fleet.token.empty'))).toBeTruthy()
    expect(screen.getByText(t('fleet.tasks.empty'))).toBeTruthy()
    expect(screen.getByText(t('fleet.events.empty'))).toBeTruthy()
    expect(screen.getByText(t('fleet.network.noChildren'))).toBeTruthy()
  })

  it('keeps the dashboard rows sized by their primary cards and chains wheel scroll', () => {
    expect(fleetCss).toMatch(/\.fleet-grid\s*\{[\s\S]*display:\s*flex/)
    expect(fleetCss).toMatch(/\.fleet-row\s*\{[\s\S]*display:\s*grid/)
    expect(fleetCss).toMatch(/\.fleet-row\s*\{[\s\S]*grid-template-columns:\s*minmax\(0,\s*2fr\)/)
    expect(fleetCss).toMatch(/\.fleet-row\s*\{[\s\S]*align-items:\s*stretch/)
    expect(fleetCss).not.toMatch(/\.fleet-row > \.fleet-card\s*\{[^}]*height:\s*\d+px/)
    expect(fleetCss).toMatch(/\.fleet-row > \.fleet-token-card\s*\{[\s\S]*contain:\s*size/)
    expect(fleetCss).toMatch(/\.fleet-token-rows\s*\{[\s\S]*overflow-y:\s*auto/)
    expect(fleetCss).toMatch(/\.fleet-row-split\s*\{[\s\S]*display:\s*grid/)
    expect(fleetCss).toMatch(/\.fleet-row-split\s*\{[\s\S]*grid-template-columns:\s*repeat\(2/)
    expect(fleetCss).toMatch(/\.fleet-row-split\s*\{[\s\S]*align-items:\s*stretch/)
    expect(fleetCss).toMatch(/\.fleet-row-split > \.fleet-network-card\s*\{[\s\S]*contain:\s*size/)
    expect(fleetCss).toMatch(/\.fleet-stack\s*\{[\s\S]*flex-direction:\s*column/)
    expect(fleetCss).toMatch(/\.fleet-stack\s*>\s*\.fleet-card\s*\{[\s\S]*flex:\s*none/)
    expect(fleetCss).toMatch(/\.fleet-lanes-scroll\s*\{\s*max-height:\s*288px/)
    expect(fleetCss).toMatch(/\.fleet-task-list\s*\{\s*max-height:\s*560px/)
    expect(fleetCss).toMatch(/\.fleet-task-title-line\s*\{[\s\S]*display:\s*flex/)
    expect(fleetCss).toMatch(/\.fleet-task-title-line \.fleet-task-top\s*\{[\s\S]*flex-wrap:\s*nowrap/)
    expect(fleetCss).not.toMatch(/\.fleet-(?:timeline|token|network|lanes|tasks|events)-card\s*\{[^}]*grid-column/)
    expect(fleetCss).toMatch(/\.fleet-network-scroll[\s\S]*overflow-x:\s*hidden/)
    expect(fleetCss).not.toMatch(/overscroll-behavior:\s*contain/)
    expect(fleetCss).toMatch(/@container fleet-grid \(max-width: 1100px\)[\s\S]*\.fleet-row > \.fleet-token-card[\s\S]*contain:\s*none/)
    expect(fleetCss).toMatch(/\.fleet-event-layout[\s\S]*min-width:\s*0/)
  })
})
