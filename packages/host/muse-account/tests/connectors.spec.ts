/** Gateway connectors: the client's requests and refusals, drama spend over a period with its cache, and the three deferred tools. */
import { mkdtemp, readFile, readdir, realpath, rm, writeFile, mkdir, symlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { gzipSync } from 'node:zlib'
import type { AddressInfo } from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseConnectorClient, MuseConnectorError, type MuseNexusDay } from '../src/connectors.ts'
import { MuseNexusSpend, type NexusAnswer } from '../src/nexus.ts'
import { mountMuseConnectorTools } from '../src/connector-tools.ts'
import { writeMuseSession } from '../src/session.ts'

const contexts: Context[] = []
const dirs: string[] = []
const closers: (() => Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(closers.splice(0).map(close => close()))
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

const origin = 'https://muse.test'
const NOW = Date.parse('2026-11-27T06:02:00Z') // 14:02 in Beijing
const temp = async (name: string) => { const dir = await mkdtemp(join(tmpdir(), name)); dirs.push(dir); return dir }
const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
const row = (drama: string, [sphd, sphmp, sphgx, adq, jl]: [number, number, number, number, number], type = '自制剧') =>
  ({ drama, online: drama, type, total: sphd + sphmp + sphgx + adq + jl, sphd, sphmp, sphgx, adq, jl })
const day = (date: string, rows: MuseNexusDay['rows'], patch: Partial<MuseNexusDay> = {}): MuseNexusDay =>
  ({ date, rows, summary: { matches: true, detail_total: 0, summary_total: 0 }, fetched_at: NOW, intraday: date === '2026-11-27', cached: false, ...patch })

function requestUrl(input: Parameters<typeof fetch>[0] | undefined): string | undefined {
  if (input instanceof Request) return input.url
  if (input instanceof URL) return input.href
  return input
}

async function client(reply: (url: URL, init?: RequestInit) => Response | Promise<Response>, maxReplyBytes = 1_000_000) {
  const home = await temp('muse-connectors-')
  const sessionFile = join(home, 'session.json')
  await writeMuseSession(sessionFile, { baseUrl: origin, username: 'alice', cookie: '__Host-muse=login-token-1' })
  const fetcher = vi.fn<typeof fetch>(async (input, init) => await reply(new URL(input instanceof Request ? input.url : input), init))
  return { fetcher, sessionFile,
    client: new MuseConnectorClient({ baseUrl: origin, sessionFile, requestTimeoutMs: 5_000, maxReplyBytes, fetcher }) }
}

it('reads the gateway with the Muse login only, names the web page, and maps the gateway refusals', async () => {
  const { client: reads, fetcher } = await client(() => json(200, { connectors: [{ id: 'nexus', state: 'ready', checked_at: NOW }] }))
  expect(await reads.states()).toEqual([{ id: 'nexus', state: 'ready', checked_at: NOW }])
  const [url, init] = fetcher.mock.calls[0]!
  expect(url instanceof Request ? url.url : url?.toString()).toBe(`${origin}/api/muse/connectors`)
  expect(init?.headers).toEqual({ cookie: '__Host-muse=login-token-1', origin, accept: 'application/json' })
  expect(reads.pageUrl('nexus')).toBe(`${origin}/console/connectors?c=nexus`)
  for (const [status, code, mapped] of [[409, 'connector_expired', 'expired'], [409, 'connector_not_connected', 'not-connected'], [502, 'connector_upstream_failed', 'upstream-failed'],
    [429, 'rate_limited', 'rate-limited'], [503, 'connector_not_configured', 'not-configured'], [403, 'forbidden', 'forbidden'], [403, 'exam_held', 'exam']] as const) {
    fetcher.mockResolvedValueOnce(json(status, { code, reason: '原因' }))
    await expect(reads.nexusDay('2026-11-26')).rejects.toMatchObject({ code: mapped, reason: '原因' })
  }
  fetcher.mockResolvedValueOnce(new Response(null, { status: 303, headers: { location: '/account' } }))
  await expect(reads.states()).rejects.toMatchObject({ code: 'sign-in-required' })
  fetcher.mockResolvedValueOnce(json(200, { connectors: [{ id: 'nexus', state: 'ready', reason: 'login-token-1' }] }))
  await expect(reads.states()).rejects.toMatchObject({ code: 'invalid-response' })
  fetcher.mockResolvedValueOnce(json(200, day('2026-11-25', [])))
  await expect(reads.nexusDay('2026-11-26')).rejects.toMatchObject({ code: 'invalid-response' })
})

it('stores the 剧变 token with the Muse login, never returns it, and asks for one project to be read again', async () => {
  const token = 'jubian-secret-token-1'
  const { client: calls, fetcher } = await client(() => json(200, { id: 'jubian', state: 'ready', checked_at: NOW, reason: null }))
  expect(await calls.jubianSaveToken(token)).toEqual({ id: 'jubian', state: 'ready', checked_at: NOW, reason: null })
  const [url, init] = fetcher.mock.calls[0]!
  expect(url instanceof Request ? url.url : url?.toString()).toBe(`${origin}/api/muse/connectors/jubian/token`)
  expect(init).toMatchObject({ method: 'PUT', body: JSON.stringify({ token }),
    headers: { cookie: '__Host-muse=login-token-1', 'content-type': 'application/json' } })

  fetcher.mockResolvedValueOnce(json(200, { id: 'jubian', state: 'expired', reason: '对方说 token 无效或已过期' }))
  expect(await calls.jubianSaveToken(token)).toMatchObject({ state: 'expired', reason: '对方说 token 无效或已过期' })
  fetcher.mockResolvedValueOnce(json(200, { id: 'jubian', state: 'ready', reason: `echo ${token}` }))
  await expect(calls.jubianSaveToken(token)).rejects.toMatchObject({ code: 'invalid-response' })
  fetcher.mockResolvedValueOnce(json(200, { id: 'jubian', state: 'none' }))
  await expect(calls.jubianSaveToken(token)).rejects.toMatchObject({ code: 'invalid-response' })
  fetcher.mockResolvedValueOnce(json(400, { code: 'invalid_request', reason: `不收 ${token}` }))
  const quoted = await calls.jubianSaveToken(token).catch((error: unknown) => error)
  expect(quoted).toBeInstanceOf(MuseConnectorError)
  expect(quoted).toMatchObject({ code: 'invalid-input', reason: undefined })
  fetcher.mockResolvedValueOnce(json(429, { code: 'rate_limited', reason: '太频繁了' }))
  await expect(calls.jubianSaveToken(token)).rejects.toMatchObject({ code: 'rate-limited', reason: '太频繁了' })
  fetcher.mockResolvedValueOnce(json(503, {}))
  await expect(calls.jubianSaveToken(token)).rejects.toMatchObject({ code: 'not-configured', reason: undefined })

  fetcher.mockResolvedValueOnce(json(202, { started: false, queued: true }))
  expect(await calls.jubianRefresh(42)).toEqual({ started: false, queued: true })
  const [refreshUrl, refresh] = fetcher.mock.calls.at(-1)!
  expect(refreshUrl instanceof Request ? refreshUrl.url : refreshUrl?.toString()).toBe(`${origin}/api/muse/connectors/jubian/refresh`)
  expect(refresh).toMatchObject({ method: 'POST', body: JSON.stringify({ project: 42 }) })
  fetcher.mockResolvedValueOnce(json(409, { code: 'connector_not_connected' }))
  await expect(calls.jubianRefresh(42)).rejects.toMatchObject({ code: 'not-connected' })
})

it('queries the requested spend day and resolves library scripts and temporary download links without Bot labels', async () => {
  const requested = day('2026-11-26', [row('临时样片', [10, 0, 0, 0, 0])])
  const { client: calls, fetcher } = await client(() => json(200, requested))
  expect(calls.pageUrl()).toBe(`${origin}/console/connectors`)
  await expect(calls.nexusDay(requested.date)).resolves.toEqual(requested)
  expect(requestUrl(fetcher.mock.calls[0]?.[0])).toBe(`${origin}/api/muse/connectors/nexus/day?date=2026-11-26`)

  fetcher.mockResolvedValueOnce(json(200, { items: [{ id: 'draft-file', name: '第1集.docx' }] }))
  await expect(calls.shellScripts('test drama')).resolves.toEqual({ items: [{ id: 'draft-file', name: '第1集.docx' }] })
  expect(requestUrl(fetcher.mock.calls[1]?.[0])).toBe(`${origin}/api/muse/connectors/drama-shell/dramas/test%20drama/scripts`)
  const link = { url: 'https://downloads.example.test/script.docx', expires_at: NOW + 60_000 }
  fetcher.mockResolvedValueOnce(json(200, link))
  await expect(calls.shellFileUrl('draft-file')).resolves.toEqual(link)
  expect(requestUrl(fetcher.mock.calls[2]?.[0])).toBe(`${origin}/api/muse/connectors/drama-shell/files/draft-file/url`)
})

it.each([
  [400, 'invalid-input'], [401, 'sign-in-required'], [403, 'forbidden'], [404, 'not-found'], [429, 'rate-limited'],
  [503, 'not-configured'], [502, 'unavailable'],
] as const)('maps HTTP %i even if a gateway sends an unreadable failure response', async (status, code) => {
  const { client: calls } = await client(() => new Response('temporarily unavailable', { status }))
  await expect(calls.states()).rejects.toMatchObject({ code })
})

it('rejects oversized and malformed success responses before interpreting the payload', async () => {
  const { client: calls, fetcher } = await client(() => json(200, { connectors: [] }), 25)
  const oversized = new Response('{}', { headers: { 'content-length': '100' } })
  const read = vi.spyOn(oversized, 'arrayBuffer')
  fetcher.mockResolvedValueOnce(oversized)
  await expect(calls.states()).rejects.toMatchObject({ code: 'invalid-response' })
  expect(read).not.toHaveBeenCalled()
  fetcher.mockResolvedValueOnce(new Response(' '.repeat(26)))
  await expect(calls.states()).rejects.toMatchObject({ code: 'invalid-response' })
  fetcher.mockResolvedValueOnce(new Response('{'))
  await expect(calls.states()).rejects.toMatchObject({ code: 'invalid-response' })
  await expect(calls.states()).resolves.toEqual([])
})

it('reports absent or inaccessible local sessions before attempting a request', async () => {
  const { client: calls, fetcher, sessionFile } = await client(() => json(200, { connectors: [] }))
  await rm(sessionFile)
  await expect(calls.states()).rejects.toMatchObject({ code: 'sign-in-required' })
  await mkdir(sessionFile)
  await expect(calls.states()).rejects.toMatchObject({ code: 'unavailable' })
  expect(fetcher).not.toHaveBeenCalled()
})

it('distinguishes provider disconnects from deadlines before or during a gateway read', async () => {
  const { client: calls, fetcher } = await client(() => json(200, { connectors: [] }))
  fetcher.mockRejectedValueOnce(new Error('Connection closed early'))
  await expect(calls.states()).rejects.toMatchObject({ code: 'unavailable' })

  const duringRequest = new AbortController()
  const duringBody = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(duringRequest.signal).mockReturnValueOnce(duringBody.signal)
  fetcher.mockImplementationOnce(async () => {
    duringRequest.abort()
    throw new Error('Request deadline')
  })
  await expect(calls.states()).rejects.toMatchObject({ code: 'timeout' })

  const slow = json(200, { connectors: [] })
  vi.spyOn(slow, 'arrayBuffer').mockImplementationOnce(async () => {
    duringBody.abort()
    throw new Error('Body deadline')
  })
  fetcher.mockResolvedValueOnce(slow)
  await expect(calls.states()).rejects.toMatchObject({ code: 'timeout' })
})

it('passes the login through the default gateway transport', async () => {
  const { sessionFile, fetcher } = await client(() => json(200, { connectors: [] }))
  vi.stubGlobal('fetch', fetcher)
  const service = new MuseConnectorClient({ baseUrl: origin, sessionFile, requestTimeoutMs: 5000, maxReplyBytes: 1000 })
  await expect(service.states()).resolves.toEqual([])
  expect(fetcher.mock.calls[0]?.[1]?.headers).toMatchObject({ cookie: '__Host-muse=login-token-1' })
})

it('routes drama creation and upload control calls through the signed-in gateway', async () => {
  const { client: calls, fetcher } = await client(() => json(500, {}))
  const requestId = 'test-create-id-01'
  const create = { title: '样片', episode_count: 12, drama_type: 'anime' } as const
  const drama = { id: 42, title: create.title, episodes: 12, can_manage: true, group: '样片组', status: 'draft' }
  const type = { file_name: 'episode-01.mp4', resource_type: 'video', content_type: 'video/mp4' }
  const fields = { file_name: type.file_name, resource_type: type.resource_type, size: 24, file_md5: 'a'.repeat(32), episode_no: 1 }
  const location = { object_key: 'demo/episode-01.mp4', upload_id: 'local-upload' }
  const file = { id: 12, name: type.file_name, resource_type: type.resource_type, episode: 1, bytes: 24, md5: fields.file_md5, status: 'ready' }
  const address = 'https://storage.example.test/episode-01.mp4'
  const registration = { ...fields, object_key: location.object_key }
  const multipart = { ...type, part_count: 1, episode_no: 1 }
  const complete = { ...fields, ...location, parts: [{ part_number: 1, etag: 'part-1' }] }
  const cases = [
    { path: 'me', response: { name: 'tester', role: 'editor' }, send: () => calls.shellMe() },
    { path: `creates/${requestId}`, method: 'PUT', body: create, response: { request_id: requestId, created: true, drama },
      send: () => calls.shellCreate(requestId, create) },
    { path: `creates/${requestId}`, response: { request_id: requestId, state: 'created', drama_id: '42' },
      send: () => calls.shellCreateStatus(requestId) },
    { path: 'dramas/42', response: drama, send: () => calls.shellDrama('42') },
    { path: 'dramas/42/files', response: { items: [file] }, result: [file], send: () => calls.shellFiles('42') },
    { path: 'dramas/42/files/presign', method: 'POST', body: type,
      response: { upload_url: address, headers: {}, object_key: location.object_key, demo: false },
      send: () => calls.shellPresign('42', type) },
    { path: 'dramas/42/files', method: 'POST', body: registration, response: file,
      send: () => calls.shellRegister('42', registration) },
    { path: 'dramas/42/files/instant', method: 'POST', body: fields, response: { hit: true, file },
      send: () => calls.shellInstant('42', fields) },
    { path: 'dramas/42/files/multipart/init', method: 'POST', body: multipart, response: { ...location, part_urls: [address] },
      send: () => calls.shellMultipartInit('42', multipart) },
    { path: 'dramas/42/files/multipart/complete', method: 'POST', body: complete, response: file,
      send: () => calls.shellMultipartComplete('42', complete) },
    { path: 'dramas/42/files/multipart/abort', method: 'POST', body: location, response: { aborted: true },
      result: undefined, send: () => calls.shellMultipartAbort('42', location) },
  ]
  for (const test of cases) {
    fetcher.mockResolvedValueOnce(json(200, test.response))
    await expect(test.send()).resolves.toEqual('result' in test ? test.result : test.response)
    const [url, init] = fetcher.mock.calls.at(-1)!
    expect(requestUrl(url)).toBe(`${origin}/api/muse/connectors/drama-shell/${test.path}`)
    expect(init?.method ?? 'GET').toBe(test.method ?? 'GET')
    expect(init?.body).toBe(test.body === undefined ? undefined : JSON.stringify(test.body))
    expect(init?.headers).toMatchObject({ cookie: '__Host-muse=login-token-1', origin })
  }
  calls.dispose()
  fetcher.mockImplementationOnce(async (_input, init) => {
    init?.signal?.throwIfAborted()
    return json(200, { name: 'tester' })
  })
  await expect(calls.shellMe()).rejects.toMatchObject({ code: 'unavailable' })
  expect(fetcher.mock.calls.at(-1)?.[1]?.signal?.aborted).toBe(true)
})

it('builds a period from gateway days, keeps settled days on disk and moves a corrected copy aside', async () => {
  const directory = await temp('muse-nexus-cache-')
  const days: Record<string, MuseNexusDay['rows']> = {
    '2026-11-25': [row('烟火里见真心', [100, 0, 20, 0, 0]), row('十年送粮路', [2, 0, 10, 0, 40], '外采')],
    '2026-11-26': [row('烟火里见真心', [80, 0, 10, 0, 0]), row('十年送粮路', [1, 0, 5, 0, 30], '外采'), row('沉默的验证', [0, 0, 0, 37, 0])],
    '2026-11-27': [row('烟火里见真心', [30, 0, 0, 0, 0])],
  }
  const nexusDay = vi.fn(async (date: string) => day(date, days[date] ?? []))
  let clock = NOW
  let who: string | null = 'alice'
  const spend = new MuseNexusSpend({ nexusDay },
    { directory, settledTtlMs: 86_400_000, fetchDaysPerQuery: 31, account: async () => who, now: () => clock })
  const answer = await spend.query({ from: '2026-11-21', to: '2026-11-27', limit: 20 })
  expect(nexusDay).toHaveBeenCalledTimes(7)
  expect(answer.totals).toEqual({ yuan: 365, shown: 365, dramas: 3 })
  expect(answer.groups.map(item => [item.label, item.audience, item.yuan])).toEqual([['微信系', '下沉熟龄男女', 295], ['巨量', '全年龄段', 70]])
  expect(answer.types).toEqual([{ type: '自制剧', yuan: 277, dramas: 2 }, { type: '外采', yuan: 88, dramas: 1 }])
  expect(answer.dramas.map(item => item.drama)).toEqual(['烟火里见真心', '十年送粮路', '沉默的验证'])
  expect(answer.coverage.days.find(item => item.intraday)?.day).toBe('2026-11-27')
  const juliang = await spend.query({ from: '2026-11-21', to: '2026-11-27', group: 'juliang', limit: 20, daily: '十年送粮路' })
  expect(juliang.dramas.map(item => [item.drama, item.yuan, Object.keys(item.channels)])).toEqual([['十年送粮路', 70, ['jl']]])
  expect(juliang.daily?.days.map(item => [item.day, item.yuan])).toEqual([['2026-11-25', 52], ['2026-11-26', 36]])
  // Settled days older than yesterday come from disk; today and yesterday are asked again.
  expect(nexusDay).toHaveBeenCalledTimes(9)
  expect((await spend.query({ from: '2026-11-21', to: '2026-11-27', type: '外采', drama: '送粮', limit: 20 })).dramas.map(item => item.drama)).toEqual(['十年送粮路'])
  // A day later the cache has expired; a corrected answer replaces it and the earlier copy is kept.
  clock = NOW + 86_400_000 + 1
  days['2026-11-25'] = [row('烟火里见真心', [120, 0, 20, 0, 0])]
  await spend.query({ from: '2026-11-25', to: '2026-11-25', limit: 5 })
  const [folder] = await readdir(directory)
  expect(await readdir(join(directory, folder!, 'superseded'))).toEqual([`2026-11-25.${NOW}.json.gz`])
  // Another account never reads alice's days: her folder is removed and the gateway is asked again.
  const asked = nexusDay.mock.calls.length
  who = 'bob'
  await spend.query({ from: '2026-11-20', to: '2026-11-20', limit: 5 })
  expect(nexusDay.mock.calls.length).toBe(asked + 1)
  expect((await readdir(directory)).includes(folder!)).toBe(false)
  who = null
  await expect(spend.query({ from: '2026-11-20', to: '2026-11-20', limit: 5 })).rejects.toMatchObject({ code: 'sign-in-required' })
  await spend.clear()
  await expect(readdir(directory)).rejects.toThrow()
})

it('reads at most the configured days, and stops at an expired connection without retrying', async () => {
  const directory = await temp('muse-nexus-stop-')
  const nexusDay = vi.fn(async (date: string) => day(date, [row('甲', [1, 0, 0, 0, 0])]))
  const spend = new MuseNexusSpend({ nexusDay }, { directory, settledTtlMs: 86_400_000, fetchDaysPerQuery: 3, account: async () => 'alice', now: () => NOW })
  const capped = await spend.query({ from: '2026-11-21', to: '2026-11-27', limit: 5 })
  expect(nexusDay).toHaveBeenCalledTimes(3)
  expect(capped.coverage.notRead).toEqual(['2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27'])
  expect(capped.coverage.stopped).toBeNull()
  nexusDay.mockReset()
  nexusDay.mockRejectedValue(new MuseConnectorError('expired'))
  await expect(spend.query({ from: '2026-11-26', to: '2026-11-27', limit: 5 })).rejects.toMatchObject({ code: 'expired' })
  expect(nexusDay).toHaveBeenCalledTimes(1)
  nexusDay.mockReset()
  nexusDay.mockResolvedValueOnce(day('2026-11-20', [row('甲', [1, 0, 0, 0, 0])])).mockRejectedValue(new MuseConnectorError('rate-limited'))
  const partial = await spend.query({ from: '2026-11-20', to: '2026-11-20', limit: 5 })
  expect(partial.coverage.notRead).toEqual([])
  await expect(spend.query({ from: '2026-11-01', to: '2026-12-01', limit: 5 })).rejects.toMatchObject({ code: 'invalid-input' })
})

it('reports days left unread after the station refuses the rest of a period', async () => {
  const directory = await temp('muse-nexus-partial-')
  const nexusDay = vi.fn<MuseConnectorClient['nexusDay']>().mockRejectedValueOnce(new MuseConnectorError('rate-limited'))
  const spend = new MuseNexusSpend({ nexusDay }, { directory, settledTtlMs: 0, fetchDaysPerQuery: 10, account: async () => 'alice', now: () => NOW })
  await expect(spend.query({ from: '2026-11-22', to: '2026-11-24', limit: 3 })).rejects.toMatchObject({ code: 'rate-limited' })
  expect(nexusDay.mock.calls.map(([date]) => date)).toEqual(['2026-11-22'])
  nexusDay.mockClear()
  nexusDay.mockResolvedValueOnce(day('2026-11-23', [row('春山', [25, 0, 0, 0, 0])], {
    summary: { matches: false, detail_total: 25, summary_total: 23 }, fetched_at: '2026-11-27T00:00:00Z',
  })).mockRejectedValueOnce(new MuseConnectorError('expired'))
  const answer = await spend.query({ from: '2026-11-23', to: '2026-11-26', limit: 3 })
  expect(nexusDay.mock.calls.map(([date]) => date)).toEqual(['2026-11-23', '2026-11-24'])
  expect(answer.coverage).toEqual({ days: [{ day: '2026-11-23', intraday: false,
    fetchedAt: Date.parse('2026-11-27T00:00:00Z'), check: 'mismatch' }], notRead: ['2026-11-24', '2026-11-25', '2026-11-26'], stopped: 'expired' })
  nexusDay.mockRejectedValueOnce(new Error('The connector failed before reading a report'))
  await expect(spend.query({ from: '2026-11-27', to: '2026-11-27', limit: 1 })).rejects.toThrow('connector failed')
})

it('refuses unsupported periods before reading any days', async () => {
  const nexusDay = vi.fn<MuseConnectorClient['nexusDay']>()
  const spend = new MuseNexusSpend({ nexusDay }, { directory: await temp('muse-nexus-dates-'), settledTtlMs: 0,
    fetchDaysPerQuery: 10, account: async () => 'alice', now: () => NOW })
  for (const [from, to] of [
    ['11-23', '2026-11-26'], ['2026-11-23', '11-26'], ['2026-11-26', '2026-11-23'],
    ['2026-09-01', '2026-11-28'], ['2026-08-01', '2026-11-27'],
  ] as const) await expect(spend.query({ from, to, limit: 4 })).rejects.toMatchObject({ code: 'invalid-input' })
  expect(nexusDay).not.toHaveBeenCalled()
})

it('refreshes a damaged cached day and leaves a repeated report in one file', async () => {
  const directory = join(await temp('muse-nexus-cache-repair-'), 'reports')
  const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW)
  const date = '2026-11-19'
  const nexusDay = vi.fn<MuseConnectorClient['nexusDay']>(async () => day(date, [row('春山', [30, 0, 0, 0, 0])], {
    summary: null, fetched_at: 'unknown',
  }))
  try {
    const spend = new MuseNexusSpend({ nexusDay }, { directory, settledTtlMs: 0, fetchDaysPerQuery: 10, account: async () => 'alice' })
    const read = () => spend.query({ from: date, to: date, limit: 2 })
    expect((await read()).coverage.days[0]).toMatchObject({ day: date, fetchedAt: NOW, check: 'unknown' })
    const [key] = await readdir(directory)
    if (key === undefined) throw new Error('Expected an account cache')
    await read()
    await expect(readdir(join(directory, key, 'superseded'))).rejects.toHaveProperty('code', 'ENOENT')
    await writeFile(join(directory, key, 'days', date + '.json.gz'), gzipSync(JSON.stringify({ day: '2026-01-01', fetchedAt: NOW, rows: [] })))
    nexusDay.mockResolvedValueOnce(day(date, [row('春山', [30, 0, 0, 0, 0])], { fetched_at: null }))
    const refreshed = await read()
    expect(refreshed.totals).toMatchObject({ yuan: 30, dramas: 1 })
    expect(refreshed.coverage.days[0]).toMatchObject({ day: date, fetchedAt: NOW })
    expect(nexusDay).toHaveBeenCalledTimes(3)
  } finally { clock.mockRestore() }
})

