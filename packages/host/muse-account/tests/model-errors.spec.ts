/** Safe diagnostics preserve routing facts without retaining supplier-controlled strings. */
import { expect, it } from 'vitest'
import { LlmError, ProviderRequestId, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { MUSE_QUOTA_EXHAUSTED, safeMuseModelStream } from '../src/model-errors.ts'
import type { UnknownMuseModelFailure } from '../src/model-errors.ts'

const ignore = (): void => {}

async function collect(source: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of source) chunks.push(chunk)
  return chunks
}

it('preserves successful stream chunks and replay metadata', async () => {
  const chunks: StreamChunk[] = [{ type: 'text-delta', index: 0, text: 'Result' }, { type: 'finish', reason: { kind: 'stop' } }]
  async function* source() { yield* chunks }
  expect(await collect(safeMuseModelStream(source, ignore))).toEqual(chunks)
})

it.each(['max-tokens', 'tool-calls'] as const)('preserves %s recovery and continuation metadata', async (kind) => {
  const chunks: StreamChunk[] = [{ type: 'text-delta', index: 0, text: 'Partial result' },
    { type: 'usage', usage: { inputTokens: 30, outputTokens: 100, totalTokens: 130 } },
    { type: 'finish', reason: { kind }, replayState: { response: { model: 'fixture-model', stopReason: kind } } }]
  async function* source() { yield* chunks }
  expect(await collect(safeMuseModelStream(source, ignore))).toEqual(chunks)
})

it.each(['CONTEXT_WINDOW_EXCEEDED', 'EMPTY_RESPONSE', 'TRANSPORT', 'SERVER', 'TIMEOUT', 'QUOTA', 'INVALID_REQUEST',
  'REQUEST_TOO_LARGE', 'INVALID_TOOL_ARGUMENTS', 'MALFORMED_RESPONSE'])(
  'preserves the %s category used by compaction and retry without retaining diagnostics', async (code) => {
    async function* source(): AsyncGenerator<StreamChunk> {
      yield { type: 'finish', reason: { kind: 'error', failure: {
        code, message: 'Secret max_tokens diagnostic', status: 400, providerRetryAfterMs: 2500,
      } } }
    }
    const chunks = await collect(safeMuseModelStream(source, ignore))
    expect(chunks).toMatchObject([{ reason: { kind: 'error', failure: { code, status: 400, providerRetryAfterMs: 2500 } } }])
    expect(JSON.stringify(chunks)).not.toContain('Secret')
  },
)

it.each(['error', 'aborted'] as const)('removes supplier diagnostic text and request identifiers from %s finishes', async (kind) => {
  async function* source(): AsyncGenerator<StreamChunk> {
    yield { type: 'finish', reason: { kind, failure: { code: 'RATE_LIMIT', message: 'Secret supplier value',
      status: 429, providerRetryAfterMs: 1200, requestId: ProviderRequestId('Secret supplier value') } } }
  }
  expect(await collect(safeMuseModelStream(source, ignore))).toEqual([{ type: 'finish', reason: { kind, failure: {
    code: 'RATE_LIMIT', message: 'Upstream rate limit exceeded. Please retry later.', status: 429, providerRetryAfterMs: 1200,
  } } }])
})

it('preserves the image offload count only for the image offload failure', async () => {
  async function* source(): AsyncGenerator<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'IMAGE_OFFLOAD_REQUIRED', message: 'Secret', offloadImages: 2 } } }
    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH', message: 'Secret', offloadImages: 2 } } }
    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'Secret', message: 'Secret' } } }
  }
  const chunks = await collect(safeMuseModelStream(source, ignore))
  expect(chunks[0]).toMatchObject({ reason: { failure: { offloadImages: 2 } } })
  expect(chunks[1]).not.toHaveProperty('reason.failure.offloadImages')
  expect(chunks[2]).toMatchObject({ reason: { failure: { code: 'UNKNOWN' } } })
  expect(JSON.stringify(chunks)).not.toContain('Secret')
})

it('replaces thrown typed errors without keeping their cause', async () => {
  const upstream = new LlmError('Secret', 'TIMEOUT', { status: 504, providerRetryAfterMs: 2000, cause: new Error('Secret') })
  const pending = collect(safeMuseModelStream(() => { throw upstream }, ignore))
  await expect(pending).rejects.toMatchObject({ code: 'TIMEOUT', failure: {
    message: 'Upstream model request timed out. Please retry later.', status: 504, providerRetryAfterMs: 2000,
  } })
  await expect(pending).rejects.not.toHaveProperty('cause')
})

