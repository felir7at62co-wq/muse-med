/** The edit card's routes and tools, with the connection and the sessions replaced by small stand-ins. */
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import * as MuseCut from '../src/muse-cut.ts'
import { cutDirectory, cutFilePath } from '../src/muse-cut-project.ts'
import type { CutState } from '../src/muse-cut-state.ts'

type Handler = (request: Request) => Promise<Response>
interface Registered { name: string; execute(args: Record<string, unknown>, exec: unknown): Promise<unknown> }

/** The plugin applied to a fake context: the routes it registers by path and the tools by name. */
async function mounted(config: MuseCut.Config, cwd: string | undefined) {
  const routes = new Map<string, Handler>()
  const tools = new Map<string, Registered>()
  const ctx = {
    effect: (make: () => unknown) => make(),
    connection: {
      fetch: { register: (route: { path: string; fetch: Handler }) => { routes.set(route.path, route.fetch); return () => undefined } },
    },
    tools: { register: (tool: Registered) => { tools.set(tool.name, tool); return () => undefined } },
    sessionPersistence: { stat: async (id: string) => (id === 'S1' ? { header: { cwd } } : undefined) },
  }
  MuseCut.apply(ctx as unknown as Parameters<typeof MuseCut.apply>[0], config)
  return { routes, tools }
}

const get = (url: string): Request => new Request(`http://host${url}`)
const post = (url: string, body: unknown): Request => new Request(`http://host${url}`, { method: 'POST', body: JSON.stringify(body) })
const cutOf = (episode = 1, src = '/p/e1.mp4'): CutState => ({
  version: 1, episode, fps: 30, watermark: false, totalMs: 4000,
  segments: [{ id: 'seg:s1', segment: 'seg:s1', src, srcInMs: 0, srcOutMs: 4000, episodeFromMs: 0, startMs: 0, ms: 4000, volume: 1 }],
  transitions: [], cues: [], timelineCues: [],
})

/** A workspace with a project folder in it and a folder for the card's built files. */
async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'muse-cut-'))
  const project = join(root, 'drama')
  const card = join(root, 'card')
  await mkdir(join(project, 'editing'), { recursive: true })
  await mkdir(card)
  await writeFile(join(card, 'edit-card.js'), 'window.EditCard = {}')
  await writeFile(join(project, 'e1.mp4'), 'x')
  return { root, project, card }
}

it('registers the card, export and version tools and the seven routes', async () => {
  const { tools, routes } = await mounted({}, undefined)
  expect([...tools.keys()]).toEqual(['muse_cut_card', 'muse_cut_export', 'muse_cut_version'])
  expect([...routes.keys()]).toEqual([
    '/api/muse-cut/asset', '/api/muse-cut/episodes', '/api/muse-cut/filmstrip', '/api/muse-cut/waveform', '/api/muse-cut/save', '/api/muse-cut/reset',
    '/api/muse-cut/export',
  ])
})

it('serves the built card files and nothing else', async () => {
  const { card } = await workspace()
  const { routes } = await mounted({ cardDirectory: card }, undefined)
  const asset = routes.get('/api/muse-cut/asset') as Handler
  const script = await asset(get('/api/muse-cut/asset?name=edit-card.js'))
  expect(script.headers.get('content-type')).toContain('javascript')
  expect(await script.text()).toBe('window.EditCard = {}')
  expect((await asset(get('/api/muse-cut/asset?name=edit-card.css'))).status).toBe(404)
  expect((await asset(get('/api/muse-cut/asset?name=../../etc/passwd'))).status).toBe(404)
})

