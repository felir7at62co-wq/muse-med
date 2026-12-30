/**
 * Video estimates from the selected 剧变 specification in direct mode, or the company gateway's per-second prices
 * and measured quality in gateway mode. The task's real_cost settles the charge.
 */
import type { Context } from '@deepseek-ai/cordis'
import { seedanceVideoVersion } from '@deepseek-ai/dsh-jubian-api'
import type { MuseVideoModelView } from '@deepseek-ai/dsh-muse-account'

/** What a row or an estimate says when it has no usable price. */
export const NO_PRICE = '没有价钱'

/** Where the prices come from and what they do not settle. */
const PRICE_SOURCE = '公司网关按剧变价目算的每秒价钱；剧变实际扣费以任务行 real_cost 为准'

/** Said once on the catalogue when the gateway's list could not be read. */
const UNREAD = '没读到公司网关的视频模型目录（没登录 Muse，或网关这会儿不通），这次没有效果说明、实测数和每秒价钱。'

/** Match one live model or specification row. Duplicate identities cannot establish a unit price. */
function exactRow(rows: unknown, id: unknown): Record<string, unknown> | undefined {
  if (!Array.isArray(rows) || !Number.isSafeInteger(id)) return undefined
  const matches = rows.filter((row: unknown): row is Record<string, unknown> => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return false
    const entry = row as Record<string, unknown>
    return String(entry.id ?? entry.standardId) === String(id)
  })
  return matches.length === 1 ? matches[0] : undefined
}

/**
 * Round the live decimal rate times a rational quantity up to whole fen.
 * @param price - Positive unit price in yuan.
 * @param count - Usage numerator.
 * @param divisor - Usage denominator.
 * @returns Rounded amount, or undefined for invalid input.
 */
export function estimatedYuan(price: number, count: number, divisor: number): string | undefined {
  const parts = /^(\d+)(?:\.(\d+))?$/u.exec(String(price))
  if (!parts?.[1] || !Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(divisor) || divisor < 1) return undefined
  const fraction = parts[2] ?? ''
  const numerator = BigInt(parts[1] + fraction) * BigInt(count) * 100n
  const denominator = 10n ** BigInt(fraction.length) * BigInt(divisor)
  const fen = (numerator + denominator - 1n) / denominator
  if (fen <= 0n || fen > BigInt(Number.MAX_SAFE_INTEGER)) return undefined
  return `${fen / 100n}.${String(fen % 100n).padStart(2, '0')}`
}

/**
 * Estimate one fixed-specification video from the live catalogue read for this preview.
 * @param models - The current 剧变 video catalogue, with prices per model and dimensions per specification.
 * @param config - Validated model selectors from the prepared card.
 * @returns A local estimate with its rate and usage assumptions, or a reason when no amount is supported.
 */
