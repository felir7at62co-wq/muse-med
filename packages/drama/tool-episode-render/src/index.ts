/**
 * `drama_render`: the short-drama pipeline's episode renderer, as one
 * model-facing tool.
 *
 * Project medium and timeline delivery geometry determine output treatment.
 * Explicit 3D animation omits added marks and endings. Photorealistic and
 * unclassified legacy projects retain the marked two-second ending; missing
 * classification is reported. Explicit project subtitle and linear mix settings
 * override the existing delivery defaults; rate control is unchanged.
 *
 * `subtitles`, `prepare`, `render`, and `stage_delivery` write; `verify` preserves
 * its video and SRT but may save glyph evidence. Everything that makes a
 * render impossible throws with a Chinese repair instruction. The delivered
 * file's own properties do not throw: `render` and `verify` report them as
 * checks, so one call tells the operator everything that needs fixing while
 * still handing back the file and its measurements.
 *
 * @module @deepseek-ai/dsh-tool-episode-render
 */

import { copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { AUDIO_MIX_RESULT_SCHEMA, previewAudio } from './audio.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createVideoSourceQaVerifier, type VideoSourceQaVerifier } from '@deepseek-ai/dsh-tool-video-inspect/source-qa'
import z from '@deepseek-ai/schemastery'
import { FONT_FAMILY_PATTERN, deliveryRenderSettings } from './delivery.ts'
import { deliveryPolicyFor, resolveDeliveryPolicy } from './delivery-policy.ts'
import { readBgmPlan } from './bgm.ts'
import { BGM_LICENSE_RECORD_TOOL_SCHEMA, LICENSE_INFO_TOOL_SCHEMA } from '@deepseek-ai/dsh-bgm-license-info'
import { createMediaToolkit } from './ffmpeg.ts'
import { buildEpisodeCues } from './cues.ts'
import type { BuiltCues } from './cues.ts'
import { episodeNumberOf, episodePaths } from './paths.ts'
import { parseShotManifest, prepareEpisode, readJsonDocument, verifyPreparedSubtitleClock } from './prepare.ts'
import { sourceChecks } from './quality-route.ts'
import { buildRenderPreview, renderPreviewWarnings } from './preview.ts'
import { buildReport, NO_MEDIA, NO_TAIL_FRAME, type ReportInput } from './report.ts'
import { renderEpisode, type RenderInput } from './render.ts'
import type { BgmPlanReport, DeliverySubtitleVisual, DramaRenderMethod, DramaRenderReport, EndingEffectFit, MediaToolkit, RenderCheck, RenderSettings } from './types.ts'
import { verifyEpisode } from './verify.ts'
import { stageDeliveryForSession } from './stage-candidate-review.ts'
import { registerDramaVideo } from './video.ts'
import { resolveSubtitleOverlay } from './subtitle-plan.ts'
import { readTimeline } from './timeline.ts'
import { reviewSpeechCoverage, type SpeechCoverageReport } from './speech-coverage.ts'
import { measureSubtitleLayout } from './subtitle-layout.ts'
import { fitSubtitleCues } from './subtitle-fit.ts'
import { formatSrtDocument, normalizeSubtitleDisplay, readSubtitleCues, subtitleDisplayWarnings } from './subtitles.ts'
import { StaleSubtitleClockError, subtitleClockPath, writeDerivedSubtitleClock } from './subtitle-clock.ts'
import type { SourceQaEvidenceBinding, SourceQaVerifier } from './source-qa.ts'
import { createContentReviewVerifier, unattendedReviewMode, type ContentReviewVerifier } from './content-review.ts'
import { registerLocalDialoguePatchTool } from './local-dialogue-patch-tool.ts'
import { registerLocalClipTool } from './local-clip-tool.ts'
import { createLocalClipRepairVerifier } from './local-clip-evidence.ts'
import { createSourceClockConformVerifier } from './source-clock-conform-evidence.ts'
import { registerContentListeningTool } from './content-listening-tool.ts'
import { createOfflinePronunciationVerifier, type OfflinePronunciationVerifier } from './offline-pronunciation-evidence.ts'
import { createLocalDialogueSourceVerifier, type LocalDialogueSourceVerifier } from './local-dialogue-patch-origin.ts'
import { installOfflineWordEvidence, type OfflineWordReceiptVerifier } from './offline-word-evidence.ts'
import { openIssuedReceiptLedger, type IssuedReceiptLedger } from './issued-receipts.ts'
import { createSourceSubtitleScanner, isTaskUnattended } from './source-subtitles-preflight.ts'

export type { MediaCommandOutcome, ProcessChannel, RenderSettings } from './types.ts'
export { prepareStagedEpisodeAudio, stagedEpisodeEndingAssets } from './prepare.ts'
export type { EpisodeSourceCapture } from './episode-source-capture.ts'
export type { SourceQaStagedAccess } from './source-qa.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Verify clip and dialogue repair receipts before the background renderer reuses a source. */
    episodeLocalSourceVerification: (session: Parameters<VideoSourceQaVerifier>[0],
      binding: SourceQaEvidenceBinding, signal: AbortSignal) => Promise<void>
  }
}
export type { PreparedSubtitleClockInputs } from './prepare.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'tool-episode-render'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /** A pending episode verification can resume at the original registered render operation. */
    'drama-render/verification-state': {
      project: string
      episode: string
      callId: string
      status: 'waiting' | 'resumed' | 'cancelled'
      detail: string
    }
  }
}

/** The tool registry this plugin contributes `drama_render` to. */
export const inject = ['tools']

/** ffmpeg executable used when the deployment does not name one. */
const DEFAULT_FFMPEG = 'ffmpeg'

/** ffprobe executable used when the deployment does not name one. */
const DEFAULT_FFPROBE = 'ffprobe'

/** Gain applied to the episode's own master audio, as the operator approved it. */
const DEFAULT_MASTER_VOLUME = 1.45

/** Gain applied to the BGM bed, as the operator approved it. */
const DEFAULT_BGM_VOLUME = 0.24

/** Font directory used when the deployment does not name one. */
const DEFAULT_FONTS_DIR = 'C:/Windows/Fonts'

/** Default ASS font families for deployments without overrides. */
const DEFAULT_SUBTITLE_FONT_FAMILY = 'SimHei'
const DEFAULT_WATERMARK_FONT_FAMILY = 'Microsoft YaHei'

/**
 * Plugin config. Every field is a deployment-varying choice: where the media
 * binaries are, the two audio gains the operator approved, whether the GPU
 * encoder is probed, and the font directory and families. The delivery
 * geometry and frame rate are captured from the project into the timeline;
 * ending and watermark treatment are selected by the explicit visual medium.
 */
export interface Config {
  /**
   * Low-risk prepared shots selected for local decode checks, in percent.
   */
  sourceSamplePercent?: number
  /** Expose the audio review tool where deployment explicitly provisions it. */
  enableContentListeningReview?: boolean
  /** Expose local dialogue repair when the deployment provisions local pronunciation checks. */
  enableLocalDialoguePatch?: boolean
  /** Expose same-clock local clip repair and source clock conformance, and accept their reviewed outputs as sources. */
  enableLocalClipRepair?: boolean
  /** Optional deployment fallback for timelines without an ending-effect fit. */
  defaultEndingEffectFit?: EndingEffectFit
  /** Optional deployment fallback for projects without an explicit subtitle style. */
  defaultSubtitleVisual?: DeliverySubtitleVisual | undefined
  /** Enforce the product subtitle target for old projects and timelines. */
  enforceSubtitleVisual?: boolean
  /** Normalize dialogue display punctuation and line breaks during rendering. */
  normalizeSubtitleText?: boolean
  /** ffmpeg executable; defaults to `ffmpeg` from `PATH`. */
  ffmpegPath?: string
  /** ffprobe executable; defaults to `ffprobe` from `PATH`. */
  ffprobePath?: string
  /** Gain applied to the episode's own master audio; defaults to 1.45. */
  masterVolume?: number
  /** Gain applied to the BGM bed; defaults to 0.24. */
  bgmVolume?: number
  /** Maximum final BGM multiplier; default 8, independent of original-dialogue gain. */
  maxBgmVolume?: number
  /** Whether the GPU encoder is probed before each render; defaults to true. */
  preferNvenc?: boolean
  /** Directory libass resolves the subtitle font from; defaults to `C:/Windows/Fonts`. */
  fontsDir?: string
  /** ASS subtitle font family; nonblank, no commas or line breaks; defaults to SimHei. */
  subtitleFontFamily?: string
  /** ASS watermark font family; nonblank, no commas or line breaks; defaults to Microsoft YaHei. */
  watermarkFontFamily?: string
}

/** Validated deployment config, including gain ranges and ASS-safe font families. */
export const Config: z<Config> = z.object({
  sourceSamplePercent: z.number().min(0).max(100).step(1).default(15),
  enableContentListeningReview: z.boolean().default(false),
  enableLocalDialoguePatch: z.boolean().default(false),
  enableLocalClipRepair: z.boolean().default(false),
  defaultEndingEffectFit: z.union(['source_once', 'stretch_to_window']),
  normalizeSubtitleText: z.boolean().default(false),
  enforceSubtitleVisual: z.boolean().default(false),
  defaultSubtitleVisual: z.union([z.const(undefined), z.object({
    schema_version: z.const(1).required(),
    reference_width: z.number().min(1).max(16384).required(),
    reference_height: z.number().min(1).max(16384).required(),
    font_size_px: z.number().min(0.001).max(16384).required(),
    outline_px: z.number().min(0).max(100).required(),
    center_y_ratio: z.number().min(0).max(1).required(),
    max_width_ratio: z.number().min(0.001).max(1).required(),
    font_family: z.string().pattern(FONT_FAMILY_PATTERN),
  })]),
  ffmpegPath: z.string().default(DEFAULT_FFMPEG),
  ffprobePath: z.string().default(DEFAULT_FFPROBE),
  masterVolume: z.number().min(0).max(8).default(DEFAULT_MASTER_VOLUME),
  bgmVolume: z.number().min(0).max(8).default(DEFAULT_BGM_VOLUME),
  maxBgmVolume: z.number().min(0).max(8).default(8),
  preferNvenc: z.boolean().default(true),
  fontsDir: z.string().default(DEFAULT_FONTS_DIR),
  subtitleFontFamily: z.string().pattern(FONT_FAMILY_PATTERN).default(DEFAULT_SUBTITLE_FONT_FAMILY),
  watermarkFontFamily: z.string().pattern(FONT_FAMILY_PATTERN).default(DEFAULT_WATERMARK_FONT_FAMILY),
})

/** Internal call arguments after the tool's snake_case parameters are mapped. */
interface DramaRenderArguments {
  /** The operation to run. */
  method: DramaRenderMethod
  /** Project root holding `video/`, `audio/`, `editing/`, and `exports/`. */
  project: string
  /** Episode number. */
  episode: number
  /** Path of the shot-sources manifest; required by `prepare`. */
  shots?: string
  /** Path of the per-shot line plan; required by `subtitles`. */
  lines?: string
  /** Optional recognition alignment for `subtitles`, whose times replace the measured ones. */
  alignment?: string
  /** Path of the episode timeline; required by `render` and `verify`. */
  timeline?: string
  /** Path of the subtitle to install, burn, or check. */
  subtitleSrt?: string
  /** Optional explicit decisions for dialogue already burned into source pictures. */
  subtitlePlan?: string
  /** Existing cloud-receipt mapping for the read-only speech comparison. */
  speechTranscripts?: string
  /** Optional source-bound caller listening statements. */
  speechDecisions?: string
  /** Last body shot this render delivers; required by `render`. */
  lastShot?: number
  /** BGM bed; required by `render`. */
  bgm?: string
  /** Optional episode/segments music plan to report, not a listening verdict. */
  bgmPlan?: string
  /** Composer receipt for audition evidence or strict render issuance. */
  bgmGeneration?: string
  /** Explicit project-owned audio profile. */
  mixProfile?: string
  /** Original sound for an audio audition; defaults to the episode master. */
  audio?: string
  /** Audio audition offset on the body timeline. */
  startSeconds?: number
  /** Audio audition duration, at most 60 seconds. */
  durationSeconds?: number
  /** Explicit intended use for an audio preview's advisory music license report. */
  intendedUse?: 'commercial' | 'non_commercial' | 'unknown'
  /** Ending sound; required only for photorealistic or legacy marked delivery. */
  endingAudio?: string
  /** Ending effect video; required only for photorealistic or legacy marked delivery. */
  endingEffect?: string
  /** Delivered file; required by `verify` and `stage_delivery`, defaulted for `render`. */
  output?: string
  /** Exact saved draft directory for `stage_delivery`. */
  draft?: string
  /** Whether `render` ignores its per-shot cache. */
  force?: boolean
  /** Whether `render` resumes from an exact verified candidate and preserves existing outputs. */
  resume?: boolean
}

