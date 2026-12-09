/** Account-token data-station reads and 立即转写 for the 数据 drawer tab. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { MuseDataError, MuseDataStationClient, museDataFailure, NOVEL_MAX_BYTES } from '../src/data-station.ts'
import type { MuseDataStationOptions } from '../src/data-station.ts'
import { writeMuseSession } from '../src/session.ts'

const origin = 'https://muse.test'
const token = 'T'.repeat(43)
const prefix = `${origin}/data/api/muse-client/data`
const directories: string[] = []
const work = { id: 'hongguo:7600000000000000001', sourceId: '7600000000000000001', platform: 'hongguo', title: '好一个乖乖女', tags: ['都市'],
  episodeCount: 88, wordCount: null, metrics: [{ key: 'heat', label: '热度', value: 89_580_000 }], description: 'dropped by the client' }
const job = { workId: work.id, state: 'transcribing', lane: 'new', requestedBy: null, progress: { episode: 19, totalEpisodes: 88 }, lastError: null }
const stock = {
  summary: { stock: 0, queued: 148, active: 1, failures: 0, rejected: 1, candidates: 149, addedToday: 0 },
  items: [{ work: { id: work.id, sourceId: work.sourceId, title: work.title, tags: [], episodeCount: 88 },
    evaluation: { collection: { value: 18_951_000 }, douyin: { viewCount: 3_366_872_375 } }, job, script: null }],
  total: 150, page: 1, limit: 50,
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

type Reply = (url: string, init?: RequestInit) => Response | Promise<Response>
const urlOf = (input: RequestInfo | URL | undefined) =>
  input instanceof Request ? input.url : input instanceof URL ? input.href : String(input)
const abortError = (signal: AbortSignal) => signal.reason instanceof Error ? signal.reason : new Error('aborted')

async function fixture(reply: Reply, overrides: Partial<MuseDataStationOptions> = {}, signedIn = true) {
  const directory = await mkdtemp(join(tmpdir(), 'muse-data-station-'))
  directories.push(directory)
  const sessionFile = join(directory, 'session.json')
  if (signedIn) await writeMuseSession(sessionFile, { baseUrl: origin, username: 'alice', cookie: `__Host-muse=${token}` })
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => await reply(urlOf(input), init))
  const client = new MuseDataStationClient({ baseUrl: origin, sessionFile, path: '/data/api/muse-client/data', requestTimeoutMs: 60_000,
    maxReplyBytes: 65_536, fetcher, ...overrides })
  return { client, fetcher, sessionFile }
}

function sent(fetcher: ReturnType<typeof vi.fn<typeof fetch>>, index = 0) {
  const [input, init] = fetcher.mock.calls[index] ?? []
  return { url: urlOf(input), method: init?.method, headers: new Headers(init?.headers), body: init?.body }
}

it('reads rankings, a ranking period, the stock board and the collector with the member token and no Origin', async () => {
  const { client, fetcher } = await fixture((url) => {
    if (url.includes('/boards/period')) return Response.json({ platform: 'hongguo', board: '综合热播榜', period: 'week', date: '2026-11-20', items: [{ position: 1, work }], days: [] })
    if (url.includes('/boards')) return Response.json({ boards: ['综合热播榜'], defaultBoard: '综合热播榜' })
    if (url.includes('/hits/board')) return Response.json(stock)
    return Response.json({ state: 'never-connected', label: '等待采集端接入', message: '采集端还没有连上数据站', needsHuman: false })
  })
  expect(await client.boards('hongguo')).toEqual({ boards: ['综合热播榜'], defaultBoard: '综合热播榜' })
  const period = await client.period({ platform: 'hongguo', board: '综合热播榜', period: 'week' })
  const { description: _description, ...parsed } = work
  expect(period.items[0]?.work).toEqual(parsed)
  await client.period({ platform: 'fanqie', board: '男频 · 阅读榜 · 都市脑洞', period: 'day', date: '2026-11-19' })
  expect((await client.stock({ filter: 'all', q: ' 乖乖女 ', page: 1, limit: 50 })).items[0]?.job?.progress).toEqual({ episode: 19, totalEpisodes: 88 })
  await client.stock({ filter: 'active', q: '  ', page: 2, limit: 10 })
  await client.stock({ filter: 'queued', page: 1, limit: 10 })
  expect(await client.collector()).toEqual({ state: 'never-connected', label: '等待采集端接入', message: '采集端还没有连上数据站' })
  const urls = fetcher.mock.calls.map((_call, index) => sent(fetcher, index).url)
  expect(urls).toEqual([
    `${prefix}/boards?platform=hongguo`,
    `${prefix}/boards/period?platform=hongguo&board=${encodeURIComponent('综合热播榜')}&period=week`,
    `${prefix}/boards/period?platform=fanqie&board=${new URLSearchParams({ b: '男频 · 阅读榜 · 都市脑洞' }).toString().slice(2)}&period=day&date=2026-11-19`,
    `${prefix}/hits/board?filter=all&page=1&limit=50&q=${encodeURIComponent('乖乖女')}`,
    `${prefix}/hits/board?filter=active&page=2&limit=10`,
    `${prefix}/hits/board?filter=queued&page=1&limit=10`,
    `${prefix}/lvpaopao/status`,
  ])
  const first = sent(fetcher)
  expect(first.method).toBe('GET')
  expect(first.headers.get('x-muse-account-token')).toBe(token)
  expect(first.headers.get('origin')).toBeNull()
  expect(first.headers.get('content-type')).toBeNull()
})

it('queues 立即转写 for a Hongguo work only, as a JSON POST', async () => {
  const { client, fetcher } = await fixture(() => Response.json({ workId: work.id, state: 'queued', lane: 'manual', requestedBy: 'alice' }))
  expect(await client.rush(work.id)).toEqual({ workId: work.id, state: 'queued', lane: 'manual' })
  const posted = sent(fetcher)
  expect(posted.url).toBe(`${prefix}/hits/${encodeURIComponent(work.id)}/rush`)
  expect(posted.method).toBe('POST')
  expect(posted.body).toBe('{}')
  expect(posted.headers.get('content-type')).toBe('application/json')
  await expect(client.rush('fanqie:1')).rejects.toMatchObject({ code: 'invalid-input' })
  await expect(client.rush('hongguo:../admin')).rejects.toMatchObject({ code: 'invalid-input' })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('reads one work for a finalized script\'s source card, refusing anything but a station work ID', async () => {
  const { client, fetcher } = await fixture(() => Response.json({ work: { ...work, board: '综合热播榜', rank: 3, author: null, observedAt: '2026-11-20T08:00:00.000Z', script: null } }))
  const { description: _description, ...parsed } = work
  expect(await client.work('fanqie:7300000000000000001')).toEqual({ ...parsed, board: '综合热播榜', rank: 3, author: null, observedAt: '2026-11-20T08:00:00.000Z' })
  expect(sent(fetcher).url).toBe(`${prefix}/works/${encodeURIComponent('fanqie:7300000000000000001')}`)
  await expect(client.work('fanqie:../admin')).rejects.toMatchObject({ code: 'invalid-input' })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('searches the whole collection on one platform or all, newest first, cutting long descriptions', async () => {
  const listed = { ...work, board: '综合热播榜', rank: 3, author: '某作者', observedAt: '2026-11-20T08:00:00.000Z', script: null, description: '简'.repeat(400) }
  const reply = { items: [listed], total: 1, page: 1, limit: 20, categories: [], boards: [] }
  const { client, fetcher } = await fixture(() => Response.json(reply))
  const found = await client.works({ platform: 'hongguo', q: ' 乖乖女 ', page: 1, limit: 20 })
  const { description: _description, ...parsed } = work
  expect(found).toEqual({ items: [{ ...parsed, board: '综合热播榜', rank: 3, author: '某作者', observedAt: '2026-11-20T08:00:00.000Z', description: '简'.repeat(300) }], total: 1, page: 1, limit: 20 })
  await client.works({ q: '  ', page: 2, limit: 10 })
  await client.works({ platform: 'qimao', page: 1, limit: 5 })
  expect(sent(fetcher, 0).url).toBe(`${prefix}/works?origin=live&sort=recent&page=1&limit=20&platform=hongguo&q=${encodeURIComponent('乖乖女')}`)
  expect(sent(fetcher, 1).url).toBe(`${prefix}/works?origin=live&sort=recent&page=2&limit=10`)
  expect(sent(fetcher, 2).url).toBe(`${prefix}/works?origin=live&sort=recent&page=1&limit=5&platform=qimao`)
})

it.each([
  [400, false, 'invalid-input'], [401, false, 'sign-in-required'], [403, false, 'team-access-required'], [503, false, 'station-unavailable'],
  [500, false, 'unavailable'], [404, false, 'unavailable'], [500, true, 'unconfirmed'], [404, true, 'unavailable'], [409, true, 'not-requeueable'],
] as const)('maps HTTP %i (write %s) to %s', async (status, write, code) => {
  const { client } = await fixture(() => Response.json({ error: 'station text' }, { status }))
  const call = write ? client.rush(work.id) : client.collector()
  await expect(call).rejects.toMatchObject({ code })
})

it('needs a saved login and a readable session file', async () => {
  const signedOut = await fixture(() => Response.json({}), {}, false)
  await expect(signedOut.client.collector()).rejects.toMatchObject({ code: 'sign-in-required' })
  expect(signedOut.fetcher).not.toHaveBeenCalled()
  const broken = await fixture(() => Response.json({}))
  await writeFile(broken.sessionFile, '{')
  await expect(broken.client.collector()).rejects.toMatchObject({ code: 'unavailable' })
})

it('rejects replies that are not JSON, too large, not UTF-8, echo the token or fail the schema', async () => {
  const cases: [() => Response, MuseDataError['code'], Partial<MuseDataStationOptions>?][] = [
    [() => new Response('<html>', { headers: { 'content-type': 'text/html' } }), 'invalid-response'],
    [() => new Response('{not json', { headers: { 'content-type': 'application/json' } }), 'invalid-response'],
    [() => Response.json({ state: 'x', label: 'y'.repeat(200), message: '' }), 'invalid-response', { maxReplyBytes: 64 }],
    [() => new Response(new Uint8Array([0xff, 0xfe]), { headers: { 'content-type': 'application/json' } }), 'invalid-response'],
    [() => Response.json({ state: token, label: '', message: '' }), 'invalid-response'],
    [() => new Response(null, { headers: { 'content-type': 'application/json' } }), 'invalid-response'],
  ]
  for (const [reply, code, overrides] of cases) {
    const { client } = await fixture(reply, overrides)
    await expect(client.collector()).rejects.toMatchObject({ code })
  }
  const { client } = await fixture(() => Response.json({ boards: 'not a list', defaultBoard: null }))
  await expect(client.boards('qimao')).rejects.toBeInstanceOf(z.ZodError)
})

it('reports a lost connection as unavailable, or unconfirmed for 立即转写', async () => {
  const offline = await fixture(() => { throw new TypeError('fetch failed') })
  await expect(offline.client.collector()).rejects.toMatchObject({ code: 'unavailable' })
  await expect(offline.client.rush(work.id)).rejects.toMatchObject({ code: 'unconfirmed' })
})

const hang = (_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
  const signal = init?.signal
  if (signal?.aborted) reject(abortError(signal))
  signal?.addEventListener('abort', () => { reject(abortError(signal)) })
})

it('reports a reply that does not come in time as a timeout', async () => {
  const slow = await fixture(hang, { requestTimeoutMs: 20 })
  await expect(slow.client.collector()).rejects.toMatchObject({ code: 'timeout' })
})

it('stops requests still running when disposed', async () => {
  const stopped = await fixture(hang)
  const pending = stopped.client.collector()
  await vi.waitFor(() => { expect(stopped.fetcher).toHaveBeenCalled() })
  stopped.client.dispose()
  await expect(pending).rejects.toMatchObject({ code: 'unavailable' })
})

it('uses the global fetch when no transport is injected', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'muse-data-station-'))
  directories.push(directory)
  const sessionFile = join(directory, 'session.json')
  await writeMuseSession(sessionFile, { baseUrl: origin, username: 'alice', cookie: `__Host-muse=${token}` })
  const global = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ state: 'online', label: '已连接', message: '' }))
  const client = new MuseDataStationClient({ baseUrl: origin, sessionFile, path: '/data/api/muse-client/data', requestTimeoutMs: 60_000, maxReplyBytes: 65_536 })
  expect((await client.collector()).label).toBe('已连接')
  expect(urlOf(global.mock.calls[0]?.[0])).toBe(`${prefix}/lvpaopao/status`)
})

it('names any failure with a fixed code', () => {
  const coded = new MuseDataError('timeout')
  expect(museDataFailure(coded)).toBe(coded)
  expect(museDataFailure(new z.ZodError([])).code).toBe('invalid-response')
  expect(museDataFailure(new Error('other')).code).toBe('unavailable')
  expect(coded.message).toBe('Muse data station: timeout')
})

it('reads, starts, follows and downloads an original novel, checking the text against its published size and SHA-256', async () => {
  const text = new TextEncoder().encode('第一章\n她回家了。\n')
  const { createHash } = await import('node:crypto')
  const artifact = { id: '11111111-1111-4111-8111-111111111111', workId: 'fanqie:7276384138653862966', platform: 'fanqie',
    fileName: '归来.txt', contentType: 'text/plain', byteLength: text.byteLength, sha256: createHash('sha256').update(text).digest('hex'),
    createdAt: '2026-11-30T01:00:00.000Z', sourceUrl: 'https://fanqienovel.com/page/7276384138653862966',
    directoryObservedAt: '2026-11-30T00:59:00.000Z', chapterCount: 1, scope: 'complete-book' }
  const novelJob = { id: '22222222-2222-4222-8222-222222222222', workId: artifact.workId, state: 'queued', completedChapters: 0,
    totalChapters: 1, createdAt: artifact.createdAt, updatedAt: artifact.createdAt, errorCode: null, message: '排队中', artifactId: null }
  const { client, fetcher } = await fixture((url) => {
    if (url.endsWith('/original/jobs')) return Response.json({ available: true, job: novelJob, artifact: null }, { status: 202 })
    if (url.endsWith('/original')) return Response.json({ available: true, job: null, artifact })
    if (url.includes('/original-jobs/')) return Response.json({ ...novelJob, state: 'ready', artifactId: artifact.id })
    if (url.includes('/bookshelf/originals')) return Response.json({ added: true })
    return new Response(text, { headers: { 'content-type': 'text/plain; charset=utf-8' } })
  })
  expect((await client.novel(artifact.workId)).artifact?.id).toBe(artifact.id)
  expect((await client.fetchNovel(artifact.workId)).job?.state).toBe('queued')
  expect((await client.novelJob(novelJob.id)).state).toBe('ready')
  expect(new TextDecoder().decode(await client.novelText(artifact))).toBe('第一章\n她回家了。\n')
  await client.shelveNovel(artifact.id)
  expect(fetcher.mock.calls.map((_call, index) => [sent(fetcher, index).method, sent(fetcher, index).url])).toEqual([
    ['GET', `${prefix}/works/fanqie%3A7276384138653862966/original`],
    ['POST', `${prefix}/works/fanqie%3A7276384138653862966/original/jobs`],
    ['GET', `${prefix}/original-jobs/${novelJob.id}`],
    ['GET', `${prefix}/originals/${artifact.id}/download`],
    ['POST', `${prefix}/bookshelf/originals`],
  ])
  expect(sent(fetcher, 1).body).toBe('{}')
  expect(sent(fetcher, 3).headers.get('accept')).toBe('text/plain')
  expect(sent(fetcher, 4).body).toBe(JSON.stringify({ artifactId: artifact.id }))
  // A text that differs from what the station published, by size or digest, is refused.
  await expect(client.novelText({ ...artifact, sha256: '0'.repeat(64) })).rejects.toMatchObject({ code: 'invalid-response' })
  await expect(client.novelText({ ...artifact, byteLength: text.byteLength - 1 })).rejects.toMatchObject({ code: 'invalid-response' })
  await expect(client.novel('hongguo:1')).rejects.toMatchObject({ code: 'invalid-input' })
  await expect(client.novelJob('not-a-job')).rejects.toMatchObject({ code: 'invalid-input' })
})

it('tells a route the station keeps from desktop Muse from an unknown work, and reads its novel refusals', async () => {
  const replies: Record<string, Response> = {}
  const { client } = await fixture(url => replies[url] ?? Response.json({ error: '?' }, { status: 500 }))
  const id = 'qimao:1234567'
  const at = `${prefix}/works/qimao%3A1234567/original`
  replies[at] = Response.json({ error: '接口不存在' }, { status: 404 })
  await expect(client.novel(id)).rejects.toMatchObject({ code: 'novel-not-offered' })
  replies[at] = Response.json({ error: '作品不存在' }, { status: 404 })
  await expect(client.novel(id)).rejects.toMatchObject({ code: 'not-found' })
  replies[`${at}/jobs`] = Response.json({ error: '原文来源要求授权' }, { status: 422 })
  await expect(client.fetchNovel(id)).rejects.toMatchObject({ code: 'novel-refused' })
  replies[`${at}/jobs`] = Response.json({ error: '排队已满' }, { status: 429 })
  await expect(client.fetchNovel(id)).rejects.toMatchObject({ code: 'station-busy' })
  // Other member routes keep their meaning for a 404.
  replies[`${prefix}/works/${encodeURIComponent('hongguo:1')}`] = Response.json({ error: '作品不存在' }, { status: 404 })
  await expect(client.work('hongguo:1')).rejects.toMatchObject({ code: 'unavailable' })
})

it('reads one drama\'s daily Douyin topic curve and tells an unknown work from a route the station does not open yet', async () => {
  const curve = { workId: 'hongguo:7600000000000000001', hashtagId: '101', topicName: '好一个乖乖女',
    points: [{ day: '2026-12-01', viewCount: 1000, postCount: 9, measuredAt: '2026-11-30T22:30:00.000Z', gain: null }] }
  const replies: Record<string, Response> = {}
  const { client, fetcher } = await fixture(url => replies[url] ?? Response.json(curve))
  expect(await client.douyinCurve('hongguo:7600000000000000001', 14)).toEqual(curve)
  expect(sent(fetcher).url).toBe(`${prefix}/works/${encodeURIComponent('hongguo:7600000000000000001')}/douyin-topic/daily?days=14`)
  for (const [id, days] of [['hongguo:../x', 14], ['hongguo:1', 0], ['hongguo:1', 366], ['hongguo:1', 1.5]] as const) {
    await expect(client.douyinCurve(id, days)).rejects.toMatchObject({ code: 'invalid-input' })
  }
  const at = `${prefix}/works/hongguo%3A1/douyin-topic/daily?days=7`
  replies[at] = Response.json({ error: '接口不存在' }, { status: 404 })
  await expect(client.douyinCurve('hongguo:1', 7)).rejects.toMatchObject({ code: 'novel-not-offered' })
  replies[at] = Response.json({ error: '作品不存在' }, { status: 404 })
  await expect(client.douyinCurve('hongguo:1', 7)).rejects.toMatchObject({ code: 'not-found' })
  replies[at] = Response.json({ ...curve, points: [{ day: '12/1', viewCount: 1 }] })
  await expect(client.douyinCurve('hongguo:1', 7)).rejects.toThrow()
})

it('reads rank options, a ranking over dates, the collection by heat and both Douyin lists with the member token', async () => {
  const options = { categories: [{ id: 'ai', label: 'AI 剧', hint: null }], defaults: { platform: 'hongguo', list: 'all' }, maxRangeDays: 92,
    platforms: [{ id: 'hongguo', label: '红果', categories: true, defaultList: 'all', lists: [{ id: 'all', label: '全部收录', kind: 'collected', category: null }] }] }
  const { client, fetcher } = await fixture((url) => {
    if (url.includes('/rank/options')) return Response.json(options)
    if (url.includes('/boards/period')) return Response.json({ platform: 'hongguo', board: '综合收藏榜', origin: 'live', period: 'range', date: '2026-12-04',
      start: '2026-11-28', end: '2026-12-04', daysInPeriod: 7, days: [{ date: '2026-11-28', observedAt: 'x' }], previous: null, category: 'ai',
      items: [{ position: 1, daysOnBoard: 1, averageRank: 2, bestRank: 2, lastDate: '2026-11-28', work: { ...work, rankChange: null } }] })
    if (url.includes('/works')) return Response.json({ items: [{ ...work, board: '', rank: null, observedAt: 'x', firstCollectedAt: '2026-12-01T00:00:00Z' }],
      total: 1, page: 1, limit: 20, categories: [], boards: [] })
    if (url.includes('/douyin-topic/board')) return Response.json({ from: '2026-12-03', to: '2026-12-03', days: ['2026-12-03'], previous: '2026-12-02', category: null,
      items: [{ position: 1, work, topic: { hashtagId: '9', name: '#好一个乖乖女' }, gain: -5, gainDays: 1, views: 100, viewsDay: '2026-12-03', rising: false, rankChange: null }] })
    return Response.json({ items: [], total: 0, page: 2, limit: 10 })
  })
  expect(await client.rankOptions()).toEqual(options)
  expect((await client.rankBoard({ platform: 'hongguo', board: '综合收藏榜', from: '2026-11-28', to: '2026-12-04', category: 'ai' })).items[0]?.daysOnBoard).toBe(1)
  expect((await client.catalog({ platform: 'hongguo', category: 'ai', from: '2026-12-01', q: ' 乖乖女 ', page: 1, limit: 20 })).items[0]?.firstCollectedAt).toBe('2026-12-01T00:00:00Z')
  expect((await client.douyinGain({})).items[0]?.gain).toBe(-5)
  expect(await client.douyinCollection({ to: '2026-12-03', q: '', page: 2, limit: 10 })).toEqual({ items: [], total: 0, page: 2, limit: 10 })
  expect(fetcher.mock.calls.map((_call, index) => sent(fetcher, index).url.slice(prefix.length))).toEqual([
    '/rank/options',
    `/boards/period?${new URLSearchParams({ platform: 'hongguo', board: '综合收藏榜', from: '2026-11-28', to: '2026-12-04', category: 'ai' })}`,
    `/works?${new URLSearchParams({ origin: 'live', platform: 'hongguo', sort: 'heat', page: '1', limit: '20', from: '2026-12-01', category: 'ai', q: '乖乖女' })}`,
    '/douyin-topic/board',
    `/douyin-collection?${new URLSearchParams({ sort: 'heat', page: '2', limit: '10', to: '2026-12-03' })}`,
  ])
  expect(sent(fetcher).headers.get('x-muse-account-token')).toBe(token)
})

it('tells a rank route the station has not opened from a list it holds no collection for', async () => {
  const { client } = await fixture(url => Response.json({ error: url.includes('/rank/options') ? '接口不存在' : '没有采集记录' }, { status: 404 }))
  await expect(client.rankOptions()).rejects.toEqual(new MuseDataError('novel-not-offered'))
  await expect(client.rankBoard({ platform: 'hongguo', board: '综合收藏榜' })).rejects.toEqual(new MuseDataError('not-found'))
  await expect(client.douyinGain({ from: '2026-12-01', to: '2026-12-02' })).rejects.toEqual(new MuseDataError('not-found'))
})

it('reads collected clips and saves a trimmed audience note under the member session', async () => {
  const note = { text: '观众关注结尾。', writtenBy: '编辑', writtenAt: '2026-12-08', stale: false }
  const clips = { workId: work.id, collectedAt: null, nextDueAt: null, note: null, clips: [], comments: [], audience: note }
  const { client, fetcher } = await fixture(url => Response.json(url.includes('/douyin-audience') ? note : clips))
  const base = prefix + '/works/' + encodeURIComponent(work.id)
  expect(await client.douyinClips(work.id, 60, 200)).toEqual(clips)
  expect(sent(fetcher)).toMatchObject({ method: 'GET', url: base + '/douyin-clips?readings=60&comments=200' })
  expect(sent(fetcher).headers.get('x-muse-account-token')).toBe(token)
  expect(await client.saveAudience(work.id, ' 观众关注结尾。 ')).toEqual(note)
  expect(sent(fetcher, 1)).toMatchObject({ method: 'POST', url: base + '/douyin-audience', body: JSON.stringify({ text: note.text }) })
})

it('rejects invalid clip ranges and notes before contacting the station', async () => {
  const { client, fetcher } = await fixture(() => Response.json({}))
  for (const [id, readings, comments] of [
    ['missing', 1, 1], [work.id, 1.5, 1], [work.id, 0, 1], [work.id, 61, 1], [work.id, 1, 201],
  ] as const) {
    await expect(client.douyinClips(id, readings, comments)).rejects.toMatchObject({ code: 'invalid-input' })
  }
  for (const [id, text] of [['missing', '示例'], [work.id, '  '], [work.id, 'x'.repeat(1001)]] as const) {
    await expect(client.saveAudience(id, text)).rejects.toMatchObject({ code: 'invalid-input' })
  }
  expect(fetcher).not.toHaveBeenCalled()
})

it('sends search terms only on collection reads that specify a query', async () => {
  const { client, fetcher } = await fixture(() => Response.json({ items: [], total: 0, page: 1, limit: 20 }))
  await client.catalog({ platform: 'hongguo', q: ' ', page: 1, limit: 20 })
  expect(new URL(sent(fetcher).url).searchParams.has('q')).toBe(false)
  await client.douyinCollection({ q: ' 海边邮局 ', page: 1, limit: 20 })
  expect(new URL(sent(fetcher, 1).url).searchParams.get('q')).toBe('海边邮局')
})

it('reads ordered chapter titles and refuses invalid novel routes before fetching', async () => {
  const id = '11111111-1111-4111-8111-111111111111'
  const chapters = [{ index: 1, title: '第一章', characters: 40 }, { index: 2, title: '第二章' }]
  const { client, fetcher } = await fixture(() => Response.json({ chapters }))
  await expect(client.novelChapters('invalid-version')).rejects.toMatchObject({ code: 'invalid-input' })
  await expect(client.shelveNovel('invalid-version')).rejects.toMatchObject({ code: 'invalid-input' })
  await expect(client.fetchNovel('hongguo:1')).rejects.toMatchObject({ code: 'invalid-input' })
  expect(fetcher).not.toHaveBeenCalled()
  expect(await client.novelChapters(id)).toEqual(['第一章', '第二章'])
  expect(sent(fetcher)).toMatchObject({ method: 'GET', url: prefix + '/originals/' + id + '/chapters' })
})

it('rejects oversized, mistyped and missing novel downloads', async () => {
  const id = '11111111-1111-4111-8111-111111111111'
  const artifact = { id, byteLength: 5, sha256: '0'.repeat(64) }
  const { client, fetcher } = await fixture(() => Response.json({ why: 'instead of verified text' }))
  await expect(client.novelText({ ...artifact, byteLength: NOVEL_MAX_BYTES + 1 })).rejects.toMatchObject({ code: 'invalid-response' })
  expect(fetcher).not.toHaveBeenCalled()
  await expect(client.novelText(artifact)).rejects.toMatchObject({ code: 'invalid-response' })
  fetcher.mockResolvedValueOnce(new Response('Unavailable', { status: 404 }))
  await expect(client.novelText(artifact)).rejects.toMatchObject({ code: 'not-found' })
  fetcher.mockResolvedValueOnce(new Response('x'.repeat(4097), { status: 404 }))
  await expect(client.novelText(artifact)).rejects.toMatchObject({ code: 'not-found' })
})

it('reads the ADX heat board with the member token, dropping the station\'s extra fields, and tells a route it does not open yet', async () => {
  const entry = { rank: 1, sourceId: '1001', title: '好一个乖乖女', sourceMetrics: { consumeNum: '2w', totalConsumeNum: '30w' }, materialCount: 7, tags: ['都市'] }
  const board = { configured: true, latest: { schema: 1, source: 'ADX', board: '短剧热力榜', boardDate: '2026-12-03', observedAt: '2026-12-04T01:00:00.000Z',
    coverage: { total: 1, pagesRead: 1, partial: false }, entries: [entry] },
  lastAttempt: { status: 'suspect', reason: 'shrunk', finishedAt: '2026-12-04T03:00:00.000Z', detail: { total: 40, previousTotal: 99, confirmedBy: '2026-12-02' } } }
  const replies: Record<string, Response> = {}
  const { client, fetcher } = await fixture(url => replies[url] ?? Response.json(board))
  const read = await client.adxBoard()
  expect(sent(fetcher).url).toBe(`${prefix}/adx/board`)
  expect(sent(fetcher).headers.get('x-muse-account-token')).toBe(token)
  expect(read.latest?.entries).toEqual([{ rank: 1, sourceId: '1001', title: '好一个乖乖女', tags: ['都市'], sourceMetrics: { consumeNum: '2w', totalConsumeNum: '30w' } }])
  expect(read.lastAttempt).toEqual({ status: 'suspect', reason: 'shrunk', finishedAt: '2026-12-04T03:00:00.000Z', detail: { total: 40, previousTotal: 99 } })
  replies[`${prefix}/adx/board`] = Response.json({ configured: false, latest: null, lastAttempt: null })
  expect(await client.adxBoard()).toEqual({ configured: false, latest: null, lastAttempt: null })
  replies[`${prefix}/adx/board`] = Response.json({ error: '接口不存在' }, { status: 404 })
  await expect(client.adxBoard()).rejects.toEqual(new MuseDataError('novel-not-offered'))
  replies[`${prefix}/adx/board`] = Response.json({ ...board, latest: { ...board.latest, entries: [{ ...entry, rank: -1 }] } })
  await expect(client.adxBoard()).rejects.toThrow()
})
