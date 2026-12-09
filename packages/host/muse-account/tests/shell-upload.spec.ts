import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import * as fs from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { MuseConnectorError, type MuseConnectorClient, type MuseShellCreated, type MuseShellDramaInfo, type MuseShellFile } from '../src/connectors.ts'
import { classifyShellFile, mountMuseShellUploadTool } from '../src/shell-upload.ts'

vi.mock('node:fs/promises', async original => ({ ...await original<typeof import('node:fs/promises')>() }))

const contexts: Context[] = []
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

const MIB = 1024 * 1024
/** A file the classifier refuses: `kind` is null and `reason` says why. Typed so the checks below stay safe. */
function refused(name: string, says: string): void {
  const found = classifyShellFile(name)
  expect(found.kind, name).toBeNull()
  expect(found.kind === null ? found.reason : '').toContain(says)
}
const md5 = (text: string | Buffer) => createHash('md5').update(text).digest('hex')
const file = (id: number, name: string, extra: object = {}): MuseShellFile =>
  ({ id, name, resource_type: 'final', episode: null, bytes: null, md5: null, status: 'ready', ...extra })
const drama = (extra: Partial<MuseShellDramaInfo> = {}): MuseShellDramaInfo =>
  ({ id: 88, title: '雨夜', episodes: 2, can_manage: true, group: '王龙组', status: null, ...extra })
const REQUEST = /^[A-Za-z0-9_-]{16,64}$/u

async function fixture(options: { noSpend?: boolean; partConcurrency?: number; defaultTransport?: true } = {}) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'muse-shell-upload-'))); dirs.push(cwd)
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  const spend = { ask: vi.fn().mockResolvedValue({ go: true }) }
  if (options.noSpend !== true) ctx.provide('museSpend', spend)
  // What 剧壳 holds, as its own file list shows it: every registered file, the instant hit included.
  const shell: MuseShellFile[] = []
  interface Registered { file_name: string; resource_type: string; file_md5: string; episode_no?: number }
  const registered = (id: number, body: Registered): MuseShellFile => {
    const made = file(id, body.file_name, { resource_type: body.resource_type, md5: body.file_md5, episode: body.episode_no ?? null })
    shell.push(made); return made
  }
  const client = {
    // 剧壳 names no group in this answer; its team is not the person's group either.
    shellMe: vi.fn<MuseConnectorClient['shellMe']>().mockResolvedValue({ name: 'alice', role: 'leader', team: 'production' }),
    shellCreate: vi.fn<MuseConnectorClient['shellCreate']>().mockImplementation(async (requestId, body): Promise<MuseShellCreated> =>
      ({ request_id: requestId, created: true, drama: drama({ title: body.title, episodes: body.episode_count }) })),
    shellCreateStatus: vi.fn<MuseConnectorClient['shellCreateStatus']>().mockImplementation(async requestId => ({ request_id: requestId, state: 'none', drama_id: null })),
    shellSearch: vi.fn<MuseConnectorClient['shellSearch']>().mockImplementation(async () => ({ items: [], page: 1, has_more: false })),
    shellDrama: vi.fn<MuseConnectorClient['shellDrama']>().mockResolvedValue(drama()),
    shellFiles: vi.fn<MuseConnectorClient['shellFiles']>().mockImplementation(async () => [...shell]),
    shellPresign: vi.fn<MuseConnectorClient['shellPresign']>().mockImplementation(async (_drama, body) =>
      ({ upload_url: `https://tos.test/put/${encodeURIComponent(body.file_name)}`, headers: { 'Content-Type': body.content_type }, object_key: `k/${body.file_name}`, demo: false })),
    shellRegister: vi.fn<MuseConnectorClient['shellRegister']>().mockImplementation(async (_drama, body) => registered(shell.length + 1, body)),
    shellInstant: vi.fn<MuseConnectorClient['shellInstant']>().mockResolvedValue({ hit: false, file: null }),
    shellMultipartInit: vi.fn<MuseConnectorClient['shellMultipartInit']>().mockImplementation(async (_drama, body) =>
      ({ object_key: `k/${body.file_name}`, upload_id: 'u1', part_urls: Array.from({ length: body.part_count }, (_, index) => `https://tos.test/part/${index + 1}`) })),
    shellMultipartComplete: vi.fn<MuseConnectorClient['shellMultipartComplete']>().mockImplementation(async (_drama, body) => registered(shell.length + 1, body)),
    shellMultipartAbort: vi.fn<MuseConnectorClient['shellMultipartAbort']>().mockResolvedValue(undefined),
  }
  const puts: Array<{ url: string; bytes: number; headers: unknown }> = []
  const fetcher = vi.fn<typeof fetch>(async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    puts.push({ url, bytes: (init?.body as Buffer).length, headers: init?.headers })
    return new Response(null, { status: 200, headers: { etag: `"${url.split('/').at(-1) ?? ''}"` } })
  })
  const sleep = vi.fn(async () => {})
  if (options.defaultTransport) {
    vi.stubGlobal('fetch', fetcher)
    onTestFinished(() => { vi.unstubAllGlobals() })
  }
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => {
    mountMuseShellUploadTool(scope, client, { partConcurrency: options.partConcurrency ?? 3, putTimeoutMs: 10_000,
      ...options.defaultTransport ? {} : { fetcher, sleep } })
  } })
  await fiber.await()
  const agent = await (await mountAgentLoopTestHarness(ctx)).create(SessionId(`shell-upload-${randomUUID()}`), {}, { cwd })
  let next = 0
  const invoke = (args: object, withAgent = true, signal = new AbortController().signal) => executeToolFixture(ctx, {
    name: 'drama_shell_upload', arguments: args, callId: ToolCallId(`u-${++next}`), signal,
    ...(withAgent ? { agent } : {}) })
  const call = async (args: object, withAgent = true) =>
    JSON.parse(JSON.stringify((await invoke(args, withAgent)).value)) as Record<string, unknown>
  interface Stored { readonly dramaId: string; readonly md5: string; readonly size: number; readonly fileId: unknown }
  interface StoredRecord {
    readonly version: number
    readonly dramaId: string | null
    readonly create: { requestId: string; title: string; episodes: number; dramaType: string } | null
    readonly files: Record<string, Stored>
  }
  const record = async (folder: string) => JSON.parse(await readFile(join(cwd, folder, '.剧壳上传.json'), 'utf8')) as StoredRecord
  return { ctx, fiber, cwd, client, spend, fetcher, puts, sleep, invoke, call, record, shell }
}

async function dramaFolder(cwd: string) {
  const folder = join(cwd, '成片', '雨夜')
  await mkdir(join(folder, '海报'), { recursive: true })
  await writeFile(join(folder, '第1集.mp4'), 'video-1')
  await writeFile(join(folder, '02.mp4'), Buffer.alloc(5 * MIB + 10, 1))
  await writeFile(join(folder, '雨夜剧本.docx'), 'script')
  await writeFile(join(folder, '海报', '主角-林夏.png'), 'lead')
  await writeFile(join(folder, '笔记.psd'), 'not sent')
  return folder
}

it('names a file\'s kind and episode from its path, and says why one is not sent', () => {
  expect(classifyShellFile('第12集.mp4')).toEqual({ kind: 'final', episode: 12 })
  expect(classifyShellFile('雨夜-03.MOV')).toEqual({ kind: 'final', episode: 3 })
  expect(classifyShellFile('第十二集.mp4')).toEqual({ kind: 'final', episode: 12 })
  expect(classifyShellFile('EP03_1080P.mp4')).toEqual({ kind: 'final', episode: 3 })
  expect(classifyShellFile('雨夜01_4K.mp4')).toEqual({ kind: 'final', episode: 1 })
  expect(classifyShellFile('第3集-1080x1920-v2.mp4')).toEqual({ kind: 'final', episode: 3 })
  expect(classifyShellFile('第3集-60帧.mp4')).toEqual({ kind: 'final', episode: 3 })
  expect(classifyShellFile('第3集-20261128.mp4')).toEqual({ kind: 'final', episode: 3 })
  expect(classifyShellFile('高光-第2集.mp4')).toEqual({ kind: 'highlight_moment', episode: 2 })
  // A resolution or a version is not an episode: a final without one is not sent rather than filed under 1080.
  refused('雨夜1080p.mp4', '集数')
  refused('雨夜-V2.mp4', '集数')
  refused('第1集 第2集.mp4', '集数')
  // Nor is either half of a resolution whose other half looks like a year (1920, 1990, 2020), however it is written.
  for (const name of ['雨夜1080x1920.mp4', '1920x1080.mp4', '1990x1080.mp4', '2020x1080.mp4', '1080x2020.mp4', 'yuye1080x1920.mp4',
    '雨夜1080×1920.mp4', '雨夜1080*1920.mp4', '雨夜 1080 x 2020.mp4', '雨夜2026 1080x1920.mp4']) refused(name, '集数')
  // The episode beside such a resolution is still read, and so is the one beside a year written straight after a resolution.
  expect(classifyShellFile('雨夜_07_1080x1920.mp4')).toEqual({ kind: 'final', episode: 7 })
  expect(classifyShellFile('雨夜2026-11-28_1080x1920_09.mp4')).toEqual({ kind: 'final', episode: 9 })
  expect(classifyShellFile('雨夜_07_1080p2026.mp4')).toEqual({ kind: 'final', episode: 7 })
  // A year straight after a resolution, a frame rate or a letter x is a year, not an episode.
  for (const name of ['雨夜1080p2026.mp4', '雨夜4K2026.mp4', '雨夜60帧2026.mp4', 'Max2026.mp4', '雨夜x2026.mp4']) refused(name, '集数')
  // A date is not an episode, however it is written.
  refused('雨夜2026-11-28.mp4', '集数')
  refused('雨夜2026.11.28.mp4', '集数')
  refused('雨夜20261128.mp4', '集数')
  refused('雨夜2026年11月28日.mp4', '集数')
  // And the episode written beside a date is read, whichever way the date is written.
  expect(classifyShellFile('2026年11月28日_03.mp4')).toEqual({ kind: 'final', episode: 3 })
  expect(classifyShellFile('雨夜-2026.11.28-07.mp4')).toEqual({ kind: 'final', episode: 7 })
  expect(classifyShellFile('雨夜_08_2026.mp4')).toEqual({ kind: 'final', episode: 8 })
  // A frame rate is not an episode either, however it is written.
  refused('雨夜-60fps.mp4', '集数')
  refused('雨夜60 fps.mp4', '集数')
  refused('雨夜-60帧.mp4', '集数')
  // A frame rate beside a written episode leaves the episode alone.
  expect(classifyShellFile('雨夜60帧 第3集.mp4')).toEqual({ kind: 'final', episode: 3 })
  expect(classifyShellFile('全集剧本.docx')).toEqual({ kind: 'script', episode: null })
  expect(classifyShellFile('第5集.srt')).toEqual({ kind: 'subtitle', episode: 5 })
  expect(classifyShellFile('主角.jpg')).toEqual({ kind: 'lead', episode: null })
  expect(classifyShellFile(join('海报', '封面1.webp'))).toEqual({ kind: 'poster', episode: null })
  // A name that names no kind at all is not guessed at.
  expect(classifyShellFile('封面1.webp')).toEqual({ kind: 'poster', episode: null })
  refused('林夏.webp', '海报')
  refused('账号备注.txt', '剧本还是字幕')
  expect(classifyShellFile('第2集字幕.txt')).toEqual({ kind: 'subtitle', episode: 2 })
  expect(classifyShellFile('第两百零三集.doc')).toEqual({ kind: 'script', episode: 203 })
  expect(classifyShellFile('第1集剧本.txt')).toEqual({ kind: 'script', episode: 1 })
  expect(classifyShellFile('精彩花絮.mov')).toEqual({ kind: 'highlight_moment', episode: null })
  refused('第0集.mp4', '集数')
  refused('素材10000.mp4', '集数')
  expect(classifyShellFile('设计稿.psd')).toEqual({ kind: null, reason: '不是能传的类型' })
})

