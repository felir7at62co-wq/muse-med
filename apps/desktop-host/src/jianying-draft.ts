/** Generate editable Jianying drafts with the selected bundled, managed backend. */
import { access, mkdtemp, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, parse, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import { DRAMA_SETTINGS_NAMESPACE, type DramaSettings } from '@deepseek-ai/dsh-drama-settings'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { resolvePrimaryRuntime } from '@deepseek-ai/dsh-tool-workspace-dependencies'
import type { default as SubprocessRuntime, SubprocessOutcome } from '@deepseek-ai/dsh-subprocess'
import z from '@deepseek-ai/schemastery'
import { jianyingDraftLibraryMismatch, readJianyingDraftLibraryRoot } from './jianying-draft-library.ts'
import { confirmPairedDraftMix, findPairedDraftRender, preparePairedDraftMix } from './jianying-draft-pair.ts'
import type { RenderedDraftMix } from '@deepseek-ai/dsh-tool-episode-render/delivery'

/** Deployment-owned interpreter, process limits and bundled resource location. */
export interface Config {
  /** Resolved FFmpeg executable forwarded to the managed Python generator. */
  readonly ffmpegPath?: string
  /** Resolved ffprobe executable forwarded to the managed Python generator. */
  readonly ffprobePath?: string
  /** Final BGM track gain ceiling; defaults to 8, while Muse office composition selects 1. */
  readonly maxBgmGain?: number
  /** Bundled font directory, independent of fonts installed in the operating system. */
  readonly fontsDir?: string
  /** Product subtitle family supplied to both rendering and editable-draft backends. */
  readonly subtitleFontFamily?: string
  readonly source: string
  readonly pythonPath?: string
  readonly windowsPowerShellPath?: string
  readonly windowsCliPath?: string
  readonly windowsHostPath?: string
  readonly windowsLandscapeSubtitleSize?: number
  readonly windowsLandscapeSubtitleY?: number
  /** Product-only policy; the editor adapter uses UI units, not FFmpeg pixels. */
  readonly enforceSubtitleVisual?: boolean
  readonly defaultSubtitleVisual?: {
    readonly schema_version: 1
    readonly reference_width: number
    readonly reference_height: number
    readonly font_size_px: number
    readonly outline_px: number
    readonly center_y_ratio: number
    readonly max_width_ratio: number
    readonly font_family?: string
  } | undefined
  readonly timeoutMs: number
  readonly graceMs: number
  readonly maxInputBytes: number
  readonly maxOutputBytes: number
}

/** Reject invalid process limits before the draft tool is registered. */
export const Config: z<Config> = z.object({
  ffmpegPath: z.string().min(1), ffprobePath: z.string().min(1),
  maxBgmGain: z.number().min(0).max(8).default(8),
  fontsDir: z.string().min(1), subtitleFontFamily: z.string().min(1).max(128),
  source: z.string().min(1).required(), pythonPath: z.string().min(1),
  windowsPowerShellPath: z.string().min(1), windowsCliPath: z.string().min(1), windowsHostPath: z.string().min(1),
  windowsLandscapeSubtitleSize: z.number().min(0.01).max(100),
  windowsLandscapeSubtitleY: z.number().min(-16384).max(16384),
  enforceSubtitleVisual: z.boolean().default(false),
  defaultSubtitleVisual: z.union([z.const(undefined), z.object({
    schema_version: z.const(1).required(), reference_width: z.number().min(1).max(16384).required(),
    reference_height: z.number().min(1).max(16384).required(), font_size_px: z.number().min(0.001).max(16384).required(),
    outline_px: z.number().min(0).max(100).required(), center_y_ratio: z.number().min(0).max(1).required(),
    max_width_ratio: z.number().min(0.001).max(1).required(), font_family: z.string().min(1).max(128),
  })]),
  timeoutMs: z.number().step(1).min(1).required(), graceMs: z.number().step(1).min(0).required(),
  maxInputBytes: z.number().step(1).min(1).required(), maxOutputBytes: z.number().step(1).min(1).required(),
})

/** One episode request file and the existing editor root returned by drama_draft_dir. */
export interface DraftInput {
  readonly request_file: string
  readonly drafts_dir: string
  /** Current workspace for a paired render, supplied by the Host rather than the request. */
  readonly workspace?: string
}

/** Resolved generator identity for an explicit audio source on the current platform. */
export interface DraftBackend {
  readonly script: 'generate_draft_request.py' | 'windows_aa_draft.py'
  readonly library: 'pyJianYingDraft' | 'aa-jianying'
}

/**
 * Select the Windows source-audio implementation without changing legacy independent-audio requests.
 * @param audioMode - Requested audio source, resolved from the episode request.
 * @param platform - Operating system running the Desktop Host.
 * @returns Generator filename and expected result identity.
 * @throws When embedded source audio is requested on a platform without that implementation.
 */
export function resolveJianyingDraftBackend(audioMode: 'embedded' | 'independent', platform: NodeJS.Platform): DraftBackend {
  if (audioMode === 'independent') return { script: 'generate_draft_request.py', library: 'pyJianYingDraft' }
  if (platform !== 'win32') throw new Error('Embedded source audio in Jianying drafts is currently supported on Windows only')
  return { script: 'windows_aa_draft.py', library: 'aa-jianying' }
}

function parseDraftRequest(bytes: Buffer): Record<string, unknown> {
  const request: unknown = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, ''))
  if (typeof request !== 'object' || request === null || Array.isArray(request)) throw new Error('Draft request must be a JSON object')
  return request as Record<string, unknown>
}

