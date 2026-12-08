import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { afterEach, expect, it, vi } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MuseFeedbackId } from '../src/types.ts'
import type { MessageId, Message } from '@deepseek-ai/dsh-llm'
import { MuseFeedbackClient, MuseFeedbackDownloadError, feedbackSecrets } from '../src/feedback.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as DeepSeekApiKey from '../../../llm/llm-deepseek-api-key/src/index.ts'
import { writeMuseSession, readMuseSession, clearMuseSessionIfUnchanged } from '../src/session.ts'

const dirs: string[] = []
afterEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllEnvs()
  await Promise.all(dirs.splice(0).map(path => rm(path, { recursive: true, force: true })))
})
const sessionId = 'session-one' as SessionId
const messageId = 'answer-one' as MessageId
const request = { sessionId, target: { kind: 'message', messageId, rating: 'negative' }, category: 'instruction-following', text: 'Wrong animal', includeDiagnostics: false } as const
function bodyOf(init: RequestInit | undefined): string {
  if (typeof init?.body !== 'string') throw new Error('Feedback must have a JSON string body')
  return init.body
}
const messages: Message[] = [
  { id: 'user-one' as MessageId, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Write my bird story private-api-value' }] },
  { id: messageId, role: 'assistant', content: [{ type: 'text', text: 'The cat speaks.' }, { type: 'reasoning', text: 'Never upload reasoning' }], source: { kind: 'model', provider: 'test', model: 'test' } },
  { id: 'user-two' as MessageId, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Unrelated future request' }] },
]
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'muse-feedback-')); dirs.push(dir)
  const baseUrl = 'https://muse.test', sessionFile = join(dir, 'session.json')
  await writeMuseSession(sessionFile, { baseUrl, cookie: '__Host-muse=private-cookie-value', username: 'alice' })
  const seen: RequestInit[] = []
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
    if (!init) throw new Error('No feedback request')
    seen.push(init)
    const body: unknown = JSON.parse(bodyOf(init))
    return new Response(JSON.stringify({ ...(body as object), id: 'a'.repeat(32), username: 'alice', revision: 1 }), { status: 201 })
  })
  const options = { baseUrl, sessionFile, requestTimeoutMs: 1000, excerptChars: 200, readMessages: () => messages, secrets: async () => ['private-api-value'], fetcher }
  return { options, seen, client: new MuseFeedbackClient(options) }
}

it('uses explicit suggestion fields and accepts an acknowledged duplicate receipt after maintainer updates', async () => {
  const { options, seen } = await fixture()
  const client = new MuseFeedbackClient({ ...options, fetcher: async (_url, init) => {
    seen.push(init!)
    return Response.json({ ...JSON.parse(bodyOf(init)), id: 'a'.repeat(32), username: 'alice', revision: 3 }, { status: 201 })
  } })
  const input = { ...request, title: 'Please add comparison', kind: 'suggestion' as const, requestId: 'stable-proposal-1' }
  expect(await client.submit(input)).toEqual({ id: 'a'.repeat(32), revision: 3, deduplication: 'available' })
  expect(JSON.parse(bodyOf(seen[0]))).toMatchObject({ title: 'Please add comparison', category: 'suggestion', requestId: 'stable-proposal-1' })
  expect(bodyOf(seen[0])).not.toContain('The cat speaks')
})

it('keeps a confirmed legacy-server receipt while reporting missing duplicate protection', async () => {
  const { options } = await fixture()
  const client = new MuseFeedbackClient({ ...options, fetcher: async (_url, init) => {
    const value: unknown = JSON.parse(bodyOf(init))
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Feedback must contain an object')
    const body: Record<string, unknown> = { ...value }
    delete body.requestId
    return Response.json({ ...body, id: 'a'.repeat(32), username: 'alice', revision: 1 }, { status: 201 })
  } })
  expect(await client.submit({ ...request, requestId: 'stable-1' })).toMatchObject({ deduplication: 'unavailable' })
})

it('reports conflicting content and refuses a mismatched submission-key echo without retrying', async () => {
  const { options } = await fixture()
  const conflicting = vi.fn<typeof fetch>(async () => new Response('', { status: 409 }))
  await expect(new MuseFeedbackClient({ ...options, fetcher: conflicting }).submit({ ...request, requestId: 'stable-1' })).rejects.toMatchObject({ code: 'request-conflict' })
  expect(conflicting).toHaveBeenCalledTimes(1)
  const mismatched = new MuseFeedbackClient({ ...options, fetcher: async (_url, init) => Response.json({ ...JSON.parse(bodyOf(init)),
    requestId: 'other-key', id: 'a'.repeat(32), username: 'alice', revision: 1 }, { status: 201 }) })
  await expect(mismatched.submit({ ...request, requestId: 'stable-1' })).rejects.toMatchObject({ code: 'unconfirmed' })
})