it('registers one deferred tool that asks under every policy, and removes both on unload', async () => {
  const f = await fixture()
  expect(f.ctx.tools.schemas().map(schema => [schema.name, schema.deferLoading])).toEqual([['drama_shell_upload', true]])
  expect(f.ctx.tools.schemas()[0]?.description).toContain('不能删除')
  const tool = f.ctx.tools.get('drama_shell_upload')
  expect(tool?.presentCall?.({ folder: '雨夜', dry_run: true })).toEqual({ card: 'generic', title: '雨夜', kind: 'read' })
  expect(tool?.presentCall?.({ folder: '雨夜', title: '剧名' })).toEqual({ card: 'generic', title: '剧名', kind: 'execute' })
  expect(tool?.output.render({ folder: '雨夜' }, { state: 'plan' })).toEqual([{ type: 'text', text: '{"state":"plan"}' }])
  await f.fiber.dispose()
  expect(f.ctx.tools.schemas()).toEqual([])
})

it('refuses invalid workspace selections before contacting the connector', async () => {
  const f = await fixture()
  const empty = join(f.cwd, '素材')
  await mkdir(empty)
  await writeFile(join(empty, '未分类.png'), 'fixture')
  expect(await f.call({ folder: '素材' }, false)).toMatchObject({ code: 'no-workspace' })
  for (const folder of ['missing', '.', join('素材', '未分类.png')]) {
    expect(await f.call({ folder })).toMatchObject({ code: 'invalid-input' })
  }
  expect(await f.call({ folder: '素材', drama_id: 'invalid id' })).toMatchObject({ code: 'invalid-input' })
  expect(await f.call({ folder: empty })).toMatchObject({ code: 'invalid-input',
    notUploaded: [{ name: '未分类.png', reason: '认不出这张图是海报还是主角图（文件名里写上「海报」或「主角」）' }] })
  expect(f.client.shellMe).not.toHaveBeenCalled()
  expect(f.spend.ask).not.toHaveBeenCalled()
})

it('plans script-only uploads with an explicit episode count and shows gaps among videos', async () => {
  const f = await fixture()
  const folder = join(f.cwd, '样片')
  await mkdir(folder)
  await writeFile(join(folder, '整剧剧本.docx'), 'fixture script')
  const missing = await f.call({ folder: '样片', dry_run: true })
  expect(missing.code).toBe('invalid-input')
  expect(missing.guidance).toContain('没有成片')
  const planned = await f.call({ folder: '样片', episodes: 5, drama_type: 'anime', dry_run: true })
  expect(planned).toMatchObject({ state: 'plan', drama: { new: true, episodes: 5, type: '动漫剧目' } })
  await writeFile(join(folder, '第2集.mp4'), 'first version')
  await writeFile(join(folder, '第2集备选.mp4'), 'second version')
  expect(await f.call({ folder: '样片', episodes: 5001, dry_run: true })).toMatchObject({ code: 'invalid-input' })
  const videos = await f.call({ folder: '样片', episodes: 1, dry_run: true })
  expect(videos.state).toBe('plan')
  const warnings = JSON.stringify(videos.warnings)
  expect(warnings).toContain('第 2 集有 2 个成片')
  expect(warnings).toContain('超过了全剧的 1 集')
  expect(warnings).toContain('没有第 1 集')
  expect(f.client.shellCreate).not.toHaveBeenCalled()
  expect(f.spend.ask).not.toHaveBeenCalled()
})

it('registers a demo upload without sending bytes to storage', async () => {
  const f = await fixture()
  const folder = join(f.cwd, '样片')
  await mkdir(folder)
  await writeFile(join(folder, '主角.png'), 'fixture preview')
  f.client.shellPresign.mockResolvedValueOnce({ upload_url: null, headers: {}, object_key: 'fixture/portrait', demo: true })
  expect(await f.call({ folder: '样片', drama_id: '88' })).toMatchObject({ state: 'ok', uploaded: [{ name: '主角.png' }] })
  expect(f.fetcher).not.toHaveBeenCalled()
  expect(f.client.shellRegister).toHaveBeenCalledTimes(1)
  const registered = f.client.shellRegister.mock.calls[0]?.[1]
  expect(registered).toMatchObject({ resource_type: 'lead', object_key: 'fixture/portrait' })
  expect(registered).not.toHaveProperty('episode_no')
})

it('can cancel the default retry delay before creating or transferring anything', async () => {
  const f = await fixture({ defaultTransport: true })
  const folder = join(f.cwd, '样片')
  await mkdir(folder)
  await writeFile(join(folder, '第1集.mp4'), 'fixture clip')
  const requested = Promise.withResolvers<undefined>()
  const cancel = new AbortController()
  f.client.shellMe.mockImplementationOnce(async () => {
    requested.resolve(undefined)
    throw new MuseConnectorError('rate-limited')
  })
  const pending = f.invoke({ folder: '样片' }, true, cancel.signal)
  await requested.promise
  await new Promise<void>(resolve => setImmediate(resolve))
  cancel.abort(new Error('Fixture upload cancelled'))
  expect((await pending).isError).toBe(true)
  expect(f.spend.ask).not.toHaveBeenCalled()
  expect(f.client.shellCreate).not.toHaveBeenCalled()
  expect(f.fetcher).not.toHaveBeenCalled()
})

it('uses the registered money approval service when the Bot spending service is absent', async () => {
  const f = await fixture({ noSpend: true })
  const folder = join(f.cwd, '样片')
  await mkdir(folder)
  await writeFile(join(folder, '第1集.mp4'), 'fixture clip')
  const release = vi.fn()
  const allowMoneyAsks = vi.fn(() => release)
  const requestMoney = vi.fn(async () => 'allowed-once')
  const approval = f.ctx.plugin({ apply: (scope: Context) => {
    scope.provide('approval', { requestMoney, allowMoneyAsks } as never)
  } })
  await approval.await()
  expect(await f.call({ folder: '样片', drama_id: '88' })).toMatchObject({ state: 'ok' })
  expect(requestMoney).toHaveBeenCalledTimes(1)
  expect(allowMoneyAsks).toHaveBeenCalledExactlyOnceWith('drama_shell_upload')
  await approval.dispose()
  expect(release).toHaveBeenCalledTimes(1)
})

it.each(['wrong-parts', 'missing-etag', 'refused', 'no-answer'] as const)(
  'preserves only multipart requests whose completion may have succeeded (%s)', async (failure) => {
    const f = await fixture()
    const folder = join(f.cwd, '样片')
    await mkdir(folder)
    await writeFile(join(folder, '整剧剧本.docx'), Buffer.alloc(5 * MIB + 10, 1))
    if (failure === 'wrong-parts') {
      f.client.shellMultipartInit.mockResolvedValueOnce({ object_key: 'fixture/script', upload_id: 'parts',
        part_urls: ['https://tos.test/part/1'] })
      f.client.shellMultipartAbort.mockRejectedValueOnce(new Error('Fixture abort was unavailable'))
    }
    if (failure === 'missing-etag') f.fetcher.mockResolvedValue(new Response(null, { status: 200 }))
    if (failure === 'refused') f.client.shellMultipartComplete.mockRejectedValueOnce(new MuseConnectorError('forbidden'))
    if (failure === 'no-answer') f.client.shellMultipartComplete.mockRejectedValueOnce(new MuseConnectorError('timeout', 'Fixture completion was unconfirmed'))
    const outcome = await f.call({ folder: '样片', drama_id: '88' })
    expect(outcome).toMatchObject({ state: failure === 'refused' ? 'error' : 'partial', uploaded: [] })
    if (failure === 'refused') expect(outcome.code).toBe('forbidden')
    const init = f.client.shellMultipartInit.mock.calls[0]?.[1]
    expect(init).toMatchObject({ file_name: '整剧剧本.docx', part_count: 2 })
    expect(init).not.toHaveProperty('episode_no')
    expect(f.client.shellMultipartAbort).toHaveBeenCalledTimes(failure === 'no-answer' ? 0 : 1)
    if (failure === 'wrong-parts' || failure === 'missing-etag') expect(f.client.shellMultipartComplete).not.toHaveBeenCalled()
    if (failure === 'no-answer') expect(outcome.uncertain).toMatchObject([{ name: '整剧剧本.docx', reason: 'Fixture completion was unconfirmed' }])
  })

