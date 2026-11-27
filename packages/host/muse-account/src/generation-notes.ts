/** Short Chinese lines that tell the agent which model really made a result, why the gateway changed channels, and the cost. */
import type { MuseGenerationJob, MuseGenerationModels } from './generation-types.ts'

/** The gateway's channel-failure kinds, as the agent reads them. Unknown kinds read as a channel error. */
const REASONS: Readonly<Record<string, string>> = {
  upstream_quota: '余额不足', supplier_refused: '渠道拒绝', rate_limited: '请求太多', server_error: '渠道报错',
  unsent: '连不上渠道', timeout: '超时', network: '超时', not_configured: '没有配置钥匙',
}

const reason = (kind: string | undefined): string => (kind === undefined ? undefined : REASONS[kind]) ?? '渠道报错'

/**
 * The line saying the gateway changed channels for this job, or nothing when it did not.
 * @param job - A job read from the gateway.
 * @returns For example 「实际用 gpt-image-2.5（原 gpt-image-2.6 余额不足，harness 自动更换）」.
 */
export function switchNote(job: Pick<MuseGenerationJob, 'model' | 'attempts'>): string | undefined {
  const attempts = job.attempts ?? []
  if (attempts.length === 0 || job.model === undefined || job.model === null) return undefined
  const before = attempts.map(attempt => `${attempt.model} ${reason(attempt.error_kind)}`).join('、')
  const doubled = attempts.some(attempt => attempt.possible_double_charge === true)
  return `实际用 ${job.model}（原 ${before}，harness 自动更换${doubled ? '，可能重复扣费' : ''}）`
}

/**
 * The cost of this job in one line, or nothing when the gateway gave no cost.
 * @param job - A job read from the gateway.
 * @returns For example 「本次花费 ¥0.40（按张）」; an estimate or an unpriced job says so.
 */
export function costNote(job: Pick<MuseGenerationJob, 'cost'>): string | undefined {
  const { cost } = job
  if (cost === undefined) return undefined
  const basis = cost.basis === undefined || cost.basis === '' ? '' : `（${cost.basis}）`
  const amount = cost.yuan ?? (cost.fen === null ? null : (cost.fen / 100).toFixed(2))
  if (cost.state === 'unpriced' || amount === null) return `本次花费未定价${basis}`
  return cost.state === 'exact' ? `本次花费 ¥${amount}${basis}` : `本次预计 ¥${amount}，还没结算${basis}`
}

/**
 * Every note for one job: the channel change, what it means for the next images of the same set, and the cost.
 * @param job - A job read from the gateway.
 * @param imageModel - The image model sent when a call names none.
 * @returns The notes in reading order; empty when there is nothing to say.
 */
export function jobNotes(job: Pick<MuseGenerationJob, 'kind' | 'model' | 'attempts' | 'cost'>, imageModel: string): string[] {
  const switched = switchNote(job)
  const follow = switched !== undefined && job.kind === 'image'
    ? `之后不点名模型的出图（用 ${imageModel}）会先从 ${String(job.model)} 开始，同一组图可能出自不同模型；`
      + '要固定一个模型可以在 model 里点名，generation_job models 列出各模型现在的状态和价格'
    : undefined
  return [switched, follow, costNote(job)].filter((note): note is string => note !== undefined)
}

/**
 * The image channel order and the models that failed recently, in short lines.
 * @param models - The gateway's model lists.
 * @returns The notes; empty when the gateway gave no logical image model and no failing model.
 */
export function modelNotes(models: MuseGenerationModels): string[] {
  const notes: string[] = []
  const { logical } = models.image
  if (logical !== undefined) {
    const current = logical.current ?? logical.chain[0]
    const start = current === undefined ? '' : `，现在从 ${current} 开始`
    const order = logical.chain.length === 0 ? '' : `，顺序 ${logical.chain.join(' → ')}`
    notes.push(`出图默认 ${logical.id}${start}${order}`)
  }
  for (const model of [...models.image.models, ...models.video.models]) {
    if (model.status === 'failing') notes.push(`${model.id} 最近出错（${reason(model.last_error_kind)}）`)
  }
  return notes
}