const statusRecord = { id: 'a'.repeat(32), username: 'alice', title: 'A suggestion', category: 'suggestion', status: 'reviewing',
  reply: 'Testing private-api-value', revision: 2, createdAt: '2026-11-05T01:00:00.000Z', updatedAt: '2026-11-05T02:00:00.000Z' }

const attachmentData = 'A private test log.\n'
const logType = 'application/octet-stream'
const downloadId = brandString<MuseFeedbackId>(statusRecord.id)
const attachment = { type: logType, name: '../外部路径.LOG', size: Buffer.byteLength(attachmentData) }
const detail = { id: downloadId, username: 'another-account', attachments: [attachment] }
const logResponse = (body = attachmentData) => new Response(body, { headers: { 'content-type': logType } })

it('uses authenticated detail and attachment routes, allowing server-authorized access without sharing private metadata', async () => {
  const { options } = await fixture()
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(detail)).mockResolvedValueOnce(logResponse())
  const save = vi.fn(async () => 'safe.log')
  const client = new MuseFeedbackClient({ ...options, fetcher })
  expect(await client.download(downloadId, 0, save, new AbortController().signal)).toEqual({
    path: 'safe.log', bytes: attachment.size, mime: logType,
  })
  expect(save).toHaveBeenCalledExactlyOnceWith({ data: Buffer.from(attachmentData), extension: 'log', mime: logType })
  expect(fetcher.mock.calls.map(([input]) => input instanceof Request ? input.url : new URL(input).href)).toEqual([
    options.baseUrl + '/api/muse.feedback/' + downloadId,
    options.baseUrl + '/api/muse.feedback/' + downloadId + '/attachments/0',
  ])
  for (const [, init] of fetcher.mock.calls) {
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual' })
    expect(new Headers(init?.headers).get('cookie')).toBe('__Host-muse=private-cookie-value')
  }
})

it.each([
  ['missing', Response.json({ ...detail, attachments: [] }), 'NOT_FOUND'],
  ['wrong ID', Response.json({ ...detail, id: 'b'.repeat(32) }), 'INVALID_ATTACHMENT'],
  ['malformed JSON', new Response('{'), 'UNAVAILABLE'],
  ['oversized metadata', Response.json({ ...detail, attachments: [{ ...attachment, size: 2 * 1024 * 1024 + 1 }] }), 'FILE_TOO_LARGE'],
  ['server refusal', new Response('private details', { status: 403 }), 'NOT_FOUND'],
  ['redirect', new Response(null, { status: 302, headers: { location: 'https://outside.test' } }), 'UNAVAILABLE'],
] as const)('refuses %s metadata without requesting the bytes', async (_label, response, code) => {
  const { options } = await fixture(), save = vi.fn()
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(response)
  await expect(new MuseFeedbackClient({ ...options, fetcher }).download(downloadId, 0, save, new AbortController().signal))
    .rejects.toMatchObject({ name: 'MuseFeedbackDownloadError', code: 'MUSE_FEEDBACK_' + code })
  expect(fetcher).toHaveBeenCalledTimes(1)
  expect(save).not.toHaveBeenCalled()
})

it.each([
  ['short body', logResponse('short'), 'INVALID_ATTACHMENT'],
  ['unexpected content type', new Response(attachmentData, { headers: { 'content-type': 'text/html' } }), 'INVALID_ATTACHMENT'],
  ['missing body', new Response(null, { headers: { 'content-type': logType } }), 'INVALID_ATTACHMENT'],
  ['oversized declared body', new Response(attachmentData, { headers: { 'content-type': logType,
    'content-length': String(2 * 1024 * 1024 + 1) } }), 'FILE_TOO_LARGE'],
  ['oversized body without a length header', logResponse('x'.repeat(2 * 1024 * 1024 + 1)), 'FILE_TOO_LARGE'],
  ['download redirect', new Response(null, { status: 307, headers: { location: 'https://outside.test' } }), 'UNAVAILABLE'],
] as const)('refuses a %s without invoking local save', async (_label, response, code) => {
  const { options } = await fixture(), save = vi.fn()
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(detail)).mockResolvedValueOnce(response)
  await expect(new MuseFeedbackClient({ ...options, fetcher }).download(downloadId, 0, save, new AbortController().signal))
    .rejects.toMatchObject({ code: 'MUSE_FEEDBACK_' + code })
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(save).not.toHaveBeenCalled()
})

