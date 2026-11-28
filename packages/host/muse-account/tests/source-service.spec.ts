/** Account-token source-service transport, episode file checks, polling and owned fetch lifecycle. */
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseSourceClient, MuseSourceError } from '../src/source-service.ts'
import type { MuseSourceControl, MuseSourceEpisode, MuseSourceOptions } from '../src/source-service.ts'
import { writeMuseSession } from '../src/session.ts'

const origin = 'https://muse.test'
const token = 'T'.repeat(43)
const cookie = `__Host-muse=${token}`
const prefix = `${origin}/api/muse-client/source`
const storage = 'https://muse.tos-cn-beijing.volces.com/muse-source/hongguo/770'
const id = '0f8fad5b-d9cb-469f-a165-70867728950e'
const clients: MuseSourceClient[] = []
const directories: string[] = []

afterEach(async () => {
  await Promise.all(clients.splice(0).map(client => client.dispose()))
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

const content = (episode: number) => `episode ${episode} video bytes`
const sha = (text: string) => createHash('sha256').update(text).digest('hex')
const ready = (episode: number, patch: Record<string, unknown> = {}) => ({ episode, state: 'ready', bytes: Buffer.byteLength(content(episode)),
  sha256: sha(content(episode)), width: 720, height: 1280, durationMs: 77_000, codec: 'h264', url: `${storage}/${episode}.mp4?sig=x`,
  expiresAt: 1, ...patch })
const described = (episodes: object[], patch: Record<string, unknown> = {}) => ({ id, platform: 'hongguo', workId: '770', title: '测试剧',
  episodeCount: 80, quality: 'auto', purpose: 'view', state: 'preparing', total: episodes.length, episodes, ...patch })

type Route = (url: URL, init: RequestInit | undefined) => Response | Promise<Response>

type FixtureOptions = Partial<MuseSourceOptions> & { globalTransport?: true }

async function fixture(routes: Record<string, Route>, overrides: FixtureOptions = {}, signedIn = true) {
  const { globalTransport, ...options } = overrides
  const directory = await mkdtemp(join(tmpdir(), 'muse-source-client-'))
  directories.push(directory)
  const sessionFile = join(directory, 'session.json'), tempDir = join(directory, 'parts')
  await (await import('node:fs/promises')).mkdir(tempDir)
  if (signedIn) await writeMuseSession(sessionFile, { baseUrl: origin, username: 'alice', cookie })
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (url.origin === new URL(storage).origin) {
      const episode = Number(/\/(\d+)\.mp4$/u.exec(url.pathname)?.[1])
      return (routes.file ?? (() => new Response(content(episode))))(url, init)
    }
    const key = `${init?.method ?? 'GET'} ${url.pathname.slice('/api/muse-client/source'.length)}`
    const route = routes[key] ?? routes[key.replace(/[0-9a-f-]{36}$/u, ':id')]
    if (route === undefined) return Response.json({ error: 'not-found', message: '没有这个接口' }, { status: 404 })
    return await route(url, init)
  })
  if (globalTransport) vi.stubGlobal('fetch', fetcher)
  const client = new MuseSourceClient({ baseUrl: origin, sessionFile, path: '/api/muse-client/source', client: 'desktop',
    requestTimeoutMs: 60_000, pollIntervalMs: 1, outageMs: 60_000, maxReplyBytes: 65_536, fileTimeoutMs: 60_000,
    maxFileBytes: 1_048_576, ...globalTransport ? {} : { fetcher }, ...options })
  clients.push(client)
  const received: Array<{ episode: MuseSourceEpisode; text: string }> = []
  const control = (patch: Partial<MuseSourceControl> = {}): MuseSourceControl => ({ signal: new AbortController().signal, tempDir,
    onEpisode: async (episode) => {
      received.push({ episode, text: await readFile(episode.tempPath, 'utf8') })
      await rm(episode.tempPath)
    }, ...patch })
  return { client, fetcher, sessionFile, tempDir, received, control }
}

