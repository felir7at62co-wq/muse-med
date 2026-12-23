import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { centsOf, JubianError } from '@deepseek-ai/dsh-jubian'
import { responseRecords, type NativeVideoPreview } from '@deepseek-ai/dsh-jubian-api'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { z } from 'zod'
import { priceSubject } from './board-context.ts'
import type { FrozenBatchItem } from './native.ts'

const positive = z.number().int().positive()
const estimate = z.object({
  unit: z.string(), price: z.number().positive(), base: z.number().positive().nullable(), cents: positive, currency: z.literal('CNY'),
  modelId: z.string(), platformId: z.string(), standardId: positive, videoStandardId: positive,
  resolution: z.string(), ratio: z.string(), seconds: positive, episode: positive.nullable(),
})
const card = z.object({ scriptId: positive, storyboardId: positive, idempotencyKey: z.string().min(1), video_estimate: estimate })
/** Schema for binding a video price estimate to its model, duration and episode. */
export const videoQuote = z.object({
  turn: z.number(), pending: z.array(z.string()).max(100), cards: z.array(card).max(100), total: positive.optional(),
  completed: z.literal(true).optional(),
}).nullable()
type Quote = z.infer<typeof videoQuote>
type Estimate = z.infer<typeof estimate>
/** Verification callback comparing a current quote with the original scoped estimate. */
export type CheckVideoQuote = (key: string, current: Estimate | undefined) => void

const productFields = new Set(['id', 'standardId', 'modelId', 'modelName', 'platformId', 'seriesId', 'seriesName',
  'unitPrice', 'unit', 'genTypes', 'genNum', 'videoStandards'])
const standardFields = new Set(['id', 'modelId', 'resolution', 'ratio', 'quality', 'height', 'width', 'frames',
  'genNum', 'unit', 'price'])

/**
 * Compute one stable price estimate from the frozen preview and matching catalogue row.
 * @param preview - Frozen video preview carrying the selected input and model.
 * @param catalogue - Provider pricing response for that model.
 * @param episode - Bound episode number, if known.
 * @returns A price estimate when the preview and catalogue can be matched unambiguously.
 */
export function videoEstimate(preview: NativeVideoPreview, catalogue: unknown, episode: number | null): Estimate | undefined {
  const config = JSON.parse(String(preview.payload.modelConfig)) as Record<string, unknown>
  if (config.genNum !== 1 || !Array.isArray(config.backupModelList) || config.backupModelList.length
    || typeof config.duration !== 'number' || !Number.isSafeInteger(config.duration)) return
  const [row, other] = responseRecords(catalogue).filter(item => item.modelId === config.modelId
    && item.platformId === config.platformId && (item.id ?? item.standardId) === config.standardId)
  if (!row || other || !Array.isArray(row.videoStandards) || typeof row.unit !== 'string'
    || row.standardId != null && row.standardId !== config.standardId || Object.keys(row).some(field => !productFields.has(field))) return
  const [spec, duplicate] = (row.videoStandards as Record<string, unknown>[]).filter(item => item.id === config.videoStandardId)
  if (!spec || duplicate || spec.modelId !== config.modelId || spec.ratio !== config.ratio || spec.resolution !== config.resolution
    || spec.unit != null && spec.unit !== row.unit || spec.quality != null && spec.quality !== config.quality
    || Object.keys(spec).some(field => !standardFields.has(field))) return
  const unit = row.unit.normalize('NFKC').replace(/\s+/gu, '')
  const rate = /^元\/(分钟|秒|条)(?:\(1系数\))?$/u.exec(unit)
  const price = spec.price
  if (!rate || typeof price !== 'number' || !(price > 0) || !/^\d+(?:\.\d+)?$/u.test(String(price))
    || row.unitPrice != null && row.unitPrice !== price && !unit.endsWith('(1系数)')) return
  const decimal = String(price)
  const scale = 10n ** BigInt(decimal.split('.')[1]?.length ?? 0) * (rate[1] === '分钟' ? 60n : 1n)
  const charge = BigInt(decimal.replace('.', '')) * 100n * BigInt(rate[1] === '条' ? 1 : config.duration)
  const cents = Number((charge + scale - 1n) / scale)
  return estimate.safeParse({ ...config, unit, price, base: row.unitPrice ?? null, cents,
    currency: 'CNY', seconds: config.duration, episode }).data
}

function observation(root: string, key: string) {
  return join(root, 'video-catalogue-estimates', key)
}

const observed = z.object({ lowest: positive, latest: positive })

async function previousEstimate(file: string) {
  try {
    const record = observed.parse(JSON.parse(await readFile(file, 'utf8')))
    if (record.lowest <= record.latest) return record
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return
  }
  throw new JubianError('INVALID_ARGUMENT', '无法核实原卡目录估价记录。保留原键，只读核对原单。')
}

