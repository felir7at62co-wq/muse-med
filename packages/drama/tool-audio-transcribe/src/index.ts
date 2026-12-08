/** Model tool for cloud speech transcription and optional local pronunciation checks. */
import { randomUUID } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import Schema from '@deepseek-ai/schemastery'
import { defineTool, ToolArgsError, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { releaseOnUserMessage } from '@deepseek-ai/dsh-tools/user-message-release'
import { MuseAccountService } from '@deepseek-ai/dsh-muse-account'
import { finishAudioTranscription, pendingTranscriptionSources, probeMediaDuration, refreshAudioTranscriptions, startAudioTranscription, startAudioTranscriptionBatch, type AudioAccount } from './runner.ts'
import { inspectPronunciation, pronunciationParameter, pronunciationResult, type PronunciationConfig } from './pronunciation.ts'

/**
 * A release check's answer: the release id per input (inputs without one go ahead unstamped) and, when the Host lets
 * unreleased inputs go ahead, a sentence the caller must see. A granted reservation is released when start settles.
 */
export type TranscribeReleaseVerdict =
  | { go: true; releases: Readonly<Record<string, string>>; notice?: string; releaseReservation?: () => void }
  | { go: false; reason: string }

/**
 * The Host's transcription releases (DS Bot's `museTranscribeRelease` service): before `start`, says which release each
 * input goes ahead under, or why the call is refused. Absent, nothing is checked.
 */
export interface TranscribeReleaseGate {
  /**
   * Decide one start.
   * @param request - The running call, its absolute project and media paths, and a reader of existing pending receipts.
   * @returns Release IDs and any reservation for the start, or the refusal.
   */
  check(request: {
    exec: ToolRunContext
    project: string
    inputs: readonly string[]
    pendingSources(project: string): Promise<readonly string[]>
  }): Promise<TranscribeReleaseVerdict>
}

/** Cordis row name for model-visible speech transcription. */
export const name = 'tool-audio-transcribe'

/** The account service supplies the current cookie without a model-visible field. */
export const inject = ['tools', 'museAccount']

/** Deployment media executables and bounded local staging. */
export interface Config {
  /** FFmpeg executable used to extract the speech track. */
  readonly ffmpegPath: string
  /** FFprobe executable used to inspect the local input. */
  readonly ffprobePath: string
  /** Maximum time for one local probe or extraction command, in milliseconds. */
  readonly commandTimeoutMs: number
  /** Longest local media file accepted for a transcription job, in seconds. */
  readonly maxDurationSeconds: number
  /** Maximum duration of one cloud upload; longer input is split with preserved offsets. */
  readonly chunkSeconds: number
  /** Delay between native read-only task queries, in milliseconds. */
  readonly pollIntervalMs: number
  /** Largest extracted audio chunk accepted for staging, in bytes. */
  readonly maxAudioBytes: number
  /**
   * Total delay one call spends waiting out upload_busy or request_rate refusals
   * before offering the same staged upload again, in milliseconds; 0 returns the refusal at once.
   */
  readonly uploadRetryBudgetMs: number
  /** Largest number of files one batch start accepts. */
  readonly maxBatchInputs: number
  /** Host-provisioned assets for local Mandarin pronunciation checks. */
  readonly pronunciation?: PronunciationConfig
}

/** Validated product settings; the gateway enforces its independent limits. */
export const Config: Schema<Config> = Schema.object({
  ffmpegPath: Schema.string().default('ffmpeg'),
  ffprobePath: Schema.string().default('ffprobe'),
  commandTimeoutMs: Schema.number().step(1).min(1_000).max(3_600_000).default(600_000),
  maxDurationSeconds: Schema.number().step(1).min(1).max(18_000).default(18_000),
  pollIntervalMs: Schema.number().step(1).min(1000).max(30_000).default(2000),
  chunkSeconds: Schema.number().step(1).min(1).max(7200).default(600),
  maxAudioBytes: Schema.number().step(1).min(1).max(536_870_912).default(100_000_000),
  uploadRetryBudgetMs: Schema.number().step(1).min(0).max(600_000).default(120_000),
  maxBatchInputs: Schema.number().step(1).min(1).max(100).default(10),
  pronunciation: Schema.object({
    pythonPath: Schema.string().required(),
    libraryDir: Schema.string().required(),
    librarySha256: Schema.string().required(),
    modelDir: Schema.string().required(),
    minimumMargin: Schema.number().min(8).max(50).default(8),
  }).extra('default', undefined),
})

const resultProperties = {
  status: { type: 'string', required: true }, receipt: { type: 'string', required: true },
  job_id: { type: 'string', required: true }, diagnostic_job_id: { type: 'string', description: '长音轨结果中的诊断对应此原始分段 ID；所有分段的服务版本和诊断保留在原收据，不代表其他分段同样失败。' }, output_txt: { type: 'string' }, output_json: { type: 'string' }, output_srt: { type: 'string' },
  purpose: { type: 'string', enum: ['subtitles', 'screenplay'] },
  remote_status_unknown: { type: 'boolean', description: 'true 表示状态只来自本地收据，本次没有查询云端；判断死活前先用 inspect 或 refresh。' },
  audio_seconds: { type: 'number', description: '这张收据提交的音频秒数；分段转写为各段之和。' },
  segment_count: { type: 'number', description: '提交的分段数；未分段为 1。' },
  account_inflight: { type: 'number', description: '本次查询时这个账号还没结束的任务数（含结果不明的）；从本地收据读出的结果没有这个字段。' },
  service_version: { type: 'string', enum: ['flash', 'standard-v1', 'standard-v2'], description: '原任务实际识别服务；旧任务未提供时不推断版本。' },
  queued: { type: 'boolean', description: '原任务已受理并正在等容量；不等于整个 ASR 池已满，不重复提交。' },
  provider_diagnostic: { type: 'object', additionalProperties: false, properties: {
    reason: { type: 'string', enum: ['timeout', 'transport', 'http', 'response', 'json', 'result', 'audio'] },
    operation: { type: 'string', enum: ['submit', 'query', 'flash'] },
    http_status: { type: 'number' }, provider_code: { type: 'string' },
    quota_type: { type: 'string', enum: ['qps', 'concurrency', 'audio_duration', 'audio_duration_saas', 'audio_duration_lifetime', 'text_words_lifetime', 'tokens_lifetime'], description: '供应商明确返回的额度种类；lifetime 表示试用额度耗尽，需在原应用恢复额度，不能当作普通排队。' },
  } },
  recovery: { type: 'object', additionalProperties: false, description: '按原任务实际恢复能力行动。no_query+inspect_receipt 表示该极速任务不能再向提供方查询，不继续盲等、不自动重投；客户端网络错误仍先回读服务端原任务。', properties: {
    capability: { type: 'string', enum: ['query_original_task', 'no_query', 'none'], required: true },
    next_action: { type: 'string', enum: ['poll_original', 'wait', 'inspect_receipt', 'use_result', 'resume_upload'], required: true },
    automatic_resubmit: { type: 'boolean', enum: [false], required: true },
    retry_after: { type: 'number', description: '网关下次查询原任务前的等待秒数；不授权重新提交，额度耗尽时先恢复原应用额度。' },
  } },
  error_code: { type: 'string', description: '安全错误类别；provider_rate 是服务额度或提交频率限制，按等待秒数恢复；daily_quota 先处理账号日额度，sign-in-required 先登录，idempotency_conflict 先核对原任务，不直接重投。' },
  retry_after_seconds: { type: 'number', description: '服务端建议等待的秒数；等待后沿用原收据。' },
  polling_note: { type: 'string' },
  release_notice: { type: 'string', description: '这次提交里有集没有转写放行、照常提交了（放行只提醒不拦）：先告诉安排工作的人，请有放行权的人补放行；改成拦截后，这样的提交会被拒绝。' },
  progress: { type: 'object', additionalProperties: false, properties: { completed_parts: { type: 'number', required: true }, total_parts: { type: 'number', required: true } } },
  timing_warnings: { type: 'array', description: '旧分段实际音轨长于计划范围；已核对音轨摘要和实际时长，保留原词与时间戳，边界可能重叠。', items: { type: 'object', additionalProperties: false, properties: { part_id: { type: 'string', required: true }, planned_seconds: { type: 'number', required: true }, staged_seconds: { type: 'number', required: true } } } },
  speaker_summary: { type: 'object', additionalProperties: false, description: '完成产物中实际说话人标签的覆盖；读取 output_json 做角色映射，不能把分组数量当人数。没有标签仅提示，不影响原转写使用。', properties: {
    status: { type: 'string', enum: ['available', 'partial', 'not_provided'], required: true, description: 'available=所有片段有标签；partial=部分缺失；not_provided=本结果未提供标签。不能由此推断服务是否启用了分离。' },
    total_segments: { type: 'number', required: true }, labelled_segments: { type: 'number', required: true },
    unlabelled_segments: { type: 'number', required: true }, observed_groups: { type: 'number', required: true, description: '原始任务作用域内声学标签的去重数，不是人物数，也不建立跨集身份。' },
    note: { type: 'string', required: true },
  } },
  resume_status: { type: 'object', additionalProperties: false, description: '下一次原收据调用参数；inspect 只查询，status 仅在确认未受理时补传同 ID，不新建任务。', properties: {
    method: { type: 'string', enum: ['inspect', 'status'], required: true }, project: { type: 'string', required: true }, receipt: { type: 'string', required: true },
  } },
} as const

const batchResult = { type: 'object', additionalProperties: false, properties: {
  items: { type: 'array', required: true, description: '与 inputs 同序的逐集结果；字段同单集结果，input 为原输入。', items: {
    type: 'object', additionalProperties: false, properties: {
      input: { type: 'string', required: true }, ...resultProperties,
      status: { type: 'string' }, receipt: { type: 'string' }, job_id: { type: 'string' },
      error: { type: 'string', description: '该集出错原因，批次在此停止；修正后再 start。' },
    },
  } },
  not_started: { type: 'array', items: { type: 'string' }, description: '本次未处理的输入；处理停止原因后，把同一 inputs 原样再次 start 即可继续。' },
  polling_note: { type: 'string' },
  release_notice: resultProperties.release_notice,
} } as const

// Both branches are closed objects with disjoint required fields, so a result matches exactly one branch.
const refreshResult = { type: 'object', additionalProperties: false, properties: {
  refreshed: { type: 'number', required: true },
  items: { type: 'array', required: true, description: '与 receipts 同序；每条是本次实时查询得到的状态，或该条自己的查询错误。', items: {
    type: 'object', additionalProperties: false, properties: {
      receipt: { type: 'string', required: true }, job_id: { type: 'string' },
      status: { type: 'string' },
      output_txt: { type: 'string' }, output_json: { type: 'string' }, output_srt: { type: 'string' },
      error_code: { type: 'string' }, error: { type: 'string' },
    },
  } },
} } as const

const outputSchema = { oneOf: [{ type: 'object', additionalProperties: false, properties: resultProperties }, batchResult, refreshResult] } as const

/** Prepended to a screenplay-purpose result the service reported as silent; the gateway's recovery fields stay unchanged. */
const SILENT_SCREENPLAY_NOTE = '剧本用途音轨被云端判为无语音（silent），不等于本集没有对白。先用 video_ocr 读硬字幕、用 video_inspect 核对口型和画面，不要只凭少量抽帧补写台词。确有对白时可用单个 input 并带 purpose: screenplay 再 start 重转一次（新版本，会计费；批量 inputs 只返回原 silent 收据）；重转仍为 silent 就以字幕和画面为准，不再重转。'

/** Most receipts one refresh call accepts; they are queried one after another in this call. */
const MAX_REFRESH_RECEIPTS = 100

interface BatchStage {
  readonly status?: string
  readonly error?: string
  readonly error_code?: string
  readonly queued?: boolean
}

/** Display the known status for each input in its original batch order. */
function batchProgress(batch: { readonly items: readonly BatchStage[]; readonly not_started?: readonly string[] }): string {
  const stages = batch.items.map((item, index) => `第${index + 1}项${batchItemStage(item)}`)
  if (batch.not_started?.length) stages.push(`另有 ${batch.not_started.length} 项本次未开始`)
  return `转写进度：${stages.join('、')}。`
}

/** One line over a batch refresh: completed, silent, failed or errored, and the rest still running. */
function refreshSummary(result: { readonly items: readonly { readonly status?: string; readonly error?: string }[] }): string {
  const done = result.items.filter(item => item.status === 'complete').length
  const silent = result.items.filter(item => item.status === 'silent').length
  const stopped = result.items.filter(item => item.status === 'failed' || item.error !== undefined).length
  return `刷新 ${result.items.length} 张收据：完成 ${done}、无语音 ${silent}、失败或出错 ${stopped}，其余仍在处理。`
}

function batchItemStage(item: BatchStage): string {
  if (item.error !== undefined) return '出错'
  switch (item.status) {
    case 'complete': return '已完成'
    case 'silent': return '无语音'
    case 'failed': return '失败'
    case 'uncertain': return '待确认'
    default: break
  }
  if (item.error_code !== undefined) return '暂未推进'
  if (item.queued === true) return '已排队'
  switch (item.status) {
    case 'processing': return '处理中'
    case 'preparing':
    case 'submitting': return '提交中'
    default: return '待核对'
  }
}

/**
 * Anchor a relative project root to the calling Session workspace, never to the Host process directory.
 * @param project - Model-supplied project root.
 * @param workspace - The calling Session's cwd, when it has one.
 * @returns Absolute project root.
 */
function projectRoot(project: string, workspace: string | undefined): string {
  if (isAbsolute(project)) return project
  if (workspace === undefined) throw new ToolArgsError([`project "${project}" is relative but this Session has no workspace; pass an absolute project path`])
  return resolve(workspace, project)
}

/**
 * Register one start/status tool; the Host account service keeps all credentials private.
 * @param ctx - Host context with the tool registry and MUSE account service.
 * @param config - Media binaries and local size/time limits.
 */
export function apply(ctx: Context, config: Config): void {
  const pronunciation = config.pronunciation ?? undefined
  const methods = ['start', 'inspect', 'status', 'refresh',
    ...(pronunciation === undefined ? [] : ['pronunciation'] as const)] as const
  const outputs = { oneOf: [...outputSchema.oneOf,
    ...(pronunciation === undefined ? [] : [pronunciationResult])] } as const
  const museAccount = ctx.get('museAccount') as MuseAccountService
  const account: AudioAccount = {
    status: () => museAccount.readLocalStatus(),
    submitAudio: (...args) => museAccount.submitAudio(...args),
    audioStatus: (...args) => museAccount.audioStatus(...args),
  }
  ctx.tools.register(defineTool({
    name: 'audio_transcribe',
    description: '使用当前 Muse 账号转写本地音频或视频。start 提交异步任务并返回收据；多集用 inputs 一次提交，工具逐集上传，上传繁忙或请求过频时按服务端提示等待，并沿用同一收据重试。inspect 只查询原任务、不补传音轨，完成后发布文字、字词时间戳及说话人标签覆盖摘要；角色对齐读取 output_json，TXT/SRT 不含标签。refresh 一次只读刷新多张收据，逐张返回云端状态与产物路径。status 允许按服务端恢复指示补传同 ID 音轨，可能计费。长音频自动分段并合并时间轴；inspect 可用 wait_seconds 在工具内等待查询。收据只是本地快照，不主动查询就不会更新，文件时间也不能说明任务死活；结果里的 remote_status_unknown 表示这份状态来自本地文件、本次没有查询云端。判断任务是死单还是已完成，先 refresh 或 inspect；不要删除收据，删了就丢了原任务 ID，再 start 会重新计费。说转写准不准、错几处，只能拿用户给的台词原文逐字比，并写明拿什么比的；剧本不是台词原文，没有原文时只说听到了什么、说明没法逐字核对。需要先登录 Muse。'
      + (pronunciation === undefined ? '' : ' pronunciation 可离线定位普通话读音疑点，该方法无需登录。'),
    parameters: {
      method: { type: 'string', required: true, enum: methods, description: 'start=提取音轨并提交；inspect=只回读原任务，绝不上传音轨，完成后发布本地结果；refresh=一次只读刷新多张收据，逐张返回云端状态；status=回读原收据，必要时按服务端恢复指示补传同 ID 音轨，可能计费。inspect_receipt 停止反复轮询，保留收据核对；限流按 retry_after_seconds 恢复。'
        + (pronunciation === undefined ? '' : ' pronunciation=在本机比较同一句的两种普通话读音，无需上传音轨。') },
      project: { type: 'string', required: true, description: '项目根目录，保存 transcript/jobs 收据及 transcript/raw 版本结果。' },
      input: { type: 'string', description: 'start 单个输入（与 inputs 二选一）：获授权的本地音频或视频文件路径；相对路径以 project 为基准。'
        + (pronunciation === undefined ? '' : ' pronunciation 只接受项目内一个文件。') },
      ...(pronunciation === undefined ? {} : { pronunciation: pronunciationParameter }),
      inputs: { type: 'array', items: { type: 'string' }, description: `start 多集输入（与 input 二选一，1–${config.maxBatchInputs} 个）：获授权的本地音频或视频路径，相对路径以 project 为基准。按顺序逐集提交，每集一张收据；已有同用途且源文件字节未变的收据沿用原收据，不重新计费；请求语种变化时停止并提示核对原收据；源文件字节变化按新输入提交；已完成或已失败的集需要重转时单独用 input。某集被拒或出错时停止，其余列入 not_started。` },
      wait_seconds: { type: 'number', description: '只读查询总等待（0–30 秒）；默认 0，仅查一轮。超时后沿原收据查询；status 经确认补传的时间另计。' },
      receipt: { type: 'string', description: 'inspect/status 必填：start 返回的 transcript/jobs 收据路径；相对路径以 project 为基准。' },
      receipts: { type: 'array', items: { type: 'string' }, description: `refresh 必填（1–${MAX_REFRESH_RECEIPTS} 张）：要一次刷新的收据路径，相对路径以 project 为基准；逐张实时查询，任何一张出错不影响其余。` },
      language: { type: 'string', enum: ['zh', 'auto'], description: 'start 识别语种；默认 zh。' },
      purpose: { type: 'string', enum: ['subtitles', 'screenplay'], description: 'start 用途：字幕校时用 subtitles（默认，极速）；音视频转小说或剧本用 screenplay（标准）。inspect/status 沿用收据用途，不可更改同一任务用途。' },
    },
    output: {
      schema: outputs,
      ...(pronunciation === undefined ? {} : { preserveBodyMeta: true }),
      presentationMeta: (_args, value) => 'offline_pronunciation' in value ? value : undefined,
      render: (_args, value): ContentBlock[] => {
        if ('offline_pronunciation' in value) return [{ type: 'text', text: JSON.stringify(value) }]
        const results: readonly { status?: string; purpose?: string; error_code?: string }[] = 'items' in value ? value.items : [value]
        const releaseNotice = 'release_notice' in value && typeof value.release_notice === 'string' ? value.release_notice : undefined
        return [
          ...(releaseNotice === undefined ? [] : [{ type: 'text' as const, text: releaseNotice }]),
          ...(results.some(item => item.error_code === 'queue_full') ? [{ type: 'text' as const, text: 'Muse 转写队列已满，请稍后重试' }] : []),
          ...(results.some(item => item.status === 'silent' && item.purpose === 'screenplay') ? [{ type: 'text' as const, text: SILENT_SCREENPLAY_NOTE }] : []),
          ...('refreshed' in value ? [{ type: 'text' as const, text: refreshSummary(value) }]
            : 'items' in value ? [{ type: 'text' as const, text: batchProgress(value) }] : []),
          ...(results.some(item => item.error_code === 'upload-timeout' || item.error_code === 'query-timeout')
            ? [{ type: 'text' as const, text: '本次未能确认转写状态。请用原收据查询，已受理的任务仍可继续处理。' }] : []),
          { type: 'text', text: JSON.stringify(value) },
        ]
      },
    },
    execute: async (args, exec) => {
      const workspace = exec.agent?.session.header.cwd
      const project = projectRoot(args.project, workspace)
      if (args.method === 'pronunciation') {
        if (pronunciation === undefined || workspace === undefined || !args.input || args.pronunciation === undefined
          || args.inputs !== undefined || args.receipt !== undefined || args.receipts !== undefined
          || args.wait_seconds !== undefined || args.language !== undefined || args.purpose !== undefined) {
          throw new ToolArgsError(['pronunciation requires a workspace, one input and one Mandarin pronunciation comparison'])
        }
        const { offline_pronunciation: local } = await inspectPronunciation(workspace, project, args.input,
          args.pronunciation, config, pronunciation, exec.signal)
        return { offline_pronunciation: { ...local, evidence_id: randomUUID() } }
      }
      if (args.pronunciation !== undefined) throw new ToolArgsError(['pronunciation parameters require method pronunciation'])
      const pacing = { retryBudgetMs: config.uploadRetryBudgetMs }
      if (args.method === 'start') {
        if (args.input !== undefined && args.inputs !== undefined) throw new ToolArgsError(['start accepts input or inputs, not both'])
        if (args.inputs !== undefined && (args.inputs.length === 0 || args.inputs.length > config.maxBatchInputs)) throw new ToolArgsError([`inputs must list 1 to ${config.maxBatchInputs} files`])
        if (args.inputs === undefined && !args.input) throw new ToolArgsError(['start requires input or inputs'])
        const single = args.input ?? ''
        const inputs = args.inputs ?? [single]
        const gate = ctx.get('museTranscribeRelease') as TranscribeReleaseGate | undefined
        const sources = inputs.map(input => resolve(project, input))
        const verdict = gate === undefined ? undefined : await gate.check({
          exec, project: resolve(project), inputs: sources, pendingSources: pendingTranscriptionSources,
        })
        if (verdict !== undefined && !verdict.go) throw new Error(verdict.reason)
        const release = verdict === undefined ? undefined : (source: string) => verdict.releases[source]
        const notice = verdict?.notice === undefined ? {} : { release_notice: verdict.notice }
        try {
          if (args.inputs !== undefined) {
            return { ...await startAudioTranscriptionBatch(project, args.inputs, args.language ?? 'zh', account, config, undefined, args.purpose,
              exec.signal, pacing, release), ...notice }
          }
          return { ...await startAudioTranscription(project, single, args.language ?? 'zh', account, config, undefined, args.purpose,
            exec.signal, pacing, release), ...notice }
        } finally {
          verdict?.releaseReservation?.()
        }
      }
      if (args.method === 'refresh') {
        if (args.receipts === undefined || args.receipts.length === 0) throw new ToolArgsError(['refresh requires receipts'])
        if (args.receipts.length > MAX_REFRESH_RECEIPTS) throw new ToolArgsError([`refresh accepts at most ${MAX_REFRESH_RECEIPTS} receipts`])
        const refreshed = await refreshAudioTranscriptions(project, args.receipts, account, config, exec.signal)
        return { refreshed: refreshed.items.length, items: refreshed.items }
      }
      if (!args.receipt) throw new Error('audio_transcribe inspect/status requires receipt')
      // A user message ends wait_seconds early; the result keeps the original receipt and its resume_status.
      using release = releaseOnUserMessage(ctx, exec.agent)
      return await finishAudioTranscription(project, args.receipt, account, exec.signal, args.method === 'status', { waitMs: (args.wait_seconds ?? 0) * 1000, pollIntervalMs: config.pollIntervalMs, probe: (source, signal) => probeMediaDuration(source, config, signal), release: release.signal }, pacing)
    },
  }))
}
