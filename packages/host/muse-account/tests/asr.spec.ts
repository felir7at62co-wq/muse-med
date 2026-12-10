import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import { buffer } from 'node:stream/consumers'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseAsrClient } from '../src/asr.ts'
import { writeMuseSession } from '../src/session.ts'

const dirs: string[] = []
afterEach(async () => { vi.unstubAllGlobals(); await Promise.all(dirs.splice(0).map(path => rm(path, { recursive: true, force: true }))) })

async function fixture(fetcher?: typeof fetch) {
  const dir = await mkdtemp(join(tmpdir(), 'muse-asr-client-'))
  dirs.push(dir)
  const baseUrl = 'https://muse.test', sessionFile = join(dir, 'session.json'), file = join(dir, 'clip.mp3')
  await writeMuseSession(sessionFile, { baseUrl, cookie: '__Host-muse=secret-session', username: 'alice' })
  await writeFile(file, 'mock mp3')
  return {
    client: new MuseAsrClient({ baseUrl, sessionFile, requestTimeoutMs: 2000, ...(fetcher === undefined ? {} : { fetcher }) }),
    file,
    sessionFile,
  }
}

it('uses the current account cookie and a persisted UUID without returning credentials', async () => {
  const id = randomUUID(), seen: Array<{ url: string; init: RequestInit }> = []
  const fetcher: typeof fetch = async (url, init) => {
    seen.push({ url: url instanceof URL ? url.href : typeof url === 'string' ? url : url.url, init: init! })
    return new Response(JSON.stringify({ id, status: 'processing' }), { status: 202 })
  }
  const { client, file } = await fixture(fetcher)
  expect(await client.submit(file, id, 'a'.repeat(64), 'zh')).toEqual({ id, status: 'processing' })
  expect(await client.get(id)).toEqual({ id, status: 'processing' })
  expect(seen.map(item => item.url)).toEqual(['https://muse.test/api/asr/jobs', `https://muse.test/api/asr/jobs/${id}`])
  expect(new Headers(seen[0]!.init.headers).get('cookie')).toContain('__Host-muse=secret-session')
  expect(JSON.stringify(await client.get(id))).not.toContain('secret-session')
})

it('requires an explicit gateway job-missing response to report an absent original task', async () => {
  const id = randomUUID()
  const absent = await fixture(async () => Response.json({ error: 'ASR job not found' }, { status: 404 }))
  await expect(absent.client.get(id)).rejects.toMatchObject({ code: 'job-not-found' })
  await expect(absent.client.submit(absent.file, id, 'a'.repeat(64), 'zh')).rejects.toMatchObject({ code: 'server-not-configured' })
  const proxy = await fixture(async () => new Response('<html>Not Found</html>', { status: 404 }))
  await expect(proxy.client.get(id)).rejects.toMatchObject({ code: 'server-not-configured' })
  const other = await fixture(async () => Response.json({ error: 'Not Found' }, { status: 404 }))
  await expect(other.client.get(id)).rejects.toMatchObject({ code: 'server-not-configured' })
})

it('reports only the documented gateway disabled response as unconfigured for HTTP 503', async () => {
  const disabled = await fixture(async () => Response.json({ error: 'Muse cloud transcription is not configured on this server' }, { status: 503 }))
  await expect(disabled.client.get(randomUUID())).rejects.toMatchObject({ code: 'server-not-configured' })
  const temporary = await fixture(async () => Response.json({ error: 'ASR job storage is unavailable' }, { status: 503 }))
  await expect(temporary.client.get(randomUUID())).rejects.toMatchObject({ code: 'server-unavailable' })
})

it.each([
  { status: 404, envelope: { error: 'ASR job not found' }, code: 'server-not-configured' },
  { status: 503, envelope: { error: 'Muse cloud transcription is not configured on this server' }, code: 'server-unavailable' },
])('caps a $status error body before trusting its JSON and releases the reader', async ({ status, envelope, code }) => {
  const cancel = vi.fn()
  const body = new ReadableStream<Uint8Array>({
    start(stream) {
      stream.enqueue(new Uint8Array(4 * 1024 * 1024 + 1).fill(0x20))
      stream.enqueue(new TextEncoder().encode(JSON.stringify(envelope)))
      stream.close()
    },
    cancel,
  })
  const { client } = await fixture(async () => new Response(body, { status }))
  await expect(client.get(randomUUID())).rejects.toMatchObject({ code })
  expect(cancel).toHaveBeenCalledOnce()
  expect(body.locked).toBe(false)
})