it('locates the intended drama from the upload record and keeps a read-only plan from rebinding it', async () => {
  const f = await fixture()
  const folder = join(f.cwd, '样片')
  const journal = join(folder, '.剧壳上传.json')
  await mkdir(folder)
  await writeFile(join(folder, '第1集.mp4'), 'fixture clip')
  await writeFile(journal, 'unreadable fixture')
  expect(await f.call({ folder: '样片' })).toMatchObject({ code: 'record-unreadable' })
  f.client.shellDrama.mockRejectedValueOnce(new MuseConnectorError('not-found'))
  expect(await f.call({ folder: '样片', drama_id: '88' })).toMatchObject({ code: 'not-found' })
  expect(await f.call({ folder: '样片', drama_id: '88', title: 'Another title', dry_run: true })).toMatchObject({
    state: 'plan', drama: { id: '88', title: '雨夜' },
  })
  expect(await readFile(journal, 'utf8')).toBe('unreadable fixture')
  const recorded = JSON.stringify({ version: 1, dramaId: '88', title: '雨夜',
    files: { '第1集.mp4': { md5: md5('fixture clip'), size: 12, fileId: 1 } } })
  await writeFile(journal, recorded)
  f.client.shellDrama.mockRejectedValueOnce(new MuseConnectorError('not-found'))
  expect(await f.call({ folder: '样片', dry_run: true })).toMatchObject({ code: 'record-drama-gone' })
  f.client.shellDrama.mockResolvedValueOnce(drama({ can_manage: false }))
  expect(await f.call({ folder: '样片', dry_run: true })).toMatchObject({ code: 'record-drama-forbidden' })
  expect(await readFile(journal, 'utf8')).toBe(recorded)
  expect(f.client.shellRegister).not.toHaveBeenCalled()
  expect(f.spend.ask).not.toHaveBeenCalled()
})

it('reuses a confirmed creation result and finds exact names across search pages when it remains uncertain', async () => {
  const f = await fixture()
  const folder = join(f.cwd, '样片')
  await mkdir(folder)
  await writeFile(join(folder, '第1集.mp4'), 'fixture clip')
  const requestId = randomUUID()
  await writeFile(join(folder, '.剧壳上传.json'), JSON.stringify({ version: 2, dramaId: null,
    create: { requestId, title: '雨夜', episodes: 2, dramaType: 'live_comic' }, files: {} }))
  f.client.shellCreateStatus.mockResolvedValueOnce({ request_id: requestId, state: 'created', drama_id: '88' })
  expect(await f.call({ folder: '样片', dry_run: true })).toMatchObject({ state: 'plan', drama: { id: '88' } })
  f.client.shellCreateStatus.mockResolvedValueOnce({ request_id: requestId, state: 'created', drama_id: '88' })
  const second = await f.call({ folder: '样片', dry_run: true, new_drama: true })
  expect(second).toMatchObject({ state: 'plan', drama: { new: true } })
  expect(JSON.stringify(second)).toContain('已经建好了（第 88 号）')
  f.client.shellCreateStatus.mockResolvedValueOnce({ request_id: requestId, state: 'none', drama_id: null })
  const missing = await f.call({ folder: '样片', dry_run: true })
  expect(missing).toMatchObject({ state: 'plan', drama: { new: true } })
  expect(JSON.stringify(missing)).toContain('没有发到剧壳')
  f.client.shellCreateStatus.mockResolvedValueOnce({ request_id: requestId, state: 'created', drama_id: null })
  f.client.shellSearch
    .mockResolvedValueOnce({ items: [{ id: 'unrelated', name: '其他剧' }], page: 1, has_more: true })
    .mockResolvedValueOnce({ items: [{ id: '89', name: '雨 夜' }], page: 2, has_more: false })
  const uncertain = await f.call({ folder: '样片', dry_run: true })
  expect(uncertain).toMatchObject({ code: 'create-uncertain', candidates: [{ id: '89', group: null, episodes: null }] })
  expect(f.client.shellSearch.mock.calls.map(call => call[1])).toEqual([1, 2])
  expect(f.client.shellCreate).not.toHaveBeenCalled()
  expect(f.spend.ask).not.toHaveBeenCalled()
})

it('bounds the upload plan and confirmation card while preserving counts and stored files', async () => {
  const f = await fixture()
  const folder = join(f.cwd, '样片')
  await mkdir(folder)
  for (let index = 0; index < 202; index++) await writeFile(join(folder, `剧本-${index}.docx`), 'fixture script')
  for (let index = 0; index < 30; index++) await writeFile(join(folder, `skip-${index}.bak`), 'unused')
  await writeFile(join(folder, 'archive\x7f.bak'), 'unused')
  await writeFile(join(folder, '空剧本.docx'), '')
  const originalStat = fs.stat
  const stat = vi.spyOn(fs, 'stat').mockImplementation(async (...args) => {
    const size = await originalStat(...args)
    if (size !== undefined && typeof size.size === 'number' && typeof args[0] === 'string' && args[0].endsWith('剧本-201.docx')) size.size = 2 * 1024 ** 3
    return size
  })
  onTestFinished(() => { stat.mockRestore() })
  f.client.shellDrama.mockResolvedValue(drama({ group: null, episodes: null }))
  f.client.shellFiles.mockResolvedValue([file(1, '剧本-0.docx', { resource_type: 'script', bytes: 14, md5: md5('fixture script') })])
  const args = { folder: '样片', drama_id: '88' }
  const plan = await f.call({ ...args, dry_run: true })
  expect(plan).toMatchObject({ state: 'plan', sendNotListed: 1, alreadyInShell: 1 })
  expect(plan.send).toHaveLength(200)
  expect(plan.notUploaded).toHaveLength(32)
  expect(plan.total).toContain('GB')
  f.spend.ask.mockResolvedValueOnce({ go: false, reason: 'Fixture declined' })
  expect(await f.call(args)).toMatchObject({ state: 'not-confirmed' })
  const prompt = f.spend.ask.mock.calls[0]?.[0] as { reason: string } | undefined
  expect(prompt?.reason).toContain('所属组：剧壳没写，? 集')
  expect(prompt?.reason).toContain('剧壳里已有、不再传：1 个')
  expect(prompt?.reason).toContain('另有 2 个')
  expect(prompt?.reason).toContain('archive\\x7f.bak')
  expect(f.fetcher).not.toHaveBeenCalled()
})

it('plans by default, then on one yes creates the drama once under a recorded request and sends each file the right way', async () => {
  const f = await fixture()
  await dramaFolder(f.cwd)
  const plan = await f.call({ folder: '成片/雨夜', dry_run: true })
  expect(plan).toMatchObject({ state: 'plan', drama: { new: true, title: '雨夜', episodes: 2, type: '真人漫剧', account: 'alice' },
    notUploaded: [{ name: '笔记.psd', reason: '不是能传的类型' }] })
  expect(typeof plan.total).toBe('string')
  expect(plan.drama).not.toHaveProperty('group')
  expect((plan.send as Array<{ name: string }>).map(item => item.name)).toEqual(['第1集.mp4', '02.mp4', '雨夜剧本.docx', join('海报', '主角-林夏.png')])
  expect(f.spend.ask).not.toHaveBeenCalled()
  expect(f.client.shellCreate).not.toHaveBeenCalled()
  // A script 剧壳 already holds, matched by instant upload.
  f.client.shellInstant.mockImplementation(async (_drama, body) => {
    if (body.file_name !== '雨夜剧本.docx') return { hit: false, file: null }
    const held = file(9, body.file_name, { resource_type: body.resource_type, md5: body.file_md5 })
    f.shell.push(held)
    return { hit: true, file: held }
  })
  const done = await f.call({ folder: '成片/雨夜' })
  const reason = (f.spend.ask.mock.calls[0]?.[0] as { reason: string; tool: string })
  expect(reason.tool).toBe('drama_shell_upload')
  expect(reason.reason.split('\n')[0]).toContain('新建《雨夜》')
  expect(reason.reason).toContain('第1集.mp4 → 第 1 集')
  expect(reason.reason).toContain('02.mp4 → 第 2 集')
  expect(reason.reason).toContain('剧本 1 个')
  expect(reason.reason).toContain('主角 1 个')
  expect(reason.reason).toContain('用剧壳账号「alice」建')
  expect(reason.reason).not.toContain('王龙组')
  expect(f.client.shellCreate).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(REQUEST), { title: '雨夜', episode_count: 2, drama_type: 'live_comic', market: 'domestic' })
  expect(done).toMatchObject({ state: 'ok', drama: { id: '88', title: '雨夜', group: '王龙组' }, failed: [] })
  expect(done.uploaded).toEqual([
    { name: '第1集.mp4', kind: '成片', episode: 1, bytes: 7 },
    { name: '02.mp4', kind: '成片', episode: 2, bytes: 5 * MIB + 10 },
    { name: '雨夜剧本.docx', kind: '剧本', bytes: 6, instant: true },
    { name: join('海报', '主角-林夏.png'), kind: '主角', bytes: 4 },
  ])
  // A small file is one PUT with the signed headers, registered with its md5; a large one goes in 5 MiB parts and is completed in order.
  expect(f.client.shellRegister).toHaveBeenCalledWith('88', { file_name: '第1集.mp4', resource_type: 'final', size: 7, file_md5: md5('video-1'), episode_no: 1, object_key: 'k/第1集.mp4' })
  expect(f.client.shellMultipartInit).toHaveBeenCalledWith('88', { file_name: '02.mp4', resource_type: 'final', content_type: 'video/mp4', part_count: 2, episode_no: 2 })
  expect(f.client.shellMultipartComplete.mock.calls[0]?.[1]).toMatchObject({ upload_id: 'u1', parts: [{ part_number: 1, etag: '"1"' }, { part_number: 2, etag: '"2"' }] })
  expect(f.puts.filter(put => put.url.includes('/part/')).map(put => put.bytes).sort((a, b) => a - b)).toEqual([10, 5 * MIB])
  expect(f.puts.find(put => put.url.includes('%E7%AC%AC1'))?.headers).toEqual({ 'Content-Type': 'video/mp4' })
  const record = await f.record('成片/雨夜')
  expect(record).toMatchObject({ version: 2, dramaId: '88', create: null })
  expect(Object.values(record.files).every(entry => entry.dramaId === '88')).toBe(true)
  expect(Object.keys(record.files)).toHaveLength(4)
  // Calling again neither asks nor creates nor sends.
  expect(await f.call({ folder: '成片/雨夜' })).toMatchObject({ state: 'ok', uploaded: [], notes: ['这个文件夹的文件剧壳里都有了。'] })
  expect(f.spend.ask).toHaveBeenCalledTimes(1)
  expect(f.client.shellCreate).toHaveBeenCalledTimes(1)
})

