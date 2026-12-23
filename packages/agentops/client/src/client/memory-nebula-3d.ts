/**
 * Flat force-directed layout and ambient dust for the memory nebula.
 *
 * Knowledge points stay on the galactic plane. Shared tags pull them toward
 * small star domains, explicit content references connect them into star
 * chains, and hidden tag anchors keep refreshes on the same overall shape.
 *
 * @module @agentops/dsh-client/memory-nebula-3d
 */

import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force-3d'

import { nodeRadius, type MemoryNebula, type NebulaNode } from './memory-nebula-model.ts'

/** Radius of the ambient dust disc, in world units. */
export const DISC_RADIUS = 900

function rand(seed: number, salt: number): number {
  const value = Math.sin(seed * 12.9898 + salt * 78.233) * 43758.5453
  return value - Math.floor(value)
}

function hash(text: string): number {
  let value = 2166136261
  for (let index = 0; index < text.length; index++) {
    value ^= text.charCodeAt(index)
    value = Math.imul(value, 16777619)
  }
  return Math.abs(value)
}

/** Position and color buffers of the ambient dust field. */
export interface GalaxyDust {
  readonly positions: Float32Array
  readonly colors: Float32Array
}

/**
 * Two-armed galactic disc with Gaussian thickness, in Three.js coordinates.
 * @param count - number of dust points to generate.
 * @param seedOffset - offset applied to the per-point seed.
 * @returns the position and color buffers of the dust field.
 */
export function galaxyDust(count: number, seedOffset = 0): GalaxyDust {
  const positions = new Float32Array(count * 3)
  const colors = new Float32Array(count * 3)
  for (let index = 0; index < count; index++) {
    const seed = index + seedOffset
    const radius = DISC_RADIUS * Math.sqrt(rand(seed, 1))
    const armPhase = radius * 0.006
    const armPick = rand(seed, 2) > 0.5 ? 0 : Math.PI
    const theta = rand(seed, 3) * Math.PI * 2 + armPhase + armPick
    const gaussian = (rand(seed, 4) + rand(seed, 5) + rand(seed, 6) - 1.5)
      * 46 * Math.exp(-radius / (DISC_RADIUS * 0.6))
    positions[index * 3] = Math.cos(theta) * radius
    positions[index * 3 + 1] = gaussian
    positions[index * 3 + 2] = Math.sin(theta) * radius
    const warm = rand(seed, 7) > 0.88
    const brightness = (0.55 + rand(seed, 8) * 0.45) * (1 - radius / (DISC_RADIUS * 2))
    colors[index * 3] = warm ? 0.95 : 0.28 * brightness + 0.28
    colors[index * 3 + 1] = warm ? 0.68 : 0.55 * brightness + 0.32
    colors[index * 3 + 2] = warm ? 0.36 : 1
  }
  return { positions, colors }
}

interface SimNode extends SimulationNodeDatum {
  readonly id: string
  readonly node: NebulaNode | null
  readonly tagCount: number
  readonly anchorX: number
  readonly anchorY: number
  readonly isolated: boolean
}

interface SimLink extends SimulationLinkDatum<SimNode> {
  readonly id: string
  readonly kind: string
  readonly distance: number
  readonly strength: number
}

const TAG_FIELD_RADIUS = 340
const TAG_LINK_DISTANCE = 88
const REFERENCE_LINK_DISTANCE = 112

function seededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

function normalizedTag(tag: string): string {
  return tag.trim().toLocaleLowerCase()
}

function linkDistance(kind: string): number {
  if (kind === 'references') return REFERENCE_LINK_DISTANCE
  if (kind === 'blocks') return 48
  if (kind === 'originated_from') return 86
  if (kind === 'parent') return 72
  if (kind === 'related') return 68
  return 68
}

function linkStrength(kind: string): number {
  if (kind === 'references') return 0.52
  if (kind === 'blocks') return 0.85
  if (kind === 'originated_from') return 0.2
  if (kind === 'parent') return 0.25
  if (kind === 'related') return 0.25
  return 0.25
}

/**
 * Lay out one flat nebula: knowledge points stay on the galactic plane, shared
 * tags pull them into small star domains, and explicit content references
 * connect them into star chains. Task and memory nodes stay on the same plane.
 * @param graph - task, memory and knowledge nodes with their links.
 * @returns the graph with flat world positions.
 */