function call(fetcher: ReturnType<typeof vi.fn<typeof fetch>>, index: number) {
  const [input, init] = fetcher.mock.calls[index] ?? []
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url
  return { url, method: init?.method ?? 'GET', headers: new Headers(init?.headers), body: init?.body, redirect: init?.redirect }
}

function sentJson(fetcher: ReturnType<typeof vi.fn<typeof fetch>>, index: number): unknown {
  const { body } = call(fetcher, index)
  if (typeof body !== 'string') throw Error('The request carried no JSON text body')
  return JSON.parse(body)
}

it('is available only when signed in and the service answers that it is enabled', async () => {
  const on = await fixture({ 'GET /status': () => Response.json({ enabled: true, dailyLimit: 200, usedToday: 0 }) })
  expect(await on.client.available(new AbortController().signal)).toBe(true)
  const sent = call(on.fetcher, 0)
  expect(sent.url).toBe(`${prefix}/status`)
  expect(sent.headers.get('x-muse-account-token')).toBe(token)
  expect(sent.headers.get('x-muse-client')).toBe('desktop')
  expect(sent.headers.has('cookie')).toBe(false)
  expect(sent.headers.has('origin')).toBe(false)
  expect(sent.redirect).toBe('manual')

  const off = await fixture({ 'GET /status': () => Response.json({ enabled: false }) })
  expect(await off.client.available(new AbortController().signal)).toBe(false)
  const page = await fixture({ 'GET /status': () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }) })
  expect(await page.client.available(new AbortController().signal)).toBe(false)
  const absent = await fixture({})
  expect(await absent.client.available(new AbortController().signal)).toBe(false)
  const signedOut = await fixture({ 'GET /status': () => Response.json({ enabled: true }) }, {}, false)
  expect(await signedOut.client.available(new AbortController().signal)).toBe(false)
  expect(signedOut.fetcher).not.toHaveBeenCalled()
})