/** Resolve source-audio mode and missing-music feedback without treating an old mix profile as a current decision. */
function resolveDraftRequest(request: Record<string, unknown>): { audioMode: 'embedded' | 'independent'; musicReminder?: string } {
  const audioMode = !('audio_mode' in request) || request.audio_mode === 'independent' ? 'independent'
    : request.audio_mode === 'embedded' ? 'embedded' : undefined
  if (audioMode === undefined) throw new Error('audio_mode must be embedded or independent')
  const sourceProvided = 'bgm' in request && typeof request.bgm === 'string' && request.bgm.trim() !== ''
  if ('music_decision' in request && request.music_decision !== 'music' && request.music_decision !== 'none') {
    throw new Error('music_decision must be music or none')
  }
  if ('music_decision' in request && request.music_decision === 'none' && sourceProvided) {
    throw new Error('music_decision=none conflicts with a supplied bgm; use the actual music decision')
  }
  if ('music_decision' in request && request.music_decision === 'none'
    && 'decision_reason' in request && typeof request.decision_reason === 'string' && request.decision_reason.trim()) {
    return { audioMode }
  }
  if (sourceProvided && (!('bgm_role' in request) || request.bgm_role !== 'dialogue_music_mix')) return { audioMode }
  return { audioMode, musicReminder: '剪映配乐待完成：本次未提供可导入的独立纯音乐 BGM。'
    + '请按剧本、对白与采用画面用 bgm_match 选曲，drama_bgm 合成并核验纯音乐底轨，'
    + '将输出绝对路径写入 bgm、bgm_role=music_only 后另存新草稿，并回读实际 BGM 轨道和音量。'
    + '只生成音乐底轨即可，不必先渲染整集 MP4；片尾音不算正文 BGM。'
    + '用户明确不要配乐或剧情确需留白时，写 music_decision=none 与 decision_reason；'
    + '旧 audio-mix.json 的 no_bgm 不自动代表本次要求。草稿候选保留，不能宣称配乐完成。' }
}

