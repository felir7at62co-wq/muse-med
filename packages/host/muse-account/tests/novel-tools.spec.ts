/** `data_station_novel`: a book's original text from the data station, saved into the workspace without entering the context. */
import { createHash } from 'node:crypto'
import * as files from 'node:fs/promises'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseDataError, type MuseDataNovelArtifact, type MuseDataNovelJob, type MuseDataNovelState } from '../src/data-station.ts'
import { mountMuseNovelTool, type MuseNovelStation } from '../src/novel-tools.ts'

vi.mock('node:fs/promises', { spy: true })

const contexts: Context[] = []
const directories: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

const ID = 'fanqie:7276384138653862966'
const TEXT = '\n第一章 回家\n\n她回家了。\n\n\n第二章 退婚\n\n门开了。\n'
const bytes = new TextEncoder().encode(TEXT)
const artifact = (patch: Partial<MuseDataNovelArtifact> = {}): MuseDataNovelArtifact => ({
  id: '11111111-1111-4111-8111-111111111111', workId: ID, platform: 'fanqie', fileName: '真千金:归来.txt',
  contentType: 'text/plain', byteLength: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex'),
  createdAt: '2026-11-30T01:00:00.000Z', sourceUrl: 'https://fanqienovel.com/page/7276384138653862966',
  directoryObservedAt: '2026-11-30T00:59:00.000Z', chapterCount: 2, scope: 'complete-book', ...patch,
})
const job = (patch: Partial<MuseDataNovelJob> = {}): MuseDataNovelJob => ({
  id: '22222222-2222-4222-8222-222222222222', workId: ID, state: 'queued', completedChapters: 0, totalChapters: 2,
  createdAt: '2026-11-30T01:00:00.000Z', updatedAt: '2026-11-30T01:00:00.000Z', errorCode: null, message: '', artifactId: null, ...patch,
})
const state = (patch: Partial<MuseDataNovelState> = {}): MuseDataNovelState => ({ available: true, job: null, artifact: null, ...patch })

async function fixture(options = { waitMs: 50, pollMs: 10 }) {
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  const station = {
    novel: vi.fn<MuseNovelStation['novel']>(), fetchNovel: vi.fn<MuseNovelStation['fetchNovel']>(),
    novelJob: vi.fn<MuseNovelStation['novelJob']>(), novelText: vi.fn<MuseNovelStation['novelText']>(async () => bytes),
    shelveNovel: vi.fn<MuseNovelStation['shelveNovel']>(async () => {}),
    novelChapters: vi.fn<MuseNovelStation['novelChapters']>(async () => { throw new MuseDataError('novel-not-offered') }),
    work: vi.fn<MuseNovelStation['work']>(async () => ({ id: ID, sourceId: '7276384138653862966', platform: 'fanqie' as const, title: '真千金:归来',
      tags: [], episodeCount: null, wordCount: 18, metrics: [], board: '新书榜', rank: 3, author: '某作者', observedAt: '2026-11-30T00:00:00.000Z' })),
  }
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => { mountMuseNovelTool(scope, station, options) } })
  await fiber.await()
  const cwd = await mkdtemp(join(tmpdir(), 'muse-novel-'))
  directories.push(cwd)
  let next = 0
  const execute = async (args: object, where: string | null = cwd, signal = new AbortController().signal) => executeToolFixture(ctx, {
    name: 'data_station_novel', arguments: args, callId: ToolCallId(`novel-${++next}`), signal,
    ...where === null ? {} : { agent: { session: { header: { cwd: where } } } } as never })
  const call = async (args: object, where: string | null = cwd) => (await execute(args, where)).value as Record<string, unknown>
  return { ctx, fiber, station, cwd, call, execute }
}

it('registers one deferred Chinese tool that names the search step, and removes it on unload', async () => {
  const f = await fixture()
  const [schema] = f.ctx.tools.schemas()
  expect(schema?.name).toBe('data_station_novel')
  expect(schema?.deferLoading).toBe(true)
  expect(schema?.description).toContain('data_station_search')
  expect(schema?.description).toContain('原著/<书名>/<书名>.txt')
  expect(f.ctx.tools.get('data_station_novel')?.presentCall?.({ id: ID })).toEqual({ card: 'generic', title: ID, kind: 'read' })
  await f.fiber.dispose()
  expect(f.ctx.tools.schemas()).toEqual([])
})