it.each([502, 504])('treats HTTP %s during upload as an unconfirmed result', async (status) => {
  const setup = await fixture(async () => new Response('Proxy error', { status }))
  await expect(setup.client.submit(setup.file, randomUUID(), 'a'.repeat(64), 'zh')).rejects.toMatchObject({ code: 'server-unavailable' })
})

it('retains word times and rejects invalid nested timing from the gateway', async () => {
  const id = randomUUID()
  let words = [{ start: 1, end: 2, text: 'hello' }]
  const setup = await fixtureForWords()
  async function fixtureForWords() {
    return await fixture(async () => new Response(JSON.stringify({ id, status: 'complete', segments: [{ start: 0, end: 3, text: 'hello', words }] })))
  }
  expect((await setup.client.get(id)).segments?.[0]?.words).toEqual(words)
  words = [{ start: -1, end: 2, text: 'hello' }]
  await expect(setup.client.get(id)).rejects.toMatchObject({ code: 'response-invalid' })
})

it('retains optional speaker identities and rejects malformed gateway identities', async () => {
  const id = randomUUID()
  let speaker: unknown = 'speaker_1'
  const setup = await fixture(async () => Response.json({ id, status: 'complete', segments: [{ start: 0, end: 1, text: '你好', speaker_id: speaker }] }))
  expect((await setup.client.get(id)).segments?.[0]?.speaker_id).toBe('speaker_1')
  for (speaker of ['', '  ', 0, null, { id: 'speaker_1' }]) {
    await expect(setup.client.get(id)).rejects.toMatchObject({ code: 'response-invalid' })
  }
  speaker = undefined
  expect((await setup.client.get(id)).segments?.[0]).not.toHaveProperty('speaker_id')
})

it.each(['subtitles', 'screenplay'] as const)('sends %s purpose only when submitting a new purpose-bound task', async (purpose) => {
  const id = randomUUID(), headers: Headers[] = []
  const setup = await fixture(async (_url, init) => {
    headers.push(new Headers(init?.headers))
    return new Response(JSON.stringify({ id, status: 'processing', purpose, service_version: purpose === 'subtitles' ? 'flash' : 'standard-v2' }))
  })
  expect((await setup.client.submit(setup.file, id, 'a'.repeat(64), 'zh', purpose)).purpose).toBe(purpose)
  await setup.client.get(id)
  expect(headers.map(row => row.get('x-muse-asr-purpose'))).toEqual([purpose, null])
  await setup.client.submit(setup.file, id, 'a'.repeat(64), 'zh')
  expect(headers[2]?.has('x-muse-asr-purpose')).toBe(false)
})

it('accepts old responses without route metadata and rejects invalid optional route metadata', async () => {
  const id = randomUUID()
  let payload: object = { id, status: 'processing' }
  const setup = await fixture(async () => new Response(JSON.stringify(payload)))
  expect(await setup.client.get(id)).toEqual(payload)
  for (const metadata of [{ purpose: 'other' }, { service_version: 'unknown' }]) {
    payload = { id, status: 'processing', ...metadata }
    await expect(setup.client.get(id)).rejects.toMatchObject({ code: 'response-invalid' })
  }
})

it.each(['queue_full', 'upload_busy', 'request_rate', 'provider_rate', 'daily_quota'] as const)('reports safe %s and Retry-After without upstream diagnostic text', async (errorCode) => {
  const setup = await fixture(async () => new Response(JSON.stringify({ error_code: errorCode, detail: 'provider-secret' }), { status: 429, headers: { 'retry-after': '12' } }))
  await expect(setup.client.submit(setup.file, randomUUID(), 'a'.repeat(64), 'zh', 'screenplay')).rejects.toMatchObject({ code: errorCode, retryAfterSeconds: 12 })
  await expect(setup.client.get(randomUUID())).rejects.not.toThrow('provider-secret')
})

it('says which daily limit is full and when it opens, without a Retry-After to wait out', async () => {
  const quota = { scope: 'account', unit: 'jobs', used: 500, limit: 500 }
  const setup = await fixture(async () => new Response(JSON.stringify({ error_code: 'daily_quota', retry_after: 3600, quota }), { status: 429 }))
  await expect(setup.client.get(randomUUID())).rejects.toMatchObject({ code: 'daily_quota', retryAfterSeconds: undefined,
    quota: { ...quota, opens_in_seconds: 3600 } })
})