/** What every resolved call carries. */
interface CallBase {
  /** Absolute project root. */
  readonly project: string
  /** Two-digit episode number. */
  readonly episode: string
}

/** A resolved `prepare` call: the manifest and the subtitle it installs. */
interface PrepareCall extends CallBase {
  /** The operation to run. */
  readonly method: 'prepare'
  /** Absolute path of the shot-sources manifest. */
  readonly shotsPath: string
  /** Absolute path of the subtitle to install. */
  readonly subtitleSrt: string
  /** Optional existing source-bound recognition receipts for measuring and splitting long cues. */
  readonly transcriptsPath?: string
  /** Inputs for one source-bound rebuild if the original generated subtitle has a stale clock. */
  readonly subtitleRepair?: { readonly linesPath: string | undefined; readonly alignmentPath: string | undefined }
  /** Optional BGM bed selected for the later render preview. */
  readonly bgm?: string
  /** Optional plan selected for the later render preview. */
  readonly bgmPlan?: string
  /** Optional absolute authored subtitle-overlay plan. */
  readonly subtitlePlan?: string
}

/** A resolved `subtitles` call: the manifest, the declared lines, and the SRT to write. */
interface SubtitlesCall extends CallBase {
  /** The operation to run. */
  readonly method: 'subtitles'
  /** Absolute path of the shot-sources manifest. */
  readonly shotsPath: string
  /** Absolute path of the per-shot line plan. */
  readonly linesPath: string
  /** Absolute path of the per-shot alignment document. */
  readonly alignmentPath: string
  /** Absolute path of the SRT to write. */
  readonly subtitleSrt: string
}

/** A resolved `render` call: every input the delivery is built from. */
interface RenderCall extends CallBase, Omit<RenderInput, 'toolkit' | 'settings' | 'project' | 'episode' | 'sourceQaVerifier'> {
  /** The operation to run. */
  readonly method: 'render'
}

/** A resolved `verify` call: the delivered file and the two inputs it claims to follow. */
interface VerifyCall extends CallBase {
  /** The operation to run. */
  readonly method: 'verify'
  /** Absolute path of the delivered file to check. */
  readonly output: string
  /** Absolute path of the timeline the delivery claims to follow. */
  readonly timelinePath: string
  /** Absolute path of the subtitle the delivery claims to burn. */
  readonly subtitleSrt: string
}

type StageDeliveryCall = Omit<VerifyCall, 'method'> & {
  readonly method: 'stage_delivery'
  readonly draft: string
  readonly transcriptsPath?: string
  readonly decisionsPath?: string
}

/** One call with every path it needs already resolved. */
interface AudioPreviewCall extends CallBase {
  readonly method: 'audio_preview'
  readonly timelinePath: string
  readonly audio: string
  readonly bgm?: string
  readonly bgmPlan?: string
  readonly bgmGeneration?: string
  readonly intendedUse?: 'commercial' | 'non_commercial' | 'unknown'
  readonly profilePath: string
  readonly startSeconds: number
  readonly durationSeconds: number
}

interface SubtitleOverlayCall extends CallBase {
  readonly method: 'subtitle_overlay'
  readonly timelinePath: string
  readonly subtitleSrt: string
  readonly subtitlePlan: string
  readonly outputSrt?: string
}

interface SpeechCoverageCall extends CallBase {
  readonly method: 'speech_coverage'
  readonly shotsPath: string
  readonly timelinePath: string
  readonly subtitleSrt: string
  readonly transcriptsPath: string
  readonly decisionsPath?: string
}

/** A standalone glyph probe reads the current visual profile without rendering an episode. */
interface SubtitleLayoutCall extends CallBase {
  readonly method: 'subtitle_layout'
  readonly timelinePath: string
  readonly subtitleSrt: string
}

type ResolvedCall = PrepareCall | RenderCall | VerifyCall | SubtitlesCall | AudioPreviewCall | SubtitleOverlayCall
  | SpeechCoverageCall | SubtitleLayoutCall | StageDeliveryCall

/**
 * Resolve one call's configuration into the settings every method takes.
 * @param config - The validated plugin config.
 * @returns The binaries, gains, encoder preference, font directory and families.
 */
export function resolveSettings(config: Config = {}): RenderSettings {
  if (config.enforceSubtitleVisual && config.defaultSubtitleVisual === undefined) {
    throw new Error('产品字幕视觉配置缺失。')
  }
  return {
    ...(config.defaultEndingEffectFit === undefined ? {} : { defaultEndingEffectFit: config.defaultEndingEffectFit }),
    ...(config.normalizeSubtitleText ? { normalizeSubtitleText: true } : {}),
    ...(config.defaultSubtitleVisual === undefined ? {} : { defaultSubtitleVisual: config.defaultSubtitleVisual }),
    ...(config.enforceSubtitleVisual ? { enforceSubtitleVisual: true } : {}),
    ffmpeg: config.ffmpegPath ?? DEFAULT_FFMPEG,
    ffprobe: config.ffprobePath ?? DEFAULT_FFPROBE,
    masterVolume: config.masterVolume ?? DEFAULT_MASTER_VOLUME,
    bgmVolume: config.bgmVolume ?? DEFAULT_BGM_VOLUME,
    maxBgmVolume: config.maxBgmVolume ?? 8,
    preferNvenc: config.preferNvenc ?? true,
    fontsDir: config.fontsDir ?? DEFAULT_FONTS_DIR,
    subtitleFontFamily: config.subtitleFontFamily ?? DEFAULT_SUBTITLE_FONT_FAMILY,
    watermarkFontFamily: config.watermarkFontFamily ?? DEFAULT_WATERMARK_FONT_FAMILY,
  }
}

/** Demand one argument a method cannot run without. */
function required<T>(value: T | undefined, method: DramaRenderMethod, field: string, fix: string): T {
  if (value === undefined) throw new Error(`drama_render ${method} 需要 ${field}：${fix}`)
  return value
}

/**
 * Narrow one call's arguments to the paths its method cannot run without.
 *
 * Common requirements are checked before files are opened. Ending paths are
 * required asynchronously by render only after resolving the delivery medium.
 * @param args - The dispatched arguments; relative input and output paths are based on `project`.
 * @returns The resolved call, with every path absolute.
 * @throws {Error} When the method's required arguments are missing or the episode number is not a positive integer.
 */
