/** Model tool for account-bound cloud speech transcription of local media. */
import { isAbsolute, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import Schema from '@deepseek-ai/schemastery'
import { defineTool, ToolArgsError, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { releaseOnUserMessage } from '@deepseek-ai/dsh-tools/user-message-release'
import { MUSE_ASR_SERVICES, MuseAccountService, MuseAsrError, type MuseAsrServiceVersion } from '@deepseek-ai/dsh-muse-account'
import {
  finishAudioTranscription, pendingTranscriptionSources, probeMediaDuration, quoteAudioTranscriptions, refreshAudioTranscriptions,
  startAudioTranscription, startAudioTranscriptionBatch, type AudioAccount, type AudioCost, type AudioQuoteResult,
} from './runner.ts'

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
})

const costSchema = { type: 'object', additionalProperties: false,
  description: '这张收据按网关标价算的花费，分段的各段相加。state：quoted=任务还在跑，按已核实的音频时长预估；charged=已完成并已计费；not_charged=失败、没收费；partly_charged=有的段计了费、有的段没有。没有这个字段表示网关没报价（旧网关，或还没开计费）。',
  properties: {
    fen: { type: 'number', required: true }, yuan: { type: 'string', required: true, description: '同一个金额，单位元，两位小数。' },
    state: { type: 'string', required: true, enum: ['quoted', 'charged', 'not_charged', 'partly_charged'] },
    yuan_per_hour: { type: 'number', description: '每音频小时的标价，单位元；各段用了不同档位时没有。' },
  } } as const

const resultProperties = {
  cost: costSchema,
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
  quota: { type: 'object', additionalProperties: false, description: 'daily_quota 时用满的是哪个日额度；到恢复时间前重投还是会被拒。', properties: {
    scope: { type: 'string', enum: ['account', 'service'], required: true, description: 'account 是本账号的日额度，service 是整个转写服务的日额度。' },
    unit: { type: 'string', enum: ['jobs', 'audio_seconds'], required: true },
    used: { type: 'number', required: true }, limit: { type: 'number', required: true },
    opens_in_seconds: { type: 'number', description: '多少秒后恢复。' },
  } },
  submitted_at: { type: 'string', description: '网关把任务交给识别服务的时间；网关没给就没有。' },
  finished_at: { type: 'string', description: '任务结束的时间；还没结束就没有。' },
  submitted_by: { type: 'object', additionalProperties: false, description: '提交任务的 Muse 账号。', properties: {
    account_id: { type: 'string', required: true }, session: { type: 'string' },
  } },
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
      error_code: { type: 'string' }, error: { type: 'string' }, cost: costSchema,
    },
  } },
} } as const

const serviceVersion = { type: 'string', enum: MUSE_ASR_SERVICES } as const
const servicesSchema = { type: 'object', additionalProperties: false, properties: {
  services: { type: 'array', required: true, description: '这个网关能跑的转写档位；没有 yuan_per_hour 的档位没有标价（还没开计费）。', items: {
    type: 'object', additionalProperties: false, properties: {
      service_version: { ...serviceVersion, required: true }, name: { type: 'string', required: true, description: '档位的中文名。' },
      yuan_per_hour: { type: 'number', description: '每音频小时的标价，单位元。' },
    },
  } },
  default: { ...serviceVersion, required: true, description: '没指定用途时用的档位。' },
  routes: { type: 'object', additionalProperties: false, required: true, description: '不指定 service 时，各用途走的档位。', properties: {
    subtitles: { ...serviceVersion, required: true }, screenplay: { ...serviceVersion, required: true },
  } },
  items: { type: 'array', description: '带 inputs 时，与 inputs 同序：每个文件的本地时长和各档位的估价。估价按本地量到的时长，网关按核实后的音频时长计费，超过分段长度的音频每段分别进位到分。', items: {
    type: 'object', additionalProperties: false, properties: {
      input: { type: 'string', required: true }, audio_seconds: { type: 'number', required: true }, segment_count: { type: 'number', required: true },
      by_service: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        service_version: { ...serviceVersion, required: true }, fen: { type: 'number', required: true }, yuan: { type: 'string', required: true },
      } } },
    },
  } },
} } as const

const outputSchema = { oneOf: [{ type: 'object', additionalProperties: false, properties: resultProperties }, batchResult, refreshResult, servicesSchema] } as const