it.each([['text.TXT', logType, 'txt'], ['payload.data', logType, 'bin'], ['photo.LOG', 'image/png', 'png']])(
  'saves %s under the extension supplied for the validated type', async (name, type, extension) => {
    const { options } = await fixture(), save = vi.fn(async () => `saved.${extension}`)
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ ...detail, attachments: [{ ...attachment, name, type }] }))
      .mockResolvedValueOnce(new Response(attachmentData, { headers: { 'content-type': type } }))
    await expect(new MuseFeedbackClient({ ...options, fetcher }).download(downloadId, 0, save, new AbortController().signal))
      .resolves.toMatchObject({ path: `saved.${extension}`, mime: type })
    expect(save).toHaveBeenCalledExactlyOnceWith({ data: Buffer.from(attachmentData), extension, mime: type })
  },
)

it.each([[401, 'SIGN_IN_REQUIRED'], [429, 'RATE_LIMITED']] as const)(
  'keeps a bounded download failure for HTTP %s', async (status, code) => {
    const { options } = await fixture(), save = vi.fn()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(detail))
      .mockResolvedValueOnce(new Response('Private gateway details', { status }))
    await expect(new MuseFeedbackClient({ ...options, fetcher }).download(downloadId, 0, save, new AbortController().signal))
      .rejects.toMatchObject({ code: `MUSE_FEEDBACK_${code}` })
    expect(save).not.toHaveBeenCalled()
  },
)

it('cancels a streaming download without saving its partial content', async () => {
  const { options } = await fixture(), save = vi.fn(), abort = new AbortController()
  const cancel = vi.fn()
  const body = new ReadableStream<Uint8Array>({ pull(controller) {
    controller.enqueue(new TextEncoder().encode('partial'))
    abort.abort()
  }, cancel }, { highWaterMark: 0 })
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(detail))
    .mockResolvedValueOnce(new Response(body, { headers: { 'content-type': logType } }))
  await expect(new MuseFeedbackClient({ ...options, fetcher }).download(downloadId, 0, save, abort.signal))
    .rejects.toMatchObject({ code: 'MUSE_FEEDBACK_CANCELLED' })
  expect(cancel).toHaveBeenCalledOnce()
  expect(save).not.toHaveBeenCalled()
})

it('preserves an unconfirmed file write if the request is canceled during publication', async () => {
  const { options } = await fixture(), abort = new AbortController()
  const write = vi.fn(async () => {
    abort.abort()
    throw new MuseFeedbackDownloadError('unconfirmed', undefined, 'attachment.log')
  })
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(detail)).mockResolvedValueOnce(logResponse())
  await expect(new MuseFeedbackClient({ ...options, fetcher }).download(downloadId, 0, write, abort.signal))
    .rejects.toMatchObject({ code: 'MUSE_FEEDBACK_UNCONFIRMED', possiblePath: 'attachment.log' })
  expect(write).toHaveBeenCalledOnce()
})

it('refuses to save downloaded bytes when the account changes before publication', async () => {
  const { options } = await fixture(), save = vi.fn()
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(detail)).mockImplementationOnce(async () => {
    await writeMuseSession(options.sessionFile, { baseUrl: options.baseUrl, cookie: '__Host-muse=bob', username: 'bob' })
    return logResponse()
  })
  await expect(new MuseFeedbackClient({ ...options, fetcher }).download(downloadId, 0, save, new AbortController().signal))
    .rejects.toMatchObject({ code: 'MUSE_FEEDBACK_ACCOUNT_CHANGED' })
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(save).not.toHaveBeenCalled()
})

it('refuses a malformed receipt, unsafe index and signed-out downloads before making requests', async () => {
  const { options } = await fixture(), fetcher = vi.fn<typeof fetch>(), save = vi.fn(), signal = new AbortController().signal
  const client = new MuseFeedbackClient({ ...options, fetcher })
  await expect(client.download(brandString<MuseFeedbackId>('../invalid'), 0, save, signal))
    .rejects.toMatchObject({ code: 'MUSE_FEEDBACK_INVALID_INPUT' })
  await expect(client.download(downloadId, 3, save, signal)).rejects.toMatchObject({ code: 'MUSE_FEEDBACK_INVALID_INPUT' })
  await rm(options.sessionFile)
  await expect(client.download(downloadId, 0, save, signal)).rejects.toMatchObject({ code: 'MUSE_FEEDBACK_SIGN_IN_REQUIRED' })
  expect(fetcher).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})

