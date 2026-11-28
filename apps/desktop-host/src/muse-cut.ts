/**
 * The edit card of the chat: the tools Muse calls and the routes the card calls.
 *
 * `muse_cut_card` shows the card for a project; the card lists the finished episodes, lets the person trim, reorder and delete
 * segments, change subtitle lines and transitions, and asks for a segment to be made again. `muse_cut_export` writes the video of an
 * edited episode, `muse_cut_version` registers a video that replaces a segment. The card reads and saves through
 * `/api/muse-cut/*`; its picture comes from `/api/video`.
 *
 * @module
 */
import { spawn } from 'node:child_process'
import { readFile, realpath, stat } from 'node:fs/promises'
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-session-persistence'
import { SessionId } from '@deepseek-ai/dsh-session'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { DEFAULT_DELIVERY } from '@deepseek-ai/dsh-tool-episode-render/delivery'
import z from '@deepseek-ai/schemastery'
import { buildExportPlan, runExport, type Delivery } from './muse-cut-export.ts'
import { addVersion, cutDirectory, cutFilePath, listEpisodes, spawnFfmpeg, type EpisodeView } from './muse-cut-project.ts'
import { filmstripOf, probeVideo, waveformOf, type PreviewTools } from './muse-cut-preview.ts'
import { fingerprintOf } from './muse-cut-files.ts'
import { CutConflict, cutFrom, loadCut, saveCut, setCutAside, type CutState } from './muse-cut-state.ts'

/** Deployment-owned media tools, fonts and the folder of the built card. */
export interface Config {
  /** ffmpeg executable; defaults to `DSH_FFMPEG_PATH`, then `ffmpeg` from `PATH`. */
  readonly ffmpegPath?: string
  /** ffprobe executable; defaults to `DSH_FFPROBE_PATH`, then `ffprobe` from `PATH`. */
  readonly ffprobePath?: string
  /** Directory libass resolves the subtitle font from; `MUSE_FONTS_DIR`, then `C:/Windows/Fonts` (as the renderer) when not given. */
  readonly fontsDir?: string
  /** ASS subtitle font family; defaults to `MUSE_SUBTITLE_FONT_FAMILY`, then SimHei. */
  readonly subtitleFontFamily?: string
  /** ASS watermark font family; defaults to Microsoft YaHei. */
  readonly watermarkFontFamily?: string
  /** Folder holding `edit-card.js` and `edit-card.css`; `MUSE_CUT_CARD_DIR`, then `muse-cut-card` in the Desktop Host package. */
  readonly cardDirectory?: string
}

/** Reject an empty setting before the tools are registered. */
export const Config: z<Config> = z.object({
  ffmpegPath: z.string().min(1), ffprobePath: z.string().min(1), fontsDir: z.string().min(1),
  subtitleFontFamily: z.string().min(1).max(128), watermarkFontFamily: z.string().min(1).max(128), cardDirectory: z.string().min(1),
})

/** Loader identity of the edit card. */
export const name = 'muse-cut'
/** The tool registry, the routes of the connection and the sessions that name a workspace. */
export const inject = ['tools', 'connection', 'sessionPersistence']

const ASSETS: Readonly<Record<string, string>> = { 'edit-card.js': 'text/javascript; charset=utf-8', 'edit-card.css': 'text/css; charset=utf-8' }
const NO_STORE = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }

/**
 * Resolve a project folder and keep it inside the workspace of the session.
 * @param workspace - The working directory of the session.
 * @param project - The folder the card was made for; the workspace itself when not given.
 * @returns The real absolute path of the project.
 * @throws When the folder is outside the workspace or is not a folder.
 */
export async function projectIn(workspace: string, project: string | undefined): Promise<string> {
  const root = await realpath(workspace)
  const target = await realpath(resolve(workspace, project ?? '.'))
  const inside = relative(root, target)
  if (inside.startsWith('..') || isAbsolute(inside)) throw new Error('这个项目文件夹在会话的工作区之外')
  if (!(await stat(target)).isDirectory()) throw new Error('项目路径不是文件夹')
  return target
}

/** The delivery geometry the episode was prepared with, or the product default. */
async function deliveryOf(project: string, episode: number): Promise<Delivery> {
  const timeline = await readFile(join(project, 'editing', `${String(episode).padStart(2, '0')}-timeline.json`), 'utf8').then(text => JSON.parse(text.replace(/^\uFEFF/u, '')) as unknown, () => undefined)
  const found = typeof timeline === 'object' && timeline !== null && 'delivery' in timeline ? (timeline as { delivery?: Partial<Delivery> }).delivery : undefined
  const ok = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0
  if (found === undefined || !ok(found.width) || !ok(found.height) || !ok(found.fps)) return DEFAULT_DELIVERY
  return { width: found.width, height: found.height, fps: found.fps }
}