it('keeps who submitted a job and when, and leaves out what a gateway does not send or sends malformed', async () => {
  const id = randomUUID()
  const timeline = { submitted_at: '2027-02-01T10:00:00.000Z', finished_at: '2027-02-01T10:01:30.000Z',
    submitted_by: { account_id: 'account-1', session: 'agent:7' } }
  const answers = [{ id, status: 'silent', ...timeline }, { id, status: 'processing', submitted_at: 'yesterday', submitted_by: { session: 'x' } }]
  const setup = await fixture(async () => new Response(JSON.stringify(answers.shift())))
  expect(await setup.client.get(id)).toEqual({ id, status: 'silent', ...timeline })
  expect(await setup.client.get(id)).toEqual({ id, status: 'processing' })
})

it('names the money ledger\'s refusal and leaves another 402 a plain rejection', async () => {
  const refused = await fixture(async () => new Response(JSON.stringify({ error: '你的额度用完了', error_code: 'quota_exhausted', left_fen: 0 }), { status: 402 }))
  await expect(refused.client.submit(refused.file, randomUUID(), 'a'.repeat(64), 'zh', 'screenplay')).rejects.toMatchObject({ code: 'quota_exhausted' })
  const other = await fixture(async () => new Response(JSON.stringify({ error_code: 'insufficient_quota' }), { status: 402 }))
  await expect(other.client.submit(other.file, randomUUID(), 'a'.repeat(64), 'zh', 'screenplay')).rejects.toMatchObject({ code: 'request-rejected' })
})

it('distinguishes a purpose conflict and ignores unrecognized error data', async () => {
  const conflict = await fixture(async () => new Response(JSON.stringify({ error_code: 'idempotency_conflict' }), { status: 409 }))
  await expect(conflict.client.get(randomUUID())).rejects.toMatchObject({ code: 'idempotency_conflict' })
  const other = await fixture(async () => new Response(JSON.stringify({ error_code: 'provider-secret' }), { status: 429, headers: { 'retry-after': 'not-a-number' } }))
  await expect(other.client.get(randomUUID())).rejects.toMatchObject({ code: 'request-rejected', retryAfterSeconds: undefined })
})

it('distinguishes a temporary admission pause from an unconfigured transcription endpoint', async () => {
  const paused = await fixture(async () => new Response('deployment private detail', { status: 503, headers: { 'retry-after': '2' } }))
  await expect(paused.client.submit(paused.file, randomUUID(), 'a'.repeat(64), 'zh', 'screenplay')).rejects.toMatchObject({ code: 'server-unavailable', retryAfterSeconds: 2 })
  const missing = await fixture(async () => new Response('{}', { status: 405, headers: { 'retry-after': '2' } }))
  await expect(missing.client.submit(missing.file, randomUUID(), 'a'.repeat(64), 'zh')).rejects.toMatchObject({ code: 'server-not-configured' })
})

it('requires a local login and never dispatches a signed-out status query', async () => {
  const transport = vi.fn<typeof fetch>()
  const setup = await fixture(transport)
  await rm(setup.sessionFile)
  await expect(setup.client.get(randomUUID())).rejects.toMatchObject({ code: 'sign-in-required' })
  expect(transport).not.toHaveBeenCalled()
})

it.each([303, 401])('requires renewed authentication after gateway status %s', async (status) => {
  const setup = await fixture(async () => new Response('', { status }))
  await expect(setup.client.get(randomUUID())).rejects.toMatchObject({ code: 'sign-in-required' })
})

it('uses the default transport and the WAV media type for a local WAV upload', async () => {
  const id = randomUUID()
  const transport = vi.fn<typeof fetch>(async () => Response.json({ id, status: 'silent', retentionExpired: true }))
  vi.stubGlobal('fetch', transport)
  const setup = await fixture()
  const wav = `${setup.file}.WAV`
  await writeFile(wav, 'mock wav')
  expect(await setup.client.submit(wav, id, 'b'.repeat(64), 'auto')).toEqual({ id, status: 'silent', retentionExpired: true })
  expect(new Headers(transport.mock.calls[0]?.[1]?.headers).get('content-type')).toBe('audio/wav')
})