const DraftResult = z.object({
  success: z.boolean().required(),
  drafts_created: z.number().step(1).min(0).required(),
  drafts: z.array(z.object({
    episode: z.string().required(), name: z.string().required(), path: z.string().required(),
    id: z.string().required(), success: z.boolean().required(), error: z.string().required(),
    quality: z.string(), warnings: z.array(z.string()).default([]), review_path: z.string(),
    saved: z.boolean(),
    subtitle_font: z.union([z.const(undefined), z.object({
      requested: z.union([z.string(), z.const(null)]),
      required: z.boolean().required(), status: z.string().required(),
      delivery_ready: z.boolean().required(), binding_verified: z.boolean().required(),
    })]),
  })).required(),
  materials_dir: z.string(),
  quality: z.string(),
  warnings: z.array(z.string()).default([]),
  library: z.object({ name: z.string().required(), version: z.string().required() }).required(),
  editor_open_verified: z.boolean().required(),
  error: z.string(),
})

/**
 * Build one episode with its selected backend and verify the reported saved-project identity.
 * @param subprocess - Managed process provider owning cancellation and teardown.
 * @param input - Bounded episode JSON file and saved editor root.
 * @param config - Bundled runtime and deployment limits.
 * @param signal - Calling tool cancellation.
 * @returns Saved draft paths and library identity; editor compatibility remains unverified.
 */
