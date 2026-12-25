/** The edit card's routes and tools, with the connection and the sessions replaced by small stand-ins. */
import fs from 'node:fs'
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ToolDefinition, ToolExecutionToken, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { expect, it, vi } from 'vitest'
import * as MuseCut from '../src/muse-cut.ts'
import { cutDirectory, cutFilePath } from '../src/muse-cut-project.ts'
import { loadCut, type CutState } from '../src/muse-cut-state.ts'
import { linkedVideoProject, linkVideoProject } from '../src/muse-cut-video-project.ts'

const FIXTURE_PROBE = 'muse-cut-fixture-ffprobe'
const FIXTURE_PROBE_BAD_EXPORT = 'muse-cut-fixture-ffprobe-bad-export'
const FIXTURE_PROBE_WITHOUT_DURATION = 'muse-cut-fixture-ffprobe-without-duration'
const FIXTURE_CONCAT = 'muse-cut-fixture-concat'
const joinedSourceTools = { ffmpegPath: FIXTURE_CONCAT, ffprobePath: FIXTURE_PROBE }

vi.mock(import('../src/muse-cut-run.ts'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    async runMedia(...args: Parameters<typeof actual.runMedia>) {
      const [program, argv] = args
      if (program === FIXTURE_PROBE || program === FIXTURE_PROBE_BAD_EXPORT) {
        if (argv.at(-1)?.endsWith('/cut.mp4') === true) {
          const audio = program === FIXTURE_PROBE_BAD_EXPORT ? '3.5' : '4.0'
          return Buffer.from(JSON.stringify({ format: { duration: '4.0' }, streams: [
            { codec_type: 'video', width: 1080, height: 1920, duration: '4.0' }, { codec_type: 'audio', duration: audio },
          ] }))
        }
        return Buffer.from(JSON.stringify({ format: { duration: '10.0' }, streams: [{ codec_type: 'video', width: 1080, height: 1920 }] }))
      }
      if (program === FIXTURE_PROBE_WITHOUT_DURATION) {
        return Buffer.from(JSON.stringify({ format: { duration: 'abc' }, streams: [] }))
      }
      if (program === FIXTURE_CONCAT) {
        const output = argv.at(-1)
        if (output === undefined || !argv.includes('concat')) throw new Error('Unexpected fixture concat arguments')
        await writeFile(output, 'joined source fixture', { flag: 'wx' })
        return Buffer.alloc(0)
      }
      return await actual.runMedia(...args)
    },
  }
})

type Handler = (request: Request) => Promise<Response>

/** The run context a registered tool receives. */
function runContext(signal = new AbortController().signal): ToolRunContext {
  return {
    callId: ToolCallId('muse-cut-spec'), rootCallId: ToolCallId('muse-cut-spec'), name: 'muse_cut', arguments: {}, signal,
    token: Symbol('muse-cut-spec') as ToolExecutionToken, deferContext: () => {}, concludeTurn: () => {},
  }
}

/** What a test may give the plugin's scope besides the workspace: the desktop, the opener, the draft root and the draft builder. */
type Desk = Partial<Pick<MuseCut.CardScope, 'desktop' | 'openPath' | 'draftsRoot' | 'makeDraft' | 'extraWritableRoots' | 'videoProjects'>>

/** Where the tests stage the host's files: inside the repo's ignored artifacts, outside every temp folder. */
const stagingRoot = join(import.meta.dirname, '..', '..', '..', '.artifacts', 'muse-cut-staging')

/**
 * The plugin registered in a scope of stand-ins: the routes it serves by path, the tools by name, and how to unload it.
 * @param config - The plugin's settings; the host's folder for ffmpeg is a new folder of the test's own unless given.
 * @param cwd - The workspace of session `S1`, and of the session the tools run in.
 * @param desk - The desktop, the draft builder and the deployment's extra writable folders; by default the desktop opens nothing,
 *   no drafts are made and there are no extra folders.
 */
async function mounted(config: MuseCut.Config, cwd: string | undefined, desk: Desk = {}) {
  const routes = new Map<string, Handler>()
  const tools = new Map<string, ToolDefinition>()
  const disposers: (() => unknown)[] = []
  // Outside /tmp and the temp folder, which the sandbox lets the Bot write: a staging folder there is refused.
  await mkdir(stagingRoot, { recursive: true })
  const stagingDirectory = config.stagingDirectory ?? await mkdtemp(join(stagingRoot, 'muse-cut-staging-'))
  const scope: MuseCut.CardScope = {
    effect: (make) => { disposers.push(make()) },
    serve: (route) => { routes.set(route.path, route.fetch); return () => { routes.delete(route.path) } },
    addTool: (tool) => { tools.set(tool.name, tool); return () => { tools.delete(tool.name) } },
    sessionWorkspace: async id => (id === 'S1' ? cwd : undefined),
    toolWorkspace: () => cwd,
    desktop: desk.desktop ?? (() => ({ open: false, fileManager: null })),
    openPath: desk.openPath ?? (async () => { throw new Error('no desktop') }),
    draftsRoot: desk.draftsRoot ?? (async () => undefined),
    extraWritableRoots: desk.extraWritableRoots ?? (() => []),
    makeDraft: desk.makeDraft,
    ...(desk.videoProjects === undefined ? {} : { videoProjects: desk.videoProjects }),
  }
  MuseCut.registerCard(scope, Object.assign({}, config, { stagingDirectory }))
  const run = async (name: string, args: Record<string, unknown>, signal?: AbortSignal) => {
    return await tools.get(name)?.execute(args, runContext(signal))
  }
  const dispose = async (): Promise<void> => { for (const dispose of disposers.toReversed()) await dispose() }
  return { routes, tools, run, dispose, stagingDirectory }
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
  await writeFile(join(card, 'shot-card.js'), 'window.EditCard = { shot: true }')
  await writeFile(join(card, 'shot-card.css'), '.card{}')
  await writeFile(join(project, 'e1.mp4'), 'x')
  return { root, project, card }
}

it('keeps native cut tools without registering any editor route when disabled', async () => {
  const { tools, routes } = await mounted({ cardEnabled: false }, undefined)
  expect([...tools.keys()]).toEqual(['muse_cut_export', 'muse_cut_version'])
  expect(routes.size).toBe(0)
})

it('keeps only native cut tools when standalone Office has no bundled editor and rejects a forced editor', async (context) => {
  vi.stubEnv('MUSE_CUT_CARD_DIR', undefined)
  context.onTestFinished(() => { vi.unstubAllEnvs() })
  // Simulate the published package without moving the standalone assets in this checkout.
  const script = join(import.meta.dirname, '..', 'muse-cut-card', 'shot-card.js')
  const stat = fs.statSync
  const missing = Object.assign(new Error('missing card bundle'), { code: 'ENOENT' })
  const probe = vi.spyOn(fs, 'statSync').mockImplementation((path, options) => {
    if (path === script) throw missing
    return stat(path, options)
  })
  context.onTestFinished(() => { probe.mockRestore() })
  const { tools, routes, dispose } = await mounted(MuseCut.Config({}), undefined)
  context.onTestFinished(dispose)
  expect(probe).toHaveBeenCalledWith(script)
  expect([...tools.keys()]).toEqual(['muse_cut_export', 'muse_cut_version'])
  expect(routes.size).toBe(0)
  const forced = mounted({ cardEnabled: true }, undefined)
  await expect(forced).rejects.toMatchObject({ name: 'HarnessError', code: 'MUSE_CUT_CARD_UNAVAILABLE', cause: missing })
  await expect(forced).rejects.toThrow('shot-card.js')
})

