/**
 * Session cost estimation from the public models.dev price catalogue.
 *
 * The catalogue is fetched in the background and cached in memory for one
 * hour. A small DeepSeek-family fallback keeps the common models priced even
 * before the first fetch completes or when the machine is offline. The result
 * is a reference estimate, not a provider invoice.
 *
 * @module @agentops/dsh-host/model-pricing
 */

const PRICES_URL = 'https://models.dev/api.json'
const CATALOG_TTL_MS = 60 * 60 * 1000
const FAILURE_BACKOFF_MS = 60 * 1000
const FETCH_TIMEOUT_MS = 15_000

/** Token counts from the Session `tokenUsage` projection. */
export interface PriceTokenUsage {
  readonly uncachedInputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
}

/** Resolved provider/model pair from the Session `modelSelection` projection. */
export interface PriceModelSelection {
  readonly provider: string
  readonly model: string
}

/** Per-million-token rates in USD. */
export interface PriceRate {
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
}

/** Parsed models.dev catalogue. */
export interface PriceBook {
  readonly rates: Readonly<Record<string, Readonly<Record<string, PriceRate>>>>
  readonly canonical: Readonly<Record<string, Readonly<Record<string, string>>>>
}

/** Options used by tests to inject the catalogue fetch and clock. */
export interface ModelPricingOptions {
  readonly fetchImpl?: typeof fetch
  readonly now?: () => number
  readonly ttlMs?: number
}

/** Read-only cost estimator shared by Session fleet requests. */
export interface ModelPricingService {
  /** Trigger a background catalogue refresh when the current book is stale. */
  ensure(): void
  /** Estimate cumulative USD cost for one Session, when both usage and a rate exist. */
  estimateUsd(
    usage: PriceTokenUsage | undefined,
    selection: PriceModelSelection | undefined,
  ): number | undefined
  /** Whether a catalogue refresh has completed at least once. */
  ready(): boolean
}