export async function generateJianyingDraft(subprocess: SubprocessRuntime, input: DraftInput,
  config: Config, signal?: AbortSignal) {
  if (!isAbsolute(input.request_file) || !isAbsolute(input.drafts_dir)
    || !(await stat(input.drafts_dir)).isDirectory()) throw new Error('Use an absolute request file and existing editor draft root')
  const requestStat = await stat(input.request_file)
  if (!requestStat.isFile() || requestStat.size > config.maxInputBytes) throw new Error('Draft request must be a regular file within the input limit')
  const requestBytes = await readFile(input.request_file)
  if (requestBytes.byteLength > config.maxInputBytes) throw new Error('Draft request exceeds the input limit')
  const draftRequest = parseDraftRequest(requestBytes)
  const request = resolveDraftRequest(draftRequest)
  const backend = resolveJianyingDraftBackend(request.audioMode, process.platform)
  const python = config.pythonPath ?? (process.platform === 'win32'
    ? join(dirname(config.source), 'media', 'python', 'python.exe')
    : (await resolvePrimaryRuntime(config.source)).python)
  await access(python)
  const manifest = fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-drama-skills/package.json'))
    .replace(/([\\/])app\.asar([\\/])/u, '$1app.asar.unpacked$2')
  const script = join(dirname(manifest), 'skills', 'tweet-drama-draft-build', 'scripts', backend.script)
  const env: Record<string, string | undefined> = { PYTHONUTF8: '1', DSH_BGM_MAX_GAIN: String(config.maxBgmGain ?? 8),
    MUSE_PREPARED_DRAFT_MIX: undefined, MUSE_PREPARED_DRAFT_PICTURE_CLOCK: undefined }
  if (config.fontsDir !== undefined) env.MUSE_FONTS_DIR = config.fontsDir
  if (config.subtitleFontFamily !== undefined) env.MUSE_SUBTITLE_FONT_FAMILY = config.subtitleFontFamily
  if (config.enforceSubtitleVisual) {
    if (config.defaultSubtitleVisual === undefined) throw new Error('Forced subtitle visual requires the product visual configuration')
    env.MUSE_FORCE_SUBTITLE_VISUAL = '1'
    env.MUSE_DEFAULT_SUBTITLE_VISUAL = JSON.stringify(config.defaultSubtitleVisual)
  }
  if (config.ffmpegPath !== undefined) env.DSH_FFMPEG_PATH = config.ffmpegPath
  if (config.ffprobePath !== undefined) env.DSH_FFPROBE_PATH = config.ffprobePath
  if (backend.library === 'aa-jianying') {
    if (config.windowsPowerShellPath !== undefined) env.MUSE_JIANYING_POWERSHELL = config.windowsPowerShellPath
    if (config.windowsCliPath !== undefined) env.JY_CLI = config.windowsCliPath
    if (config.windowsHostPath !== undefined) env.JY_HOST = config.windowsHostPath
    if (config.windowsLandscapeSubtitleSize !== undefined) {
      env.MUSE_JIANYING_LANDSCAPE_SUBTITLE_SIZE = String(config.windowsLandscapeSubtitleSize)
    }
    if (config.windowsLandscapeSubtitleY !== undefined) env.MUSE_JIANYING_LANDSCAPE_SUBTITLE_Y = String(config.windowsLandscapeSubtitleY)
    const media = join(dirname(config.source), 'media', 'ffmpeg', 'bin')
    env.FFMPEG_BINARY = config.ffmpegPath ?? process.env.DSH_FFMPEG_PATH ?? join(media, 'ffmpeg.exe')
    env.FFPROBE_BINARY = config.ffprobePath ?? process.env.DSH_FFPROBE_PATH ?? join(media, 'ffprobe.exe')
    env.MUSE_JIANYING_TIMEOUT_SECONDS = String(config.timeoutMs / 1000)
  }
  const timeout = AbortSignal.timeout(config.timeoutMs)
  const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
  const pair = !Object.hasOwn(draftRequest, 'rendered_output') ? undefined
    : await findPairedDraftRender(draftRequest, input.request_file, input.drafts_dir, input.workspace, config.maxInputBytes, combined)
  const staging = pair === undefined ? undefined : await mkdtemp(join(pair.drafts, '.muse-draft-pair-'))
  const requestCopy = staging === undefined ? undefined : join(staging, 'request.json')
  const mixCopy = staging === undefined ? undefined : join(staging, 'playback.wav')
  let outcome: SubprocessOutcome
  let output: string
  let stderr: string | undefined
  let playback: RenderedDraftMix | undefined
  try {
    if (pair !== undefined && requestCopy !== undefined && mixCopy !== undefined) {
      const prepared = draftRequest.project === pair.project ? requestBytes
        : JSON.stringify({ ...draftRequest, project: pair.project })
      await writeFile(requestCopy, prepared, { flag: 'wx', signal: combined })
      playback = await preparePairedDraftMix(subprocess, pair, mixCopy, {
        ffmpeg: config.ffmpegPath ?? process.env.DSH_FFMPEG_PATH ?? 'ffmpeg',
        ffprobe: config.ffprobePath ?? process.env.DSH_FFPROBE_PATH ?? 'ffprobe',
        graceMs: config.graceMs, maxOutputBytes: config.maxOutputBytes,
      }, combined)
      env.MUSE_PREPARED_DRAFT_MIX = JSON.stringify(playback)
      if (pair.inputs.picture_clock !== undefined) {
        env.MUSE_PREPARED_DRAFT_PICTURE_CLOCK = JSON.stringify(pair.inputs.picture_clock)
      }
    }
    const handle = subprocess.spawn({
      argv: [python, '-B', script, requestCopy ?? input.request_file, pair?.drafts ?? input.drafts_dir, String(config.maxInputBytes)],
      cwd: dirname(input.request_file), env, signal: combined, graceMs: config.graceMs,
      stdio: { stdin: 'ignore', stdout: { maxBytes: config.maxOutputBytes }, stderr: { maxBytes: config.maxOutputBytes } },
    })
    try { outcome = await handle.done } finally { await handle.waitForExit() }
    const stdout = handle.collected.stdout?.readFrom(0)
    if (stdout === undefined || stdout.lossy) throw new Error('Draft generator output is missing or exceeds the output limit')
    output = stdout.text
    stderr = handle.collected.stderr?.readFrom(0).text.trim()
  } finally {
    if (staging !== undefined) {
      for (const path of [requestCopy, mixCopy]) if (path !== undefined) await rm(path, { force: true })
      await rmdir(staging)
    }
  }
  combined.throwIfAborted()
  if (!output.trim()) {
    throw new Error(`Draft generator returned no JSON (exit ${outcome.exitCode}): ${stderr || 'no diagnostic output'}`)
  }
  const value: unknown = JSON.parse(output)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Draft generator returned an invalid JSON object')
  const row = value as Record<string, unknown>
  const summary = z.object({ success: z.boolean().required(), error: z.string().default('process did not complete successfully') })(row)
  if (outcome.exitCode !== 0 || outcome.signal || !summary.success) {
    throw new Error(`Jianying draft generation failed: ${summary.error}`)
  }
  const result = DraftResult(row)
  if (result.drafts.some(draft => config.enforceSubtitleVisual && draft.subtitle_font === undefined
    || draft.subtitle_font?.required && !draft.subtitle_font.delivery_ready)) {
    throw new Error('Draft subtitle font was not verified; saved candidates cannot be delivered with a fallback font')
  }
  if (result.drafts_created < 1 || result.drafts_created !== result.drafts.length || result.drafts.some(draft => !draft.success)
    || result.editor_open_verified || result.library.name !== backend.library
    || (backend.library === 'aa-jianying' && row.backend !== 'aa-jianying')) {
    throw new Error('Draft generator returned inconsistent saved-draft results')
  }
  let renderedMix: RenderedDraftMix | undefined
  if (pair !== undefined && playback !== undefined) {
    const draft = result.drafts[0]
    if (result.drafts_created !== 1 || draft === undefined || draft.episode !== pair.episode) {
      throw new Error('配套成片与单集草稿的保存结果不一致。')
    }
    renderedMix = await confirmPairedDraftMix(pair, draft.path, result.materials_dir, playback, combined)
  }
  const libraryMismatch = process.platform === 'win32' ? await jianyingDraftLibraryMismatch(input.drafts_dir) : undefined
  const libraryWarning = libraryMismatch === undefined ? undefined
    : `草稿已保存至 ${libraryMismatch.saved_root}，但剪映当前保存设置中的草稿根目录是 ${libraryMismatch.active_root}。`
      + '当前候选可能不会出现在草稿箱。如果要在草稿箱中使用，请先核对剪映设置中的草稿目录，'
      + '用 drama_draft_dir 保存确认的根目录，再以唯一新名称生成；保留已保存的候选。'
  const pending = [request.musicReminder, libraryWarning].filter((note): note is string => note !== undefined)
  if (pending.length) {
    result.warnings = [...new Set([...result.warnings, ...pending])]
    result.quality = 'needs_review'
    for (const draft of result.drafts) {
      draft.warnings = [...new Set([...draft.warnings, ...pending])]
      draft.quality = 'needs_review'
    }
  }
  return { ...result, ...(renderedMix === undefined ? {} : { rendered_mix: renderedMix }),
    ...(libraryMismatch === undefined ? {} : { draft_library: { status: 'different_root', ...libraryMismatch } }) }
}