it('searches online titles and pages rows by the requested spend channel', async () => {
  const f = [
    { ...row('春山一号', [15, 0, 0, 0, 35], ''), online: '来时的星光' },
    { ...row('春山二号', [20, 0, 0, 0, 5], ''), online: '' },
    row('春山三号', [20, 0, 0, 0, 50]),
  ]
  const nexusDay = vi.fn<MuseConnectorClient['nexusDay']>(async date => day(date, f))
  const spend = new MuseNexusSpend({ nexusDay }, { directory: await temp('muse-nexus-sorting-'), settledTtlMs: 0,
    fetchDaysPerQuery: 1, account: async () => 'alice', now: () => NOW })
  const period = { from: '2026-11-27', to: '2026-11-27', limit: 1 }
  const search = await spend.query({ ...period, drama: ' 星光 ', sort: 'sphd' })
  expect(search.dramas).toMatchObject([{ drama: '春山一号', online: '来时的星光', type: null, total: 50 }])
  const first = await spend.query({ ...period, sort: 'sphd' })
  expect(first.next).toBe(1)
  const next = await spend.query({ ...period, sort: 'sphd', offset: 1 })
  expect([first.dramas[0]?.drama, next.dramas[0]?.drama].sort()).toEqual(['春山三号', '春山二号'])
  const last = await spend.query({ ...period, sort: 'sphd', offset: 2 })
  expect(last).toMatchObject({ dramas: [{ drama: '春山一号' }], next: null })
})

