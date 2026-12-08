/** Gateway connectors: the client's requests and refusals, drama spend over a period with its cache, and the three deferred tools. */
import { mkdtemp, readFile, readdir, realpath, rm, writeFile, mkdir } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { MuseConnectorClient, MuseConnectorError, type MuseConnectorClientOptions, type MuseNexusDay } from '../src/connectors.ts'
import { MuseNexusSpend } from '../src/nexus.ts'
import { mountMuseConnectorTools } from '../src/connector-tools.ts'
import { writeMuseSession } from '../src/session.ts'

const contexts: Context[] = []
const dirs: string[] = []
const closers: (() => Promise<void>)[] = []
afterEach(async () => {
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

async function client(
  reply: (url: URL, init?: RequestInit) => Response | Promise<Response>, options: Partial<MuseConnectorClientOptions> = {},
) {
  const home = await temp('muse-connectors-')
  const sessionFile = join(home, 'session.json')
  await writeMuseSession(sessionFile, { baseUrl: origin, username: 'alice', cookie: '__Host-muse=login-token-1' })
  const fetcher = vi.fn<typeof fetch>(async (input, init) => await reply(new URL(input instanceof Request ? input.url : input), init))
  return { fetcher,
    client: new MuseConnectorClient({
      baseUrl: origin, sessionFile, requestTimeoutMs: 5_000, maxReplyBytes: 1_000_000, fetcher, ...options,
    }),
  }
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

it('keeps the days already read when the gateway stops and preserves their freshness and reconciliation status', async () => {
  const directory = await temp('muse-nexus-partial-')
  const nexusDay = vi.fn<MuseConnectorClient['nexusDay']>()
    .mockResolvedValueOnce(day('2026-11-18', [], { fetched_at: '2026-11-18T01:00:00Z',
      summary: { matches: false, detail_total: 2, summary_total: 3 } }))
    .mockResolvedValueOnce(day('2026-11-19', [], { fetched_at: 'unavailable', summary: null }))
    .mockResolvedValueOnce(day('2026-11-20', [], { fetched_at: null }))
    .mockRejectedValue(new MuseConnectorError('expired'))
  const spend = new MuseNexusSpend({ nexusDay }, { directory, settledTtlMs: 0, fetchDaysPerQuery: 31,
    account: async () => 'alice', now: () => NOW })
  const partial = await spend.query({ from: '2026-11-18', to: '2026-11-23', limit: 5 })
  expect(partial.coverage).toEqual({ days: [
    { day: '2026-11-18', fetchedAt: Date.parse('2026-11-18T01:00:00Z'), intraday: false, check: 'mismatch' },
    { day: '2026-11-19', fetchedAt: NOW, intraday: false, check: 'unknown' },
    { day: '2026-11-20', fetchedAt: NOW, intraday: false, check: 'match' },
  ], notRead: ['2026-11-21', '2026-11-22', '2026-11-23'], stopped: 'expired' })
  expect(nexusDay).toHaveBeenCalledTimes(4)

  nexusDay.mockRejectedValueOnce(new MuseConnectorError('rate-limited'))
  await expect(spend.query({ from: '2026-11-25', to: '2026-11-26', limit: 5 })).rejects.toMatchObject({ code: 'rate-limited' })
  const failure = new Error('transport failed')
  nexusDay.mockRejectedValueOnce(failure)
  await expect(spend.query({ from: '2026-11-25', to: '2026-11-26', limit: 5 })).rejects.toBe(failure)
})

it('rereads a settled day when its cache record belongs to a different date', async () => {
  const directory = await temp('muse-nexus-bad-cache-')
  const date = '2026-11-23'
  const nexusDay = vi.fn(async () => day(date, [row('甲', [1, 0, 0, 0, 0])]))
  const spend = new MuseNexusSpend({ nexusDay }, { directory, settledTtlMs: 86_400_000, fetchDaysPerQuery: 31,
    account: async () => 'alice', now: () => NOW })
  const query = { from: date, to: date, limit: 1 }
  await spend.query(query)
  const [folder] = await readdir(directory)
  if (folder === undefined) throw new Error('expected an account cache folder')
  const file = join(directory, folder, 'days', `${date}.json.gz`)
  await writeFile(file, gzipSync(JSON.stringify({ day: '2026-11-22', fetchedAt: NOW, rows: [] })))
  await expect(spend.query(query)).resolves.toMatchObject({ totals: { yuan: 1, shown: 1, dramas: 1 } })
  expect(nexusDay).toHaveBeenCalledTimes(2)
})

it('pages channel-sorted dramas with deterministic tie order and optional names', async () => {
  const directory = await temp('muse-nexus-channel-sort-')
  const date = '2026-11-27'
  const rows = [row('B', [1, 10, 0, 0, 30]), { ...row('A', [1, 20, 0, 0, 0], ''), online: 'Alias' },
    { ...row('C', [4, 0, 0, 0, 0]), online: '' }]
  vi.setSystemTime(NOW)
  onTestFinished(() => { vi.useRealTimers() })
  const spend = new MuseNexusSpend({ nexusDay: async () => day(date, rows) },
    { directory, settledTtlMs: 0, fetchDaysPerQuery: 31, account: async () => 'alice' })
  const query = { from: date, to: date, group: 'wechat', sort: 'sphd', limit: 1 } as const
  const first = await spend.query(query)
  expect(first).toMatchObject({ period: { today: date, includesToday: true }, next: 1, dramas: [{ drama: 'C', online: null, yuan: 4 }] })
  const second = await spend.query({ ...query, offset: 1 })
  expect(second).toMatchObject({ next: 2, dramas: [{ drama: 'A', online: 'Alias', type: null, yuan: 21 }] })
  const fallback = await spend.query({ ...query, sort: 'jl', limit: 3 })
  expect(fallback.dramas.map(item => item.drama)).toEqual(['A', 'B', 'C'])
  expect(fallback.next).toBeNull()
})

async function tools(options: { cwd?: string; bot?: { id: string; name: string } } = {}) {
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
      { scriptDirectory: '剧本库/剧壳', maxScriptBytes: 1_000, maxScriptFiles: 3, downloadTimeoutMs: 10_000, now: () => NOW })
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

it('uses the expected connector routes for creating a drama and registering its files', async () => {
  const requestId = 'fixture-create-request-1'
  const create = { title: '海边邮局', episode_count: 3 }
  const drama = { id: 'stage 1', title: create.title, episodes: 3, can_manage: true, group: '编剧组', status: null }
  const file = { id: 'script 2', name: '第2集.md', resource_type: 'script', episode: 2, bytes: 15, md5: null, status: null }
  const fileType = { file_name: file.name, resource_type: file.resource_type, content_type: 'text/markdown' }
  const kind = { file_name: file.name, resource_type: file.resource_type, size: 15, file_md5: 'a'.repeat(32), episode_no: 2 }
  const upload = { object_key: 'drama/script.md', upload_id: 'parts-fixture' }
  const signed = 'https://storage.example/script.md'
  const base = '/api/muse/connectors/drama-shell'
  const path = base + '/dramas/' + encodeURIComponent(drama.id)
  const { client: shell, fetcher } = await client(() => json(500, {}))
  const cases: {
    call: () => Promise<unknown>
    path: string
    method: string
    payload?: object
    reply: object
    result?: unknown
  }[] = [
    { call: async () => await shell.shellMe(), path: base + '/me', method: 'GET', reply: { name: '编辑', team: '编剧组' } },
    { call: async () => await shell.shellCreate(requestId, create), path: base + '/creates/' + requestId,
      method: 'PUT', payload: create, reply: { request_id: requestId, created: true, drama } },
    { call: async () => await shell.shellCreateStatus(requestId), path: base + '/creates/' + requestId,
      method: 'GET', reply: { request_id: requestId, state: 'created', drama_id: drama.id } },
    { call: async () => await shell.shellDrama(drama.id), path, method: 'GET', reply: drama },
    { call: async () => await shell.shellScripts(drama.id), path: path + '/scripts', method: 'GET', reply: { items: [{ id: file.id, name: file.name }] } },
    { call: async () => await shell.shellFileUrl(file.id), path: base + '/files/' + encodeURIComponent(file.id) + '/url', method: 'GET', reply: { url: signed } },
    { call: async () => await shell.shellFiles(drama.id), path: path + '/files', method: 'GET', reply: { items: [file] }, result: [file] },
    { call: async () => await shell.shellPresign(drama.id, fileType), path: path + '/files/presign', method: 'POST',
      payload: fileType, reply: { upload_url: signed, headers: {}, object_key: upload.object_key, demo: false } },
    { call: async () => await shell.shellRegister(drama.id, { ...kind, object_key: upload.object_key }), path: path + '/files',
      method: 'POST', payload: { ...kind, object_key: upload.object_key }, reply: file },
    { call: async () => await shell.shellInstant(drama.id, kind), path: path + '/files/instant',
      method: 'POST', payload: kind, reply: { hit: true, file } },
    { call: async () => await shell.shellMultipartInit(drama.id, { ...fileType, part_count: 1 }), path: path + '/files/multipart/init',
      method: 'POST', payload: { ...fileType, part_count: 1 }, reply: { ...upload, part_urls: [signed] } },
    { call: async () => await shell.shellMultipartComplete(drama.id, { ...kind, ...upload, parts: [{ part_number: 1, etag: 'sample-etag' }] }),
      path: path + '/files/multipart/complete', method: 'POST', payload: { ...kind, ...upload, parts: [{ part_number: 1, etag: 'sample-etag' }] }, reply: file },
  ]
  for (const entry of cases) {
    fetcher.mockResolvedValueOnce(json(200, entry.reply))
    expect(await entry.call()).toEqual(entry.result ?? entry.reply)
    const [url, init] = fetcher.mock.calls.at(-1) ?? []
    expect(url instanceof Request ? url.url : url?.toString()).toBe(origin + entry.path)
    expect(init?.method ?? 'GET').toBe(entry.method)
    expect(init?.body).toBe(entry.payload === undefined ? undefined : JSON.stringify(entry.payload))
  }
  fetcher.mockResolvedValueOnce(json(200, { aborted: true }))
  await shell.shellMultipartAbort(drama.id, upload)
  const [abortUrl, abortInit] = fetcher.mock.calls.at(-1) ?? []
  expect(abortUrl instanceof Request ? abortUrl.url : abortUrl?.toString()).toBe(origin + path + '/files/multipart/abort')
  expect(abortInit).toMatchObject({ method: 'POST', body: JSON.stringify(upload) })
})

it('uses ordinary HTTP status codes when a gateway refusal sends no JSON object', async () => {
  const { client: reads, fetcher } = await client(() => json(200, day('2026-11-26', [])))
  expect(reads.pageUrl()).toBe(origin + '/console/connectors')
  expect(await reads.nexusDay('2026-11-26')).toMatchObject({ date: '2026-11-26' })
  const statuses = [[400, 'invalid-input'], [403, 'forbidden'], [404, 'not-found'], [429, 'rate-limited'], [502, 'unavailable']] as const
  for (const [status, code] of statuses) {
    fetcher.mockResolvedValueOnce(new Response('gateway refused', { status }))
    await expect(reads.states()).rejects.toMatchObject({ code })
  }
  fetcher.mockRejectedValueOnce(new Error('fixture network error'))
  await expect(reads.states()).rejects.toMatchObject({ code: 'unavailable' })
})

it('refuses oversized and malformed connector responses', async () => {
  const { client: reads, fetcher } = await client(() => json(200, {}), { maxReplyBytes: 20 })
  fetcher.mockResolvedValueOnce(new Response('{}', { headers: { 'content-length': '21' } }))
    .mockResolvedValueOnce(new Response(' '.repeat(21)))
    .mockResolvedValueOnce(new Response('invalid JSON'))
  for (const _ of [1, 2, 3]) {
    await expect(reads.states()).rejects.toMatchObject({ code: 'invalid-response' })
  }
})

it('reports a deadline during either the gateway request or the response body read', async () => {
  const waitForAbort = async (signal: AbortSignal | null | undefined): Promise<never> => {
    if (signal == null) throw new Error('Expected a gateway deadline signal')
    signal.throwIfAborted()
    return await new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(new Error('fixture timeout')) }, { once: true })
    })
  }
  const beforeReply = await client(async (_url, init) => await waitForAbort(init?.signal), { requestTimeoutMs: 15 })
  await expect(beforeReply.client.states()).rejects.toMatchObject({ code: 'timeout' })
  const duringBody = await client((_url, init) => {
    const response = json(200, { connectors: [] })
    vi.spyOn(response, 'arrayBuffer').mockImplementation(async () => await waitForAbort(init?.signal))
    return response
  }, { requestTimeoutMs: 15 })
  await expect(duringBody.client.states()).rejects.toMatchObject({ code: 'timeout' })
})

