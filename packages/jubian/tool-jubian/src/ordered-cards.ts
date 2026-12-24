/** Keep verified provider positions separate from unordered, episode-local card identities. */
import { join } from 'node:path'
import type { JubianClient } from '@deepseek-ai/dsh-jubian'
import { assertImageReferenceConsistency, nativeEpisodeScope, readAssetPage, readStoryboard, stableSha256, storyboardMaterials,
  submissionSemantics } from '@deepseek-ai/dsh-jubian-api'
import { z } from 'zod'
import { readEpisodeBytes } from './episode-delivery.ts'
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

/**
 * Recognize the provider's default empty row, pending independent order checks.
 * @param row - Candidate provider storyboard record.
 * @returns Whether the record still represents an empty default slot.
 */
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

/**
 * Compute a version witness for an authored card using its order, model, materials and script references.
 * @param row - Provider storyboard record to inspect.
 * @returns The version witness when the record has all required evidence.
 */
export function existingCardVersion(row: Record<string, unknown>): string | undefined {
  const order = inventoryInteger(row.sortOrder, 0)
  if (order === undefined || !authoredCard(row) || typeof row.modelConfig !== 'string' || !Array.isArray(row.storyboardMaterialList)) return
  const model: unknown = JSON.parse(row.modelConfig)
  return stableSha256(submissionSemantics({ order, model, materials: row.storyboardMaterialList,
    prompt: row.prompt ?? null, scriptUrl: row.scriptUrl ?? null }))
}

type BoardRow = Record<string, unknown>

function cardStamp(row: BoardRow) {
  const version = existingCardVersion(row)
  if (version) return stableSha256([row.scriptId, row.episodeCount, row.episodeId, row.storyboardName, version])
}

const nameKey = (name: string) => name.normalize('NFKC').replace(/\s/gu, '').toLowerCase()
const namedItem = z.object({ name: z.string().trim().min(1), aliases: z.array(z.string().trim().min(1)).optional(),
  character_id: z.string().optional() })
const localNames = z.object({ script_id: z.number().optional(), jubian_script_id: z.number().optional(),
  items: z.array(namedItem) })
const localProject = z.object({ jubian_script_id: z.union([z.number(), z.string().regex(/^\d+$/u)]),
  project_bible: z.object({ characters: z.array(namedItem).optional() }).optional() })

async function ambiguousNames(cwd: string, script: number, keys: Set<string>, prompts: string[], signal: AbortSignal) {
  const bytes = await readEpisodeBytes(join(cwd, 'assets_manifest.json'), 2 * 1024 * 1024, signal)
  const manifest = bytes && localNames.parse(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, '')))
  if (manifest && [manifest.script_id, manifest.jubian_script_id].some(id => id !== undefined && id !== script)) return true
  const config = await readEpisodeBytes(join(cwd, 'project_config.json'), 1024 * 1024, signal)
  const project = config && localProject.parse(JSON.parse(config.toString('utf8').replace(/^\uFEFF/u, '')))
  if (!project || Number(project.jubian_script_id) !== script) return true
  const characters = project.project_bible?.characters ?? []
  const text = prompts.map(nameKey).join('\n')
  const relevant = (key: string) => keys.has(key) || text.includes(key)
  const byGroup = new Map<string, string>(), byName = new Map<string, string>()
  for (const entry of [...characters, ...manifest?.items ?? []]) {
    const primary = nameKey(entry.name)
    if (entry.aliases?.map(nameKey).some(key => key !== primary && relevant(key))) return true
    const group = entry.character_id
    if (!group || !relevant(primary)) continue
    if (byGroup.has(group) && byGroup.get(group) !== primary || byName.has(primary) && byName.get(primary) !== group) return true
    byGroup.set(group, primary)
    byName.set(primary, group)
  }
  return false
}

function sameParent(parent: unknown, asset: BoardRow, script: number) {
  const identity = readAssetPage(parent)
  if (identity.asset_id !== asset.assetId || identity.name !== asset.assetName
    || !parent || typeof parent !== 'object' || !('scriptId' in parent) || parent.scriptId !== script
    || 'name' in parent && parent.name !== identity.name || 'url' in parent && parent.url !== asset.assetUrl) return false
  return 'assetUrl' in parent ? parent.assetUrl === asset.assetUrl : 'url' in parent
}

/**
 * Bind the complete episode and adopted images independently of proposed previews.
 * @param client - Project transport.
 * @param scope - Original owner, project, request and episode.
 * @param limits - Existing paging and read concurrency limits.
 * @param signal - Cancellation of this operation.
 * @param review - Initial checkpoint, or live inventory and the native card read for this preflight.
 * @returns The original evidence and its version, or no trustworthy inventory.
 */
