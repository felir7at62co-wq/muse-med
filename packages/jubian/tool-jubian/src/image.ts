/**
 * The paid image route's deployment choices: which `gpt-image-2` catalogue row
 * `jubian_video image_generate` buys from, and the read-only Remote face a
 * Settings page lists that row's alternatives over.
 *
 * The row is one fact with two homes, in this order: the short-drama settings
 * section, which a person edits on the Web Settings page, and then this row's own
 * composition config. The settings document wins because the page is the only
 * surface that can show the account's own price next to each candidate; the config
 * stays as what a deployment without that page states.
 *
 * This plugin never picks a row on its own: a catalogue listing several of them
 * fails in `resolveImageModel` and names every candidate, because a default would
 * spend real money on a platform nobody selected.
 *
 * @module @deepseek-ai/dsh-tool-jubian/src/image
 */

import type { Context } from '@deepseek-ai/cordis'
import { centsOf, JubianError, type JubianClient } from '@deepseek-ai/dsh-jubian'
import { MODEL_TASK_TYPES, imageCandidates, readModels, resolveImageModel } from '@deepseek-ai/dsh-jubian-api'
import type { ImageModelSelection } from '@deepseek-ai/dsh-jubian-api'
// Type-only: resolves the `settings` service and its Context merge.
import type {} from '@deepseek-ai/dsh-settings'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { ImagePriceCheckStatus, ImageRouteRow } from './types.ts'
import { dramaSection } from './budget-settings.ts'
import './types.ts'

/**
 * The field inside the short-drama settings section that may pin the paid image
 * row. Only the field is spelled here: the section itself is read through
 * {@link dramaSection}, so this row keeps working — and keeps its dependency
 * list — whether or not the drama settings package is composed.
 */
const DRAMA_IMAGE_SETTING = { field: 'imageStandardId' } as const

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host owner of the `jubianImage` Remote namespace. */
    jubianImage: JubianImageRoutes
  }
}

/** The composition fields the paid image route reads. */
export interface ImageRouteConfig {
  /**
   * Exact image catalogue rows this deployment exposes and permits. With both policy fields absent, tools keep the full catalogue.
   * Read once when Muse starts: restart Muse after changing it.
   */
  imageAllowedStandardIds?: number[]
  /**
   * Additional model and platform pairs with a per-image price and a supported landscape or portrait specification.
   * Read once when Muse starts: restart Muse after changing it.
   */
  imageAllowedRoutes?: ImageRouteIdentity[]
  /**
   * Which `platformId` of the `taskType=2` catalogue `image_generate` buys from,
   * such as `KU_AI`. The account catalogue can list one model id once per
   * platform at different prices, and this plugin never picks one for you: with
   * several rows and no configured platform or standard, the call fails and
   * names every candidate.
   */
  imagePlatformId?: string
  /**
   * Which catalogue row (`standardId`, the row's own `id`) `image_generate` buys
   * from, such as `66`. Either this or `imagePlatformId` is enough to pin one row.
   */
  imageStandardId?: number
}

/** Exact model and platform identifiers from the provider's image catalogue. */
export interface ImageRouteIdentity {
  /** Model identifier shared by one or more platforms. */
  modelId: string
  /** Platform identifier used to keep same-name channels distinct. */
  platformId: string
}

const FIXED_IMAGE_PRICE_UNITS = new Set(['张', '条', '元/张', '元/条'])

/**
 * Recognize quotes that price one image directly.
 * @param unit - The unit returned with a catalogue price.
 * @returns Whether one image can be reserved at that price.
 */
export function isFixedImagePriceUnit(unit: unknown): boolean {
  return typeof unit === 'string' && FIXED_IMAGE_PRICE_UNITS.has(unit.trim())
}

/** One row's price verdict with the reason a caller can act on. */
export interface ImagePriceCheck {
  /** Whether the row's own catalogue price can pass the paid-call gate. */
  readonly status: ImagePriceCheckStatus
  /** Short reason naming what the row states or what the caller still has to supply. */
  readonly reason: string
}

