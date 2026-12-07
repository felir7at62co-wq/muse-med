/**
 * The company gateway's word on each 剧变 video model, joined onto the account's video model catalogue by model ID: its quality
 * note, its remark, what it measured, and its price per second, which the gateway works out from 剧变's own price list. A
 * prepared storyboard card gets an estimate from the same prices, since 剧变 quotes nothing before a video is submitted.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { MuseVideoModelView } from '@deepseek-ai/dsh-muse-account'

/** What a row or an estimate says when the gateway gives no price for it; never a zero. */
export const NO_PRICE = '没有价钱'

/** Where the prices come from and what they do not settle. */
const PRICE_SOURCE = '公司网关按剧变价目算的每秒价钱；剧变实际扣费以任务行 real_cost 为准'

/** Said once on the catalogue when the gateway's list could not be read. */
const UNREAD = '没读到公司网关的视频模型目录（没登录 Muse，或网关这会儿不通），这次没有效果说明、实测数和每秒价钱。'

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
 * @returns The catalogue with the gateway's facts on its rows.
 */
export async function withGatewayVideoFacts(ctx: Context, catalogue: Record<string, unknown>): Promise<Record<string, unknown>> {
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
 * @returns The preparation with `price_estimate`.
 */
export async function withPriceEstimate(ctx: Context, prepared: Record<string, unknown>): Promise<Record<string, unknown>> {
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