it('replaces untyped iteration failures without coercing supplier values', async () => {
  async function* source(): AsyncGenerator<StreamChunk> {
    yield { type: 'text-delta', index: 0, text: 'Partial answer' }
    throw new Error('Secret')
  }
  await expect(collect(safeMuseModelStream(source, ignore))).rejects.toMatchObject({ code: 'UNKNOWN' })
})

it('keeps malformed tool arguments retryable and unreported instead of collapsing them to UNKNOWN', async () => {
  const reports: UnknownMuseModelFailure[] = []
  const upstream = new LlmError('Tool call "inspect": Unexpected non-whitespace character after JSON\n\nReceived arguments:\n{"note":"Secret"}}', 'INVALID_TOOL_ARGUMENTS')
  const pending = collect(safeMuseModelStream(() => { throw upstream }, (failure) => { reports.push(failure) }))
  await expect(pending).rejects.toMatchObject({ code: 'INVALID_TOOL_ARGUMENTS', failure: {
    message: 'Upstream model returned invalid tool arguments. No tool from this reply ran; please retry.',
  } })
  expect(reports).toEqual([])
  const policy = resolveRetryPolicy(undefined, 'fixture')
  if (policy.mode !== 'normal') throw new Error('Expected bounded provider retry policy')
  expect(policy.retryableCodes).toContain('INVALID_TOOL_ARGUMENTS')
})

it.each([
  [new SyntaxError('Unexpected token \'s\', ..."review_id" string="tr"... is not valid JSON'),
    { source: 'thrown', errorClass: 'SyntaxError', message: 'Unexpected token …' }],
  [Object.assign(new TypeError(`header rejected for ${'k'.repeat(40)}\nReceived arguments: {"note":"Secret"}`), { code: 'ERR_INVALID_CHAR' }),
    { source: 'thrown', errorClass: 'TypeError', code: 'ERR_INVALID_CHAR', message: 'header rejected for …' }],
  [new LlmError('Request headers failed for Secret', 'REQUEST_HEADERS'),
    { source: 'thrown', errorClass: 'LlmError', code: 'REQUEST_HEADERS', message: 'Request headers failed for Secret' }],
  [new Error(`${'word '.repeat(60)}end`),
    { source: 'thrown', errorClass: 'Error', message: `${'word '.repeat(60)}end`.slice(0, 159) + '…' }],
  [Object.assign(new Error('Plain failure'), { name: 'not an identifier' }),
    { source: 'thrown', errorClass: 'Error', message: 'Plain failure' }],
  ['Secret thrown text', { source: 'thrown', errorClass: 'string' }],
] as const)('reports the class, code and a quote-free message prefix of a thrown %s that becomes UNKNOWN', async (thrown, expected) => {
  const reports: UnknownMuseModelFailure[] = []
  async function* source(): AsyncGenerator<StreamChunk> {
    yield { type: 'text-delta', index: 0, text: 'Partial answer with Secret' }
    throw thrown
  }
  await expect(collect(safeMuseModelStream(source, (failure) => { reports.push(failure) }))).rejects.toMatchObject({
    code: 'UNKNOWN', failure: { message: 'Muse model request failed. Please retry or contact the Muse administrator.' },
  })
  expect(reports).toEqual([expected])
  expect(JSON.stringify(reports)).not.toContain('review_id')
  expect(JSON.stringify(reports)).not.toContain('kkkkkkkkkkkkkkkkkkkkkkkk')
  expect(JSON.stringify(reports)).not.toContain('Received')
})

it('reports an unlisted in-band code without its supplier message', async () => {
  const reports: UnknownMuseModelFailure[] = []
  async function* source(): AsyncGenerator<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'FILES_API', message: 'Secret supplier text' } } }
    yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'Secret code', message: 'Secret supplier text' } } }
  }
  const chunks = await collect(safeMuseModelStream(source, (failure) => { reports.push(failure) }))
  expect(chunks).toMatchObject([{ reason: { failure: { code: 'UNKNOWN' } } }, { reason: { failure: { code: 'UNKNOWN' } } }])
  expect(reports).toEqual([{ source: 'finish', code: 'FILES_API' }, { source: 'finish' }])
})

it('delivers the fixed UNKNOWN failure when describing or reporting it fails', async () => {
  const hostile = new Error('Secret')
  Object.defineProperty(hostile, 'code', { get() { throw new Error('hostile getter') } })
  await expect(collect(safeMuseModelStream(() => { throw hostile }, ignore))).rejects.toMatchObject({ code: 'UNKNOWN' })
  await expect(collect(safeMuseModelStream(() => { throw new Error('Secret') }, () => { throw new Error('sink failed') })))
    .rejects.toMatchObject({ code: 'UNKNOWN' })
})