export function layoutNebula(graph: MemoryNebula): MemoryNebula {
  if (graph.nodes.length === 0) return graph
  const knowledge = graph.nodes.filter(node => node.kind === 'knowledge')
  const tags = new Map<string, { label: string; count: number }>()
  for (const node of knowledge) {
    for (const rawTag of node.tags) {
      const label = rawTag.trim()
      if (label === '') continue
      const key = normalizedTag(label)
      const entry = tags.get(key) ?? { label, count: 0 }
      entry.count += 1
      tags.set(key, entry)
    }
  }
  const clusterTags = [...tags.entries()]
    .filter(([, entry]) => entry.count >= 2)
    .sort(([leftKey, left], [rightKey, right]) => right.count - left.count || leftKey.localeCompare(rightKey))
    .slice(0, 40)
  const golden = Math.PI * (3 - Math.sqrt(5))
  const tagAnchors = new Map<string, { x: number; y: number; count: number }>()
  clusterTags.forEach(([key, entry], index) => {
    const angle = index * golden + 0.25
    const radius = clusterTags.length === 1
      ? 0
      : TAG_FIELD_RADIUS * Math.sqrt((index + 0.5) / clusterTags.length)
    tagAnchors.set(key, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius, count: entry.count })
  })

  const simNodes: SimNode[] = []
  for (const [key, anchor] of tagAnchors) {
    simNodes.push({
      id: `__tag__:${key}`,
      node: null,
      tagCount: anchor.count,
      anchorX: anchor.x,
      anchorY: anchor.y,
      isolated: false,
      x: anchor.x,
      y: anchor.y,
      fx: anchor.x,
      fy: anchor.y,
    })
  }

  const realNodes = new Map<string, SimNode>()
  for (const node of graph.nodes) {
    const seed = hash(node.id)
    const angle = (seed % 360) / 180 * Math.PI
    const isolated = node.kind === 'knowledge' && (node.degree ?? 0) === 0
    const anchorRadius = isolated ? 400 + (seed % 60) : node.kind === 'knowledge' ? 240 + (seed % 120) : 80 + (seed % 160)
    let anchorX = Math.cos(angle) * anchorRadius
    let anchorY = Math.sin(angle) * anchorRadius
    if (node.kind === 'knowledge') {
      const attached = node.tags
        .map(tag => tagAnchors.get(normalizedTag(tag)))
        .filter((value): value is { x: number; y: number; count: number } => value !== undefined)
      if (attached.length > 0) {
        anchorX = attached.reduce((sum, value) => sum + value.x, 0) / attached.length
        anchorY = attached.reduce((sum, value) => sum + value.y, 0) / attached.length
      }
    }
    const jitterAngle = (seed % 997) / 997 * Math.PI * 2
    const jitter = isolated ? 20 : 32
    const simNode: SimNode = {
      id: node.id,
      node,
      tagCount: 0,
      anchorX,
      anchorY,
      isolated,
      x: anchorX + Math.cos(jitterAngle) * jitter,
      y: anchorY + Math.sin(jitterAngle) * jitter,
    }
    simNodes.push(simNode)
    realNodes.set(node.id, simNode)
  }

  const simLinks: SimLink[] = []
  for (const link of graph.links) {
    if (!realNodes.has(link.source) || !realNodes.has(link.target)) continue
    simLinks.push({
      id: link.id,
      kind: link.kind,
      source: link.source,
      target: link.target,
      distance: linkDistance(link.kind),
      strength: linkStrength(link.kind),
    })
  }
  for (const node of knowledge) {
    for (const rawTag of node.tags) {
      const key = normalizedTag(rawTag)
      const tagNode = tagAnchors.get(key)
      if (tagNode === undefined) continue
      simLinks.push({
        id: `tag-link:${node.id}:${key}`,
        kind: 'tag',
        source: node.id,
        target: `__tag__:${key}`,
        distance: TAG_LINK_DISTANCE + Math.sqrt(tagNode.count) * 11,
        strength: 0.18,
      })
    }
  }

  const simulation = forceSimulation<SimNode>(simNodes, 2)
    .randomSource(seededRandom(hash(graph.nodes.map(node => node.id).join('|'))))
    .force('link', forceLink<SimNode, SimLink>(simLinks)
      .id(node => node.id)
      .distance(link => link.distance)
      .strength(link => link.strength))
    .force('charge', forceManyBody<SimNode>()
      .strength(node => node.node === null
        ? -120 - Math.min(180, node.tagCount * 10)
        : node.node.kind === 'knowledge' ? -110 : -82)
      .distanceMax(1600))
    .force('collide', forceCollide<SimNode>()
      .radius(node => node.node === null
        ? 18 + Math.min(42, node.tagCount * 2)
        : nodeRadius(node.node) * 1.4)
      .strength(0.85))
    .force('x', forceX<SimNode>(node => node.anchorX)
      .strength(node => node.node === null ? 0 : node.isolated ? 0.09 : 0.03))
    .force('y', forceY<SimNode>(node => node.anchorY)
      .strength(node => node.node === null ? 0 : node.isolated ? 0.09 : 0.03))
    .force('center', forceCenter<SimNode>(0, 0))
  simulation.stop()
  simulation.tick(280)

  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      const laidOut = realNodes.get(node.id)
      if (laidOut === undefined) return node
      return {
        ...node,
        x: laidOut.x ?? 0,
        y: 0,
        z: laidOut.y ?? 0,
      }
    }),
  }
}