it('loads a standalone pair from the environment or a higher priority directory without requiring legacy files', async (context) => {
  const { root, card } = await workspace()
  context.onTestFinished(() => rm(root, { recursive: true, force: true }))
  context.onTestFinished(() => { vi.unstubAllEnvs() })
  await rm(join(card, 'edit-card.js'))
  vi.stubEnv('MUSE_CUT_CARD_DIR', card)
  const fromEnv = await mounted({}, undefined)
  context.onTestFinished(fromEnv.dispose)
  expect(fromEnv.tools.has('muse_cut_card')).toBe(true)
  const asset = fromEnv.routes.get('/api/muse-cut/asset') as Handler
  expect(await (await asset(get('/api/muse-cut/asset?name=shot-card.css'))).text()).toBe('.card{}')
  vi.stubEnv('MUSE_CUT_CARD_DIR', join(root, 'missing'))
  const override = await mounted({ cardDirectory: card, cardEnabled: true }, undefined)
  context.onTestFinished(override.dispose)
  expect(override.tools.has('muse_cut_card')).toBe(true)
  expect(override.routes.has('/api/muse-cut/asset')).toBe(true)
})

it('rejects an incomplete configured editor unless explicitly disabled', async (context) => {
  const { root, card } = await workspace()
  context.onTestFinished(() => rm(root, { recursive: true, force: true }))
  context.onTestFinished(() => { vi.unstubAllEnvs() })
  const style = join(card, 'shot-card.css')
  await rm(style)
  const expectMissingStyle = async (load: ReturnType<typeof mounted>) => {
    await expect(load).rejects.toMatchObject({ name: 'HarnessError', code: 'MUSE_CUT_CARD_UNAVAILABLE' })
    await expect(load).rejects.toThrow('shot-card.css')
  }
  await expectMissingStyle(mounted({ cardDirectory: card }, undefined))
  await writeFile(style, '')
  await expectMissingStyle(mounted({ cardDirectory: card, cardEnabled: true }, undefined))
  await rm(style)
  await mkdir(style)
  vi.stubEnv('MUSE_CUT_CARD_DIR', card)
  await expectMissingStyle(mounted({}, undefined))
  const disabled = await mounted({ cardEnabled: false }, undefined)
  context.onTestFinished(disabled.dispose)
  expect([...disabled.tools.keys()]).toEqual(['muse_cut_export', 'muse_cut_version'])
  expect(disabled.routes.size).toBe(0)
})

it.each([{}, { cardEnabled: true }])('registers the editor, native tools and routes with %j', async (config) => {
  const { tools, routes } = await mounted(config, undefined)
  expect([...tools.keys()]).toEqual(['muse_cut_card', 'muse_cut_export', 'muse_cut_version'])
  expect([...routes.keys()]).toEqual([
    '/api/muse-cut/versions', '/api/muse-cut/version-preview', '/api/muse-cut/version-choose',
    '/api/muse-cut/asset', '/api/muse-cut/episodes', '/api/muse-cut/filmstrip', '/api/muse-cut/waveform', '/api/muse-cut/library', '/api/muse-cut/fetch-sound',
    '/api/muse-cut/sound', '/api/muse-cut/save', '/api/muse-cut/reset', '/api/muse-cut/export', '/api/muse-cut/draft', '/api/muse-cut/open',
  ])
})

const videoProject = 'pj_0000000000000001'
const videoEpisode = 'ep_0000000000000001'
const videoShot = 'sh_0000000000000001'
const videoReader = {
  project: async (id: string) => {
    if (id !== videoProject) throw new Error('找不到这个项目')
    return { id, episodes: [{ id: videoEpisode, number: 1 }] }
  },
  episode: async () => ({ id: videoEpisode, number: 1, shots: [{ id: videoShot, seconds: 2, chosen: null, latest: null }] }),
  media: async () => undefined,
}

it('limits version list, preview and one-shot adoption to the linked project and session', async (context) => {
  const { root, project } = await workspace()
  context.onTestFinished(() => rm(root, { recursive: true, force: true }))
  await linkVideoProject(project, videoProject)
  const old = 'cl_0000000000000001', candidate = 'cl_0000000000000002'
  let picked = old
  const row = (id: string) => ({ id, project_id: videoProject, episode_id: videoEpisode, shots: [videoShot], state: 'done', seconds: 4 })
  const reader = {
    project: async () => ({ id: videoProject, episodes: [{ id: videoEpisode, number: 1 }] }),
    episode: async () => ({ id: videoEpisode, number: 1, shots: [{ id: videoShot, chosen: { id: picked }, latest: { id: candidate } }] }),
    clips: async () => ({ clips: [row(candidate), row(old)] }),
    media: vi.fn(async () => ({ url: 'https://example.invalid/fixture.mp4' })),
    choose: vi.fn(async (shotId: string, clipId: string) => {
      picked = clipId
      return { id: shotId, project_id: videoProject, episode_id: videoEpisode, chosen_clip: clipId }
    }),
  }
  const { routes, dispose } = await mounted({}, root, { videoProjects: () => reader })
  context.onTestFinished(dispose)
  const common = `sessionId=S1&project=drama&episodeId=${videoEpisode}&shotId=${videoShot}`
  const list = routes.get('/api/muse-cut/versions') as Handler
  const preview = routes.get('/api/muse-cut/version-preview') as Handler
  const choose = routes.get('/api/muse-cut/version-choose') as Handler
  const listed = await (await list(get(`/api/muse-cut/versions?${common}`))).json() as { chosenId: string | null }
  expect(listed.chosenId).toBe(old)
  expect(reader.choose).not.toHaveBeenCalled()
  vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { headers: { 'content-type': 'video/mp4' } })))
  context.onTestFinished(() => { vi.unstubAllGlobals() })
  expect(await (await preview(get(`/api/muse-cut/version-preview?${common}&clipId=${candidate}`))).text()).toBe('ok')
  expect(reader.choose).not.toHaveBeenCalled()
  expect((await list(get(`/api/muse-cut/versions?sessionId=other&project=drama&episodeId=${videoEpisode}&shotId=${videoShot}`))).status).toBe(404)
  const invalid = { sessionId: 'S1', project: 'drama', episodeId: videoEpisode, shotId: 'sh_0000000000000009', clipId: candidate, expectedClipId: old }
  expect((await choose(post('/api/muse-cut/version-choose', invalid))).status).toBe(409)
  expect(reader.choose).not.toHaveBeenCalled()
  const valid = { ...invalid, shotId: videoShot }
  expect(await (await choose(post('/api/muse-cut/version-choose', valid))).json()).toEqual({ changed: true, previousId: old })
  expect(reader.choose).toHaveBeenCalledOnce()
  expect(reader.choose).toHaveBeenCalledWith(videoShot, candidate, expect.any(AbortSignal))
  expect(await (await choose(post('/api/muse-cut/version-choose', { ...valid, expectedClipId: candidate }))).json()).toEqual({ changed: false })
  expect(reader.choose).toHaveBeenCalledOnce()
  expect(await (await choose(post('/api/muse-cut/version-choose', { ...valid, clipId: old, expectedClipId: candidate }))).json()).toEqual({ changed: true, previousId: candidate })
  expect(reader.choose).toHaveBeenLastCalledWith(videoShot, old, expect.any(AbortSignal))
})