it('sends nothing without a yes, and falls back to ordinary approval without DS Bot', async () => {
  const f = await fixture()
  await dramaFolder(f.cwd)
  f.spend.ask.mockResolvedValueOnce({ go: false, reason: '没有得到确认，没有上传。' })
  expect(await f.call({ folder: '成片/雨夜' })).toEqual({ state: 'not-confirmed', reason: '没有得到确认，没有上传。' })
  expect(f.client.shellCreate).not.toHaveBeenCalled()
  expect(f.fetcher).not.toHaveBeenCalled()
  // No yes, no drama, and nothing to remember either.
  expect(await readFile(join(f.cwd, '成片', '雨夜', '.剧壳上传.json'), 'utf8').catch(() => '')).toBe('')
  const bare = await fixture({ noSpend: true })
  await dramaFolder(bare.cwd)
  expect(await bare.call({ folder: '成片/雨夜' })).toMatchObject({ state: 'not-confirmed' })
  expect(bare.client.shellCreate).not.toHaveBeenCalled()
})

it('names the real drama and its 所属组, and a write the gateway allows although can_manage is false for a new drama proceeds', async () => {
  const f = await fixture()
  await dramaFolder(f.cwd)
  // 剧壳 says nothing about the group of the drama it just made and reports can_manage false.
  f.client.shellCreate.mockImplementation(async (requestId, body) => ({ request_id: requestId, created: true,
    drama: drama({ title: body.title, episodes: body.episode_count, can_manage: false, group: null, writable: true }) }))
  f.client.shellDrama.mockResolvedValue(drama({ can_manage: false, group: '王龙组', writable: true }))
  const done = await f.call({ folder: '成片/雨夜' })
  expect(f.client.shellDrama).toHaveBeenCalledWith('88')
  expect(done).toMatchObject({ state: 'ok', drama: { id: '88', title: '雨夜', group: '王龙组' } })
  expect(f.client.shellPresign).toHaveBeenCalled()
  // A drama the gateway does not consider writable is refused before the card, and nothing is sent.
  f.client.shellDrama.mockResolvedValue(drama({ id: 74, title: '晴天', group: '别组', can_manage: false, writable: false }))
  const refused = await f.call({ folder: '成片/雨夜', drama_id: '74', title: '晴天' })
  expect(refused).toMatchObject({ state: 'error', code: 'forbidden' })
  expect((refused.guidance as string)).toContain('所属组是 别组')
  expect(f.client.shellPresign).toHaveBeenCalledTimes(3)
})

it('an existing drama is named as 剧壳 holds it, with the group, the episodes and every file and its episode', async () => {
  const f = await fixture()
  await dramaFolder(f.cwd)
  f.client.shellDrama.mockResolvedValue(drama({ id: 2014, title: '雨夜', episodes: 60, group: '刘家发组', can_manage: true, writable: true }))
  f.client.shellFiles.mockResolvedValue([file(5, '雨夜剧本.docx', { resource_type: 'script', episode: null, md5: md5('script') })])
  await f.call({ folder: '成片/雨夜', drama_id: '2014', title: '晴天', dry_run: true })
  const done = await f.call({ folder: '成片/雨夜', drama_id: '2014', title: '晴天' })
  const reason = (f.spend.ask.mock.calls[0]?.[0] as { reason: string }).reason
  expect(reason.split('\n')[0]).toBe('上传到剧壳：第 2014 号剧《雨夜》，传 3 个文件，共 5.0 MB')
  expect(reason).toContain('第 2014 号《雨夜》，所属组：刘家发组，60 集；剧壳里已有 1 个文件。')
  expect(reason).toContain('剧名以剧壳里的为准')
  expect(reason).toContain('剧壳里已有、不再传：1 个（雨夜剧本.docx）')
  expect(done).toMatchObject({ state: 'ok', drama: { id: '2014', title: '雨夜', group: '刘家发组' }, alreadyInShell: 1 })
  expect(f.client.shellCreate).not.toHaveBeenCalled()
  // Two finals and a poster, but not the script 剧壳 already holds with the same md5.
  expect((done.uploaded as Array<{ name: string }>).map(item => item.name)).toEqual(['第1集.mp4', '02.mp4', join('海报', '主角-林夏.png')])
})

it('sends a changed file whose size did not change, and binds a new drama id instead of the old record', async () => {
  const f = await fixture()
  const folder = await dramaFolder(f.cwd)
  await f.call({ folder: '成片/雨夜', drama_id: '88' })
  // One Chinese character for another keeps the byte count; the md5 dose not, so 剧壳 gets the new subtitle.
  await writeFile(join(folder, '第1集.srt'), '1\n00:00:01,000 --> 00:00:02,000\n他的\n')
  const first = await f.call({ folder: '成片/雨夜', drama_id: '88' })
  expect(first).toMatchObject({ state: 'ok' })
  await writeFile(join(folder, '第1集.srt'), '1\n00:00:01,000 --> 00:00:02,000\n他地\n')
  const again = await f.call({ folder: '成片/雨夜', drama_id: '88' })
  expect((again.uploaded as Array<{ name: string }>).map(item => item.name)).toEqual(['第1集.srt'])
  // The record of a drama 剧壳 already holds is rebound to it, and its files belong to that drama.
  const record = await f.record('成片/雨夜')
  expect(record.dramaId).toBe('88')
  expect(Object.values(record.files).every(entry => entry.dramaId === '88')).toBe(true)
  // A drama 剧壳 holds nothing in yet: measured against the record, every file counts as sent.
  f.client.shellFiles.mockResolvedValue(Object.values((await f.record('成片/雨夜')).files).map((entry, index) => file(index + 1, index === 0 ? '第1集.mp4' : 'x', { md5: entry.md5 })))
  const asked = f.spend.ask.mock.calls.length
  const other = await f.call({ folder: '成片/雨夜', drama_id: '99' })
  expect(other).toMatchObject({ state: 'ok', drama: { id: '99' } })
  expect((f.spend.ask.mock.calls[asked]?.[0] as { reason: string }).reason).toContain('这个文件夹之前传到第 88 号剧，这次改传到第 99 号。')
  expect((await f.record('成片/雨夜')).dramaId).toBe('99')
})

it('a file 剧壳 already holds by name and md5 in that drama is not sent again', async () => {
  const f = await fixture()
  await dramaFolder(f.cwd)
  f.client.shellDrama.mockResolvedValue(drama({ id: 2014, writable: true }))
  f.client.shellFiles.mockResolvedValue([file(5, '第1集.mp4', { episode: 1, md5: md5('video-1') })])
  const done = await f.call({ folder: '成片/雨夜', drama_id: '2014' })
  expect(done).toMatchObject({ alreadyInShell: 1 })
  expect((done.uploaded as Array<{ name: string }>).map(item => item.name)).not.toContain('第1集.mp4')
  // 剧壳 holds the same name with other bytes: the plan said so, and both stay in 剧壳.
  f.client.shellFiles.mockResolvedValue([file(6, '第1集.mp4', { episode: 1, md5: 'f'.repeat(32) })])
  const other = await f.call({ folder: '成片/雨夜', drama_id: '2014', dry_run: true })
  // A warning is a sentence in the result; the checks read it as text rather than through a matcher typed as any.
  const warnings: readonly string[] = Array.isArray(other.warnings) ? other.warnings : []
  expect(warnings.some(warning => warning.includes('剧壳里的 第1集.mp4 跟这边的内容不一样'))).toBe(true)
})

it('moves the folder\'s record to the drama named even when 剧壳 already holds every file', async () => {
  const f = await fixture()
  await dramaFolder(f.cwd)
  // Sent first into 88, so the record names it.
  await f.call({ folder: '成片/雨夜', drama_id: '88' })
  expect((await f.record('成片/雨夜')).dramaId).toBe('88')
  // The same files already sit in 99; nothing is sent, but the record must follow the drama the owner named.
  f.shell.length = 0
  f.client.shellDrama.mockResolvedValue(drama({ id: 99, title: '雨夜', group: '王龙组', writable: true }))
  f.client.shellFiles.mockResolvedValue([
    file(1, '第1集.mp4', { md5: md5('video-1') }), file(2, '02.mp4', { md5: md5(Buffer.alloc(5 * MIB + 10, 1)) }),
    file(3, '雨夜剧本.docx', { resource_type: 'script', md5: md5('script') }), file(4, '主角-林夏.png', { resource_type: 'lead', md5: md5('lead') })])
  const done = await f.call({ folder: '成片/雨夜', drama_id: '99' })
  expect(done).toMatchObject({ state: 'ok', drama: { id: '99' }, uploaded: [], alreadyInShell: 4,
    notes: ['这个文件夹的文件剧壳里都有了。'] })
  const record = await f.record('成片/雨夜')
  expect(record.dramaId).toBe('99')
  // And the next call without drama_id stays on 99 instead of falling back to 88.
  f.client.shellDrama.mockResolvedValue(drama({ id: 99, title: '雨夜', group: '王龙组', writable: true }))
  expect(await f.call({ folder: '成片/雨夜' })).toMatchObject({ state: 'ok', drama: { id: '99' } })
  expect(f.client.shellDrama).toHaveBeenLastCalledWith('99')
})