export function resolveCall(args: DramaRenderArguments): ResolvedCall {
  if (!Number.isInteger(args.episode) || args.episode < 1) {
    throw new Error(`drama_render 的 episode 必须是正整数集号，收到 ${JSON.stringify(args.episode)}。`
      + '请填 1、2、3 这样的集号，工具会补成两位（01、02、03）。')
  }
  const project = resolve(args.project)
  const episode = episodeNumberOf(args.episode)
  const paths = episodePaths(project, episode)
  if ((args.speechTranscripts !== undefined && !['speech_coverage', 'prepare', 'stage_delivery'].includes(args.method))
    || (args.speechDecisions !== undefined && !['speech_coverage', 'stage_delivery'].includes(args.method))) {
    throw new Error('speech_transcripts 仅用于 prepare、speech_coverage 或严格 stage_delivery；speech_decisions 仅用于 speech_coverage 或严格 stage_delivery。')
  }
  if (args.method === 'stage_delivery' && args.speechDecisions !== undefined && args.speechTranscripts === undefined) {
    throw new Error('stage_delivery 的 speech_decisions 需要同时提供 speech_transcripts。')
  }
  if (args.method === 'speech_coverage') {
    if (args.subtitlePlan !== undefined) throw new Error('speech_coverage 需要最终完整显示的 SRT，不接受删减外加字幕的 subtitle_plan。')
    return { method: 'speech_coverage', project, episode,
      shotsPath: resolve(project, required(args.shots, 'speech_coverage', 'shots', '需要声明实际画面源及可选独立 audio 的成片清单。')),
      timelinePath: resolve(project, required(args.timeline, 'speech_coverage', 'timeline', '需要当前镜头起点和时长。')),
      subtitleSrt: resolve(project, required(args.subtitleSrt, 'speech_coverage', 'subtitle_srt', '需要最终完整显示的 SRT，不是删减后的 overlay。')),
      transcriptsPath: resolve(project, required(args.speechTranscripts, 'speech_coverage', 'speech_transcripts',
        '需要现有云转写映射 {"shots":[{"shot":1,"receipt":"transcript/jobs/clip-v1.json"}]}。')),
      ...(args.speechDecisions === undefined ? {} : { decisionsPath: resolve(project, args.speechDecisions) }) }
  }
  if (args.draft !== undefined && args.method !== 'stage_delivery') {
    throw new Error('draft 仅用于 stage_delivery。')
  }
  if (args.subtitlePlan !== undefined && (args.method === 'verify' || args.method === 'stage_delivery'
    || args.method === 'subtitles' || args.method === 'subtitle_layout')) {
    throw new Error('subtitle_plan 仅用于 prepare、render 或 subtitle_overlay；verify 与 stage_delivery 请传实际 resolved-overlay.srt。')
  }
  if (args.method === 'subtitle_layout') {
    return { method: 'subtitle_layout', project, episode,
      timelinePath: resolve(project, required(args.timeline, 'subtitle_layout', 'timeline', '需要已准备的项目交付样式和分辨率。')),
      subtitleSrt: resolve(project, required(args.subtitleSrt, 'subtitle_layout', 'subtitle_srt', '需要原始待检查的 SRT，不猜字幕文字。')) }
  }
  if (args.method === 'prepare') {
    const repair = args.lines === undefined && args.alignment === undefined ? undefined : {
      linesPath: args.lines === undefined ? undefined : resolve(project, args.lines),
      alignmentPath: args.alignment === undefined ? undefined : resolve(project, args.alignment),
    }
    return {
      method: 'prepare',
      project,
      episode,
      shotsPath: resolve(project, required(args.shots, 'prepare', 'shots',
        '成片清单的路径，内容形如 {"shots":[{"shot":1,"video":"media/02/p1-clean.mp4"}]}。')),
      subtitleSrt: resolve(project, required(args.subtitleSrt, 'prepare', 'subtitleSrt',
        '本集 SRT 字幕的路径，prepare 会把它装到 editing/<集>.srt 供烧录。')),
      ...(args.speechTranscripts === undefined ? {} : { transcriptsPath: resolve(project, args.speechTranscripts) }),
      ...(repair === undefined ? {} : { subtitleRepair: repair }),
      ...(args.bgm === undefined ? {} : { bgm: resolve(project, args.bgm) }),
      ...(args.bgmPlan === undefined ? {} : { bgmPlan: resolve(project, args.bgmPlan) }),
      ...(args.subtitlePlan === undefined ? {} : { subtitlePlan: resolve(project, args.subtitlePlan) }),
    }
  }
  if (args.method === 'subtitles') {
    return {
      method: 'subtitles',
      project,
      episode,
      shotsPath: resolve(project, required(args.shots, 'subtitles', 'shots',
        '成片清单的路径，内容形如 {"shots":[{"shot":1,"video":"media/02/p1-clean.mp4"}]}。')),
      linesPath: resolve(project, required(args.lines, 'subtitles', 'lines',
        '台词计划的路径，内容形如 {"shots":[{"shot":1,"lines":["第一句","第二句"]}]}；'
        + '每镜按原文顺序去标点、按语义切成单行字幕；每条不超过 14 个有效字，长句须分别取得发声时间。')),
      alignmentPath: resolve(project, required(args.alignment, 'subtitles', 'alignment',
        '语音识别对齐文档的路径，内容形如 {"shots":[{"shot":1,"cues":[{"text":"识别文本","start":0.0,"end":0.8}]}]}；'
        + '每镜的时间必须来自对该镜成片的识别，镜内相对秒数；字幕显示文字取 lines 中按原文切分的无标点文本。')),
      subtitleSrt: resolve(project, args.subtitleSrt ?? paths.subtitle),
    }
  }
  if (args.method === 'audio_preview') {
    return {
      method: 'audio_preview', project, episode,
      timelinePath: resolve(project, required(args.timeline, 'audio_preview', 'timeline', '正文时间线 JSON。')),
      audio: resolve(project, args.audio ?? paths.masterAudio),
      ...(args.bgm === undefined ? {} : { bgm: resolve(project, args.bgm) }),
      ...(args.bgmPlan === undefined ? {} : { bgmPlan: resolve(project, args.bgmPlan) }),
      ...(args.bgmGeneration === undefined ? {} : { bgmGeneration: resolve(project, args.bgmGeneration) }),
      ...(args.intendedUse === undefined ? {} : { intendedUse: args.intendedUse }),
      profilePath: resolve(project, required(args.mixProfile, 'audio_preview', 'mixProfile', '项目内显式音频配置 JSON。')),
      startSeconds: required(args.startSeconds, 'audio_preview', 'startSeconds', '正文起点，秒。'),
      durationSeconds: required(args.durationSeconds, 'audio_preview', 'durationSeconds', '试听时长，大于 0 且最多 60 秒。'),
    }
  }
  if (args.method === 'render') {
    const lastShot = required(args.lastShot, 'render', 'lastShot',
      '本集最后一个镜头号，例如 9；时间线里 shot <= lastShot 的镜头数必须正好等于它。')
    if (!Number.isInteger(lastShot) || lastShot < 1) {
      throw new Error(`drama_render render 的 lastShot 必须是正整数镜头号，收到 ${JSON.stringify(lastShot)}。`)
    }
    const timelinePath = resolve(project, required(args.timeline, 'render', 'timeline',
      '时间线 JSON 的路径，通常是 prepare 写出的 editing/<集>-timeline.json。'))
    const subtitleSrt = resolve(project, required(args.subtitleSrt, 'render', 'subtitleSrt',
      '本集 SRT 字幕的路径，通常是 prepare 装好的 editing/<集>.srt。'))
    const bgm = args.mixProfile === undefined
      ? required(args.bgm, 'render', 'bgm', '本集实际使用的 BGM 文件路径。') : args.bgm
    return {
      method: 'render',
      project,
      episode,
      timelinePath,
      subtitleSrt,
      ...(args.subtitlePlan === undefined ? {} : { subtitlePlan: resolve(project, args.subtitlePlan) }),
      lastShot,
      ...(bgm === undefined ? {} : { bgm: resolve(project, bgm) }),
      ...(args.mixProfile === undefined ? {} : { mixProfile: resolve(project, args.mixProfile) }),
      ...(args.bgmPlan === undefined ? {} : { bgmPlan: resolve(project, args.bgmPlan) }),
      ...(args.bgmGeneration === undefined ? {} : { bgmGeneration: resolve(project, args.bgmGeneration) }),
      ...(args.endingAudio === undefined ? {} : { endingAudio: resolve(project, args.endingAudio) }),
      ...(args.endingEffect === undefined ? {} : { endingEffect: resolve(project, args.endingEffect) }),
      output: resolve(project, args.output ?? paths.output),
      force: args.force ?? false,
      ...(args.resume === true ? { resume: true } : {}),
    }
  }
  if (args.method === 'subtitle_overlay') {
    return { method: 'subtitle_overlay', project, episode,
      timelinePath: resolve(project, required(args.timeline, 'subtitle_overlay', 'timeline', '需要 prepare 的时间线。')),
      subtitleSrt: resolve(project, required(args.subtitleSrt, 'subtitle_overlay', 'subtitle_srt', '需要保留的原始 SRT。')),
      subtitlePlan: resolve(project, required(args.subtitlePlan, 'subtitle_overlay', 'subtitle_plan', '需要明确的已有字幕决定文件。')),
      ...(args.output === undefined ? {} : { outputSrt: resolve(project, args.output) }) }
  }
  const method = args.method === 'stage_delivery' ? args.method : 'verify'
  const verification = {
    project,
    episode,
    timelinePath: resolve(project, required(args.timeline, method, 'timeline',
      '被检查成片所依据的时间线 JSON 路径。')),
    subtitleSrt: resolve(project, required(args.subtitleSrt, method, 'subtitleSrt',
      '被检查成片所烧录的 SRT 字幕路径。')),
    output: resolve(project, required(args.output, method, 'output',
      '要检查的成片文件路径，例如 export/<剧名>_第02集_成片.mp4。')),
  }
  return method === 'stage_delivery'
    ? { ...verification, method, draft: resolve(project, required(args.draft, method, 'draft',
      '本集 02_剪映草稿 下生成的草稿目录。')),
    ...(args.speechTranscripts === undefined ? {} : { transcriptsPath: resolve(project, args.speechTranscripts) }),
    ...(args.speechDecisions === undefined ? {} : { decisionsPath: resolve(project, args.speechDecisions) }) }
    : { ...verification, method }
}

interface PreparedQuality {
  episode?: Awaited<ReturnType<typeof prepareEpisode>>
  speech?: SpeechCoverageReport
  subtitles?: BuiltCues
}

/** The result of a `prepare` call that wrote nothing but its own layout. */
async function prepareReport(call: PrepareCall, prepared: Awaited<ReturnType<typeof prepareEpisode>>,
  settings: RenderSettings, overlay?: Awaited<ReturnType<typeof resolveSubtitleOverlay>>,
  verifyOfflineWords?: OfflineWordReceiptVerifier, quality?: PreparedQuality): Promise<DramaRenderReport> {
  const sources = new Map(prepared.shots.map(shot => [shot.source.shot, shot.video]))
  const policy = deliveryPolicyFor(prepared.timeline.delivery)
  let subtitle = overlay?.report.resolved_srt ?? episodePaths(call.project, call.episode).subtitle
  const displayWritten: string[] = []
  const fitWarnings: string[] = []
  if (settings.normalizeSubtitleText && overlay === undefined) {
    const displayWarnings = subtitleDisplayWarnings(prepared.cues)
    fitWarnings.push(...displayWarnings)
    let cues = normalizeSubtitleDisplay(prepared.cues)
    if (call.transcriptsPath !== undefined) {
      try {
        const coverage = await reviewSpeechCoverage({ project: call.project, timeline: prepared.timeline,
          sources: new Map(prepared.shots.map(shot => [shot.source.shot, shot.audio])),
          subtitleSrt: episodePaths(call.project, call.episode).subtitle, transcriptsPath: call.transcriptsPath,
          ...(verifyOfflineWords === undefined ? {} : { verifyOfflineWords }) })
        const toolkit = createMediaToolkit({ ffmpeg: settings.ffmpeg, ffprobe: settings.ffprobe, channel: settings.channel })
        if (quality) quality.speech = coverage
        const widths = new Map<string, boolean | null>()
        const fit = await fitSubtitleCues(cues, coverage, async (text) => {
          if (widths.has(text)) return widths.get(text) ?? null
          const measured = await measureSubtitleLayout({ toolkit, settings: deliveryRenderSettings(settings, policy.delivery),
            delivery: policy.delivery, cues: [{ index: 1, startSeconds: 0, endSeconds: 1, text }],
            directory: episodePaths(call.project, call.episode).cacheDir })
          displayWritten.push(...measured.written)
          const value = measured.report.entries[0]?.fits_available_width ?? null
          widths.set(text, value)
          return value
        })
        cues = fit.cues
        fitWarnings.push(...fit.warnings)
      } catch (error) {
        fitWarnings.push(`现有词级转写或字形测量不可用，未自动拆分长句：${String(error)}；请核对实际发声与字幕宽度。`)
      }
    } else {
      fitWarnings.push('未提供现有词级转写，长句不会猜测时间自动拆分；请测量宽度并按真实发声核对。')
    }
    const dir = await mkdtemp(resolve(call.project, 'editing', '.subtitle-display-'))
    subtitle = resolve(dir, `${call.episode}.srt`)
    const displayText = formatSrtDocument(cues)
    const clock = await writeDerivedSubtitleClock(episodePaths(call.project, call.episode).subtitle, subtitle, displayText)
    await writeFile(subtitle, displayText, 'utf8')
    displayWritten.push(subtitle)
    if (clock !== undefined) displayWritten.push(clock)
    if (displayWarnings.length) {
      await writeFile(`${subtitle}.review.txt`, displayWarnings.join('\n'), 'utf8')
      displayWritten.push(`${subtitle}.review.txt`)
    }
  } else if (call.transcriptsPath !== undefined && overlay !== undefined) {
    fitWarnings.push('已有烧录字幕的覆盖计划未自动重新切分；请核对外加字幕的实际宽度及发声时间。')
  }
  const preview = buildRenderPreview({ settings, delivery: policy.delivery,
    subtitle,
    master: episodePaths(call.project, call.episode).masterAudio,
    ...(call.bgm === undefined ? {} : { bgm: call.bgm }), ...(call.bgmPlan === undefined ? {} : { bgmPlan: call.bgmPlan }) })
  const warnings = [...prepared.warnings, ...renderPreviewWarnings(preview), ...overlay?.warnings ?? [], ...fitWarnings]
  let bgmPlan: BgmPlanReport | undefined
  if (call.bgm !== undefined && call.bgmPlan !== undefined) {
    try {
      bgmPlan = await readBgmPlan(call.bgmPlan, call.episode, prepared.timeline.bodyEndSeconds, call.bgm, call.project)
    } catch (error) {
      warnings.push(`prepare 已完成；可选 BGM 计划未核对：${call.bgmPlan}；${String(error)}；render 将重新校验。`)
    }
  }
  const reportInput: ReportInput = {
    method: 'prepare',
    renderPreview: preview,
    ...(bgmPlan === undefined ? {} : { bgmPlan }),
    project: call.project,
    episode: call.episode,
    timeline: prepared.timeline,
    sources,
    ...(policy.delivery.require_source_review === true ? {
      sourceReviewInputs: new Map(prepared.selectedSources.map(source => [source.shot, {
        source_sha256: source.sha256, ...(source.package === undefined ? {} : { package: source.package }),
      }])),
    } : {}),
    expectedDurationSeconds: Number(
      (prepared.timeline.bodyEndSeconds + deliveryPolicyFor(prepared.timeline.delivery).endingSeconds).toFixed(6),
    ),
    written: [...prepared.written, ...overlay?.written ?? [], ...displayWritten],
    ...(overlay === undefined ? {} : { subtitleOverlay: overlay.report }),
    output: '',
    encoder: '',
    gpuRequested: false,
    gpuUsed: false,
    encoderFallbackReason: '',
    encodedShots: [],
    reusedShots: [],
    tailFrame: NO_TAIL_FRAME,
    media: NO_MEDIA,
    checks: [],
    warnings,
    logPath: '',
  }
  return buildReport(reportInput)
}

/**
 * The result of a `subtitles` call.
 *
 * Line coverage and timing findings remain advisory. Partial candidates use a
 * separate SRT path so reviewing them does not overwrite an existing subtitle. How accurate the recognizer's own times are is
 * not judged here, so `speech_alignment` stays in `not_checked`.
 * @param call - The resolved call.
 * @param built - What the cue build read and wrote.
 * @returns The canonical report.
 */