async function protectWindowsDraftLibraries(ctx: Context): Promise<(draftsDir: string) => Promise<void>> {
  const policy = ctx.get('sandboxPolicy')
  if (process.platform !== 'win32' || policy === undefined) return async () => {}

  const retained = new Set<string>()
  const retain = (root: string | undefined) => {
    if (!root || !isAbsolute(root) || root.includes('\0')) return
    const directory = resolve(root)
    const key = directory.toLowerCase()
    if (directory === parse(directory).root || retained.has(key)) return
    retained.add(key)
    ctx.effect(() => policy.registerProtectedWriteRoot(directory), 'jianying-draft:protect-editor-library')
  }
  const protect = async (root: string | undefined) => {
    if (!root || !isAbsolute(root) || root.includes('\0')) return
    try {
      if (!(await stat(root)).isDirectory()) return
    } catch { return }
    retain(root)
  }

  const readSaved = () => {
    const row = ctx.get('settings')?.describe({ redactSecrets: true }).find(item => item.ns === DRAMA_SETTINGS_NAMESPACE)
    return (row?.value as DramaSettings | undefined)?.jianyingDraftDir
  }
  ctx.on('settings/document-updated', (namespace) => {
    if (namespace === DRAMA_SETTINGS_NAMESPACE) retain(readSaved())
  })
  const localAppData = process.env.LOCALAPPDATA
  const defaultLibrary = localAppData && isAbsolute(localAppData)
    ? join(localAppData, 'JianyingPro', 'User Data', 'Projects', 'com.lveditor.draft') : undefined
  await Promise.all([protect(await readJianyingDraftLibraryRoot(localAppData)), protect(defaultLibrary), protect(readSaved())])
  return async (draftsDir) => {
    await protect(await readJianyingDraftLibraryRoot(localAppData))
    // A caller may choose any directory for staging a draft. Only the editor's
    // own library index identifies an otherwise unconfigured editor library.
    if ((await stat(join(draftsDir, 'root_meta_info.json')).catch(() => undefined))?.isFile()) {
      await protect(draftsDir)
    }
  }
}

