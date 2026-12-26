/** Generate editable Jianying drafts with the selected bundled, managed backend. */
import { access, mkdtemp, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, parse, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { draftDirectory } from '@deepseek-ai/dsh-drama-settings/draft-directory'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import { DRAMA_SETTINGS_NAMESPACE, type DramaSettings } from '@deepseek-ai/dsh-drama-settings'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { resolvePrimaryRuntime } from '@deepseek-ai/dsh-tool-workspace-dependencies'
import type { default as SubprocessRuntime, SubprocessOutcome } from '@deepseek-ai/dsh-subprocess'
import z from '@deepseek-ai/schemastery'
import type { RenderedDraftMix } from '@deepseek-ai/dsh-tool-episode-render/delivery'
import { draftLibraryWarning, jianyingDraftLibraryMismatch, readJianyingDraftLibraryRoot } from './jianying-draft-library.ts'
import { confirmPairedDraftMix, findPairedDraftRender, preparePairedDraftMix } from './jianying-draft-pair.ts'
import { defaultNamePrefix, runDraftBatch } from './jianying-batch.ts'
import { writeFileSafely } from './muse-cut-files.ts'
import { cutDraftRequest } from './muse-cut-jianying.ts'
import { cutDirectory, cutFilePath, projectIn } from './muse-cut-project.ts'
import { deliveryOf, withProjectSources } from './muse-cut-sources.ts'
import { loadCut, type CutState } from './muse-cut-state.ts'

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
  /** Product visual for landscape drafts; when omitted, landscape drafts keep project styles. */
  readonly landscapeSubtitleVisual?: Config['defaultSubtitleVisual']
  readonly timeoutMs: number
  readonly graceMs: number
  readonly maxInputBytes: number
  readonly maxOutputBytes: number
  /** Episodes one batch call generates; the rest are returned as `not_started`. */
  readonly maxEpisodesPerCall?: number
}

/** One optional product subtitle visual in reference-canvas pixels; both keys take the same one. */
const draftSubtitleVisual = z.union([z.const(undefined), z.object({
  schema_version: z.const(1).required(), reference_width: z.number().min(1).max(16384).required(),
  reference_height: z.number().min(1).max(16384).required(), font_size_px: z.number().min(0.001).max(16384).required(),
  outline_px: z.number().min(0).max(100).required(), center_y_ratio: z.number().min(0).max(1).required(),
  max_width_ratio: z.number().min(0.001).max(1).required(), font_family: z.string().min(1).max(128),
})])

/** Reject invalid process limits before the draft tool is registered. */
export const Config: z<Config> = z.object({
  ffmpegPath: z.string().min(1), ffprobePath: z.string().min(1),
  maxBgmGain: z.number().min(0).max(8).default(8),
  fontsDir: z.string().min(1), subtitleFontFamily: z.string().min(1).max(128),
  source: z.string().min(1).required(), pythonPath: z.string().min(1),
  windowsPowerShellPath: z.string().min(1), windowsCliPath: z.string().min(1), windowsHostPath: z.string().min(1),
  enforceSubtitleVisual: z.boolean().default(false),
  defaultSubtitleVisual: draftSubtitleVisual,
  landscapeSubtitleVisual: draftSubtitleVisual,
  timeoutMs: z.number().step(1).min(1).required(), graceMs: z.number().step(1).min(0).required(),
  maxInputBytes: z.number().step(1).min(1).required(), maxOutputBytes: z.number().step(1).min(1).required(),
  maxEpisodesPerCall: z.number().step(1).min(1).max(100).default(10),
})

/** Prefix of the reminder `generateJianyingDraft` adds when the request has no usable BGM. */
const MUSIC_REMINDER = '剪映配乐待完成'

/** One episode request file and the existing editor root returned by drama_draft_dir. */
export interface DraftInput {
  readonly request_file: string
  readonly drafts_dir: string
  /** Current workspace for a paired render, supplied by the Host rather than the request. */
  readonly workspace?: string
}