it('answers only for a session whose workspace holds the project', async () => {
  const { root, project } = await workspace()
  const { routes } = await mounted({}, root)
  const episodes = routes.get('/api/muse-cut/episodes') as Handler
  expect((await episodes(get('/api/muse-cut/episodes?sessionId=nope'))).status).toBe(404)
  expect((await episodes(get('/api/muse-cut/episodes'))).status).toBe(404)
  expect((await episodes(get(`/api/muse-cut/episodes?sessionId=S1&project=${encodeURIComponent('..')}`))).status).toBe(403)
  expect((await episodes(get(`/api/muse-cut/episodes?sessionId=S1&project=${encodeURIComponent(join(project, 'editing', 'none'))}`))).status).toBe(403)
  const ok = await episodes(get(`/api/muse-cut/episodes?sessionId=S1&project=${encodeURIComponent('drama')}`))
  expect(ok.status).toBe(200)
  expect(await ok.json()).toEqual({ project: await (await import('node:fs/promises')).realpath(project), episodes: [] })
  const link = join(root, 'link')
  await symlink(tmpdir(), link)
  expect((await episodes(get('/api/muse-cut/episodes?sessionId=S1&project=link'))).status).toBe(403)
})

it('lists an episode that has a timeline as being made until its video exists', async () => {
  const { root, project } = await workspace()
  await writeFile(join(project, 'editing', '01-timeline.json'), JSON.stringify({ clips: [{ shot: 1, start_us: 0, duration_us: 5_000_000 }] }))
  const { routes } = await mounted({}, root)
  const body = await (await (routes.get('/api/muse-cut/episodes') as Handler)(get('/api/muse-cut/episodes?sessionId=S1&project=drama'))).json() as { episodes: { number: number; state: string }[] }
  expect(body.episodes.map(episode => [episode.number, episode.state])).toEqual([[1, 'make']])
})

it('saves a valid cut where the 剪映 draft and the export read it and refuses a broken one', async () => {
  const { root, project } = await workspace()
  const { routes } = await mounted({}, root)
  const save = routes.get('/api/muse-cut/save') as Handler
  const done = await save(post('/api/muse-cut/save', { sessionId: 'S1', project: 'drama', cut: cutOf(2) }))
  expect(done.status).toBe(200)
  const real = await (await import('node:fs/promises')).realpath(project)
  expect(JSON.parse(await readFile(cutFilePath(real, 2), 'utf8'))).toMatchObject({ ...cutOf(2), revision: 1 })
  expect((await save(post('/api/muse-cut/save', { sessionId: 'S1', project: 'drama', cut: { ...cutOf(2), segments: [] } }))).status).toBe(400)
  expect((await save(post('/api/muse-cut/save', { sessionId: 'nope', project: 'drama', cut: cutOf(2) }))).status).toBe(404)
  expect((await save(new Request('http://host/api/muse-cut/save', { method: 'POST', body: '{' }))).status).toBe(404)
})

/** A stand-in for ffmpeg: lists the filters, and for any other call writes the file named last. */
async function fakeFfmpeg(filters: string): Promise<string> {
  const path = join(await mkdtemp(join(tmpdir(), 'fake-ffmpeg-')), 'ffmpeg')
  await writeFile(path, `#!/bin/sh\nif [ "$2" = "-filters" ]; then printf '%s\\n' '${filters}'; exit 0; fi\nfor last; do :; done\nprintf video > "$last"\n`)
  await chmod(path, 0o755)
  return path
}