/** Loader identity for Desktop's single draft-building entry point. */
export const name = 'desktop-jianying-draft'
/** The tool registry, managed process owner and current tool guidance. */
export const inject = ['tools', 'subprocess', 'systemPrompt']

/**
 * Register draft generation through bundled Python and the platform's selected adapter.
 * @param ctx - Desktop profile with bundled creative resources.
 * @param config - Runtime location and process limits.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const protectDraftDestination = await protectWindowsDraftLibraries(ctx)
  ctx.systemPrompt.section({ name: 'tool:jianying_draft',
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'), interpolate: false,
    text: `## 剪映草稿：当前原生入口

当前实例提供 jianying_draft。历史会话续做、升级后恢复或首次生成草稿时，重新读取当前 tweet-drama-draft-build 技能，以当前工具及技能为准，不以历史成功记录代替。write 单集 JSON 请求，再调用 jianying_draft（也可经 run_code 调用 tools.jianying_draft）。不要沿用历史记录中的绝对开发路径、.desktop-build、sys.path 或 DraftGenerator 脚本来生成草稿。原生工具失败时核查本次实际错误与当前打包资源，不静默退回旧脚本或另装依赖绕过。

本集成片与可编辑草稿需要一起归档时，第一次生成草稿就写 audio_mode="independent"。audio 使用本次 drama_render prepare 返回的 render_preview.audio.master_path。videos、timeline、subtitle_srt、配乐和适用的片尾复用实际成片的输入。字幕取 render_preview.subtitle.path；有烧录字幕决定时，分别用返回的 resolved_srt、decision_report 填写 subtitle_srt、subtitle_overlay_report。创建项目内本集 02_剪映草稿 目录，以该目录绝对路径作为 drafts_dir，保持用户剪映根目录设置。切点或素材变化后，重新 prepare 并同步两份交付物。

需要草稿默认播放与成片使用完全相同的混音时，先用 resume=true 正式渲染，再在单集请求中将 rendered_output 填为本次实际返回的 MP4 绝对路径。原声、BGM 和片尾音仍分别保留供编辑。工具会核对同版成片与输入并回读保留的播放混音；仍须实机打开、播放和重开验收。

生成剪映文件时，先完成本集 BGM 并一起导入：重新读取 tweet-drama-background-render 的 references/story-bgm-selection.md，根据真实剧本、对白、剧情发展和采用画面用 bgm_match 选曲，drama_bgm 合成并核验纯音乐底轨，把输出绝对路径写入请求 bgm、bgm_role="music_only"，再调用 jianying_draft。生成纯音乐底轨不要求先渲染整集 MP4；保留视频原声。剧情不需换曲可沿用一首，相邻两集尽量不重复，源音乐至少衰减 10 dB，已衰减底轨导入增益不大于 1。回读实际 BGM 轨道、覆盖时间和音量，片尾音不算正文 BGM。旧 no_bgm 配置不是当前用户明确不要配乐；确实不加配乐时在请求写 music_decision="none" 和 decision_reason。缺配乐时保留候选并处理返回的提醒，不把草稿创建成功当作配乐完成，也不新增用户审批。

只制作剪映草稿时，用 drama_draft_dir 取得编辑器根目录。Windows 保留原视频声音时，请求写 audio_mode="embedded"，省略 audio；由 aa剪映后端直接保留视频声音，BGM 独立；仅 9:16 在整集末尾追加片尾，16:9 不加。未声明模式的旧请求仍走独立主音轨：成功导入后才静音正文源视频，导入失败保留原声并说明缺口。Mac 暂不支持 embedded，不改用独立音轨冒称满足。独立 BGM 必须是纯音乐，不能叠加含对白的审查混音。已有草稿不会自动迁移；修复旧稿时生成唯一名称的新候选，不覆盖原稿。查询、补字幕、批量制作、另存都保留旧稿，照常继续，不询问是否清理。Windows 仅在用户明确要求删除具体旧稿时调用 jianying_draft_remove，由用户在 Muse 内核对名称、完整路径并确认后移入可恢复目录。拒绝或无答复时保留旧稿，继续独立任务。不要通过其他文件工具清理旧稿。保存成功不代表剪映打开、播放或听感已验收。

恢复时不强删锁、不移动活动素材目录、不手改 root_meta_info.json；同名并发需等本次实际退出，或另用唯一新名生成候选。Windows 原声生成期间保护活动目录和已保留素材；身份或源时窗明确不符则失败并保留文件，无法读取则保持未验证且不出交付凭据。保存检查不替代剪映裁剪、保存、关闭重开验收，不自动修复旧稿。` })
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'jianying_draft',
    description: '生成一集可编辑剪映草稿，先读 tweet-drama-draft-build。'
      + '与成片一起归档时，从首次请求指定 audio_mode=independent，audio 取本次 drama_render prepare 的 render_preview.audio.master_path。'
      + '复用成片的选片、时间线和实际字幕，drafts_dir 使用项目内本集 02_剪映草稿 的绝对路径。'
      + '要保持与成片相同的播放混音，单集请求的 rendered_output 填本次 resume=true 渲染返回的实际 MP4。'
      + '只做草稿时用 drama_draft_dir 取得编辑器根目录；Windows 保留原视频声音时写 audio_mode=embedded 并省略 audio，使用 aa剪映后端。'
      + '未声明模式或 audio_mode=independent 时用 pyJianYingDraft，audio 为未混 BGM 的完整主音轨；Mac 暂不支持 embedded。'
      + 'write JSON 请求文件，包含 project、episode、name_prefix、按镜头顺序的 videos、subtitle_srt、timeline。'
      + '先按剧情选曲、用 drama_bgm 生成纯音乐底轨，把绝对路径和 bgm_role=music_only 写入请求；确实不加配乐时写 music_decision=none、decision_reason。'
      + '缺配乐返回待完成提醒，不自动选曲或把片尾音算作正文 BGM。可选 ending_audio、ending_effect，所有文件用绝对路径。'
      + 'Windows 原声草稿片尾仅在 9:16 末尾追加，16:9 不加。含对白的审查混音不能当配乐重复叠加。'
      + '字幕复用同源云转写时间轴，对照剧本在派生文件纠错，不均分时间。只处理指定集，不覆盖已有草稿；'
      + '质量疑点返回 warnings 与 review_path 供核对，不要求提示清零。返回 backend、草稿路径与实际实现身份；'
      + 'editor_open_verified=false 表示尚未在剪映打开验收。',
    parameters: {
      request_file: { type: 'string', required: true, description: 'Existing JSON request file for one selected episode; relative paths use the current workspace.' },
      drafts_dir: { type: 'string', required: true,
        description: 'Existing draft destination. Paired MP4 and draft delivery uses the project episode’s 02_剪映草稿 directory; standalone drafts use the editor root returned by drama_draft_dir.' },
    },
    output: { schema: { type: 'object', additionalProperties: true },
      render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] },
    execute: async (args, exec) => {
      const cwd = exec.agent?.session.header.cwd ?? process.cwd()
      const draftsDir = resolve(cwd, args.drafts_dir)
      await protectDraftDestination(draftsDir)
      return generateJianyingDraft(ctx.subprocess, {
        request_file: resolve(cwd, args.request_file), drafts_dir: draftsDir, workspace: cwd,
      }, config, exec.signal)
    },
  })))
}