it('sends the per-shot mode and quote target through the episode route', async (context) => {
  const { root } = await workspace()
  context.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const { routes, run, dispose } = await mounted({}, root, { videoProjects: () => videoReader })
  context.onTestFinished(dispose)
  await run('muse_cut_card', { project: 'drama', video_project: videoProject })
  const response = await routes.get('/api/muse-cut/episodes')?.(get('/api/muse-cut/episodes?sessionId=S1&project=drama'))
  expect(response?.status).toBe(200)
  expect(await response?.json()).toMatchObject({ episodes: [{
    byShot: true, place: { project_id: videoProject, episode_id: videoEpisode },
    shots: [{ id: videoShot, ms: 2000 }],
  }] })
})

it('keeps the existing link and can still open it when rebinding to an unreadable project fails', async (context) => {
  const { root, project } = await workspace()
  context.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const failingProject = 'pj_0000000000000003'
  const failingEpisode = 'ep_0000000000000003'
  const reader = {
    ...videoReader,
    project: async (id: string) => id === failingProject
      ? { id, episodes: [{ id: failingEpisode, number: 1 }] }
      : await videoReader.project(id),
    episode: async (id: string) => {
      if (id === failingEpisode) throw new Error('网关暂时无法读取镜头')
      return await videoReader.episode()
    },
  }
  const { routes, run, dispose } = await mounted({}, root, { videoProjects: () => reader })
  context.onTestFinished(dispose)
  await run('muse_cut_card', { project: 'drama', video_project: videoProject })
  await expect(run('muse_cut_card', { project: 'drama', video_project: 'pj_0000000000000002' })).rejects.toThrow('找不到这个项目')
  expect(await linkedVideoProject(await realpath(project))).toBe(videoProject)
  await expect(run('muse_cut_card', { project: 'drama', video_project: failingProject })).rejects.toThrow('网关暂时无法读取镜头')
  expect(await linkedVideoProject(await realpath(project))).toBe(videoProject)
  const response = await routes.get('/api/muse-cut/episodes')?.(get('/api/muse-cut/episodes?sessionId=S1&project=drama'))
  expect(response?.status).toBe(200)
  expect(await response?.json()).toMatchObject({ episodes: [{ number: 1, shots: [{ id: videoShot }] }] })
})

it('tells the card what the machine can do: open files, show them in Finder, and make 剪映 drafts', async () => {
  const { root } = await workspace()
  const episodes = async (desk: Desk) => {
    const { routes } = await mounted({}, root, desk)
    return await (await (routes.get('/api/muse-cut/episodes') as Handler)(get('/api/muse-cut/episodes?sessionId=S1&project=drama'))).json() as { desktop: MuseCut.CardDesktop; draft: boolean }
  }
  expect(await episodes({})).toMatchObject({ desktop: { open: false, fileManager: null }, draft: false })
  const draft = async () => ({ name: 'd', path: '/d', notes: [] })
  expect(await episodes({ desktop: () => ({ open: true, fileManager: 'finder' }), makeDraft: draft })).toMatchObject({ desktop: { open: true, fileManager: 'finder' }, draft: true })
})

it('makes a 剪映 draft from the cut the card hands over, once a draft folder is chosen, and saves the cut first', async () => {
  const { root, project } = await workspace()
  const real = await realpath(project)
  const made: { project: string; draftsDir: string; total: number }[] = []
  const drafts = await mkdtemp(join(tmpdir(), 'muse-cut-drafts-'))
  const chosen: { root?: string } = {}
  const { routes } = await mounted({}, root, {
    draftsRoot: async () => chosen.root,
    makeDraft: async (input) => { made.push({ project: input.project, draftsDir: input.draftsDir, total: input.cut.totalMs }); return { name: '剧-第01集-剪辑', path: join(input.draftsDir, '剧-第01集-剪辑'), notes: ['近似的转场'] } },
  })
  const draftRoute = routes.get('/api/muse-cut/draft') as Handler
  const ask = async (cut: unknown) => await draftRoute(post('/api/muse-cut/draft', { sessionId: 'S1', project: 'drama', cut, base: undefined }))
  const unset = await ask(cutOf(1, join(real, 'e1.mp4')))
  expect(unset.status).toBe(409)
  expect(await unset.json()).toMatchObject({ needsDraftsRoot: true, revision: 1 })
  expect(made).toEqual([])
  chosen.root = drafts
  const answer = await ask({ ...cutOf(1, join(real, 'e1.mp4')), totalMs: 4001 })
  expect(answer.status).toBe(200)
  expect(await answer.json()).toEqual({ name: '剧-第01集-剪辑', path: join(drafts, '剧-第01集-剪辑'), notes: ['近似的转场'], revision: 2 })
  expect(made).toEqual([{ project: real, draftsDir: drafts, total: 4001 }])
  expect((JSON.parse(await readFile(cutFilePath(real, 1), 'utf8')) as CutState).totalMs).toBe(4001)
  expect((await ask({ nope: true })).status).toBe(500)
  const none = await mounted({}, root)
  expect((await (none.routes.get('/api/muse-cut/draft') as Handler)(post('/api/muse-cut/draft', { sessionId: 'S1', project: 'drama', cut: cutOf(1) }))).status).toBe(404)
})

it('opens or shows only what the card made: an exported episode video, or a draft folder in the draft root', async () => {
  const { root, project } = await workspace()
  const real = await realpath(project)
  const drafts = await realpath(await mkdtemp(join(tmpdir(), 'muse-cut-drafts-')))
  await mkdir(join(drafts, '剧-第01集-剪辑'))
  await mkdir(cutDirectory(real, 1), { recursive: true })
  await writeFile(join(cutDirectory(real, 1), 'ep01-cut.mp4'), 'video')
  await writeFile(join(cutDirectory(real, 1), 'cut.json'), '{}')
  const outside = await mkdtemp(join(tmpdir(), 'muse-cut-outside-'))
  await writeFile(join(outside, 'ep01-cut.mp4'), 'x')
  await symlink(join(outside, 'ep01-cut.mp4'), join(cutDirectory(real, 1), 'ep02-cut.mp4'))
  const opened: [string, string][] = []
  const desk: Desk = { desktop: () => ({ open: true, fileManager: 'finder' }), openPath: async (path, action) => { opened.push([path, action]) }, draftsRoot: async () => drafts }
  const { routes } = await mounted({}, root, desk)
  const open = routes.get('/api/muse-cut/open') as Handler
  const ask = async (path: string, action: unknown = 'open') => await open(post('/api/muse-cut/open', { sessionId: 'S1', project: 'drama', path, action }))
  expect((await ask(join(cutDirectory(real, 1), 'ep01-cut.mp4'))).status).toBe(200)
  expect((await ask(join(drafts, '剧-第01集-剪辑'), 'reveal')).status).toBe(200)
  expect(opened).toEqual([[join(cutDirectory(real, 1), 'ep01-cut.mp4'), 'open'], [join(drafts, '剧-第01集-剪辑'), 'reveal']])
  // Nothing else: another file of the project, a link out of it, the draft root itself, a path outside, an unknown action.
  for (const [path, status] of [[join(cutDirectory(real, 1), 'cut.json'), 403], [join(cutDirectory(real, 1), 'ep02-cut.mp4'), 403], [drafts, 403],
    [join(outside, 'ep01-cut.mp4'), 403], [join(real, 'missing.mp4'), 404], ['', 400]] as const) expect({ path, status: (await ask(path)).status }).toEqual({ path, status })
  expect((await ask(join(cutDirectory(real, 1), 'ep01-cut.mp4'), 'delete')).status).toBe(400)
  expect(opened).toHaveLength(2)
  // A machine that cannot open files opens none.
  const closed = await mounted({}, root, { ...desk, desktop: () => ({ open: false, fileManager: null }) })
  expect((await (closed.routes.get('/api/muse-cut/open') as Handler)(post('/api/muse-cut/open', { sessionId: 'S1', project: 'drama', path: join(cutDirectory(real, 1), 'ep01-cut.mp4'), action: 'open' }))).status).toBe(409)
  expect(opened).toHaveLength(2)
})