/** Whether an ffmpeg can burn subtitles: it needs the `ass` filter, which comes with libass. */
async function canBurn(ffmpeg: string): Promise<boolean> {
  return await new Promise<boolean>((done) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-filters'], { stdio: ['ignore', 'pipe', 'ignore'], signal: AbortSignal.timeout(15_000) })
    let out = ''
    child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString() })
    child.on('error', () => { done(false) })
    child.on('close', () => { done(/\bass\b/u.test(out) && /\bsubtitles\b/u.test(out)) })
  })
}

/** What an export wrote. */
export interface ExportResult {
  readonly output: string
  readonly durationMs: number
  /** What the person should know: transitions that were approximated, subtitles that could not be burned. */
  readonly notes: readonly string[]
}

/** Videos the edit card reads and registers. ffmpeg is told to read them as mp4 files, so only these containers are accepted. */
const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set(['.mp4', '.m4v', '.mov'])

/**
 * Check that every video a cut reads is a video file of the project.
 *
 * `cut.json` can be written by anyone who can write in the project, so a source is not trusted: it must be an absolute path that
 * leads, links followed, to an mp4 file inside the project folder. The cut that comes back names the real paths.
 * @param project - Absolute project root.
 * @param cut - The cut to export.
 * @returns The same cut with the real path of each source.
 * @throws When a source is not a video file of the project.
 */
export async function withProjectSources(project: string, cut: CutState): Promise<CutState> {
  const real = new Map<string, string>()
  for (const source of new Set(cut.segments.map(segment => segment.src))) {
    if (!isAbsolute(source)) throw new Error(`${source} is not an absolute path of a video of the project`)
    const file = await realpath(source).catch(() => { throw new Error(`${source} was not found`) })
    const inside = relative(project, file)
    if (inside.startsWith('..') || isAbsolute(inside)) throw new Error(`${source} is outside the project`)
    if (!(await stat(file)).isFile() || !VIDEO_EXTENSIONS.has(extname(file).toLowerCase())) throw new Error(`${source} is not an mp4 file`)
    real.set(source, file)
  }
  return { ...cut, segments: cut.segments.map(segment => ({ ...segment, src: real.get(segment.src) ?? segment.src })) }
}

/**
 * Write the video of an edited episode.
 * @param project - Absolute project root.
 * @param cut - The edit state of the episode.
 * @param config - ffmpeg, fonts and where they are.
 * @param signal - Stops the export.
 * @returns The file and what to tell the person.
 */
export async function exportCut(project: string, cut: CutState, config: Config, signal?: AbortSignal): Promise<ExportResult> {
  const ffmpeg = config.ffmpegPath ?? process.env['DSH_FFMPEG_PATH'] ?? 'ffmpeg'
  const burn = await canBurn(ffmpeg)
  const output = join(cutDirectory(project, cut.episode), `ep${String(cut.episode).padStart(2, '0')}-cut.mp4`)
  const subtitle = config.subtitleFontFamily ?? process.env['MUSE_SUBTITLE_FONT_FAMILY'] ?? 'SimHei'
  const plan = buildExportPlan(await withProjectSources(project, cut), {
    output, burn, ffmpeg, delivery: await deliveryOf(project, cut.episode),
    fonts: { subtitle, watermark: config.watermarkFontFamily ?? 'Microsoft YaHei', dir: config.fontsDir ?? process.env['MUSE_FONTS_DIR'] ?? 'C:/Windows/Fonts' },
  })
  await runExport(plan, { root: project, ffmpeg, ...(signal === undefined ? {} : { signal }) })
  return { output, durationMs: plan.expectedMs, notes: [...plan.notes, ...(burn ? [] : ['字幕和水印没有烧进去：这台电脑的 ffmpeg 没有 libass'])] }
}