async function tools(options: { cwd?: string; bot?: { id: string; name: string }; scriptDirectory?: string; systemClock?: true } = {}) {
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  const query = vi.fn<MuseNexusSpend['query']>()
  const shellSearch = vi.fn<MuseConnectorClient['shellSearch']>()
  const shellScripts = vi.fn<MuseConnectorClient['shellScripts']>()
  const shellFileUrl = vi.fn<MuseConnectorClient['shellFileUrl']>()
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => {
    // A stand-in for DS Bot's Bot team, which names the Bot of the calling session.
    if (options.bot !== undefined) scope.provide('museCallLabels', { bot: () => options.bot } as never)
    mountMuseConnectorTools(scope, { query }, { shellSearch, shellScripts, shellFileUrl },
      { scriptDirectory: options.scriptDirectory ?? '剧本库/剧壳', maxScriptBytes: 1_000, maxScriptFiles: 3, downloadTimeoutMs: 10_000,
        ...options.systemClock ? {} : { now: () => NOW } })
  } })
  await fiber.await()
  const agent = options.cwd === undefined ? undefined
    : await (await mountAgentLoopTestHarness(ctx)).create(SessionId(`connectors-${randomUUID()}`), {}, { cwd: options.cwd })
  let next = 0
  const call = async (name: string, args: object) => JSON.parse(JSON.stringify((await executeToolFixture(ctx, {
    name, arguments: args, callId: ToolCallId(`c-${++next}`), signal: new AbortController().signal,
    ...agent === undefined ? {} : { agent } })).value)) as Record<string, unknown>
  return { ctx, fiber, query, shellSearch, shellScripts, shellFileUrl, call }
}