export async function readObjectBoard(client: JubianClient,
  scope: { script: number; episode: number; label: string; cwd: string; exclude?: true },
  limits: { pageSize: number; pageLimit: number; concurrency: number }, signal: AbortSignal,
  review?: { checkpoint: (version: string, rows: BoardRow[]) => Promise<boolean>; adopted: (digest: string) => boolean }
    | { rows: BoardRow[]; selected: BoardRow | undefined; parents: BoardRow[] }): Promise<{
      cards: { id: number; stamp: string; prompt: string; materials: BoardRow[] }[]
      named: boolean
      digest: string
    } | undefined> {
  const { script, episode, label } = scope
  const { pageSize, pageLimit, concurrency } = limits
  const rows = review && 'rows' in review ? review.rows : await productionRows(client, script, 'storyboard', pageSize, pageLimit, signal)
  const ids = orderedCards(rows, script, episode)
  if (!ids) return
  const indexed = new Map(rows.map(row => [Number(row.id), row]))
  const cards = []
  const names = new Set([label])
  for (const id of ids) {
    const row = indexed.get(id)
    const stamp = row && cardStamp(row)
    if (!row || !stamp) return
    const { model_config: model } = readStoryboard(row, id)
    if (typeof model.prompt !== 'string' || row.prompt && row.prompt !== model.prompt) return
    assertImageReferenceConsistency(row)
    const { materials } = storyboardMaterials(row)
    for (const binding of materials) {
      if (binding.materialType === 'image' && typeof binding.fileName === 'string') names.add(binding.fileName)
    }
    cards.push({ id, stamp, prompt: model.prompt, materials })
  }
  const version = stableSha256([scope, cards.map(({ id, stamp }) => [id, stamp])])
  if (review && 'checkpoint' in review && !await review.checkpoint(version, rows)) return
  const keys = new Set([...names].map(nameKey))
  const prompts = cards.map(card => card.prompt)
  const initial = review && 'checkpoint' in review
  if (keys.size !== names.size || prompts.some(prompt => !prompt.includes(label) && nameKey(prompt).includes(nameKey(label)))
    || initial && await ambiguousNames(scope.cwd, script, keys, prompts, signal)) return
  if (scope.exclude || review && 'rows' in review) {
    const selected = review && 'rows' in review ? review.selected : undefined
    for (let start = 0; start < cards.length; start += concurrency) {
      const checks = await Promise.all(cards.slice(start, start + concurrency).map(async ({ id, stamp }) => {
        if (selected?.id === id) return cardStamp(selected) === stamp
        const detail = await client.request({ method: 'GET', path: '/aigc/storyboard/' + String(id), signal })
        return cardStamp(readStoryboard(detail.data, id).snapshot) === stamp
      }))
      if (checks.includes(false)) return
    }
  }
  const assets = await productionRows(client, script, 'material', pageSize, pageLimit, signal, true)
  const adopted = new Map<string, BoardRow>()
  const parents = new Set<number>()
  const identities = new Set<unknown>()
  const urls = new Set<unknown>()
  for (const asset of assets) {
    if (typeof asset.assetName !== 'string' || !keys.has(nameKey(asset.assetName))) continue
    const parent = inventoryInteger(asset.assetId)
    if (!parent || !names.has(asset.assetName) || adopted.has(asset.assetName) || parents.has(parent)
      || identities.has(asset.hsAssetId) || urls.has(asset.assetUrl)
      || asset.scriptId !== script || asset.hsAssetStatus !== 'Active' || asset.isUsed !== 1) return
    adopted.set(asset.assetName, asset)
    parents.add(parent)
    identities.add(asset.hsAssetId)
    urls.add(asset.assetUrl)
  }
  if (assets.some(asset => (parents.has(Number(asset.assetId)) || identities.has(asset.hsAssetId) || urls.has(asset.assetUrl))
    && (typeof asset.assetName !== 'string' || adopted.get(asset.assetName) !== asset))) return
  const versions = []
  for (const { materials } of cards) {
    for (const binding of materials) {
      if (binding.materialType === 'audio') continue
      if (binding.materialType !== 'image' || typeof binding.fileName !== 'string') return
      const asset = adopted.get(binding.fileName)
      if (!asset || asset.assetId !== binding.materialAssetId
        || [binding.assetName, binding.materialName].some(name => name !== undefined && name !== binding.fileName)
        || !asset.hsAssetId || asset.hsAssetId !== binding.assetId || !asset.assetUrl || asset.assetUrl !== binding.materialUrl) return
      versions.push(asset.id)
    }
  }
  const digest = stableSha256([version, versions, adopted.get(label)?.id ?? null])
  if (review && 'adopted' in review && !review.adopted(digest)) return
  const inspected = new Map(review && 'parents' in review ? review.parents.map(row => [row.id, row]) : [])
  const references = [...adopted.values()]
  for (let start = 0; start < references.length; start += concurrency) {
    const checked = await Promise.all(references.slice(start, start + concurrency).map(async (asset) => {
      const parent = inspected.get(asset.assetId)
        ?? (await client.request({ method: 'GET', path: '/aigc/asset/' + String(asset.assetId), signal })).data
      return sameParent(parent, asset, script)
    }))
    if (checked.includes(false)) return
  }
  if (!initial && await ambiguousNames(scope.cwd, script, keys, prompts, signal)) return
  return { cards, named: adopted.has(label), digest }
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
  pageSize: number, pageLimit: number, signal?: AbortSignal): Promise<ReturnType<typeof unpositionedEpisodes>> {
  if (!Number.isSafeInteger(scriptId) || scriptId < 1) throw new Error('Invalid storyboard project identity')
  return unpositionedEpisodes(await productionRows(client, scriptId, 'storyboard', pageSize, pageLimit, signal), scriptId)
}

/**
 * Build verified per-episode card membership from complete provider inventory.
 * @param rows - Provider storyboard rows for the bound project.
 * @param scriptId - Provider project identifier every row must match.
 * @param existing - Optional episode and expected authored-card count for the existing-card path.
 * @returns The project inventory with only eligible, unambiguous episodes indexed by their episode number.
 */
export function unpositionedEpisodes(rows: readonly Record<string, unknown>[], scriptId: number,
  existing?: { episode: number; count: number }): {
  readonly scriptId: number
  readonly total: number
  readonly episodes: Readonly<Record<number, {
    readonly episodeId: number
    readonly labels: Readonly<Record<number, string>>
    readonly versions?: Readonly<Record<number, string>>
  }>>
} {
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