export function directVideoEstimate(models: unknown, config: Record<string, unknown>): Record<string, unknown> {
  const missing = (reason: string) => ({ yuan: NO_PRICE, reason })
  const { modelId, platformId, standardId, videoStandardId, resolution, ratio, duration: seconds } = config
  const row = exactRow(models, standardId)
  const spec = exactRow(row?.videoStandards, videoStandardId)
  if (!row || !spec || typeof modelId !== 'string' || row.modelId !== modelId || row.platformId !== platformId
    || (spec.modelId !== undefined && spec.modelId !== modelId) || typeof resolution !== 'string' || spec.resolution !== resolution
    || typeof ratio !== 'string' || spec.ratio !== ratio || ratio === 'adaptive' || config.genNum !== 1
    || typeof seconds !== 'number' || !Number.isSafeInteger(seconds) || seconds <= 0) {
    return missing('剧变目录未能唯一匹配本次模型、画幅、清晰度和时长。')
  }
  if (config.backupModelList != null && (!Array.isArray(config.backupModelList) || config.backupModelList.length > 0)) return missing('存在备用模型，无法确定计价。')
  const price = row.unitPrice
  const unit = typeof row.unit === 'string' ? row.unit.trim() : ''
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return missing('剧变目录缺少可用单价。')
  let quantity: number, divisor: number, usage: string
  if (unit === '元/条' || unit === '元/秒') {
    quantity = unit === '元/秒' ? seconds : 1
    divisor = 1
    usage = unit === '元/秒' ? `${seconds} 秒` : '1 条'
  } else if (unit === '元/百万tokens' && seedanceVideoVersion(modelId) !== null) {
    const { width, height, frames } = spec
    if (typeof width !== 'number' || !Number.isSafeInteger(width) || width <= 0
      || typeof height !== 'number' || !Number.isSafeInteger(height) || height <= 0 || frames !== 24) {
      return missing('剧变目录缺少可核对的 Seedance 尺寸或帧率。')
    }
    // Seedance counts the initial frame once. The catalogue dimensions can differ from the final output.
    quantity = Math.ceil(width * height * (seconds * frames + 1) / 1024)
    divisor = 1_000_000
    usage = `按目录尺寸 ${width}×${height}、${frames} 帧/秒和 ${seconds} 秒估算 ${quantity} tokens`
  } else return missing('剧变目录的计价单位不支持本次视频估算。')
  const yuan = estimatedYuan(price, quantity, divisor)
  if (yuan === undefined) return missing('未能按剧变目录核算本次用量。')
  return { yuan, model: modelId, resolution, seconds, standard_id: standardId, video_standard_id: videoStandardId,
    basis: `剧变目录 ${price} ${unit}，${usage}，按分向上取整。仅为估算，实际扣费以任务行 real_cost 为准。` }
}

/**
 * The gateway's video models, read through the Muse account.
 * @param ctx - Tool scope; `museAccount` is read when present.
 * @returns The models; `null` when the account could not read them; `undefined` on a Host without a Muse account.
 */
async function gatewayModels(ctx: Context): Promise<readonly MuseVideoModelView[] | null | undefined> {
  const account = ctx.get('museAccount')
  if (account === undefined) return undefined
  try { return await account.videoModels() }
  catch (_error) { return null } // Signed out or the gateway unreachable: the reader says the facts are missing.
}

/**
 * The gateway's price per second of one model at one resolution. The gateway's `basis` names each resolution it priced as
 * 「480p 每秒约 ¥0.30」; `yuan_per_unit` is its default resolution's.
 * @param model - The gateway's model.
 * @param resolution - The card's resolution; absent, the default resolution's price.
 * @returns Yuan per second, or undefined when the gateway gives none for it.
 */
function perSecond(model: MuseVideoModelView, resolution: string | undefined): number | undefined {
  if (model.price?.unit !== undefined && model.price.unit !== 'second') return undefined
  if (resolution === undefined) return model.price?.yuan_per_unit ?? undefined
  for (const match of (model.price?.basis ?? '').matchAll(/(\d{3,4}p) 每秒约 ¥(\d+(?:\.\d+)?)/gu)) {
    if (match[1]?.toLowerCase() === resolution.toLowerCase()) return Number(match[2])
  }
  return undefined
}

/**
 * The gateway's facts on one model, as a catalogue row carries them.
 * @param model - The gateway's model, or undefined when the gateway does not list the row's ID.
 * @returns Quality note, remark, measured stats, price per second at the default resolution and the per-resolution basis.
 */
function facts(model: MuseVideoModelView | undefined): Record<string, unknown> {
  if (model === undefined) return { price_per_second: NO_PRICE }
  const price = perSecond(model, undefined)
  return { ...(model.quality === undefined ? {} : { quality: model.quality }), ...(model.note === undefined ? {} : { note: model.note }),
    ...(model.stats === undefined ? {} : { stats: model.stats }), price_per_second: price ?? NO_PRICE,
    ...(model.price?.basis === undefined ? {} : { price_basis: model.price.basis }) }
}