it('saves a version the station already holds into the workspace and reports it without the text', async () => {
  const f = await fixture()
  f.station.novel.mockResolvedValue(state({ artifact: artifact() }))
  const result = await f.call({ id: ` ${ID} ` })
  expect(result).toMatchObject({ state: 'saved', path: join('原著', '真千金_归来', '真千金_归来.txt'), title: '真千金:归来', chapters: 2,
    characters: Array.from(TEXT.replace(/\s/gu, '')).length, scope: '完结整本', version: artifact().id })
  expect(JSON.stringify(result)).not.toContain('她回家了')
  expect(result).toMatchObject({ title: '真千金:归来', author: '某作者', workId: ID, toc: join('原著', '真千金_归来', '目录.json') })
  // Without the station's titles the 第X章 headings place each chapter; the index names the lines to read.
  expect(JSON.parse(await readFile(join(f.cwd, '原著', '真千金_归来', '目录.json'), 'utf8'))).toEqual({
    book: { title: '真千金:归来', author: '某作者', workId: ID }, version: artifact().id, scope: 'complete-book', basis: 'headings',
    chapters: [{ chapter: 1, title: '第一章 回家', characters: 5, startLine: 2, endLine: 4 },
      { chapter: 2, title: '第二章 退婚', characters: 4, startLine: 7, endLine: 9 }] })
  expect(await readFile(join(f.cwd, '原著', '真千金_归来', '真千金_归来.txt'), 'utf8')).toBe(TEXT)
  expect(f.station.fetchNovel).not.toHaveBeenCalled()
  expect(f.station.shelveNovel).toHaveBeenCalledWith(artifact().id)
  // The same text again is the same file; another text of the same book gets a number and replaces nothing.
  expect(await f.call({ id: ID })).toMatchObject({ state: 'saved', alreadyThere: true })
  const newer = new TextEncoder().encode(`${TEXT}\n第三章 回门\n\n她笑了。\n`)
  f.station.novel.mockResolvedValue(state({ artifact: artifact({ id: '33333333-3333-4333-8333-333333333333', byteLength: newer.byteLength,
    sha256: createHash('sha256').update(newer).digest('hex'), scope: 'current-published-directory', chapterCount: 3 }) }))
  f.station.novelText.mockResolvedValueOnce(newer)
  const serial = await f.call({ id: ID })
  expect(serial).toMatchObject({ state: 'saved', path: join('原著', '真千金_归来', '真千金_归来-2.txt'), chapters: 3 })
  expect(String(serial.scope)).toContain('连载中')
  expect((await readdir(join(f.cwd, '原著', '真千金_归来'))).sort()).toEqual(['目录-2.json', '目录.json', '真千金_归来-2.txt', '真千金_归来.txt'])
})

it('starts a download when the station has none, follows it, and saves the finished version', async () => {
  const f = await fixture()
  f.station.novel.mockResolvedValueOnce(state()).mockResolvedValueOnce(state({ artifact: artifact() }))
  f.station.fetchNovel.mockResolvedValue(state({ job: job() }))
  f.station.novelJob.mockResolvedValueOnce(job({ state: 'running', completedChapters: 1 }))
    .mockResolvedValueOnce(job({ state: 'ready', completedChapters: 2, artifactId: artifact().id }))
  const clock = vi.spyOn(Date, 'now').mockReturnValue(0)
  try {
    expect(await f.call({ id: ID })).toMatchObject({ state: 'saved', chapters: 2 })
  } finally {
    clock.mockRestore()
  }
  expect(f.station.fetchNovel).toHaveBeenCalledWith(ID)
  expect(f.station.novelJob).toHaveBeenCalledTimes(2)
})