it('says the draft folder is gone, without its path, when it was moved or deleted after it was chosen', async () => {
  const { root, project } = await workspace()
  const real = await realpath(project)
  const made: string[] = []
  const drafts = await mkdtemp(join(tmpdir(), 'muse-cut-gone-'))
  const chosen: { root?: string } = { root: drafts }
  const { routes } = await mounted({}, root, {
    draftsRoot: async () => chosen.root,
    makeDraft: async (input) => { made.push(input.draftsDir); return { name: 'd', path: join(input.draftsDir, 'd'), notes: [] } },
  })
  await rm(drafts, { recursive: true, force: true })
  const answer = await (routes.get('/api/muse-cut/draft') as Handler)(post('/api/muse-cut/draft', { sessionId: 'S1', project: 'drama', cut: cutOf(1, join(real, 'e1.mp4')) }))
  expect(answer.status).toBe(409)
  const body = await answer.json() as { error: string; needsDraftsRoot: boolean }
  expect(body.needsDraftsRoot).toBe(true)
  expect(body.error).toMatch(/找不到了/u)
  expect(body.error).not.toContain(drafts)
  expect(made).toEqual([])
})

it('tells the card the draft folder is gone when reading the setting fails before the folder can be checked', async () => {
  const { root, project } = await workspace()
  const real = await realpath(project)
  const gone = Object.assign(new Error("ENOENT: no such file or directory, stat '/gone/drafts'"), { code: 'ENOENT' })
  const made: string[] = []
  const { routes } = await mounted({}, root, {
    draftsRoot: async () => { throw gone },
    makeDraft: async (input) => { made.push(input.draftsDir); return { name: 'd', path: join(input.draftsDir, 'd'), notes: [] } },
    desktop: () => ({ open: true, fileManager: 'finder' }),
    openPath: async () => undefined,
  })
  const answer = await (routes.get('/api/muse-cut/draft') as Handler)(post('/api/muse-cut/draft', { sessionId: 'S1', project: 'drama', cut: cutOf(1, join(real, 'e1.mp4')) }))
  expect(answer.status).toBe(409)
  expect(((await answer.json()) as { error: string }).error).toMatch(/找不到了/u)
  expect(made).toEqual([])
  // A video of the project still opens: only the draft root is gone, and only the draft needs it.
  await mkdir(cutDirectory(real, 1), { recursive: true })
  await writeFile(join(cutDirectory(real, 1), 'ep01-cut.mp4'), 'x')
  const open = await (routes.get('/api/muse-cut/open') as Handler)(post('/api/muse-cut/open', { sessionId: 'S1', project: 'drama', path: join(cutDirectory(real, 1), 'ep01-cut.mp4'), action: 'open' }))
  expect(open.status).toBe(200)
})

it('names a built draft and what to check in it, and refuses an answer that made no draft', () => {
  type Answer = Parameters<typeof MuseCut.draftResultOf>[0]
  type Draft = Pick<Answer['drafts'][number], 'success' | 'name' | 'path' | 'error' | 'warnings'>
  const answer = (drafts: Draft[]): Answer => ({
    success: drafts.some(entry => entry.success), drafts_created: drafts.length,
    drafts: drafts.map(entry => ({ episode: '01', id: 'x', quality: 'needs_review', review_path: '', saved: entry.success, subtitle_font: undefined, ...entry })),
    materials_dir: '', quality: 'needs_review', warnings: ['needs review'], library: { name: 'pyJianYingDraft', version: '0.3.1' },
    editor_open_verified: false, error: '', mapped_transitions: [], dropped_transitions: [{ type: 'rack-focus', reason: 'none' }],
  })
  expect(MuseCut.draftResultOf(answer([{ success: true, name: 'n', path: '/d/n', error: '', warnings: ['font'] }]))).toEqual({
    name: 'n', path: '/d/n', notes: ['needs review', 'font', '转场 rack-focus 剪映里没有，没放进草稿'],
  })
  expect(() => MuseCut.draftResultOf(answer([{ success: false, name: 'n', path: '', error: 'no python', warnings: [] }]))).toThrow('no python')
})