it.skipIf(process.platform === 'win32')('exports the cut the card hands over and says when the subtitles could not be burned', async () => {
  const { root, project } = await workspace()
  const real = await (await import('node:fs/promises')).realpath(project)
  const source = join(real, 'e1.mp4')
  const plain = await mounted({ ffmpegPath: await fakeFfmpeg(' T.. xfade  V->V\n') }, root)
  const answer = await (plain.routes.get('/api/muse-cut/export') as Handler)(post('/api/muse-cut/export', { sessionId: 'S1', project: 'drama', cut: cutOf(1, source) }))
  const result = await answer.json() as MuseCut.ExportResult
  expect(answer.status).toBe(200)
  expect(result.output).toBe(join(cutDirectory(real, 1), 'ep01-cut.mp4'))
  expect(await readFile(result.output, 'utf8')).toBe('video')
  expect(result.notes).toEqual(['字幕和水印没有烧进去：这台电脑的 ffmpeg 没有 libass'])
  const burning = await mounted({ ffmpegPath: await fakeFfmpeg(' T.. ass  V->V\n T.. subtitles  V->V\n') }, root)
  const burned = await (await (burning.routes.get('/api/muse-cut/export') as Handler)(post('/api/muse-cut/export', { sessionId: 'S1', project: 'drama', cut: cutOf(1, source) }))).json() as MuseCut.ExportResult
  expect(burned.notes).toEqual([])
  expect(await readFile(`${burned.output}.ass`, 'utf8')).toContain('[Script Info]')
  const broken = await (plain.routes.get('/api/muse-cut/export') as Handler)(post('/api/muse-cut/export', { sessionId: 'S1', project: 'drama', cut: { nope: true } }))
  expect(broken.status).toBe(500)
  const missing = await mounted({ ffmpegPath: join(root, 'no-such-ffmpeg') }, root)
  expect((await (missing.routes.get('/api/muse-cut/export') as Handler)(post('/api/muse-cut/export', { sessionId: 'S1', project: 'drama', cut: cutOf(1, source) }))).status).toBe(500)
})

it('shows the card for the workspace project and tells which episodes are ready', async () => {
  const { root, project } = await workspace()
  await writeFile(join(project, 'editing', '01-timeline.json'), JSON.stringify({ clips: [{ shot: 1, start_us: 0, duration_us: 5_000_000 }] }))
  const { tools } = await mounted({}, root)
  const exec = { agent: { session: { header: { cwd: root } } } }
  const real = await (await import('node:fs/promises')).realpath(project)
  expect(await tools.get('muse_cut_card')?.execute({ project: 'drama' }, exec)).toEqual({ project: real, episode: undefined, ready: [], making: [1] })
  await expect(tools.get('muse_cut_card')?.execute({ project: '..' }, exec)).rejects.toThrow(/工作区之外/)
  await expect(tools.get('muse_cut_card')?.execute({}, { agent: undefined })).rejects.toThrow(/没有工作区/)
})

/** A stand-in for ffprobe that prints something that is no length. */
async function fakeProbe(): Promise<string> {
  const path = join(await mkdtemp(join(tmpdir(), 'fake-ffprobe-')), 'ffprobe')
  await writeFile(path, '#!/bin/sh\necho \'{"format":{"duration":"abc"},"streams":[]}\'\n')
  await chmod(path, 0o755)
  return path
}

it('exports on request only an episode that was cut in the card, and registers a new segment video', async () => {
  const { root, project } = await workspace()
  const real = await (await import('node:fs/promises')).realpath(project)
  const { tools } = await mounted({ ffmpegPath: await fakeFfmpeg(' T.. ass  V->V\n T.. subtitles  V->V\n'), ffprobePath: process.platform === 'win32' ? 'ffprobe' : await fakeProbe() }, root)
  const exec = { agent: { session: { header: { cwd: root } } }, signal: new AbortController().signal }
  await expect(tools.get('muse_cut_export')?.execute({ project: 'drama', episode: 1 }, exec)).rejects.toThrow(/还没有在剪辑卡片里保存过/)
  await mkdir(cutDirectory(real, 1), { recursive: true })
  await writeFile(cutFilePath(real, 1), JSON.stringify(cutOf(1, join(real, 'e1.mp4'))))
  if (process.platform !== 'win32') expect(await tools.get('muse_cut_export')?.execute({ project: 'drama', episode: 1 }, exec)).toMatchObject({ output: join(cutDirectory(real, 1), 'ep01-cut.mp4') })
  await expect(tools.get('muse_cut_version')?.execute({ project: 'drama', episode: 1, segment: 'bad id', file: 'x.mp4' }, exec)).rejects.toThrow(/片段编号/)
  await expect(tools.get('muse_cut_version')?.execute({ project: 'drama', episode: 1, segment: 'seg:s1', file: 'missing.mp4' }, exec)).rejects.toThrow(/找不到文件/)
  await writeFile(join(project, 'new.mp4'), 'v')
  await expect(tools.get('muse_cut_version')?.execute({ project: 'drama', episode: 1, segment: 'seg:s1', file: 'new.mp4' }, exec)).rejects.toThrow(/时长/)
  await expect(tools.get('muse_cut_version')?.execute({ project: 'drama', episode: 1, segment: 'seg:s1', file: join(root, 'card', 'edit-card.js') }, exec)).rejects.toThrow(/项目文件夹里/)
})