it('a dry run against a drama that already holds every file leaves the record where it was, and says where it would move', async () => {
  const f = await fixture()
  await dramaFolder(f.cwd)
  await f.call({ folder: '成片/雨夜', drama_id: '88' })
  const before = await readFile(join(f.cwd, '成片', '雨夜', '.剧壳上传.json'), 'utf8')
  f.client.shellDrama.mockResolvedValue(drama({ id: 99, title: '雨夜', group: '王龙组', writable: true }))
  f.client.shellFiles.mockResolvedValue([
    file(1, '第1集.mp4', { md5: md5('video-1') }), file(2, '02.mp4', { md5: md5(Buffer.alloc(5 * MIB + 10, 1)) }),
    file(3, '雨夜剧本.docx', { resource_type: 'script', md5: md5('script') }), file(4, '主角-林夏.png', { resource_type: 'lead', md5: md5('lead') })])
  const plan = await f.call({ folder: '成片/雨夜', drama_id: '99', dry_run: true })
  expect(plan).toMatchObject({ state: 'plan', drama: { id: '99' }, send: [], alreadyInShell: 4 })
  expect(plan.notes).toEqual(['这个文件夹的文件剧壳里都有了，没有要传的。', '去掉 dry_run 再调一次，上传记录会改指第 99 号剧，不弹卡片，也不传文件。'])
  // Byte for byte: a dry run writes nothing, so the folder's next call still goes to 88.
  expect(await readFile(join(f.cwd, '成片', '雨夜', '.剧壳上传.json'), 'utf8')).toBe(before)
  // Against the drama the record already names there is nothing to move, and the plan says only that.
  f.client.shellDrama.mockResolvedValue(drama({ writable: true }))
  f.client.shellFiles.mockResolvedValue([...f.shell])
  expect(await f.call({ folder: '成片/雨夜', dry_run: true })).toMatchObject({ state: 'plan', drama: { id: '88' }, send: [],
    notes: ['这个文件夹的文件剧壳里都有了，没有要传的。'] })
  expect(await readFile(join(f.cwd, '成片', '雨夜', '.剧壳上传.json'), 'utf8')).toBe(before)
  expect(f.spend.ask).toHaveBeenCalledTimes(1)
})

it('registers only what was read while the owner decided: a file changed in between is not registered as the new one', async () => {
  const f = await fixture()
  const folder = await dramaFolder(f.cwd)
  // The file grows while the card waits. The bytes read for the upload are the old ones, so the registration must not claim
  // the new file's name and md5 for them.
  f.spend.ask.mockImplementationOnce(async () => {
    await writeFile(join(folder, '雨夜剧本.docx'), 'script-and-a-few-more-pages')
    return { go: true }
  })
  const done = await f.call({ folder: '成片/雨夜' })
  expect(done).toMatchObject({ state: 'partial', failed: [{ name: '雨夜剧本.docx' }] })
  expect((done.failed as Array<{ reason: string }>)[0]?.reason).toContain('文件在上传途中被改过')
  expect(f.client.shellRegister.mock.calls.every(([, body]) => body.file_name !== '雨夜剧本.docx')).toBe(true)
  // The record does not claim it either, so a later call sends the new content.
  expect(Object.keys((await f.record('成片/雨夜')).files)).not.toContain('雨夜剧本.docx')
  expect((await f.call({ folder: '成片/雨夜' })).uploaded).toEqual([expect.objectContaining({ name: '雨夜剧本.docx' })])
})

it('a file rewritten to other bytes of the same size while the card waits is not registered under the md5 the card showed', async () => {
  const f = await fixture()
  const folder = await dramaFolder(f.cwd)
  // 剧壳 lists the subtitle with this content, so the plan hashes it before the card; then it is rewritten, same length.
  const before = '1\n00:00:01,000 --> 00:00:02,000\n他的\n', after = '1\n00:00:01,000 --> 00:00:02,000\n他地\n'
  expect(Buffer.byteLength(before)).toBe(Buffer.byteLength(after))
  await writeFile(join(folder, '第1集.srt'), before)
  f.client.shellDrama.mockResolvedValue(drama({ writable: true }))
  f.client.shellFiles.mockResolvedValue([file(7, '第1集.srt', { resource_type: 'subtitle', md5: md5('an older subtitle') })])
  f.spend.ask.mockImplementationOnce(async () => {
    await writeFile(join(folder, '第1集.srt'), after)
    return { go: true }
  })
  const done = await f.call({ folder: '成片/雨夜', drama_id: '88' })
  expect(done).toMatchObject({ state: 'partial', failed: [{ name: '第1集.srt' }] })
  expect(f.client.shellRegister.mock.calls.map(([, body]) => body.file_name)).not.toContain('第1集.srt')
  expect(Object.keys((await f.record('成片/雨夜')).files)).not.toContain('第1集.srt')
})

it('writes into a drama it created even though 剧壳 reports can_manage false and no group for it', async () => {
  const f = await fixture()
  await dramaFolder(f.cwd)
  // 剧壳's own answer for a drama just created: no group, no can_manage.
  f.client.shellCreate.mockImplementation(async (requestId, body) => ({ request_id: requestId, created: true,
    drama: drama({ title: body.title, episodes: body.episode_count, can_manage: false, group: null }) }))
  f.client.shellDrama.mockRejectedValue(new MuseConnectorError('unavailable'))
  const done = await f.call({ folder: '成片/雨夜' })
  // The gateway said writable, so can_manage false does not stop the upload: every file is sent.
  expect(done).toMatchObject({ state: 'ok', drama: { id: '88', title: '雨夜' } })
  expect((done.uploaded as Array<{ name: string }>).map(item => item.name)).toEqual(['第1集.mp4', '02.mp4', '雨夜剧本.docx', join('海报', '主角-林夏.png')])
  expect(f.client.shellPresign).toHaveBeenCalled()
  expect(f.spend.ask).toHaveBeenCalledTimes(1)
})

it('an existing drama the gateway reports writable takes files although 剧壳 says can_manage false, and one it does not is refused', async () => {
  const f = await fixture()
  await dramaFolder(f.cwd)
  // A drama this person created through the gateway: 剧壳 still answers can_manage false for it.
  f.client.shellDrama.mockResolvedValue(drama({ id: 2014, can_manage: false, writable: true }))
  const done = await f.call({ folder: '成片/雨夜', drama_id: '2014' })
  expect(done).toMatchObject({ state: 'ok', drama: { id: '2014' } })
  expect((done.uploaded as Array<{ name: string }>).map(item => item.name)).toEqual(['第1集.mp4', '02.mp4', '雨夜剧本.docx', join('海报', '主角-林夏.png')])
  // The same 剧壳 answer without the gateway's word is a drama of another group: refused before the card.
  f.client.shellDrama.mockResolvedValue(drama({ id: 2015, title: '晴天', can_manage: false, group: '别组' }))
  expect(await f.call({ folder: '成片/雨夜', drama_id: '2015' })).toMatchObject({ state: 'error', code: 'forbidden' })
  expect(f.spend.ask).toHaveBeenCalledTimes(1)
})

it('a create whose outcome is unknown stops without creating again until the person names the drama or asks for a new one', async () => {
  const f = await fixture()
  await dramaFolder(f.cwd)
  f.client.shellCreate.mockRejectedValueOnce(new MuseConnectorError('timeout'))
  // The gateway cannot say what became of the request; its answer to the pre-create probe is the first one.
  f.client.shellCreateStatus.mockResolvedValueOnce({ request_id: '', state: 'none', drama_id: null }).mockRejectedValue(new MuseConnectorError('unavailable'))
  const first = await f.call({ folder: '成片/雨夜' })
  expect(first).toMatchObject({ state: 'error', code: 'create-uncertain' })
  const record = await f.record('成片/雨夜')
  expect(record.create).not.toBeNull()
  expect(record.dramaId).toBeNull()
  const requestId = record.create?.requestId
  f.client.shellCreateStatus.mockImplementation(async request => ({ request_id: request, state: 'uncertain', drama_id: null }))
  f.client.shellSearch.mockImplementation(async keyword => ({ items: [{ id: 88, name: keyword, episodes: 2, status: null, market: null, summary: null, group: '王龙组' }], page: 1, has_more: false }))
  const stopped = await f.call({ folder: '成片/雨夜' })
  expect(stopped).toMatchObject({ state: 'error', code: 'create-uncertain', candidates: [{ id: '88', title: '雨夜', group: '王龙组' }] })
  expect(stopped.guidance).toContain('第 88 号（所属组：王龙组）')
  expect(f.client.shellCreate).toHaveBeenCalledTimes(1)
  expect(f.spend.ask).toHaveBeenCalledTimes(1)
  // 剧壳 does hold the drama: the person names it and the run continues into it.
  f.client.shellDrama.mockResolvedValue(drama({ id: 88, title: '雨夜', group: '王龙组', writable: true }))
  const named = await f.call({ folder: '成片/雨夜', drama_id: '88' })
  expect(named).toMatchObject({ state: 'ok', drama: { id: '88' } })
  expect(f.client.shellCreate).toHaveBeenCalledTimes(1)
  expect((await f.record('成片/雨夜')).create).toBeNull()
  expect(requestId).toMatch(REQUEST)
})

it('a create the gateway answers ends the doubt, and a run that stopped before creating does not', async () => {
  const f = await fixture()
  await dramaFolder(f.cwd)
  // 剧壳's answer was lost, but the gateway recorded the drama.
  f.client.shellCreate.mockRejectedValueOnce(new MuseConnectorError('unavailable'))
  f.client.shellCreateStatus.mockImplementation(async request => ({ request_id: request, state: 'created', drama_id: '88' }))
  const done = await f.call({ folder: '成片/雨夜' })
  expect(done).toMatchObject({ state: 'ok', drama: { id: '88' } })
  expect(f.client.shellCreate).toHaveBeenCalledTimes(1)
  // A create stopped before it left the gateway: the next call creates normally.
  const g = await fixture()
  await dramaFolder(g.cwd)
  g.client.shellCreateStatus.mockImplementationOnce(async request => ({ request_id: request, state: 'none', drama_id: null }))
  g.client.shellCreate.mockRejectedValueOnce(new MuseConnectorError('rate-limited'))
  g.client.shellCreateStatus.mockImplementation(async request => ({ request_id: request, state: 'none', drama_id: null }))
  await g.call({ folder: '成片/雨夜' })
  expect((await g.record('成片/雨夜')).create).toBeNull()
  expect(await g.call({ folder: '成片/雨夜' })).toMatchObject({ state: 'ok' })
  expect(g.client.shellCreate).toHaveBeenCalledTimes(2)
})

it('creates nothing if the operating system refuses a folder write', async () => {
  const readOnly = await fixture()
  const folder = await realpath(await dramaFolder(readOnly.cwd))
  const originalWrite = fs.writeFile
  const write = vi.spyOn(fs, 'writeFile').mockImplementation(async (...args) => {
    const [path] = args
    if (typeof path === 'string' && dirname(path) === folder && path.endsWith('.probe')) {
      throw Object.assign(new Error('Folder write refused'), { code: 'EACCES' })
    }
    await originalWrite(...args)
  })
  onTestFinished(() => { write.mockRestore() })

  const refused = await readOnly.call({ folder: '成片/雨夜' })
  expect(refused).toMatchObject({ state: 'error', code: 'folder-read-only' })
  const planning = await readOnly.call({ folder: '成片/雨夜', dry_run: true })
  expect(planning.state).toBe('plan')
  expect(JSON.stringify(planning.warnings)).toContain('文件夹不能写')
  expect(readOnly.client.shellCreate).not.toHaveBeenCalled()
  expect(readOnly.spend.ask).not.toHaveBeenCalled()
})

