import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  createModelPricingService,
  parsePriceBook,
  priceModelSelectionOf,
  priceTokenUsageOf,
} from '../src/model-pricing.ts'

void test('parsePriceBook：读取 models.dev 价格并保留 canonical 映射', () => {
  const book = parsePriceBook({
    deepseek: {
      models: {
        'deepseek-flash': {
          cost: { input: 0.15, output: 0.6, cache_read: 0.003 },
          canonical_model_id: 'deepseek/deepseek-flash',
        },
      },
    },
  })
  assert.deepEqual(book?.rates.deepseek?.['deepseek-flash'], {
    input: 0.15,
    output: 0.6,
    cacheRead: 0.003,
    cacheWrite: 0.15,
  })
  assert.equal(book?.canonical.deepseek?.['deepseek-flash'], 'deepseek/deepseek-flash')
})

void test('createModelPricingService：DeepSeek 家族模型在目录拉取前即可估算', () => {
  const pricing = createModelPricingService({
    fetchImpl: async () => { throw new Error('offline') },
  })
  const usage = priceTokenUsageOf({
    uncachedInputTokens: 21_485,
    outputTokens: 2_980,
    cacheReadTokens: 63_744,
    cacheWriteTokens: 0,
  })
  const selection = priceModelSelectionOf({
    lastUsed: { provider: 'workbuddy', model: 'deepseek-v4.1-flash' },
  })
  const usd = pricing.estimateUsd(usage, selection)
  assert.ok(usd !== undefined && usd > 0)
  assert.equal(pricing.ready(), false)
})

void test('createModelPricingService：拉取目录后可按 provider/model 估算', async () => {
  let calls = 0
  const pricing = createModelPricingService({
    fetchImpl: async () => {
      calls += 1
      return new Response(JSON.stringify({
        anthropic: {
          models: {
            'claude-sonnet-4-5': { cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 } },
          },
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
    now: () => 1_000,
  })
  pricing.ensure()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(calls, 1)
  assert.equal(pricing.ready(), true)
  const usage = priceTokenUsageOf({
    uncachedInputTokens: 1_000_000,
    outputTokens: 100_000,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  })
  const usd = pricing.estimateUsd(usage, { provider: 'anthropic', model: 'claude-sonnet-4-5' })
  assert.equal(usd, 4.5)
})
