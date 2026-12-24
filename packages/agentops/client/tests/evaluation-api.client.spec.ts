import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  EvaluationRequestError,
  EvaluationResponseError,
  loadEvaluationOverview,
} from '../src/client/evaluation-api.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

function response(body: string, status: number): Response {
  return new Response(body, { status })
}

describe('evaluation API', () => {
  it('reports a missing evaluation route without leaking a JSON parser error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response('not found', 404)))

    await expect(loadEvaluationOverview()).rejects.toMatchObject({
      name: 'EvaluationRequestError',
      status: 404,
    })
  })

  it('retains the HTTP status for a non-JSON server failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response('unavailable', 503)))

    try {
      await loadEvaluationOverview()
      throw new Error('expected request to fail')
    } catch (reason) {
      expect(reason).toBeInstanceOf(EvaluationRequestError)
      if (reason instanceof EvaluationRequestError) expect(reason.status).toBe(503)
    }
  })

  it('rejects an invalid successful response as a response error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response('{', 200)))

    try {
      await loadEvaluationOverview()
      throw new Error('expected parsing to fail')
    } catch (reason) {
      expect(reason).toBeInstanceOf(EvaluationResponseError)
      if (reason instanceof Error) expect(reason.cause).toBeInstanceOf(SyntaxError)
    }
  })
})
