/** Model tool that builds per-episode subtitles from measured speech, corrected toward the locked script. */
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-subprocess'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-user-questions'
import type { MuseAccountService } from '@deepseek-ai/dsh-muse-account'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { releaseOnUserMessage } from '@deepseek-ai/dsh-tools/user-message-release'
import { resolvePrimaryRuntime } from '@deepseek-ai/dsh-tool-workspace-dependencies'
import Schema from '@deepseek-ai/schemastery'
import { bundledRulesDirectory, pythonRules } from './rules.ts'
import { runEpisodeSubtitles, type EpisodeSubtitlesSettings } from './tool.ts'

/** Cordis row name. */
export const name = 'tool-episode-subtitles'

/**
 * The account owns cloud recognition. The optional native question service authorizes new uploads.
 * Local correction uses the subprocess provider even without a signed-in account.
 */
export const inject = ['tools', 'museAccount', 'subprocess', 'systemPrompt']

/** Deployment settings; Desktop passes its bundled runtime and media executables. Omitted limits take the schema defaults. */
export interface Config extends Partial<EpisodeSubtitlesSettings> {
  /** Bundled primary runtime directory, used to find the Python that ships `pypinyin`. */
  readonly source?: string
  /** Explicit interpreter with `pypinyin==0.55.0`; overrides `source`. */
  readonly pythonPath?: string
  /** Effective characters per cue; a space counts as `spaceWidth`. */
  readonly maxChars?: number
  /** Width of a space relative to one character when counting cue length. */
  readonly spaceWidth?: number
  /** Deadline of one rules process, in milliseconds. */
  readonly rulesTimeoutMs?: number
  /** Termination grace of the rules process, in milliseconds. */
  readonly graceMs?: number
  /** Largest rules result, in bytes. */
  readonly maxRulesOutputBytes?: number
}

/** Settings after defaults. */
type ResolvedConfig = Config & EpisodeSubtitlesSettings
  & Required<Pick<Config, 'maxChars' | 'spaceWidth' | 'rulesTimeoutMs' | 'graceMs' | 'maxRulesOutputBytes'>>

/** Validated settings; `source` or `pythonPath` is required. */
export const Config: Schema<Config, ResolvedConfig> = Schema.object({
  source: Schema.string().min(1), pythonPath: Schema.string().min(1),
  ffmpegPath: Schema.string().default('ffmpeg'), ffprobePath: Schema.string().default('ffprobe'),
  packSeconds: Schema.number().min(10).max(600).default(600),
  gapSeconds: Schema.number().min(0).max(5).default(0.8),
  maxChars: Schema.number().min(4).max(40).default(14),
  spaceWidth: Schema.number().min(0).max(1).default(0.5),
  maxEpisodes: Schema.number().step(1).min(1).max(100).default(100),
  reviewPageSize: Schema.number().step(1).min(1).max(100).default(20),
  commandTimeoutMs: Schema.number().step(1).min(1_000).max(3_600_000).default(600_000),
  maxDurationSeconds: Schema.number().step(1).min(1).max(18_000).default(18_000),
  maxAudioBytes: Schema.number().step(1).min(1).max(536_870_912).default(100_000_000),
  pollIntervalMs: Schema.number().step(1).min(1000).max(30_000).default(2000),
  uploadRetryBudgetMs: Schema.number().step(1).min(0).max(600_000).default(0),
  maxBatchInputs: Schema.number().step(1).min(1).max(100).default(10),
  lockWaitMs: Schema.number().step(1).min(1000).max(3_600_000).default(300_000),
  rulesTimeoutMs: Schema.number().step(1).min(1000).max(3_600_000).default(300_000),
  graceMs: Schema.number().step(1).min(1).max(60_000).default(1000),
  maxRulesOutputBytes: Schema.number().step(1).min(65_536).max(268_435_456).default(33_554_432),
})

const DESCRIPTION = '按集生成字幕。读取已审核分包或有摘要的本机选片清单，按音频摘要复用实测字词时间，结合剧本写 SRT、时钟回执与待核清单。默认只用本地转写。缺项按集和镜头列在 blocked。原单只查不补传，新建须单独核价和本人确认。手改过的 SRT 另存并在 manual_srt_kept 报出。'