it('returns only validated owner-scoped status with secrets removed and no transcript or history', async () => {
  const { options } = await fixture()
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ ...statusRecord, body: 'PRIVATE_TRANSCRIPT', history: ['PRIVATE_HISTORY'], cookie: 'private-cookie' }))
  const result = await new MuseFeedbackClient({ ...options, fetcher }).get(brandString<MuseFeedbackId>(statusRecord.id))
  expect(result).toMatchObject({ status: 'reviewing', reply: 'Testing [redacted]', revision: 2 })
  expect(JSON.stringify(result)).not.toMatch(/PRIVATE_|username|cookie/u)
  const requested = fetcher.mock.calls[0]?.[0]
  const url = typeof requested === 'string' ? requested : requested instanceof URL ? requested.href : requested?.url
  expect(url).toBe('https://muse.test/api/muse.feedback/' + statusRecord.id)
  expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ method: 'GET', redirect: 'manual' })
})

it.each([{ ...statusRecord, username: 'other' }, { ...statusRecord, revision: 0 }, { ...statusRecord, status: 'invented' }, { ...statusRecord, id: 'b'.repeat(32) }])(
  'does not expose another owner or malformed status (%j)', async (value) => {
    const { options } = await fixture()
    const client = new MuseFeedbackClient({ ...options, fetcher: async () => Response.json(value) })
    await expect(client.get(brandString<MuseFeedbackId>(statusRecord.id))).rejects.toMatchObject({ code: value.username === 'other' ? 'not-found' : 'unavailable' })
  },
)

it('refuses a status response when the account changes while the request is in flight', async () => {
  const { options } = await fixture()
  const client = new MuseFeedbackClient({ ...options, fetcher: async () => {
    await writeMuseSession(options.sessionFile, { baseUrl: options.baseUrl, cookie: '__Host-muse=bob', username: 'bob' })
    return Response.json(statusRecord)
  } })
  await expect(client.get(brandString<MuseFeedbackId>(statusRecord.id))).rejects.toMatchObject({ code: 'account-changed' })
})

it('refuses malformed or signed-out status lookups before network access', async () => {
  const { options } = await fixture(), fetcher = vi.fn<typeof fetch>()
  const client = new MuseFeedbackClient({ ...options, fetcher })
  await expect(client.get(brandString<MuseFeedbackId>('invalid'))).rejects.toMatchObject({ code: 'invalid-input' })
  await rm(options.sessionFile)
  await expect(client.get(brandString<MuseFeedbackId>(statusRecord.id))).rejects.toMatchObject({ code: 'sign-in-required' })
  expect(fetcher).not.toHaveBeenCalled()
})