it('requires a readable session and supports the default browser fetch implementation', async () => {
  const directory = await temp('muse-missing-connector-session-')
  const missing = await client(() => json(200, {}), { sessionFile: join(directory, 'missing.json') })
  await expect(missing.client.states()).rejects.toMatchObject({ code: 'sign-in-required' })
  expect(missing.fetcher).not.toHaveBeenCalled()
  const inaccessible = await client(() => json(200, {}), { sessionFile: directory })
  await expect(inaccessible.client.states()).rejects.toMatchObject({ code: 'unavailable' })
  expect(inaccessible.fetcher).not.toHaveBeenCalled()

  const sessionFile = join(directory, 'valid.json')
  await writeMuseSession(sessionFile, { baseUrl: origin, username: 'fixture', cookie: '__Host-muse=local-test-session' })
  const defaultClient = new MuseConnectorClient({ baseUrl: origin, sessionFile, requestTimeoutMs: 5000, maxReplyBytes: 10_000 })
  const globalFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json(200, { connectors: [] }))
  try {
    expect(await defaultClient.states()).toEqual([])
    expect(globalFetch).toHaveBeenCalledTimes(1)
  } finally {
    globalFetch.mockRestore()
  }
})

it('aborts the connector request when its owner is disposed', async () => {
  const received = Promise.withResolvers<AbortSignal>()
  const pending = await client(async (_url, init) => {
    const signal = init?.signal
    if (signal == null) throw new Error('Expected a connector request signal')
    const reply = new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => { reject(new Error('fixture request aborted')) }, { once: true })
    })
    received.resolve(signal)
    return await reply
  })
  const failure = expect(pending.client.states()).rejects.toMatchObject({ code: 'unavailable' })
  const signal = await received.promise
  pending.client.dispose()
  await failure
  expect(signal.aborted).toBe(true)
})