function subtitlesReport(call: SubtitlesCall, built: BuiltCues): DramaRenderReport {
  const sources = new Map(built.shots.map(shot => [shot.source.shot, shot.video]))
  const checks: RenderCheck[] = built.failures.map(failure => ({
    id: failure.id,
    severity: 'warning',
    ok: false,
    detail: failure.detail,
    fix: failure.fix,
  }))
  const reportInput: ReportInput = {
    method: 'subtitles',
    project: call.project,
    episode: call.episode,
    timeline: built.timeline,
    sources,
    expectedDurationSeconds: Number((built.timeline.bodyEndSeconds + deliveryPolicyFor(built.timeline.delivery).endingSeconds).toFixed(6)),
    written: built.written,
    output: '',
    encoder: '',
    gpuRequested: false,
    gpuUsed: false,
    encoderFallbackReason: '',
    encodedShots: [],
    reusedShots: [],
    tailFrame: NO_TAIL_FRAME,
    media: NO_MEDIA,
    checks,
    warnings: built.warnings,
    logPath: '',
  }
  const report = buildReport(reportInput)
  return built.speechObservations.length ? { ...report, speech_observations: built.speechObservations } : report
}

async function prepareWithSubtitleRepair(call: PrepareCall, toolkit: MediaToolkit, settings: RenderSettings,
  sourceQaVerifier?: SourceQaVerifier) {
  const input = { toolkit, project: call.project, episode: call.episode, shotsPath: call.shotsPath, subtitleSrt: call.subtitleSrt,
    ...(sourceQaVerifier === undefined ? {} : { sourceQaVerifier }),
    ...(settings.defaultEndingEffectFit === undefined ? {} : { defaultEndingEffectFit: settings.defaultEndingEffectFit }),
    ...(settings.defaultSubtitleVisual === undefined ? {} : { defaultSubtitleVisual: settings.defaultSubtitleVisual }),
    ...(settings.enforceSubtitleVisual ? { enforceSubtitleVisual: true } : {}) }
  try {
    return await prepareEpisode(input)
  } catch (error) {
    if (!(error instanceof StaleSubtitleClockError) || call.subtitleRepair === undefined) throw error
  }
  const linesPath = required(call.subtitleRepair.linesPath, 'prepare', 'lines', '自动修复须同时提供台词计划和同源对齐。')
  const alignmentPath = required(call.subtitleRepair.alignmentPath, 'prepare', 'alignment', '自动修复须同时提供台词计划和同源对齐。')
  const editing = dirname(episodePaths(call.project, call.episode).subtitle)
  await mkdir(editing, { recursive: true })
  const directory = await mkdtemp(join(editing, call.episode + '-subtitle-repair-'))
  const candidate = join(directory, 'rebuilt.srt')
  const built = await buildEpisodeCues({ ...input, linesPath, alignmentPath, subtitleSrt: candidate, requireSourceHashes: true })
  if (!built.written.includes(candidate)) {
    throw new Error('字幕自动修复未通过对齐复验。请查看 ' + candidate + '.review.txt，保留旧字幕和原成片。')
  }
  const backup = join(directory, 'original.srt')
  const backupClock = subtitleClockPath(backup)
  await copyFile(call.subtitleSrt, backup)
  await copyFile(subtitleClockPath(call.subtitleSrt), backupClock)
  const previous = await readSubtitleCues(backup)
  if (previous.length !== built.cues.length || previous.some((cue, index) => cue.text !== built.cues[index]?.text)) {
    throw new Error('字幕自动修复会改变字幕文字或顺序。候选保存在 ' + candidate + '，请核对后选择版本。')
  }
  const repaired = await prepareEpisode({ ...input, subtitleSrt: candidate })
  return {
    ...repaired,
    written: [...built.written, backup, backupClock, ...repaired.written],
    warnings: [...repaired.warnings, '已按当前声音来源和切点重建生成字幕并复验。原字幕留在 ' + backup + '。'],
  }
}

/**
 * Run one `drama_render` call.
 * @param args - The dispatched arguments.
 * @param settings - The resolved binaries, gains, and encoder preference.
 * @param sourceQaVerifier - Optional Host-only current-Session issuance check for strict source adoption.
 * @param stagedSubtitleAudio - Optional Host-verified mapping from original audio references to private stage files.
 * @param sourceQaStage - Optional Host-captured source evidence in a private stage.
 * @param sourceQaExpectedSha - Host-verified source review digest for that stage.
 * @param contentReviewVerifier - Optional Host-only observation and listening-answer validation for delivery.
 * @param verifyOfflineWords - Validate local word timing against the originating Session's native result.
 * @param sourceSubtitleScan - Host-only local OCR access for unattended candidates and blocked staging.
 * @param quality - Prepared speech coverage and subtitle review inputs reused by the render.
 * @returns The canonical result; `ok` is false when a delivery check failed.
 * @throws {Error} When an argument is missing, an input is unusable, or a media command fails.
 */
export async function runDramaRender(
  args: DramaRenderArguments,
  settings: RenderSettings,
  sourceQaVerifier?: SourceQaVerifier,
  stagedSubtitleAudio?: (sourceAudio: string) => string,
  sourceQaStage?: import('./source-qa.ts').SourceQaStagedAccess,
  sourceQaExpectedSha?: string,
  contentReviewVerifier?: ContentReviewVerifier,
  verifyOfflineWords?: OfflineWordReceiptVerifier,
  sourceSubtitleScan?: RenderInput['sourceSubtitleScan'],
  quality?: PreparedQuality,
): Promise<DramaRenderReport> {
  const call = resolveCall(args)
  const toolkit = createMediaToolkit({ ffmpeg: settings.ffmpeg, ffprobe: settings.ffprobe, channel: settings.channel })
  if (call.method === 'subtitle_layout') {
    const timeline = await readTimeline(call.timelinePath, settings.enforceSubtitleVisual)
    const policy = await resolveDeliveryPolicy(
      call.project, timeline.delivery, settings.defaultSubtitleVisual, settings.enforceSubtitleVisual,
    )
    const originalCues = await readSubtitleCues(call.subtitleSrt)
    const cues = settings.normalizeSubtitleText ? normalizeSubtitleDisplay(originalCues) : originalCues
    const layout = await measureSubtitleLayout({ toolkit, settings: deliveryRenderSettings(settings, policy.delivery),
      delivery: policy.delivery, cues, directory: episodePaths(call.project, call.episode).cacheDir })
    return buildReport({ method: 'subtitle_layout', project: call.project, episode: call.episode, timeline,
      sources: new Map(), expectedDurationSeconds: timeline.bodyEndSeconds + policy.endingSeconds,
      subtitleLayout: layout.report, written: layout.written, output: '', encoder: '', gpuRequested: false, gpuUsed: false,
      encoderFallbackReason: '', encodedShots: [], reusedShots: [], tailFrame: NO_TAIL_FRAME, media: NO_MEDIA,
      checks: [], logPath: '', warnings: [...policy.warnings, ...layout.warnings,
        ...(settings.normalizeSubtitleText ? subtitleDisplayWarnings(originalCues) : []),
        ...(layout.report.status === 'not_requested' ? ['当前交付未启用 subtitle_visual，未生成字形探针；旧样式不变。'] : []),
        '字形探针只测白字与描边估量，不代表剪映外观、字幕同步或人工视觉验收通过。'] })
  }
  if (call.method === 'speech_coverage') {
    const timeline = await readTimeline(call.timelinePath, settings.enforceSubtitleVisual)
    const rows = parseShotManifest(await readJsonDocument(call.shotsPath, '成片清单'), call.shotsPath)
    const sources = new Map(rows.map(row => [row.shot, resolve(call.project, row.audio)]))
    const coverage = await reviewSpeechCoverage({ project: call.project, timeline, sources,
      subtitleSrt: call.subtitleSrt, transcriptsPath: call.transcriptsPath,
      ...(verifyOfflineWords === undefined ? {} : { verifyOfflineWords }),
      ...(call.decisionsPath === undefined ? {} : { decisionsPath: call.decisionsPath }) })
    return { ...buildReport({ method: 'speech_coverage', project: call.project, episode: call.episode, timeline,
      sources: new Map(rows.map(row => [row.shot, resolve(call.project, row.video)])),
      expectedDurationSeconds: timeline.bodyEndSeconds, written: [], output: '', encoder: '',
      gpuRequested: false, gpuUsed: false, encoderFallbackReason: '', encodedShots: [], reusedShots: [],
      tailFrame: NO_TAIL_FRAME, media: NO_MEDIA, checks: [{ id: 'subtitle_speech_candidates', severity: 'warning',
        ok: coverage.evidence_complete && coverage.findings.length === 0,
        detail: `${String(coverage.words.length)} 个识别词；${String(coverage.findings.length)} 项声文或词边界待核；同源证据完整=${String(coverage.evidence_complete)}。`,
        fix: '逐项核听引用的实际声音与最终完整显示 SRT，保留具体 reason；识别候选不等于真实发声，不能自动补字或猜时码。' }],
      warnings: [...coverage.warnings, '本次仅比较词级转写候选与最终完整显示 SRT；未执行听感或画面烧字验收，核听声明也不是 Host 声学证明。'],
      logPath: '' }), speech_coverage: coverage }
  }
  if (call.method === 'audio_preview') {
    const preview = await previewAudio({ ...call, toolkit, settings })
    return buildReport({ method: 'audio_preview', project: call.project, episode: call.episode,
      timeline: preview.timeline, sources: new Map(), expectedDurationSeconds: call.durationSeconds,
      written: preview.written, output: preview.output, encoder: '', gpuRequested: false, gpuUsed: false,
      encoderFallbackReason: '', encodedShots: [], reusedShots: [], tailFrame: NO_TAIL_FRAME,
      media: NO_MEDIA, checks: [], audioMix: preview.mix, bgmPlan: preview.bgmPlan, logPath: '',
      warnings: ['短时 RMS/采样峰值不是人工听感验收；原声可能已有音乐和音效。',
        ...(preview.mix.music_audio && !preview.bgmPlan.path ? ['未提供配乐计划，曲目来源、使用时段与许可未知。'] : []),
        ...(preview.mix.music_audio && preview.mix.composition_gain_status === 'not_provided'
          ? ['未提供匹配的配乐合成收据，各源曲作曲增益未测得；不能只凭总 music_gain 推断。'] : []),
        ...(preview.mix.mode === 'ducking' ? ['压低由原声能量触发，不是语义 VAD 或纯对白分离。'] : [])] })
  }
  if (call.method === 'prepare') {
    const prepared = await prepareWithSubtitleRepair(call, toolkit, settings, sourceQaVerifier)
    const overlay = call.subtitlePlan === undefined ? undefined : await resolveSubtitleOverlay({
      project: call.project, episode: call.episode, timeline: prepared.timeline,
      subtitleSrt: episodePaths(call.project, call.episode).subtitle, planPath: call.subtitlePlan,
      ...(settings.normalizeSubtitleText ? { normalizeDisplay: true } : {}),
    })
    const report = await prepareReport(call, prepared, settings, overlay, verifyOfflineWords, quality)
    if (quality) quality.episode = prepared
    return report
  }
  if (call.method === 'subtitles') {
    const built = await buildEpisodeCues({
      toolkit,
      project: call.project,
      episode: call.episode,
      shotsPath: call.shotsPath,
      linesPath: call.linesPath,
      alignmentPath: call.alignmentPath,
      subtitleSrt: call.subtitleSrt,
    })
    if (quality) quality.subtitles = built
    return subtitlesReport(call, built)
  }
  if (call.method === 'render') {
    return await renderEpisode({
      toolkit,
      settings,
      project: call.project,
      episode: call.episode,
      timelinePath: call.timelinePath,
      subtitleSrt: call.subtitleSrt,
      ...(call.subtitlePlan === undefined ? {} : { subtitlePlan: call.subtitlePlan }),
      lastShot: call.lastShot,
      ...(call.bgm === undefined ? {} : { bgm: call.bgm }),
      ...(call.mixProfile === undefined ? {} : { mixProfile: call.mixProfile }),
      ...(call.bgmPlan === undefined ? {} : { bgmPlan: call.bgmPlan }),
      ...(call.bgmGeneration === undefined ? {} : { bgmGeneration: call.bgmGeneration }),
      ...(call.endingAudio === undefined ? {} : { endingAudio: call.endingAudio }),
      ...(call.endingEffect === undefined ? {} : { endingEffect: call.endingEffect }),
      output: call.output,
      force: call.force,
      ...(call.resume === true ? { resume: true } : {}),
      ...(sourceQaVerifier === undefined ? {} : { sourceQaVerifier }),
      ...(sourceQaStage === undefined ? {} : { sourceQaStage }),
      ...(sourceQaExpectedSha === undefined ? {} : { sourceQaExpectedSha }),
      ...(stagedSubtitleAudio === undefined ? {} : { stagedSubtitleAudio }),
      ...(sourceSubtitleScan === undefined ? {} : { sourceSubtitleScan }),
    })
  }
  if (call.method === 'subtitle_overlay') {
    const timeline = await readTimeline(call.timelinePath, settings.enforceSubtitleVisual)
    await verifyPreparedSubtitleClock(call.subtitleSrt, episodePaths(call.project, call.episode), timeline)
    const overlay = await resolveSubtitleOverlay({ project: call.project, episode: call.episode,
      timeline, subtitleSrt: call.subtitleSrt, planPath: call.subtitlePlan,
      ...(settings.normalizeSubtitleText ? { normalizeDisplay: true } : {}),
      ...(call.outputSrt === undefined ? {} : { outputSrt: call.outputSrt }) })
    return buildReport({ method: 'subtitle_overlay', project: call.project, episode: call.episode,
      timeline, sources: new Map(overlay.report.sources.map(source => [source.shot, source.path])),
      expectedDurationSeconds: timeline.bodyEndSeconds + deliveryPolicyFor(timeline.delivery).endingSeconds,
      subtitleOverlay: overlay.report, written: overlay.written, warnings: overlay.warnings,
      output: '', encoder: '', gpuRequested: false, gpuUsed: false, encoderFallbackReason: '',
      encodedShots: [], reusedShots: [], tailFrame: NO_TAIL_FRAME, media: NO_MEDIA, checks: [], logPath: '',
    })
  }
  const verification = {
    toolkit,
    settings,
    project: call.project,
    episode: call.episode,
    output: call.output,
    timelinePath: call.timelinePath,
    subtitleSrt: call.subtitleSrt,
  }
  return call.method === 'stage_delivery'
    ? await stageDeliveryForSession({ ...verification,
      ...(sourceQaVerifier === undefined ? {} : { sourceQaVerifier }),
      ...(contentReviewVerifier === undefined ? {} : { contentReviewVerifier }),
      ...(verifyOfflineWords === undefined ? {} : { verifyOfflineWords }),
      ...(call.transcriptsPath === undefined ? {} : { transcriptsPath: call.transcriptsPath }),
      ...(call.decisionsPath === undefined ? {} : { decisionsPath: call.decisionsPath }),
    }, call.draft, sourceSubtitleScan)
    : await verifyEpisode(verification)
}