/** Prepended to a screenplay-purpose result the service reported as silent; the gateway's recovery fields stay unchanged. */
const SILENT_SCREENPLAY_NOTE = '剧本用途音轨被云端判为无语音（silent），不等于本集没有对白。先用 video_ocr 读硬字幕、用 video_inspect 核对口型和画面，不要只凭少量抽帧补写台词。确有对白时可用单个 input 并带 purpose: screenplay 再 start 重转一次（新版本，会计费；批量 inputs 只返回原 silent 收据）；重转仍为 silent 就以字幕和画面为准，不再重转。'

/** Most receipts one refresh call accepts; they are queried one after another in this call. */
const MAX_REFRESH_RECEIPTS = 100

/** Each service's name in Chinese, as the person knows it. */
const SERVICE_NAMES: Readonly<Record<MuseAsrServiceVersion, string>> = { flash: '极速版', 'standard-v1': '标准 1.0', 'standard-v2': '标准 2.0' }

const COST_STATES: Readonly<Record<AudioCost['state'], string>> = {
  quoted: '预估，转写结束时按核实的时长结算', charged: '已计费', not_charged: '没收费', partly_charged: '部分已计费',
}

/** The cost of one receipt as a sentence the model passes on to the person. */
function costSentence(cost: AudioCost): string {
  return `转写花费 ¥${cost.yuan}（${COST_STATES[cost.state]}${cost.yuan_per_hour === undefined ? '' : `；标价每小时 ¥${cost.yuan_per_hour}`}）。`
}

/** What a gateway without the services route answers a start that names a service. */
const NO_SERVICES_ROUTE = '这个网关还不能指定转写档位（没有档位和标价的接口）。不带 service 重试，会按用途由网关自己选档位。'

/**
 * Check that the gateway offers a service before anything is uploaded; a gateway before the service header would ignore the
 * choice and charge another service.
 * @param account - Current Host account operations.
 * @param service - The service the caller named.
 * @param signal - Cancellation.
 * @throws When the gateway has no services route or does not offer the service.
 */
async function assertServiceOffered(account: AudioAccount, service: MuseAsrServiceVersion, signal?: AbortSignal): Promise<void> {
  const listing = await account.audioServices(signal).catch((error: unknown) => {
    if (error instanceof MuseAsrError && error.code === 'server-not-configured') throw new Error(NO_SERVICES_ROUTE)
    throw error
  })
  if (!listing.services.some(row => row.service_version === service)) {
    throw new Error(`这台服务器没开 ${service}；能用的档位：${listing.services.map(row => row.service_version).join('、')}。`)
  }
}

/** The services result: names, drop an unpriced price, and the estimates of the inputs. */
function servicesResult(quote: AudioQuoteResult) {
  return {
    services: quote.services.map(({ service_version, yuan_per_hour }) => ({ service_version, name: SERVICE_NAMES[service_version],
      ...(yuan_per_hour === null ? {} : { yuan_per_hour }) })),
    default: quote.default, routes: { subtitles: quote.routes.subtitles, screenplay: quote.routes.screenplay },
    ...(quote.items === undefined ? {} : { items: quote.items.map(item => ({ ...item, by_service: [...item.by_service] })) }),
  }
}

/** One paragraph for the person: the services with their prices, where each purpose goes, and the estimates. */
function servicesSummary(value: Pick<ReturnType<typeof servicesResult>, 'services' | 'routes' | 'items'>): string {
  const prices = value.services.map(row => `${row.name}${row.yuan_per_hour === undefined ? '' : ` ¥${row.yuan_per_hour}/小时`}`).join('、')
  const lines = [`转写档位和标价：${prices}。不指定 service 时，字幕用${SERVICE_NAMES[value.routes.subtitles]}、剧本用${SERVICE_NAMES[value.routes.screenplay]}。`]
  for (const [index, item] of (value.items ?? []).entries()) {
    const minutes = Math.floor(item.audio_seconds / 60), seconds = Math.round(item.audio_seconds % 60)
    lines.push(`第${index + 1}项 ${minutes} 分 ${seconds} 秒${item.segment_count > 1 ? `，分 ${item.segment_count} 段` : ''}，估价：`
      + item.by_service.map(row => `${SERVICE_NAMES[row.service_version]} ¥${row.yuan}`).join('、') + '。')
  }
  return lines.join('')
}