it('creates nothing when the gateway cannot settle a create request', async () => {
  const old = await fixture()
  await dramaFolder(old.cwd)
  old.client.shellCreateStatus.mockRejectedValue(new MuseConnectorError('not-found'))
  expect(await old.call({ folder: '成片/雨夜' })).toMatchObject({ state: 'error', code: 'gateway-outdated' })
  expect(old.client.shellCreate).not.toHaveBeenCalled()
})

it('stops at an expired connection and resumes later into the same drama, skipping what 剧壳 already holds', async () => {
  const f = await fixture()
  await dramaFolder(f.cwd)
  f.client.shellInstant.mockResolvedValueOnce({ hit: false, file: null }).mockRejectedValueOnce(new MuseConnectorError('expired'))
  const stopped = await f.call({ folder: '成片/雨夜' })
  expect(stopped).toMatchObject({ state: 'error', code: 'expired', drama: { id: '88' }, uploaded: [{ name: '第1集.mp4' }] })
  expect(stopped.guidance).toContain('重新连接')
  f.client.shellFiles.mockResolvedValue([file(1, '第1集.mp4', { md5: md5('video-1') }), file(5, '雨夜剧本.docx', { resource_type: 'script', md5: md5('script') })])
  const resumed = await f.call({ folder: '成片/雨夜' })
  expect(f.client.shellCreate).toHaveBeenCalledTimes(1)
  expect(f.client.shellDrama).toHaveBeenCalledWith('88')
  expect((f.spend.ask.mock.calls[1]?.[0] as { reason: string }).reason).toContain('第 88 号剧《雨夜》')
  expect(resumed).toMatchObject({ state: 'ok', drama: { id: '88' }, alreadyInShell: 2 })
  expect((resumed.uploaded as Array<{ name: string }>).map(item => item.name)).toEqual(['02.mp4', join('海报', '主角-林夏.png')])
})

it('reports a write that got no answer as uncertain, and a file it registers afterwards is not sent twice', async () => {
  const f = await fixture()
  await dramaFolder(f.cwd)
  f.client.shellRegister.mockRejectedValueOnce(new MuseConnectorError('timeout'))
  const done = await f.call({ folder: '成片/雨夜' })
  expect(done).toMatchObject({ state: 'partial', uncertain: [{ name: '第1集.mp4' }], failed: [] })
  expect(done.notes).toEqual(expect.arrayContaining([expect.stringContaining('没收到剧壳的回答')]))
  // 剧壳 does hold the file whose answer was lost, and registered the others too, so nothing is sent again.
  f.client.shellFiles.mockResolvedValue([file(1, '第1集.mp4', { md5: md5('video-1') }), file(2, '02.mp4', { md5: md5(Buffer.alloc(5 * MIB + 10, 1)) }),
    file(3, '雨夜剧本.docx', { resource_type: 'script', md5: md5('script') }), file(4, '主角-林夏.png', { resource_type: 'lead', md5: md5('lead') })])
  const again = await f.call({ folder: '成片/雨夜' })
  expect(again).toMatchObject({ state: 'ok', uploaded: [], alreadyInShell: 4 })
})

it('waits out the rate limit, aborts a failed multipart upload once, and refuses a folder outside the workspace', async () => {
  const f = await fixture()
  await dramaFolder(f.cwd)
  f.client.shellMe.mockRejectedValueOnce(new MuseConnectorError('rate-limited'))
  f.fetcher.mockImplementation(async input => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url).includes('/part/2')
    ? new Response(null, { status: 403 }) : new Response(null, { status: 200, headers: { etag: '"e"' } }))
  const partial = await f.call({ folder: '成片/雨夜' })
  expect(f.sleep).toHaveBeenCalledWith(60_000, expect.anything())
  expect(partial).toMatchObject({ state: 'partial', failed: [{ name: '02.mp4' }] })
  expect(f.client.shellMultipartAbort).toHaveBeenCalledExactlyOnceWith('88', { object_key: 'k/02.mp4', upload_id: 'u1' })
  // A complete refused before 剧壳 completed drops the parts; one that got no answer leaves them.
  f.client.shellMultipartComplete.mockRejectedValueOnce(new MuseConnectorError('invalid-input'))
  f.fetcher.mockImplementation(async () => new Response(null, { status: 200, headers: { etag: '"e"' } }))
  const refused = await f.call({ folder: '成片/雨夜' })
  expect(refused).toMatchObject({ state: 'partial', failed: [{ name: '02.mp4' }] })
  expect(f.client.shellMultipartAbort).toHaveBeenCalledTimes(2)
  for (const folder of ['..', '.', '/etc', '不存在']) expect(await f.call({ folder }), folder).toMatchObject({ state: 'error', code: 'invalid-input' })
})

it('a large file that shrinks or grows while its parts go out is aborted, not completed', async () => {
  // One part at a time, so the file changes between two known reads.
  const f = await fixture({ partConcurrency: 1 })
  const folder = await dramaFolder(f.cwd)
  const big = join(folder, '02.mp4')
  const putTo = (input: Parameters<typeof fetch>[0]) => typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  // Cut short while the first part is on its way: the second part reads fewer bytes than the plan counted.
  f.fetcher.mockImplementation(async (input) => {
    if (putTo(input).endsWith('/part/1')) await writeFile(big, Buffer.alloc(5 * MIB + 4, 1))
    return new Response(null, { status: 200, headers: { etag: '"e"' } })
  })
  const shrunk = await f.call({ folder: '成片/雨夜', drama_id: '88' })
  expect(shrunk).toMatchObject({ state: 'partial', failed: [{ name: '02.mp4' }] })
  expect((shrunk.failed as Array<{ reason: string }>)[0]?.reason).toContain('文件在上传途中被改过')
  expect(f.client.shellMultipartComplete).not.toHaveBeenCalled()
  expect(f.client.shellMultipartAbort).toHaveBeenCalledTimes(1)
  // Grown while the last part is on its way: every read was full, but the file is no longer the one that was hashed.
  await writeFile(big, Buffer.alloc(5 * MIB + 10, 1))
  f.fetcher.mockImplementation(async (input) => {
    if (putTo(input).endsWith('/part/2')) await writeFile(big, 'and more', { flag: 'a' })
    return new Response(null, { status: 200, headers: { etag: '"e"' } })
  })
  const grown = await f.call({ folder: '成片/雨夜', drama_id: '88' })
  expect(grown).toMatchObject({ state: 'partial', failed: [{ name: '02.mp4' }] })
  expect((grown.failed as Array<{ reason: string }>)[0]?.reason).toContain('文件在上传途中被改过')
  expect(f.client.shellMultipartComplete).not.toHaveBeenCalled()
  expect(f.client.shellMultipartAbort).toHaveBeenCalledTimes(2)
  expect(Object.keys((await f.record('成片/雨夜')).files)).not.toContain('02.mp4')
})

it('a record it cannot read, a folder already uploading, and both a drama id and new_drama stop the call', async () => {
  const f = await fixture()
  const folder = await dramaFolder(f.cwd)
  await writeFile(join(folder, '.剧壳上传.json'), '{ not json')
  expect(await f.call({ folder: '成片/雨夜' })).toMatchObject({ state: 'error', code: 'record-unreadable' })
  expect(f.client.shellCreate).not.toHaveBeenCalled()
  const named = await f.call({ folder: '成片/雨夜', drama_id: '88' })
  expect(named).toMatchObject({ state: 'ok' })
  expect(f.spend.ask).toHaveBeenCalledTimes(1)
  f.spend.ask.mockImplementationOnce(async () => ({ go: false, reason: '没有得到确认，没有上传。' }))
  expect(await f.call({ folder: '成片/雨夜', new_drama: true })).toMatchObject({ state: 'not-confirmed' })
  expect((f.spend.ask.mock.calls.at(-1)?.[0] as { reason: string }).reason).toContain('这个文件夹之前传到第 88 号剧，这次另建一部。')
  expect(f.client.shellCreate).not.toHaveBeenCalled()
  expect(await f.call({ folder: '成片/雨夜', drama_id: '88', new_drama: true })).toMatchObject({ state: 'error', code: 'invalid-input' })
})

it('does not create when an upload is active or the journal changes before confirmation', async () => {
  const f = await fixture()
  const folder = await dramaFolder(f.cwd)
  const started = Promise.withResolvers<undefined>()
  const answer = Promise.withResolvers<{ go: true }>()
  f.spend.ask.mockImplementationOnce(async () => { started.resolve(undefined); return await answer.promise })
  const pending = f.call({ folder: '成片/雨夜' })
  try {
    await started.promise
    expect(await f.call({ folder: '成片/雨夜' })).toMatchObject({ code: 'busy' })
    await writeFile(join(folder, '.剧壳上传.json'), JSON.stringify({ version: 2, dramaId: '88', create: null, files: {} }))
  } finally { answer.resolve({ go: true }) }
  expect(await pending).toMatchObject({ code: 'busy' })
  expect(f.client.shellCreate).not.toHaveBeenCalled()
  expect(f.spend.ask).toHaveBeenCalledTimes(1)
})

it('recovers a completed drama creation after the journal write fails', async () => {
  const f = await fixture()
  const folder = join(f.cwd, '样片')
  await mkdir(folder)
  await writeFile(join(folder, '第1集.mp4'), 'fixture clip')
  const rename = vi.spyOn(fs, 'rename')
  onTestFinished(() => { rename.mockRestore() })
  f.client.shellCreate.mockImplementationOnce(async (requestId) => {
    rename.mockRejectedValueOnce(new Error('Fixture could not replace the journal'))
    return { request_id: requestId, created: true, drama: drama() }
  })
  const first = await f.call({ folder: '样片' })
  expect(first).toMatchObject({ state: 'error', code: 'record-not-written', drama: { id: '88' } })
  expect(f.fetcher).not.toHaveBeenCalled()
  const request = (await f.record('样片')).create
  if (request === null) throw new Error('Expected the prior creation request')
  f.client.shellCreateStatus.mockResolvedValueOnce({ request_id: request.requestId, state: 'created', drama_id: '88' })
  expect(await f.call({ folder: '样片' })).toMatchObject({ state: 'ok', drama: { id: '88' } })
  expect(f.client.shellCreate).toHaveBeenCalledTimes(1)
  expect(f.client.shellRegister).toHaveBeenCalledTimes(1)
})