/** One sentence every check field repeats. */
const CHECK_SHAPE = 'severity=failure 表示交付不可用（ok=false），warning 只记录不阻塞。'

/** Model-facing base report and optional evidence for explicit audio profiles. */
const RESULT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    method: {
      type: 'string', required: true,
      enum: ['prepare', 'render', 'verify', 'subtitles', 'audio_preview', 'subtitle_overlay', 'speech_coverage', 'subtitle_layout', 'stage_delivery'],
      description: '产生本结果的操作。',
    },
    source_sampling: { type: 'object', additionalProperties: false,
      description: '本集准备版逐镜技术核对；优先项与低风险抽样分别统计。未核含排队项，抽帧不是听校、内容验收或付费依据。',
      properties: {
        technical: { type: 'integer', required: true }, priority: { type: 'integer', required: true },
        speaker_map: { type: 'boolean', required: true, description: '是否核对了同版分包和原稿中的说话人。' },
        speaker_shots: { type: 'array', items: { type: 'integer' }, required: true, description: '首现、交替或音频引用变化的准备镜号。' },
        signal_shots: { type: 'array', items: { type: 'integer' }, required: true, description: '同源字幕对齐或声文候选差异能定位到的准备镜号，不代表听验。' },
        selected: { type: 'integer', required: true }, sampled: { type: 'integer', required: true },
        inspected: { type: 'integer', required: true }, pending: { type: 'integer', required: true },
        unchecked: { type: 'integer', required: true },
        findings: { type: 'array', items: { type: 'integer' }, required: true },
      } },
    delivery_package: { type: 'object', additionalProperties: false,
      description: '单集归档候选及同集草稿。candidate 表示技术检查和来源核对通过，内容验收仍待确认。',
      properties: {
        status: { type: 'string', required: true, enum: ['candidate'] },
        video: { type: 'string', required: true },
        draft: { type: 'string', required: true },
        sha256: { type: 'string', required: true },
        reused: { type: 'boolean', required: true },
        receipt: { type: 'string', required: true },
      } },
    subtitle_layout: { type: 'object', additionalProperties: false,
      description: '显式 subtitle_visual 的真实 libass 字形摘要；逐文本像素、PNG、字体选择与完整错误日志在 report_path，非剪映或人工验收。',
      properties: {
        schema_version: { type: 'integer', required: true, enum: [1] },
        status: { type: 'string', required: true, enum: ['not_requested', 'measured', 'partial', 'not_measured'] },
        report_path: { type: 'string', required: true },
        distinct_texts: { type: 'integer', required: true }, measured_texts: { type: 'integer', required: true },
        overwidth_cue_indexes: { type: 'array', required: true, items: { type: 'integer' } },
        uncertain_cue_indexes: { type: 'array', required: true, items: { type: 'integer' } },
        preview_paths: { type: 'array', required: true, items: { type: 'string' } },
        stderr_paths: { type: 'array', required: true, items: { type: 'string' } },
      } },
    speech_observations: { type: 'array', description: '字幕对齐复查提示，按本集秒数定位。非听审、声线认定或重做指令。',
      items: { type: 'object', additionalProperties: false, properties: {
        shot: { type: 'integer', required: true }, line: { type: 'integer' },
        kind: { type: 'string', required: true, enum: ['unplanned_words', 'extra_words', 'missing_words', 'word_difference', 'unverified'] },
        timing: { type: 'string', required: true, enum: ['word', 'line_window', 'shot_window'] },
        start_seconds: { type: 'number', required: true }, end_seconds: { type: 'number', required: true },
        next: { type: 'string', required: true },
      } } },
    speech_coverage: { type: 'object', additionalProperties: false, properties: {
      schema_version: { type: 'integer', required: true, enum: [1] },
      assessment: { type: 'string', required: true, enum: ['asr_candidate_comparison'] },
      listening_verified: { type: 'boolean', required: true, enum: [false] },
      subtitle_path: { type: 'string', required: true }, subtitle_sha256: { type: 'string', required: true },
      evidence_sha256: { type: 'string', required: true }, evidence_complete: { type: 'boolean', required: true },
      sources: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        shot: { type: 'integer', required: true }, clip_index: { type: 'integer', required: true },
        path: { type: 'string', required: true }, sha256: { type: 'string', required: true },
        receipt_path: { type: 'string', required: true }, receipt_sha256: { type: 'string', required: true },
        transcript_path: { type: 'string', required: true }, transcript_sha256: { type: 'string', required: true },
      } } },
      words: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        id: { type: 'string', required: true }, shot: { type: 'integer', required: true },
        clip_index: { type: 'integer', required: true }, word_index: { type: 'integer', required: true },
        text: { type: 'string', required: true }, source_start_seconds: { type: 'number', required: true },
        source_end_seconds: { type: 'number', required: true }, start_seconds: { type: 'number', required: true },
        end_seconds: { type: 'number', required: true },
      } } },
      matches: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        word_id: { type: 'string', required: true }, cue_index: { type: 'integer', required: true },
        text: { type: 'string', required: true }, precision: { type: 'string', required: true, enum: ['word'] },
      } } },
      findings: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        id: { type: 'string', required: true }, text: { type: 'string', required: true },
        kind: { type: 'string', required: true, enum: ['recognized_without_subtitle', 'subtitle_without_recognition', 'timing_mismatch'] },
        start_seconds: { type: 'number', required: true }, end_seconds: { type: 'number', required: true },
        word_ids: { type: 'array', required: true, items: { type: 'string' } },
        cue_indexes: { type: 'array', required: true, items: { type: 'integer' } },
        review: { type: 'object', additionalProperties: false, properties: {
          decision: { type: 'string', required: true, enum: ['keep', 'adjust_subtitle', 'asr_error', 'unresolved'] },
          reason: { type: 'string', required: true }, observed_text: { type: 'string', required: true },
          reviewed_start_seconds: { type: 'number', required: true }, reviewed_end_seconds: { type: 'number', required: true },
        } },
      } } },
      warnings: { type: 'array', required: true, items: { type: 'string' } },
    } },
    subtitle_overlay: { type: 'object', additionalProperties: false,
      description: '明确决定后的实际外加字幕及绑定摘要；不证明 OCR 或人工验收，不可把保留原片字称为可编辑字幕。',
      properties: {
        episode: { type: 'string', required: true },
        plan_path: { type: 'string', required: true }, plan_sha256: { type: 'string', required: true },
        original_srt: { type: 'string', required: true }, original_srt_sha256: { type: 'string', required: true },
        resolved_srt: { type: 'string', required: true }, resolved_srt_sha256: { type: 'string', required: true },
        decision_report: { type: 'string', required: true },
        sources: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
          shot: { type: 'integer', required: true }, path: { type: 'string', required: true }, sha256: { type: 'string', required: true },
        } } },
        timeline_clips: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
          shot: { type: 'integer', required: true }, start_us: { type: 'integer', required: true }, duration_us: { type: 'integer', required: true },
        } } },
        retained_cue_indexes: { type: 'array', required: true, items: { type: 'integer' } },
        retained_embedded: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
          cue_index: { type: 'integer', required: true }, shot: { type: 'integer', required: true }, text: { type: 'string', required: true },
          start_seconds: { type: 'number', required: true }, end_seconds: { type: 'number', required: true },
          source_sha256: { type: 'string', required: true }, editable: { type: 'boolean', required: true },
        } } },
        original_cue_count: { type: 'integer', required: true }, overlay_cue_count: { type: 'integer', required: true },
        evidence_kind: { type: 'string', required: true, enum: ['caller_declared'] },
        retained_text_editable: { type: 'boolean', required: true }, retained_text_style_adjustable: { type: 'boolean', required: true },
      } },
    ending_effect: { type: 'object', additionalProperties: false, properties: {
      fit: { type: 'string', required: true, enum: ['source_once', 'stretch_to_window'] },
      source_duration_seconds: { type: 'number', required: true }, target_duration_seconds: { type: 'number', required: true },
      speed: { type: 'number', required: true },
    } },
    ok: { type: 'boolean', required: true,
      description: '是否成功且没有任何 failure 级检查失败；false 时交付不可用，看 failures 里的修法。' },
    project: { type: 'string', required: true, description: '项目根目录的绝对路径。' },
    episode: { type: 'string', required: true, description: '两位集号。' },
    clips: { type: 'array', required: true, description: '本次使用的时间线镜头，按镜头号顺序。',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          shot: { type: 'integer', required: true, description: '镜头号。' },
          source: { type: 'string', required: true,
            description: 'prepare 返回选用的源片文件。源片 OCR 与完整审看用此路径。'
              + 'render 返回编码副本 video/<集>/shot_00N.mp4；verify 的路径为空。' },
          source_sha256: { type: 'string', description: '严格源复验的 prepare 返回所用选片的 SHA-256，可填入 source_qa.selected.media_sha256。' },
          package: { type: 'integer', description: '严格源复验的 prepare 返回清单中声明的分包号，用于定位 reviews/ep<集>-p<包>.json。' },
          start_us: { type: 'integer', required: true, description: '相对整集起点的微秒偏移。' },
          duration_us: { type: 'integer', required: true, description: '该镜占用的微秒数。' },
        },
      } },
    body_end_seconds: { type: 'number', required: true,
      description: '正片（不含片尾）结束时刻，秒。' },
    expected_duration_seconds: { type: 'number', required: true,
      description: '按明确媒介计算的交付时长：3D 动画等于正片结束；写实或未声明媒介的旧项目再加片尾 2 秒。' },
    written: { type: 'array', required: true, items: { type: 'string' },
      description: '本次写入的绝对路径；verify 不改视频或所选 SRT，启用字幕视觉配置时保存字形测量证据。' },
    output: { type: 'string', required: true,
      description: '成片绝对路径；prepare 与 verify 之外的场合为空串。' },
    encoder: { type: 'string', required: true,
      description: '本次使用的编码器：h264_nvenc 或 libx264；没渲染时为空串。' },
    gpu_requested: { type: 'boolean', required: true, description: '本次是否请求了 GPU 编码器。' },
    gpu_used: { type: 'boolean', required: true, description: 'GPU 编码器是否真的用上了。' },
    encoder_fallback_reason: { type: 'string', required: true,
      description: '回退到 CPU 编码器的原因（探测失败原文）；用上 GPU 或没渲染时为空串。' },
    encoded_shots: { type: 'array', required: true, items: { type: 'integer' },
      description: '本次实际重编的镜头号。' },
    reused_shots: { type: 'array', required: true, items: { type: 'integer' },
      description: '本次复用渲染缓存的镜头号。' },
    tail_frame: { type: 'object', required: true,
      description: '片尾定格帧的来源与校验证据；没做片尾时各字段为空值。',
      additionalProperties: false,
      properties: {
        path: { type: 'string', required: true, description: '抽出的尾帧 PNG 绝对路径。' },
        frame_md5: { type: 'string', required: true, description: '实际写入帧的 framemd5。' },
        sequential_tail_md5: { type: 'string', required: true,
          description: '顺序解码后最后一帧的 framemd5，即真实尾帧的指纹。' },
        from_sequential_decode: { type: 'boolean', required: true,
          description: '是否因为 -sseof 抽到的不是尾帧而改用顺序解码取帧。' },
        matches_sequential_tail: { type: 'boolean', required: true,
          description: '写入的帧是否与顺序解码的最后一帧逐像素一致。' },
      } },
    media: { type: 'object', required: true,
      description: '成片的实测参数；没测量时各字段为空值。',
      additionalProperties: false,
      properties: {
        duration_seconds: { type: 'number', required: true, description: '实测总时长，秒。' },
        size_bytes: { type: 'integer', required: true, description: '文件字节数。' },
        bitrate_bps: { type: 'number', required: true, description: '实测总码率，bit/s。' },
        video_codec: { type: 'string', required: true, description: '视频编码器名。' },
        width: { type: 'integer', required: true, description: '画面宽度。' },
        height: { type: 'integer', required: true, description: '画面高度。' },
        fps: { type: 'number', required: true, description: '实测帧率。' },
        has_audio: { type: 'boolean', required: true, description: '是否带音轨。' },
        audio_codec: { type: 'string', required: true, description: '音频编码器名。' },
        audio_sample_rate: { type: 'integer', required: true, description: '音频采样率，Hz。' },
      } },
    checks: { type: 'array', required: true, description: `本次跑过的检查。${CHECK_SHAPE}`,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true,
            description: '稳定的检查名：duration、video_stream、frame_rate、audio_stream、bitrate_floor、av_stream_clock、'
              + 'decode_probe、black_frames、fade_to_black、silence、long_pauses、subtitle_bounds、subtitle_present。' },
          severity: { type: 'string', required: true, enum: ['failure', 'warning'], description: CHECK_SHAPE },
          ok: { type: 'boolean', required: true, description: '该检查是否通过。' },
          detail: { type: 'string', required: true, description: '判定所依据的实测值。' },
          fix: { type: 'string', required: true, description: '中文修法；通过时为空串。' },
        },
      } },
    audio_mix: AUDIO_MIX_RESULT_SCHEMA,
    bgm_plan: { type: 'object', required: true, additionalProperties: false,
      description: '声明的配乐段落、音频许可事实、用途风险和同序复用提醒；不是试听或版权核验结论。未读取计划时许可与用途为 unknown。',
      properties: {
        path: { type: 'string', required: true },
        bed_sha256: { type: 'string', required: true },
        intended_use: { type: 'string', required: true, enum: ['commercial', 'non_commercial', 'unknown'] },
        license_records: { type: 'array', required: true, items: BGM_LICENSE_RECORD_TOOL_SCHEMA },
        repeated_sequence_episodes: { type: 'array', required: true, items: { type: 'string' } },
        segments: { type: 'array', required: true, items: {
          type: 'object', additionalProperties: false, properties: {
            track: { type: 'string', required: true }, source: { type: 'string', required: true },
            start_seconds: { type: 'number', required: true }, end_seconds: { type: 'number', required: true },
            reason: { type: 'string', required: true },
            track_id: { type: 'string' },
            source_sha256: { type: 'string', description: '计划声明的源曲摘要，渲染器未重新核验源曲。' },
            license_info: { ...LICENSE_INFO_TOOL_SCHEMA, required: true },
          },
        } },
      } },
    render_preview: { required: true,
      description: 'prepare/render 的最终交付规格、字幕设计值与名义输出像素、实际音轨路径及增益；非字形实测、试听或验收结论。其它方法为 null。',
      oneOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, properties: {
        delivery: { type: 'object', required: true, additionalProperties: false, properties: {
          visual_medium: { type: 'string', enum: ['animation_3d', 'photorealistic'] },
          width: { type: 'integer', required: true }, height: { type: 'integer', required: true }, fps: { type: 'integer', required: true },
        } },
        subtitle: { type: 'object', required: true, additionalProperties: false, properties: {
          path: { type: 'string', required: true }, font_family: { type: 'string', required: true },
          design_width: { type: 'number', required: true }, design_height: { type: 'number', required: true },
          font_size_design: { type: 'number', required: true }, spacing_design: { type: 'number', required: true },
          outline_design: { type: 'number', required: true }, margin_bottom_design: { type: 'number', required: true },
          font_size_output_px: { type: 'number', required: true }, outline_output_px: { type: 'number', required: true },
          margin_bottom_output_px: { type: 'number', required: true },
          center_y_output_px: { type: 'number' }, max_width_output_px: { type: 'number' },
        } },
        audio: { type: 'object', required: true, additionalProperties: false, properties: {
          master_path: { type: 'string', required: true }, bgm_path: { type: 'string', required: true },
          bgm_plan_path: { type: 'string', required: true }, master_gain: { type: 'number', required: true }, bgm_gain: { type: 'number', required: true },
        } },
      } }],
    },
    not_checked: { type: 'array', required: true, items: { type: 'string' },
      description: '本次未测量的 QA 项；ok=true 只表示已执行检查通过，不代表内容、字幕或配乐全部通过。' },
    failures: { type: 'array', required: true, items: { type: 'string' },
      description: '每条 failure 级失败一行中文说明与修法。' },
    warnings: { type: 'array', required: true, items: { type: 'string' },
      description: '每条不阻塞的提醒一行中文说明。' },
    log_path: { type: 'string', required: true,
      description: '渲染日志绝对路径（含编码器回退原因与逐项检查结论）；没写日志时为空串。' },
    summary: {
      type: 'object',
      required: true,
      additionalProperties: false,
      properties: {
        shots: { type: 'integer', required: true, description: '时间线镜头数。' },
        encoded: { type: 'integer', required: true, description: '本次重编的镜头数。' },
        reused: { type: 'integer', required: true, description: '本次复用缓存的镜头数。' },
        checks: { type: 'integer', required: true, description: '检查数。' },
        failed_checks: { type: 'integer', required: true, description: '未通过的检查数（含 warning）。' },
        warnings: { type: 'integer', required: true, description: '提醒条数。' },
      },
    },
  },
} as const

