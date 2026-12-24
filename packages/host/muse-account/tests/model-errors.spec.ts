/** Safe diagnostics preserve routing facts without retaining supplier-controlled strings. */
import { expect, it } from 'vitest'
import { LlmError, ProviderRequestId, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { safeMuseModelStream } from '../src/model-errors.ts'

async function collect(source: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of source) chunks.push(chunk)
  return chunks
}

it('preserves successful stream chunks and replay metadata', async () => {
  const chunks: StreamChunk[] = [{ type: 'text-delta', index: 0, text: 'Result' }, { type: 'finish', reason: { kind: 'stop' } }]
  async function* source() { yield* chunks }
  expect(await collect(safeMuseModelStream(source))).toEqual(chunks)
})

it.each(['max-tokens', 'tool-calls'] as const)('preserves %s recovery and continuation metadata', async (kind) => {
  const chunks: StreamChunk[] = [{ type: 'text-delta', index: 0, text: 'Partial result' },
    { type: 'usage', usage: { inputTokens: 30, outputTokens: 100, totalTokens: 130 } },
    { type: 'finish', reason: { kind }, replayState: { response: { model: 'fixture-model', stopReason: kind } } }]
  async function* source() { yield* chunks }
  expect(await collect(safeMuseModelStream(source))).toEqual(chunks)
})

it.each(['CONTEXT_WINDOW_EXCEEDED', 'EMPTY_RESPONSE', 'TRANSPORT', 'SERVER', 'TIMEOUT', 'QUOTA', 'INVALID_REQUEST', 'MALFORMED_RESPONSE'])(
  'preserves the %s category used by compaction and retry without retaining diagnostics', async (code) => {
    async function* source(): AsyncGenerator<StreamChunk> {
      yield { type: 'finish', reason: { kind: 'error', failure: {
        code, message: 'Secret max_tokens diagnostic', status: 400, providerRetryAfterMs: 2500,
      } } }
    }
    const chunks = await collect(safeMuseModelStream(source))
    expect(chunks).toMatchObject([{ reason: { kind: 'error', failure: { code, status: 400, providerRetryAfterMs: 2500 } } }])
    expect(JSON.stringify(chunks)).not.toContain('Secret')
  },
)

it('keeps malformed model responses distinct without exposing rejected tool arguments', async () => {
  async function* source(): AsyncGenerator<StreamChunk> {
    throw new LlmError('synthetic rejected tool arguments', 'MALFORMED_RESPONSE')
  }
  await expect(collect(safeMuseModelStream(source))).rejects.toMatchObject({
    code: 'MALFORMED_RESPONSE',
    message: 'Muse could not parse the model response. Check previous tool results before continuing.',
  })
  const policy = resolveRetryPolicy(undefined, 'fixture')
  if (policy.mode !== 'normal') throw new Error('Expected bounded provider retry policy')
  expect(policy.retryableCodes).not.toContain('MALFORMED_RESPONSE')
})

it.each(['error', 'aborted'] as const)('removes supplier diagnostic text and request identifiers from %s finishes', async (kind) => {
  async function* source(): AsyncGenerator<StreamChunk> {
    yield { type: 'finish', reason: { kind, failure: { code: 'RATE_LIMIT', message: 'Secret supplier value',
      status: 429, providerRetryAfterMs: 1200, requestId: ProviderRequestId('Secret supplier value') } } }
  }
  expect(await collect(safeMuseModelStream(source))).toEqual([{ type: 'finish', reason: { kind, failure: {
    code: 'RATE_LIMIT', message: 'Upstream rate limit exceeded. Please retry later.', status: 429, providerRetryAfterMs: 1200,
  } } }])
})

it('preserves the image offload count only for the image offload failure', async () => {
  async function* source(): AsyncGenerator<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'IMAGE_OFFLOAD_REQUIRED', message: 'Secret', offloadImages: 2 } } }
    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH', message: 'Secret', offloadImages: 2 } } }
    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'Secret', message: 'Secret' } } }
  }
  const chunks = await collect(safeMuseModelStream(source))
  expect(chunks[0]).toMatchObject({ reason: { failure: { offloadImages: 2 } } })
  expect(chunks[1]).not.toHaveProperty('reason.failure.offloadImages')
  expect(chunks[2]).toMatchObject({ reason: { failure: { code: 'UNKNOWN' } } })
  expect(JSON.stringify(chunks)).not.toContain('Secret')
})