it('bounds network failures and unreadable error bodies without leaking provider details', async () => {
  const offline = await fixture(async () => { throw new Error('PRIVATE_PROVIDER_DETAIL') })
  await expect(offline.client.get(randomUUID())).rejects.toMatchObject({ code: 'server-unavailable' })
  const invalidError = await fixture(async () => new Response('PRIVATE_PROVIDER_DETAIL', { status: 500 }))
  await expect(invalidError.client.get(randomUUID())).rejects.toMatchObject({ code: 'server-unavailable' })
  const nonObject = await fixture(async () => Response.json(null, { status: 400 }))
  await expect(nonObject.client.get(randomUUID())).rejects.toMatchObject({ code: 'request-rejected' })
  const hugeRetry = await fixture(async () => Response.json({}, { status: 503, headers: { 'retry-after': '9007199254740992' } }))
  await expect(hugeRetry.client.get(randomUUID())).rejects.toMatchObject({ code: 'server-unavailable', retryAfterSeconds: undefined })
})

it.each([null, [], 'string', { id: undefined }, { id: 7 }, { id: 'bad' }, { status: 'private' }, { retentionExpired: 1 },
  { account_inflight: -1 }, { account_inflight: 1.5 }, { account_inflight: '2' }])(
  'rejects invalid job metadata before exposing response data (%j)', async (invalid) => {
    const id = randomUUID()
    const setup = await fixture(async () => Response.json(typeof invalid === 'object' && invalid !== null && !Array.isArray(invalid)
      ? { id, status: 'processing', ...invalid } : invalid))
    await expect(setup.client.get(id)).rejects.toMatchObject({ code: 'response-invalid' })
  },
)

it('rejects malformed success JSON and accepts every published service version', async () => {
  const bad = await fixture(async () => new Response('private invalid JSON'))
  await expect(bad.client.get(randomUUID())).rejects.toMatchObject({ code: 'response-invalid' })
  for (const service_version of ['flash', 'standard-v1', 'standard-v2']) {
    const id = randomUUID()
    const setup = await fixture(async () => Response.json({ id, status: 'processing', service_version }))
    expect((await setup.client.get(id)).service_version).toBe(service_version)
  }
})

it('returns the account unresolved count only when the gateway reports a live one', async () => {
  const id = randomUUID()
  const live = await fixture(async () => Response.json({ id, status: 'processing', account_inflight: 2 }))
  expect(await live.client.get(id)).toEqual({ id, status: 'processing', account_inflight: 2 })
  const absent = await fixture(async () => Response.json({ id, status: 'processing' }))
  expect(await absent.client.get(id)).toEqual({ id, status: 'processing' })
})

it.each([undefined, [], 'bad', [null], [{ start: '0', end: 1, text: 'bad' }],
  [{ start: 0, end: '1', text: 'bad' }], [{ start: 0, end: 0, text: 'bad' }], [{ start: 0, end: 1, text: 7 }],
  [{ start: 2, end: 3, text: 'later' }, { start: 1, end: 2, text: 'earlier' }],
  [{ start: 0, end: 2, text: 'bad words', words: {} }],
  [{ start: 0, end: 2, text: 'bad words', words: [{ start: 1, end: 3, text: 'outside' }] }],
  [{ start: 0, end: 3, text: 'bad words', words: [{ start: 1, end: 2, text: 'later' }, { start: 0, end: 1, text: 'earlier' }] }]])(
  'rejects missing, unordered or out-of-range completed transcript timings (%j)', async (segments) => {
    const id = randomUUID(), setup = await fixture(async () => Response.json({ id, status: 'complete', segments }))
    await expect(setup.client.get(id)).rejects.toMatchObject({ code: 'response-invalid' })
  },
)

it('accepts a complete sentence with no word timing array', async () => {
  const id = randomUUID(), segments = [{ start: 0, end: 1, text: 'complete' }]
  const setup = await fixture(async () => Response.json({ id, status: 'complete', segments }))
  expect((await setup.client.get(id)).segments).toEqual(segments)
})