it.each([303, 401, 403, 404, 429, 500] as const)('maps receipt status HTTP %s to a bounded owner-safe error', async (status) => {
  const { options } = await fixture(), fetcher = vi.fn<typeof fetch>(async () => new Response('private upstream detail', { status }))
  await expect(new MuseFeedbackClient({ ...options, fetcher }).get(brandString<MuseFeedbackId>(statusRecord.id)))
    .rejects.toMatchObject({ code: status === 303 || status === 401 ? 'sign-in-required'
      : status === 403 || status === 404 ? 'not-found' : status === 429 ? 'rate-limited' : 'unavailable' })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it.each(['network', 'json', 'secrets'] as const)('contains a private status %s failure', async (phase) => {
  const { options } = await fixture()
  const client = new MuseFeedbackClient({ ...options,
    secrets: async () => { if (phase === 'secrets') throw Error('private credential storage detail'); return [] },
    fetcher: async () => {
      if (phase === 'network') throw Error('private gateway failure')
      return phase === 'json' ? new Response('<html>login</html>') : Response.json(statusRecord)
    },
  })
  await expect(client.get(brandString<MuseFeedbackId>(statusRecord.id))).rejects.toMatchObject({ code: 'unavailable', message: 'MUSE feedback: unavailable' })
})

it('rejects a status read if account ownership changes while loading redaction values', async () => {
  const { options } = await fixture()
  const client = new MuseFeedbackClient({ ...options, fetcher: async () => Response.json(statusRecord), secrets: async () => {
    await writeMuseSession(options.sessionFile, { baseUrl: options.baseUrl, username: 'bob', cookie: '__Host-muse=bob-session' })
    return []
  } })
  await expect(client.get(brandString<MuseFeedbackId>(statusRecord.id))).rejects.toMatchObject({ code: 'account-changed' })
})

it('reads an owner-scoped receipt through the real default HTTP transport', async () => {
  const f = await fixture(), paths: string[] = []
  const server = createServer((req, res) => {
    paths.push(req.url ?? ''); expect(req.headers.cookie).toBe('__Host-muse=private-cookie-value')
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(statusRecord))
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  try {
    const address = server.address()
    if (address === null || typeof address === 'string') throw Error('Missing HTTP address')
    const baseUrl = `http://127.0.0.1:${address.port}`
    await writeMuseSession(f.options.sessionFile, { baseUrl, username: 'alice', cookie: '__Host-muse=private-cookie-value' })
    const { fetcher: _fetcher, ...options } = f.options
    expect(await new MuseFeedbackClient({ ...options, baseUrl }).get(brandString<MuseFeedbackId>(statusRecord.id)))
      .toMatchObject({ id: statusRecord.id, status: 'reviewing', reply: 'Testing [redacted]' })
    expect(paths).toEqual(['/api/muse.feedback/' + statusRecord.id])
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => { server.close((error) => { if (error) reject(error); else resolve() }) })
  }
})

it('accepts only a matching durable receipt and preserves seven-category and message identity without automatic excerpts', async () => {
  vi.stubEnv('DSH_CLIENT_PRODUCT_VERSION', '1.3.6'); vi.stubEnv('DSH_CLIENT_VERSION', '0.9.0')
  const { options, seen } = await fixture()
  const client = new MuseFeedbackClient({ ...options, system: 'win32 10.0.26100 (x64)' })
  expect(await client.submit(request)).toEqual({ id: 'a'.repeat(32), revision: 1 })
  const sent = bodyOf(seen[0])
  expect(sent).toContain('instruction-following'); expect(sent).toContain(messageId); expect(sent).toContain('Wrong animal')
  expect(sent).not.toContain('The cat'); expect(sent).not.toContain('private-cookie-value')
  expect(JSON.parse(sent)).toMatchInlineSnapshot(`
    {
      "body": "Source: Muse Desktop
    Target: message
    Session: session-one

    Product version: 1.3.6
    Build version: 0.9.0
    System: win32 10.0.26100 (x64)

    Message: answer-one
    Rating: negative

    Category: instruction-following
    Feedback:
    Wrong animal",
      "category": "bug",
      "title": "Muse Desktop · Message feedback",
    }
  `)
  expect(new Headers(seen[0]!.headers).get('origin')).toBe('https://muse.test')
  expect(new Headers(seen[0]!.headers).get('cookie')).toBe('__Host-muse=private-cookie-value')
  expect(seen[0]!.redirect).toBe('manual')
})

it('includes only the associated visible request and answer with known credentials removed when selected', async () => {
  const { client, seen } = await fixture()
  await client.submit({ ...request, includeDiagnostics: true })
  const sent = bodyOf(seen[0])
  expect(sent).toContain('Write my bird story [redacted]'); expect(sent).toContain('The cat speaks.')
  expect(sent).not.toContain('Never upload reasoning'); expect(sent).not.toContain('Unrelated future'); expect(sent).not.toContain('private-api-value')
})

it('prevents sending with a new account when credentials change during preparation', async () => {
  const { options, seen } = await fixture()
  const client = new MuseFeedbackClient({ ...options, secrets: async () => {
    await writeMuseSession(options.sessionFile, { baseUrl: options.baseUrl, cookie: '__Host-muse=other', username: 'bob' })
    return []
  } })
  await expect(client.submit(request)).rejects.toMatchObject({ code: 'account-changed' })
  expect(seen).toHaveLength(0)
})

it('records task target without pretending that the unselected transcript was attached', async () => {
  const { client, seen } = await fixture()
  await client.submit({ ...request, target: { kind: 'session' }, category: 'resource-cost' })
  const sent = bodyOf(seen[0])
  expect(sent).toContain('Target: session'); expect(sent).toContain('resource-cost')
  // Dialog submissions carry the version too, so users never have to be asked which build they run.
  expect(sent).toContain('Product version: unavailable'); expect(sent).toContain('Build version: unavailable'); expect(sent).toMatch(/System: \S+ \S+ \(\S+\)/u)
  expect(sent).not.toContain('The cat speaks.'); expect(sent).not.toContain('Message:')
})

it('reports an account switch during a confirmed POST without sending again under the new account', async () => {
  const { options } = await fixture()
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
    const body: unknown = JSON.parse(bodyOf(init))
    await writeMuseSession(options.sessionFile, { baseUrl: options.baseUrl, cookie: '__Host-muse=other', username: 'bob' })
    return new Response(JSON.stringify({ ...(body as object), id: 'a'.repeat(32), username: 'alice', revision: 1 }), { status: 201 })
  })
  await expect(new MuseFeedbackClient({ ...options, fetcher }).submit(request)).rejects.toMatchObject({ code: 'account-changed' })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it.each([303, 401, 429, 500, 200])('does not acknowledge a non-create response (%s)', async (status) => {
  const { options } = await fixture()
  const client = new MuseFeedbackClient({ ...options, fetcher: async () => new Response('{}', { status }) })
  await expect(client.submit(request)).rejects.toBeInstanceOf(Error)
})

it('refuses mismatched receipts and never repeats an uncertain write', async () => {
  const { options } = await fixture()
  const invalid = new MuseFeedbackClient({ ...options, fetcher: async () => new Response(JSON.stringify({ id: 'a'.repeat(32), username: 'bob', revision: 1 }), { status: 201 }) })
  await expect(invalid.submit(request)).rejects.toMatchObject({ code: 'unconfirmed' })
  const fetcher: typeof fetch = vi.fn(async () => { throw new Error('private upstream detail') })
  await expect(new MuseFeedbackClient({ ...options, fetcher }).submit(request)).rejects.toMatchObject({ code: 'unconfirmed', message: 'MUSE feedback: unconfirmed' })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('retains a sign-in failure before any write and rejects HTML disguised as a created record', async () => {
  const { options, seen } = await fixture()
  const stored = await readMuseSession(options.sessionFile, options.baseUrl)
  if (!stored) throw new Error('No stored test session')
  await clearMuseSessionIfUnchanged(options.sessionFile, stored)
  await expect(new MuseFeedbackClient(options).submit(request)).rejects.toMatchObject({ code: 'sign-in-required' })
  expect(seen).toHaveLength(0)
  await writeMuseSession(options.sessionFile, { baseUrl: options.baseUrl, username: 'alice', cookie: '__Host-muse=private-cookie-value' })
  await expect(new MuseFeedbackClient({ ...options, fetcher: async () => new Response('<html>login</html>', { status: 201 }) }).submit(request))
    .rejects.toMatchObject({ code: 'unconfirmed' })
})

it('does not upload a missing target, oversized note or unavailable diagnostics', async () => {
  const { options, seen } = await fixture()
  await expect(new MuseFeedbackClient({ ...options, readMessages: () => [] }).submit(request)).rejects.toMatchObject({ code: 'invalid-input' })
  await expect(new MuseFeedbackClient(options).submit({ ...request, text: 'x'.repeat(5001) })).rejects.toMatchObject({ code: 'invalid-input' })
  await expect(new MuseFeedbackClient({ ...options, secrets: async () => { throw new Error('private') } }).submit({ ...request, includeDiagnostics: true })).rejects.toMatchObject({ code: 'unavailable' })
  expect(seen).toHaveLength(0)
})

it('redacts both credential records and configured references rather than returning them in diagnostic fields', async () => {
  const ctx = new Context()
  try {
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(MemoryCredentials)
    await ctx.credentials.modifyRecord(credentialKey('provider', 'test'), async () => ({ kind: 'api-key', key: 'record-secret-value' }))
    expect(await feedbackSecrets(ctx)).toContain('record-secret-value')
  } finally { await ctx.fiber.dispose() }
  const configured = await configurationFixture({ hmr: false, rows: [
    { id: 'config-editor', name: 'cordis:editor' }, { id: 'settings', name: 'cordis:settings' },
    { id: 'credentials', name: 'cordis:credentials', config: { MY_CUSTOM_REF: 'custom-reference-value' } },
    { id: 'llm', name: 'cordis:llm' }, { id: 'deepseek', name: 'cordis:deepseek', config: { apiKeyEnv: 'MY_CUSTOM_REF' } },
  ], builtins: { llm: LlmRuntime, credentials: MemoryCredentials, deepseek: DeepSeekApiKey } })
  expect(await feedbackSecrets(configured.ctx)).toContain('custom-reference-value')
})

it('sends the authenticated JSON body through an actual HTTP listener and receives its saved receipt', async () => {
  const setup = await fixture(), received: string[] = []
  const routes: Array<{ url: string | undefined; method: string | undefined; cookie: string | undefined }> = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    req.on('end', () => {
      received.push(Buffer.concat(chunks).toString('utf8'))
      routes.push({ url: req.url, method: req.method, cookie: req.headers.cookie })
      const value: unknown = JSON.parse(received[0]!)
      res.writeHead(201, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ...(value as object), id: 'a'.repeat(32), username: 'alice', revision: 1 }))
    })
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  try {
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    await writeMuseSession(setup.options.sessionFile, { baseUrl, username: 'alice', cookie: '__Host-muse=private-cookie-value' })
    const { fetcher: _fetcher, ...options } = setup.options
    expect(await new MuseFeedbackClient({ ...options, baseUrl }).submit(request)).toEqual({ id: 'a'.repeat(32), revision: 1 })
    expect(received).toHaveLength(1)
    expect(routes).toEqual([{ url: '/api/muse.feedback', method: 'POST', cookie: '__Host-muse=private-cookie-value' }])
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => { server.close((error) => { if (error) reject(error); else resolve() }) })
  }
})

it('redacts ambient credentials without requiring a credentials provider', async () => {
  vi.stubEnv('MUSE_FEEDBACK_TEST_TOKEN', 'ambient-private-value')
  const context = new Context()
  try { expect(await feedbackSecrets(context)).toContain('ambient-private-value') }
  finally { await context.fiber.dispose() }
})

it('collects record environment values while ignoring opaque grants and absent records', async () => {
  const context = new Context()
  await context.plugin(LlmRuntime)
  await context.plugin(MemoryCredentials)
  try {
    await context.credentials.modifyRecord(credentialKey('provider', 'environment'), async () => ({ kind: 'api-key', env: { AWS_TOKEN: 'record-env-secret' } }))
    await context.credentials.modifyRecord(credentialKey('provider', 'opaque'), async () => ({ kind: 'grant', payload: { secret: 'opaque-payload' } }))
    await context.credentials.modifyRecord(credentialKey('provider', 'ambient'), async () => ({ kind: 'api-key' }))
    const disappearing = credentialKey('provider', 'removed')
    await context.credentials.modifyRecord(disappearing, async () => ({ kind: 'api-key', key: 'removed-secret' }))
    const list = context.credentials.listRecords.bind(context.credentials)
    vi.spyOn(context.credentials, 'listRecords').mockImplementation(async () => {
      const snapshot = await list(); await context.credentials.deleteRecord(disappearing); return snapshot
    })
    context.llm.registerConfigurableProviders([{ provider: 'ambient', displayName: 'Ambient', settingsNs: 'absent-settings', settingsPath: [] }])
    const result = await feedbackSecrets(context)
    expect(result).toContain('record-env-secret')
    expect(result).not.toContain('opaque-payload')
    expect(result).not.toContain('removed-secret')
  } finally { await context.fiber.dispose() }
})

it.each(['nested', 'primitive', 'absent', 'unconfigured'] as const)(
  'reads provider-declared nested credential references without guessing missing configuration (%s)', async (kind) => {
    const fixture = await configurationFixture({ hmr: false, rows: [
      { id: 'config-editor', name: 'cordis:editor' }, { id: 'settings', name: 'cordis:settings' },
      { id: 'credentials', name: 'cordis:credentials', config: { MY_CUSTOM_REF: 'nested-reference-secret' } },
      { id: 'llm', name: 'cordis:llm' }, { id: 'deepseek', name: 'cordis:deepseek', config: { apiKeyEnv: 'MY_CUSTOM_REF' } },
    ], builtins: { llm: LlmRuntime, credentials: MemoryCredentials, deepseek: DeepSeekApiKey } })
    const routes = fixture.ctx.llm.listConfigurableProviders()
    vi.spyOn(fixture.ctx.llm, 'listConfigurableProviders').mockReturnValue(routes.map(row => ({ ...row, settingsPath: ['nested', 'profile'] })))
    const describe = fixture.ctx.settings.describe.bind(fixture.ctx.settings)
    vi.spyOn(fixture.ctx.settings, 'describe').mockImplementation(options => describe(options).map(row => String(row.ns) === 'deepseek'
      ? { ...row, value: kind === 'nested' ? { nested: { profile: { apiKeyEnv: 'MY_CUSTOM_REF' } } }
        : kind === 'unconfigured' ? { nested: { profile: { apiKeyEnv: 'MISSING_REF' } } }
          : kind === 'primitive' ? { nested: 7 } : undefined } : row))
    expect((await feedbackSecrets(fixture.ctx)).includes('nested-reference-secret')).toBe(kind === 'nested')
  },
)

it('refuses unavailable transcript targets and empty or oversized session identifiers before posting', async () => {
  const { options, seen } = await fixture()
  await expect(new MuseFeedbackClient({ ...options, readMessages: () => undefined }).submit(request))
    .rejects.toMatchObject({ code: 'invalid-input' })
  for (const sessionId of ['', 'x'.repeat(201)] as SessionId[]) {
    await expect(new MuseFeedbackClient(options).submit({ ...request, sessionId })).rejects.toMatchObject({ code: 'invalid-input' })
  }
  expect(seen).toHaveLength(0)
})

it('uses empty visible excerpts for a task with no assistant answer and skips non-user messages', async () => {
  const { options, seen } = await fixture()
  const toolMessages: Message[] = [messages[0]!, { id: 'system-one' as MessageId, role: 'user', source: { kind: 'system-prompt' },
    content: [{ type: 'text', text: 'SYSTEM_MESSAGE_MUST_NOT_UPLOAD' }] }]
  const client = new MuseFeedbackClient({ ...options, readMessages: () => toolMessages, secrets: async () => ['xx', 'private-api-value'] })
  await client.submit({ sessionId, target: { kind: 'session' }, includeDiagnostics: true })
  const body = bodyOf(seen[0])
  expect(body).toContain('Write my bird story [redacted]')
  expect(body).not.toContain('SYSTEM_MESSAGE_MUST_NOT_UPLOAD')
  expect(body).toContain('Related assistant answer')
  expect(body).toContain('Category: unspecified')
})

it('classifies explicit positive feedback as other and refuses an oversized combined diagnostic body', async () => {
  const { options, seen } = await fixture()
  await new MuseFeedbackClient(options).submit({ ...request, target: { ...request.target, rating: 'positive' } })
  const submitted: unknown = JSON.parse(bodyOf(seen[0]))
  expect(submitted).toMatchObject({ category: 'other' })
  const longMessages = messages.map(message => ({ ...message, content: [{ type: 'text' as const, text: '中'.repeat(2000) }] }))
  await expect(new MuseFeedbackClient({ ...options, excerptChars: 2000, readMessages: () => longMessages }).submit({
    ...request, text: 'feedback '.repeat(555), includeDiagnostics: true,
  })).rejects.toMatchObject({ code: 'invalid-input' })
  expect(seen).toHaveLength(1)
})

it.each([null, [], 'private-string', { id: 1 }, { id: 'invalid' }, { revision: 2 },
  { username: 'other' }, { title: 'different' }, { body: 'different' }, { category: 'other' }])(
  'requires every created receipt field to match the submitted account and body (%j)', async (invalid) => {
    const { options } = await fixture()
    const client = new MuseFeedbackClient({ ...options, fetcher: async (_url, init) => {
      const sent: unknown = JSON.parse(bodyOf(init))
      if (typeof sent !== 'object' || sent === null) throw new Error('Feedback body must be an object')
      const valid: object = { ...sent, id: 'a'.repeat(32), revision: 1, username: 'alice' }
      return Response.json(typeof invalid === 'object' && invalid !== null && !Array.isArray(invalid) ? { ...valid, ...invalid } : invalid, { status: 201 })
    } })
    await expect(client.submit(request)).rejects.toMatchObject({ code: 'unconfirmed' })
  },
)

it('keeps a saved receipt uncertain when local session storage becomes unreadable after the POST', async () => {
  const { options } = await fixture()
  const client = new MuseFeedbackClient({ ...options, fetcher: async (_url, init) => {
    const sent: unknown = JSON.parse(bodyOf(init))
    if (typeof sent !== 'object' || sent === null) throw new Error('Feedback body must be an object')
    const valid: object = { ...sent, id: 'a'.repeat(32), revision: 1, username: 'alice' }
    await rm(options.sessionFile)
    await mkdir(options.sessionFile)
    return Response.json(valid, { status: 201 })
  } })
  await expect(client.submit(request)).rejects.toMatchObject({ code: 'unconfirmed' })
})

it('still masks the session cookie, known secrets and opaque tokens now that every submission carries version and system', async () => {
  vi.stubEnv('DSH_CLIENT_PRODUCT_VERSION', '1.3.7'); vi.stubEnv('DSH_CLIENT_VERSION', '0.9.1')
  const { options, seen } = await fixture()
  const client = new MuseFeedbackClient({ ...options, system: 'darwin 25.1.0 (arm64)' })
  const opaque = 'Zq7'.repeat(14)
  await client.submit({
    ...request,
    title: 'Saw private-api-value in the title',
    text: `cookie __Host-muse=private-cookie-value and private-api-value and token ${opaque} leaked`,
    includeDiagnostics: true,
  })
  const sent = bodyOf(seen[0])
  for (const leak of ['private-cookie-value', 'private-api-value', opaque]) expect(sent).not.toContain(leak)
  expect(sent).toContain('[redacted]')
  expect(sent).toContain('Product version: 1.3.7'); expect(sent).toContain('Build version: 0.9.1'); expect(sent).toContain('System: darwin 25.1.0 (arm64)')
})
