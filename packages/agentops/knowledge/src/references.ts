/**
 * Content-reference extraction for the knowledge memory projection.
 *
 * A document may point to another readable document through Wiki links,
 * Markdown links, bracketed titles or document ids. Extraction is
 * deterministic and only resolves targets already in the readable set.
 *
 * @module @agentops/dsh-knowledge/references
 */

/** A readable document that an extracted reference can resolve to. */
export interface ReferenceTarget {
  readonly documentId: string
  readonly title: string
}

function normalizeTitle(value: string): string {
  return value.replace(/\s+/g, '').toLocaleLowerCase()
}

function resolveTarget(
  raw: string,
  byId: ReadonlyMap<string, string>,
  byTitle: ReadonlyMap<string, readonly string[]>,
): string[] {
  const cleaned = raw.trim().replace(/^<|>$/g, '')
  if (cleaned === '') return []
  const byIdTarget = byId.get(cleaned.toLocaleLowerCase())
  if (byIdTarget !== undefined) return [byIdTarget]
  const exact = byTitle.get(normalizeTitle(cleaned))
  if (exact !== undefined) return [...exact]
  const slash = cleaned.lastIndexOf('/')
  if (slash >= 0) {
    const tail = byTitle.get(normalizeTitle(cleaned.slice(slash + 1)))
    if (tail !== undefined) return [...tail]
  }
  return []
}

/**
 * Extract the readable document ids referenced by one document.
 *
 * Wiki links (including `[[type/page-title]]`), Markdown links, backticked
 * ids, bracketed titles and plain title mentions resolve against the supplied
 * readable targets. Self-references are ignored.
 * @param text - the document content, including all indexed chunks.
 * @param selfId - the document's own id, excluded from the result.
 * @param targets - readable documents that references may resolve to.
 * @returns referenced document ids sorted deterministically.
 */
export function extractDocumentReferences(
  text: string,
  selfId: string,
  targets: readonly ReferenceTarget[],
): string[] {
  const byId = new Map<string, string>()
  const byTitle = new Map<string, string[]>()
  for (const target of targets) {
    if (target.documentId === selfId) continue
    byId.set(target.documentId.toLocaleLowerCase(), target.documentId)
    const key = normalizeTitle(target.title)
    if (key === '') continue
    const existing = byTitle.get(key)
    if (existing === undefined) byTitle.set(key, [target.documentId])
    else existing.push(target.documentId)
  }

  const found = new Set<string>()
  const addRaw = (raw: string): void => {
    for (const id of resolveTarget(raw, byId, byTitle)) {
      if (id !== selfId) found.add(id)
    }
  }

  for (const match of text.matchAll(/\[\[([^\]|#\n]+)(?:[|#][^\]]*)?\]\]/g)) {
    const target = match[1]?.trim() ?? ''
    if (target === '') continue
    addRaw(target)
    const slash = target.lastIndexOf('/')
    if (slash >= 0) addRaw(target.slice(slash + 1))
  }
  for (const match of text.matchAll(/\[[^\]\n]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const target = match[1]?.trim() ?? ''
    if (target === '') continue
    const withoutAnchor = target.replace(/^<|>$/g, '').split('#', 1)[0]?.replace(/\.md$/i, '') ?? ''
    addRaw(target)
    addRaw(withoutAnchor)
    const slash = withoutAnchor.lastIndexOf('/')
    if (slash >= 0) addRaw(withoutAnchor.slice(slash + 1))
  }
  for (const match of text.matchAll(/`([^`\n]+)`/g)) addRaw(match[1] ?? '')
  for (const match of text.matchAll(/《([^《》\n]+)》/g)) addRaw(match[1] ?? '')

  const normalized = normalizeTitle(text)
  for (const [titleKey, ids] of byTitle) {
    if (titleKey.length < 4 || !normalized.includes(titleKey)) continue
    for (const id of ids) found.add(id)
  }
  return [...found].sort()
}