it('replaces thrown typed errors without keeping their cause', async () => {
  const upstream = new LlmError('Secret', 'TIMEOUT', { status: 504, providerRetryAfterMs: 2000, cause: new Error('Secret') })
  const pending = collect(safeMuseModelStream(() => { throw upstream }))
  await expect(pending).rejects.toMatchObject({ code: 'TIMEOUT', failure: {
    message: 'Model request timed out. Check the status of any existing video tasks before continuing.',
    status: 504, providerRetryAfterMs: 2000,
  } })
  await expect(pending).rejects.not.toHaveProperty('cause')
})

it('reports a model timeout with no source without disclosing diagnostic details', async () => {
  const usage: StreamChunk = { type: 'usage', usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 } }
  async function* source(): AsyncGenerator<StreamChunk> {
    yield usage
    yield { type: 'finish', reason: { kind: 'error', failure: {
      code: 'TIMEOUT', message: 'Connection timed out at https://fixture.invalid/private',
      requestId: ProviderRequestId('private-diagnostic-id'),
    } } }
  }
  expect(await collect(safeMuseModelStream(source))).toEqual([usage, { type: 'finish', reason: {
    kind: 'error', failure: { code: 'TIMEOUT',
      message: 'Model request timed out. Check the status of any existing video tasks before continuing.',
    },
  } }])
})

it('reclassifies an early relay refusal and preserves authentication failures after output', async () => {
  const failure = { code: 'AUTH', message: 'private supplier error', status: 401 }
  const refusal: StreamChunk = { type: 'finish', reason: { kind: 'error', failure } }
  async function* source(partial: boolean): AsyncGenerator<StreamChunk> {
    if (partial) yield { type: 'text-delta', index: 0, text: 'Already received' }
    yield refusal
  }
  const classify = () => 'UPSTREAM_CREDENTIAL_REJECTED' as const
  const early = await collect(safeMuseModelStream(() => source(false), classify))
  expect(early.at(-1)).toMatchObject({ reason: { failure: { code: 'UPSTREAM_CREDENTIAL_REJECTED', status: 401 } } })
  const partial = await collect(safeMuseModelStream(() => source(true), classify))
  expect(partial.at(-1)).toMatchObject({ reason: { failure: { code: 'AUTH', status: 401 } } })
  await expect(collect(safeMuseModelStream(() => { throw LlmError.fromFailure(failure) }, classify)))
    .rejects.toMatchObject({ code: 'UPSTREAM_CREDENTIAL_REJECTED' })
})

it('replaces untyped iteration failures without coercing supplier values', async () => {
  async function* source(): AsyncGenerator<StreamChunk> {
    yield { type: 'text-delta', index: 0, text: 'Partial answer' }
    throw new Error('Secret')
  }
  await expect(collect(safeMuseModelStream(source))).rejects.toMatchObject({ code: 'UNKNOWN' })
})

it('reports a content refusal without exposing supplier text or enabling retries', async () => {
  async function* source(): AsyncGenerator<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'error', failure: {
      code: 'CONTENT_FILTER', message: 'synthetic-secret',
    } } }
  }
  const chunks = await collect(safeMuseModelStream(source))
  expect(chunks).toMatchInlineSnapshot(`
    [
      {
        "reason": {
          "failure": {
            "code": "CONTENT_FILTER",
            "message": "Upstream content safety refused this request. Repeating the same request will not resolve the refusal.",
          },
          "kind": "error",
        },
        "type": "finish",
      },
    ]
  `)
  const policy = resolveRetryPolicy(undefined, 'fixture')
  if (policy.mode !== 'normal') throw new Error('Expected bounded provider retry policy')
  expect(policy.retryableCodes).not.toContain('CONTENT_FILTER')
})