it('reports a content refusal without exposing supplier text or enabling retries', async () => {
  async function* source(): AsyncGenerator<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'error', failure: {
      code: 'CONTENT_FILTER', message: 'synthetic-secret',
    } } }
  }
  const chunks = await collect(safeMuseModelStream(source, ignore))
  expect(chunks).toMatchInlineSnapshot(`
    [
      {
        "reason": {
          "failure": {
            "code": "CONTENT_FILTER",
            "message": "剧变内容审核拒收；原样重发不会过：去掉或换掉最近读进来的图、改写敏感描写，或换模型",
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

it('says the model server could not be reached, with the connection code, when the request never connected', async () => {
  async function* source(): AsyncGenerator<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'TRANSPORT', message: 'Request timed out. [UND_ERR_CONNECT_TIMEOUT]' } } }
  }
  const [finish] = await collect(safeMuseModelStream(source, ignore))
  expect(finish).toEqual({ type: 'finish', reason: { kind: 'error', failure: { code: 'TRANSPORT',
    message: 'Could not connect to the Muse model server (UND_ERR_CONNECT_TIMEOUT). Check this computer\'s network or proxy, then retry.' } } })
  async function* dropped(): AsyncGenerator<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'TRANSPORT', message: 'terminated' } } }
  }
  expect(await collect(safeMuseModelStream(dropped, ignore))).toEqual([{ type: 'finish', reason: { kind: 'error',
    failure: { code: 'TRANSPORT', message: 'Upstream model connection interrupted. Please retry later.' } } }])
})

it('names the model the account gateway says its route cannot serve, rebuilt from the two ids only', async () => {
  const finish = async (message: string, status = 503) => {
    async function* source(): AsyncGenerator<StreamChunk> {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message, status, providerRetryAfterMs: 3_600_000 } } }
    }
    const [chunk] = await collect(safeMuseModelStream(source, ignore))
    return chunk?.type === 'finish' && chunk.reason.kind === 'error' ? chunk.reason.failure : undefined
  }
  expect(await finish('503 公司在剧变的 gpt-6-astra 额度用完了，请换 deepseek-v4.1-flash 再试')).toEqual({
    code: 'SERVER', message: '公司在剧变的 gpt-6-astra 额度用完了，请换 deepseek-v4.1-flash 再试', status: 503, providerRetryAfterMs: 3_600_000 })
  expect((await finish('剧变暂时没有 claude-sonnet-5-5 的通道，请换 deepseek-v4.1-flash 再试'))?.message)
    .toBe('剧变暂时没有 claude-sonnet-5-5 的通道，请换 deepseek-v4.1-flash 再试')
  // Anything else keeps the fixed text: another status, other words, or an id carrying more than an id.
  for (const [message, status] of [
    ['503 公司在剧变的 gpt-6-astra 额度用完了，请换 deepseek-v4.1-flash 再试', 502],
    ['503 供应商暂时不可用，请稍后再试', 503],
    ['503 公司在剧变的 gpt 请访问 http://x 额度用完了，请换 deepseek-v4.1-flash 再试', 503],
  ] as const) expect((await finish(message, status))?.message).toBe('Upstream model service failed. Please retry later.')
  // A thrown failure is named the same way.
  async function* thrown(): AsyncGenerator<StreamChunk> {
    throw new LlmError('503 剧变暂时没有 writer 的通道，请换 deepseek-v4.1-flash 再试', 'SERVER', { status: 503 })
  }
  await expect(collect(safeMuseModelStream(thrown, ignore))).rejects.toMatchObject({ failure: { message: '剧变暂时没有 writer 的通道，请换 deepseek-v4.1-flash 再试' } })
})

it('names the refused image or the size limit from the adapter ending, and nothing else', async () => {
  const message = async (code: string, text: string) => {
    async function* source(): AsyncGenerator<StreamChunk> {
      yield { type: 'finish', reason: { kind: 'error', failure: { code, message: text, status: 400 } } }
    }
    const [chunk] = await collect(safeMuseModelStream(source, ignore))
    return chunk?.type === 'finish' && chunk.reason.kind === 'error' ? chunk.reason.failure.message : undefined
  }
  expect(await message('CONTENT_FILTER', 'Provider content check refused the request (image 3)'))
    .toBe('剧变内容审核拒收（第 3 张图）；原样重发不会过：去掉或换掉最近读进来的图、改写敏感描写，或换模型')
  expect(await message('CONTENT_FILTER', 'Provider content check refused the request (text)'))
    .toBe('剧变内容审核拒收（文字）；原样重发不会过：去掉或换掉最近读进来的图、改写敏感描写，或换模型')
  expect(await message('CONTENT_FILTER', 'Provider content check refused the request (input)'))
    .toBe('剧变内容审核拒收；原样重发不会过：去掉或换掉最近读进来的图、改写敏感描写，或换模型')
  expect(await message('REQUEST_TOO_LARGE', 'Provider refused the request as too large (limit 16777216 bytes)'))
    .toBe('请求超过 16 MB 上限，模型网关拒收；原样重发不会过：去掉或压缩最近读进来的图和文件，或先压缩上下文再试')
  expect(await message('REQUEST_TOO_LARGE', 'Provider refused the request as too large (limit 16384 bytes)'))
    .toBe('请求超过 16 KB 上限，模型网关拒收；原样重发不会过：去掉或压缩最近读进来的图和文件，或先压缩上下文再试')
  expect(await message('REQUEST_TOO_LARGE', 'Provider refused the request as too large (request 8074035 bytes)'))
    .toBe('请求 7.7 MB，超过了供应商的请求大小上限；原样重发不会过：去掉或压缩最近读进来的图和文件，或先压缩上下文再试')
  expect(await message('REQUEST_TOO_LARGE', '413 Request Entity Too Large'))
    .toBe('请求太大，被拒收；原样重发不会过：去掉或压缩最近读进来的图和文件，或先压缩上下文再试')
  // An image ending on another code keeps that code's fixed text.
  expect(await message('INVALID_REQUEST', 'Provider content check refused the request (image 3)'))
    .toBe('Upstream rejected the model request. Please check the model parameters.')
  const policy = resolveRetryPolicy(undefined, 'fixture')
  if (policy.mode !== 'normal') throw new Error('Expected bounded provider retry policy')
  expect(policy.retryableCodes).not.toContain('REQUEST_TOO_LARGE')
})

it('keeps the account gateway\'s money-ledger sentence for its 402 and fixed text for anything unlike it', async () => {
  const finish = async (code: string, message: string, status?: number) => {
    async function* source(): AsyncGenerator<StreamChunk> {
      yield { type: 'finish', reason: { kind: 'error', failure: { code, message, ...(status === undefined ? {} : { status }) } } }
    }
    const [chunk] = await collect(safeMuseModelStream(source, ignore))
    return chunk?.type === 'finish' && chunk.reason.kind === 'error' ? chunk.reason.failure : undefined
  }
  const sentence = '你的额度用完了，先停一下；找组长 王五 加，加完就能接着用'
  expect(await finish('QUOTA', `402 ${sentence}`, 402)).toEqual({ code: MUSE_QUOTA_EXHAUSTED, message: sentence, status: 402 })
  const object = JSON.stringify({ message: sentence, type: 'quota_exhausted', code: 'quota_exhausted', left_fen: 0 })
  expect(await finish('QUOTA', `402: ${object}`, 402)).toEqual({ code: MUSE_QUOTA_EXHAUSTED, message: sentence, status: 402 })
  const fixed = '你的额度不够了，这次没有调用模型；请找组长或管理员加额度后再试'
  for (const message of ['402 Payment Required', `402 ${'额度'.repeat(101)}`, '402 额度\n用完了',
    `402: ${JSON.stringify({ message: sentence, code: 'insufficient_quota' })}`, '402: {"message":']) {
    expect(await finish('QUOTA', message, 402)).toEqual({ code: MUSE_QUOTA_EXHAUSTED, message: fixed, status: 402 })
  }
  // A quota failure without the gateway's status keeps its own category and fixed text.
  expect(await finish('QUOTA', `429 ${sentence}`, 429)).toEqual({ code: 'QUOTA', status: 429,
    message: 'Upstream quota exhausted. Please contact the Muse administrator.' })
  async function* thrown(): AsyncGenerator<StreamChunk> {
    throw new LlmError(`402 ${sentence}`, 'QUOTA', { status: 402 })
  }
  await expect(collect(safeMuseModelStream(thrown, ignore))).rejects
    .toMatchObject({ failure: { code: MUSE_QUOTA_EXHAUSTED, message: sentence, status: 402 } })
  const policy = resolveRetryPolicy(undefined, 'fixture')
  if (policy.mode !== 'normal') throw new Error('Expected bounded provider retry policy')
  expect(policy.retryableCodes).not.toContain(MUSE_QUOTA_EXHAUSTED)
})

it('uses kilobytes for a sub-megabyte request limit', async () => {
  async function* source(): AsyncGenerator<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'REQUEST_TOO_LARGE',
      message: 'Request too large (limit 51200 bytes)', status: 413 } } }
  }
  const [finish] = await collect(safeMuseModelStream(source, ignore))
  expect(finish).toHaveProperty('reason.failure.status', 413)
  expect(finish).toHaveProperty('reason.failure.message', expect.stringContaining('50 KB'))
})