/** The operation choices, input obligations and result limits visible to the model. */
const DESCRIPTION = '处理一集短剧的字幕、渲染准备、成片与检查，方法见 method。'
  + 'prepare 复制每镜成片到 video/<集>/shot_00N.mp4，按 ffprobe 实测时长写 editing/<集>-timeline.json，'
  + '按镜头起点拼接 48kHz 无损原声 master 到 audio/<集>.wav（不加增益、不逐镜重采样），安装 SRT，不编码画面。'
  + '源片 OCR 和完整审看使用 prepare.clips[].source。严格源复验同时返回 source_sha256 和清单里声明的 package。'
  + 'prepare 快照 project_bible 的明确 visual_medium 与 delivery 宽高/帧率、subtitle 和 audio section；'
  + 'render/verify 优先使用快照，缺媒介时读项目；明确媒介冲突需重跑 prepare，不从 style 或宽高比猜测。'
  + 'Muse 竖版产品统一使用部署字幕视觉；横版、方形和非产品部署按完整 section 依次取时间线、项目、部署默认，'
  + '统一视觉仍保留 require_speech_coverage、require_no_punctuation、require_source_review 和 require_music_decision 的验收要求。'
  + '已快照 section 不逐字段继承后改项目。未声明媒介的旧项目提醒并保留旧样式。'
  + 'prepare/render 的 render_preview 给出最终规格、字幕设计字号及输出像素、BGM 路径与增益，需与已认可审查版核对；SRT 不含字体样式。'
  + 'prepare 可选 bgm/bgm_plan 预览，未提供只提醒。传 speech_transcripts 时仅在同源、完整匹配且不重叠的词界拆分超宽字幕；'
  + '缺证据则保留原句，不猜时码，成片和草稿复用 render_preview.subtitle.path。'
  + 'subtitles 只用 alignment 给出的逐镜语音时间，显示文字来自 lines；建议单行、无标点、每条不超过 14 个有效字。'
  + '长句要逐条取得同源字词时间；cue 时间=时间线镜头起点+镜内偏移，不均分句时长，不做识别、测能量或估算时间。'
  + '缺对齐、段数或声文不符、有识别却无声明台词、时长/重叠/越界/阅读速度问题均提醒具体镜号与证据缺口。'
  + '有可用条目时写独立字幕候选；无可用条目只写检查说明，不覆盖原字幕、已有候选或其说明。识别模型、语言与时间准确度由调用方负责。'
  + 'subtitle_layout 用实际字体、libass 与正式烧录链测白字宽高，黑描边另估，返回 PNG、字体/错误日志路径及超宽 cue；'
  + '按配置选样式，不按字数猜宽或自动缩字。超宽与探针失败只提醒，不要求审批；显式启用时 render 也执行此检查。'
  + 'speech_coverage 只读双向比较同源词级转写与完整显示 SRT（含保留原片烧字），speech_decisions 可附本次证据绑定的逐项核听理由。'
  + '包含单字、尾音与剧本外识别内容，不跨时间借词、不重复使用字符，多字词保留整词时间，不猜字级时间。'
  + '其结果是 ASR 待核候选，不证明真声或听感通过；不得自动补词、猜时码或将未识别当作静音。'
  + '原片烧字先用 video_ocr/video_inspect 预览并明确决定，无识别结果不等于无字幕。'
  + 'subtitle_overlay 按 subtitle_plan 只去除完整覆盖且同文的外加 cue，导出新 SRT 与决定报告；部分重叠或文字不符只提醒，不自动切句。'
  + 'prepare/render 可用同一计划，原 SRT 不改写，草稿复用 resolved_srt 与 decision_report。原片烧字不可编辑或靠外加样式统一；evidence_paths 仅是调用方声明。'
  + 'render 按快照编码（旧时间线默认 1440x2560@60），24M 目标/30M 上限/48M 缓冲、H.264 high@5.1、AAC 192k/48kHz、+faststart。'
  + '3D 动画不加水印、片尾或读取 ending 素材，仅混整集原声与 BGM。写实与旧项目定格真实尾帧 2 秒，'
  + '按 ending_effect_fit 铺片尾特效，仅混 ending_audio 前 2 秒；只接受参数指定的随包素材及 SHA-256。'
  + '字幕只烧一次，标记类交付的「内容由AI生成」由 ASS 携带，不能另加 drawtext/overlay。'
  + '混音为原声+BGM（到正片结束）+适用片尾音，amix 后 alimiter=0.95；显式增益不改混音算法。'
  + 'h264_nvenc 探测失败回退 libx264，原因写入 encoder_fallback_reason 与日志；回读实际分辨率、帧率、码率、时长、大小和编码器。'
  + 'verify 检查时长、音视频流、4.6 Mbps 总码率下限、首中尾真实解码、黑帧、静音和字幕越界，不能只看元数据。'
  + '启用字幕视觉配置时，render 在编码正文前检查实际显示文字、宽度和字体，失败保留旧成片与来源记录；'
  + 'verify 按传入显示 SRT 的原文复测并保存字形证据，不改视频或 SRT，也不证明视频内烧字与 SRT 一致。'
  + '整段音视频严格解码；av_stream_clock 对比流起止边界，保留一帧容差和核实的无声片尾。'
  + 'stage_delivery 复验实际烧录 SRT、原声、选片、混音及同集草稿版本，归档唯一 MP4 与同集草稿；'
  + '启用严格声文检查时须提供本集词级转写、完整显示声明及未决问题的核听决定，保留未通过的工作件供局部修复。'
  + '尾帧通过 framemd5 与顺序解码末帧核对，失败先顺序重取，仍无法证明则报错。'
  + '缺参数/文件、命令失败等无法执行的问题报错；成片质量问题保留文件与实测参数，按 checks、ok=false、failures 返回中文修法。'