it('registers three deferred Chinese tools that name the audiences, and removes them on unload', async () => {
  const f = await tools()
  expect(f.ctx.tools.schemas().map(schema => schema.name)).toEqual(['drama_spend_query', 'drama_script_search', 'drama_script_download'])
  expect(f.ctx.tools.schemas().every(schema => schema.deferLoading)).toBe(true)
  const [spend] = f.ctx.tools.schemas()
  expect(spend?.description).toContain('下沉熟龄男女')
  expect(spend?.description).toContain('全年龄段')
  await f.fiber.dispose()
  expect(f.ctx.tools.schemas()).toEqual([])
})

it('answers spend with the period, freshness and next steps, and turns an expired connection into reconnect guidance', async () => {
  const f = await tools()
  const spend = new MuseNexusSpend({ nexusDay: async date => day(date, [row('烟火里见真心', [30, 0, 0, 0, 0.123])]) },
    { directory: await temp('muse-nexus-tool-'), settledTtlMs: 0, fetchDaysPerQuery: 31, account: async () => 'alice', now: () => NOW })
  f.query.mockImplementation(async query => await spend.query(query))
  const value = await f.call('drama_spend_query', { range: '7d', drama: ' 烟火 ', limit: 5 })
  expect(f.query).toHaveBeenLastCalledWith({ from: '2026-11-21', to: '2026-11-27', group: 'all', limit: 5, offset: 0, drama: '烟火' })
  expect(value).toMatchObject({ state: 'ok', period: { from: '2026-11-21', to: '2026-11-27', days: 7, includesToday: true },
    freshness: { newestFetch: '2026-11-27 14:02', todayIntraday: true } })
  expect((value.days as Record<string, unknown>[]).at(-1)).toEqual(
    { day: '2026-11-27', intraday: true, yuan: 30.12, dramas: 1, channels: { 视频号端: 30, 视频号付费: 0, 视频号官小: 0, 腾讯ADQ: 0, 巨量: 0.12 } })
  const notes = (value.notes as string[]).join('\n')
  expect(notes).toContain('盘中数')
  expect(notes).toContain('drama_script_search')
  f.query.mockRejectedValueOnce(new MuseConnectorError('expired'))
  const expired = await f.call('drama_spend_query', {})
  expect(expired).toMatchObject({ state: 'error', code: 'expired' })
  expect(expired.guidance).toContain('重新连接')
  for (const args of [{ from: '11-01' }, { to: '2026-11-26' }, { limit: 0 }, { limit: 51 }]) {
    expect(await f.call('drama_spend_query', args), JSON.stringify(args)).toMatchObject({ state: 'error', code: 'invalid-input' })
  }
})