it('asks once, fetches ready episodes at once and the rest as the server stores them', async () => {
  let reads = 0
  const f = await fixture({
    'POST /downloads': () => Response.json(described([ready(1), { episode: 2, state: 'queued' }]), { status: 202 }),
    'GET /downloads/:id': () => Response.json(described(++reads < 2 ? [ready(1), { episode: 2, state: 'running' }] : [ready(1), ready(2)],
      reads < 2 ? {} : { state: 'done' })),
  })
  const started: unknown[] = [], progress: unknown[] = []
  const result = await f.client.fetch({ platform: 'hongguo', workId: '770', episodes: [1, 2], quality: 'auto', purpose: 'view' },
    f.control({ onStart: (work) => { started.push(work) }, onProgress: (value) => { progress.push(value) } }))
  expect(sentJson(f.fetcher, 0)).toEqual({ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view', episodes: [1, 2] })
  expect(started).toEqual([{ title: '测试剧', episodeCount: 80 }])
  expect(f.received.map(item => [item.episode.index, item.text, item.episode.durationSeconds, item.episode.videoCodec, item.episode.width]))
    .toEqual([[1, content(1), 77, 'h264', 720], [2, content(2), 77, 'h264', 720]])
  expect(result).toEqual({ title: '测试剧', episodeCount: 80, fetched: 2, held: 0, shortfalls: [] })
  expect(progress.at(-1)).toEqual({ total: 2, ready: 2, preparing: 0, failed: 0, skipped: 0 })
  const files = f.fetcher.mock.calls.map((_, index) => call(f.fetcher, index)).filter(sent => sent.url?.startsWith(storage))
  expect(files.map(sent => [sent.redirect, sent.headers.has('x-muse-account-token'), sent.headers.has('cookie')]))
    .toEqual([['error', false, false], ['error', false, false]])
  expect(await readdir(f.tempDir)).toEqual([])
})

it('reports an unknown episode count, duration and codec as null', async () => {
  const f = await fixture({ 'POST /downloads': () => Response.json(described([ready(1, { durationMs: null, codec: undefined })],
    { state: 'done', episodeCount: undefined })) })
  const started: unknown[] = []
  const result = await f.client.fetch({ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' },
    f.control({ onStart: (work) => { started.push(work) } }))
  expect(started).toEqual([{ title: '测试剧', episodeCount: null }])
  expect(result.episodeCount).toBeNull()
  expect(f.received.map(item => [item.episode.durationSeconds, item.episode.videoCodec])).toEqual([[null, null]])
})

it('uses the global transport for service requests and storage files when none is injected', async () => {
  const f = await fixture({ 'POST /downloads': () => Response.json(described([ready(1)], { state: 'done' })) }, { globalTransport: true })
  const result = await f.client.fetch({ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' }, f.control())
  expect(result.fetched).toBe(1)
  expect(f.fetcher).toHaveBeenCalledTimes(2)
})

it('does not fetch bytes the caller already holds', async () => {
  const f = await fixture({ 'POST /downloads': () => Response.json(described([ready(1), ready(2)], { state: 'done' })) })
  const result = await f.client.fetch({ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' },
    f.control({ have: async facts => facts.index === 1 && facts.sha256 === sha(content(1)) }))
  expect(result.held).toBe(1)
  expect(result.fetched).toBe(1)
  expect(f.received.map(item => item.episode.index)).toEqual([2])
  expect(sentJson(f.fetcher, 0)).not.toHaveProperty('episodes')
})

it('reports skipped, failed, missing and retry-waiting episodes without waiting for the retry', async () => {
  const later = Date.now() + 600_000
  const f = await fixture({ 'POST /downloads': () => Response.json(described([ready(1),
    { episode: 2, state: 'failed', code: 'source_unavailable', error: '红果没有返回片源' }, { episode: 3, state: 'skipped' },
    { episode: 4, state: 'missing' }, { episode: 5, state: 'queued', attempts: 1, code: 'operation_failed', retryAt: later },
    { episode: 6, state: 'queued', attempts: 2 }], { state: 'preparing' })) })
  const progress: unknown[] = []
  const result = await f.client.fetch({ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'transcribe' },
    f.control({ onProgress: (value) => { progress.push(value) } }))
  expect(progress.at(-1)).toEqual({ total: 6, ready: 1, preparing: 2, failed: 2, skipped: 1 })
  expect(result.shortfalls).toEqual([
    { episode: 2, kind: 'failed', code: 'source_unavailable', reason: '红果没有返回片源', retryAt: null },
    { episode: 3, kind: 'skipped', code: null, reason: null, retryAt: null },
    { episode: 4, kind: 'missing', code: null, reason: null, retryAt: null },
    { episode: 5, kind: 'retry', code: 'operation_failed', reason: null, retryAt: later },
    { episode: 6, kind: 'retry', code: null, reason: null, retryAt: null },
  ])
  expect(f.fetcher.mock.calls.filter((_, index) => call(f.fetcher, index).url?.startsWith(`${prefix}/downloads/`))).toEqual([])
})

it('keeps waiting for a retry that is due now', async () => {
  let reads = 0
  const f = await fixture({
    'POST /downloads': () => Response.json(described([{ episode: 1, state: 'queued', attempts: 1, code: 'x', retryAt: Date.now() - 1 }])),
    'GET /downloads/:id': () => Response.json(described(++reads < 3 ? [{ episode: 1, state: 'running' }] : [ready(1)])),
  })
  expect((await f.client.fetch({ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' }, f.control())).fetched).toBe(1)
  expect(reads).toBe(3)
})

it('refuses a file whose size or SHA-256 differs from the service and deletes it', async () => {
  for (const file of [() => new Response('other bytes of a different length'), () => new Response(content(1).toUpperCase())]) {
    const f = await fixture({ 'POST /downloads': () => Response.json(described([ready(1)], { state: 'done' })), file })
    await expect(f.client.fetch({ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' }, f.control()))
      .rejects.toMatchObject({ code: 'checksum-mismatch' })
    expect(await readdir(f.tempDir)).toEqual([])
    expect(f.received).toEqual([])
  }
  const big = await fixture({ 'POST /downloads': () => Response.json(described([ready(1)], { state: 'done' })) }, { maxFileBytes: 4 })
  await expect(big.client.fetch({ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' }, big.control()))
    .rejects.toMatchObject({ code: 'file-too-large' })
  const broken = await fixture({ 'POST /downloads': () => Response.json(described([ready(1)], { state: 'done' })),
    file: () => new Response('gone', { status: 403 }) })
  await expect(broken.client.fetch({ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' }, broken.control()))
    .rejects.toMatchObject({ code: 'download-failed' })
  expect(await readdir(broken.tempDir)).toEqual([])
})

it('replaces a part left by an interrupted earlier fetch', async () => {
  const f = await fixture({ 'POST /downloads': () => Response.json(described([ready(1)], { state: 'done' })) })
  await writeFile(join(f.tempDir, '0001.part'), 'stale')
  await f.client.fetch({ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' }, f.control())
  expect(f.received.map(item => item.text)).toEqual([content(1)])
})

it('rides out a short outage while waiting and gives up after the configured time', async () => {
  let reads = 0
  const short = await fixture({
    'POST /downloads': () => Response.json(described([{ episode: 1, state: 'queued' }])),
    'GET /downloads/:id': () => ++reads < 3 ? new Response('bad gateway', { status: 502, headers: { 'content-type': 'text/html' } })
      : Response.json(described([ready(1)])),
  })
  expect((await short.client.fetch({ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' }, short.control())).fetched).toBe(1)
  const long = await fixture({
    'POST /downloads': () => Response.json(described([{ episode: 1, state: 'queued' }])),
    'GET /downloads/:id': () => Response.json({ error: 'busy' }, { status: 503 }),
  }, { outageMs: 0 })
  await expect(long.client.fetch({ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' }, long.control()))
    .rejects.toMatchObject({ code: 'service-unavailable' })
})

it('passes the service\'s sentence for a refused request and maps statuses to fixed codes', async () => {
  const cases: Array<[Response, string, string | undefined]> = [
    [Response.json({ error: 'too-many-episodes', message: '这部剧有 400 集，一次最多 300 集，请分批' }, { status: 400 }), 'invalid-input', '这部剧有 400 集，一次最多 300 集，请分批'],
    [Response.json({ error: 'catalog-unavailable', message: '取不到这部剧的目录：x' }, { status: 502 }), 'catalog-unavailable', '取不到这部剧的目录：x'],
    [Response.json({ error: 'sign-in-required', message: '请先登录 Muse' }, { status: 401 }), 'sign-in-required', undefined],
    [Response.json({ error: 'identity-unavailable', message: '暂时无法确认' }, { status: 503 }), 'service-unavailable', undefined],
    [Response.json({ error: 'internal', message: '服务内部出错' }, { status: 500 }), 'unconfirmed', undefined],
  ]
  for (const [response, code, reason] of cases) {
    const f = await fixture({ 'POST /downloads': () => response })
    const error = await f.client.fetch({ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' }, f.control()).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(MuseSourceError)
    expect(error).toMatchObject({ code, reason })
  }
})

it('rejects replies that echo the token, exceed the reply bound or do not match the request fields', async () => {
  const echo = await fixture({ 'POST /downloads': () => Response.json(described([], { title: token })) })
  await expect(echo.client.fetch({ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' }, echo.control()))
    .rejects.toMatchObject({ code: 'invalid-response' })
  const large = await fixture({ 'POST /downloads': () => Response.json(described([], { title: 'x'.repeat(2000) })) }, { maxReplyBytes: 1024 })
  await expect(large.client.fetch({ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' }, large.control()))
    .rejects.toMatchObject({ code: 'invalid-response' })
  const plain = await fixture({ 'POST /downloads': () => Response.json(described([ready(1, { url: 'http://muse.tos-cn-beijing.volces.com/1.mp4' })])) })
  await expect(plain.client.fetch({ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' }, plain.control()))
    .rejects.toMatchObject({ code: 'invalid-response' })
})

it('maps transport failures: an unconfirmed submission, an unreachable or slow read, and bad reply bytes', async () => {
  const job = { platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' } as const
  const queued = () => Response.json(described([{ episode: 1, state: 'queued' }]))
  const post = await fixture({ 'POST /downloads': () => { throw new TypeError('socket hang up') } })
  await expect(post.client.fetch(job, post.control())).rejects.toMatchObject({ code: 'unconfirmed' })
  const down = await fixture({ 'POST /downloads': queued, 'GET /downloads/:id': () => { throw new TypeError('socket hang up') } }, { outageMs: 0 })
  await expect(down.client.fetch(job, down.control())).rejects.toMatchObject({ code: 'unavailable' })
  const slow = await fixture({ 'POST /downloads': queued, 'GET /downloads/:id': async (_url, init) => await new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => { reject(new Error('the request was aborted')) })
  }) }, { outageMs: 0, requestTimeoutMs: 5 })
  await expect(slow.client.fetch(job, slow.control())).rejects.toMatchObject({ code: 'timeout' })
  const replies: Array<() => Response> = [
    () => new Response('not json', { headers: { 'content-type': 'application/json' } }),
    () => new Response(new Uint8Array([0xff, 0xfe]), { headers: { 'content-type': 'application/json; charset=utf-8' } }),
    () => new Response(null, { status: 200 }),
    () => new Response(null, { status: 200, headers: { 'content-type': 'application/json' } }),
    () => Response.json(described([ready(1, { url: 'not a url' })])),
    () => Response.json({ id: 'not-a-request' }),
  ]
  for (const reply of replies) {
    const f = await fixture({ 'POST /downloads': reply })
    await expect(f.client.fetch(job, f.control())).rejects.toMatchObject({ code: 'invalid-response' })
  }
})

it('fails a file fetch whose transfer breaks or never starts, and leaves no part behind', async () => {
  const job = { platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' } as const
  const done = () => Response.json(described([ready(1)], { state: 'done' }))
  const refused = await fixture({ 'POST /downloads': done, file: () => { throw new TypeError('connection reset') } })
  await expect(refused.client.fetch(job, refused.control())).rejects.toMatchObject({ code: 'download-failed' })
  expect(await readdir(refused.tempDir)).toEqual([])
  const broken = await fixture({ 'POST /downloads': done, file: () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('episode')); controller.error(new Error('reset')) },
  })) })
  await expect(broken.client.fetch(job, broken.control())).rejects.toMatchObject({ code: 'download-failed' })
  expect(await readdir(broken.tempDir)).toEqual([])
})

it('reports an unreadable session file as unavailable and a damaged one mid-fetch as an account change', async () => {
  const job = { platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' } as const
  const unreadable = await fixture({})
  await writeFile(unreadable.sessionFile, 'not json')
  await expect(unreadable.client.fetch(job, unreadable.control())).rejects.toMatchObject({ code: 'unavailable' })
  const session = { file: '' }
  const damaged = await fixture({
    'POST /downloads': async () => {
      await writeFile(session.file, '{')
      return Response.json(described([ready(1)], { state: 'done' }))
    },
  })
  session.file = damaged.sessionFile
  await expect(damaged.client.fetch(job, damaged.control())).rejects.toMatchObject({ code: 'account-changed' })
})

it('stops with account-changed when another account signs in during a fetch', async () => {
  const session = { file: '' }
  const f = await fixture({
    'POST /downloads': () => Response.json(described([{ episode: 1, state: 'queued' }])),
    'GET /downloads/:id': async () => {
      await writeMuseSession(session.file, { baseUrl: origin, username: 'bob', cookie: `__Host-muse=${'B'.repeat(43)}` })
      return Response.json(described([ready(1)]))
    },
  })
  session.file = f.sessionFile
  await expect(f.client.fetch({ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' }, f.control()))
    .rejects.toMatchObject({ code: 'account-changed' })
  expect(f.received).toEqual([])
})

it('requires sign-in to fetch', async () => {
  const f = await fixture({}, {}, false)
  await expect(f.client.fetch({ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' }, f.control()))
    .rejects.toMatchObject({ code: 'sign-in-required' })
  expect(f.fetcher).not.toHaveBeenCalled()
})

it('cancels a waiting fetch on caller abort and on disposal, and settles before disposal returns', async () => {
  const queued = { 'POST /downloads': () => Response.json(described([{ episode: 1, state: 'queued' }])),
    'GET /downloads/:id': () => Response.json(described([{ episode: 1, state: 'queued' }])) }
  const f = await fixture(queued, { pollIntervalMs: 60_000 })
  const caller = new AbortController()
  const pending = f.client.fetch({ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' }, f.control({ signal: caller.signal }))
  await vi.waitFor(() => { expect(f.fetcher).toHaveBeenCalledTimes(1) })
  caller.abort()
  await expect(pending).rejects.toMatchObject({ code: 'cancelled' })

  const inFlight = await fixture({ 'POST /downloads': queued['POST /downloads'],
    'GET /downloads/:id': async (_url, init) => await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => { reject(new Error('the request was aborted')) })
    }) })
  const reading = new AbortController()
  const polling = inFlight.client.fetch({ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' }, inFlight.control({ signal: reading.signal }))
  await vi.waitFor(() => { expect(inFlight.fetcher).toHaveBeenCalledTimes(2) })
  reading.abort()
  await expect(polling).rejects.toMatchObject({ code: 'cancelled' })

  const g = await fixture(queued, { pollIntervalMs: 60_000 })
  let settled = false
  const waiting = g.client.fetch({ platform: 'hongguo', workId: '770', quality: 'auto', purpose: 'view' }, g.control())
    .catch((error: unknown) => { settled = true; throw error })
  await vi.waitFor(() => { expect(g.fetcher).toHaveBeenCalledTimes(1) })
  await g.client.dispose()
  expect(settled).toBe(true)
  await expect(waiting).rejects.toMatchObject({ code: 'cancelled' })
})

it('reads danmaku with the account token and returns one entry per requested episode in order', async () => {
  const answer = { platform: 'hongguo', workId: '770', episodes: [
    { episode: 2, ok: true, total: 5, pages: 1, truncated: false, items: [{ offsetMs: 800, text: '好看', likes: 1, plusOnes: 0 }] },
    { episode: 1, ok: false, code: 'RATE_LIMITED', retryable: true },
  ] }
  const f = await fixture({ 'GET /danmaku': () => Response.json(answer) })
  const episodes = await f.client.danmaku({ platform: 'hongguo', workId: '770', episodes: [2, 1] }, new AbortController().signal)
  expect(episodes).toEqual(answer.episodes)
  const sent = call(f.fetcher, 0)
  expect(sent.url).toBe(`${prefix}/danmaku?platform=hongguo&workId=770&episodes=2%2C1`)
  expect(sent.headers.get('x-muse-account-token')).toBe(token)
  expect(sent.method).toBe('GET')
})

it('refuses a danmaku answer for other episodes and maps a refused read', async () => {
  const request = { platform: 'hongguo', workId: '770', episodes: [1] } as const
  const other = await fixture({ 'GET /danmaku': () => Response.json({ episodes: [{ episode: 3, ok: false, code: 'x', retryable: false }] }) })
  await expect(other.client.danmaku(request, new AbortController().signal)).rejects.toMatchObject({ code: 'invalid-response' })
  const refused = await fixture({ 'GET /danmaku': () => Response.json({ error: 'danmaku-unavailable', message: '暂时读不到弹幕' }, { status: 502 }) })
  await expect(refused.client.danmaku(request, new AbortController().signal)).rejects.toMatchObject({ code: 'service-unavailable' })
  const signedOut = await fixture({}, {}, false)
  await expect(signedOut.client.danmaku(request, new AbortController().signal)).rejects.toMatchObject({ code: 'sign-in-required' })
})