it.skipIf(process.platform === 'win32')('serves the frame strip and the peaks of a video inside the project, and nothing outside it', async () => {
  const { root, project } = await workspace()
  await writeFile(join(project, 'clip.mp4'), 'x')
  await writeFile(join(root, 'outside.mp4'), 'x')
  const { routes } = await mounted({ ffmpegPath: 'ffmpeg-that-does-not-exist', ffprobePath: 'ffprobe-that-does-not-exist' }, root)
  const strip = routes.get('/api/muse-cut/filmstrip') as Handler
  const wave = routes.get('/api/muse-cut/waveform') as Handler
  const ask = (route: Handler, path: string | undefined, session = 'S1') => route(get(`/api/muse-cut/x?sessionId=${session}&project=drama${path === undefined ? '' : `&path=${encodeURIComponent(path)}`}`))
  expect((await ask(strip, undefined)).status).toBe(400)
  expect((await ask(strip, 'clip.mp4', 'nope')).status).toBe(404)
  expect((await ask(strip, 'missing.mp4')).status).toBe(404)
  expect((await ask(strip, '../outside.mp4')).status).toBe(403)
  expect((await ask(wave, '.')).status).toBe(403)
  // The tools are missing here, so a file that is in the project fails with the reason instead of an empty answer.
  const failed = await ask(wave, 'clip.mp4')
  expect(failed.status).toBe(500)
  expect(((await failed.json()) as { error: string }).error).toContain('ffprobe-that-does-not-exist')
})

it.skipIf(process.platform === 'win32')('an export reads only mp4 files of the project, takes no xfade name from the file, and writes through no link', async () => {
  const { root, project } = await workspace()
  const real = await realpath(project)
  const outside = await mkdtemp(join(tmpdir(), 'muse-cut-outside-'))
  await writeFile(join(outside, 'o.mp4'), 'x')
  await writeFile(join(real, 'note.txt'), 'x')
  const { routes } = await mounted({ ffmpegPath: await fakeFfmpeg(' T.. ass  V->V\n T.. subtitles  V->V\n') }, root)
  const exportRoute = routes.get('/api/muse-cut/export') as Handler
  const ask = async (cut: unknown) => await exportRoute(post('/api/muse-cut/export', { sessionId: 'S1', project: 'drama', cut }))
  const reasons: [string, RegExp][] = [
    [join(outside, 'o.mp4'), /outside the project/], ['concat:/etc/passwd|x.mp4', /not an absolute path/], ['http://example.com/x.mp4', /not an absolute path/],
    [join(real, 'note.txt'), /not an mp4/], [join(real, 'nothing.mp4'), /was not found/],
  ]
  for (const [src, reason] of reasons) {
    const answer = await ask(cutOf(1, src))
    expect(answer.status).toBe(500)
    expect(((await answer.json()) as { error: string }).error).toMatch(reason)
  }
  const hostile = { ...cutOf(1, join(real, 'e1.mp4')), transitions: [{ type: 'whip-pan', ms: 500, direction: 'left', from: 'seg:s1', to: 'seg:s1', xfade: 'fade,metadata=mode=print:file=/tmp/x', fit: 'exact' }] }
  expect((await ask(hostile)).status).toBe(500)
  // The ASS file and the video are put in place by a rename, so a link where they go is replaced and its target is not written.
  const target = join(outside, 'zshrc')
  await writeFile(target, 'kept')
  await mkdir(cutDirectory(real, 1), { recursive: true })
  await symlink(target, join(cutDirectory(real, 1), 'ep01-cut.mp4.ass'))
  await symlink(target, join(cutDirectory(real, 1), 'ep01-cut.mp4'))
  expect((await ask(cutOf(1, join(real, 'e1.mp4')))).status).toBe(200)
  expect(await readFile(target, 'utf8')).toBe('kept')
  expect((await lstat(join(cutDirectory(real, 1), 'ep01-cut.mp4.ass'))).isSymbolicLink()).toBe(false)
  expect(await readFile(join(cutDirectory(real, 1), 'ep01-cut.mp4'), 'utf8')).toBe('video')
  expect(await readdir(cutDirectory(real, 1))).toEqual(['cut.json', 'ep01-cut.mp4', 'ep01-cut.mp4.ass'])
  // A folder that is a link is refused.
  await rm(cutDirectory(real, 2), { recursive: true, force: true })
  await symlink(outside, cutDirectory(real, 2))
  expect((await ask(cutOf(2, join(real, 'e1.mp4')))).status).toBe(500)
  expect(await readdir(outside)).toEqual(['o.mp4', 'zshrc'])
})

