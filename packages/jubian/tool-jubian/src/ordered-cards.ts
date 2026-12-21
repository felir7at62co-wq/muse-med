/** Resolve card ordinals from a complete provider inventory, independently of pack and physical shot numbers. */
import { nativeEpisodeScope } from '@deepseek-ai/dsh-jubian-api'
import { inventoryVideoPack, physicalShots } from './native.ts'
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

function logicalSlot(title: string, named: ReturnType<typeof inventoryVideoPack>): string | undefined {
  if (named.pack !== undefined) return `P${named.pack}`
  const number = named.episode === null
    ? /^分镜\s*0*([1-9]\d*)$/u.exec(title)?.[1]
    : /G0*([1-9]\d*)$/iu.exec(title)?.[1]
  if (!number || !Number.isSafeInteger(Number(number))) return
  return named.episode === null ? `分镜${number}` : `G${number}`
}

/**
 * Resolve every card in one episode without inferring order from names or inventory pagination.
 * @param rows - Complete project storyboard inventory from productionRows, never just the proposed previews.
 * @param scriptId - Positive provider project ID.
 * @param episode - Positive displayed episode number, not the provider episode ID.
 * @param providerEpisodeId - For a scoped ceiling, the matching frozen provider ID, or null if unverified.
 * @returns All target card IDs in contiguous zero- or one-based order, or undefined for absent or ambiguous evidence.
 */
export function orderedCards(rows: readonly Record<string, unknown>[], scriptId: number, episode: number,
  providerEpisodeId?: number | null): number[] | undefined {
  if (!Number.isSafeInteger(scriptId) || scriptId < 1 || !Number.isSafeInteger(episode) || episode < 1) return
  const cardIds = new Set<number>()
  const episodeIds = new Map<number, number>()
  const episodeNumbers = new Map<number, number>()
  const slots = new Set<string>()
  const cards: { id: number; order: number }[] = []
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
    if (named.episode !== null && named.episode !== episodeCount) return
    const slot = logicalSlot(title, named)
    const order = inventoryInteger(row.sortOrder, 0)
    if (!slot || slots.has(slot) || order === undefined) return
    slots.add(slot)
    cards.push({ id, order })
  }
  if (!cards.length) return
  cards.sort((left, right) => left.order - right.order)
  const base = cards[0]?.order === 0 ? 0 : 1
  if (cards.some((card, index) => card.order !== index + base)) return
  return cards.map(card => card.id)
}