it('searches 剧壳 and downloads a drama\'s scripts into the working folder without replacing other files', async () => {
  const cwd = await realpath(await temp('muse-scripts-'))
  const server = createServer((request, response) => {
    if (request.url === '/big') { response.writeHead(200, { 'content-length': '5000' }); response.end('x'.repeat(5000)); return }
    response.writeHead(200); response.end(`剧本 ${request.url}`)
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  closers.push(async () => { await new Promise<void>((resolve) => { server.close(() => { resolve() }) }) })
  const files = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const f = await tools({ cwd })
  f.shellSearch.mockResolvedValue({ items: [{ id: 2014, name: '总裁老爹的试心局', episodes: 72, group: '王龙', summary: '简介' }, { id: 2020, name: '总裁老爹的试心局 2' }], page: 1, has_more: false })
  expect(await f.call('drama_script_search', { keyword: '总裁老爹' })).toMatchObject({ state: 'ok', dramas: [{ id: '2014', name: '总裁老爹的试心局', episodes: 72, group: '王龙' }, { id: '2020' }] })
  f.shellScripts.mockResolvedValue({ items: [{ id: 1, name: '第1集.docx', bytes: 9, episode: 1 }, { id: 2, name: '../越界.txt', bytes: 10 }, { id: 3, name: '大.docx', bytes: 5000 }, { id: 4, name: '多余.txt' }] })
  f.shellFileUrl.mockImplementation(async id => ({ url: `${files}/${id}`, expires_at: NOW + 600_000 }))
  await mkdir(join(cwd, '剧本库', '剧壳', '总裁老爹的试心局'), { recursive: true })
  await writeFile(join(cwd, '剧本库', '剧壳', '总裁老爹的试心局', '_越界.txt'), '别人的')
  const saved = await f.call('drama_script_download', { name: '总裁老爹的试心局' })
  expect(f.shellScripts).toHaveBeenCalledWith('2014', { bot: undefined })
  expect(saved).toMatchObject({ state: 'ok', id: '2014', folder: join('剧本库', '剧壳', '总裁老爹的试心局'),
    files: [{ path: join('剧本库', '剧壳', '总裁老爹的试心局', '第1集.docx'), bytes: 9, episode: 1 }] })
  expect(await readFile(join(cwd, '剧本库', '剧壳', '总裁老爹的试心局', '第1集.docx'), 'utf8')).toBe('剧本 /1')
  expect(await readFile(join(cwd, '剧本库', '剧壳', '总裁老爹的试心局', '_越界.txt'), 'utf8')).toBe('别人的')
  const notes = (saved.notes as string[]).join('\n')
  expect(notes).toContain('没有覆盖')
  expect(notes).toContain('太大')
  expect(notes).toContain('只下了前 3 个')
  expect(JSON.stringify(saved)).not.toContain(files)
  // The same file again is skipped; an ambiguous name lists the candidates instead of guessing.
  expect((await f.call('drama_script_download', { id: '2014', name: '总裁老爹的试心局' })).files).toEqual([
    { path: join('剧本库', '剧壳', '总裁老爹的试心局', '第1集.docx'), bytes: 9, episode: 1, skipped: true }])
  f.shellSearch.mockResolvedValueOnce({ items: [{ id: 1, name: '同名' }, { id: 2, name: '同名' }], page: 1, has_more: false })
  expect(await f.call('drama_script_download', { name: '同名' })).toMatchObject({ state: 'choose', dramas: [{ id: '1' }, { id: '2' }] })
  // A download by id is named after the title search gave it; titles shared by two dramas get the id; an unknown id gets `剧壳-<id>`.
  f.shellScripts.mockResolvedValue({ items: [{ id: 7, name: '第1集.docx', bytes: 9, episode: 1 }] })
  expect(await f.call('drama_script_download', { id: '2014' })).toMatchObject({ folder: join('剧本库', '剧壳', '总裁老爹的试心局') })
  expect(await f.call('drama_script_download', { id: '2' })).toMatchObject({ folder: join('剧本库', '剧壳', '同名-2') })
  expect(await f.call('drama_script_download', { id: '9001' })).toMatchObject({ folder: join('剧本库', '剧壳', '剧壳-9001') })
  expect(await f.call('drama_script_download', { id: '9002', name: '新剧/第二季' })).toMatchObject({ folder: join('剧本库', '剧壳', '新剧_第二季') })
  f.shellScripts.mockRejectedValueOnce(new MuseConnectorError('not-connected'))
  const refused = await f.call('drama_script_download', { id: '9' })
  expect(refused).toMatchObject({ state: 'error', code: 'not-connected' })
  expect(refused.guidance).toContain('连接器')
})

it('labels 剧壳 reads with the Bot the Bot team names for the session, so a grading Bot can read a drama under exam', async () => {
  const cwd = await realpath(await temp('muse-scripts-bot-'))
  const grader = { id: 'bot-grader', name: '阅卷' }
  const f = await tools({ cwd, bot: grader })
  f.shellSearch.mockResolvedValue({ items: [{ id: 2014, name: '总裁老爹', episodes: 60 }], page: 1, has_more: false })
  f.shellScripts.mockResolvedValue({ items: [{ id: 1, name: '第1集.docx', bytes: 9, episode: 1 }] })
  f.shellFileUrl.mockRejectedValue(new MuseConnectorError('unavailable'))
  await f.call('drama_script_search', { keyword: '总裁' })
  await f.call('drama_script_download', { name: '总裁老爹' })
  expect(f.shellSearch.mock.calls.map(call => call[2])).toEqual([{ bot: grader }, { bot: grader }])
  expect(f.shellScripts).toHaveBeenCalledWith('2014', { bot: grader })
  expect(f.shellFileUrl).toHaveBeenCalledWith('1', { bot: grader })
})

it('sends the Bot label with a 剧壳 read only when there is one', async () => {
  const { client: reads, fetcher } = await client(() => json(200, { items: [], page: 1, has_more: false }))
  const plain = { cookie: '__Host-muse=login-token-1', origin, accept: 'application/json' }
  await reads.shellSearch('总裁', 1, { bot: { id: 'bot-grader', name: '阅卷' } })
  expect(fetcher.mock.calls[0]![1]?.headers).toEqual({ ...plain, 'x-muse-bot-id': 'bot-grader', 'x-muse-bot-name': encodeURIComponent('阅卷') })
  await reads.shellSearch('总裁', 1)
  expect(fetcher.mock.calls[1]![1]?.headers).toEqual(plain)
})

it('says a drama under exam is held, without downloading, whether search marked it or the gateway refused its files', async () => {
  const cwd = await realpath(await temp('muse-scripts-exam-'))
  const f = await tools({ cwd })
  const EXAM = '这部剧在做对照考试，考完再开放。现在请只根据成片来写。'
  f.shellSearch.mockResolvedValue({ items: [{ id: 2014, name: '总裁老爹', episodes: 60, summary: null, exam: EXAM }], page: 1, has_more: false })
  expect(await f.call('drama_script_search', { keyword: '总裁' })).toMatchObject({ state: 'ok', dramas: [{ id: '2014', name: '总裁老爹', episodes: 60, exam: EXAM }] })
  expect(await f.call('drama_script_download', { name: '总裁老爹' })).toEqual({ state: 'exam', id: '2014', name: '总裁老爹', guidance: EXAM })
  expect(f.shellScripts).not.toHaveBeenCalled()
  f.shellScripts.mockRejectedValueOnce(new MuseConnectorError('exam', EXAM))
  expect(await f.call('drama_script_download', { id: '2015' })).toEqual({ state: 'exam', id: '2015', guidance: EXAM })
  // Put under exam between the listing and the link: what was saved stays, the rest is not fetched.
  f.shellScripts.mockResolvedValueOnce({ items: [{ id: 1, name: '第1集.docx', bytes: 9, episode: 1 }, { id: 2, name: '第2集.docx', bytes: 9, episode: 2 }] })
  f.shellFileUrl.mockRejectedValueOnce(new MuseConnectorError('exam', EXAM))
  expect(await f.call('drama_script_download', { id: '9003', name: '新剧' })).toEqual({ state: 'exam', id: '9003', name: '新剧', guidance: EXAM, files: [] })
  expect(f.shellFileUrl).toHaveBeenCalledTimes(1)
  expect(await readdir(join(cwd, '剧本库', '剧壳', '新剧'))).toEqual([])
})

it('normalizes dates and spend filters and reports unavailable periods without including them in the totals', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW)
  const f = await tools({ systemClock: true })
  const today = '2026-11-27', date = '2026-11-06'
  const answer: NexusAnswer = {
    period: { from: date, to: today, today, days: 22, includesToday: true },
    coverage: { days: [], notRead: [date], stopped: null },
    totals: { yuan: 0, shown: 0, dramas: 0 }, groups: [], channels: [], types: [], days: [], dramas: [], next: null,
  }
  f.query.mockResolvedValue(answer)
  for (const [range, from, to] of [
    ['yesterday', '2026-11-26', '2026-11-26'], ['30d', '2026-10-29', today], ['month', '2026-11-01', today],
  ]) {
    const result = await f.call('drama_spend_query', { range })
    expect(f.query).toHaveBeenLastCalledWith({ from, to, group: 'all', limit: 20, offset: 0 })
    expect(result).toMatchObject({ state: 'ok', freshness: { newestFetch: null, oldestFetch: null, notRead: [date] } })
    expect(result.notes).toEqual(expect.arrayContaining([expect.stringContaining('天数到上限')]))
  }
  const channels = { sphd: 4, sphmp: 0, sphgx: 0, adq: 0, jl: 0 }
  f.query.mockResolvedValueOnce({ ...answer, coverage: { days: [{ day: date, intraday: false, fetchedAt: NOW, check: 'mismatch' }],
    notRead: [today], stopped: 'rate-limited' },
  days: [{ day: date, yuan: 4, dramas: 1, channels }],
  dramas: [{ drama: '春山', online: '春山剧场', type: null, yuan: 4, total: 4, channels: { sphd: 4 } }],
  daily: { drama: '春山', days: [{ day: date, yuan: 4, channels }] },
  })
  const filtered = await f.call('drama_spend_query', {
    from: date, to: '2026-11-28', group: 'wechat', type: ' 自制剧 ', daily: ' 春山 ', sort: 'sphd', offset: 2,
  })
  expect(f.query).toHaveBeenLastCalledWith({ from: date, to: today, group: 'wechat', type: '自制剧', daily: '春山',
    sort: 'sphd', offset: 2, limit: 20 })
  expect(filtered).toMatchObject({ state: 'ok', dramas: [{ drama: '春山', online: '春山剧场', channels: { 视频号端: 4 } }],
    daily: { drama: '春山', days: [{ day: date, yuan: 4 }] } })
  expect(filtered.notes).toEqual(expect.arrayContaining([expect.stringContaining('一分钟内'), expect.stringContaining('对不上')]))
  f.query.mockResolvedValueOnce({ ...answer, coverage: { ...answer.coverage, stopped: '来源暂停更新' } })
  const partial = await f.call('drama_spend_query', { from: date, to: date })
  expect(f.query).toHaveBeenLastCalledWith({ from: date, to: date, group: 'all', limit: 20, offset: 0 })
  expect(partial.notes).toEqual(expect.arrayContaining([expect.stringContaining('来源暂停更新')]))
  clock.mockRestore()
})