it.skipIf(process.platform === 'win32')('two exports of one episode run one after the other', async () => {
  const { root, project } = await workspace()
  const real = await realpath(project)
  const log = join(root, 'order.log')
  const slow = join(await mkdtemp(join(tmpdir(), 'slow-ffmpeg-')), 'ffmpeg')
  await writeFile(slow, `#!/bin/sh\nif [ "$2" = "-filters" ]; then printf ' T.. xfade  V->V\\n'; exit 0; fi\necho start >> '${log}'\nsleep 0.4\nfor last; do :; done\nprintf video > "$last"\necho end >> '${log}'\n`)
  await chmod(slow, 0o755)
  const { routes } = await mounted({ ffmpegPath: slow }, root)
  const exportRoute = routes.get('/api/muse-cut/export') as Handler
  const cut = cutOf(1, join(real, 'e1.mp4'))
  const answers = await Promise.all([1, 2].map(async () => await exportRoute(post('/api/muse-cut/export', { sessionId: 'S1', project: 'drama', cut }))))
  expect(answers.map(answer => answer.status)).toEqual([200, 200])
  expect((await readFile(log, 'utf8')).trim().split('\n')).toEqual(['start', 'end', 'start', 'end'])
})

it('refuses a cut whose xfade name is not one of the transitions of the card', async () => {
  const { root } = await workspace()
  const { routes } = await mounted({}, root)
  const hostile = { ...cutOf(2), transitions: [{ type: 'cross-dissolve', ms: 500, direction: 'left', from: 'seg:s1', to: 'seg:s1', xfade: 'fade,split', fit: 'exact' }] }
  expect((await (routes.get('/api/muse-cut/save') as Handler)(post('/api/muse-cut/save', { sessionId: 'S1', project: 'drama', cut: hostile }))).status).toBe(400)
})