it('reports progress when the download outlasts the call, and reuses the running job on the next call', async () => {
  const f = await fixture({ waitMs: 0, pollMs: 10 })
  f.station.novel.mockResolvedValue(state({ job: job({ state: 'running', completedChapters: 40, totalChapters: 120 }) }))
  const result = await f.call({ id: ID })
  expect(result).toMatchObject({ state: 'downloading', chapters: { done: 40, total: 120 } })
  expect(f.station.novelJob).not.toHaveBeenCalled()
  expect(String(result.guidance)).toContain('再调用')
  expect(f.station.fetchNovel).not.toHaveBeenCalled()
})

it('names why a download failed, refuses works the station cannot fetch, and asks again only on refresh', async () => {
  const f = await fixture()
  f.station.novel.mockResolvedValue(state({ job: job({ state: 'failed', errorCode: 'authorization_required' }) }))
  f.station.fetchNovel.mockResolvedValue(state({ job: job({ state: 'failed', errorCode: 'authorization_required' }) }))
  const refused = await f.call({ id: ID })
  expect(refused).toMatchObject({ state: 'error', code: 'authorization_required' })
  expect(String(refused.guidance)).toContain('付费')
  f.station.novel.mockResolvedValue(state({ available: false }))
  expect(await f.call({ id: ID })).toMatchObject({ state: 'error', code: 'novel-unavailable' })
  // refresh asks the station for a new download even when a version exists.
  f.station.novel.mockResolvedValue(state({ artifact: artifact() }))
  f.station.fetchNovel.mockResolvedValue(state({ artifact: artifact(), job: job() }))
  f.station.novelJob.mockResolvedValue(job({ state: 'queued' }))
  expect(await f.call({ id: ID, refresh: true })).toMatchObject({ state: 'downloading' })
})

it('turns station failures into fixed codes and keeps nothing half written', async () => {
  const f = await fixture()
  expect(await f.call({ id: 'hongguo:1' })).toMatchObject({ state: 'error', code: 'invalid-input' })
  expect(f.station.novel).not.toHaveBeenCalled()
  expect(await f.call({ id: ID }, null)).toMatchObject({ state: 'error', code: 'workspace-required' })
  f.station.novel.mockRejectedValueOnce(new MuseDataError('novel-not-offered'))
  const closed = await f.call({ id: ID })
  expect(closed).toMatchObject({ state: 'error', code: 'novel-not-offered' })
  expect(String(closed.guidance)).toContain('网页')
  f.station.novel.mockResolvedValue(state({ artifact: artifact() }))
  f.station.novelText.mockRejectedValueOnce(new MuseDataError('invalid-response'))
  expect(await f.call({ id: ID })).toMatchObject({ state: 'error', code: 'invalid-response' })
  expect(await readdir(f.cwd)).toEqual([])
})

it('refuses a book folder that is a symbolic link out of the workspace', async () => {
  const f = await fixture()
  const outside = await mkdtemp(join(tmpdir(), 'muse-novel-outside-'))
  directories.push(outside)
  await mkdir(join(f.cwd, '原著'))
  await symlink(outside, join(f.cwd, '原著', '真千金_归来'))
  f.station.novel.mockResolvedValue(state({ artifact: artifact() }))
  expect(await f.call({ id: ID })).toMatchObject({ state: 'error', code: 'write-failed' })
  expect(await readdir(outside)).toEqual([])
})

it('uses the book id if metadata is unavailable and reports a newer download beside the saved version', async () => {
  const f = await fixture({ waitMs: 0, pollMs: 10 })
  const newer = job({ state: 'running', totalChapters: 0 })
  f.station.novel.mockResolvedValue(state({ artifact: artifact({ fileName: '....txt' }), job: newer }))
  f.station.work.mockRejectedValueOnce(new MuseDataError('not-found'))
  f.station.shelveNovel.mockRejectedValueOnce(new MuseDataError('unavailable'))
  f.station.novelChapters.mockResolvedValueOnce([])
  const name = ID.replace(':', '-')
  expect(await f.call({ id: ID })).toMatchObject({
    state: 'saved', title: name, author: null, newerDownload: newer.id, toc: join('原著', name, '目录.json'),
  })
  expect(await readFile(join(f.cwd, '原著', name, name + '.txt'), 'utf8')).toBe(TEXT)
  const next = await f.call({ id: ID, refresh: true })
  expect(next).toMatchObject({ state: 'downloading', chapters: { done: 0, total: 0 } })
  expect(String(next.guidance)).toContain('0/?')
})