it('retains safe connector guidance and shows which arguments describe a call', async () => {
  const f = await tools()
  f.query.mockRejectedValueOnce(new Error('internal fixture details'))
    .mockRejectedValueOnce(new MuseConnectorError('upstream-failed', '稍后再读'))
  expect(await f.call('drama_spend_query', {})).toMatchObject({ state: 'error', code: 'unavailable' })
  expect(await f.call('drama_spend_query', {})).toMatchObject({ state: 'error', code: 'upstream-failed', reason: '稍后再读' })
  for (const args of [
    { from: '2026-11-21', to: '27/11' }, { drama: '剧'.repeat(101) }, { type: '类'.repeat(101) },
    { daily: '剧'.repeat(201) }, { offset: -1 },
  ]) expect(await f.call('drama_spend_query', args)).toMatchObject({ code: 'invalid-input' })
  expect(f.query).toHaveBeenCalledTimes(2)
  for (const [name, args, title] of [
    ['drama_spend_query', { daily: '每日' }, '每日'], ['drama_spend_query', { drama: '剧名' }, '剧名'],
    ['drama_spend_query', {}, '7d'], ['drama_spend_query', { range: 'month' }, 'month'],
    ['drama_spend_query', { from: '2026-11-01' }, '2026-11-01…'],
    ['drama_spend_query', { from: '2026-11-01', to: '2026-11-02' }, '2026-11-01…2026-11-02'],
    ['drama_script_search', { keyword: '山' }, '山'], ['drama_script_download', { name: '山' }, '山'],
    ['drama_script_download', { id: '4' }, '4'], ['drama_script_download', {}, '剧本'],
  ] as const) {
    const tool = f.ctx.tools.get(name)
    expect(tool?.presentCall?.(args)).toMatchObject({ card: 'generic', title })
    expect(tool?.output.render(args, { state: 'ok' })).toEqual([{ type: 'text', text: '{"state":"ok"}' }])
  }
})

