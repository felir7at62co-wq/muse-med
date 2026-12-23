/** Keep verified provider positions separate from unordered, episode-local card identities. */
import type { JubianClient } from '@deepseek-ai/dsh-jubian'
import { nativeEpisodeScope, stableSha256, submissionSemantics } from '@deepseek-ai/dsh-jubian-api'
import { inventoryVideoPack, physicalShots } from './native.ts'
import { productionRows } from './project-inventory.ts'
import type { VideoPaymentTarget } from './video-intent.ts'

/**
 * Find an unambiguous shot on a live canvas without treating a pack suffix as a shot.
 * @param rows - The complete project inventory.
 * @param target - Original preview with independent provider episode identity.
 * @param requested - Physical shot numbers in the operator request.
 * @returns The one matching physical number, never a guessed pack.
 */
export function uniqueShot(rows: readonly Record<string, unknown>[], target: VideoPaymentTarget,
  requested: readonly number[]): number | undefined {
  if (!target.episode || !target.storyboardId || !target.providerEpisodeId || target.shotLabel) return
  const matches = target.shotMarkers?.filter(marker => requested.includes(marker))
  const marker = matches?.[0]
  if (!marker || matches.length !== 1) return
  const cards = orderedCards(rows, target.scriptId, target.episode, target.providerEpisodeId)
  if (!cards?.includes(target.storyboardId)) return
  const byId = new Map(rows.map(row => [Number(row.id), row]))
  for (const card of cards) {
    const raw = byId.get(card)?.modelConfig
    if (typeof raw !== 'string') return
    let config: unknown
    try { config = JSON.parse(raw) } catch { return }
    if (!config || typeof config !== 'object' || !('prompt' in config) || typeof config.prompt !== 'string') return
    const markers = physicalShots(config.prompt)
    if (!markers.length || !/^\s*(?:第\s*\d+\s*镜|(?:镜头|shot)\s*#?\s*\d+)/iu.test(config.prompt)) return
    if (card === target.storyboardId) {
      if (JSON.stringify(markers) !== JSON.stringify(target.shotMarkers)) return
    } else if (markers.includes(marker)) return
  }
  return marker
}

function inventoryInteger(value: unknown, minimum = 1): number | undefined {
  const parsed = typeof value === 'string' && /^(?:0|[1-9]\d*)$/u.test(value) ? Number(value) : value
  return typeof parsed === 'number' && Number.isSafeInteger(parsed) && parsed >= minimum ? parsed : undefined
}

function conflictingIdentity(row: Record<string, unknown>, scriptId: number, id: number) {
  return row.script_id !== undefined && inventoryInteger(row.script_id) !== scriptId
    || row.storyboardId !== undefined && inventoryInteger(row.storyboardId) !== id
    || row.storyboard_id !== undefined && inventoryInteger(row.storyboard_id) !== id
    || row.storyboard_name !== undefined && row.storyboard_name !== row.storyboardName
}

function logicalSlot(title: string, named: ReturnType<typeof inventoryVideoPack>): string | undefined {
  if (named.pack !== undefined) return `P${named.pack}`
  const number = named.episode === null
    ? /^分镜\s*0*([1-9]\d*)$/u.exec(title)?.[1]
    : /G0*([1-9]\d*)$/iu.exec(title)?.[1]
  if (!number || !Number.isSafeInteger(Number(number))) return
  return named.episode === null ? `分镜${number}` : `G${number}`
}

function explicitlyEmptyAcross(row: unknown, model: unknown): boolean {
  return (row === undefined || row === null || row === '')
    && (model === undefined || model === null || model === '')
    && (row !== undefined || model !== undefined)
}

/** Recognize the provider's default empty row, pending independent order checks. */
export function defaultCanvasPlaceholder(row: Record<string, unknown>): boolean {
  const position = typeof row.storyboardName === 'string' ? /^分镜([1-9]\d*)$/u.exec(row.storyboardName)?.[1] : undefined
  const order = inventoryInteger(row.sortOrder)
  if (order === undefined || order !== inventoryInteger(position)
    || !Array.isArray(row.storyboardMaterialList) || row.storyboardMaterialList.length !== 0
    || row.videoSubTaskList != null && (!Array.isArray(row.videoSubTaskList) || row.videoSubTaskList.length !== 0)) return false
  if (row.modelConfig === null) return explicitlyEmptyAcross(row.prompt, undefined)
    && explicitlyEmptyAcross(row.scriptUrl, undefined)
  if (typeof row.modelConfig !== 'string') return false
  try {
    const model = JSON.parse(row.modelConfig) as Record<string, unknown> | null
    return !!model && typeof model === 'object' && !Array.isArray(model)
      && explicitlyEmptyAcross(row.prompt, model.prompt) && explicitlyEmptyAcross(row.scriptUrl, model.scriptUrl)
      && (model.materialList == null || Array.isArray(model.materialList) && model.materialList.length === 0)
  } catch { return false }
}

/**
 * Resolve every card in one episode without inferring order from names or inventory pagination.
 * @param rows - Complete project storyboard inventory from productionRows, never just the proposed previews.
 * @param scriptId - Positive provider project ID.
 * @param episode - Positive displayed episode number, not the provider episode ID.
 * @param providerEpisodeId - For a scoped ceiling, the matching frozen provider ID, or null if unverified.
 * @param placeholders - Default rows isolated only for explicit whole-episode production.
 * @returns Target IDs in verified order, or undefined for absent or ambiguous evidence.
 */
export function orderedCards(rows: readonly Record<string, unknown>[], scriptId: number, episode: number,
  providerEpisodeId?: number | null, placeholders?: ReadonlySet<number>): number[] | undefined {
  if (!Number.isSafeInteger(scriptId) || scriptId < 1 || !Number.isSafeInteger(episode) || episode < 1) return
  const cardIds = new Set<number>()
  const episodeIds = new Map<number, number>()
  const episodeNumbers = new Map<number, number>()
  const slots = new Set<string>()
  const cards: { id: number; order: number }[] = []
  const skipped = new Set<number>()
  for (const row of rows) {
    const id = inventoryInteger(row.id)
    if (!id || cardIds.has(id) || inventoryInteger(row.scriptId) !== scriptId) return
    cardIds.add(id)
    let scope: ReturnType<typeof nativeEpisodeScope>
    try { scope = nativeEpisodeScope(row) } catch { return undefined }
    const { episodeId, episodeCount } = scope
    if (!episodeId || !episodeCount || (episodeIds.get(episodeCount) ?? episodeId) !== episodeId
      || (episodeNumbers.get(episodeId) ?? episodeCount) !== episodeCount) return
    episodeIds.set(episodeCount, episodeId)
    episodeNumbers.set(episodeId, episodeCount)
    const title = typeof row.storyboardName === 'string' ? row.storyboardName.trim() : ''
    const named = inventoryVideoPack(title)
    if (episodeCount !== episode && named.episode !== episode) continue
    if (providerEpisodeId !== undefined && providerEpisodeId !== episodeId) return
    if (named.episode !== null && named.episode !== episodeCount || conflictingIdentity(row, scriptId, id)) return
    const order = inventoryInteger(row.sortOrder, 0)
    if (order === undefined || row.sort_order !== undefined && inventoryInteger(row.sort_order, 0) !== order) return
    if (placeholders?.has(id)) {
      if (!order || skipped.has(order) || !defaultCanvasPlaceholder(row)) return
      skipped.add(order)
      continue
    }
    const slot = logicalSlot(title, named)
    if (!slot || slots.has(slot)) return
    slots.add(slot)
    cards.push({ id, order })
  }
  if (skipped.size && cards.some((_, index) => !slots.has('P' + String(index + 1)))) return
  cards.sort((left, right) => left.order - right.order)
  const start = cards[0]?.order
  if (start === undefined) return
  const base = skipped.size ? start : start === 0 ? 0 : 1
  if (cards.some((card, index) => card.order !== index + base)) return
  return cards.map(card => card.id)
}

function authoredCard(row: Record<string, unknown>): boolean {
  if (row.modelConfig === undefined) return typeof row.prompt === 'string' && !!row.prompt.trim()
  if (typeof row.modelConfig !== 'string') return false
  let model: unknown
  try { model = JSON.parse(row.modelConfig) } catch { return false }
  return !!model && typeof model === 'object' && 'prompt' in model
    && typeof model.prompt === 'string' && !!model.prompt.trim()
}

function tiedCardLabels(cards: readonly Record<string, unknown>[], episode: number) {
  if (cards.length < 2) return
  const plain = 'EP' + String(episode) + '-P'
  const first = cards[0]?.storyboardName
  const prefix = typeof first === 'string' && first.startsWith(plain) ? plain : 'EP' + String(episode).padStart(2, '0') + '-P'
  const labels: Record<number, string> = {}
  const packs = new Set<number>()
  for (const row of cards) {
    const name = row.storyboardName
    const pack = inventoryVideoPack(name).pack
    if (inventoryInteger(row.sortOrder, 0) !== 0 || row.sort_order !== undefined && inventoryInteger(row.sort_order, 0) !== 0
      || typeof name !== 'string' || !pack || pack > cards.length || packs.has(pack)
      || name !== prefix + String(pack) || !authoredCard(row)) return
    packs.add(pack)
    labels[Number(row.id)] = name
  }
  return Object.freeze(labels)
}

export function existingCardVersion(row: Record<string, unknown>) {
  const order = inventoryInteger(row.sortOrder, 0)
  if (order === undefined || !authoredCard(row) || typeof row.modelConfig !== 'string' || !Array.isArray(row.storyboardMaterialList)) return
  const model: unknown = JSON.parse(row.modelConfig)
  return stableSha256(submissionSemantics({ order, model, materials: row.storyboardMaterialList,
    prompt: row.prompt ?? null, scriptUrl: row.scriptUrl ?? null }))
}

function existingCardLabels(cards: readonly Record<string, unknown>[], episode: number, count: number) {
  if (cards.length !== count) return
  const labels: Record<number, string> = {}, versions: Record<number, string> = {}
  const packs = new Set<number>(), orders = new Set<number>()
  for (const row of cards) {
    const name = row.storyboardName, named = inventoryVideoPack(name), order = inventoryInteger(row.sortOrder, 0)
    const version = existingCardVersion(row)
    if (typeof name !== 'string' || named.episode !== episode || !named.pack || packs.has(named.pack)
      || order === undefined || orders.has(order) || row.sort_order !== undefined && inventoryInteger(row.sort_order, 0) !== order
      || !version) return
    const id = Number(row.id)
    labels[id] = name
    versions[id] = version
    packs.add(named.pack)
    orders.add(order)
  }
  return { labels: Object.freeze(labels), versions: Object.freeze(versions) }
}

/**
 * Read native card identities for complete all-zero episodes, without accepting proposed cards or user text.
 * @param client - Provider transport for a read-only, paginated inventory.
 * @param scriptId - Independently bound project, not an ID taken from a selected preview.
 * @param pageSize - Requested page size.
 * @param pageLimit - Maximum number of pages.
 * @param signal - Optional cancellation checked before each page.
 * @returns Project facts keyed by episode number, then card ID. No positions, authorization or preview freshness.
 * @throws If pagination or project-wide identity is ambiguous. Ineligible episodes have no entry.
 */
export async function readUnpositionedEpisodes(client: JubianClient, scriptId: number,
  pageSize: number, pageLimit: number, signal?: AbortSignal) {
  if (!Number.isSafeInteger(scriptId) || scriptId < 1) throw new Error('Invalid storyboard project identity')
  return unpositionedEpisodes(await productionRows(client, scriptId, 'storyboard', pageSize, pageLimit, signal), scriptId)
}

export function unpositionedEpisodes(rows: readonly Record<string, unknown>[], scriptId: number,
  existing?: { episode: number; count: number }) {
  if (!Number.isSafeInteger(scriptId) || scriptId < 1) throw new Error('Invalid storyboard project identity')
  const groups = new Map<number, { episodeId: number; cards: Record<string, unknown>[] }>()
  const numbers = new Map<number, number>()
  const ids = new Set<number>()
  for (const row of rows) {
    const id = inventoryInteger(row.id)
    const { episodeId, episodeCount } = nativeEpisodeScope(row)
    const named = inventoryVideoPack(row.storyboardName)
    if (!id || ids.has(id) || !episodeId || !episodeCount || inventoryInteger(row.scriptId) !== scriptId
      || inventoryInteger(row.episodeId) !== episodeId || inventoryInteger(row.episodeCount) !== episodeCount
      || conflictingIdentity(row, scriptId, id)
      || named.episode !== null && named.episode !== episodeCount
      || (numbers.get(episodeId) ?? episodeCount) !== episodeCount
      || (groups.get(episodeCount)?.episodeId ?? episodeId) !== episodeId) {
      throw new Error('Ambiguous storyboard or episode identity')
    }
    ids.add(id)
    numbers.set(episodeId, episodeCount)
    const group = groups.get(episodeCount) ?? { episodeId, cards: [] }
    group.cards.push(row)
    groups.set(episodeCount, group)
  }
  const episodes: Record<number, {
    readonly episodeId: number
    readonly labels: Readonly<Record<number, string>>
    readonly versions?: Readonly<Record<number, string>>
  }> = {}
  for (const [episode, group] of groups) {
    if (existing?.episode === episode) {
      const current = existingCardLabels(group.cards, episode, existing.count)
      if (current) episodes[episode] = Object.freeze({ episodeId: group.episodeId, ...current })
      continue
    }
    const labels = tiedCardLabels(group.cards, episode)
    if (labels) episodes[episode] = Object.freeze({ episodeId: group.episodeId, labels })
  }
  return Object.freeze({ scriptId, total: rows.length, episodes: Object.freeze(episodes) })
}