const PRICE_CHECK_REASONS = {
  priced: '目录列出按张单价，可直接预留。',
  needs_an_explicit_estimate: '目录单价按用量计费，需按本次用量提供 estimated_cost_cny 与 estimate_basis。',
  unavailable: '目录未给出可用的按张单价；提交前须提供 estimated_cost_cny 与 estimate_basis，不能按 0 计。',
} as const

/**
 * Judge one catalogue row's price by the same rule the paid image gate applies.
 *
 * The gate reserves only a positive per-image CNY amount. A row quoting a usage
 * rate, or no usable price, still needs the caller's explicit estimate; this
 * verdict names which case applies without changing the gate.
 * @param unitPrice - The row's stated price, if any.
 * @param unit - The row's stated unit, if any.
 * @returns The verdict and a short reason a Settings page or caller can show.
 */
export function imagePriceCheck(unitPrice: unknown, unit: unknown): ImagePriceCheck {
  const cents = typeof unitPrice === 'number' && Number.isFinite(unitPrice)
    ? centsOf(String(unitPrice)) : null
  if (cents === null || !Number.isSafeInteger(cents) || cents < 1) {
    return { status: 'unavailable', reason: PRICE_CHECK_REASONS.unavailable }
  }
  if (!isFixedImagePriceUnit(unit)) {
    return { status: 'needs_an_explicit_estimate', reason: PRICE_CHECK_REASONS.needs_an_explicit_estimate }
  }
  return { status: 'priced', reason: PRICE_CHECK_REASONS.priced }
}

/** Attach one row's verdict to the fields the Remote namespace publishes. */
function priceCheckFields(unitPrice: number | null, unit: string | null):
Pick<ImageRouteRow, 'price_check' | 'price_check_reason'> {
  const check = imagePriceCheck(unitPrice, unit)
  return { price_check: check.status, price_check_reason: check.reason }
}

/** A deployment config field that can leave an image catalogue row out. */
export type ImageCataloguePolicyField = 'imageAllowedStandardIds' | 'imageAllowedRoutes'

/** One live image catalogue row the deployment policy left out, with the config fields that left it out. */
export interface ExcludedImageRow {
  /** The row's own `id` (its `standardId`), or null when the row carries none. */
  standard_id: number | string | null
  /** The row's `modelId`, or null when it carries none. */
  model_id: string | null
  /** The row's `platformId`, or null when it carries none. */
  platform_id: string | null
  /** The config fields whose values left this row out. */
  excluded_by: ImageCataloguePolicyField[]
  /** What the row lacks under those fields. */
  reason: string
}

/** The image policy fields are read at startup, so every report of a left-out row says how a change takes effect. */
export const IMAGE_POLICY_RESTART_NOTE = 'imageAllowedStandardIds and imageAllowedRoutes are read when Muse starts; restart Muse after changing them.'

/** A catalogue split by the deployment policy into the rows it keeps and the rows it leaves out. */
export interface ImageCatalogueFilter {
  /** The permitted rows, or the original payload for an unrestricted deployment. */
  kept: unknown
  /** Every row left out, in catalogue order; empty for an unrestricted deployment. */
  excluded: ExcludedImageRow[]
}

/** Why a row named by `imageAllowedRoutes` still cannot be bought per image, or null when it can. */
function routeRowDefect(row: Record<string, unknown>): string | null {
  const id = typeof row.id === 'string' && /^[1-9][0-9]*$/.test(row.id) ? Number(row.id) : row.id
  if (!(typeof id === 'number' && Number.isSafeInteger(id) && id > 0)) return 'the row has no positive integer id'
  if (!(typeof row.unitPrice === 'number' && Number.isFinite(row.unitPrice) && row.unitPrice >= 0.01
    && isFixedImagePriceUnit(row.unit))) return 'the row states no per-image price of at least 0.01 CNY'
  const specified = (['16:9', '9:16'] as const).some((ratio) => {
    try {
      return resolveImageModel([row], { standardId: id }, ratio).modelGenerationTypeId !== null
    } catch (_error) {
      // The live row has no supported default specification for this ratio.
      return false
    }
  })
  return specified ? null : 'the row has no supported 16:9 or 9:16 image specification'
}