/**
 * Add the gateway's facts to each catalogue row: `quality`, `note` and `stats` where the gateway has them, and
 * `price_per_second` in yuan at the gateway's default resolution with `price_basis` naming each resolution's price, or
 * 「没有价钱」. 剧变 and the gateway list the same Seedance IDs. When the gateway's list cannot be read, every row says 「没有价钱」
 * and `gateway_note` says why; a Host without a Muse account returns the catalogue unchanged.
 * @param ctx - Tool scope; `museAccount` is read when present.
 * @param catalogue - The `models` result of the video catalogue, as `{ models: rows }`.
 * @param directOnly - Return the original 剧变 catalogue without querying the Muse account.
 * @returns The catalogue with the gateway's facts on its rows.
 */
export async function withGatewayVideoFacts(ctx: Context, catalogue: Record<string, unknown>,
  directOnly = false): Promise<Record<string, unknown>> {
  if (directOnly) return catalogue
  const rows = catalogue.models
  if (!Array.isArray(rows)) return catalogue
  const listed = await gatewayModels(ctx)
  if (listed === undefined) return catalogue
  const byId = new Map((listed ?? []).map(model => [model.id, model] as const))
  return { ...catalogue, ...(listed === null ? { gateway_note: UNREAD } : { price_source: PRICE_SOURCE }),
    models: rows.map((row: unknown) => {
      if (row === null || typeof row !== 'object' || Array.isArray(row)) return row
      const id = (row as Record<string, unknown>).modelId
      return { ...row, ...facts(typeof id === 'string' ? byId.get(id) : undefined) }
    }) }
}

/**
 * Add `price_estimate` to a prepared storyboard card: its seconds times the gateway's price per second of its model at its
 * resolution, or 「没有价钱」 with the reason. A Host without a Muse account returns the preparation unchanged.
 * @param ctx - Tool scope; `museAccount` is read when present.
 * @param prepared - The `prepare_video` result, whose `payload.modelConfig` is the card's JSON model configuration.
 * @param directOnly - Keep the estimate from the live 剧变 preparation without querying the Muse account.
 * @returns The preparation with `price_estimate`.
 */
export async function withPriceEstimate(ctx: Context, prepared: Record<string, unknown>,
  directOnly = false): Promise<Record<string, unknown>> {
  if (directOnly) return prepared
  const listed = await gatewayModels(ctx)
  if (listed === undefined) return prepared
  const payload = prepared.payload
  let config: Record<string, unknown> | undefined
  try {
    const text = payload !== null && typeof payload === 'object' ? (payload as Record<string, unknown>).modelConfig : undefined
    const parsed: unknown = typeof text === 'string' ? JSON.parse(text) : undefined
    config = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined
  } catch (_error) { config = undefined } // A card without a readable configuration has nothing to price.
  const model = typeof config?.modelId === 'string' ? config.modelId : undefined
  const resolution = typeof config?.resolution === 'string' ? config.resolution : undefined
  const seconds = typeof config?.duration === 'number' && Number.isSafeInteger(config.duration) && config.duration > 0 ? config.duration : undefined
  const missing = (reason: string) => ({ ...prepared, price_estimate: { yuan: NO_PRICE, reason } })
  if (listed === null) return missing(UNREAD)
  if (model === undefined || seconds === undefined) return missing('这张卡的模型或时长读不出来。')
  const gateway = listed.find(entry => entry.id === model)
  const price = gateway === undefined ? undefined : perSecond(gateway, resolution)
  if (price === undefined) return missing(`公司网关没有 ${model}${resolution === undefined ? '' : ` ${resolution}`} 的每秒价钱。`)
  return { ...prepared, price_estimate: { yuan: (Math.round(price * seconds * 100) / 100).toFixed(2), model,
    ...(resolution === undefined ? {} : { resolution }), seconds, yuan_per_second: price, basis: PRICE_SOURCE } }
}