/** What the card sends to save or export a cut. */
interface SaveBody {
  readonly sessionId?: string
  readonly project?: string
  readonly cut?: unknown
  /** The revision the cut was made from. */
  readonly base?: unknown
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const json = (value: unknown, status = 200): Response => Response.json(value, { status, headers: NO_STORE })
const refuse = (status: number, message: string): Response => json({ error: message }, status)

/**
 * Register the tools and routes of the edit card.
 * @param ctx - Profile scope with the tool registry and the connection.
 * @param config - Media tools, fonts and the folder of the built card.
 */
export function apply(ctx: Context, config: Config): void {
  const cardDirectory = config.cardDirectory ?? process.env['MUSE_CUT_CARD_DIR'] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'muse-cut-card')
  const ffmpegPath = config.ffmpegPath ?? process.env['DSH_FFMPEG_PATH'] ?? 'ffmpeg'
  const ffprobePath = config.ffprobePath ?? process.env['DSH_FFPROBE_PATH'] ?? 'ffprobe'
  // Everything that runs ffmpeg stops when the plugin goes away.
  const stopped = new AbortController()
  ctx.effect(() => () => { stopped.abort(new Error('muse-cut was unloaded')) }, 'muse-cut: stop running ffmpeg')
  const previews = new Map<string, Promise<unknown>>()
  const exporting = new Map<string, Promise<unknown>>()
  /** Exports of one episode run one after the other, so two cannot write the same video at once. */
  const exportInTurn = async (project: string, cut: CutState, signal: AbortSignal | undefined): Promise<ExportResult> => {
    const key = `${project}\0${String(cut.episode)}`
    const before = exporting.get(key) ?? Promise.resolve()
    const stop = signal === undefined ? stopped.signal : AbortSignal.any([signal, stopped.signal])
    const work = before.catch(() => undefined).then(() => exportCut(project, cut, config, stop))
    exporting.set(key, work)
    try { return await work } finally { if (exporting.get(key) === work) exporting.delete(key) }
  }
  const saving = new Map<string, Promise<unknown>>()
  /** Saves of one cut run one after the other, since the revision is read before it is written. */
  const saveInTurn = async (project: string, cut: unknown, base: unknown): Promise<CutState> => {
    const checked = cutFrom(cut)
    const path = cutFilePath(project, checked.episode)
    const before = saving.get(path) ?? Promise.resolve()
    const work = before.catch(() => undefined).then(async () => {
      const sources: Record<string, string> = {}
      for (const file of new Set(checked.segments.map(segment => segment.src))) {
        const key = await fingerprintOf(file).catch(() => undefined)
        if (key !== undefined) sources[file] = key
      }
      return await saveCut(project, path, checked, { sources, ...typeof base === 'number' ? { base } : {} })
    })
    saving.set(path, work)
    try { return await work } finally { if (saving.get(path) === work) saving.delete(path) }
  }
  const conflictOf = (error: CutConflict): Response => json({ error: 'conflict', conflict: true, revision: error.revision, cut: error.current }, 409)
  const reading = new Map<string, Promise<EpisodeView[]>>()
  /** Episodes of one project; a second request while one runs shares it, because joining the pictures takes a while. */
  const episodesOf = (project: string): Promise<EpisodeView[]> => {
    const join = spawnFfmpeg(ffmpegPath, stopped.signal)
    const running = reading.get(project) ?? listEpisodes(project, join).finally(() => { reading.delete(project) })
    reading.set(project, running)
    return running
  }
  const workspaceOf = async (sessionId: string | null, signal: AbortSignal): Promise<string | undefined> => {
    if (sessionId === null || sessionId === '' || sessionId.length > 256) return undefined
    return (await ctx.sessionPersistence.stat(SessionId(sessionId), { signal }))?.header.cwd || undefined
  }
  const projectOfRequest = async (sessionId: string | null, project: string | null, signal: AbortSignal): Promise<string | Response> => {
    const workspace = await workspaceOf(sessionId, signal)
    if (workspace === undefined) return refuse(404, 'session not found')
    try { return await projectIn(workspace, project ?? undefined) } catch (error) { return refuse(403, messageOf(error)) }
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/muse-cut/asset', methods: ['GET'], requestBody: 'buffered',
    fetch: async (request) => {
      const file = new URL(request.url).searchParams.get('name') ?? ''
      const type = ASSETS[file]
      if (type === undefined) return refuse(404, 'unknown file')
      try { return new Response(await readFile(join(cardDirectory, file)), { headers: { ...NO_STORE, 'content-type': type } }) } catch { return refuse(404, 'the edit card is not installed') }
    },
  }), 'muse-cut: /api/muse-cut/asset')

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/muse-cut/episodes', methods: ['GET'], requestBody: 'buffered',
    fetch: async (request) => {
      const url = new URL(request.url)
      const project = await projectOfRequest(url.searchParams.get('sessionId'), url.searchParams.get('project'), request.signal)
      if (project instanceof Response) return project
      return json({ project, episodes: (await episodesOf(project)).map(episode => ({
        number: episode.number, state: episode.state, shots: episode.shots, cues: episode.cues, video: episode.source, cut: episode.cut,
        versions: episode.versions, ...episode.problem === undefined ? {} : { problem: episode.problem },
        ...episode.stale === undefined ? {} : { stale: episode.stale },
      })) })
    },
  }), 'muse-cut: /api/muse-cut/episodes')

  const previewTools = (project: string): PreviewTools => ({
    ffmpeg: ffmpegPath, ffprobe: ffprobePath, root: project, cacheDirectory: join(project, 'exports', 'cut', '.preview'), running: previews, signal: stopped.signal,
  })
  /** The video a preview is asked for: a file inside the project. */
  const previewFile = async (project: string, path: string | null): Promise<string | Response> => {
    if (path === null || path === '' || path.includes('\0')) return refuse(400, 'path required')
    const file = await realpath(resolve(project, path)).catch(() => undefined)
    if (file === undefined) return refuse(404, 'not found')
    const inside = relative(project, file)
    if (inside.startsWith('..') || isAbsolute(inside)) return refuse(403, 'the video is outside the project')
    return (await stat(file)).isFile() ? file : refuse(403, 'not a file')
  }
  for (const kind of ['filmstrip', 'waveform'] as const) {
    ctx.effect(() => ctx.connection.fetch.register({
      path: `/api/muse-cut/${kind}`, methods: ['GET'], requestBody: 'buffered',
      fetch: async (request) => {
        const url = new URL(request.url)
        const project = await projectOfRequest(url.searchParams.get('sessionId'), url.searchParams.get('project'), request.signal)
        if (project instanceof Response) return project
        const file = await previewFile(project, url.searchParams.get('path'))
        if (file instanceof Response) return file
        try {
          if (kind === 'waveform') return json(await waveformOf(file, previewTools(project)))
          return new Response(await readFile(await filmstripOf(file, previewTools(project))), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=300', 'x-content-type-options': 'nosniff' } })
        } catch (error) { return refuse(500, messageOf(error)) }
      },
    }), `muse-cut: /api/muse-cut/${kind}`)
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/muse-cut/save', methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => {
      const body = await request.json().catch(() => undefined) as SaveBody | undefined
      const project = await projectOfRequest(body?.sessionId ?? null, body?.project ?? null, request.signal)
      if (project instanceof Response) return project
      try {
        const saved = await saveInTurn(project, body?.cut, body?.base)
        return json({ saved: true, revision: saved.revision })
      } catch (error) {
        if (error instanceof CutConflict) return conflictOf(error)
        return refuse(400, messageOf(error))
      }
    },
  }), 'muse-cut: /api/muse-cut/save')

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/muse-cut/reset', methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => {
      const body = await request.json().catch(() => undefined) as { sessionId?: string; project?: string; episode?: unknown } | undefined
      const project = await projectOfRequest(body?.sessionId ?? null, body?.project ?? null, request.signal)
      if (project instanceof Response) return project
      if (typeof body?.episode !== 'number' || !Number.isInteger(body.episode) || body.episode < 1) return refuse(400, 'episode required')
      try {
        return json({ reset: await setCutAside(project, cutFilePath(project, body.episode)) })
      } catch (error) { return refuse(500, messageOf(error)) }
    },
  }), 'muse-cut: /api/muse-cut/reset')

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/muse-cut/export', methods: ['POST'], requestBody: 'buffered',
    fetch: async (request) => {
      const body = await request.json().catch(() => undefined) as SaveBody | undefined
      const project = await projectOfRequest(body?.sessionId ?? null, body?.project ?? null, request.signal)
      if (project instanceof Response) return project
      try {
        const saved = await saveInTurn(project, body?.cut, body?.base)
        return json({ ...await exportInTurn(project, saved, request.signal), revision: saved.revision })
      } catch (error) {
        if (error instanceof CutConflict) return conflictOf(error)
        return refuse(500, messageOf(error))
      }
    },
  }), 'muse-cut: /api/muse-cut/export')

  const resolveProject = async (cwd: string | undefined, project: string | undefined): Promise<string> => {
    if (cwd === undefined) throw new ToolArgsError(['这个会话没有工作区，无法确定项目。'])
    return await projectIn(cwd, project).catch((error: unknown) => { throw new ToolArgsError([messageOf(error)]) })
  }

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'muse_cut_card',
    description: '在聊天里显示剪辑卡片：左边是已做好的集数（新做好的集会自动加进来），右边是选中那一集的剪辑：裁剪、调序、删除片段，改字幕文字和时间，加转场，选一段重新生成，导出成片。'
      + '短剧项目里第一集做好后调用一次即可，后面的集会自己出现在列表里；已经显示过的卡片不必重复调用。project 默认是当前工作区；episode 指定先显示哪一集。',
    parameters: {
      project: { type: 'string', description: '短剧项目文件夹（含 editing/、exports/）；默认当前工作区。' },
      episode: { type: 'integer', description: '先显示的集号；默认第一集已做好的。' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }],
      presentationMeta: (_args, result) => ({ kind: 'muse_cut_card', project: result['project'] ?? null, ...typeof result['episode'] === 'number' ? { episode: result['episode'] } : {} }),
    },
    execute: async (args, exec) => {
      const project = await resolveProject(exec.agent?.session.header.cwd, args.project)
      const episodes = await listEpisodes(project)
      const numbers = (state: EpisodeView['state']): number[] => episodes.filter(episode => episode.state === state).map(episode => episode.number)
      return { project, ...args.episode === undefined ? {} : { episode: args.episode }, ready: numbers('done'), making: numbers('make') }
    },
  })), 'muse-cut: muse_cut_card')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'muse_cut_export',
    description: '把剪辑卡片里剪好的一集导出成 MP4（字幕、水印烧进画面，转场按剪辑保存的样子做）。卡片里的「导出」按钮做同一件事；用户在对话里说「导出第 N 集」时用这个。'
      + '返回成片路径和需要告诉用户的提示（用了近似的转场、字幕没烧进去等）。还没在卡片里剪过的集没有可导出的剪辑，成片就是 exports/NN.mp4。',
    parameters: {
      project: { type: 'string', description: '短剧项目文件夹；默认当前工作区。' },
      episode: { type: 'integer', required: true, description: '集号。' },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] },
    execute: async (args, exec) => {
      const project = await resolveProject(exec.agent?.session.header.cwd, args.project)
      const cut = await loadCut(cutFilePath(project, args.episode))
      if (cut === undefined) throw new ToolArgsError([`第 ${String(args.episode)} 集还没有在剪辑卡片里保存过剪辑；成片就是 exports/${String(args.episode).padStart(2, '0')}.mp4。`])
      const { output, durationMs, notes } = await exportInTurn(project, cut, exec.signal)
      return { output, durationMs, notes: [...notes] }
    },
  })), 'muse-cut: muse_cut_export')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'muse_cut_version',
    description: '把重新生成好的片段视频登记给剪辑卡片，卡片会把这一段换成新版本。重新生成并下载完成后调用。segment 是卡片请求里给的片段编号（如 seg:s3）；'
      + '新视频必须正好是这一段的画面和声音（从 0 秒开始，时长就是它的长度）。',
    parameters: {
      project: { type: 'string', description: '短剧项目文件夹；默认当前工作区。' },
      episode: { type: 'integer', required: true, description: '集号。' },
      segment: { type: 'string', required: true, description: '片段编号，形如 seg:s3。' },
      file: { type: 'string', required: true, description: '新视频文件路径（项目内）。' },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] },
    execute: async (args, exec) => {
      const project = await resolveProject(exec.agent?.session.header.cwd, args.project)
      if (!/^seg:[\w:-]{1,64}$/u.test(args.segment)) throw new ToolArgsError(['segment 应是卡片给出的片段编号，如 seg:s3。'])
      const file = await realpath(resolve(project, args.file)).catch(() => { throw new ToolArgsError([`找不到文件 ${args.file}。`]) })
      const inside = relative(project, file)
      if (inside.startsWith('..') || isAbsolute(inside)) throw new ToolArgsError(['新视频必须在项目文件夹里。'])
      if (!VIDEO_EXTENSIONS.has(extname(file).toLowerCase())) throw new ToolArgsError(['新视频必须是 mp4（或 mov）文件。'])
      const probe = await probeVideo(file, ffprobePath, stopped.signal).catch((error: unknown) => {
        throw new ToolArgsError([messageOf(error)])
      })
      const ms = probe.durationMs
      await addVersion(project, args.episode, args.segment, { src: file, ms })
      return { episode: args.episode, segment: args.segment, file, ms }
    },
  })), 'muse-cut: muse_cut_version')
}