it('serves the built card files and nothing else', async () => {
  const { card } = await workspace()
  const { routes } = await mounted({ cardDirectory: card }, undefined)
  const asset = routes.get('/api/muse-cut/asset') as Handler
  const shot = await asset(get('/api/muse-cut/asset?name=shot-card.js'))
  expect(shot.headers.get('content-type')).toContain('javascript')
  expect(await shot.text()).toBe('window.EditCard = { shot: true }')
  const style = await asset(get('/api/muse-cut/asset?name=shot-card.css'))
  expect(style.headers.get('content-type')).toContain('text/css')
  expect(await style.text()).toBe('.card{}')
  // The earlier card is still served for a page that asks for it.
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
  const noDesktop = { desktop: { open: false, fileManager: null }, draft: false, library: [] }
  expect(await ok.json()).toEqual({ project: await realpath(project), ...noDesktop, episodes: [] })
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

/**
 * A stand-in for ffmpeg: lists the filters, and for any other call writes the file named last, after logging it and copying
 * the ASS file beside it. Like a Bot that reads the command lines of running processes, it puts a link at that name when the
 * name lies in a folder the Bot may write, pointing at `victim`; writing then goes through the link.
 */
async function fakeFfmpeg(filters: string, bot?: { workspace: string; victim: string }) {
  const folder = await mkdtemp(join(tmpdir(), 'fake-ffmpeg-'))
  const path = join(folder, 'ffmpeg')
  const log = join(folder, 'outputs.log')
  const ass = join(folder, 'last.ass')
  const plant = bot === undefined ? '' : `case "$last" in '${bot.workspace}'/*) ln -sf '${bot.victim}' "$last";; esac\n`
  await writeFile(path, `#!/bin/sh\nif [ "$2" = "-filters" ]; then printf '%s\\n' '${filters}'; exit 0; fi\nfor last; do :; done\n`
    + `echo "$last" >> '${log}'\n[ -f "$(dirname "$last")/cut.ass" ] && cp "$(dirname "$last")/cut.ass" '${ass}'\n${plant}printf video > "$last"\n`)
  await chmod(path, 0o755)
  return { path, log, ass }
}

/** A stand-in for ffprobe that reads every file as a video of `seconds`. */
async function fakeProbe(seconds = '10.0'): Promise<string> {
  const path = join(await mkdtemp(join(tmpdir(), 'fake-ffprobe-')), 'ffprobe')
  await writeFile(path, '#!/bin/sh\nfor last; do :; done\ncase "$last" in */cut.mp4)\n'
    + 'echo \'{"format":{"duration":"4.0"},"streams":[{"codec_type":"video","width":1080,"height":1920,"duration":"4.0"},{"codec_type":"audio","duration":"4.0"}]}\' ;;\n'
    + `*) echo '{"format":{"duration":"${seconds}"},"streams":[{"codec_type":"video","width":1080,"height":1920}]}' ;;\nesac\n`)
  await chmod(path, 0o755)
  return path
}

it.skipIf(process.platform === 'win32')('exports the cut the card hands over and says when the subtitles could not be burned', async () => {
  const { root, project } = await workspace()
  const real = await realpath(project)
  const source = join(real, 'e1.mp4')
  const ffprobePath = await fakeProbe()
  const plain = await mounted({ ffmpegPath: (await fakeFfmpeg(' T.. xfade  V->V\n')).path, ffprobePath }, root)
  const answer = await (plain.routes.get('/api/muse-cut/export') as Handler)(post('/api/muse-cut/export', { sessionId: 'S1', project: 'drama', cut: cutOf(1, source) }))
  const result = await answer.json() as MuseCut.ExportResult
  expect(answer.status).toBe(200)
  expect(result.output).toBe(join(cutDirectory(real, 1), 'ep01-cut.mp4'))
  expect(await readFile(result.output, 'utf8')).toBe('video')
  expect(result.notes).toEqual(['字幕和水印没有烧进去：这台电脑的 ffmpeg 没有 libass'])
  const burner = await fakeFfmpeg(' T.. ass  V->V\n T.. subtitles  V->V\n')
  const burning = await mounted({ ffmpegPath: burner.path, ffprobePath }, root)
  const burned = await (await (burning.routes.get('/api/muse-cut/export') as Handler)(post('/api/muse-cut/export', { sessionId: 'S1', project: 'drama', cut: cutOf(1, source) }))).json() as MuseCut.ExportResult
  expect(burned.notes).toEqual([])
  // The ASS file is written beside what ffmpeg writes, in the host's folder, and is gone with it.
  expect(await readFile(burner.ass, 'utf8')).toContain('[Script Info]')
  expect(await readdir(burning.stagingDirectory)).toEqual([])
  expect(await readdir(cutDirectory(real, 1))).toEqual(['cut.json', 'ep01-cut.mp4'])
  const broken = await (plain.routes.get('/api/muse-cut/export') as Handler)(post('/api/muse-cut/export', { sessionId: 'S1', project: 'drama', cut: { nope: true } }))
  expect(broken.status).toBe(500)
  const missing = await mounted({ ffmpegPath: join(root, 'no-such-ffmpeg'), ffprobePath }, root)
  expect((await (missing.routes.get('/api/muse-cut/export') as Handler)(post('/api/muse-cut/export', { sessionId: 'S1', project: 'drama', cut: cutOf(1, source) }))).status).toBe(500)
})

it.skipIf(process.platform === 'win32')('ffmpeg never writes where the Bot can put a link: an export and a join write in the host\'s folder only', async () => {
  const { root, project } = await workspace()
  const real = await realpath(project)
  const outside = await mkdtemp(join(tmpdir(), 'muse-cut-outside-'))
  const victim = join(outside, 'zshrc')
  await writeFile(victim, 'kept')
  const ffmpeg = await fakeFfmpeg(' T.. ass  V->V\n T.. subtitles  V->V\n', { workspace: await realpath(root), victim })
  const { routes, stagingDirectory } = await mounted({ ffmpegPath: ffmpeg.path, ffprobePath: await fakeProbe() }, root)
  await mkdir(join(real, 'editing'), { recursive: true })
  await writeFile(join(real, 'editing', '01-timeline.json'), JSON.stringify({ clips: [{ shot: 1, start_us: 0, duration_us: 4_000_000 }] }))
  await mkdir(join(real, 'exports'), { recursive: true })
  await writeFile(join(real, 'exports', '01.mp4'), 'finished')
  await mkdir(join(real, 'video', '01'), { recursive: true })
  await writeFile(join(real, 'video', '01', 'shot_001.mp4'), 'shot')
  const listed = await (await (routes.get('/api/muse-cut/episodes') as Handler)(get('/api/muse-cut/episodes?sessionId=S1&project=drama'))).json() as { episodes: { video?: string }[] }
  expect(listed.episodes[0]?.video).toBe(join(cutDirectory(real, 1), 'source.mp4'))
  const exported = await (routes.get('/api/muse-cut/export') as Handler)(post('/api/muse-cut/export', { sessionId: 'S1', project: 'drama', cut: cutOf(1, join(real, 'e1.mp4')) }))
  expect(exported.status).toBe(200)
  const outputs = (await readFile(ffmpeg.log, 'utf8')).trim().split('\n')
  expect(outputs).toHaveLength(2)
  for (const output of outputs) expect(output.startsWith(await realpath(stagingDirectory))).toBe(true)
  expect(await readFile(victim, 'utf8')).toBe('kept')
  expect((await lstat(join(cutDirectory(real, 1), 'source.mp4'))).isFile()).toBe(true)
  expect((await lstat(join(cutDirectory(real, 1), 'ep01-cut.mp4'))).isFile()).toBe(true)
})

it('refuses to work when the host\'s folder for ffmpeg lies in the workspace, where the Bot could put links in it', async () => {
  const { root } = await workspace()
  const { routes, run } = await mounted({ stagingDirectory: join(root, 'staging') }, root)
  const answer = await (routes.get('/api/muse-cut/episodes') as Handler)(get('/api/muse-cut/episodes?sessionId=S1&project=drama'))
  expect(answer.status).toBe(403)
  expect(((await answer.json()) as { error: string }).error).toMatch(/暂存文件夹在会话的工作区里/)
  await expect(run('muse_cut_card', { project: 'drama' })).rejects.toThrow(/暂存文件夹在会话的工作区里/)
})

it('refuses a folder for ffmpeg that lies in the system temp folder, where the Bot can put links too', async () => {
  const { root } = await workspace()
  const stagingDirectory = join(tmpdir(), `muse-cut-staging-${String(Date.now())}`)
  const { routes } = await mounted({ stagingDirectory }, root)
  const answer = await (routes.get('/api/muse-cut/episodes') as Handler)(get('/api/muse-cut/episodes?sessionId=S1&project=drama'))
  expect(answer.status).toBe(403)
  expect(((await answer.json()) as { error: string }).error).toMatch(/暂存文件夹在.*临时目录.*里/u)
})

it.skipIf(process.platform !== 'darwin')('refuses a folder for ffmpeg under /tmp, reached through the /private/tmp link macOS keeps there', async () => {
  const { root } = await workspace()
  // `/tmp` is a link to `/private/tmp`, and the staging folder is compared by its real path: the literal `/tmp` would never match.
  const stagingDirectory = await mkdtemp('/tmp/muse-cut-staging-')
  try {
    const { routes } = await mounted({ stagingDirectory }, root)
    const answer = await (routes.get('/api/muse-cut/episodes') as Handler)(get('/api/muse-cut/episodes?sessionId=S1&project=drama'))
    expect(answer.status).toBe(403)
    expect(((await answer.json()) as { error: string }).error).toMatch(/暂存文件夹在\/tmp里/u)
  } finally { await rm(stagingDirectory, { recursive: true, force: true }) }
})

it('says once why it cannot check the deployment\'s extra writable folders, rather than pass them off as none', () => {
  const told: string[] = []
  const reader = (policy?: { readonly additionalWritableRoots: readonly string[] }) =>
    MuseCut.extraWritableRootsReader(() => policy, (message) => { told.push(message) })
  const missing = reader()
  expect(missing()).toEqual([])
  expect(missing()).toEqual([])
  expect(told).toHaveLength(1)
  expect(told[0]).toMatch(/sandbox policy service is absent/u)
  expect(told[0]).toMatch(/stagingDirectory/u)
  expect(reader({ additionalWritableRoots: ['/extra'] })()).toEqual(['/extra'])
  expect(told).toHaveLength(1)
})

it('refuses a folder for ffmpeg that lies in a folder the deployment lets every session write', async () => {
  const { root } = await workspace()
  await mkdir(stagingRoot, { recursive: true })
  const extra = await mkdtemp(join(stagingRoot, 'extra-root-'))
  const { routes } = await mounted({ stagingDirectory: join(extra, 'staging') }, root, { extraWritableRoots: () => [extra] })
  const answer = await (routes.get('/api/muse-cut/episodes') as Handler)(get('/api/muse-cut/episodes?sessionId=S1&project=drama'))
  expect(answer.status).toBe(403)
  expect(((await answer.json()) as { error: string }).error).toMatch(/沙箱额外允许写的文件夹/u)
  // The same folder is accepted when the deployment does not let sessions write there.
  const { routes: plain } = await mounted({ stagingDirectory: join(extra, 'staging-2') }, root)
  expect((await (plain.get('/api/muse-cut/episodes') as Handler)(get('/api/muse-cut/episodes?sessionId=S1&project=drama'))).status).toBe(200)
})

it('makes the host\'s folder for ffmpeg again after a failure, instead of remembering it', async () => {
  const { root } = await workspace()
  const blocker = join(await realpath(stagingRoot), `blocker-${String(Date.now())}`)
  await writeFile(blocker, 'a file where the staging folder should be')
  const { routes } = await mounted({ stagingDirectory: join(blocker, 'staging') }, root)
  const list = async () => await (routes.get('/api/muse-cut/episodes') as Handler)(get('/api/muse-cut/episodes?sessionId=S1&project=drama'))
  expect((await list()).status).toBe(403)
  // The way is cleared: the next request makes the folder instead of failing with the remembered error.
  await rm(blocker)
  expect((await list()).status).toBe(200)
})

it('shows the card for the workspace project and tells which episodes are ready', async () => {
  const { root, project } = await workspace()
  await writeFile(join(project, 'editing', '01-timeline.json'), JSON.stringify({ clips: [{ shot: 1, start_us: 0, duration_us: 5_000_000 }] }))
  const { run } = await mounted({}, root)
  const real = await realpath(project)
  expect(await run('muse_cut_card', { project: 'drama' })).toEqual({ project: real, ready: [], making: [1] })
  await expect(run('muse_cut_card', { project: '..' })).rejects.toThrow(/工作区之外/)
  await expect((await mounted({}, undefined)).run('muse_cut_card', {})).rejects.toThrow(/没有工作区/)
})

it.each([{}, { cardEnabled: false }])('exports a saved cut and registers a replacement without rewriting the cut with %j', async (config) => {
  const { root, project } = await workspace()
  const real = await realpath(project)
  const exporting = await mounted({ ffmpegPath: (await fakeFfmpeg(' T.. ass  V->V\n T.. subtitles  V->V\n')).path, ffprobePath: FIXTURE_PROBE, ...config }, root)
  await expect(exporting.run('muse_cut_export', { project: 'drama', episode: 1 })).rejects.toThrow(/还没有保存过剪辑/)
  await mkdir(cutDirectory(real, 1), { recursive: true })
  await writeFile(cutFilePath(real, 1), JSON.stringify(cutOf(1, join(real, 'e1.mp4'))))
  if (process.platform !== 'win32') expect(await exporting.run('muse_cut_export', { project: 'drama', episode: 1 })).toMatchObject({ output: join(cutDirectory(real, 1), 'ep01-cut.mp4') })
  const { run } = await mounted({ ffprobePath: FIXTURE_PROBE_WITHOUT_DURATION, ...config }, root)
  await expect(run('muse_cut_version', { project: 'drama', episode: 1, segment: 'bad id', file: 'x.mp4' })).rejects.toThrow(/片段编号/)
  await expect(run('muse_cut_version', { project: 'drama', episode: 1, segment: 'seg:s1', file: 'missing.mp4' })).rejects.toThrow(/找不到文件/)
  const before = await readFile(cutFilePath(real, 1), 'utf8')
  await writeFile(join(project, 'new.mp4'), 'v')
  const replacement = { project: 'drama', episode: 1, segment: 'seg:s1', file: 'new.mp4' }
  const expected = { src: join(real, 'new.mp4'), ms: 10_000 }
  expect(await exporting.run('muse_cut_version', replacement)).toMatchObject({ file: expected.src, ms: expected.ms })
  expect(JSON.parse(await readFile(join(cutDirectory(real, 1), 'versions.json'), 'utf8'))).toEqual({ 'seg:s1': expected })
  expect(await readFile(cutFilePath(real, 1), 'utf8')).toBe(before)
  await expect(run('muse_cut_version', { project: 'drama', episode: 1, segment: 'seg:s1', file: 'new.mp4' })).rejects.toThrow(/时长/)
  await expect(run('muse_cut_version', { project: 'drama', episode: 1, segment: 'seg:s1', file: join(root, 'card', 'edit-card.js') })).rejects.toThrow(/项目文件夹里/)
  await writeFile(join(project, 'notes.txt'), 'not a video')
  await expect(run('muse_cut_version', { project: 'drama', episode: 1, segment: 'seg:s1', file: 'notes.txt' })).rejects.toThrow(/mp4（或 mov）/)
  // An id that the card never makes cannot become a key of the versions, not even one every object has.
  await expect(run('muse_cut_version', { project: 'drama', episode: 1, segment: '__proto__', file: 'new.mp4' })).rejects.toThrow(/片段编号/)
})

it.skipIf(process.platform === 'win32')('keeps the previous export when the new video and audio durations disagree', async () => {
  const { root, project } = await workspace()
  const real = await realpath(project)
  const output = join(cutDirectory(real, 1), 'ep01-cut.mp4')
  await mkdir(cutDirectory(real, 1), { recursive: true })
  await writeFile(cutFilePath(real, 1), JSON.stringify(cutOf(1, join(real, 'e1.mp4'))))
  await writeFile(output, 'previous export')
  const exporting = await mounted({ ffmpegPath: (await fakeFfmpeg(' T.. ass  V->V\n T.. subtitles  V->V\n')).path, ffprobePath: FIXTURE_PROBE_BAD_EXPORT }, root)
  await expect(exporting.run('muse_cut_export', { project: 'drama', episode: 1 })).rejects.toThrow(/未覆盖上一版视频/)
  expect(await readFile(output, 'utf8')).toBe('previous export')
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
  const { routes } = await mounted({ ffmpegPath: (await fakeFfmpeg(' T.. ass  V->V\n T.. subtitles  V->V\n')).path, ffprobePath: await fakeProbe() }, root)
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
  // The video is put in place by a rename, so a link where it goes is replaced and its target is not written.
  // The ASS file is never written in the project.
  const target = join(outside, 'zshrc')
  await writeFile(target, 'kept')
  await mkdir(cutDirectory(real, 1), { recursive: true })
  await symlink(target, join(cutDirectory(real, 1), 'ep01-cut.mp4'))
  expect((await ask(cutOf(1, join(real, 'e1.mp4')))).status).toBe(200)
  expect(await readFile(target, 'utf8')).toBe('kept')
  expect(await readFile(join(cutDirectory(real, 1), 'ep01-cut.mp4'), 'utf8')).toBe('video')
  expect(await readdir(cutDirectory(real, 1))).toEqual(['cut.json', 'ep01-cut.mp4'])
  // A folder that is a link is refused.
  await rm(cutDirectory(real, 2), { recursive: true, force: true })
  await symlink(outside, cutDirectory(real, 2))
  expect((await ask(cutOf(2, join(real, 'e1.mp4')))).status).toBe(500)
  expect(await readdir(outside)).toEqual(['o.mp4', 'zshrc'])
})

/** A stand-in for ffmpeg that takes its time: it logs when it starts and ends, and keeps its process id while it runs. */
async function slowFfmpeg(seconds: string): Promise<{ path: string; log: string; pid: string }> {
  const folder = await mkdtemp(join(tmpdir(), 'slow-ffmpeg-'))
  const log = join(folder, 'order.log')
  const pid = join(folder, 'pid')
  const path = join(folder, 'ffmpeg')
  // `exec` keeps the process id, so stopping the run stops the sleep itself.
  await writeFile(path, `#!/bin/sh\nif [ "$2" = "-filters" ]; then printf ' T.. xfade  V->V\\n'; exit 0; fi\necho start >> '${log}'\necho $$ > '${pid}'\n`
    + `for last; do :; done\nprintf video > "$last"\nif [ "${seconds}" = "0.4" ]; then sleep 0.4; echo end >> '${log}'; exit 0; fi\nexec sleep ${seconds}\n`)
  await chmod(path, 0o755)
  return { path, log, pid }
}

it.skipIf(process.platform === 'win32')('two exports of one episode run one after the other', async () => {
  const { root, project } = await workspace()
  const real = await realpath(project)
  const slow = await slowFfmpeg('0.4')
  const { routes } = await mounted({ ffmpegPath: slow.path, ffprobePath: await fakeProbe() }, root)
  const exportRoute = routes.get('/api/muse-cut/export') as Handler
  const cut = cutOf(1, join(real, 'e1.mp4'))
  const answers = await Promise.all([1, 2].map(async () => await exportRoute(post('/api/muse-cut/export', { sessionId: 'S1', project: 'drama', cut }))))
  expect(answers.map(answer => answer.status)).toEqual([200, 200])
  expect((await readFile(slow.log, 'utf8')).trim().split('\n')).toEqual(['start', 'end', 'start', 'end'])
})

it.skipIf(process.platform === 'win32')('unloading stops ffmpeg and returns once it has exited; nothing is put in the project after that, and nothing new starts', async () => {
  const { root, project } = await workspace()
  const real = await realpath(project)
  const slow = await slowFfmpeg('30')
  const plugin = await mounted({ ffmpegPath: slow.path, ffprobePath: await fakeProbe() }, root)
  const exportRoute = plugin.routes.get('/api/muse-cut/export') as Handler
  const cut = cutOf(1, join(real, 'e1.mp4'))
  const first = exportRoute(post('/api/muse-cut/export', { sessionId: 'S1', project: 'drama', cut }))
  const queued = exportRoute(post('/api/muse-cut/export', { sessionId: 'S1', project: 'drama', cut }))
  while ((await readFile(slow.pid, 'utf8').catch(() => '')).trim() === '') await new Promise(resolve => setTimeout(resolve, 20))
  const pid = Number((await readFile(slow.pid, 'utf8')).trim())
  await plugin.dispose()
  expect(() => process.kill(pid, 0)).toThrow()
  expect((await first).status).toBe(500)
  expect((await queued).status).toBe(500)
  expect((await readFile(slow.log, 'utf8')).trim().split('\n')).toEqual(['start'])
  expect(await readdir(cutDirectory(real, 1))).toEqual(['cut.json'])
  expect(await readdir(plugin.stagingDirectory)).toEqual([])
  // The routes and tools were taken back with the plugin.
  expect(plugin.routes.size).toBe(0)
  expect(plugin.tools.size).toBe(0)
})

it('refuses an unsupported xfade name when saving a cut', async () => {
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
  const burst = await Promise.all([3, 4, 5].map(async totalMs => await send({ ...cutOf(1, source), totalMs }, undefined)))
  const revisions = await Promise.all(burst.map(async answer => ((await answer.json()) as { revision: number }).revision))
  expect(revisions.toSorted()).toEqual([4, 5, 6])
})

it('an export saves the cut it is about to make without changing a cut that is already saved, so the card’s next edit is not a conflict', async () => {
  const { root, project } = await workspace()
  const real = await realpath(project)
  const { routes } = await mounted({ ffmpegPath: (await fakeFfmpeg(' T.. ass  V->V\n T.. subtitles  V->V\n')).path, ffprobePath: process.platform === 'win32' ? 'ffprobe' : await fakeProbe() }, root)
  const save = routes.get('/api/muse-cut/save') as Handler
  const cut = cutOf(1, join(real, 'e1.mp4'))
  expect(await (await save(post('/api/muse-cut/save', { sessionId: 'S1', project: 'drama', cut, base: 0 }))).json()).toEqual({ saved: true, revision: 1 })
  if (process.platform !== 'win32') {
    const exported = await (routes.get('/api/muse-cut/export') as Handler)(post('/api/muse-cut/export', { sessionId: 'S1', project: 'drama', cut, base: 1 }))
    expect(await exported.json()).toMatchObject({ revision: 1 })
  }
  // The card's edit after an export still starts from the revision it knows, and lands.
  expect(await (await save(post('/api/muse-cut/save', { sessionId: 'S1', project: 'drama', cut: { ...cut, totalMs: 4001 }, base: 1 }))).json()).toEqual({ saved: true, revision: 2 })
  // An export whose marks of the videos are what the cut does not have yet writes them, so that is a newer cut.
  const marked = JSON.parse(await readFile(cutFilePath(real, 1), 'utf8')) as CutState
  expect(Object.keys(marked.sources ?? {})).toEqual([join(real, 'e1.mp4')])
})

it('an edit keeps the mark of a changed video: only an export, which reads the videos, marks them as the ones the cut is for', async () => {
  const { root, project } = await workspace()
  const real = await realpath(project)
  await mkdir(join(real, 'editing'), { recursive: true })
  await mkdir(join(real, 'exports'), { recursive: true })
  await writeFile(join(real, 'editing', '01-timeline.json'), JSON.stringify({ clips: [{ shot: 1, start_us: 0, duration_us: 5_000_000 }] }))
  await writeFile(join(real, 'exports', '01.mp4'), 'finished')
  await mkdir(join(real, 'video', '01'), { recursive: true })
  await writeFile(join(real, 'video', '01', 'shot_001.mp4'), 'shot')
  const { routes } = await mounted(joinedSourceTools, root)
  const listed = async () => (await (await (routes.get('/api/muse-cut/episodes') as Handler)(get('/api/muse-cut/episodes?sessionId=S1&project=drama'))).json()) as { episodes: { video: string; stale?: string[] }[] }
  const video = ((await listed()).episodes[0] as { video: string }).video
  const save = routes.get('/api/muse-cut/save') as Handler
  await save(post('/api/muse-cut/save', { sessionId: 'S1', project: 'drama', cut: cutOf(1, video), base: 0 }))
  await writeFile(video, 'the picture was made again, and it is longer')
  expect((await listed()).episodes[0]?.stale).toEqual([video])
  // The user trims something: the mark stays the one the cut was aligned to, so the warning stays until the cut is aligned again.
  const trimmed = cutOf(1, video)
  expect(await (await save(post('/api/muse-cut/save', { sessionId: 'S1', project: 'drama', cut: { ...trimmed, totalMs: trimmed.totalMs - 500 }, base: 1 }))).json()).toEqual({ saved: true, revision: 2 })
  expect((await listed()).episodes[0]?.stale).toEqual([video])
})

it('a reset waits for the save it ran into, so the cut it puts aside is not written back after it', async () => {
  const { root, project } = await workspace()
  const real = await realpath(project)
  const { routes } = await mounted({}, root)
  const save = routes.get('/api/muse-cut/save') as Handler
  const reset = routes.get('/api/muse-cut/reset') as Handler
  const cut = cutOf(1, join(real, 'e1.mp4'))
  await save(post('/api/muse-cut/save', { sessionId: 'S1', project: 'drama', cut, base: 0 }))
  const answers = await Promise.all([
    save(post('/api/muse-cut/save', { sessionId: 'S1', project: 'drama', cut: { ...cut, totalMs: 4100 }, base: 1 })),
    reset(post('/api/muse-cut/reset', { sessionId: 'S1', project: 'drama', episode: 1 })),
  ])
  // Whichever ran first, the reset has the last word: no cut is left behind, and the card's next save starts from revision 1 again.
  // A save that ran after the reset is refused, since the revision it started from is gone.
  expect([200, 409]).toContain(answers[0]?.status)
  expect(answers[1]?.status).toBe(200)
  expect(await loadCut(cutFilePath(real, 1))).toBeUndefined()
  expect(await (await save(post('/api/muse-cut/save', { sessionId: 'S1', project: 'drama', cut, base: 0 }))).json()).toEqual({ saved: true, revision: 1 })
})

it('never hands the card the marks of videos: an old cut saved with an outside mark comes back without any', async () => {
  const { root, project } = await workspace()
  const real = await realpath(project)
  await mkdir(join(real, 'editing'), { recursive: true })
  await mkdir(join(real, 'exports'), { recursive: true })
  await writeFile(join(real, 'editing', '01-timeline.json'), JSON.stringify({ clips: [{ shot: 1, start_us: 0, duration_us: 4_000_000 }] }))
  await writeFile(join(real, 'exports', '01.mp4'), 'finished')
  await mkdir(join(real, 'video', '01'), { recursive: true })
  await writeFile(join(real, 'video', '01', 'shot_001.mp4'), 'shot')
  const { routes } = await mounted({}, root)
  const saved = cutOf(1, join(real, 'e1.mp4'))
  // A file saved before the host stopped measuring outside files, with marks that must not travel.
  await mkdir(cutDirectory(real, 1), { recursive: true })
  await writeFile(cutFilePath(real, 1), JSON.stringify({ ...saved, revision: 1, sources: { '/etc/hosts': '294:1', [join(real, 'e1.mp4')]: '1:1' } }))
  const listed = await (await (routes.get('/api/muse-cut/episodes') as Handler)(get('/api/muse-cut/episodes?sessionId=S1&project=drama'))).json() as { episodes: { cut?: CutState }[] }
  expect(listed.episodes[0]?.cut?.sources).toBeUndefined()
  expect(JSON.stringify(listed)).not.toContain('/etc/hosts')
  // The conflict answer carries the cut on disk the same way.
  const conflict = await (routes.get('/api/muse-cut/save') as Handler)(post('/api/muse-cut/save', { sessionId: 'S1', project: 'drama', cut: saved, base: 9 }))
  expect(conflict.status).toBe(409)
  const body = await conflict.json() as { cut?: CutState }
  expect(body.cut?.sources).toBeUndefined()
  expect(JSON.stringify(body)).not.toContain('/etc/hosts')
})

it('saves a cut whose segment names a path the filesystem cannot answer for, and says which one it could not measure', async () => {
  const { root, project } = await workspace()
  const real = await realpath(project)
  await mkdir(join(real, 'loopdir'), { recursive: true })
  await symlink(join(real, 'loopdir', 'self'), join(real, 'loopdir', 'self')).catch(() => undefined)
  const { routes } = await mounted({}, root)
  const save = routes.get('/api/muse-cut/save') as Handler
  const good = cutOf(1, join(real, 'e1.mp4'))
  const withBad = (src: string) => ({ ...good, segments: [...good.segments, { ...(good.segments[0] as object), id: 'seg:bad', segment: 'seg:bad', src, startMs: 9000, ms: 1000 }] })
  // A NUL cannot be a path at all; a link that points at itself cannot be resolved. Neither is a reason to lose the whole edit.
  let base = 0
  for (const src of [`${real}/a\u0000b.mp4`, join(real, 'loopdir', 'self', 'x.mp4'), join(real, 'away', 'x.mp4')]) {
    const answer = await save(post('/api/muse-cut/save', { sessionId: 'S1', project: 'drama', cut: withBad(src), base }))
    expect(answer.status, src).toBe(200)
    const body = await answer.json() as { saved: boolean; revision: number; unmeasured?: { src: string; reason: string }[] }
    expect(body.saved).toBe(true)
    if (body.unmeasured !== undefined) expect(body.unmeasured.map(entry => entry.src)).toContain(src)
    base = body.revision
  }
  const written = JSON.parse(await readFile(cutFilePath(real, 1), 'utf8')) as CutState
  expect(written.segments.map(segment => segment.id)).toContain('seg:bad')
  expect(Object.keys(written.sources ?? {})).toEqual([join(real, 'e1.mp4')])
})

it('never looks at a file outside the project for a cut: no size or time of it is kept, sent or compared', async () => {
  const { root, project } = await workspace()
  const real = await realpath(project)
  const outside = await mkdtemp(join(tmpdir(), 'muse-cut-outside-'))
  const outsideVideo = join(outside, 'outside.mp4')
  await writeFile(outsideVideo, 'twelve bytes')
  await symlink(outsideVideo, join(real, 'link.mp4'))
  await mkdir(join(real, 'editing'), { recursive: true })
  await mkdir(join(real, 'exports'), { recursive: true })
  await writeFile(join(real, 'editing', '01-timeline.json'), JSON.stringify({ clips: [{ shot: 1, start_us: 0, duration_us: 4_000_000 }] }))
  await writeFile(join(real, 'exports', '01.mp4'), 'finished')
  await mkdir(join(real, 'video', '01'), { recursive: true })
  await writeFile(join(real, 'video', '01', 'shot_001.mp4'), 'shot')
  const { routes } = await mounted(joinedSourceTools, root)
  const segment = (id: string, src: string) => ({
    id, segment: id, src, srcInMs: 0, srcOutMs: 1000, episodeFromMs: 0, startMs: 0, ms: 1000, volume: 1,
  })
  const cut = { ...cutOf(1), totalMs: 3000, segments: [
    segment('seg:s1', join(real, 'e1.mp4')),
    { ...segment('seg:s2', outsideVideo), startMs: 1000 },
    { ...segment('seg:s3', join(real, 'link.mp4')), startMs: 2000 },
  ] }
  expect((await (routes.get('/api/muse-cut/save') as Handler)(post('/api/muse-cut/save', { sessionId: 'S1', project: 'drama', cut }))).status).toBe(200)
  // Only the project's own file has a mark in cut.json.
  const saved = JSON.parse(await readFile(cutFilePath(real, 1), 'utf8')) as CutState
  expect(Object.keys(saved.sources ?? {})).toEqual([join(real, 'e1.mp4')])
  // A cut.json written by hand with marks for outside files: they are not compared, so the card learns nothing of them.
  await writeFile(cutFilePath(real, 1), JSON.stringify({ ...saved, sources: { [outsideVideo]: '1:1', [join(real, 'link.mp4')]: '1:1', [join(real, 'gone.mp4')]: '1:1' } }))
  const listed = await (await (routes.get('/api/muse-cut/episodes') as Handler)(get('/api/muse-cut/episodes?sessionId=S1&project=drama'))).json() as { episodes: { stale?: string[] }[] }
  expect(listed.episodes[0]?.stale).toEqual([join(real, 'gone.mp4')])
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
  const { routes } = await mounted(joinedSourceTools, root)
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