it('does not dispatch pre-cancelled uploads or queries', async () => {
  const transport = vi.fn<typeof fetch>(async () => Response.json({ id: randomUUID(), status: 'processing' }))
  const f = await fixture(transport), controller = new AbortController(), reason = new Error('cancelled')
  controller.abort(reason)
  await expect(f.client.submit(f.file, randomUUID(), 'a'.repeat(64), 'zh', undefined, controller.signal)).rejects.toBe(reason)
  await expect(f.client.get(randomUUID(), controller.signal)).rejects.toBe(reason)
  expect(transport).not.toHaveBeenCalled()
})

it.each(['submit', 'get'] as const)('cancels %s transport and awaits it before rejecting with the caller reason', async (method) => {
  const entered = Promise.withResolvers<AbortSignal>(), release = Promise.withResolvers<undefined>()
  const id = randomUUID(), controller = new AbortController(), reason = new Error('cancelled transport')
  const f = await fixture(async (_url, init) => {
    entered.resolve(init!.signal!); await release.promise
    init!.signal!.throwIfAborted()
    return Response.json({ id, status: 'processing' })
  })
  let settled = false
  const task = method === 'submit' ? f.client.submit(f.file, id, 'a'.repeat(64), 'zh', undefined, controller.signal)
    : f.client.get(id, controller.signal)
  const observed = task.then(() => { settled = true }, () => { settled = true })
  try {
    const signal = await entered.promise
    controller.abort(reason)
    await Promise.resolve(undefined)
    expect(signal.aborted).toBe(true)
    expect(settled).toBe(false)
  } finally { release.resolve(undefined); await observed }
  await expect(task).rejects.toBe(reason)
})

it.each([200, 404, 429, 503])('preserves cancellation while reading a %s response body', async (status) => {
  const reading = Promise.withResolvers<undefined>(), controller = new AbortController(), reason = new Error('cancelled body')
  const f = await fixture(async (_url, init) => new Response(new ReadableStream({
    start(stream) {
      init!.signal!.addEventListener('abort', () => { stream.error(init!.signal!.reason) }, { once: true })
    },
    pull() { reading.resolve(undefined) },
  }, { highWaterMark: 0 }), { status }))
  const task = f.client.get(randomUUID(), controller.signal)
  const observed = task.catch(() => {})
  await reading.promise
  controller.abort(reason)
  await observed
  await expect(task).rejects.toBe(reason)
})

it('waits for an unread response body to close before returning a rejected status', async () => {
  const cancelling = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  const f = await fixture(async () => new Response(new ReadableStream({
    async cancel() { cancelling.resolve(undefined); await release.promise },
  }), { status: 401 }))
  let settled = false
  const task = f.client.get(randomUUID())
  const observed = task.then(() => { settled = true }, () => { settled = true })
  try {
    await cancelling.promise
    expect(settled).toBe(false)
  } finally { release.resolve(undefined); await observed }
  await expect(task).rejects.toMatchObject({ code: 'sign-in-required' })
})

it('retains a bounded rejection when the unused response body is already errored', async () => {
  const f = await fixture(async () => new Response(new ReadableStream({
    start(stream) { stream.error(new Error('private transport detail')) },
  }), { status: 401 }))
  await expect(f.client.get(randomUUID())).rejects.toMatchObject({ code: 'sign-in-required' })
})

it('retains safe gateway diagnostics and recovery without response bodies or private identities', async () => {
  const id = randomUUID()
  const metadata = { service_version: 'flash', queued: false, error_code: 'provider_unavailable',
    provider_diagnostic: { reason: 'timeout', operation: 'flash', http_status: 504, provider_code: '55000000' },
    recovery: { capability: 'no_query', next_action: 'inspect_receipt', automatic_resubmit: false } }
  const setup = await fixture(async () => Response.json({ id, status: 'uncertain', ...metadata, cookie: 'SECRET',
    provider_diagnostic: { ...metadata.provider_diagnostic, body: 'SECRET', app_id: 'PRIVATE' },
    recovery: { ...metadata.recovery, token: 'SECRET' } }))
  expect(await setup.client.get(id)).toEqual({ id, status: 'uncertain', ...metadata })
})

it('retains the original-task quota diagnosis and bounded retry delay', async () => {
  const id = randomUUID()
  const metadata = { provider_diagnostic: { operation: 'query', http_status: 429, provider_code: '45000292', quota_type: 'audio_duration_lifetime' },
    recovery: { capability: 'query_original_task', next_action: 'inspect_receipt', automatic_resubmit: false, retry_after: 300 } }
  const setup = await fixture(async () => Response.json({ id, status: 'uncertain', ...metadata }))
  expect(await setup.client.get(id)).toEqual({ id, status: 'uncertain', ...metadata })
})

