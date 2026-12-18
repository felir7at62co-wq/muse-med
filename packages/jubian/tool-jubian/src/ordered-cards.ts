/** Resolve card ordinals from a complete provider inventory, independently of pack and physical shot numbers. */
import { nativeEpisodeScope } from '@deepseek-ai/dsh-jubian-api'
import { namedVideoPack } from './native.ts'

function inventoryInteger(value: unknown, minimum = 1): number | undefined {
  const parsed = typeof value === 'string' && /^(?:0|[1-9]\d*)$/u.test(value) ? Number(value) : value
  return typeof parsed === 'number' && Number.isSafeInteger(parsed) && parsed >= minimum ? parsed : undefined
}

function logicalSlot(title: string, named: ReturnType<typeof namedVideoPack>): string | undefined {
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
    const named = namedVideoPack(title)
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
