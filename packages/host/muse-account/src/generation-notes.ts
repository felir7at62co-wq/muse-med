/** Short Chinese lines that tell the agent which model really made a result, why the gateway changed channels, and the cost. */
import type { MuseGenerationJob, MuseGenerationModels, MuseGenerationQuota } from './generation-types.ts'
import { defaultImageModel, imageFamilyModels } from './image-family.ts'

/** The gateway's channel-failure kinds, as the agent reads them. Unknown kinds read as a channel error. */
const REASONS: Readonly<Record<string, string>> = {
  upstream_quota: '余额不足', supplier_refused: '渠道拒绝', rate_limited: '请求太多', server_error: '渠道报错',
  unsent: '连不上渠道', timeout: '超时', network: '网络中断', not_configured: '没有配置钥匙',
}

/**
 * A channel-failure kind in the agent's words.
 * @param kind - The gateway's failure kind.
 * @returns For example 「余额不足」; an unknown or missing kind reads 「渠道报错」.
 */
export const reason = (kind: string | undefined): string => (kind === undefined ? undefined : REASONS[kind]) ?? '渠道报错'

/**
 * The line saying which channels the gateway tried for this job, or nothing when it tried only one. The gateway keeps the
 * last channel it tried as the job's model, so a job that did not finish names that channel as the one it was on, not as
 * the one that made a result.
 * @param job - A job read from the gateway.
 * @returns For a done job 「实际用 gpt-image-2.5（原 gpt-image-2.6 余额不足，harness 自动更换）」; for a failed one
 * 「没有出图：试过 gpt-image-2.6 余额不足、gpt-image-2.5 渠道报错，都没有出结果」.
 */
export function switchNote(job: Pick<MuseGenerationJob, 'kind' | 'state' | 'model' | 'attempts'>): string | undefined {
  const attempts = job.attempts ?? []
  if (attempts.length === 0) return undefined
  const before = attempts.map(attempt => `${attempt.model} ${reason(attempt.error_kind)}`).join('、')
  const doubled = attempts.filter(attempt => attempt.possible_double_charge === true).length
  const model = job.model ?? undefined
  if (job.state === 'done' && model !== undefined) {
    return `实际用 ${model}（原 ${before}，harness 自动更换${doubled === 0 ? '' : '，可能重复扣费'}）`
  }
  if ((job.state === 'queued' || job.state === 'running') && model !== undefined) return `正在用 ${model}（原 ${before}，harness 自动更换）`
  const charged = doubled === 0 ? '' : `；其中 ${doubled} 次超时的尝试可能已扣费`
  const moved = model !== undefined && model !== attempts.at(-1)?.model ? model : undefined
  if (job.state === 'uncertain') return `结果不确定：先试过 ${before}${moved === undefined ? '' : `，harness 自动换到 ${moved}`}${charged}`
  const after = moved === undefined ? '，都没有出结果' : `，harness 自动换到 ${moved} 后也没有出结果`
  return `没有出${job.kind === 'image' ? '图' : '结果'}：试过 ${before}${after}${charged}`
}

const yuanText = (fen: number): string => (fen / 100).toFixed(2)

/**
 * The cost of this job in one line, or nothing when the gateway gave no cost.
 * @param job - A job read from the gateway.
 * @param quoted - The quote this job was submitted with, when the caller knows it.
 * @returns For example 「本次花费 ¥0.60（按张），比报价 ¥0.40 多 ¥0.20」; an estimate on a queued, running or uncertain job says
 * 冻结中, an estimate on a finished job says 按估算结算, an unpriced cost 未定价.
 */
export function costNote(job: Pick<MuseGenerationJob, 'cost' | 'state'>, quoted?: number | null): string | undefined {
  const { cost } = job
  if (cost === undefined) return undefined
  const basis = cost.basis === undefined || cost.basis === '' ? '' : `（${cost.basis}）`
  const amount = cost.yuan ?? (cost.fen === null ? null : yuanText(cost.fen))
  if (cost.state === 'unpriced' || amount === null) return `本次花费未定价${basis}`
  // The gateway holds an estimate while a job is open; one left on a finished job is the amount it settled.
  const open = job.state === 'queued' || job.state === 'running' || job.state === 'uncertain'
  if (cost.state === 'estimated' && open) return `本次冻结中 ¥${amount}，还没结算${basis}`
  const versus = quoted === undefined || quoted === null || cost.fen === null || cost.fen === quoted ? ''
    : `，比报价 ¥${yuanText(quoted)} ${cost.fen > quoted ? '多' : '少'} ¥${yuanText(Math.abs(cost.fen - quoted))}`
  return `${cost.state === 'exact' ? '本次花费' : '本次按估算结算'} ¥${amount}${basis}${versus}`
}