interface BatchStage {
  readonly status?: string
  readonly error?: string
  readonly error_code?: string
  readonly queued?: boolean
  readonly cost?: { readonly yuan: string }
}

/** Display the known status for each input in its original batch order. */
function batchProgress(batch: { readonly items: readonly BatchStage[]; readonly not_started?: readonly string[] }): string {
  const stages = batch.items.map((item, index) => `第${index + 1}项${batchItemStage(item)}${item.cost === undefined ? '' : ` ¥${item.cost.yuan}`}`)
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
  const museAccount = ctx.get('museAccount') as MuseAccountService
  const account: AudioAccount = {
    status: () => museAccount.readLocalStatus(),
    submitAudio: (...args) => museAccount.submitAudio(...args),
    audioStatus: (...args) => museAccount.audioStatus(...args),
    audioServices: (...args) => museAccount.audioServices(...args),
  }
  ctx.tools.register(defineTool({
    name: 'audio_transcribe',
    description: '使用当前 Muse 账号转写本地音频或视频。start 提交异步任务并返回收据；多集用 inputs 一次提交，工具逐集上传，上传繁忙或请求过频时按服务端提示等待，并沿用同一收据重试。inspect 只查询原任务、不补传音轨，完成后发布文字、字词时间戳及说话人标签覆盖摘要；角色对齐读取 output_json，TXT/SRT 不含标签。refresh 一次只读刷新多张收据，逐张返回云端状态与产物路径。status 允许按服务端恢复指示补传同 ID 音轨，可能计费。长音频自动分段并合并时间轴；inspect 可用 wait_seconds 在工具内等待查询。收据只是本地快照，不主动查询就不会更新，文件时间也不能说明任务死活；结果里的 remote_status_unknown 表示这份状态来自本地文件、本次没有查询云端。判断任务是死单还是已完成，先 refresh 或 inspect；不要删除收据，删了就丢了原任务 ID，再 start 会重新计费。说转写准不准、错几处，只能拿用户给的台词原文逐字比，并写明拿什么比的；剧本不是台词原文，没有原文时只说听到了什么、说明没法逐字核对。需要先登录 Muse。档位和价钱：services 列出这个网关的档位（flash 极速版、standard-v1 标准 1.0、standard-v2 标准 2.0）和每小时标价，带 inputs 还会按本地时长估各档位的价钱，不上传、不计费；start 用 service 指定档位，不指定就按用途走。结果里的 cost 是这张收据按标价算的花费，要告诉用户。用户问价、想比较档位，或明确要某个档位时才用 services 和 service，平时不用先查。',
    parameters: {
      method: { type: 'string', required: true, enum: ['start', 'inspect', 'status', 'refresh', 'services'], description: 'services=只读，列出档位和标价，带 inputs 时按本地时长估价，不上传、不计费；start=提取音轨并提交；inspect=只回读原任务，绝不上传音轨，完成后发布本地结果；refresh=一次只读刷新多张收据，逐张返回云端状态；status=回读原收据，必要时按服务端恢复指示补传同 ID 音轨，可能计费。inspect_receipt 停止反复轮询，保留收据核对；限流按 retry_after_seconds 恢复。' },
      project: { type: 'string', description: '除 services 外必填：项目根目录，保存 transcript/jobs 收据及 transcript/raw 版本结果。services 带 inputs 时，相对路径以它为基准。' },
      input: { type: 'string', description: 'start 单个输入（与 inputs 二选一）：获授权的本地音频或视频文件路径；相对路径以 project 为基准。' },
      inputs: { type: 'array', items: { type: 'string' }, description: `services 的估价输入：本地音频或视频路径；start 多集输入（与 input 二选一，1–${config.maxBatchInputs} 个）：获授权的本地音频或视频路径，相对路径以 project 为基准。按顺序逐集提交，每集一张收据；已有同用途且源文件字节未变的收据沿用原收据，不重新计费；请求语种变化时停止并提示核对原收据；源文件字节变化按新输入提交；已完成或已失败的集需要重转时单独用 input。某集被拒或出错时停止，其余列入 not_started。` },
      wait_seconds: { type: 'number', description: '只读查询总等待（0–30 秒）；默认 0，仅查一轮。超时后沿原收据查询；status 经确认补传的时间另计。' },
      receipt: { type: 'string', description: 'inspect/status 必填：start 返回的 transcript/jobs 收据路径；相对路径以 project 为基准。' },
      receipts: { type: 'array', items: { type: 'string' }, description: `refresh 必填（1–${MAX_REFRESH_RECEIPTS} 张）：要一次刷新的收据路径，相对路径以 project 为基准；逐张实时查询，任何一张出错不影响其余。` },
      language: { type: 'string', enum: ['zh', 'auto'], description: 'start 识别语种；默认 zh。' },
      service: { type: 'string', enum: MUSE_ASR_SERVICES, description: 'start 档位：flash 极速版、standard-v1 标准 1.0、standard-v2 标准 2.0；不填就按用途走。网关没开这个档位会拒绝，不会偷偷换。同一个源文件换档位会重新转写、重新计费；inspect/status 沿用收据的档位。' },
      purpose: { type: 'string', enum: ['subtitles', 'screenplay'], description: 'start 用途：字幕校时用 subtitles（默认，极速）；音视频转小说或剧本用 screenplay（标准）。inspect/status 沿用收据用途，不可更改同一任务用途。' },
    },
    output: { schema: outputSchema, render: (_args, value): ContentBlock[] => {
      if ('services' in value) return [{ type: 'text', text: servicesSummary(value) }, { type: 'text', text: JSON.stringify(value) }]
      const results: readonly { status?: string; purpose?: string; error_code?: string }[] = 'items' in value ? value.items : [value]
      const releaseNotice = 'release_notice' in value && typeof value.release_notice === 'string' ? value.release_notice : undefined
      return [
        ...(releaseNotice === undefined ? [] : [{ type: 'text' as const, text: releaseNotice }]),
        ...(results.some(item => item.error_code === 'queue_full') ? [{ type: 'text' as const, text: 'Muse 转写队列已满，请稍后重试' }] : []),
        ...(results.some(item => item.status === 'silent' && item.purpose === 'screenplay') ? [{ type: 'text' as const, text: SILENT_SCREENPLAY_NOTE }] : []),
        ...('cost' in value ? [{ type: 'text' as const, text: costSentence(value.cost) }] : []),
        ...('refreshed' in value ? [{ type: 'text' as const, text: refreshSummary(value) }]
          : 'items' in value ? [{ type: 'text' as const, text: batchProgress(value) }] : []),
        ...(results.some(item => item.error_code === 'upload-timeout' || item.error_code === 'query-timeout')
          ? [{ type: 'text' as const, text: '本次未能确认转写状态。请用原收据查询，已受理的任务仍可继续处理。' }] : []),
        { type: 'text', text: JSON.stringify(value) },
      ]
    } },
    execute: async (args, exec) => {
      const workspace = exec.agent?.session.header.cwd
      if (args.method === 'services') {
        if (args.inputs !== undefined && args.project === undefined) throw new ToolArgsError(['services with inputs requires project'])
        const quote = await quoteAudioTranscriptions(args.project === undefined ? '' : projectRoot(args.project, workspace), args.inputs ?? [], account, config, exec.signal)
          .catch((error: unknown) => {
            if (error instanceof MuseAsrError && error.code === 'server-not-configured') throw new Error(NO_SERVICES_ROUTE)
            throw error
          })
        return servicesResult(quote)
      }
      if (args.project === undefined) throw new ToolArgsError([`${args.method} requires project`])
      const project = projectRoot(args.project, workspace)
      const pacing = { retryBudgetMs: config.uploadRetryBudgetMs }
      if (args.method === 'start') {
        if (args.input !== undefined && args.inputs !== undefined) throw new ToolArgsError(['start accepts input or inputs, not both'])
        if (args.inputs !== undefined && (args.inputs.length === 0 || args.inputs.length > config.maxBatchInputs)) throw new ToolArgsError([`inputs must list 1 to ${config.maxBatchInputs} files`])
        if (args.inputs === undefined && !args.input) throw new ToolArgsError(['start requires input or inputs'])
        if (args.service !== undefined) await assertServiceOffered(account, args.service, exec.signal)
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
              exec.signal, pacing, release, args.service), ...notice }
          }
          return { ...await startAudioTranscription(project, single, args.language ?? 'zh', account, config, undefined, args.purpose,
            exec.signal, pacing, release, args.service), ...notice }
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