it.each(['none', 'uncertain', 'created'] as const)('checks a lost creation reply against the gateway state (%s)', async (state) => {
  const f = await fixture()
  const folder = join(f.cwd, '样片')
  await mkdir(folder)
  await writeFile(join(folder, '第1集.mp4'), 'fixture clip')
  let queries = 0
  f.client.shellCreateStatus.mockImplementation(async (requestId) => {
    const reported = queries++ === 0 ? 'none' : state
    return { request_id: requestId, state: reported, drama_id: reported === 'created' ? '88' : null }
  })
  f.client.shellCreate.mockRejectedValueOnce(new Error('Fixture lost the creation reply'))
  const result = await f.call({ folder: '样片' })
  if (state === 'none') expect(result).toMatchObject({ code: 'upstream-failed' })
  if (state === 'uncertain') expect(result).toMatchObject({ code: 'create-uncertain' })
  if (state === 'created') expect(result).toMatchObject({ state: 'ok', drama: { id: '88' } })
  expect(f.client.shellCreate).toHaveBeenCalledTimes(1)
  expect(f.client.shellRegister).toHaveBeenCalledTimes(state === 'created' ? 1 : 0)
  expect((await f.record('样片')).create === null).toBe(state !== 'uncertain')
})

it('keeps the creation request until the drama confirmed by the gateway can be read', async () => {
  const f = await fixture()
  const folder = join(f.cwd, '样片')
  await mkdir(folder)
  await writeFile(join(folder, '第1集.mp4'), 'fixture clip')
  f.client.shellCreate.mockRejectedValueOnce(new Error('Fixture lost the creation reply'))
  f.client.shellCreateStatus.mockImplementation(async requestId => ({ request_id: requestId, state: 'created', drama_id: '88' }))
  f.client.shellDrama.mockRejectedValueOnce(new MuseConnectorError('unavailable'))
  expect(await f.call({ folder: '样片' })).toMatchObject({ state: 'error', code: 'create-uncertain' })
  expect((await f.record('样片')).create).not.toBeNull()
  expect(f.client.shellRegister).not.toHaveBeenCalled()
  expect(await f.call({ folder: '样片' })).toMatchObject({ state: 'ok', drama: { id: '88' } })
  expect(f.client.shellCreate).toHaveBeenCalledTimes(1)
})

it('clears a create request refused before it reaches the connector so it can be retried', async () => {
  const f = await fixture()
  const folder = join(f.cwd, '样片')
  await mkdir(folder)
  await writeFile(join(folder, '第1集.mp4'), 'fixture clip')
  f.client.shellCreate
    .mockRejectedValueOnce(new MuseConnectorError('invalid-input', '这个剧名已经存在'))
    .mockRejectedValueOnce(new MuseConnectorError('invalid-input'))
  expect(await f.call({ folder: '样片' })).toMatchObject({ code: 'invalid-input', guidance: '这个剧名已经存在' })
  expect((await f.record('样片')).create).toBeNull()
  expect(await f.call({ folder: '样片' })).toMatchObject({ code: 'invalid-input', guidance: '没有建成剧，稍后再试。' })
  expect((await f.record('样片')).create).toBeNull()
  expect(f.client.shellRegister).not.toHaveBeenCalled()
  expect(await f.call({ folder: '样片' })).toMatchObject({ state: 'ok' })
  expect(f.client.shellCreate).toHaveBeenCalledTimes(3)
})

it('uses the connector file list to recover after a registration could not be recorded locally', async () => {
  const f = await fixture()
  const folder = join(f.cwd, '样片')
  await mkdir(folder)
  await writeFile(join(folder, '第1集.mp4'), 'fixture clip')
  const rename = vi.spyOn(fs, 'rename')
  onTestFinished(() => { rename.mockRestore() })
  const register = f.client.shellRegister.getMockImplementation()
  if (register === undefined) throw new Error('Expected a registration fixture')
  f.client.shellRegister.mockImplementationOnce(async (...args) => {
    const item = await register(...args)
    rename.mockRejectedValueOnce(new Error('Fixture could not replace the journal'))
    return item
  })
  const args = { folder: '样片', drama_id: '88' }
  expect(await f.call(args)).toMatchObject({
    state: 'error', code: 'record-not-written', uploaded: [{ name: '第1集.mp4' }],
  })
  expect(await f.call(args)).toMatchObject({ state: 'ok', alreadyInShell: 1, uploaded: [] })
  expect(f.client.shellRegister).toHaveBeenCalledTimes(1)
  expect(f.fetcher).toHaveBeenCalledTimes(1)
})

it('only considers real files up to two directory levels below the selected folder', async () => {
  const f = await fixture()
  const folder = join(f.cwd, '样片')
  const nested = join(folder, '第一层', '第二层')
  const hidden = join(nested, '第三层')
  const outside = join(f.cwd, '工作区的其他文件')
  await mkdir(hidden, { recursive: true })
  await mkdir(outside)
  await writeFile(join(nested, '第1集.mp4'), 'upload this clip')
  await writeFile(join(hidden, '第2集.mp4'), 'too deep')
  await writeFile(join(outside, '第3集.mp4'), 'outside selection')
  await symlink(outside, join(folder, '链接'), 'junction')
  const plan = await f.call({ folder: '样片', dry_run: true })
  expect(plan).toMatchObject({ state: 'plan', send: [{ name: join('第一层', '第二层', '第1集.mp4') }] })
  expect(f.client.shellCreate).not.toHaveBeenCalled()
})

it('refuses to send when a directory exceeds the upload file limit', { timeout: 60_000 }, async () => {
  const f = await fixture()
  const folder = join(f.cwd, '样片')
  await mkdir(folder)
  const fileCount = 2_001, setupConcurrency = 40
  for (let start = 0; start < fileCount; start += setupConcurrency) {
    const count = Math.min(setupConcurrency, fileCount - start)
    await Promise.all(Array.from({ length: count }, (_, offset) => writeFile(join(folder, `extra-${start + offset}.bak`), '')))
  }
  const refused = await f.call({ folder: '样片' })
  expect(refused).toMatchObject({ state: 'error', code: 'invalid-input', guidance: '文件夹里超过 2000 个文件' })
  expect(f.client.shellMe).not.toHaveBeenCalled()
  expect(f.spend.ask).not.toHaveBeenCalled()
})

it('treats an old unbound upload record as an empty journal', async () => {
  const f = await fixture()
  const folder = join(f.cwd, '样片')
  const journal = join(folder, '.剧壳上传.json')
  await mkdir(folder)
  await writeFile(join(folder, '第1集.mp4'), 'fixture clip')
  await writeFile(journal, JSON.stringify({ version: 1, dramaId: null, title: '雨夜',
    files: { '第1集.mp4': { md5: md5('fixture clip'), size: 12, fileId: 1 } } }))
  const plan = await f.call({ folder: '样片', dry_run: true })
  expect(plan).toMatchObject({ state: 'plan', drama: { new: true }, send: [{ name: '第1集.mp4' }] })
  expect(f.spend.ask).not.toHaveBeenCalled()
})

it('warns about a prior creation with no answer when the owner explicitly requests another drama', async () => {
  const f = await fixture()
  const folder = join(f.cwd, '样片')
  await mkdir(folder)
  await writeFile(join(folder, '第1集.mp4'), 'fixture clip')
  const requestId = randomUUID()
  await writeFile(join(folder, '.剧壳上传.json'), JSON.stringify({ version: 2, dramaId: '88',
    create: { requestId, title: '雨夜', episodes: 2, dramaType: 'live_comic' }, files: {} }))
  f.client.shellCreateStatus.mockRejectedValueOnce(new MuseConnectorError('not-found'))
  const plan = await f.call({ folder: '样片', new_drama: true, dry_run: true })
  expect(plan).toMatchObject({ state: 'plan', drama: { new: true } })
  expect(JSON.stringify(plan)).toContain('按剧名没有搜到同名的剧')
  expect(f.client.shellSearch).toHaveBeenCalledWith('雨夜', 1)
  expect(f.client.shellCreate).not.toHaveBeenCalled()
})

it('warns about an existing episode and same-name file that has no checksum', async () => {
  const f = await fixture()
  const folder = join(f.cwd, '样片')
  await mkdir(folder)
  await writeFile(join(folder, '第1集.mp4'), 'fixture clip')
  f.client.shellFiles.mockResolvedValueOnce([file(1, '第1集.mp4', { episode: 1 })])
  const plan = await f.call({ folder: '样片', drama_id: '88', dry_run: true })
  expect(plan).toMatchObject({ state: 'plan', warnings: [
    '剧壳里已经有同名的 第1集.mp4，剧壳没给 md5、比不了内容，会再传一份。',
    '第 1 集在剧壳里已经有成片（第1集.mp4），第1集.mp4 会再传一个。',
    '没有第 2 集的成片。',
  ] })
  expect(f.fetcher).not.toHaveBeenCalled()
})

it('an answer 剧壳 refused before acting is a failure, not a doubt', async () => {
  const f = await fixture()
  await dramaFolder(f.cwd)
  f.client.shellCreate.mockRejectedValueOnce(new MuseConnectorError('forbidden', '这部剧不是你所在组的'))
  const refused = await f.call({ folder: '成片/雨夜' })
  expect(refused).toMatchObject({ state: 'error', code: 'forbidden' })
  expect((await f.record('成片/雨夜')).create).toBeNull()
  // Only the pre-create probe asked about the gateway; the refusal left nothing in doubt to look up.
  expect(f.client.shellCreateStatus).toHaveBeenCalledTimes(1)
})