/**
 * Who decides on another image model and what the person hears: the agent decides, asks first when the model costs more, and
 * says in its reply which model it used and what it cost.
 */
export const OTHER_IMAGE_MODEL = '换不换别的模型由你判断：比原来的贵就先问对方，对方同意再换；换了就在回复里说清这次用的是哪个模型、多少钱'

/**
 * What to do after an image model's channel was unavailable: nothing switched by itself, and another model is the agent's call.
 * An older gateway names its logical model in `hint`, which changes channels without asking, so that model is ruled out.
 * @param error - The job's error.
 * @param family - The image model family a call without a named model uses.
 * @returns The note.
 */
function unavailableNote(error: NonNullable<MuseGenerationJob['error']>, family: string): string {
  return `这个模型的渠道暂时不可用，没有自动换模型。对方点名要这个模型的话，换之前先问。不点名模型再出会用第一个能用的 ${family} 模型，`
    + `卡片上写明模型和价钱；也可以在 model 里点名 generation_job models 列出的别的模型。${OTHER_IMAGE_MODEL}`
    + (error.hint === undefined ? '' : `；不要改用 ${error.hint}，它会不问就换渠道`)
}

/** UTC with milliseconds when present. A second observation on the same day can share the first date. */
function recordingTime(at: number, phaseTime?: string): string {
  const iso = new Date(at).toISOString().replace('.000Z', 'Z').replace('T', ' ')
  const start = iso.indexOf(' ') + 1
  return phaseTime?.startsWith(iso.slice(0, start)) ? iso.slice(start) : iso
}

function observationNote(job: Pick<MuseGenerationJob, 'kind' | 'state' | 'submission' | 'progress' | 'provider_observation'>): string | undefined {
  if (job.kind !== 'video') {
    if (job.state !== 'running') {
      return job.provider_observation === undefined ? undefined
        : '服务方阶段和进度仅为历史记录，当前状态以原单 state 为准'
    }
    if (job.submission === 'submitting') return '提交中，等待服务方回执。服务方阶段和进度未知'
    if (job.provider_observation !== undefined) {
      return '服务方阶段和进度是最近记录，不保证实时。progress 为 0 到 1 的比例，phase_recorded_at 和 progress_recorded_at 分别是阶段和进度的本机记录毫秒。缺失值、上游时间、排位和剩余时间未知'
    }
    return job.submission === 'tracking' ? '已取号，服务方阶段、进度和记录时间未知' : undefined
  }
  const observation = job.provider_observation
  const unknown = '服务方阶段未核实 · 进度未核实'
  const history = '服务方阶段和进度仅为历史记录'
  const recorded = observation !== undefined || job.progress !== undefined
  if (job.state === 'queued') return `本机待发 · ${recorded ? history : unknown}`
  if (job.state !== 'running') {
    const state = { done: '已完成', failed: '已失败', canceled: '已取消', uncertain: '受理未确认' }[job.state]
    return recorded ? `原单${state} · ${history}` : undefined
  }
  if (job.submission === 'submitting') return `原单提交中，等待服务方回执 · ${recorded ? history : unknown}`

  const phaseTime = observation === undefined ? undefined : recordingTime(observation.phase_recorded_at)
  const phase = observation === undefined
    ? `${job.submission === 'tracking' ? '已取号 · ' : ''}服务方阶段未核实`
    : `服务方${observation.phase === 'queued' ? '排队' : '运行'}（最近记录，非实时） · 阶段记录 ${phaseTime}`
  const at = observation?.progress_recorded_at
  const inPhase = observation?.phase === 'running' && at !== undefined && at >= observation.phase_recorded_at
  const progress = job.progress === undefined ? '进度未核实'
    : `${inPhase ? '进度' : '上次进度'} ${Math.round(job.progress * 1000) / 10}%（${at === undefined ? '时间未知' : recordingTime(at, phaseTime)}）`
  return `原单处理中 · ${phase} · ${progress}`
}