it.each([
  { queued: 1 }, { error_code: 'PRIVATE' }, { provider_diagnostic: null }, { provider_diagnostic: [] },
  { provider_diagnostic: { reason: 'PRIVATE' } }, { provider_diagnostic: { operation: ['flash'] } },
  { provider_diagnostic: { http_status: '504' } }, { provider_diagnostic: { http_status: 99 } },
  { provider_diagnostic: { http_status: 600 } }, { provider_diagnostic: { http_status: 200.5 } },
  { provider_diagnostic: { provider_code: 'PRIVATE' } }, { provider_diagnostic: { provider_code: 55000000 } },
  { provider_diagnostic: { quota_type: 'PRIVATE' } }, { provider_diagnostic: { quota_type: ['qps'] } },
  { recovery: null }, { recovery: [] }, { recovery: { capability: 'PRIVATE' } },
  { recovery: { capability: 'no_query', next_action: 'PRIVATE', automatic_resubmit: false } },
  { recovery: { capability: 'no_query', next_action: 'wait', automatic_resubmit: true } },
  { recovery: { capability: ['no_query'], next_action: 'wait', automatic_resubmit: false } },
  ...[0, -1, 86401, 0.5, '300', null].map(retry_after => ({ recovery: { capability: 'query_original_task', next_action: 'wait', automatic_resubmit: false, retry_after } })),
])('rejects unsafe optional recovery metadata (%j)', async (metadata) => {
  const id = randomUUID(), setup = await fixture(async () => Response.json({ id, status: 'uncertain', ...metadata }))
  await expect(setup.client.get(id)).rejects.toMatchObject({ code: 'response-invalid' })
})

it('accepts sparse legacy diagnostics and every published recovery action', async () => {
  const id = randomUUID()
  for (const provider_diagnostic of [{}, { reason: 'json' }, { operation: 'query' }, { http_status: 200 }, { provider_code: '20000000' }]) {
    const setup = await fixture(async () => Response.json({ id, status: 'uncertain', provider_diagnostic }))
    expect((await setup.client.get(id)).provider_diagnostic).toEqual(provider_diagnostic)
  }
  for (const next_action of ['poll_original', 'wait', 'inspect_receipt', 'use_result', 'resume_upload']) {
    const recovery = { capability: 'none', next_action, automatic_resubmit: false }
    const setup = await fixture(async () => Response.json({ id, status: 'processing', recovery }))
    expect((await setup.client.get(id)).recovery).toEqual(recovery)
  }
})

it('reports a confirmed gateway admission pause without calling it a full ASR pool', async () => {
  const setup = await fixture(async () => Response.json({ error_code: 'server_draining' }, { status: 503, headers: { 'retry-after': '2' } }))
  await expect(setup.client.submit(setup.file, randomUUID(), 'a'.repeat(64), 'zh')).rejects.toMatchObject({ code: 'server_draining', retryAfterSeconds: 2 })
})

it('allows an active upload to exceed the idle interval without changing its bytes or task ID', async () => {
  const id = randomUUID(), bytes = Buffer.alloc(192 * 1024, 17)
  const { file, sessionFile } = await fixture()
  await writeFile(file, bytes)
  const slices: Uint8Array[] = []
  const fetcher: typeof fetch = async (_url, init) => {
    const transport = init?.signal
    const reader = new Response(init?.body).body?.getReader()
    if (reader === undefined) throw new Error('missing upload stream')
    try {
      for (;;) {
        const next = await reader.read()
        if (next.done) break
        slices.push(next.value)
        await vi.advanceTimersByTimeAsync(800)
        transport?.throwIfAborted()
      }
    } finally {
      await reader.cancel()
      reader.releaseLock()
    }
    return Response.json({ id, status: 'processing' })
  }
  const client = new MuseAsrClient({ baseUrl: 'https://muse.test', sessionFile, requestTimeoutMs: 8000,
    uploadIdleTimeoutMs: 1000, fetcher })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try { expect(await client.submit(file, id, 'a'.repeat(64), 'zh')).toEqual({ id, status: 'processing' }) }
  finally { vi.useRealTimers() }
  expect(slices.length).toBeGreaterThan(1)
  expect(Buffer.concat(slices)).toEqual(bytes)
})