/**
 * Register `episode_subtitles`.
 * @param ctx - Host context with tools, the Muse account and the subprocess provider.
 * @param input - Runtime location, media executables and limits.
 */
export function apply(ctx: Context, input: Config): void {
  const config = Config(input)
  const account = ctx.get('museAccount') as MuseAccountService
  const { pythonPath, source } = config
  const python = pythonPath !== undefined ? () => Promise.resolve(pythonPath)
    : source === undefined ? undefined
      : async () => process.platform === 'win32' ? join(dirname(source), 'media', 'python', 'python.exe')
        : (await resolvePrimaryRuntime(source)).python
  if (python === undefined) throw new Error('tool-episode-subtitles needs source (bundled runtime) or pythonPath')
  const rules = pythonRules({ subprocess: ctx.subprocess, directory: bundledRulesDirectory(),
    maxChars: config.maxChars, spaceWidth: config.spaceWidth, timeoutMs: config.rulesTimeoutMs, graceMs: config.graceMs,
    maxOutputBytes: config.maxRulesOutputBytes, python })
  ctx.systemPrompt.section({ name: 'tool:episode_subtitles', order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
    interpolate: false, text: `## 分集字幕

episode_subtitles 默认复用本地转写。获准查原单时用 transcription=inspect，waiting 只跟原单。用户要求新建云转写时才用 request，请本人确认上传和费用。受理不明保留原收据，不补传。待核处用 review，只按用户选择传 decisions。` })
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'episode_subtitles',
    description: DESCRIPTION,
    parameters: {
      method: { type: 'string', enum: ['build', 'review'], description: 'build 生成或续做（默认）。review 分页列出待核处，或带 decisions 应用选择并在本地重排。' },
      source: { type: 'string', required: true, enum: ['local'], description: 'local=本机项目。' },
      project: { type: 'string', required: true, description: '项目根目录，相对路径以工作区为基准。按集用已审核分包，无旧计划及审核记录时读取 editing/NN-shots.json（episode、total_shots、shots，逐包给 shot、package、video、expected_video_sha256，独立音轨需 audio、expected_audio_sha256，可带 lines）。' },
      episodes: { type: 'array', required: true, items: { type: 'integer' }, description: `集号，1–${String(config.maxEpisodes)} 个，不重复。` },
      transcription: { type: 'string', enum: ['local', 'inspect', 'request'], description: '仅 build。local 默认只读本地转写。inspect 可查原收据、取回结果，不上传。request 还可为缺少原单的镜头询价并请本人确认，获准才上传。' },
      wait_seconds: { type: 'number', description: '仅控制已有任务的查询等待，0–30 秒，默认 0。不能授权上传或付费。' },
      decisions: { type: 'array', description: 'review：用户对待核处的选择；id 取自 review 返回的 items。', items: { type: 'object', additionalProperties: false, properties: {
        id: { type: 'string', required: true },
        action: { type: 'string', required: true, enum: ['heard', 'script', 'drop'], description: 'heard=按听到的；script=按剧本；drop=删去这几个字。' },
      } } },
      offset: { type: 'integer', description: `review 分页起点，每页 ${String(config.reviewPageSize)} 条；用返回的 next_offset。` },
    },
    output: { schema: { type: 'object', additionalProperties: true },
      render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }] },
    execute: async (args, exec) => {
      using release = releaseOnUserMessage(ctx, exec.agent)
      const agent = exec.agent
      const questions = ctx.get('userQuestions')
      return await runEpisodeSubtitles(args, config, { rules,
        account: {
          status: request => request.verify ? account.status(request) : account.readLocalStatus(),
          audioServices: signal => account.audioServices(signal), audioStatus: (id, signal) => account.audioStatus(id, signal),
          submitAudio: (...args) => account.submitAudio(...args),
        },
        ...(agent === undefined || questions === undefined ? {} : { approval: {
          loginIdentity: () => account.loginIdentity(),
          ask: question => questions.ask({ agent, questions: [question], signal: exec.signal }),
        } }),
        cwd: agent?.session.header.cwd, release: release.signal }, exec.signal)
    },
  })))
}