/**
 * Split the live catalogue by the deployment policy, naming why each left-out row is left out.
 * @param value - Live image catalogue from the provider.
 * @param allowedStandardIds - Existing exact catalogue row IDs.
 * @param allowedRoutes - Additional exact model and platform pairs with per-image pricing.
 * @returns The permitted rows and every left-out row with the config fields that left it out.
 * @throws {JubianError} When a restricted catalogue is not a list.
 */
export function filterImageCatalogue(value: unknown, allowedStandardIds: readonly number[] | undefined,
  allowedRoutes: readonly ImageRouteIdentity[] | undefined): ImageCatalogueFilter {
  if (allowedStandardIds === undefined && allowedRoutes === undefined) return { kept: value, excluded: [] }
  if (!Array.isArray(value)) throw new JubianError('CONTRACT_CHANGED', 'Unreadable image catalogue')
  const configured: ImageCataloguePolicyField[] = [
    ...allowedStandardIds === undefined ? [] : ['imageAllowedStandardIds' as const],
    ...allowedRoutes === undefined ? [] : ['imageAllowedRoutes' as const],
  ]
  const unlisted = allowedRoutes === undefined ? 'the row id is not listed in imageAllowedStandardIds'
    : allowedStandardIds === undefined ? 'the model and platform pair is not listed in imageAllowedRoutes'
      : 'neither the row id nor the model and platform pair is listed'
  const kept: unknown[] = []
  const excluded: ExcludedImageRow[] = []
  for (const item of value as unknown[]) {
    const row = item !== null && typeof item === 'object' ? item as Record<string, unknown> : undefined
    const leaveOut = (excludedBy: ImageCataloguePolicyField[], reason: string): void => {
      const id = row?.id ?? row?.standardId
      excluded.push({ standard_id: typeof id === 'number' || typeof id === 'string' ? id : null,
        model_id: typeof row?.modelId === 'string' ? row.modelId : null,
        platform_id: typeof row?.platformId === 'string' ? row.platformId : null,
        excluded_by: excludedBy, reason })
    }
    if (row === undefined) {
      leaveOut(configured, 'the catalogue entry is not a readable row')
      continue
    }
    if (allowedStandardIds?.includes(Number(row.id))) {
      kept.push(item)
      continue
    }
    if (allowedRoutes?.some(route => route.modelId === row.modelId && route.platformId === row.platformId) !== true) {
      leaveOut(configured, unlisted)
      continue
    }
    const defect = routeRowDefect(row)
    if (defect === null) kept.push(item)
    else leaveOut(['imageAllowedRoutes'], `listed in imageAllowedRoutes, but ${defect}`)
  }
  return { kept, excluded }
}

/**
 * Apply the same deployment policy to image discovery, display and submission.
 * @param value - Live image catalogue from the provider.
 * @param allowedStandardIds - Existing exact catalogue row IDs.
 * @param allowedRoutes - Additional exact model and platform pairs with per-image pricing.
 * @returns The permitted portion of the catalogue, or the original payload for unrestricted deployments.
 * @throws {JubianError} When a restricted catalogue is not a list.
 */
export function allowedImageCatalogue(value: unknown, allowedStandardIds: readonly number[] | undefined,
  allowedRoutes: readonly ImageRouteIdentity[] | undefined): unknown {
  return filterImageCatalogue(value, allowedStandardIds, allowedRoutes).kept
}

/**
 * Read the row the short-drama settings section pinned.
 *
 * The section is a durable document another package owns, so the field is checked
 * rather than trusted: anything but a positive integer is no pin at all, and the
 * route then falls back to the composition config exactly as if the field had
 * never been written.
 * @param ctx - Host context that may carry the settings service.
 * @returns the pinned catalogue row id, or undefined while nothing pins one.
 */
