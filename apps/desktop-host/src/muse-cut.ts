/**
 * Native tools for saved cuts and the optional chat editor.
 *
 * `muse_cut_card` shows the card for a project; the card lists the finished episodes, lets the person trim, reorder and delete
 * segments, change subtitle lines and transitions, and asks for a segment to be made again. `muse_cut_export` writes the video of an
 * edited episode, `muse_cut_version` registers a video that replaces a segment. The card reads and saves through
 * `/api/muse-cut/*`; its picture comes from `/api/video`.
 *
 * ffmpeg runs in the host on files the Agent can change. It reads only mp4 and mov files from the
 * disk, writes only in a folder of the host's own (`stagingDirectory`), and every run stops when the plugin goes away; the
 * plugin's disposer returns once every process it started has exited.
 *
 * @module
 */
import fs from 'node:fs'
import { mkdir, readFile, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type { ConnectionFetchRoute } from '@deepseek-ai/dsh-client-connection'
import { draftDirectory } from '@deepseek-ai/dsh-drama-settings/draft-directory'
import { dshCachePath } from '@deepseek-ai/dsh-home-paths'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-session-persistence'
import { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/dsh-tool-jubian'
import { defineTool, ToolArgsError, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import z from '@deepseek-ai/schemastery'
import * as jianyingDraft from './jianying-draft.ts'
import { buildExportPlan, runExport } from './muse-cut-export.ts'
import { deliveryOf, VIDEO_EXTENSIONS, withProjectSources } from './muse-cut-sources.ts'
import {
  addVersion, cutDirectory, cutFilePath, listEpisodes, projectIn, SEGMENT_ID, spawnFfmpeg,
  type EpisodeView, type GenerationRecord, type MeasureVideo,
} from './muse-cut-project.ts'
import { filmstripOf, probeVideo, waveformOf, type PreviewTools } from './muse-cut-preview.ts'
import { inPrivateFolder, isInside, moveIntoProject, projectFingerprint } from './muse-cut-files.ts'
import { runMedia, type RunBounds } from './muse-cut-run.ts'
import { serveSound, SoundLibrary, type SoundKind } from './muse-cut-sounds.ts'
import { CutConflict, cutFrom, loadCut, saveCut, setCutAside, type CutState } from './muse-cut-state.ts'
import { draftTextNotes } from './muse-cut-jianying.ts'
import { clipDownloader, linkedEpisodes, linkedVideoProject, linkVideoProject, type VideoProjectReader } from './muse-cut-video-project.ts'
import { ShotVersionChooser, shotVersions, streamShotVersion } from './muse-cut-versions.ts'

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
  /**
   * Folder holding the card bundles, `shot-card.js` and `shot-card.css` (and the earlier `edit-card.*`); `MUSE_CUT_CARD_DIR`, then
   * a separately built `muse-cut-card` directory next to `lib`. Desktop excludes these files and disables the card.
   */
  readonly cardDirectory?: string
  /**
   * Set to false to omit the editor tool and all its HTTP routes while retaining native export and version tools.
   * By default the editor loads only when both shot-card files are available. True or an explicit directory requires both files.
   */
  readonly cardEnabled?: boolean
  /**
   * Folder of the host where ffmpeg writes before a file is moved into the project; `muse-cut` in the harness cache folder when not
   * given. It must lie outside every folder the Bot may write (the workspace of the session, its extra folders, `/tmp` and the temp
   * folder): ffmpeg follows a link at the name it writes. A folder inside the workspace, the deployment's extra writable folders, `/tmp`
   * or the temp folder is refused when the card or a tool is used; a folder granted to one session while it runs is not checked.
   */
  readonly stagingDirectory?: string
  /** Longest an export may run, in milliseconds; 30 minutes when not given. */
  readonly exportTimeoutMs?: number
  /** Longest the joining of the shot videos of one episode may run, in milliseconds; 10 minutes when not given. */
  readonly joinTimeoutMs?: number
  /**
   * Longest one run of ffprobe, or of ffmpeg for a strip of frames, the peaks of the sound or its list of filters, may take;
   * 2 minutes when not given.
   */
  readonly previewTimeoutMs?: number
  /** The settings of `jianying_draft`, with which the card's 导出剪映草稿 builds a draft; without them the card offers no draft. */
  readonly draft?: jianyingDraft.Config | undefined
  /** Address of the music library's `catalog.json`; without it the card offers no music to pick. */
  readonly musicCatalogUrl?: string
  /** Address of the sound-effect library's `catalog.json`; without it the card offers no sound effects to pick. */
  readonly effectsCatalogUrl?: string
}

const timeout = (): z<number> => z.number().step(1).min(1000).max(24 * 60 * 60 * 1000)

/** Reject an empty setting before the tools are registered. */
export const Config: z<Config> = z.object({
  ffmpegPath: z.string().min(1), ffprobePath: z.string().min(1), fontsDir: z.string().min(1),
  subtitleFontFamily: z.string().min(1).max(128), watermarkFontFamily: z.string().min(1).max(128), cardDirectory: z.string().min(1),
  cardEnabled: z.boolean(),
  stagingDirectory: z.string().min(1), exportTimeoutMs: timeout(), joinTimeoutMs: timeout(), previewTimeoutMs: timeout(),
  draft: z.union([z.const(undefined), jianyingDraft.Config]),
  musicCatalogUrl: z.string().pattern(/^https:\/\//u), effectsCatalogUrl: z.string().pattern(/^https:\/\//u),
})

/** Every setting of the plugin, with what was not given filled in. */
export interface Settings {
  readonly ffmpeg: string
  readonly ffprobe: string
  readonly fontsDir: string
  readonly subtitleFontFamily: string
  readonly watermarkFontFamily: string
  readonly cardDirectory: string
  readonly stagingDirectory: string
  readonly exportTimeoutMs: number
  readonly joinTimeoutMs: number
  readonly previewTimeoutMs: number
  /** The catalog address of each library the card offers. */
  readonly catalogs: Readonly<Partial<Record<SoundKind, string>>>
}

/**
 * Fill in the settings that were not given, from the environment and the product defaults.
 * @param config - The settings of the plugin.
 * @returns All settings.
 */
export function resolveSettings(config: Config): Settings {
  return {
    ffmpeg: config.ffmpegPath ?? process.env['DSH_FFMPEG_PATH'] ?? 'ffmpeg',
    ffprobe: config.ffprobePath ?? process.env['DSH_FFPROBE_PATH'] ?? 'ffprobe',
    fontsDir: config.fontsDir ?? process.env['MUSE_FONTS_DIR'] ?? 'C:/Windows/Fonts',
    subtitleFontFamily: config.subtitleFontFamily ?? process.env['MUSE_SUBTITLE_FONT_FAMILY'] ?? 'SimHei',
    watermarkFontFamily: config.watermarkFontFamily ?? 'Microsoft YaHei',
    cardDirectory: config.cardDirectory ?? process.env['MUSE_CUT_CARD_DIR'] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'muse-cut-card'),
    stagingDirectory: config.stagingDirectory ?? dshCachePath('muse-cut'),
    exportTimeoutMs: config.exportTimeoutMs ?? 30 * 60 * 1000,
    joinTimeoutMs: config.joinTimeoutMs ?? 10 * 60 * 1000,
    previewTimeoutMs: config.previewTimeoutMs ?? 2 * 60 * 1000,
    catalogs: {
      ...config.musicCatalogUrl === undefined ? {} : { bgm: config.musicCatalogUrl },
      ...config.effectsCatalogUrl === undefined ? {} : { sfx: config.effectsCatalogUrl },
    },
  }
}

/** Loader identity of the edit card. */
export const name = 'muse-cut'
/** The tool registry, the routes of the connection and the sessions that name a workspace. */
export const inject = ['tools', 'connection', 'sessionPersistence']

// The shot card is the one the chat loads; the earlier edit card stays served for a page that still asks for it.
const ASSETS: Readonly<Record<string, string>> = {
  'shot-card.js': 'text/javascript; charset=utf-8', 'shot-card.css': 'text/css; charset=utf-8',
  'edit-card.js': 'text/javascript; charset=utf-8', 'edit-card.css': 'text/css; charset=utf-8',
}
const NO_STORE = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }

/** Check the two files the chat loads before registering any effects. Legacy edit-card files are optional. */
function shouldRegisterEditor(config: Config, directory: string): boolean {
  if (config.cardEnabled === false) return false
  const required = config.cardEnabled === true || config.cardDirectory !== undefined || process.env['MUSE_CUT_CARD_DIR'] !== undefined
  for (const asset of ['shot-card.js', 'shot-card.css']) {
    let cause: unknown
    try {
      const path = join(directory, asset)
      const file = directory === '' ? undefined : fs.statSync(path)
      if (file?.isFile() && file.size > 0) {
        fs.accessSync(path, fs.constants.R_OK)
        continue
      }
    } catch (error) {
      cause = error
    }
    if (!required) return false
    throw new HarnessError(`The Muse cut editor requires a readable, non-empty ${asset}. Set cardDirectory to the built card folder or disable cardEnabled.`,
      'MUSE_CUT_CARD_UNAVAILABLE', { cause })
  }
  return true
}

/**
 * Whether an ffmpeg can burn subtitles: it needs the `ass` filter, which comes with libass.
 * @param ffmpeg - The executable.
 * @param limits - What stops the check and how long it may take.
 * @returns Whether the filters are there.
 * @throws {MediaRunError} When ffmpeg cannot list its filters, so an export never leaves the subtitles out because of a slow machine.
 */
async function canBurn(ffmpeg: string, limits: RunBounds): Promise<boolean> {
  const filters = (await runMedia(ffmpeg, ['-hide_banner', '-filters'], { ...limits, stdoutBytes: 4 * 1024 * 1024 })).toString()
  return /\bass\b/u.test(filters) && /\bsubtitles\b/u.test(filters)
}

/** What an export wrote. */
export interface ExportResult {
  readonly output: string
  readonly durationMs: number
  /** What the person should know: transitions that were approximated, segments whose video is short, subtitles that could not be burned. */
  readonly notes: readonly string[]
}

/**
 * Write the video of an edited episode. ffmpeg writes it, with its ASS file, in a new folder of `settings.stagingDirectory`, and
 * the video is then moved to `exports/cut/epNN/epNN-cut.mp4`.
 * @param project - Absolute project root.
 * @param cut - The edit state of the episode.
 * @param settings - ffmpeg, ffprobe, fonts, the host's folder and the time limits.
 * @param signal - Stops the export; nothing is moved into the project after it fires.
 * @returns The file, its probed container duration and what to tell the person.
 * @throws When a source is not a video of the project, a segment starts after the end of its video, or ffmpeg fails, is stopped or
 *   runs too long, or the exported audio and video durations cannot be reconciled with the cut.
 */
export async function exportCut(project: string, cut: CutState, settings: Settings, signal?: AbortSignal): Promise<ExportResult> {
  const output = join(cutDirectory(project, cut.episode), `ep${String(cut.episode).padStart(2, '0')}-cut.mp4`)
  const checked = await withProjectSources(project, cut)
  const short = { signal, timeoutMs: settings.previewTimeoutMs }
  const sourceMs = new Map<string, number>()
  const silentSources = new Set<string>()
  for (const source of new Set(checked.segments.map(segment => segment.src))) {
    const probe = await probeVideo(source, settings.ffprobe, short)
    sourceMs.set(source, probe.durationMs)
    if (!probe.hasAudio) silentSources.add(source)
  }
  const burn = await canBurn(settings.ffmpeg, short)
  const delivery = await deliveryOf(project, cut.episode)
  return await inPrivateFolder(settings.stagingDirectory, async (folder) => {
    const plan = buildExportPlan(checked, {
      output: join(folder, 'cut.mp4'), assPath: join(folder, 'cut.ass'), burn, ffmpeg: settings.ffmpeg, delivery, sourceMs, silentSources,
      fonts: { subtitle: settings.subtitleFontFamily, watermark: settings.watermarkFontFamily, dir: settings.fontsDir },
    })
    await runExport(plan, { ffmpeg: settings.ffmpeg, signal, timeoutMs: settings.exportTimeoutMs })
    const actual = await probeVideo(plan.output, settings.ffprobe, short)
    const { videoDurationMs, audioDurationMs } = actual
    const tolerance = Math.ceil(1000 / delivery.fps) + 2
    if (videoDurationMs === undefined || audioDurationMs === undefined
      || Math.abs(videoDurationMs - plan.expectedMs) > tolerance || Math.abs(audioDurationMs - plan.expectedMs) > tolerance
      || Math.abs(videoDurationMs - audioDurationMs) > tolerance) {
      throw new Error('导出后画面或声音的时长与剪辑不符，未覆盖上一版视频')
    }
    signal?.throwIfAborted()
    await moveIntoProject(project, plan.output, output)
    return { output, durationMs: actual.durationMs, notes: [...plan.notes, ...(burn ? [] : ['字幕和水印没有烧进去：这台电脑的 ffmpeg 没有 libass'])] }
  })
}

/** Whether the desktop the host runs on can open a file, and which file manager shows one. */
export interface CardDesktop {
  readonly open: boolean
  readonly fileManager: 'finder' | 'explorer' | 'directory' | null
}

/** A draft the card made: its folder in the 剪映 draft root, and what the person should check. */
export interface DraftResult {
  readonly name: string
  readonly path: string
  readonly notes: readonly string[]
}

/** What a 剪映 draft is made from: the project, its saved cut, and the draft root to put it in. */
export interface DraftInput {
  readonly project: string
  readonly cut: CutState
  readonly draftsDir: string
}

/** What the card sends to open a file. */
interface OpenBody {
  readonly sessionId?: string
  readonly project?: string
  readonly path?: unknown
  readonly action?: unknown
}

/** What the card sends to put a library entry into the project. */
interface SoundBody {
  readonly sessionId?: string
  readonly project?: string
  readonly kind?: unknown
  readonly id?: unknown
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
/** What the card is told when the chosen 剪映 draft root is no longer a folder it can write in. */
const DRAFT_ROOT_GONE = '剪映草稿文件夹找不到了，可能被移动或删除了；请重新选择草稿文件夹'
/** Whether a failure says the path is not there: a folder that was moved or deleted after it was chosen. */
const missingPath = (error: unknown): boolean => typeof error === 'object' && error !== null && 'code' in error
  && (error.code === 'ENOENT' || error.code === 'ENOTDIR')
const json = (value: unknown, status = 200): Response => Response.json(value, { status, headers: NO_STORE })
const refuse = (status: number, message: string): Response => json({ error: message }, status)

/** What the edit card uses of its Cordis scope; {@link apply} fills it from the scope, a test from small stand-ins. */
export interface CardScope {
  /** Keep a contribution while the plugin lives; `make` returns how to take it back, and unloading the plugin awaits that. */
  effect(make: () => () => unknown, label: string): void
  /** Serve a route of the card; returns how to stop serving it. */
  serve(route: ConnectionFetchRoute): () => unknown
  /** Register a tool; returns how to remove it. */
  addTool(tool: ToolDefinition): () => unknown
  /** The working directory of the session a request of the card names, or `undefined` when there is no such session. */
  sessionWorkspace(sessionId: SessionId, signal: AbortSignal): Promise<string | undefined>
  /** The working directory of the session a tool runs in, or `undefined` when it has none. */
  toolWorkspace(exec: ToolRunContext): string | undefined
  /** Whether the desktop can open files; a deployment without a desktop opens none. */
  desktop(): CardDesktop
  /** Open a file with its default application, or show it in the file manager. */
  openPath(path: string, action: 'open' | 'reveal', signal: AbortSignal): Promise<void>
  /** The 剪映 draft root the person chose, or `undefined` when none is set yet. */
  draftsRoot(signal: AbortSignal): Promise<string | undefined>
  /**
   * The extra folders the deployment lets every session write, besides its workspace; none when the deployment names none. A folder
   * granted to one session while it runs lives on that live session alone and is not among them.
   */
  extraWritableRoots(): readonly string[]
  /** Build a 剪映 draft from a saved cut; `undefined` when the deployment builds no drafts. */
  readonly makeDraft: ((input: DraftInput, signal: AbortSignal) => Promise<DraftResult>) | undefined
  /**
   * Where 剧变 generation stands for the packages prepared in a project, newest record first, from 剧变's own local records; `undefined`
   * when this deployment has no 剧变 tools.
   */
  readonly generationStatus?: (projectDir: string, signal: AbortSignal) => Promise<readonly GenerationRecord[] | undefined>
  /** The gateway's video projects through the person's login (muse-account `museVideoProjects`); `undefined` when not signed in to Muse. */
  readonly videoProjects?: () => VideoProjectReader | undefined
}

/** Whether a provided service has the reads a linked project needs; the service is optional and untyped here. */
function isVideoProjectReader(value: unknown): value is VideoProjectReader {
  return typeof value === 'object' && value !== null && 'project' in value && typeof value.project === 'function'
    && 'episode' in value && typeof value.episode === 'function' && 'media' in value && typeof value.media === 'function'
}

/**
 * Read the deployment's extra writable folders from the sandbox policy that names them.
 *
 * A deployment that mounts the card without the sandbox policy leaves those folders unknown, and a staging folder placed in one of them
 * would then be accepted without a word. The reader still returns none, so the card keeps working, and it reports that once, so the
 * deployment is told why the check it cannot make did not run.
 * @param policy - Reads the sandbox policy service; `undefined` when the deployment has none.
 * @param report - Told once, on the first read that finds no policy service.
 * @returns A reader of the extra folders, for `CardScope.extraWritableRoots`.
 */
export function extraWritableRootsReader(
  policy: () => { readonly additionalWritableRoots: readonly string[] | undefined } | undefined,
  report: (message: string) => void,
): () => readonly string[] {
  let reported = false
  return () => {
    const found = policy()
    if (found !== undefined) return found.additionalWritableRoots ?? []
    if (!reported) {
      reported = true
      report('the sandbox policy service is absent, so the deployment\'s extra writable folders cannot be checked; '
        + 'a muse-cut stagingDirectory placed in one of them is not refused')
    }
    return []
  }
}

/**
 * Register native cut tools and, when enabled, the editor and its routes.
 * @param ctx - Profile scope with the tool registry, the connection and the sessions.
 * @param config - Media tools, fonts, the host's folder for ffmpeg, the time limits and the folder of the built card.
 */
export function apply(ctx: Context, config: Config): void {
  const draft = config.draft
  registerCard({
    effect: (make, label) => { ctx.effect(make, label) },
    serve: route => ctx.connection.fetch.register(route),
    addTool: tool => ctx.tools.register(tool),
    sessionWorkspace: async (sessionId, signal) => (await ctx.sessionPersistence.stat(sessionId, { signal }))?.header.cwd || undefined,
    toolWorkspace: exec => exec.agent?.session.header.cwd,
    desktop: () => {
      const found = ctx.get('sessionController')?.workspaceDesktop()
      return { open: found?.available === true, fileManager: found?.fileManager ?? null }
    },
    openPath: async (path, action, signal) => {
      const controller = ctx.get('sessionController')
      if (controller === undefined) throw new Error('这台电脑打不开文件')
      await controller.openWorkspacePath({ path, ...action === 'reveal' ? { action } : {} }, signal)
    },
    draftsRoot: async () => {
      const settings = ctx.get('settings')
      if (settings === undefined) return undefined
      // Without the drama settings there is no saved root, as when none was chosen yet.
      const saved = await draftDirectory(settings).catch((error: unknown) => {
        if (error instanceof Error && error.message === 'Drama settings are unavailable.') return undefined
        throw error
      })
      return saved?.status === 'ready' ? saved.path : undefined
    },
    extraWritableRoots: extraWritableRootsReader(
      () => ctx.get('sandboxPolicy'),
      (message) => { ctx.logger('muse-cut').warn(message) },
    ),
    videoProjects: () => {
      const source: unknown = ctx.get('museVideoProjects')
      return isVideoProjectReader(source) ? source : undefined
    },
    generationStatus: async (projectDir, signal) => {
      const status = ctx.get('jubianGenerationStatus')
      return status === undefined ? undefined : (await status.read({ projectDir }, signal)).packages
    },
    makeDraft: draft === undefined ? undefined : async (input, signal) => {
      const subprocess = ctx.get('subprocess')
      if (subprocess === undefined) throw new Error('这里不能出剪映草稿：没有子进程服务')
      return draftResultOf(await jianyingDraft.generateCutDraft(subprocess, input, draft, signal))
    },
  }, config)
}

/**
 * What the card shows of a built draft.
 * @param result - The answer of the draft builder.
 * @returns The draft's name and folder, and the warnings and transitions the person should check.
 * @throws When the builder made no draft.
 */
export function draftResultOf(result: Awaited<ReturnType<typeof jianyingDraft.generateCutDraft>>): DraftResult {
  const made = result.drafts.find(entry => entry.success)
  if (!result.success || made === undefined) throw new Error(result.drafts[0]?.error || result.error || '剪映草稿没有生成')
  const dropped = result.dropped_transitions.map((entry) => {
    const type = typeof entry === 'object' && entry !== null && !Array.isArray(entry) ? entry['type'] : undefined
    return `转场 ${typeof type === 'string' ? type : ''} 剪映里没有，没放进草稿`
  })
  return { name: made.name, path: made.path, notes: [...new Set([...result.warnings, ...made.warnings, ...dropped])] }
}

/**
 * Register the native cut tools and optional editor in a scope.
 * @param scope - Where the contributions go, and how the workspace of a session is found.
 * @param config - Media tools, fonts, the host's folder for ffmpeg, the time limits and the folder of the built card.
 * @throws {HarnessError} If an explicitly requested editor is incomplete. No tools or routes are registered in that case.
 */
export function registerCard(scope: CardScope, config: Config): void {
  const settings = resolveSettings(config)
  const cardEnabled = shouldRegisterEditor(config, settings.cardDirectory)
  const library = new SoundLibrary(settings.catalogs)
  // Everything that runs ffmpeg stops when the plugin goes away, and the disposer waits until every process has exited.
  const stopped = new AbortController()
  const working = new Set<Promise<unknown>>()
  const owned = <T>(work: Promise<T>): Promise<T> => {
    working.add(work)
    const forget = (): void => { working.delete(work) }
    work.then(forget, forget)
    return work
  }
  scope.effect(() => async () => {
    stopped.abort(new Error('muse-cut was unloaded'))
    await Promise.allSettled([...working])
  }, 'muse-cut: stop running ffmpeg')
  let staging: Promise<string> | undefined
  /**
   * The real path of the host's folder for ffmpeg, made the first time it is needed.
   * A failure is not kept: the folder can be removed while the plugin runs, and the next request makes it again.
   */
  const stagingFolder = (): Promise<string> => {
    staging ??= mkdir(settings.stagingDirectory, { recursive: true, mode: 0o700 })
      .then(() => realpath(settings.stagingDirectory))
      .catch((error: unknown) => { staging = undefined; throw error })
    return staging
  }
  /**
   * The project, once it is inside the workspace and no folder the Bot may write holds the host's folder (the Bot could plant links
   * there for ffmpeg to follow).
   */
  const checkedProject = async (workspace: string, project: string | undefined): Promise<string> => {
    const target = await projectIn(workspace, project)
    const staging = await stagingFolder()
    const extra = await Promise.all(scope.extraWritableRoots().map(async folder => await realpath(folder).catch(() => folder)))
    const reachable: [label: string, folder: string | undefined][] = [
      ['会话的工作区', await realpath(workspace)],
      ['系统临时目录', await realpath(tmpdir()).catch(() => undefined)],
      // macOS keeps `/tmp` as a link to `/private/tmp`, and the staging folder is compared by its real path; resolving this one the
      // same way is what lets the comparison see through the link instead of missing a staging folder the deployment put under it.
      ['/tmp', process.platform === 'win32' ? undefined : await realpath('/tmp').catch(() => '/tmp')],
      ...extra.map((folder): [string, string] => ['沙箱额外允许写的文件夹', folder]),
    ]
    const holder = reachable.find(([, folder]) => folder !== undefined && isInside(folder, staging))
    if (holder !== undefined) {
      throw new Error(`剪辑的暂存文件夹在${holder[0]}里，Agent 能改它；请把 muse-cut 的 stagingDirectory 设到工作区和临时目录以外`)
    }
    return target
  }
  const previews = new Map<string, Promise<unknown>>()
  const exporting = new Map<string, Promise<unknown>>()
  /** Exports of one episode run one after the other, so two cannot write the same video at once. */
  const exportInTurn = async (project: string, cut: CutState, signal: AbortSignal | undefined): Promise<ExportResult> => {
    const key = `${project}\0${String(cut.episode)}`
    const before = exporting.get(key) ?? Promise.resolve()
    const stop = signal === undefined ? stopped.signal : AbortSignal.any([signal, stopped.signal])
    const work = before.catch(() => undefined).then(async () => {
      stop.throwIfAborted()
      return await exportCut(project, cut, { ...settings, stagingDirectory: await stagingFolder() }, stop)
    })
    exporting.set(key, work)
    try { return await work } finally { if (exporting.get(key) === work) exporting.delete(key) }
  }
  /**
   * A cut as the card is given it: the marks of its videos are left out, since they are the host's own note of what it measured and no
   * reader of the card uses them. A cut saved before the host stopped measuring outside files can still carry such marks.
   */
  const filterCut = (cut: CutState | undefined): Omit<CutState, 'sources'> | undefined => {
    if (cut === undefined) return undefined
    const { sources: _sources, ...rest } = cut
    return rest
  }
  const cutTurn = new Map<string, Promise<unknown>>()
  /** Work on one cut file runs one piece after another: a save reads the revision before it writes it, and a reset renames the file. */
  interface Saved { saved: CutState; unmeasured: readonly { src: string; reason: string }[] }
  const inCutTurn = async <T>(path: string, work: () => Promise<T>): Promise<T> => {
    const before = cutTurn.get(path) ?? Promise.resolve()
    const run = before.catch(() => undefined).then(work)
    cutTurn.set(path, run)
    try { return await run } finally { if (cutTurn.get(path) === run) cutTurn.delete(path) }
  }
  /**
   * Save a cut the card sent, and optionally mark its videos as read now.
   * The marks of the videos are the ones the cut was aligned to, not the ones of its files now: an edit moves, trims or reorders
   * clips of videos it already reads, so taking the marks again would clear "the video changed" without the cut being aligned to it.
   * A file the saved cut does not have yet is marked now, and one it no longer reads loses its mark.
   * @param project - The project folder.
   * @param cut - The cut to keep.
   * @param base - The revision the cut was made from, when the card names one.
   * @param aligned - Whether this save is the one the cut is used from now: an export does, and takes every mark again.
   * @returns The cut as written, with its revision.
   */
  const saveInTurn = async (project: string, cut: unknown, base: unknown, aligned = false): Promise<Saved> => {
    const checked = cutFrom(cut)
    const path = cutFilePath(project, checked.episode)
    return await inCutTurn(path, async () => {
      const kept = await loadCut(path).catch(() => undefined)
      const sources: Record<string, string> = {}
      const unmeasured: { src: string; reason: string }[] = []
      for (const file of new Set(checked.segments.filter(segment => segment.waiting !== true).map(segment => segment.src))) {
        const mark = await projectFingerprint(project, file)
        if (mark.kind === 'unreadable') { unmeasured.push({ src: file, reason: mark.reason }); continue }
        if (mark.kind !== 'file') continue
        const known = kept?.sources?.[file]
        sources[file] = aligned || known === undefined ? mark.key : known
      }
      const saved = await saveCut(project, path, checked, { sources, ...typeof base === 'number' ? { base } : {} })
      return { saved, unmeasured }
    })
  }
  const conflictOf = (error: CutConflict): Response => json({ error: 'conflict', conflict: true, revision: error.revision, cut: filterCut(error.current) }, 409)
  const reading = new Map<string, Promise<EpisodeView[]>>()
  /** Episodes of one project; a second request while one runs shares it, because joining the pictures takes a while. */
  // The length of each package video the card lists, read once per size and time of the file: the card asks for the list every few seconds.
  const measured = new Map<string, { readonly key: string; readonly ms: number | undefined }>()
  const measure: MeasureVideo = async (file) => {
    const info = await stat(file).catch(() => undefined)
    if (info === undefined) return undefined
    const key = `${String(info.size)}:${String(info.mtimeMs)}`
    const kept = measured.get(file)
    if (kept?.key === key) return kept.ms
    const ms = await probeVideo(file, settings.ffprobe, { signal: stopped.signal, timeoutMs: settings.previewTimeoutMs })
      .then(probe => probe.durationMs, () => undefined)
    measured.set(file, { key, ms })
    return ms
  }
  const episodesOf = async (project: string): Promise<EpisodeView[]> => {
    const run = spawnFfmpeg(settings.ffmpeg, { signal: stopped.signal, timeoutMs: settings.joinTimeoutMs })
    const maker = { run, privateBase: await stagingFolder() }
    // 剧变's records say which packages are queued, generating, failed or need a check; without them the card tells only prepared from not.
    const listing = async (): Promise<EpisodeView[]> => {
      // A folder linked to a video project shows the gateway's shots and clips; without a Muse login it shows why.
      const linked = await linkedVideoProject(project)
      if (linked !== undefined) {
        const reader = scope.videoProjects?.()
        if (reader === undefined) return [{ number: 1, state: 'make', shots: [], cues: [], source: undefined, cut: undefined, versions: {}, byShot: true, problem: '这个项目连着视频项目，要先登录 Muse 才能读' }]
        return await linkedEpisodes(project, linked, { reader, download: clipDownloader(project), measure, signal: stopped.signal })
      }
      // An unreadable status store must not hide the episodes: the placeholders then say only prepared or not.
      const generation = await scope.generationStatus?.(project, stopped.signal).catch((_unreadable: unknown) => undefined)
      return await listEpisodes(project, maker, stopped.signal, measure, generation)
    }
    const running = reading.get(project) ?? listing().finally(() => { reading.delete(project) })
    reading.set(project, running)
    return await running
  }
  const workspaceOf = async (sessionId: string | null, signal: AbortSignal): Promise<string | undefined> => {
    if (sessionId === null || sessionId === '' || sessionId.length > 256) return undefined
    return await scope.sessionWorkspace(SessionId(sessionId), signal)
  }
  const projectOfRequest = async (sessionId: string | null, project: string | null, signal: AbortSignal): Promise<string | Response> => {
    const workspace = await workspaceOf(sessionId, signal)
    if (workspace === undefined) return refuse(404, 'session not found')
    try { return await checkedProject(workspace, project ?? undefined) } catch (error) { return refuse(403, messageOf(error)) }
  }
  /** A route of the card, whose work the disposer waits for. */
  const route = (path: string, methods: readonly ('GET' | 'POST')[], handle: (request: Request) => Promise<Response>): void => {
    if (!cardEnabled) return
    scope.effect(() => scope.serve({ path, methods: [...methods], requestBody: 'buffered', fetch: request => owned(handle(request)) }), `muse-cut: ${path}`)
  }

  const versionChooser = new ShotVersionChooser()
  const versionTarget = async (sessionId: unknown, folder: unknown, episodeId: unknown, shotId: unknown, signal: AbortSignal):
  Promise<{ reader: VideoProjectReader; linked: string; episodeId: string; shotId: string } | Response> => {
    if (typeof sessionId !== 'string' || (folder !== null && typeof folder !== 'string')
      || typeof episodeId !== 'string' || typeof shotId !== 'string') return refuse(400, '需要项目、分集和镜头')
    const project = await projectOfRequest(sessionId, folder, signal)
    if (project instanceof Response) return project
    const linked = await linkedVideoProject(project), reader = scope.videoProjects?.()
    if (linked === undefined || reader === undefined) return refuse(409, '这个项目暂时不能读取镜头版本')
    return { reader, linked, episodeId, shotId }
  }

  route('/api/muse-cut/versions', ['GET'], async (request) => {
    const url = new URL(request.url), signal = AbortSignal.any([request.signal, stopped.signal])
    const target = await versionTarget(url.searchParams.get('sessionId'), url.searchParams.get('project'), url.searchParams.get('episodeId'), url.searchParams.get('shotId'), signal)
    if (target instanceof Response) return target
    try { return json(await shotVersions(target.reader, target.linked, target.episodeId, target.shotId, signal)) }
    catch (error) { return refuse(400, messageOf(error)) }
  })

  route('/api/muse-cut/version-preview', ['GET'], async (request) => {
    const url = new URL(request.url), signal = AbortSignal.any([request.signal, stopped.signal])
    const target = await versionTarget(url.searchParams.get('sessionId'), url.searchParams.get('project'), url.searchParams.get('episodeId'), url.searchParams.get('shotId'), signal)
    if (target instanceof Response) return target
    const clipId = url.searchParams.get('clipId')
    if (clipId === null) return refuse(400, '需要片子编号')
    try {
      const versions = await shotVersions(target.reader, target.linked, target.episodeId, target.shotId, signal)
      return await streamShotVersion(target.reader, versions, clipId, new Request(request, { signal }))
    } catch (error) { return refuse(400, messageOf(error)) }
  })

  route('/api/muse-cut/version-choose', ['POST'], async (request) => {
    const body = await request.json().catch(() => undefined) as {
      sessionId?: unknown
      project?: unknown
      episodeId?: unknown
      shotId?: unknown
      clipId?: unknown
      expectedClipId?: unknown
    } | undefined
    const signal = AbortSignal.any([request.signal, stopped.signal])
    const target = await versionTarget(body?.sessionId, body?.project ?? null, body?.episodeId, body?.shotId, signal)
    if (target instanceof Response) return target
    if (typeof body?.clipId !== 'string' || typeof body.expectedClipId !== 'string') return refuse(400, '需要片子和当前版本编号')
    try {
      return json(await versionChooser.choose(target.reader, target.linked, target.episodeId, target.shotId, body.clipId,
        body.expectedClipId, signal))
    } catch (error) { return refuse(409, messageOf(error)) }
  })

  route('/api/muse-cut/asset', ['GET'], async (request) => {
    const file = new URL(request.url).searchParams.get('name') ?? ''
    const type = ASSETS[file]
    if (type === undefined) return refuse(404, 'unknown file')
    try { return new Response(await readFile(join(settings.cardDirectory, file)), { headers: { ...NO_STORE, 'content-type': type } }) } catch { return refuse(404, 'the edit card is not installed') }
  })

  route('/api/muse-cut/episodes', ['GET'], async (request) => {
    const url = new URL(request.url)
    const project = await projectOfRequest(url.searchParams.get('sessionId'), url.searchParams.get('project'), request.signal)
    if (project instanceof Response) return project
    const desktop = scope.desktop()
    const episodes = (await episodesOf(project)).map(episode => ({
      number: episode.number, state: episode.state, shots: episode.shots, cues: episode.cues, video: episode.source,
      cut: filterCut(episode.cut), versions: episode.versions, ...episode.problem === undefined ? {} : { problem: episode.problem },
      ...episode.stale === undefined ? {} : { stale: episode.stale },
      ...episode.packages === undefined ? {} : { packages: episode.packages },
      ...episode.byShot === undefined ? {} : { byShot: episode.byShot },
      ...episode.place === undefined ? {} : { place: episode.place },
    }))
    const can = {
      desktop: { open: desktop.open, fileManager: desktop.fileManager }, draft: scope.makeDraft !== undefined, library: library.kinds(),
    }
    return json({ project, ...can, episodes })
  })

  const previewTools = (project: string): PreviewTools => ({
    ffmpeg: settings.ffmpeg, ffprobe: settings.ffprobe, root: project, cacheDirectory: join(project, 'exports', 'cut', '.preview'), running: previews,
    signal: stopped.signal, timeoutMs: settings.previewTimeoutMs,
  })
  /** The video a preview is asked for: a file inside the project. */
  const previewFile = async (project: string, path: string | null): Promise<string | Response> => {
    if (path === null || path === '' || path.includes('\0')) return refuse(400, 'path required')
    const file = await realpath(resolve(project, path)).catch(() => undefined)
    if (file === undefined) return refuse(404, 'not found')
    if (!isInside(project, file)) return refuse(403, 'the video is outside the project')
    return (await stat(file)).isFile() ? file : refuse(403, 'not a file')
  }
  for (const kind of ['filmstrip', 'waveform'] as const) {
    route(`/api/muse-cut/${kind}`, ['GET'], async (request) => {
      const url = new URL(request.url)
      const project = await projectOfRequest(url.searchParams.get('sessionId'), url.searchParams.get('project'), request.signal)
      if (project instanceof Response) return project
      const file = await previewFile(project, url.searchParams.get('path'))
      if (file instanceof Response) return file
      try {
        if (kind === 'waveform') return json(await waveformOf(file, previewTools(project)))
        return new Response(await filmstripOf(file, previewTools(project)), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=300', 'x-content-type-options': 'nosniff' } })
      } catch (error) { return refuse(500, messageOf(error)) }
    })
  }

  const kindOf = (value: unknown): SoundKind | undefined => (value === 'bgm' || value === 'sfx' ? value : undefined)
  route('/api/muse-cut/library', ['GET'], async (request) => {
    const url = new URL(request.url)
    const project = await projectOfRequest(url.searchParams.get('sessionId'), url.searchParams.get('project'), request.signal)
    if (project instanceof Response) return project
    const kind = kindOf(url.searchParams.get('kind'))
    if (kind === undefined) return refuse(400, 'kind must be bgm or sfx')
    try {
      return json({ kind, entries: await library.list(kind, AbortSignal.any([request.signal, stopped.signal])) })
    } catch (error) { return refuse(502, messageOf(error)) }
  })

  route('/api/muse-cut/fetch-sound', ['POST'], async (request) => {
    const body = await request.json().catch(() => undefined) as SoundBody | undefined
    const project = await projectOfRequest(body?.sessionId ?? null, body?.project ?? null, request.signal)
    if (project instanceof Response) return project
    const kind = kindOf(body?.kind)
    if (kind === undefined || typeof body?.id !== 'string' || body.id === '') return refuse(400, 'kind and id required')
    try {
      return json(await owned(library.fetchInto(project, kind, body.id, AbortSignal.any([request.signal, stopped.signal]))))
    } catch (error) { return refuse(502, messageOf(error)) }
  })

  route('/api/muse-cut/sound', ['GET'], async (request) => {
    const url = new URL(request.url)
    const project = await projectOfRequest(url.searchParams.get('sessionId'), url.searchParams.get('project'), request.signal)
    if (project instanceof Response) return project
    return await serveSound(project, url.searchParams.get('path'), request.headers.get('range'))
  })

  route('/api/muse-cut/save', ['POST'], async (request) => {
    const body = await request.json().catch(() => undefined) as SaveBody | undefined
    const project = await projectOfRequest(body?.sessionId ?? null, body?.project ?? null, request.signal)
    if (project instanceof Response) return project
    try {
      const { saved, unmeasured } = await saveInTurn(project, body?.cut, body?.base)
      return json({ saved: true, revision: saved.revision, ...unmeasured.length === 0 ? {} : { unmeasured } })
    } catch (error) {
      if (error instanceof CutConflict) return conflictOf(error)
      return refuse(400, messageOf(error))
    }
  })

  route('/api/muse-cut/reset', ['POST'], async (request) => {
    const body = await request.json().catch(() => undefined) as { sessionId?: string; project?: string; episode?: unknown } | undefined
    const project = await projectOfRequest(body?.sessionId ?? null, body?.project ?? null, request.signal)
    if (project instanceof Response) return project
    if (typeof body?.episode !== 'number' || !Number.isInteger(body.episode) || body.episode < 1) return refuse(400, 'episode required')
    const path = cutFilePath(project, body.episode)
    try {
      // In the same turn as the saves of this cut: a save that was read before the reset must not write the old cut back after it, and
      // the card's next save starts from revision 0 again.
      return json({ reset: await inCutTurn(path, async () => await setCutAside(project, path)) })
    } catch (error) { return refuse(500, messageOf(error)) }
  })

  route('/api/muse-cut/export', ['POST'], async (request) => {
    const body = await request.json().catch(() => undefined) as SaveBody | undefined
    const project = await projectOfRequest(body?.sessionId ?? null, body?.project ?? null, request.signal)
    if (project instanceof Response) return project
    try {
      // The export saves the cut only when it is not the one on disk already, and takes the marks of its videos again either way: it
      // reads those files now, so they are the ones this video was made from, and the card's later edits keep that answer.
      const { saved } = await saveInTurn(project, body?.cut, body?.base, true)
      return json({ ...await exportInTurn(project, saved, request.signal), revision: saved.revision })
    } catch (error) {
      if (error instanceof CutConflict) return conflictOf(error)
      return refuse(500, messageOf(error))
    }
  })

  route('/api/muse-cut/draft', ['POST'], async (request) => {
    const body = await request.json().catch(() => undefined) as SaveBody | undefined
    const project = await projectOfRequest(body?.sessionId ?? null, body?.project ?? null, request.signal)
    if (project instanceof Response) return project
    const make = scope.makeDraft
    if (make === undefined) return refuse(404, '这里不能出剪映草稿')
    try {
      const { saved } = await saveInTurn(project, body?.cut, body?.base)
      let draftsDir: string | undefined
      try {
        draftsDir = await scope.draftsRoot(request.signal)
      } catch (error) {
        // Reading the setting itself stats the folder, so one that was moved or deleted fails there, before the check below.
        if (!missingPath(error)) throw error
        return json({ error: DRAFT_ROOT_GONE, needsDraftsRoot: true, revision: saved.revision }, 409)
      }
      if (draftsDir === undefined) return json({ error: '还没有设置剪映草稿文件夹', needsDraftsRoot: true, revision: saved.revision }, 409)
      // A folder that was moved or deleted after it was chosen is not a place to write into: the builder would fail with a raw path.
      const here = await stat(draftsDir).catch(() => undefined)
      if (here === undefined || !here.isDirectory()) {
        return json({ error: DRAFT_ROOT_GONE, needsDraftsRoot: true, revision: saved.revision }, 409)
      }
      const signal = AbortSignal.any([request.signal, stopped.signal])
      const made = await make({ project, cut: saved, draftsDir }, signal)
      return json({ ...made, notes: [...made.notes, ...draftTextNotes(saved)], revision: saved.revision })
    } catch (error) {
      if (error instanceof CutConflict) return conflictOf(error)
      return refuse(500, messageOf(error))
    }
  })

  /** What the card may open: an exported video of one of its episodes, or a 剪映 draft folder in the draft root. */
  const openable = async (project: string, path: string | null, signal: AbortSignal): Promise<string | Response> => {
    if (path === null || path === '' || path.includes('\0')) return refuse(400, 'path required')
    const file = await realpath(resolve(project, path)).catch(() => undefined)
    if (file === undefined) return refuse(404, 'not found')
    if (/^ep\d{2,}-cut\.mp4$/u.test(file.split(/[\\/]/u).pop() ?? '') && isInside(join(project, 'exports', 'cut'), file)) return file
    // A draft root that was moved or deleted fails where the setting is read; a video of the project still opens without one.
    const drafts = await scope.draftsRoot(signal).catch((error: unknown) => {
      if (missingPath(error)) return undefined
      throw error
    })
    const root = drafts === undefined ? undefined : await realpath(drafts).catch(() => undefined)
    if (root !== undefined && file !== root && isInside(root, file) && (await stat(file)).isDirectory()) return file
    // A draft cannot be opened once its folder is gone, and the card should say that rather than refuse the file as foreign.
    if (drafts !== undefined && root === undefined) return refuse(409, DRAFT_ROOT_GONE)
    return refuse(403, '卡片只打开自己导出的视频和剪映草稿')
  }
  route('/api/muse-cut/open', ['POST'], async (request) => {
    const body = await request.json().catch(() => undefined) as OpenBody | undefined
    const project = await projectOfRequest(body?.sessionId ?? null, body?.project ?? null, request.signal)
    if (project instanceof Response) return project
    const action = body?.action === 'reveal' ? 'reveal' : body?.action === 'open' ? 'open' : undefined
    if (action === undefined) return refuse(400, 'action must be open or reveal')
    if (!scope.desktop().open) return refuse(409, '这台电脑打不开文件')
    const file = await openable(project, typeof body?.path === 'string' ? body.path : null, request.signal)
    if (file instanceof Response) return file
    try {
      await scope.openPath(file, action, request.signal)
      return json({ opened: true })
    } catch (error) { return refuse(500, messageOf(error)) }
  })

  const resolveProject = async (cwd: string | undefined, project: string | undefined): Promise<string> => {
    if (cwd === undefined) throw new ToolArgsError(['这个会话没有工作区，无法确定项目。'])
    return await checkedProject(cwd, project).catch((error: unknown) => { throw new ToolArgsError([messageOf(error)]) })
  }

  if (cardEnabled) scope.effect(() => scope.addTool(defineTool({
    name: 'muse_cut_card',
    description: '在聊天里显示剪辑卡片：左边是已做好的集数（新做好的集会自动加进来），右边是选中那一集的剪辑：裁剪、调序、删除片段，改字幕文字和时间，加转场，选一段重新生成，导出成片。'
      + '短剧项目里第一集做好后调用一次即可，后面的集会自己出现在列表里；已经显示过的卡片不必重复调用。project 默认是当前工作区；episode 指定先显示哪一集。'
      + '用户说「导出剪映草稿」时，调用 jianying_draft，传 cut_file=项目里的 exports/cut/epNN/cut.json（用户在卡片里剪过才有这个文件）。'
      + '字幕、特效、水印和音效都在最后剪辑时统一加，不在单个镜头上加；Seedance 2.5 直出的片子自带声音，直接用，音效是剪辑时加的，不是重新配音。',
    parameters: {
      project: { type: 'string', description: '短剧项目文件夹（含 editing/、exports/）；默认当前工作区。' },
      episode: { type: 'integer', description: '先显示的集号；默认第一集已做好的。' },
      video_project: { type: 'string', description: '视频项目编号（pj_…，来自 video_project）：把这个文件夹连到它，卡片按镜头显示它的集、镜头和片子，生成中的镜头原地显示进度。' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }],
      presentationMeta: (_args, result) => ({ kind: 'muse_cut_card', project: result['project'] ?? null, ...typeof result['episode'] === 'number' ? { episode: result['episode'] } : {} }),
    },
    execute: (args, exec) => owned((async () => {
      const project = await resolveProject(scope.toolWorkspace(exec), args.project)
      const signal = AbortSignal.any([exec.signal, stopped.signal])
      const requested = args.video_project
      const linked = requested ?? await linkedVideoProject(project), reader = scope.videoProjects?.()
      if (requested !== undefined && reader === undefined) throw new ToolArgsError(['要先启用 Muse 视频项目才能绑定剪辑卡。'])
      const episodes = linked !== undefined && reader !== undefined
        ? await linkedEpisodes(project, linked, { reader, signal })
        : await listEpisodes(project, undefined, signal)
      if (requested !== undefined) {
        signal.throwIfAborted()
        const failed = episodes.find(episode => episode.problem !== undefined)
        if (failed?.problem !== undefined) throw new ToolArgsError([`第 ${String(failed.number)} 集读取失败：${failed.problem}`])
        await linkVideoProject(project, requested).catch((error: unknown) => { throw new ToolArgsError([messageOf(error)]) })
      }
      const numbers = (state: EpisodeView['state']): number[] => episodes.filter(episode => episode.state === state).map(episode => episode.number)
      return { project, ...args.episode === undefined ? {} : { episode: args.episode }, ready: numbers('done'), making: numbers('make') }
    })()),
  })), 'muse-cut: muse_cut_card')

  scope.effect(() => scope.addTool(defineTool({
    name: 'muse_cut_export',
    description: '把已保存剪辑的一集导出成 MP4（字幕、水印烧进画面，保留已保存的转场）。用户在对话里说「导出第 N 集」时用这个。'
      + '返回成片路径和需要告诉用户的提示（用了近似的转场、字幕没烧进去等）。尚未保存剪辑的集没有可导出的剪辑，成片就是 exports/NN.mp4。',
    parameters: {
      project: { type: 'string', description: '短剧项目文件夹；默认当前工作区。' },
      episode: { type: 'integer', required: true, description: '集号。' },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] },
    execute: (args, exec) => owned((async () => {
      const project = await resolveProject(scope.toolWorkspace(exec), args.project)
      const cut = await loadCut(cutFilePath(project, args.episode))
      if (cut === undefined) throw new ToolArgsError([`第 ${String(args.episode)} 集还没有保存过剪辑；成片就是 exports/${String(args.episode).padStart(2, '0')}.mp4。`])
      const { output, durationMs, notes } = await exportInTurn(project, cut, exec.signal)
      return { output, durationMs, notes: [...notes] }
    })()),
  })), 'muse-cut: muse_cut_export')

  scope.effect(() => scope.addTool(defineTool({
    name: 'muse_cut_version',
    description: '把重新生成好的片段视频登记为当前剪辑的新版本。重新生成并下载完成后调用。segment 是已保存剪辑里的片段编号（如 seg:s3）；'
      + '新视频必须正好是这一段的画面和声音（从 0 秒开始，时长就是它的长度）。',
    parameters: {
      project: { type: 'string', description: '短剧项目文件夹；默认当前工作区。' },
      episode: { type: 'integer', required: true, description: '集号。' },
      segment: { type: 'string', required: true, description: '片段编号，形如 seg:s3。' },
      file: { type: 'string', required: true, description: '新视频文件路径（项目内的 mp4 或 mov）。' },
    },
    output: { schema: { type: 'object', additionalProperties: true }, render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] },
    execute: (args, exec) => owned((async () => {
      const project = await resolveProject(scope.toolWorkspace(exec), args.project)
      if (!SEGMENT_ID.test(args.segment)) throw new ToolArgsError(['segment 应是已保存剪辑中的片段编号，如 seg:s3。'])
      const file = await realpath(resolve(project, args.file)).catch(() => { throw new ToolArgsError([`找不到文件 ${args.file}。`]) })
      if (!isInside(project, file)) throw new ToolArgsError(['新视频必须在项目文件夹里。'])
      if (!VIDEO_EXTENSIONS.has(extname(file).toLowerCase())) throw new ToolArgsError(['新视频必须是 mp4（或 mov）文件。'])
      const signal = AbortSignal.any([exec.signal, stopped.signal])
      const probe = await probeVideo(file, settings.ffprobe, { signal, timeoutMs: settings.previewTimeoutMs }).catch((error: unknown) => {
        throw new ToolArgsError([messageOf(error)])
      })
      const ms = probe.durationMs
      await addVersion(project, args.episode, args.segment, { src: file, ms })
      return { episode: args.episode, segment: args.segment, file, ms }
    })()),
  })), 'muse-cut: muse_cut_version')
}
