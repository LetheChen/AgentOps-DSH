/**
 * Project the Session list into the Agent schedule family shown by a Session's
 * Collaboration view.
 *
 * The family is rooted at the current Session's topmost listed ancestor, so a
 * child Session still sees its parent and sibling agents. The projection is
 * pure and performs no network reads.
 *
 * @module @agentops/dsh-client/session-collaboration-family
 */

/** Minimal Session summary fields consumed by the family projection. */
export interface SessionFamilySummary {
  readonly id: string
  readonly displayTitle: string
  readonly parentId?: string
  readonly origin?: 'subagent'
  readonly running: boolean
  readonly updatedAt: number
  readonly projectionValues?: object
}

/** Session list fields required to derive one Agent family. */
export interface SessionFamilyList<Id extends string = string> {
  readonly ids: readonly Id[]
  readonly byId: Readonly<Record<Id, SessionFamilySummary>>
  /** Full projection values; `subagentCatalog` records sibling dispatch order. */
  readonly projectionsBySession?: Readonly<Record<Id, { readonly values: object }>>
}

/** One Agent card in a Session's Collaboration view. */
export interface SessionAgentNode {
  readonly id: string
  readonly title: string
  readonly parentId?: string
  readonly origin?: 'subagent'
  readonly running: boolean
  readonly updatedAt: number
  readonly depth: number
  readonly current: boolean
  readonly projectionValues?: object
}

/** Projected Agent family for one Session. */
export interface SessionAgentFamily {
  readonly currentId: string
  readonly nodes: readonly SessionAgentNode[]
}

function summaryOf<Id extends string>(
  list: SessionFamilyList<Id>,
  id: string,
): SessionFamilySummary | undefined {
  return (list.byId as Readonly<Record<string, SessionFamilySummary>>)[id]
}

function orderedSessionIds<Id extends string>(list: SessionFamilyList<Id>): string[] {
  const ordered: string[] = []
  const seen = new Set<string>()
  for (const id of list.ids) {
    if (summaryOf(list, id) === undefined || seen.has(id)) continue
    seen.add(id)
    ordered.push(id)
  }
  for (const id of Object.keys(list.byId)) {
    if (seen.has(id)) continue
    seen.add(id)
    ordered.push(id)
  }
  return ordered
}

function dispatchOrderOf<Id extends string>(
  list: SessionFamilyList<Id>,
  parentId: string,
): ReadonlyMap<string, number> {
  const projections = list.projectionsBySession as
    Readonly<Record<string, { readonly values: object }>> | undefined
  const values = projections?.[parentId]?.values
    ?? summaryOf(list, parentId)?.projectionValues
  if (values === undefined) return new Map()
  const catalog = (values as Record<string, unknown>).subagentCatalog
  if (!Array.isArray(catalog)) return new Map()
  const order = new Map<string, number>()
  for (const entry of catalog) {
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as Record<string, unknown>
    const id = record.id
    const createdAt = record.createdAt
    if (typeof id === 'string' && typeof createdAt === 'number' && Number.isFinite(createdAt)) {
      order.set(id, createdAt)
    }
  }
  return order
}

function rootOf<Id extends string>(list: SessionFamilyList<Id>, currentId: string): string {
  let root = currentId
  const seen = new Set<string>([root])
  while (true) {
    const parentId = summaryOf(list, root)?.parentId
    if (parentId === undefined || summaryOf(list, parentId) === undefined || seen.has(parentId)) return root
    seen.add(parentId)
    root = parentId
  }
}

/**
 * Derive the Agent schedule family for one Session.
 * @param list - current Session list snapshot.
 * @param currentId - Session whose Collaboration view is open.
 * @returns the visible family in breadth-first order, always including the current Session.
 */
export function buildSessionAgentFamily<Id extends string>(
  list: SessionFamilyList<Id>,
  currentId: Id,
): SessionAgentFamily {
  const current = summaryOf(list, currentId)
  if (current === undefined) {
    return {
      currentId,
      nodes: [{
        id: currentId,
        title: currentId,
        running: false,
        updatedAt: 0,
        depth: 0,
        current: true,
      }],
    }
  }

  const ordered = orderedSessionIds(list)
  const children = new Map<string, string[]>()
  for (const id of ordered) {
    const parentId = summaryOf(list, id)?.parentId
    if (parentId === undefined || summaryOf(list, parentId) === undefined) continue
    const siblings = children.get(parentId)
    if (siblings === undefined) children.set(parentId, [id])
    else siblings.push(id)
  }
  for (const [parentId, siblings] of children) {
    const order = dispatchOrderOf(list, parentId)
    siblings.sort((left, right) =>
      (order.get(left) ?? Number.MAX_SAFE_INTEGER) - (order.get(right) ?? Number.MAX_SAFE_INTEGER))
  }

  const rootId = rootOf(list, currentId)
  const nodes: SessionAgentNode[] = []
  const visited = new Set<string>()
  const queue: { readonly id: string; readonly depth: number }[] = [{ id: rootId, depth: 0 }]
  for (let index = 0; index < queue.length; index += 1) {
    const item = queue[index]
    if (item === undefined || visited.has(item.id)) continue
    const summary = summaryOf(list, item.id)
    if (summary === undefined) continue
    visited.add(item.id)
    nodes.push({
      id: summary.id,
      title: summary.displayTitle,
      ...(summary.parentId === undefined ? {} : { parentId: summary.parentId }),
      ...(summary.origin === undefined ? {} : { origin: summary.origin }),
      running: summary.running,
      updatedAt: summary.updatedAt,
      depth: item.depth,
      current: summary.id === currentId,
      ...(summary.projectionValues === undefined ? {} : { projectionValues: summary.projectionValues }),
    })
    for (const childId of children.get(summary.id) ?? []) {
      if (!visited.has(childId)) queue.push({ id: childId, depth: item.depth + 1 })
    }
  }

  if (!visited.has(currentId)) {
    nodes.push({
      id: current.id,
      title: current.displayTitle,
      ...(current.parentId === undefined ? {} : { parentId: current.parentId }),
      ...(current.origin === undefined ? {} : { origin: current.origin }),
      running: current.running,
      updatedAt: current.updatedAt,
      depth: 0,
      current: true,
      ...(current.projectionValues === undefined ? {} : { projectionValues: current.projectionValues }),
    })
  }

  return { currentId, nodes }
}