/** Copy immutable review collections into the tool's mutable JSON output types without changing the internal report. */
function toolSpeechCoverage(report: SpeechCoverageReport) {
  return { ...report,
    sources: report.sources.map(source => ({ ...source })),
    words: report.words.map(word => ({ ...word })),
    matches: report.matches.map(match => ({ ...match })),
    findings: report.findings.map(finding => ({ ...finding,
      word_ids: [...finding.word_ids], cue_indexes: [...finding.cue_indexes],
      ...(finding.review === undefined ? {} : { review: { ...finding.review } }) })),
    warnings: [...report.warnings] }
}

/**
 * Register the `drama_render` tool.
 * @param ctx - Host context carrying the tool registry.
 * @param config - The deployment-varying binaries, gains, and encoder preference.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const settings = resolveSettings(config)
  const sample = sourceChecks(ctx, settings, config.sourceSamplePercent ?? 15)
  let sourceQaScope: {
    readonly verify: VideoSourceQaVerifier
    readonly verifyDialogue?: LocalDialogueSourceVerifier
    readonly verifyLocalClip?: Awaited<ReturnType<typeof createLocalClipRepairVerifier>>
    readonly offlineWords: Awaited<ReturnType<typeof installOfflineWordEvidence>>
    readonly ledger?: IssuedReceiptLedger
    readonly signal: AbortSignal
    readonly contentReview: Awaited<ReturnType<typeof createContentReviewVerifier>> } | undefined
  type ProofScope = NonNullable<typeof sourceQaScope>
  const waiters = new Set<(scope: ProofScope) => void>()
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort(new Error('SOURCE_QA_HOST_UNAVAILABLE: 渲染宿主已卸载。')) })
  const readScope = async (signal: AbortSignal, unattended: boolean, detail: string) => {
    if (sourceQaScope) return sourceQaScope
    const wait = AbortSignal.any([signal, lifetime.signal, ...(unattended ? [] : [AbortSignal.timeout(1500)])])
    wait.throwIfAborted()
    const gate = Promise.withResolvers<ProofScope>()
    const cancel = () => { gate.reject(signal.aborted ? signal.reason : lifetime.signal.aborted ? lifetime.signal.reason
      : Error(detail + '，等待服务挂载超时。')) }
    waiters.add(gate.resolve)
    wait.addEventListener('abort', cancel, { once: true })
    try { return await gate.promise }
    finally { waiters.delete(gate.resolve); wait.removeEventListener('abort', cancel) }
  }
  ctx.inject(['tools', 'fs', 'sandboxPolicy', 'sessionProjections'], async (scope) => {
    const verify = await createVideoSourceQaVerifier(scope)
    const contentReview = await createContentReviewVerifier(scope)
    // Receipts issued in any Session stay usable after redispatch, worker reuse or a long run.
    const ledger = await openIssuedReceiptLedger(scope)
    const offlineWords = await installOfflineWordEvidence(scope, ledger)
    let dialogue: {
      pronunciation: OfflinePronunciationVerifier
      verify: LocalDialogueSourceVerifier
    } | undefined
    if (config.enableLocalDialoguePatch === true) {
      const pronunciation = await createOfflinePronunciationVerifier(scope, ledger)
      dialogue = { pronunciation, verify: await createLocalDialogueSourceVerifier(scope, pronunciation, ledger) }
    }
    const verifyLocalClip = config.enableLocalClipRepair === true ? await createLocalClipRepairVerifier(scope, ledger) : undefined
    // Mount the conform projection alongside its tool so issued clocks also survive worker replacement.
    if (verifyLocalClip !== undefined) await createSourceClockConformVerifier(scope, ledger)
    scope.fiber.assertActive()
    if (verifyLocalClip !== undefined) registerLocalClipTool(scope, settings)
    if (dialogue !== undefined) registerLocalDialoguePatchTool(scope, settings, dialogue.pronunciation)
    if (config.enableContentListeningReview === true) registerContentListeningTool(scope, settings)
    scope.provide('episodeLocalSourceVerification', async (session, binding, signal) => {
      signal.throwIfAborted()
      if (binding.localDialoguePatch !== undefined) {
        if (!dialogue) throw Error('SOURCE_DIALOGUE_PATCH: 局部修音核验服务未启用。')
        await dialogue.verify(session, binding.localDialoguePatch, signal)
      }
      if (binding.localRepair !== undefined) {
        if (!verifyLocalClip) throw Error('SOURCE_LOCAL_CLIP: 局部裁切核验服务未启用。')
        verifyLocalClip(session, binding.localRepair, signal)
      }
      signal.throwIfAborted()
    })
    scope.effect(() => {
      const owner = new AbortController()
      const binding = { verify, contentReview, offlineWords, signal: owner.signal,
        ...(ledger === undefined ? {} : { ledger }),
        ...(dialogue === undefined ? {} : { verifyDialogue: dialogue.verify }),
        ...(verifyLocalClip === undefined ? {} : { verifyLocalClip }) }
      sourceQaScope = binding
      for (const resume of waiters) resume(binding)
      return () => {
        owner.abort(Error('SOURCE_QA_HOST_UNAVAILABLE: 源片复验服务已卸载。'))
        // Cordis finishes this injected scope before activating its replacement.
        sourceQaScope = undefined
      }
    })
  })
  registerDramaVideo(ctx)
  ctx.tools.register(defineTool({
    name: 'drama_render',
    description: DESCRIPTION + (config.enableLocalDialoguePatch === true
      ? ' 局部修音正式选源使用同一制作会话。先用 jubian_video sources 查同集同卡的两条原始生成，再用 jubian_media download resume=true 保存两份原片和回执。'
        + '保留 drama_patch_dialogue 的原路径 MOV，把画面与原声均指向该 MOV。重新做 OCR、完整审看和同源逐词字幕，不沿用任何其他版本的字幕时点。'
        + 'reviews/epNN-pNN.json 的 local_dialogue_patch 填 target 和 donor，每项含 task_id、subtask_id、first_result_id、source_path、source_sha256、download_receipt_path，'
        + '另填 recheck_evidence_id 为对这个 MOV 的同句读音复测编号。'
        + '如有 audio_transcribe offline，用它核对同版声音并将其 receipt 填入 speech_transcripts。'
        + '再用 align_subtitles.py --speech-transcripts 绑定逐词时间，未识别可靠字词时保留待核。按当前分包继续完整审看、正式 render 和 stage_delivery。'
      : ''),
    parameters: {
      method: {
        type: 'string', required: true,
        enum: ['prepare', 'render', 'verify', 'subtitles', 'audio_preview', 'subtitle_overlay', 'speech_coverage', 'subtitle_layout', 'stage_delivery'],
        description: 'prepare=准备输入；render=出片；verify=检查；subtitles=按现有对齐生成字幕；'
          + 'audio_preview=用最终混音滤镜制作短音频 A/B 并分析 RMS/峰值；'
          + 'subtitle_overlay=导出外加字幕决定；speech_coverage=只读核对发声与完整字幕；subtitle_layout=测量字形并预览PNG；stage_delivery=复验工作成片及同集草稿并归档待验收候选。',
      },
      project: { type: 'string', required: true,
        description: '项目根目录（含 video/、audio/、editing/、exports/），所有方法必填。相对 project 按进程工作目录解析一次，其余相对路径以 project 为基准；绝对路径保持不变。' },
      episode: { type: 'integer', required: true, description: '集号（正整数，如 2）；写入时补成两位，如 02。' },
      shots: { type: 'string',
        description: '成片清单 JSON 路径，形如 {"shots":[{"shot":1,"video":"media/02/p1-clean.mp4","audio":"可选"}]}；'
          + 'prepare、subtitles 与 speech_coverage 必填。'
          + 'video 缺音轨时必须给 audio；speech_coverage 按实际 audio（缺省 video）绑定转写来源。' },
      lines: { type: 'string',
        description: '台词计划 JSON 路径，形如 {"shots":[{"shot":1,"lines":["第一句","第二句"]}]}；subtitles 必填。'
          + 'prepare 可与 alignment 一起传入，供生成字幕的时间线失效时自动修复一次。'
          + '相对路径以 project 为基准，绝对路径保持不变。每镜按原文顺序去标点并按语义切成单行显示字幕，'
          + '建议每条不超过 14 个有效字；工具不改文字，样式和覆盖问题只作提示。' },
      alignment: { type: 'string',
        description: '语音识别对齐文档 JSON 路径，subtitles 必填，形如'
          + ' {"shots":[{"shot":1,"cues":[{"text":"识别文本","start":0.0,"end":0.8}]}]}（镜内、相对该镜起点，秒）。'
          + '文件相对路径以 project 为基准，绝对路径保持不变。'
          + '只取它的时间：字幕显示文字仍来自 lines，识别文本仅用于核对是不是同一段表演。'
          + '用于 prepare 自动修复时，每镜的 source_sha256 必须匹配当前选择的声音文件。'
          + '缺某一镜、段数不符或文本对不上只作提示；不会要求清零或用户审批。' },
      timeline: { type: 'string',
        description: '时间线 JSON 路径；render、verify、subtitle_overlay、speech_coverage、subtitle_layout、stage_delivery 必填，相对路径以 project 为基准；'
          + '可显式声明 ending_effect_fit=source_once（旧行为）或 stretch_to_window（完整特效变速铺满两秒）。'
          + '跨工具调用优先传 prepare 或 drama_bgm 返回的绝对路径。' },
      subtitle_srt: { type: 'string',
        description: '本集 SRT 字幕路径；subtitles 写出它（省略时写 editing/<集>.srt），'
          + 'prepare 装到 editing/<集>.srt，render 烧录显示字幕；verify 原样读取所选显示 SRT 检查越界，并在启用视觉配置时复测字形，不改它或证明视频内文字一致。'
          + 'speech_coverage 必填最终完整显示的字幕（含保留原片烧字），不能拿删减 overlay 当完整对白；'
          + 'subtitle_layout 必填待预览SRT，不更改其文本和时间。相对路径以 project 为基准。' },
      speech_transcripts: { type: 'string', description: 'prepare 可选、speech_coverage 及启用严格声文检查的 stage_delivery 必填：项目内映射 {shots:[{shot,receipt}]}，'
        + 'receipt 相对映射文件，指向 audio_transcribe 原 transcript/jobs/<stem>-vN.json；读取同源 SHA 与 raw 实际 word 时间，不提交转写。'
        + '严格归档另需 display:{embedded:false,subtitle_sha256,video_sha256:[按镜号排列的当前选片摘要]}，声明 SRT 覆盖完整显示且选片无原片烧字。' },
      speech_decisions: { type: 'string', description: 'speech_coverage 或严格 stage_delivery 可选：项目内核听声明 JSON，'
        + '{schema_version:1,evidence_sha256,decisions:[{item_id,decision,reason,observed_text,reviewed_start_seconds,reviewed_end_seconds}]}。'
        + 'decision=keep|adjust_subtitle|asr_error|unresolved；需本次逐项 id、非空理由及覆盖该项的核听区间；不是 Host 声学证明。' },
      subtitle_plan: { type: 'string', description: 'prepare/render 可选、subtitle_overlay 必填的 JSON 路径。'
        + '{schema_version:1,decisions:[{shot,source_sha256,start_seconds,end_seconds,text,action:"retain_embedded",reason,evidence_paths:[]}]}。'
        + '时间是该 shot 内局部秒，SHA 绑定实际 video/<集>/shot_00N.mp4；只去掉完整覆盖的同文外加 cue，不删除原片字。'
          + '缺省保持旧叠字行为；不确定只提醒预览，不要求审批或付费去字。' },
      last_shot: { type: 'integer',
        description: '本次交付的最后一个镜头号（如 9）；render 必填，时间线里 shot <= last_shot 的镜头数必须正好等于它。' },
      bgm: { type: 'string', description: '本集实际使用的纯 BGM 文件路径，不是含对白的混音审查件；render 除显式 no_bgm 外必填，prepare 可选用于预览。'
        + '优先传 drama_bgm 返回的绝对 output，会循环铺到正片结束；工具不从文件名判断内容是否纯音乐。' },
      bgm_plan: { type: 'string', description: 'prepare/render 可选：现有 episodes/segments 配乐计划 JSON；prepare 同时传 bgm 时读取段落，'
        + '读取或校验失败只提示并保留准备成果；render 仍拒绝不可读或与时间线不符的计划。'
        + '优先传 drama_bgm 返回的绝对 plan；保留 intended_use 和每段 track_id/license_info，'
        + '校验时间、记录曲目、许可用途风险与复用提醒，不代替试听或版权核验；风险不阻断渲染。' },
      mix_profile: { type: 'string', description: 'render 可选、audio_preview 必填：项目内 schema_version=1 音频配置 JSON。'
        + 'mode=legacy|no_bgm|ducking，analysis_window_ms=10..1000；可选 original_gain/music_gain=0..8。'
        + 'ducking 必须显式给 threshold_db(-60..0)、ratio(1..20)、attack_ms(0.01..2000)、release_ms(0.01..9000)、knee(1..8)。'
        + 'no_bgm 不要求或读取 bgm/bgm_plan，只省略新增配乐，保留源内声音；ducking 由原声能量驱动，不是纯对白分离。'
        + '未传配置保留旧默认；显式配置交付使用新路径，绝不覆盖已有成片或音乐 stem。' },
      bgm_generation: { type: 'string', description: 'audio_preview 可选，严格配乐 render 采用配乐时必填：drama_bgm 返回的 generation.json，SHA-256 须匹配本次 BGM。试听报告另外显示逐曲源响度和实际增益。' },
      audio: { type: 'string', description: 'audio_preview 可选：项目内原声音频，默认 audio/<集>.wav；可能含源内音乐或音效。' },
      start_seconds: { type: 'number', description: 'audio_preview 必填：正文试听起点，非负秒数。' },
      duration_seconds: { type: 'number', description: 'audio_preview 必填：试听长度，大于 0、最多 60 秒且不越正文结束。输出在新建 audio/previews/ 目录，不覆盖旧试听。' },
      intended_use: { type: 'string', enum: ['commercial', 'non_commercial', 'unknown'], description: 'audio_preview 可选：音乐实际用途，用于许可风险提示；不代表已经获得授权。' },
      ending_audio: { type: 'string',
        description: '片尾音文件路径；写实或旧版 render 必填，animation_3d 不读取且无需提供。只能用随包素材 tweet-drama-background-render/assets/ending_audio.mp3'
          + '（SHA-256 d1649e9c9231283a93ee3d28816c741ac3d389528654fca5ac69d75139943c0f，全长 3.474 秒）：'
          + '只有前 2 秒延迟到正片结束处进入混音，其余不进成片；换成别的文件 render 直接报错。' },
      ending_effect: { type: 'string',
        description: '片尾特效视频路径；写实或旧版 render 必填，animation_3d 不读取且无需提供。只能用随包素材 tweet-drama-background-render/assets/ending_effect.mp4'
          + '（SHA-256 49308bce84b964c5ec6768655e84920731dcaabe14509a0d84b4c92aea590010，实测 1.020 秒）：'
          + 'timeline 的 ending_effect_fit 优先，缺省使用部署配置；stretch_to_window 时以 speed=0.51 铺满两秒，source_once 按原速播放一次。'
          + '换成别的文件会报错；source_once 拒绝长于两秒的素材，不做截断。' },
      output: { type: 'string',
        description: 'render 成片输出（省略写 exports/<集>.mp4），verify 与 stage_delivery 必填；subtitle_overlay 可指定项目内全新 SRT 导出路径，'
          + '配套报告为 <output>.decision-report.json，两者不覆盖已有文件；省略则独立唯一目录。相对路径以 project 为基准。' },
      force: { type: 'boolean',
        description: 'render 是否忽略 exports/.render_cache 里的逐镜缓存并全部重编；默认 false。' },
      resume: { type: 'boolean', description: 'render 可选：仅用于完整单集。独立复核并复用输入完全一致的已有候选。'
        + '没有可复用收据时保留已有文件并另存候选。以返回的 output 为实际成片路径。' },
      draft: { type: 'string', description: 'stage_delivery 必填。本集 02_剪映草稿 下由 jianying_draft 返回的实际草稿目录。' },
    },
    output: {
      schema: RESULT_SCHEMA,
      render: (_args, value): ContentBlock[] => {
        let report = value
        if (value.method === 'render' || value.method === 'verify') {
          const { method, episode, ok, output, log_path, summary, failures, not_checked, warnings, ...evidence } = value
          report = { method, episode, ok, output, log_path, summary, failures, not_checked, ...evidence, warnings }
        }
        return [{ type: 'text', text: JSON.stringify(report, null, 2) }]
      },
    },
    execute: async ({ subtitle_srt, subtitle_plan, last_shot, ending_audio, ending_effect, bgm_plan,
      mix_profile, start_seconds, duration_seconds, intended_use, bgm_generation,
      speech_transcripts, speech_decisions, ...args }, exec) => {
      const session = exec.agent?.session
      const unattended = unattendedReviewMode(ctx)
      const unattendedProduction = (args.method === 'render' || args.method === 'stage_delivery') && isTaskUnattended(ctx, exec.agent)
      const sourceSubtitleScan = unattendedProduction ? createSourceSubtitleScanner(ctx, exec, sourceQaScope?.ledger) : undefined
      const renderSettings = {
        ...settings,
        ...unattended ? { unattendedReview: true }
          : args.method === 'stage_delivery' && unattendedProduction ? { deferListening: true } : {},
        ...args.method === 'render' && unattendedProduction && args.resume === true ? { resumeCandidates: true } : {},
      }
      const withProof = async (detail: string, verify: (scope: ProofScope, signal: AbortSignal) => void | Promise<void>) => {
        const state = (status: 'waiting' | 'resumed' | 'cancelled') => {
          ctx.logger.info('EP%s %s: %s (%s)', args.episode, detail, status, exec.callId)
          session?.append('drama-render/verification-state', {
            project: resolve(args.project), episode: String(args.episode), callId: exec.callId, status, detail,
          })
        }
        for (;;) {
          const waiting = unattended && sourceQaScope === undefined
          if (waiting) state('waiting')
          let scope: ProofScope
          try { scope = await readScope(exec.signal, unattended, detail) }
          catch (error) { if (waiting) state('cancelled'); throw error }
          if (waiting) state('resumed')
          const signal = AbortSignal.any([exec.signal, lifetime.signal, scope.signal])
          try {
            signal.throwIfAborted()
            await verify(scope, signal)
            signal.throwIfAborted()
            return
          } catch (error) {
            if (!unattended || !scope.signal.aborted || exec.signal.aborted || lifetime.signal.aborted) throw error
          }
        }
      }
      const quality: PreparedQuality = {}
      const { speech_coverage: coverage, ...report } = await runDramaRender({
        ...args,
        ...(subtitle_srt === undefined ? {} : { subtitleSrt: subtitle_srt }),
        ...(subtitle_plan === undefined ? {} : { subtitlePlan: subtitle_plan }),
        ...(speech_transcripts === undefined ? {} : { speechTranscripts: speech_transcripts }),
        ...(speech_decisions === undefined ? {} : { speechDecisions: speech_decisions }),
        ...(bgm_plan === undefined ? {} : { bgmPlan: bgm_plan }),
        ...(mix_profile === undefined ? {} : { mixProfile: mix_profile }),
        ...(bgm_generation === undefined ? {} : { bgmGeneration: bgm_generation }),
        ...(start_seconds === undefined ? {} : { startSeconds: start_seconds }),
        ...(duration_seconds === undefined ? {} : { durationSeconds: duration_seconds }),
        ...(intended_use === undefined ? {} : { intendedUse: intended_use }),
        ...(last_shot === undefined ? {} : { lastShot: last_shot }),
        ...(ending_audio === undefined ? {} : { endingAudio: ending_audio }),
        ...(ending_effect === undefined ? {} : { endingEffect: ending_effect }),
      }, renderSettings, (binding, projectRoot) => withProof(
        'SOURCE_QA_HOST_UNAVAILABLE: 当前会话缺少源片复验服务', async (scope, signal) => {
          if (binding.localDialoguePatch !== undefined) {
            if (scope.verifyDialogue === undefined) throw Error('SOURCE_DIALOGUE_PATCH: 当前 Muse 未启用同一会话的修音源片复验。')
            await scope.verifyDialogue(session, binding.localDialoguePatch, signal)
          }
          if (binding.localRepair !== undefined) {
            if (scope.verifyLocalClip === undefined) throw Error('SOURCE_LOCAL_CLIP: 当前 Muse 未启用局部裁切的源片复验。')
            scope.verifyLocalClip(session, binding.localRepair, signal)
          }
          await scope.verify(session, { ...binding, ...projectRoot === undefined ? {} : { project: projectRoot } }, signal)
        }),
      undefined, undefined, undefined,
      binding => withProof('CONTENT_REVIEW_HOST: 缺少实际观察记录服务', (scope, signal) => scope.contentReview(session, signal)(binding)),
      receipt => withProof('当前会话无法复验本地转写记录', async (scope, signal) => { await scope.offlineWords(session, signal)(receipt) }),
      sourceSubtitleScan, quality)
      const sampling = (quality.episode || quality.subtitles || coverage || report.method === 'render' || report.method === 'verify')
        && (unattended || isTaskUnattended(ctx, exec.agent))
        ? await sample(report, quality.episode, coverage ?? quality.speech, quality.subtitles).catch(() => undefined) : undefined
      return { ...report, ...(sampling && { source_sampling: sampling }),
        ...(coverage === undefined ? {} : { speech_coverage: toolSpeechCoverage(coverage) }) }
    },
  }))
}

export type { SourceQaEvidenceBinding }