/**
 * Record the observed quote under the original order key with the quotation file lock held.
 * @param root - Root containing the quote evidence.
 * @param key - Original order key that identifies the preview.
 * @param current - Verified estimate available for that key.
 */
export async function noteVideoEstimate(root: string, key: string, current: Estimate): Promise<void> {
  const file = observation(root, key)
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  await withFileLock(file, async () => {
    const prior = await previousEstimate(file)
    if (prior?.latest === current.cents) return
    const lowest = Math.min(prior?.lowest ?? current.cents, current.cents)
    await writeFileAtomic(file, JSON.stringify({ lowest, latest: current.cents }), { mode: 0o600 })
  })
}

/**
 * Report a live quote change that prevents reusing the original estimate.
 * @param root - Root containing the original quote evidence.
 * @param key - Original order key used to load the recorded estimate.
 * @param amount - Previously offered amount, if available.
 * @param source - Current preview estimate, or a reader invoked only after finding prior evidence.
 * @returns The updated evidence and reason when the original estimate cannot be reused.
 */
export async function increasedVideoEstimate(root: string, key: string, amount: string | undefined,
  source: Estimate | undefined | (() => Estimate | undefined | Promise<Estimate | null | undefined>),
): Promise<{ video_estimate: Estimate | null; reason: string } | undefined> {
  const offered = centsOf(amount)
  if (offered === null) return
  if (typeof source !== 'function' && source && offered >= source.cents) return
  const prior = await previousEstimate(observation(root, key))
  if (!prior) return
  const current = await (typeof source === 'function' ? source() : source)
  if (current === null) return
  if (current && current.cents !== prior.latest) await noteVideoEstimate(root, key, current)
  const price = current?.cents ?? prior.latest
  if (price <= prior.lowest || price <= offered) return
  const detail = current ? `原卡目录估算已升至 ${(current.cents / 100).toFixed(2)} 元，不是实扣。`
    : '此前原卡目录估算已经上调，当前价格无法核实，不能沿用较低估价。'
  return { video_estimate: current ?? null, reason: detail + '本次未发。请先按原键查单，由 Agent 按当前目录和时长更新逐卡估价和依据，'
    + '保留原范围、原预览、原键及限额，用 check_video_scope 免费重核。不拆单、不加额。' }
}

