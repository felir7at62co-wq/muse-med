/** `data_station_novel`: a book's original text from the data station, saved into the workspace without entering the context. */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, open, readdir, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseDataError, type MuseDataNovelArtifact, type MuseDataNovelJob, type MuseDataNovelState } from '../src/data-station.ts'
import { mountMuseNovelTool, type MuseNovelStation } from '../src/novel-tools.ts'


vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, open: vi.fn(fs.open) }
})

const contexts: Context[] = []
const directories: string[] = []
afterEach(async () => {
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
  const run = async (args: object, where: string | null = cwd, signal = new AbortController().signal) => await executeToolFixture(ctx, {
    name: 'data_station_novel', arguments: args, callId: ToolCallId(`novel-${++next}`), signal,
    ...where === null ? {} : { agent: { session: { header: { cwd: where } } } } as never })
  const call = async (args: object, where: string | null = cwd) => (await run(args, where)).value as Record<string, unknown>
  return { ctx, fiber, station, cwd, call, run }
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
  expect(await f.call({ id: ID })).toMatchObject({ state: 'saved', chapters: 2 })
  expect(f.station.fetchNovel).toHaveBeenCalledWith(ID)
})

it('reports progress when the download outlasts the call, and reuses the running job on the next call', async () => {
  const f = await fixture({ waitMs: 15, pollMs: 10 })
  f.station.novel.mockResolvedValue(state({ job: job({ state: 'running', completedChapters: 40, totalChapters: 120 }) }))
  f.station.novelJob.mockResolvedValue(job({ state: 'running', completedChapters: 41, totalChapters: 120 }))
  const result = await f.call({ id: ID })
  expect(result).toMatchObject({ state: 'downloading', chapters: { done: 41, total: 120 } })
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

it('saves the verified cached book if the shelf and title metadata are unavailable', async () => {
  const { call, cwd, station } = await fixture({ waitMs: 0, pollMs: 10 })
  const newest = job({ state: 'running' })
  station.novel.mockResolvedValueOnce(state({ artifact: artifact({ fileName: '...txt', chapterCount: 8 }), job: newest }))
  station.work.mockRejectedValueOnce(new MuseDataError('unavailable'))
  station.shelveNovel.mockRejectedValueOnce(new MuseDataError('novel-refused'))
  station.novelChapters.mockResolvedValueOnce([])
  const fallback = ID.replace(':', '-')
  const result = await call({ id: ID })
  expect(result).toMatchObject({
    state: 'saved', title: fallback, author: null, newerDownload: newest.id, toc: null,
    path: join('原著', fallback, fallback + '.txt'),
  })
  expect(result.guidance).toContain('还有一次更新的下载')
  expect(await readFile(join(cwd, '原著', fallback, fallback + '.txt'), 'utf8')).toBe(TEXT)
  expect(station.fetchNovel).not.toHaveBeenCalled()
})

it('keeps the original text when an index path is already a directory', async () => {
  const { call, cwd, station } = await fixture()
  const directory = join(cwd, '原著', '真千金_归来')
  await mkdir(join(directory, '目录.json'), { recursive: true })
  station.novel.mockResolvedValueOnce(state({ artifact: artifact() }))
  expect(await call({ id: ID })).toMatchObject({ state: 'saved', toc: null })
  expect(await readFile(join(directory, '真千金_归来.txt'), 'utf8')).toBe(TEXT)
  expect(await readdir(join(directory, '目录.json'))).toEqual([])
})

it('reports queued chapters when the total is unknown and a failed refresh still has a cached version', async () => {
  const { call, station } = await fixture({ waitMs: 0, pollMs: 10 })
  station.novel.mockResolvedValueOnce(state({ job: job({ totalChapters: 0 }) })).mockResolvedValueOnce(state({ artifact: artifact() }))
  const pending = await call({ id: ID })
  expect(pending).toMatchObject({ state: 'downloading', chapters: { done: 0, total: 0 } })
  expect(pending.guidance).toContain('0/?')
  station.fetchNovel.mockResolvedValueOnce(state({ job: job({ state: 'failed' }) }))
  const refresh = await call({ id: ID, refresh: true })
  expect(refresh).toMatchObject({ state: 'error', code: 'download-failed' })
  expect(refresh.older).toContain('旧版本')
  expect(station.novelText).not.toHaveBeenCalled()
})

it('rejects downloads without a job or a matching published version', async () => {
  const { call, cwd, station } = await fixture()
  station.novel.mockResolvedValueOnce(state())
  station.fetchNovel.mockResolvedValueOnce(state())
  expect(await call({ id: ID })).toMatchObject({ state: 'error', code: 'invalid-response' })
  station.novel.mockResolvedValueOnce(state()).mockResolvedValueOnce(state({ artifact: artifact() }))
  station.fetchNovel.mockResolvedValueOnce(state({ job: job({ state: 'ready', artifactId: '33333333-3333-4333-8333-333333333333' }) }))
  expect(await call({ id: ID })).toMatchObject({ state: 'error', code: 'invalid-response' })
  expect(station.novelText).not.toHaveBeenCalled()
  expect(await readdir(cwd)).toEqual([])
})

it('rejects an unavailable workspace and data that is not UTF-8', async () => {
  const { call, cwd, station } = await fixture()
  expect(await call({ id: ID }, join(cwd, 'removed'))).toMatchObject({ state: 'error', code: 'workspace-required' })
  expect(station.novel).not.toHaveBeenCalled()

  const invalid = Uint8Array.of(0xff)
  const supplied = artifact({ byteLength: invalid.byteLength, sha256: createHash('sha256').update(invalid).digest('hex') })
  station.novel.mockResolvedValueOnce(state({ artifact: supplied }))
  station.novelText.mockResolvedValueOnce(invalid)
  expect(await call({ id: ID })).toMatchObject({ state: 'error', code: 'invalid-response' })
  expect(await readdir(cwd)).toEqual([])
})

it('saves the text when the title index is unavailable and no headings can supply it', async () => {
  const { call, cwd, station } = await fixture()
  station.novel.mockResolvedValueOnce(state({ artifact: artifact({ chapterCount: 8 }) }))
  expect(await call({ id: ID })).toMatchObject({ state: 'saved', toc: null, chapters: 8 })
  expect(await readdir(join(cwd, '原著', '真千金_归来'))).toEqual(['真千金_归来.txt'])
})

it('removes the incomplete book when a write fails after opening its file', async () => {
  const { call, cwd, station } = await fixture()
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  const writeFailure = new Error('fixture write interrupted')
  vi.mocked(open).mockImplementationOnce(async (...args) => {
    const handle = await fs.open(...args)
    const write = handle.writeFile.bind(handle)
    const close = handle.close.bind(handle)
    vi.spyOn(handle, 'writeFile').mockImplementationOnce(async () => {
      await write('partial text')
      throw writeFailure
    })
    vi.spyOn(handle, 'close').mockImplementationOnce(async () => {
      await close()
      throw new Error('fixture close reported a failure')
    })
    return handle
  })
  station.novel.mockResolvedValueOnce(state({ artifact: artifact() }))
  expect(await call({ id: ID })).toMatchObject({ state: 'error', code: 'write-failed' })
  expect(await readdir(join(cwd, '原著', '真千金_归来'))).toEqual([])
  expect(station.shelveNovel).not.toHaveBeenCalled()
})

it('cancels a read if the caller aborts before the book is written', async () => {
  const { run, cwd, station } = await fixture()
  const controller = new AbortController()
  station.novel.mockResolvedValueOnce(state({ artifact: artifact() }))
  station.novelText.mockImplementationOnce(async () => {
    controller.abort()
    return bytes
  })
  const result = await run({ id: ID }, cwd, controller.signal)
  expect(result.isError).toBe(true)
  expect(await readdir(cwd)).toEqual([])
  expect(station.shelveNovel).not.toHaveBeenCalled()
})