it('does not restart the idle timer or accept a late upload reply after the deadline', async () => {
  const id = randomUUID(), { file, sessionFile } = await fixture()
  let lateBody: string | undefined, pendingTimers: number | undefined
  const client = new MuseAsrClient({ baseUrl: 'https://muse.test', sessionFile, requestTimeoutMs: 8000, uploadIdleTimeoutMs: 1000,
    fetcher: async (_url, init) => {
      await vi.advanceTimersByTimeAsync(1100)
      lateBody = await new Response(init?.body).text()
      pendingTimers = vi.getTimerCount()
      return Response.json({ id, status: 'processing' })
    },
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try { await expect(client.submit(file, id, 'a'.repeat(64), 'zh')).rejects.toMatchObject({ code: 'upload-timeout' }) }
  finally { vi.useRealTimers() }
  expect(lateBody).toBe('mock mp3')
  expect(pendingTimers).toBe(0)
})

it('recovers an accepted upload and a stalled response body by querying the same UUID without sending audio again', async () => {
  const id = randomUUID(), bytes = Buffer.from('test PCM audio')
  const seen: string[] = []
  let received: { body: Buffer; length: string | undefined; key: string | string[] | undefined } | undefined
  let uploadError: unknown, stalled: ServerResponse | undefined
  let queries = 0
  const server = createServer((req, res) => {
    seen.push(`${req.method ?? ''} ${req.url ?? ''}`)
    if (req.method === 'POST') {
      void buffer(req).then((body) => {
        received = { body, length: req.headers['content-length'], key: req.headers['idempotency-key'] }
      }, (error: unknown) => { uploadError = error })
      return // The gateway receives the audio without acknowledging it.
    }
    res.setHeader('content-type', 'application/json')
    if (++queries === 1) {
      stalled = res
      res.write('{"status":')
      return // Headers arrived. The read timeout must also cover the response body.
    }
    res.end(JSON.stringify({ id, status: 'complete', segments: [{ start: 0, end: 1, text: 'recovered' }] }))
  })
  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('Missing local test server address')
    const { file, sessionFile } = await fixture()
    const baseUrl = `http://127.0.0.1:${address.port}`
    await writeFile(file, bytes)
    await writeMuseSession(sessionFile, { baseUrl, cookie: '__Host-muse=fixture', username: 'alice' })
    const client = new MuseAsrClient({ baseUrl, sessionFile, requestTimeoutMs: 8000, uploadIdleTimeoutMs: 1000, queryTimeoutMs: 400 })
    await expect(client.submit(file, id, 'a'.repeat(64), 'zh')).rejects.toMatchObject({ code: 'upload-timeout' })
    expect(uploadError).toBeUndefined()
    expect(received).toEqual({ body: bytes, length: String(bytes.length), key: id })
    await expect(client.get(id)).rejects.toMatchObject({ code: 'query-timeout' })
    if (stalled === undefined) throw new Error('Missing stalled response')
    if (!stalled.destroyed) await once(stalled, 'close', { signal: AbortSignal.timeout(2000) })
    expect(await client.get(id)).toMatchObject({ id, status: 'complete' })
    const lookup = 'GET /api/asr/jobs/' + id
    expect(seen).toEqual(['POST /api/asr/jobs', lookup, lookup])
  } finally {
    const close = new Promise<void>((resolve, reject) => {
      server.close((error) => { if (error) reject(error); else resolve() })
    })
    server.closeAllConnections()
    await close
  }
}, 15_000)

it('names the chosen service in the upload and keeps the cost the gateway reports, not the other fields', async () => {
  const id = randomUUID(), seen: Headers[] = []
  const cost = { yuan_per_hour: 2.3, fen: 1, yuan: '0.01', state: 'quoted' }
  const fetcher: typeof fetch = async (_url, init) => {
    seen.push(new Headers(init!.headers))
    return Response.json({ id, status: 'processing', service_version: 'standard-v1', duration_sec: 10, cost, price_note: 'extra' }, { status: 202 })
  }
  const { client, file } = await fixture(fetcher)
  expect(await client.submit(file, id, 'a'.repeat(64), 'zh', 'screenplay', undefined, 'standard-v1')).toEqual({ id, status: 'processing', service_version: 'standard-v1', cost })
  await client.submit(file, id, 'a'.repeat(64), 'zh', 'screenplay')
  expect(seen.map(headers => headers.get('x-muse-asr-service'))).toEqual(['standard-v1', null])
  expect(seen.map(headers => headers.get('x-muse-asr-purpose'))).toEqual(['screenplay', 'screenplay'])
})

it('keeps a job answer without a cost as it was, and refuses a cost that is not complete', async () => {
  const id = randomUUID()
  const answer = async (cost: unknown) => (await fixture(async () => Response.json({ id, status: 'complete', segments: [{ start: 0, end: 1, text: 'hi' }], ...cost === undefined ? {} : { cost } }))).client.get(id)
  expect(await answer(undefined)).toEqual({ id, status: 'complete', segments: [{ start: 0, end: 1, text: 'hi' }] })
  const good = { yuan_per_hour: 0.8, fen: 0, yuan: '0.00', state: 'not_charged' }
  expect(await answer(good)).toMatchObject({ cost: good })
  for (const bad of [null, [], 'free', { ...good, state: 'refunded' }, { ...good, fen: 1.5 }, { ...good, fen: -1 }, { ...good, yuan: '0.1' },
    { ...good, yuan_per_hour: '0.8' }, { ...good, yuan_per_hour: -1 }, { yuan_per_hour: 0.8, fen: 0, state: 'charged' }]) {
    await expect(answer(bad), JSON.stringify(bad)).rejects.toMatchObject({ code: 'response-invalid' })
  }
})

it('lists the services the gateway offers with their prices, and says so when the gateway has no such route', async () => {
  const listing = { services: [{ service_version: 'flash', yuan_per_hour: 4.5 }, { service_version: 'standard-v1', yuan_per_hour: 2.3 }, { service_version: 'standard-v2', yuan_per_hour: null }],
    default: 'flash', routes: { subtitles: 'flash', screenplay: 'standard-v2' } }
  const seen: Array<{ url: string; method: string | undefined }> = []
  const { client } = await fixture(async (url, init) => {
    seen.push({ url: url instanceof URL ? url.href : typeof url === 'string' ? url : url.url, method: init?.method })
    return Response.json({ ...listing, note: 'extra' })
  })
  expect(await client.services()).toEqual(listing)
  expect(seen).toEqual([{ url: 'https://muse.test/api/asr/services', method: 'GET' }])
  await expect((await fixture(async () => Response.json({ error: 'Not Found' }, { status: 404 }))).client.services()).rejects.toMatchObject({ code: 'server-not-configured' })
  await expect((await fixture(async () => new Response(null, { status: 303 }))).client.services()).rejects.toMatchObject({ code: 'sign-in-required' })
  await expect((await fixture(async () => Response.json({ error: 'Muse cloud transcription is not configured on this server' }, { status: 503 }))).client.services())
    .rejects.toMatchObject({ code: 'server-not-configured' })
  for (const bad of [null, [], {}, { ...listing, services: [] }, { ...listing, default: 'standard-v3' }, { ...listing, routes: null }, { ...listing, routes: { subtitles: 'flash' } },
    { ...listing, services: [{ service_version: 'flash', yuan_per_hour: '4.5' }] }, { ...listing, services: [{ service_version: 'other', yuan_per_hour: 1 }] },
    { ...listing, services: [null] }, { ...listing, services: [{ service_version: 'flash', yuan_per_hour: -1 }] }]) {
    await expect((await fixture(async () => Response.json(bad))).client.services(), JSON.stringify(bad)).rejects.toMatchObject({ code: 'response-invalid' })
  }
})

it('tells a service the gateway has no resource for from any other refused request', async () => {
  const id = randomUUID()
  const refuse = async (body: unknown) => {
    const { client, file } = await fixture(async () => Response.json(body, { status: 400 }))
    return client.submit(file, id, 'a'.repeat(64), 'zh', undefined, undefined, 'standard-v1')
  }
  await expect(refuse({ error: 'This transcription service is not enabled on this server', error_code: 'invalid_request' })).rejects.toMatchObject({ code: 'service_not_enabled' })
  await expect(refuse({ error: 'Invalid ASR request fields', error_code: 'invalid_request' })).rejects.toMatchObject({ code: 'request-rejected' })
})