it('a save names the revision it started from: an old card cannot overwrite a newer cut, and is given the newer one', async () => {
  const { root, project } = await workspace()
  const real = await realpath(project)
  const { routes } = await mounted({}, root)
  const save = routes.get('/api/muse-cut/save') as Handler
  const send = async (cut: CutState, base?: number) => await save(post('/api/muse-cut/save', { sessionId: 'S1', project: 'drama', cut, ...base === undefined ? {} : { base } }))
  const source = join(real, 'e1.mp4')
  const first = await send(cutOf(1, source), 0)
  expect(await first.json()).toEqual({ saved: true, revision: 1 })
  const second = await send({ ...cutOf(1, source), totalMs: 4001 }, 1)
  expect(await second.json()).toEqual({ saved: true, revision: 2 })
  const old = await send({ ...cutOf(1, source), totalMs: 9999 }, 1)
  expect(old.status).toBe(409)
  const refused = await old.json() as { conflict: boolean; revision: number; cut: CutState }
  expect(refused).toMatchObject({ conflict: true, revision: 2, cut: { totalMs: 4001, revision: 2 } })
  expect((JSON.parse(await readFile(cutFilePath(real, 1), 'utf8')) as CutState).totalMs).toBe(4001)
  // Saving without a base (the tools, an older card) is not refused, and the videos the cut reads are marked in the file.
  expect(((await (await send({ ...cutOf(1, source), totalMs: 4002 })).json()) as { revision: number }).revision).toBe(3)
  expect((JSON.parse(await readFile(cutFilePath(real, 1), 'utf8')) as CutState).sources).toEqual({ [source]: expect.stringMatching(/^\d+:\d+$/u) as string })
  // Saves that come at once are run one after the other, so each sees the revision the one before wrote.
  const burst = await Promise.all([3, 4, 5].map(async () => await send(cutOf(1, source), undefined)))
  const revisions = await Promise.all(burst.map(async answer => ((await answer.json()) as { revision: number }).revision))
  expect(revisions.toSorted()).toEqual([4, 5, 6])
})

it('lists a cut as stale when a video it reads changed after it was saved, and a reset puts the cut aside', async () => {
  const { root, project } = await workspace()
  const real = await realpath(project)
  await mkdir(join(real, 'editing'), { recursive: true })
  await mkdir(join(real, 'exports'), { recursive: true })
  await writeFile(join(real, 'editing', '01-timeline.json'), JSON.stringify({ clips: [{ shot: 1, start_us: 0, duration_us: 5_000_000 }] }))
  await writeFile(join(real, 'exports', '01.mp4'), 'finished')
  await mkdir(join(real, 'video', '01'), { recursive: true })
  await writeFile(join(real, 'video', '01', 'shot_001.mp4'), 'shot')
  const { routes } = await mounted({ ffmpegPath: await fakeFfmpeg(' T.. xfade  V->V\n') }, root)
  const episodes = async () => (await (await (routes.get('/api/muse-cut/episodes') as Handler)(get('/api/muse-cut/episodes?sessionId=S1&project=drama'))).json()) as { episodes: { stale?: string[]; cut?: { revision: number } }[] }
  const source = (await episodes()).episodes[0] as { video: string } & Awaited<ReturnType<typeof episodes>>['episodes'][0]
  await (routes.get('/api/muse-cut/save') as Handler)(post('/api/muse-cut/save', { sessionId: 'S1', project: 'drama', cut: cutOf(1, source.video), base: 0 }))
  expect((await episodes()).episodes[0]?.stale).toBeUndefined()
  await writeFile(source.video, 'the picture was made again, and it is longer')
  expect((await episodes()).episodes[0]?.stale).toEqual([source.video])
  const reset = routes.get('/api/muse-cut/reset') as Handler
  expect((await reset(post('/api/muse-cut/reset', { sessionId: 'S1', project: 'drama', episode: 'x' }))).status).toBe(400)
  expect(await (await reset(post('/api/muse-cut/reset', { sessionId: 'S1', project: 'drama', episode: 1 }))).json()).toEqual({ reset: true })
  expect(await (await reset(post('/api/muse-cut/reset', { sessionId: 'S1', project: 'drama', episode: 1 }))).json()).toEqual({ reset: false })
  expect((await readdir(cutDirectory(real, 1))).filter(name => name.startsWith('cut.replaced-'))).toHaveLength(1)
  const after = (await episodes()).episodes[0]
  expect(after?.cut).toBeUndefined()
  expect(after?.stale).toBeUndefined()
})