it('spells a skipped file name so it cannot pass for a list item or a reason, and keeps it verbatim in the result', async () => {
  const f = await fixture()
  const folder = await dramaFolder(f.cwd)
  const suffix = '· 第9集.mp4（不是能传的类型）'
  const forged = process.platform === 'win32' ? `伪造 ${suffix}` : `伪造\n${suffix}`
  await writeFile(join(folder, forged), 'x')
  const done = await f.call({ folder: '成片/雨夜' })
  const card = (f.spend.ask.mock.calls[0]?.[0] as { reason: string }).reason
  const escapedSuffix = '\\· 第9集.mp4\\（不是能传的类型\\）'
  const escaped = process.platform === 'win32' ? `伪造 ${escapedSuffix}` : `伪造\\x0a${escapedSuffix}`
  expect(card).toContain(escaped)
  // The forged newline starts no line, and the forged parentheses close nothing early.
  expect(card.split('\n').filter(line => line.startsWith('· 第9集'))).toEqual([])
  // The structured answer carries the name as the folder holds it.
  expect(done.notUploaded).toEqual(expect.arrayContaining([{ name: forged, reason: '不是能传的类型' }]))
  // The note that repeats the first five names escapes them the same way.
  expect((done.notes as string[]).join('\n')).toContain(escaped)
})

it('lists the first 50 skipped files and says how many the list leaves out', async () => {
  const f = await fixture()
  const folder = await dramaFolder(f.cwd)
  for (let index = 0; index < 60; index += 1) await writeFile(join(folder, `杂${index}.psd`), 'x')
  const plan = await f.call({ folder: '成片/雨夜', dry_run: true })
  // Its own refused files plus 笔记.psd from the drama folder: 61 in all, 50 of them listed.
  expect(plan.notUploaded).toHaveLength(50)
  expect(plan.notUploadedNotListed).toBe(11)
  const done = await f.call({ folder: '成片/雨夜' })
  expect(done).toMatchObject({ state: 'ok', notUploadedNotListed: 11 })
  expect(done.notUploaded).toHaveLength(50)
  const note = (done.notes as string[]).find(line => line.startsWith('61 个文件没有传：'))
  expect(note).toMatch(/^61 个文件没有传：.+ 等 61 个。$/u)
  // A folder holding nothing it can send refuses with the same pair, so the count is never lost.
  const only = join(f.cwd, '成片', '只有草稿')
  await mkdir(only, { recursive: true })
  for (let index = 0; index < 55; index += 1) await writeFile(join(only, `草稿${index}.psd`), 'x')
  expect(await f.call({ folder: '成片/只有草稿' })).toMatchObject({ state: 'error', code: 'invalid-input', notUploadedNotListed: 5 })
})

it('reports invalid and unreadable journals without querying 剧壳', async () => {
  const f = await fixture()
  const folder = join(f.cwd, '剧')
  const journal = join(folder, '.剧壳上传.json')
  await mkdir(folder)
  await writeFile(join(folder, '第1集.mp4'), 'clip')
  await writeFile(journal, JSON.stringify({ version: 9 }))
  expect(await f.call({ folder: '剧' })).toMatchObject({ code: 'record-unreadable' })
  await rm(journal)
  await mkdir(journal)
  expect(await f.call({ folder: '剧' })).toMatchObject({ code: 'record-unreadable' })
  expect(f.client.shellMe).not.toHaveBeenCalled()
  await rm(journal, { recursive: true })
  await writeFile(journal, JSON.stringify({ version: 1, dramaId: null, title: null, files: {} }))
  expect(await f.call({ folder: '剧', dry_run: true })).toMatchObject({ state: 'plan', drama: { new: true } })
})

it('runs no remote writes when a journal update fails before the first upload', async () => {
  const f = await fixture()
  await mkdir(join(f.cwd, '剧'))
  await writeFile(join(f.cwd, '剧', '第1集.mp4'), 'clip')
  const rename = vi.spyOn(fs, 'rename').mockRejectedValue(new Error('journal unavailable'))
  try {
    expect(await f.call({ folder: '剧' })).toMatchObject({ code: 'folder-read-only' })
    expect(await f.call({ folder: '剧', drama_id: '88' })).toMatchObject({ code: 'record-not-written' })
    f.shell.push(file(1, '第1集.mp4', { episode: 1, md5: md5('clip') }))
    expect(await f.call({ folder: '剧', drama_id: '88' })).toMatchObject({
      state: 'ok', uploaded: [], notes: expect.arrayContaining([expect.stringContaining('记录还指着别的剧') as string]) as string[],
    })
    expect(f.client.shellCreate).not.toHaveBeenCalled()
    expect(f.client.shellInstant).not.toHaveBeenCalled()
  } finally { rename.mockRestore() }
})

it('surfaces connector and filesystem failures before uploading', async () => {
  const f = await fixture()
  const folder = join(f.cwd, '剧')
  await mkdir(folder)
  await writeFile(join(folder, '第1集.mp4'), 'clip')
  const read = vi.spyOn(fs, 'readdir').mockRejectedValueOnce(new Error('folder unavailable'))
  try {
    expect(await f.call({ folder: '剧' })).toMatchObject({ code: 'unavailable' })
  } finally { read.mockRestore() }
  f.client.shellMe.mockRejectedValueOnce(new MuseConnectorError('not-connected'))
    .mockRejectedValueOnce(new MuseConnectorError('invalid-input', '请求无效'))
    .mockRejectedValueOnce(new MuseConnectorError('invalid-input'))
  expect(await f.call({ folder: '剧' })).toMatchObject({ code: 'not-connected' })
  expect(await f.call({ folder: '剧' })).toMatchObject({ code: 'invalid-input', guidance: '请求无效' })
  expect(await f.call({ folder: '剧' })).toMatchObject({ code: 'invalid-input', guidance: '没有完成，稍后再试。' })
  expect(f.client.shellCreate).not.toHaveBeenCalled()
})

it('keeps the recorded target clear when an explicitly named drama is forbidden', async () => {
  const f = await fixture()
  const folder = join(f.cwd, '剧')
  await mkdir(folder)
  await writeFile(join(folder, '第1集.mp4'), 'clip')
  f.client.shellDrama.mockResolvedValue(drama({ can_manage: false }))
  expect(String((await f.call({ folder: '剧', drama_id: '88' })).guidance)).toContain('不填 drama_id 会新建一部')
  await writeFile(join(folder, '.剧壳上传.json'), JSON.stringify({ version: 2, dramaId: '88', create: null, files: {} }))
  const same = await f.call({ folder: '剧', drama_id: '88' })
  expect(String(same.guidance)).not.toContain('不填 drama_id')
  const other = await f.call({ folder: '剧', drama_id: '99' })
  expect(String(other.guidance)).toContain('接着传到上传记录里的第 88 号剧')
  expect(f.client.shellFiles).not.toHaveBeenCalled()
})

it('warns about an existing episode and keeps a long list of held files concise on the confirmation card', async () => {
  const f = await fixture()
  const folder = join(f.cwd, '剧')
  await mkdir(folder)
  for (let index = 1; index <= 11; index += 1) {
    const name = `海报${index}.png`
    await writeFile(join(folder, name), 'poster')
    f.shell.push(file(index, name, { resource_type: 'poster', md5: md5('poster') }))
  }
  await writeFile(join(folder, '第1集.mp4'), 'new clip')
  f.shell.push(file(12, '第1集.mp4', { episode: 1 }))
  f.spend.ask.mockResolvedValue({ go: false, reason: '等待确认' })
  expect(await f.call({ folder: '剧', drama_id: '88' })).toMatchObject({ state: 'not-confirmed' })
  const shown = f.spend.ask.mock.calls[0]?.[0] as { reason: string }
  expect(shown.reason).toMatch(/不再传：11 个（[^\n]+ 等）/u)
  expect(shown.reason).toContain('剧壳没给 md5')
  expect(shown.reason).toContain('第 1 集在剧壳里已经有成片')
})

it('shows the unsigned account name fallback and reports create refusals known to be safe to retry', async () => {
  const f = await fixture()
  await mkdir(join(f.cwd, '剧'))
  await writeFile(join(f.cwd, '剧', '第1集.mp4'), 'clip')
  f.client.shellMe.mockResolvedValue({ name: null })
  f.client.shellCreateStatus.mockRejectedValueOnce(new MuseConnectorError('unavailable', '状态查询失败'))
  expect(await f.call({ folder: '剧' })).toMatchObject({ code: 'unavailable', guidance: '状态查询失败' })
  f.client.shellCreate.mockRejectedValueOnce(new MuseConnectorError('invalid-input', '剧名无效'))
    .mockRejectedValueOnce(new MuseConnectorError('invalid-input'))
  expect(await f.call({ folder: '剧' })).toMatchObject({ code: 'invalid-input', guidance: '剧名无效' })
  expect(await f.call({ folder: '剧' })).toMatchObject({ code: 'invalid-input', guidance: '没有建成剧，稍后再试。' })
  expect((f.spend.ask.mock.calls[0]?.[0] as { reason: string }).reason).toContain('「你的账号」')
  expect((await f.record('剧')).create).toBeNull()
})

it('records an instant hit without an ID and keeps a connector explanation for an uncertain upload', async () => {
  const f = await fixture()
  const folder = join(f.cwd, '剧')
  await mkdir(folder)
  await writeFile(join(folder, '第1集.mp4'), 'one')
  await writeFile(join(folder, '第2集.mp4'), 'two')
  f.client.shellInstant.mockResolvedValueOnce({ hit: true, file: null })
    .mockRejectedValueOnce(new MuseConnectorError('unavailable', '网关没有回执'))
  expect(await f.call({ folder: '剧' })).toMatchObject({
    state: 'partial', uploaded: [{ name: '第1集.mp4', instant: true }],
    uncertain: [{ name: '第2集.mp4', reason: '网关没有回执' }],
  })
  expect((await f.record('剧')).files['第1集.mp4']?.fileId).toBeNull()
  expect(f.fetcher).not.toHaveBeenCalled()
})

it('reports a lost connector response separately from a storage transport failure', async () => {
  const f = await fixture()
  const folder = join(f.cwd, '剧')
  await mkdir(folder)
  await writeFile(join(folder, '第1集.mp4'), 'one')
  await writeFile(join(folder, '第2集.mp4'), 'two')
  f.client.shellInstant.mockRejectedValueOnce(new Error('No reply'))
  f.fetcher.mockRejectedValueOnce('storage disconnected')
  expect(await f.call({ folder: '剧', drama_id: '88' })).toMatchObject({
    state: 'partial',
    uncertain: [{ name: '第1集.mp4', reason: '没有收到剧壳的回答' }],
    failed: [{ name: '第2集.mp4', reason: 'storage disconnected' }],
  })
})