/**
 * Every note for one job: the channels tried, what a channel change means for the next images of the same set, what to do
 * after an image model's channel was unavailable, what repeating a failed request does, recorded provider facts and cost.
 * @param job - A job read from the gateway.
 * @param family - The image model family a call without a named model uses.
 * @param quoted - The quote this job was submitted with, when the caller knows it.
 * @returns The notes in reading order; empty when there is nothing to say.
 */
export function jobNotes(job: Pick<MuseGenerationJob, 'kind' | 'state' | 'model' | 'attempts' | 'cost' | 'error' | 'submission' | 'progress' | 'provider_observation'>, family: string,
  quoted?: number | null): string[] {
  const switched = switchNote(job)
  const follow = switched !== undefined && job.kind === 'image' && job.state === 'done'
    ? `同一组图可能出自不同模型；之后不点名模型的出图会用第一个可用的 ${family} 模型，`
      + '要固定一个模型可以在 model 里点名，generation_job models 列出各模型现在的状态和价格'
    : undefined
  const unavailable = job.kind === 'image' && job.error?.kind === 'upstream_unavailable' ? unavailableNote(job.error, family) : undefined
  // The gateway answers a repeated request_id with the original record whatever its state, so a failed job is never redone under it.
  const again = job.state === 'failed' || job.state === 'canceled'
    ? '同一个 request_id 原样再发只会读回这条记录，不会重出；要重出，换一个新的 request_id'
    : undefined
  return [switched, follow, unavailable, again, observationNote(job), costNote(job, quoted)]
    .filter((note): note is string => note !== undefined)
}

/**
 * Which model an image call without a named model uses now and the family's order, the models the gateway lists but does
 * not run with their reason, and the models that failed recently, in short lines.
 * @param models - The gateway's model lists.
 * @param family - The image model family a call without a named model uses.
 * @returns The notes, starting with the default image model.
 */
export function modelNotes(models: MuseGenerationModels, family: string): string[] {
  const members = imageFamilyModels(models.image, family)
  const chosen = defaultImageModel(models.image, family, {})
  const now = chosen === undefined ? `现在没有能用的 ${family} 模型` : `现在是 ${chosen.id}`
  const order = members.length === 0 ? '' : `，顺序 ${members.map(model => model.id).join(' → ')}`
  const notes = [`不点名模型的出图用 ${family} 里第一个能用的模型，${now}${order}，它出错时不会自动换；${OTHER_IMAGE_MODEL}`]
  for (const model of [...models.image.models, ...models.video.models]) {
    if (model.unavailable !== undefined) notes.push(`${model.id} 暂不可用：${model.unavailable.reason}`)
    else if (model.status === 'failing') notes.push(`${model.id} 最近出错（${reason(model.last_error_kind)}）`)
  }
  return notes
}

/**
 * This month's generation quota in one line, or nothing when there is no quota information: no quota set, or quotas not
 * enforced yet. Amounts are approximate, because the console counts spending a minute or two behind the gateway.
 * @param quota - The quota the gateway reported.
 * @returns For example 「本月生成额度还剩约 ¥120.00（共 ¥500.00，已用约 ¥380.00，最近一两分钟的花费可能还没算进去）」.
 */
export function quotaNote(quota: MuseGenerationQuota): string | undefined {
  const blocked = quota.blocked ? `现在已停用${quota.reason === undefined ? '' : `：${quota.reason}`}` : undefined
  if (quota.limit_fen === null || quota.enforced !== true) return blocked
  const unpriced = quota.unpriced === null || quota.unpriced === 0 ? '' : `；另有 ${quota.unpriced} 次未定价`
  const stale = quota.stale ? '；额度名单已过期，现在不按额度拦' : ''
  return `本月生成额度还剩约 ¥${yuanText(quota.left_fen ?? 0)}（共 ¥${yuanText(quota.limit_fen)}，已用约 ¥${yuanText(quota.used_fen ?? 0)}，`
    + `最近一两分钟的花费可能还没算进去）${unpriced}${stale}${blocked === undefined ? '' : `；${blocked}`}`
}