/** Resolved generator identity for an explicit audio source on the current platform. */
export interface DraftBackend {
  readonly script: 'generate_draft_request.py' | 'windows_aa_draft.py' | 'generate_cut_draft.py'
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
  return { audioMode, musicReminder: `${MUSIC_REMINDER}：本次未提供可导入的独立纯音乐 BGM。`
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
 * Run one draft script with the bundled Python and check its answer.
 * @param subprocess - Managed process provider owning cancellation and teardown.
 * @param input - Bounded request file and saved editor root.
 * @param backend - Which script and library are expected to answer.
 * @param config - Bundled runtime and deployment limits.
 * @param signal - Calling tool cancellation.
 * @param request - The episode request already read from `input.request_file`; a `rendered_output` pairs it with that render.
 * @returns The checked answer of the script, its raw JSON object and the retained playback mix of a paired request.
 */
async function runDraftScript(subprocess: SubprocessRuntime, input: DraftInput, backend: DraftBackend,
  config: Config, signal?: AbortSignal, request?: { readonly json: Record<string, unknown>; readonly bytes: Buffer }) {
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
    if (config.landscapeSubtitleVisual !== undefined) env.MUSE_LANDSCAPE_SUBTITLE_VISUAL = JSON.stringify(config.landscapeSubtitleVisual)
  }
  if (config.ffmpegPath !== undefined) env.DSH_FFMPEG_PATH = config.ffmpegPath
  if (config.ffprobePath !== undefined) env.DSH_FFPROBE_PATH = config.ffprobePath
  if (backend.library === 'aa-jianying') {
    if (config.windowsPowerShellPath !== undefined) env.MUSE_JIANYING_POWERSHELL = config.windowsPowerShellPath
    if (config.windowsCliPath !== undefined) env.JY_CLI = config.windowsCliPath
    if (config.windowsHostPath !== undefined) env.JY_HOST = config.windowsHostPath
    const media = join(dirname(config.source), 'media', 'ffmpeg', 'bin')
    env.FFMPEG_BINARY = config.ffmpegPath ?? process.env.DSH_FFMPEG_PATH ?? join(media, 'ffmpeg.exe')
    env.FFPROBE_BINARY = config.ffprobePath ?? process.env.DSH_FFPROBE_PATH ?? join(media, 'ffprobe.exe')
    env.MUSE_JIANYING_TIMEOUT_SECONDS = String(config.timeoutMs / 1000)
  }
  const timeout = AbortSignal.timeout(config.timeoutMs)
  const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
  const pair = request === undefined || !Object.hasOwn(request.json, 'rendered_output') ? undefined
    : await findPairedDraftRender(request.json, input.request_file, input.drafts_dir, input.workspace, config.maxInputBytes, combined)
  const staging = pair === undefined ? undefined : await mkdtemp(join(pair.drafts, '.muse-draft-pair-'))
  const requestCopy = staging === undefined ? undefined : join(staging, 'request.json')
  const mixCopy = staging === undefined ? undefined : join(staging, 'playback.wav')
  let outcome: SubprocessOutcome
  let output: string
  let stderr: string | undefined
  let playback: RenderedDraftMix | undefined
  try {
    if (pair !== undefined && request !== undefined && requestCopy !== undefined && mixCopy !== undefined) {
      const prepared = request.json.project === pair.project ? request.bytes
        : Buffer.from(JSON.stringify({ ...request.json, project: pair.project }))
      if (prepared.byteLength > config.maxInputBytes) throw new Error('Draft request exceeds the input limit')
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
    // The generator reports pyJianYingDraft's own message, which is English and can be long: it comes after what failed, cut short,
    // so the model reads it as the generator's detail rather than as an instruction of its own.
    const detail = summary.error.length > 600 ? `${summary.error.slice(0, 600)}…` : summary.error
    throw new Error(`剪映草稿没能生成，生成器原话：${detail}`)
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
  return { result, row, renderedMix }
}

/**
 * Build one episode with its selected backend and verify the reported saved-project identity.
 * @param subprocess - Managed process provider owning cancellation and teardown.
 * @param input - Bounded episode JSON file, saved editor root and, for a paired render, the Session workspace.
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
  const { result, renderedMix } = await runDraftScript(subprocess, input, backend, config, signal,
    { json: draftRequest, bytes: requestBytes })
  const libraryMismatch = process.platform === 'win32' ? await jianyingDraftLibraryMismatch(input.drafts_dir) : undefined
  const libraryWarning = libraryMismatch === undefined ? undefined : draftLibraryWarning(libraryMismatch)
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

/** Model-facing description: the batch call first, then the single-episode request file mode. */
const DESCRIPTION = '生成可编辑剪映草稿。批量：传 source、project、episodes，可带 switches 与 name_prefix；用户消息里的 json 代码块给出 source、project、episodes、switches 时，照原样传入；工具读取 episode_subtitles 写出的字幕时钟回执，镜头时长、画面或声音变化时该集列入 refused（subtitles_stale 与 changed_shots），台词、人名、待核选择或字幕规则变化时为 subtitles_stale 与 changed_inputs，先核同源回执和转写授权，不手改偏移。episode_subtitles build 默认只复用本地转写，transcription=inspect 只查原单，用户明确要求新建才传 request 并在核价确认后上传。准备素材、逐集生成，已生成且输入未变的集返回 existing，输入变化时另存唯一名称的新候选。配乐取 editing/NN-bgm.wav（先用 bgm_match 选曲、drama_bgm 合成纯音乐底轨），缺配乐的集列入 music_missing。'
  + '单集模式：write JSON 请求文件，包含 project、episode、name_prefix、按镜头顺序的 videos、subtitle_srt、timeline；Windows 保留原视频声音时写 audio_mode=embedded 并省略 audio，使用 aa剪映后端。未声明模式或 audio_mode=independent 时仍用 pyJianYingDraft 并要求 audio 为未混 BGM 的完整主音轨；Mac 暂不支持 embedded。bgm 绝对路径配 bgm_role=music_only；确实不加配乐时写 music_decision=none、decision_reason。要让草稿默认播放与成片相同的混音，rendered_output 填本次 resume=true 渲染返回的实际 MP4。可选 ending_audio、ending_effect，以及 ending、watermark 布尔开关（false 去掉片尾或 AI 标识），所有文件用绝对路径。字幕须带同源时钟回执；人工字幕写 subtitle_source=manual。含对白的审查混音不能当配乐重复叠加。只处理指定集，不覆盖已有草稿；质量疑点返回 warnings 与 review_path 供核对。返回草稿路径与实际实现身份；editor_open_verified=false 表示尚未在剪映打开验收。'

/**
 * The project and the episode of a `cut.json` path.
 * @param file - Absolute path of a cut file.
 * @returns The project folder (three folders above the episode's) and the episode number.
 * @throws When the path is not `<project>/exports/cut/epNN/cut.json`.
 */
export function projectOfCutFile(file: string): { project: string; episode: number } {
  const folder = dirname(file)
  const number = /^ep(\d+)$/u.exec(basename(folder))?.[1]
  if (basename(file) !== 'cut.json' || number === undefined || basename(dirname(folder)) !== 'cut' || basename(dirname(dirname(folder))) !== 'exports') {
    throw new ToolArgsError(['cut_file 应是项目里的 exports/cut/epNN/cut.json。'])
  }
  return { project: dirname(dirname(dirname(folder))), episode: Number(number) }
}

/** A value that came out of parsed JSON. */
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }

/** Added to the description: drafts from a saved cut. */
const CUT_DESCRIPTION = '从已保存的剪辑出草稿：传 cut_file（项目里对应集的 exports/cut/epNN/cut.json），与 request_file、episodes 三选一。'
  + '每一段按剪辑的入点出点放进视频轨并保留视频自带声音，字幕用剪辑后的字幕，转场换成剪映自带的；剪映里没有对应的转场不会悄悄丢，列在返回的 dropped_transitions 里（含原因），'
  + '近似的转场写在 mapped_transitions 的 approximate 里，请把这两项告诉用户。这份草稿没有成片回执，质量固定为 needs_review，让用户在剪映里核对。'

/**
 * Build a draft from the saved cut of an episode.
 * @param subprocess - Managed process provider owning cancellation and teardown.
 * @param input - The project folder, its saved cut, the editor draft root and an optional name prefix.
 * @param config - Bundled runtime and deployment limits.
 * @param signal - Calling tool cancellation.
 * @returns The saved draft, with the transitions that were placed and those that were left out.
 */
export async function generateCutDraft(subprocess: SubprocessRuntime,
  input: { project: string; cut: CutState; draftsDir: string; namePrefix?: string }, config: Config, signal?: AbortSignal) {
  if (!isAbsolute(input.draftsDir) || !(await stat(input.draftsDir)).isDirectory()) throw new Error('Use an existing absolute editor draft root')
  const cut = await withProjectSources(input.project, input.cut)
  const delivery = await deliveryOf(input.project, cut.episode)
  const stamp = new Date().toISOString().replaceAll(/[-:]/gu, '').slice(0, 15)
  const prefix = (input.namePrefix ?? `${basename(input.project)}-`).replaceAll(/[\\/]/gu, '-')
  const request = cutDraftRequest(cut, { name: `${prefix}第${String(cut.episode).padStart(2, '0')}集-剪辑-${stamp}`, ...delivery,
    ...config.subtitleFontFamily === undefined ? {} : { subtitleFont: config.subtitleFontFamily } })
  const text = `${JSON.stringify(request, null, 2)}\n`
  if (Buffer.byteLength(text) > config.maxInputBytes) throw new Error('Draft request exceeds the input limit')
  const requestFile = join(cutDirectory(input.project, cut.episode), 'jianying-request.json')
  await writeFileSafely(input.project, requestFile, text)
  const { result, row } = await runDraftScript(subprocess, { request_file: requestFile, drafts_dir: input.draftsDir },
    { script: 'generate_cut_draft.py', library: 'pyJianYingDraft' }, config, signal)
  // The row is parsed JSON, so what is in a list is JSON.
  const list = (value: unknown): JsonValue[] => (Array.isArray(value) ? value as JsonValue[] : [])
  return { ...result, mapped_transitions: list(row['mapped_transitions']), dropped_transitions: list(row['dropped_transitions']) }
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

当前实例提供 jianying_draft。历史会话续做、升级后恢复或首次生成草稿时，以当前工具和技能为准，不以历史成功记录代替；不要沿用历史记录中的绝对开发路径、.desktop-build、sys.path 或 DraftGenerator 脚本来生成草稿。

两种调用各管一条路：
- **按已有剪辑导出**：传 cut_file，指向项目里的 exports/cut/epNN/cut.json。以这份剪辑的片段顺序、裁剪、音量、转场和字幕为准。这条路径不读 editing/NN-timeline.json 的整集画面，也不含配乐。告诉用户可在剪映里另加配乐。
- **按项目源文件导出**：按集导出时传 source、project、episodes 与 switches；已有同源字幕回执就调 jianying_draft。缺失、失效或换镜时先核来源与授权，即使 next 提示 build 也不能据此发起云转写。单集 request_file 只用于人工字幕或旧请求。

单集请求要让草稿默认播放与成片完全相同的混音时，先用 resume=true 正式渲染，再在请求中将 rendered_output 填为本次实际返回的 MP4 绝对路径。这时请求写 audio_mode="independent"，audio 用本次 drama_render prepare 返回的 render_preview.audio.master_path，videos、timeline、配乐和片尾复用实际成片的输入，subtitle_srt 取 render_preview.subtitle.path；drafts_dir 传项目内本集 02_剪映草稿 目录的绝对路径。原声、BGM 和片尾音仍分别保留供编辑。工具会核对同版成片与输入并回读保留的播放混音；仍须实机打开、播放和重开验收。

原生工具失败时核查本次实际错误与当前打包资源，不静默退回旧脚本或另装依赖绕过。

Windows 旧草稿原样保留，补做时另存唯一名称的新候选。用户明确要求移除某一份旧稿时，调用 jianying_draft_remove，在 Muse 内核对名称和完整路径并确认后移入可恢复目录。拒绝或无答复时保留原稿。

**配乐只管按集的这条路。** 按集导出而且用户要配乐时，先完成本集 BGM 再一起导入：重新读取 tweet-drama-background-render 的 references/story-bgm-selection.md，根据真实剧本、对白、剧情发展和采用画面用 bgm_match 选曲，drama_bgm 合成并核验纯音乐底轨，再调用 jianying_draft。生成纯音乐底轨不要求先渲染整集 MP4；保留视频原声。新作每集默认两段完整、不同的音乐，在剧情转折处自然衔接。只有本次明确选择或复核已认可的旧版时才采用单曲、留白或全原声。相邻两集尽量不重复。按实测响度合成的底轨默认以增益 1 导入，保留明确指定的较低增益或静音。已调低的分轨不要重复降音，配套成片只用同版原底轨。试听对白和停顿处，确认配乐听得见且不盖对白。回读实际 BGM 轨道、覆盖时间和音量，片尾音不算正文 BGM。旧 no_bgm 配置不是当前用户明确不要配乐；确实不加配乐时关闭 switches.music，单集请求写 music_decision="none" 和 decision_reason。缺配乐时保留候选并处理返回的提醒，不把草稿创建成功当作配乐完成，也不新增用户审批。` })
  const manifest = fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-drama-skills/package.json'))
    .replace(/([\\/])app\.asar([\\/])/u, '$1app.asar.unpacked$2')
  const skillsDir = join(dirname(manifest), 'skills')
  const draftsRoot = async (given: string | undefined, cwd: string): Promise<string> => {
    if (given !== undefined) {
      const directory = resolve(cwd, given)
      await protectDraftDestination(directory)
      return directory
    }
    const settings = ctx.get('settings')
    const saved = settings === undefined ? undefined : await draftDirectory(settings)
    if (saved?.status !== 'ready') throw new ToolArgsError(['剪映草稿根目录尚未设置：先调用 drama_draft_dir 取得或设置根目录，或传 drafts_dir。'])
    await protectDraftDestination(saved.path)
    return saved.path
  }
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'jianying_draft',
    description: DESCRIPTION + CUT_DESCRIPTION,
    parameters: {
      source: { type: 'string', enum: ['local'], description: '批量模式：local=本机项目。' },
      project: { type: 'string', description: '批量模式：本机项目根目录（相对路径以工作区为基准）。' },
      episodes: { type: 'array', items: { type: 'integer' }, description: `批量模式集号，与 request_file 二选一；每次最多生成 ${String(config.maxEpisodesPerCall ?? 10)} 集，其余列入 not_started。` },
      switches: { type: 'object', additionalProperties: false, description: '批量模式开关；省略时按项目交付设置。', properties: {
        subtitles: { type: 'boolean', description: '是否带字幕，默认 true。' },
        music: { type: 'boolean', description: '是否导入 editing/NN-bgm.wav 配乐，默认 true；false 表示本次不加配乐。' },
        ending: { type: 'boolean', description: 'false 去掉片尾。' },
        watermark: { type: 'boolean', description: 'false 去掉 AI 内容标识。' },
        watermark_text: { type: 'string', description: 'AI 内容标识文字，最多 40 字。' },
      } },
      name_prefix: { type: 'string', description: '批量模式草稿名前缀，默认项目目录名加 -。' },
      request_file: { type: 'string', description: '单集模式：已写好的单集 JSON 请求文件；相对路径以工作区为基准。' },
      cut_file: { type: 'string', description: '已保存的剪辑（exports/cut/epNN/cut.json）；与 request_file、episodes 三选一。' },
      drafts_dir: { type: 'string', description: '剪映草稿根目录；默认取 drama_draft_dir 保存的目录。单集请求带 rendered_output 时传项目内本集 02_剪映草稿 目录。' },
    },
    output: { schema: { type: 'object', additionalProperties: true },
      render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] },
    execute: async (args, exec) => {
      const cwd = exec.agent?.session.header.cwd ?? process.cwd()
      if (args.cut_file !== undefined) {
        if (args.episodes !== undefined || args.request_file !== undefined) throw new ToolArgsError(['cut_file、request_file 与 episodes 三选一。'])
        const { project, episode } = projectOfCutFile(resolve(cwd, args.cut_file))
        const real = await projectIn(cwd, project).catch((error: unknown) => {
          throw new ToolArgsError([error instanceof Error ? error.message : String(error)])
        })
        const cut = await loadCut(cutFilePath(real, episode))
        if (cut === undefined) throw new ToolArgsError([`第 ${String(episode)} 集还没有保存过剪辑。`])
        return await generateCutDraft(ctx.subprocess, { project: real, cut, draftsDir: await draftsRoot(args.drafts_dir, cwd),
          ...args.name_prefix === undefined ? {} : { namePrefix: args.name_prefix } }, config, exec.signal)
      }
      if (args.request_file !== undefined) {
        if (args.episodes !== undefined) throw new ToolArgsError(['request_file 与 episodes 二选一。'])
        return await generateJianyingDraft(ctx.subprocess, {
          request_file: resolve(cwd, args.request_file), drafts_dir: await draftsRoot(args.drafts_dir, cwd), workspace: cwd,
        }, config, exec.signal)
      }
      if (args.episodes === undefined || args.source === undefined || args.project === undefined) {
        throw new ToolArgsError(['批量模式需要 source、project 和 episodes；单集模式传 request_file。'])
      }
      const episodes = args.episodes
      if (episodes.length === 0 || episodes.length > 100 || new Set(episodes).size !== episodes.length
        || episodes.some(episode => !Number.isSafeInteger(episode) || episode < 1)) throw new ToolArgsError(['episodes 须为 1–100 个不重复的正整数集号。'])
      const switches = args.switches ?? {}
      if (switches.watermark_text !== undefined && Array.from(switches.watermark_text).length > 40) throw new ToolArgsError(['watermark_text 最多 40 字。'])
      if (switches.subtitles === false) throw new ToolArgsError(['本机项目的批量草稿总是带本集字幕；不需要字幕时请在剪映中关闭字幕轨。'])
      const project = isAbsolute(args.project) ? args.project : resolve(cwd, args.project)
      const draftsDir = await draftsRoot(args.drafts_dir, cwd)
      return await runDraftBatch({ project, display: args.project, episodes, switches,
        namePrefix: args.name_prefix ?? defaultNamePrefix(project), draftsDir }, {
        ffmpegPath: config.ffmpegPath ?? 'ffmpeg', ffprobePath: config.ffprobePath ?? 'ffprobe', skillsDir,
        maxEpisodesPerCall: config.maxEpisodesPerCall ?? 10,
        ...(config.defaultSubtitleVisual === undefined ? {} : { defaultSubtitleVisual: config.defaultSubtitleVisual }),
        ...(config.landscapeSubtitleVisual === undefined ? {} : { landscapeSubtitleVisual: config.landscapeSubtitleVisual }),
        ...(config.enforceSubtitleVisual === undefined ? {} : { enforceSubtitleVisual: config.enforceSubtitleVisual }),
        ...(process.platform === 'win32' ? { draftLibrary: jianyingDraftLibraryMismatch } : {}),
        generate: async (requestFile, root, signal) => {
          const result = await generateJianyingDraft(ctx.subprocess, { request_file: requestFile, drafts_dir: root }, config, signal)
          const [draft] = result.drafts
          if (draft === undefined) throw new Error('Draft generator returned no saved draft')
          return { path: draft.path, musicMissing: result.warnings.some(warning => warning.startsWith(MUSIC_REMINDER)) }
        },
      }, exec.signal)
    },
  })))
}