function shownTotal(text: string, cards: NonNullable<Quote>['cards']): number | undefined {
  const first = cards[0]?.video_estimate
  if (!first || text.length > 4096 || /\d\s+\d|~~|[\u202a-\u202e\u2066-\u2069]/u.test(text)) return
  const total = cards.reduce((sum, item) => sum + item.video_estimate.cents, 0)
  if (!Number.isSafeInteger(total)) return
  let rest = text.normalize('NFKC').replace(/\|\s*:?-{3,}:?\s*(?=\|)/gu, '|').replace(/\s+|\*{2}|__|\x60/gu, '')
  const same = cards.every(item => JSON.stringify(item.video_estimate) === JSON.stringify(first))
  const seconds = cards.reduce((sum, item) => sum + item.video_estimate.seconds, 0)
  if (same) {
    rest = rest.replace(/(?<![\d.])(\d+(?:\.\d+)?)元\/(分钟|秒)(?:\(1系数\))?[×*](\d+)秒(?:\/(\d+))?/u,
      (raw, price, unit: string, seconds, scale) => Number(price) === first.price && first.unit.replace('(1系数)', '') === '元/' + unit
        && Number(seconds) === first.seconds && (unit === '分钟' ? scale === '60' : !scale) ? ' ' : raw)
  }
  const money = /(?:¥|CNY|RMB|人民币)(\d+(?:\.\d+)?)(?:元)?|(\d+(?:\.\d+)?)(?:元|CNY|RMB|人民币)/iu.exec(rest)
  if (!money || /[.\d]$/u.test(rest.slice(0, money.index))) return
  const amount = String(money[1] ?? money[2])
  if (!/^\d+(?:\.\d{1,2}0*)?$/u.test(amount) || Number(amount) !== total / 100) return
  rest = rest.replace(money[0], ' ')
  if (same) {
    rest = rest.replace(first.modelId, '').replace(first.platformId, '').replace(first.resolution, '')
      .replace(first.ratio, '').replace(`标准${first.videoStandardId}`, '')
    if (first.episode) rest = rest.replace(/(?:第?(\d+)集|EP(\d+))/iu, (raw, number, label) =>
      Number(number ?? label) === first.episode ? '' : raw)
  }
  rest = rest.replace(/(\d+)(?:张|包|条)/u, (raw, count) => Number(count) === cards.length ? '' : raw)
    .replace(/(\d+)秒/u, (raw, duration) => Number(duration) === seconds ? '' : raw)
  const subject = rest.replace(/[\s:;,.。!、()【】|#~💰]/gu, '')
    .replace(/[本这该][轮批次集]|全量|清单|分镜|视频|生成|时长|模型|规格|离线|目录|按|的/gu, '')
    .replace(/暂?未提交|非结算|仅报价/gu, '')
    .replace(new RegExp(priceSubject.source, 'gu'), '')
    .replace(/(?:[一总合共]?[共计]|[总估]价|[预估][计估算]|花费|金额|大?约|为)/gu, '')
  if (!subject) return total
}

/**
 * Fold one session event into the quote evidence for the current request.
 * @param previous - Quote state before applying the event.
 * @param event - Ordered session event to process.
 * @param parse - Parses a recorded tool response without trusting its contents.
 * @returns The updated quote state, with incomplete or invalidated evidence kept conservative.
 */
export function quoteEvent(previous: Quote | undefined, event: SessionEvent, parse: (text: string) => unknown): Quote | undefined {
  if (previous === null) return null
  if (event.type === 'turn/end' && previous && previous.turn === event.data.turn) {
    return event.data.reason.kind === 'completed' && previous.total ? { ...previous, completed: true } : null
  }
  if (event.type === 'tool/call' && event.data.name === 'jubian_storyboard') {
    const request = parse(event.data.arguments)
    if (!request || typeof request !== 'object' || !('method' in request) || request.method !== 'prepare_video') return previous
    const pending = previous?.pending ?? [], cards = previous?.cards ?? []
    const call = JSON.stringify([event.data.turn, event.data.step, event.data.callId])
    if (previous && (previous.total || previous.turn !== event.data.turn)
      || pending.includes(call) || pending.length + cards.length >= 100) return null
    return { turn: event.data.turn, pending: [...pending, call], cards }
  }
  if (event.type === 'tool/result' && previous?.pending.length) {
    const { toolCallId, content, isError } = event.data.message
    const call = JSON.stringify([event.data.turn, event.data.step, toolCallId])
    if (!previous.pending.includes(call)) return previous
    const [part, extra] = content
    if (isError !== false || extra || part?.type !== 'text') return null
    const result = card.safeParse(parse(part.text)).data
    if (!result || previous.cards.some(item => item.scriptId !== result.scriptId)) return null
    const same = previous.cards.find(item => item.storyboardId === result.storyboardId)
    if (same && JSON.stringify(same) !== JSON.stringify(result)) return null
    return { turn: previous.turn, pending: previous.pending.filter(id => id !== call),
      cards: same ? previous.cards : [...previous.cards, result] }
  }
  if (event.type !== 'assistant/message') return previous
  const blocks = event.data.message.content
  const text = blocks.filter(part => part.type === 'text').map(part => part.text).join('\n')
  if (!/[¥￥元]|CNY|RMB|人民币/iu.test(text)) return previous?.total && !previous.completed && text.trim() ? null : previous
  if (event.data.interrupted || previous?.turn !== event.data.turn || previous.pending.length || previous.total
    || blocks.some(part => part.type === 'tool-call')) return null
  const total = shownTotal(text, previous.cards)
  return total ? { ...previous, total } : null
}

/** Reports that the current video order cannot use the original quote. */
export class VideoQuoteMismatch extends JubianError {}

function mismatch(): never {
  throw new VideoQuoteMismatch('INVALID_ARGUMENT', '无法核实原报价与本次整组原卡、规格和金额一致。仅保留预览，核对原单和原报价，不能拆单或按改价提交。')
}

/**
 * Build a quote verifier for the exact previews and cards covered by the original request.
 * @param quote - Recorded quote including the original task and per-card estimates.
 * @param ids - Storyboard identifiers expected for this scope.
 * @param selected - Frozen previews proposed for submission.
 * @returns The callback that checks live estimates against the recorded quote.
 */
export function checkedQuote(quote: Quote, ids: number[] | undefined, selected: FrozenBatchItem[]): CheckVideoQuote {
  if (!quote?.completed || !quote.total || quote.pending.length || selected.length !== ids?.length
    || quote.cards.length !== selected.length) mismatch()
  const expected = new Map(quote.cards.map(item => [item.idempotencyKey, item]))
  let total = 0
  for (const item of selected) {
    const saved = expected.get(item.idempotency_key)
    if (!saved || saved.scriptId !== item.preview.scriptId || saved.storyboardId !== item.preview.storyboardId
      || !ids.includes(saved.storyboardId) || Number(item.estimated_cost_cny) !== saved.video_estimate.cents / 100) mismatch()
    total += saved.video_estimate.cents
  }
  if (total !== quote.total) mismatch()
  return (key, current) => {
    if (!current || JSON.stringify(expected.get(key)?.video_estimate) !== JSON.stringify(current)) mismatch()
  }
}