function pinnedStandardId(ctx: Context): number | undefined {
  const section = dramaSection(ctx)
  if (section === undefined) return undefined
  const value = section[DRAMA_IMAGE_SETTING.field]
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

/**
 * The catalogue row one paid image call buys from, resolved as that call is made.
 *
 * Resolved per call rather than once at mount: the settings document can change
 * while this row stays loaded, and a page edit has to reach the next paid call
 * without a restart.
 * @param ctx - Host context that may carry the settings service.
 * @param config - this row's own composition config.
 * @returns the selection `resolveImageModel` receives; an empty one means no row is pinned.
 */
export function pinnedImageSelection(ctx: Context, config: ImageRouteConfig): ImageModelSelection {
  const standardId = pinnedStandardId(ctx)
  // A row chosen on the settings page is the whole selection: keeping a
  // composition platform beside it would fail a call the person already decided.
  if (standardId !== undefined) return { standardId }
  return {
    ...config.imageStandardId === undefined ? {} : { standardId: config.imageStandardId },
    ...config.imagePlatformId === undefined ? {} : { platformId: config.imagePlatformId },
  }
}

/**
 * Host service backing the generated `ctx.remote.jubianImage` namespace: the rows
 * the paid image route may buy from.
 *
 * The namespace reads and never writes, and it carries rows only — the token that
 * authorizes the read never crosses to the browser.
 */
export class JubianImageRoutes extends TypertRemoteService {
  /**
   * @param ctx - Host context carrying the Remote assembly.
   * @param options - the transport the tools already read the account over.
   */
  constructor(ctx: Context, options: { client: JubianClient; allowedStandardIds?: number[]; allowedRoutes?: ImageRouteIdentity[] }) {
    super(ctx, 'jubianImage')
    this.client = options.client
    this.allowedStandardIds = options.allowedStandardIds
    this.allowedRoutes = options.allowedRoutes
  }

  /** Transport shared with the tools: one origin, one credential, one timeout. */
  private readonly client: JubianClient
  private readonly allowedStandardIds: number[] | undefined
  private readonly allowedRoutes: ImageRouteIdentity[] | undefined

  /**
   * List image catalogue rows permitted by this deployment.
   *
   * Free and read-only: the very catalogue read the paid call makes, spending
   * nothing. A Settings page offers these rows so a person picks a platform by its
   * own price instead of reading that price out of a failure message.
   * @returns one entry per permitted row, in catalogue order.
   * @throws RemoteError when the catalogue cannot be read; its message is what the page shows.
   */
  @Remote
  async routes(): Promise<{ candidates: ImageRouteRow[] }> {
    try {
      const response = await this.client.request({
        method: 'GET', path: `/model/charge/getSelectList?taskType=${MODEL_TASK_TYPES.image}` })
      const models = readModels(response.data)
      if (this.allowedStandardIds === undefined && this.allowedRoutes === undefined) {
        return { candidates: imageCandidates(models).map(row => ({ ...row,
          ...priceCheckFields(row.unitPrice, row.unit) })) }
      }
      return { candidates: readModels(allowedImageCatalogue(models, this.allowedStandardIds, this.allowedRoutes))
        .map((model) => {
          const unitPrice = typeof model.unitPrice === 'number' ? model.unitPrice : null
          const unit = typeof model.unit === 'string' ? model.unit : null
          return { standardId: Number(model.id), platformId: String(model.platformId), modelId: String(model.modelId),
            modelName: String(model.modelName ?? model.modelId), unitPrice, unit,
            ...priceCheckFields(unitPrice, unit) }
        }) }
    } catch (error: unknown) {
      throw new RemoteError('jubian-image/catalogue-unreadable',
        error instanceof Error ? error.message : String(error), {}, { cause: error })
    }
  }
}