const DEEPSEEK_FALLBACK: PriceBook = {
  rates: {
    deepseek: {
      'deepseek-flash': { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0.15 },
      'deepseek-v4-flash': { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0.15 },
      'deepseek-v4-pro': { input: 0.66, output: 1.98, cacheRead: 0.022, cacheWrite: 0.66 },
    },
  },
  canonical: {},
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function rateNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function lower(value: string): string {
  return value.trim().toLowerCase()
}

function normalizeModelId(value: string): string {
  let model = lower(value)
  const slash = model.lastIndexOf('/')
  if (slash >= 0) model = model.slice(slash + 1)
  model = model.replace(/@[^/]+$/u, '').replace(/:\d+$/u, '')
  model = model.replace(/-(?:\d{8}|\d{6}|\d{4})$/u, '')
  model = model.replace(/-latest$/u, '')
  model = model.replace(/[._]/gu, '-').replace(/-+/gu, '-')
  return model.replace(/^-|-$/gu, '')
}

function familyProvider(model: string): string | undefined {
  const normalized = normalizeModelId(model)
  if (normalized.startsWith('deepseek-')) return 'deepseek'
  if (normalized.startsWith('claude-')) return 'anthropic'
  if (/^(?:gpt-|o[134]-)/u.test(normalized)) return 'openai'
  if (/^(?:gemini-|gemma-)/u.test(normalized)) return 'google'
  if (normalized.startsWith('qwen')) return 'alibaba'
  if (normalized.startsWith('kimi-')) return 'moonshotai'
  if (normalized.startsWith('glm-')) return 'zhipuai'
  if (normalized.startsWith('minimax-')) return 'minimax'
  if (normalized.startsWith('mimo-')) return 'xiaomi'
  return undefined
}

function rateIn(book: PriceBook, provider: string, model: string): PriceRate | undefined {
  return book.rates[lower(provider)]?.[lower(model)]
}

function resolveRate(book: PriceBook, selection: PriceModelSelection): PriceRate | undefined {
  const provider = lower(selection.provider)
  const model = lower(selection.model)
  if (model.includes('deepseek') && model.includes('flash')) {
    const family = rateIn(book, 'deepseek', 'deepseek-flash') ?? rateIn(book, 'deepseek', 'deepseek-v4-flash')
    if (family !== undefined) return family
  }
  if (model.includes('deepseek') && model.includes('pro')) {
    const family = rateIn(book, 'deepseek', 'deepseek-v4-pro')
    if (family !== undefined) return family
  }
  const exact = rateIn(book, provider, model)
  if (exact !== undefined) return exact
  const normalized = normalizeModelId(model)
  const branch = book.rates[provider]
  if (branch !== undefined) {
    for (const [candidate, rate] of Object.entries(branch)) {
      if (normalizeModelId(candidate) === normalized) return rate
    }
  }
  const preferred = familyProvider(model)
  if (preferred !== undefined) {
    const preferredBranch = book.rates[preferred]
    if (preferredBranch !== undefined) {
      for (const [candidate, rate] of Object.entries(preferredBranch)) {
        if (normalizeModelId(candidate) === normalized) return rate
      }
    }
  }
  const matches: PriceRate[] = []
  for (const branchRates of Object.values(book.rates)) {
    for (const [candidate, rate] of Object.entries(branchRates)) {
      if (normalizeModelId(candidate) === normalized) matches.push(rate)
    }
  }
  if (matches.length === 1) return matches[0]
  return undefined
}

/**
 * Parse a models.dev catalogue into per-million-token USD rates.
 * @param value - decoded `https://models.dev/api.json` body.
 * @returns the parsed book, or undefined when the payload has no usable prices.
 */
export function parsePriceBook(value: unknown): PriceBook | undefined {
  if (!isRecord(value)) return undefined
  const rates: Record<string, Record<string, PriceRate>> = {}
  const canonical: Record<string, Record<string, string>> = {}
  let count = 0
  for (const [providerId, provider] of Object.entries(value)) {
    if (!isRecord(provider) || !isRecord(provider.models)) continue
    for (const [modelId, model] of Object.entries(provider.models)) {
      if (!isRecord(model) || !isRecord(model.cost)) continue
      const input = rateNumber(model.cost.input)
      const output = rateNumber(model.cost.output)
      if (input === undefined || output === undefined) continue
      const rate: PriceRate = {
        input,
        output,
        cacheRead: rateNumber(model.cost.cache_read) ?? input,
        cacheWrite: rateNumber(model.cost.cache_write) ?? input,
      }
      const branch = rates[providerId] ?? (rates[providerId] = {})
      branch[modelId] = rate
      if (typeof model.canonical_model_id === 'string' && model.canonical_model_id !== '') {
        const canonicalBranch = canonical[providerId] ?? (canonical[providerId] = {})
        canonicalBranch[modelId] = model.canonical_model_id
      }
      count += 1
    }
  }
  return count === 0 ? undefined : { rates, canonical }
}

/**
 * Create the shared cost estimator. The built-in DeepSeek fallback is
 * available synchronously; the background fetch only enriches it.
 * @param options - optional test transport and clock overrides.
 * @returns the cost service.
 */
export function createModelPricingService(options: ModelPricingOptions = {}): ModelPricingService {
  const fetchImpl = options.fetchImpl ?? fetch
  const now = options.now ?? (() => Date.now())
  const ttlMs = options.ttlMs ?? CATALOG_TTL_MS
  let book: PriceBook = DEEPSEEK_FALLBACK
  let fetchedAt = 0
  let failedAt: number | undefined
  let inflight: Promise<void> | undefined
  let fetched = false

  const ensure = (): void => {
    if (inflight !== undefined) return
    const current = now()
    if (fetched && current - fetchedAt < ttlMs) return
    if (failedAt !== undefined && current - failedAt < FAILURE_BACKOFF_MS) return
    inflight = (async () => {
      try {
        const response = await fetchImpl(PRICES_URL, {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        })
        if (!response.ok) throw new Error(`price catalogue HTTP ${response.status}`)
        const parsed = parsePriceBook(await response.json())
        if (parsed === undefined) throw new Error('price catalogue has no usable rates')
        book = parsed
        fetched = true
        fetchedAt = current
        failedAt = undefined
      } catch (_catalogueUnavailable) {
        failedAt = current
      } finally {
        inflight = undefined
      }
    })()
  }

  return {
    ensure,
    ready: () => fetched,
    estimateUsd(usage, selection) {
      if (usage === undefined || selection === undefined) return undefined
      ensure()
      const rate = resolveRate(book, selection)
      if (rate === undefined) return undefined
      const total = (
        usage.uncachedInputTokens * rate.input
        + usage.outputTokens * rate.output
        + usage.cacheReadTokens * rate.cacheRead
        + usage.cacheWriteTokens * rate.cacheWrite
      ) / 1_000_000
      return Number.isFinite(total) && total >= 0 ? total : undefined
    },
  }
}

function finiteNonNegative(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

/**
 * Read the cumulative token usage projection consumed by cost estimation.
 * @param value - raw `tokenUsage` projection value.
 * @returns normalized token usage, when all four counters are present.
 */
export function priceTokenUsageOf(value: unknown): PriceTokenUsage | undefined {
  if (!isRecord(value)) return undefined
  const uncachedInputTokens = finiteNonNegative(value.uncachedInputTokens)
  const outputTokens = finiteNonNegative(value.outputTokens)
  const cacheReadTokens = finiteNonNegative(value.cacheReadTokens)
  const cacheWriteTokens = finiteNonNegative(value.cacheWriteTokens)
  if (
    uncachedInputTokens === undefined
    || outputTokens === undefined
    || cacheReadTokens === undefined
    || cacheWriteTokens === undefined
  ) return undefined
  return { uncachedInputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }
}

/**
 * Read the last-used or next model selection projection consumed by cost
 * estimation.
 * @param value - raw `modelSelection` projection value.
 * @returns provider and model, when both are present.
 */
export function priceModelSelectionOf(value: unknown): PriceModelSelection | undefined {
  if (!isRecord(value)) return undefined
  const selection = isRecord(value.lastUsed) ? value.lastUsed : isRecord(value.next) ? value.next : undefined
  if (selection === undefined) return undefined
  const provider = typeof selection.provider === 'string' && selection.provider !== '' ? selection.provider : undefined
  const model = typeof selection.model === 'string' && selection.model !== '' ? selection.model : undefined
  if (provider === undefined || model === undefined) return undefined
  return { provider, model }
}
