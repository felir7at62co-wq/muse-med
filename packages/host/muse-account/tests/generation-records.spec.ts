/** The list of generation records from the console's copy, as the signed-in account. */
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseGenerationRecordsClient, museGenerationRecordsFailure } from '../src/generation-records.ts'
import { writeMuseSession } from '../src/session.ts'

const origin = 'https://muse.test'
const token = 'T'.repeat(43)
const directories: string[] = []
const row = {
  id: 'g1', kind: 'video', status: 'done', who: { account: 'u1', name: '甲' }, project: '盛夏', purpose: 'shot', episode: 3,
  model: 'seedance-2',
  prompt_preview: '雨夜街头', startedAt: '2026-11-26T10:00:00+08:00', finishedAt: '2026-11-26T10:02:00+08:00',
  cost: { fen: 120, state: 'estimated', records: 1 },
  outputs: [{ ref: 'o1', type: 'video', w: 720, h: 1280, sec: 5, thumb: true, adopted: false }], moreOutputs: 0, error: null,
  secret_field: 'dropped',
}

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

type Reply = (url: string, init?: RequestInit) => Response | Promise<Response>
const urlOf = (input: RequestInfo | URL | undefined) =>
  input instanceof Request ? input.url : input instanceof URL ? input.href : String(input)

async function fixture(reply: Reply, signedIn = true) {
  const directory = await mkdtemp(join(tmpdir(), 'muse-generation-records-'))
  directories.push(directory)
  const sessionFile = join(directory, 'session.json')
  if (signedIn) await writeMuseSession(sessionFile, { baseUrl: origin, username: 'alice', cookie: `__Host-muse=${token}` })
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => await reply(urlOf(input), init))
  const client = new MuseGenerationRecordsClient({
    baseUrl: origin, sessionFile, consolePath: '/console/api', requestTimeoutMs: 60_000, fetcher,
  })
  return { client, fetcher, sessionFile }
}

const failed = (error: unknown) => museGenerationRecordsFailure(error)
const code = async (promise: Promise<unknown>) => await promise.then(() => 'resolved', (error: unknown) => failed(error).code)

it('reads a page of records from the console with the account token and its filters, and drops unknown fields', async () => {
  const window = { from: '2026-11-01', to: '2026-11-26' }
  const { client, fetcher } = await fixture(() => Response.json({ items: [row], next: 'c2', window }))
  const page = await client.records({ state: 'done', q: '雨夜', who: '', limit: 20 })
  expect(page.next).toBe('c2')
  expect(page.items[0]).not.toHaveProperty('secret_field')
  expect(page.items[0]).toMatchObject({ purpose: 'shot', episode: 3 })
  expect(page.items[0]?.outputs[0]?.ref).toBe('o1')
  const [input, init] = fetcher.mock.calls[0]!
  expect(urlOf(input)).toBe(`${origin}/console/api/generations?state=done&q=%E9%9B%A8%E5%A4%9C&limit=20`)
  expect(init?.headers).toEqual({ 'x-muse-account-token': token, accept: 'application/json' })
})

it('reads refusals as fixed codes, with the server sentence and never one holding the token', async () => {
  const replies: Response[] = [
    Response.json({ code: 'cursor_mismatch' }, { status: 400 }),
    Response.json({ reason: '你没有权限看这些生成记录' }, { status: 403 }),
    Response.json({ reason: `token ${token}` }, { status: 403 }),
    new Response('down', { status: 503 }),
    Response.json({ items: [], next: token }),
  ]
  const { client } = await fixture(() => replies.shift()!)
  expect(await code(client.records({ cursor: 'old' }))).toBe('cursor-mismatch')
  const refused = await client.records({ who: 'u2' }).catch(failed)
  expect(refused).toMatchObject({ code: 'forbidden', reason: '你没有权限看这些生成记录' })
  expect(await client.records({ who: 'u2' }).catch(failed)).toMatchObject({ code: 'forbidden', reason: undefined })
  expect(await code(client.records({}))).toBe('not-offered')
  expect(await code(client.records({}))).toBe('invalid-response')
})

it('needs a saved login', async () => {
  const { client, fetcher } = await fixture(() => Response.json({}), false)
  expect(await code(client.records({}))).toBe('sign-in-required')
  expect(fetcher).not.toHaveBeenCalled()
})

it.each([
  { status: 401, reason: '登录已过期', expected: 'sign-in-required' },
  { status: 500, reason: '暂时不可用', expected: 'unavailable' },
  { status: 404, reason: '没有这个路由', expected: 'not-offered' },
  { status: 502, reason: '上游暂时不可用', expected: 'not-offered' },
])('reports HTTP $status when the console refuses a records request', async ({ status, reason, expected }) => {
  const { client } = await fixture(() => Response.json({ reason }, { status }))
  await expect(client.records({})).rejects.toMatchObject({ code: expected, reason })
})

it('uses an unfiltered URL with no query and rejects data outside the records schema', async () => {
  const { sessionFile, fetcher } = await fixture(() => Response.json({ items: [{ ...row, outputs: 'invalid' }], next: null }))
  vi.stubGlobal('fetch', fetcher)
  const client = new MuseGenerationRecordsClient({ baseUrl: origin, sessionFile, consolePath: '/console/api', requestTimeoutMs: 60_000 })
  expect(await code(client.records({}))).toBe('invalid-response')
  expect(urlOf(fetcher.mock.calls[0]?.[0])).toBe(`${origin}/console/api/generations`)
})

it.each([200, 204])('refuses a non-JSON records response with HTTP %i', async (status) => {
  const cancel = vi.fn()
  const body = status === 204 ? null : new ReadableStream({ cancel })
  const { client } = await fixture(() => new Response(body, { status, headers: { 'content-type': 'text/html' } }))
  expect(await code(client.records({}))).toBe('invalid-response')
  expect(cancel).toHaveBeenCalledTimes(status === 204 ? 0 : 1)
})

it('reports an unreadable session before reaching the console', async () => {
  const { client, fetcher, sessionFile } = await fixture(() => Response.json({}), false)
  await mkdir(sessionFile)
  expect(await code(client.records({}))).toBe('unavailable')
  expect(fetcher).not.toHaveBeenCalled()
})

it.each(['timeout', 'dispose'] as const)('cancels the records request on %s', async (which) => {
  const timer = new AbortController()
  const started = Promise.withResolvers<AbortSignal>()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(timer.signal)
  const { client } = await fixture(async (_url, init) => {
    const signal = init?.signal
    if (signal == null) throw new Error('Expected a request signal')
    const response = new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(new Error('Request cancelled')) }, { once: true })
    })
    started.resolve(signal)
    return await response
  })
  const result = code(client.records({}))
  const signal = await started.promise
  if (which === 'timeout') timer.abort()
  else client.dispose()
  expect(signal.aborted).toBe(true)
  expect(await result).toBe(which === 'timeout' ? 'timeout' : 'unavailable')
  expect(failed(new Error('transport failed')).code).toBe('unavailable')
})