it('handles search pagination and names the requested drama after older search results are evicted', async () => {
  const cwd = await realpath(await temp('muse-scripts-paged-'))
  const f = await tools({ cwd })
  for (const args of [{ keyword: ' ' }, { keyword: '剧'.repeat(101) }, { keyword: '剧', page: 0 }, { keyword: '剧', page: 10_001 }]) {
    expect(await f.call('drama_script_search', args)).toMatchObject({ code: 'invalid-input' })
  }
  f.shellSearch.mockResolvedValueOnce({ items: [], page: 2, has_more: false })
  expect(await f.call('drama_script_search', { keyword: ' 春山 ', page: 2 })).toMatchObject({ state: 'ok', page: 2, dramas: [] })
  expect(f.shellSearch).toHaveBeenLastCalledWith('春山', 2, { bot: undefined })
  for (let page = 1; page <= 11; page++) {
    const items = Array.from({ length: page === 11 ? 1 : 200 }, (_, i) => {
      const id = (page - 1) * 200 + i + 1
      return { id, name: '候选' + String(id), summary: '', exam: '' }
    })
    f.shellSearch.mockResolvedValueOnce({ items, page, has_more: page < 11 })
    expect(await f.call('drama_script_search', { keyword: '候选', page })).toMatchObject({ state: 'ok', page })
  }
  f.shellScripts.mockResolvedValue({ items: [{ id: 1, name: '剧本.txt' }] })
  f.shellFileUrl.mockRejectedValue(new MuseConnectorError('forbidden'))
  expect(await f.call('drama_script_download', { id: '1' })).toMatchObject({ folder: join('剧本库', '剧壳', '剧壳-1'), files: [] })
  expect(await f.call('drama_script_download', { id: '2001' })).toMatchObject({ folder: join('剧本库', '剧壳', '候选2001'), files: [] })
  f.shellSearch.mockResolvedValueOnce({ items: [{ id: 4, name: '相近', summary: '', exam: '', market: '女频', status: '已上线' }], page: 1, has_more: false })
  expect(await f.call('drama_script_download', { name: '准确' })).toMatchObject({ state: 'choose',
    dramas: [{ id: '4', name: '相近', market: '女频', status: '已上线' }] })
})