it('keeps verified text even though a complete or writable chapter index is unavailable', async () => {
  const f = await fixture()
  f.station.novel.mockResolvedValueOnce(state({ artifact: artifact({ chapterCount: 3 }) }))
  expect(await f.call({ id: ID })).toMatchObject({ state: 'saved', toc: null, chapters: 3 })
  const directory = join(f.cwd, '原著', '真千金_归来')
  await mkdir(join(directory, '目录.json'))
  f.station.novel.mockResolvedValueOnce(state({ artifact: artifact() }))
  expect(await f.call({ id: ID })).toMatchObject({ state: 'saved', toc: null, alreadyThere: true })
  expect(await readdir(join(directory, '目录.json'))).toEqual([])
})

it('refuses invalid encoding, a missing workspace, and a download with missing or mismatched records', async () => {
  const f = await fixture()
  const request = { id: ID }
  expect(await f.call(request, join(f.cwd, 'missing'))).toMatchObject({ state: 'error', code: 'workspace-required' })
  f.station.novel.mockResolvedValueOnce(state({ artifact: artifact() }))
  f.station.novelText.mockResolvedValueOnce(new Uint8Array([0xff, 0xfe]))
  expect(await f.call(request)).toMatchObject({ state: 'error', code: 'invalid-response' })

  f.station.novel.mockResolvedValueOnce(state())
  f.station.fetchNovel.mockResolvedValueOnce(state())
  expect(await f.call(request)).toMatchObject({ state: 'error', code: 'invalid-response' })
  f.station.novel.mockResolvedValueOnce(state({ artifact: artifact() }))
  f.station.fetchNovel.mockResolvedValueOnce(state({ job: job({ state: 'failed' }) }))
  expect(await f.call({ ...request, refresh: true })).toHaveProperty('older')
  for (const wrong of [null, artifact({ id: '11111111-1111-4111-8111-222222222222' })]) {
    f.station.novel.mockResolvedValueOnce(state()).mockResolvedValueOnce(state({ artifact: wrong }))
    f.station.fetchNovel.mockResolvedValueOnce(state({ job: job({ state: 'ready', artifactId: artifact().id }) }))
    expect(await f.call(request)).toMatchObject({ state: 'error', code: 'invalid-response' })
  }
  expect(await readdir(f.cwd)).toEqual([])
})

it('removes a partially written book when writing and closing its file both fail', async () => {
  const f = await fixture()
  const { open: actualOpen } = await vi.importActual<typeof files>('node:fs/promises')
  vi.spyOn(files, 'open').mockImplementationOnce(async (...args) => {
    const handle = await actualOpen(...args)
    const close = handle.close.bind(handle)
    vi.spyOn(handle, 'writeFile').mockImplementationOnce(async () => { throw new Error('Fixture write interrupted') })
    vi.spyOn(handle, 'close').mockImplementationOnce(async () => {
      await close()
      throw new Error('Fixture close interrupted')
    })
    return handle
  })
  f.station.novel.mockResolvedValueOnce(state({ artifact: artifact() }))
  expect(await f.call({ id: ID })).toMatchObject({ state: 'error', code: 'write-failed' })
  expect(await readdir(join(f.cwd, '原著', '真千金_归来'))).toEqual([])
})

it('leaves the workspace empty when the call stops as the station returns the bytes', async () => {
  const f = await fixture()
  const stop = new AbortController()
  f.station.novel.mockResolvedValueOnce(state({ artifact: artifact() }))
  f.station.novelText.mockImplementationOnce(async () => {
    stop.abort(new Error('User left the download'))
    return bytes
  })
  const result = await f.execute({ id: ID }, f.cwd, stop.signal)
  expect(result.isError).toBe(true)
  expect(await readdir(f.cwd)).toEqual([])
})