it('refuses script downloads without a workspace or when their directory resolves outside it', async () => {
  const noWorkspace = await tools()
  expect(await noWorkspace.call('drama_script_download', { id: '1' })).toMatchObject({ code: 'no-workspace' })
  const cwd = await realpath(await temp('muse-scripts-root-'))
  const outside = await realpath(await temp('muse-scripts-outside-'))
  const f = await tools({ cwd })
  for (const args of [{ id: '../4' }, {}, { name: '剧'.repeat(101) }]) {
    expect(await f.call('drama_script_download', args)).toMatchObject({ code: 'invalid-input' })
  }
  f.shellScripts.mockResolvedValueOnce({ items: [] })
  expect(await f.call('drama_script_download', { id: '1' })).toMatchObject({ state: 'ok', files: [] })
  f.shellScripts.mockRejectedValueOnce(new MuseConnectorError('exam'))
  expect(await f.call('drama_script_download', { id: '1' })).toMatchObject({ state: 'exam', id: '1' })
  f.shellScripts.mockResolvedValue({ items: [{ id: 1, name: '文件.txt' }] })
  await symlink(outside, join(cwd, '剧本库'), 'junction')
  expect(await f.call('drama_script_download', { id: '1' })).toMatchObject({ code: 'invalid-input' })
  const escaping = await tools({ cwd, scriptDirectory: '../outside' })
  escaping.shellScripts.mockResolvedValue({ items: [{ id: 1, name: '文件.txt' }] })
  expect(await escaping.call('drama_script_download', { id: '1' })).toMatchObject({ code: 'invalid-input' })
  expect(f.shellFileUrl).not.toHaveBeenCalled()
  expect(escaping.shellFileUrl).not.toHaveBeenCalled()
})

it('keeps complete scripts and discards rejected, oversized, empty or interrupted downloads', async () => {
  const cwd = await realpath(await temp('muse-scripts-transfer-'))
  const f = await tools({ cwd })
  f.shellFileUrl.mockResolvedValue({ url: 'https://fixture.invalid/signed', expires_at: NOW + 60_000 })
  const fetcher = vi.spyOn(globalThis, 'fetch')
  const attempts = [
    { response: () => Promise.resolve(new Response('bad request', { status: 403 })), note: '下载失败' },
    { response: () => Promise.resolve(new Response(null, { status: 204 })), note: '下载失败' },
    { response: () => Promise.reject(new Error('fixture network failure')), note: '下载失败' },
    { response: () => Promise.resolve(new Response('x', { headers: { 'content-length': '1001' } })), note: '文件太大' },
    { response: () => Promise.resolve(new Response('x'.repeat(1001))), note: '文件太大' },
    { response: () => Promise.resolve(new Response('')), note: '下载失败' },
    { response: () => Promise.resolve(new Response(new ReadableStream({
      pull(controller) { controller.error(new Error('fixture stream failure')) },
    }))), note: '下载失败' },
  ]
  f.shellScripts.mockResolvedValue({ items: [{ id: 1, name: '...', bytes: null }] })
  for (const { response, note } of attempts) {
    fetcher.mockImplementationOnce(response)
    const failed = await f.call('drama_script_download', { id: '1' })
    expect(failed).toMatchObject({ state: 'ok', folder: join('剧本库', '剧壳', '剧壳-1'), files: [] })
    expect(failed.notes).toEqual(expect.arrayContaining([expect.stringContaining(note)]))
    expect(await readdir(join(cwd, '剧本库', '剧壳', '剧壳-1'))).toEqual([])
  }
  fetcher.mockResolvedValueOnce(new Response('script'))
  expect(await f.call('drama_script_download', { id: '1' })).toMatchObject({
    state: 'ok', files: [{ path: join('剧本库', '剧壳', '剧壳-1', '未命名'), bytes: 6 }],
  })
  f.shellScripts.mockResolvedValue({ items: [{ id: 1, name: '...', bytes: 6 }, { id: 2, name: '后续.txt' }] })
  f.shellFileUrl.mockRejectedValueOnce(new MuseConnectorError('rate-limited'))
  expect(await f.call('drama_script_download', { id: '1' })).toMatchObject({
    state: 'error', code: 'rate-limited', id: '1', files: [{ path: join('剧本库', '剧壳', '剧壳-1', '未命名'), skipped: true }],
  })
  expect(await readFile(join(cwd, '剧本库', '剧壳', '剧壳-1', '未命名'), 'utf8')).toBe('script')
})
