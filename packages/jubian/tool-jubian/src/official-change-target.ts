/** Read only the proposed project, cards and asset versions. Keep private readback and resolved URLs in the host. */
import { MEDIA_ALLOWED_ORIGINS, stableSha256 } from '@deepseek-ai/dsh-jubian-api'
import { z } from 'zod'
import { prepareOfficialChange, type OfficialChange } from './official-change-input.ts'
import { draftFields } from './official-draft.ts'
import { OfficialProductionError } from './official-production-error.ts'
import { assertOfficialMaterialRights, OfficialQuoteError } from './official-quote-rights.ts'
import { deniedOfficialProjectAccess, prepareOfficialRead, rejectedOfficialRow, summarizeOfficialRead } from './official-read.ts'
import { OfficialMcpError } from './official-transport.ts'

type Row = Record<string, unknown>
type Request = ReturnType<typeof prepareOfficialRead>
type Read = (request: Request) => Promise<unknown>
type Change = ReturnType<typeof prepareOfficialChange>
type Unpaid = Exclude<Change, { name: 'generate_video' | 'generate_image' }>

const { id, genType, ratio, resolution } = draftFields
const wireId = z.union([id, z.string().regex(/^[1-9][0-9]{0,39}$/u)])
const identifier = z.string().max(128).regex(/^[a-z0-9_-]+(?:\.[0-9][a-z0-9_-]*)*$/iu)
  .refine(value => !/^(?:sk-|token|secret|password|authorization|api[-_]?key)/iu.test(value))
// A prompt edit replaces a JSON column. Do not drop unfamiliar fields or forward alternate routes.
const storedConfig = z.strictObject({
  standardId: wireId.optional(), videoStandardId: wireId.optional(), modelGenerationTypeId: wireId.optional(),
  modelId: identifier.optional(), platformId: identifier.optional(), ratio: ratio.optional(), resolution: resolution.optional(),
  genType: genType.optional(), duration: wireId.optional(), genNum: id.optional(), prompt: z.string().optional(),
  backupModelList: z.tuple([]).optional(), backupModelIds: z.tuple([]).optional(),
})

function unverified(): never {
  throw new OfficialProductionError('JUBIAN_MCP_TARGET_UNVERIFIED')
}

function plainObject(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}

function row(value: unknown): value is Row {
  return plainObject(value) && !rejectedOfficialRow(value)
}

function rows(value: unknown): Row[] {
  if (!Array.isArray(value) || !value.every(row)) unverified()
  return value
}

function same(actual: unknown, expected: string | number): boolean {
  return wireId.safeParse(actual).success && String(actual) === String(expected)
}

function scope(item: Row, scriptId: number, storyboardId?: string | number): void {
  if ((item.scriptId !== undefined && !same(item.scriptId, scriptId))
    || (item.projectId !== undefined && !same(item.projectId, scriptId))
    || (storyboardId !== undefined && item.storyboardId !== undefined && !same(item.storyboardId, storyboardId))) unverified()
}

/** Bounded pages must agree on their size and total. Repeated IDs cannot substitute for a missing item. */
async function inventory(read: Read, scriptId: number, key: 'episodes' | 'assets') {
  const result: Row[] = []
  const seen = new Set<string>()
  let total: number | undefined
  let size: number | undefined
  for (let pageNum = 1; pageNum <= 20; pageNum++) {
    const request = key === 'assets'
      ? prepareOfficialRead('list_assets', { scriptId, source: 'script', pageNum, pageSize: 50 })
      : prepareOfficialRead('list_episodes', { scriptId, pageNum, pageSize: 50 })
    const data = await read(request)
    if (!row(data)) unverified()
    scope(data, scriptId)
    if (key === 'episodes' ? !same(data.scriptId, scriptId) : data.source !== 'script') unverified()
    const items = rows(data[key])
    if (typeof data.total !== 'number' || !Number.isSafeInteger(data.total) || data.total < 1
      || (total !== undefined && total !== data.total) || (data.pageNum !== undefined && data.pageNum !== pageNum)) unverified()
    total = data.total
    const currentSize = data.pageSize ?? 50
    if (typeof currentSize !== 'number' || !Number.isSafeInteger(currentSize) || currentSize < 1 || currentSize > 50
      || (size !== undefined && currentSize !== size)) unverified()
    size = currentSize
    const pages = Math.ceil(total / size)
    if (pages > 20 || (data.pages !== undefined && data.pages !== pages)
      || (pages > 1 && data.pageNum !== pageNum) || items.length !== Math.min(total - result.length, size)) unverified()
    for (const item of items) {
      scope(item, scriptId)
      const identity = key === 'assets' ? item.assetId : item.episodeId
      if (!wireId.safeParse(identity).success || seen.has(String(identity))) unverified()
      seen.add(String(identity))
      result.push(item)
    }
    if (result.length === total) return result
  }
  unverified()
}

function internalUrl(value: unknown, image: boolean): string {
  if (typeof value !== 'string' || value.length > 2048) unverified()
  const url = URL.parse(value)
  if (!url || !MEDIA_ALLOWED_ORIGINS.some(origin => origin === url.origin)
    || value !== url.origin + url.pathname || !/^\/[a-z0-9_./-]+$/iu.test(url.pathname)
    || /\/\/|(?:^|\/)\.\.?(?:\/|$)/u.test(url.pathname)
    || !(image ? /\.(?:png|jpe?g)$/iu : /\.(?:mp3|wav|ogg|flac|aac)$/iu).test(url.pathname)) unverified()
  return value
}

/**
 * Read one complete project inventory. The version selector and pricing check still verify each chosen version.
 * @param read - Account-bound official reader.
 * @param scriptId - Project to which every returned asset must belong.
 * @returns Host-only project assets including their private version metadata.
 * @throws {OfficialProductionError} On malformed, incomplete or mixed-project pages.
 */
export async function projectAssets(read: Read, scriptId: number): Promise<Row[]> {
  const assets = await inventory(read, scriptId, 'assets')
  if (assets.some(asset => !same(asset.scriptId, scriptId) || (asset.source !== undefined && asset.source !== 'script'))) unverified()
  return assets
}

/** Use the concrete version link, never the parent asset preview or caller-supplied URLs. */
async function versions(read: Read, scriptId: number, ids: number[], imagesOnly: boolean) {
  const wanted = new Set(ids.map(String))
  const found = new Map<string, { assetId: string; assetMaterialId: string; assetType: number; url: string }>()
  for (const asset of await projectAssets(read, scriptId)) {
    for (const item of rows(asset.materials)) {
      const version = item.assetMaterialId
      if (!wireId.safeParse(version).success) unverified()
      if (!wanted.has(String(version))) continue
      scope(item, scriptId)
      assertOfficialMaterialRights(asset)
      assertOfficialMaterialRights(item)
      const type = asset.assetType
      if (found.has(String(version)) || typeof type !== 'number' || ![1, 2, 3, 4].includes(type)
        || (imagesOnly && type === 4) || (item.assetId !== undefined && !same(item.assetId, String(asset.assetId)))
        || (item.source !== undefined && item.source !== 'script')
        || (item.materialType !== undefined && item.materialType !== (type === 4 ? 'audio' : 'image'))
        || (item.hsAssetStatus !== undefined && item.hsAssetStatus !== 'Active')
        || (item.extAssetStatus !== undefined && item.extAssetStatus !== 'Active')) unverified()
      found.set(String(version), { assetId: String(asset.assetId), assetMaterialId: String(version),
        assetType: type, url: internalUrl(item.assetUrl, type !== 4) })
    }
  }
  const result = ids.map(item => found.get(String(item)) ?? unverified())
  if (new Set(result.map(item => item.url)).size !== result.length) unverified()
  return result
}

async function cards(read: Read, scriptId: number, filter: { storyboardId: number } | { episodeId: number }) {
  const data = await read(prepareOfficialRead('list_storyboards', { scriptId, ...filter }))
  if (!row(data)) unverified()
  const single = 'storyboardId' in filter
  scope(data, scriptId, single ? filter.storyboardId : undefined)
  const items = rows(data.storyboards)
  if (data.total !== items.length || (data.pageNum !== undefined && data.pageNum !== 1)
    || (data.pages !== undefined && data.pages !== 1) || (single && items.length !== 1)) unverified()
  const seen = new Set<string>()
  for (const card of items) {
    scope(card, scriptId)
    if (!same(card.scriptId, scriptId) || !wireId.safeParse(card.storyboardId).success
      || !wireId.safeParse(card.episodeId).success || seen.has(String(card.storyboardId))
      || (single ? !same(card.storyboardId, filter.storyboardId) : !same(card.episodeId, filter.episodeId))
      || (data.episodeId !== undefined && !same(data.episodeId, String(card.episodeId)))) unverified()
    seen.add(String(card.storyboardId))
    for (const material of rows(card.materials)) {
      scope(material, scriptId, String(card.storyboardId))
      if (material.episodeId !== undefined && !same(material.episodeId, String(card.episodeId))) unverified()
    }
  }
  return items
}

async function oneCard(read: Read, scriptId: number, storyboardId: number) {
  const [card] = await cards(read, scriptId, { storyboardId })
  return card ?? unverified()
}

function promptEdit(card: Row, prompt: string) {
  let value = card.modelConfig
  if (typeof value === 'string') {
    if (value.length > 65_536) unverified()
    value = JSON.parse(value)
  }
  const saved = storedConfig.safeParse(value === undefined ? {} : value)
  if (!saved.success) unverified()
  const materials = rows(card.materials)
  const kinds = { 图片: 'image', 视频: 'video', 音频: 'audio' } as const
  // The platform renumbers each medium independently. A removed reference must not silently change the prompt.
  const tags = [...prompt.matchAll(/@\[(图片|视频|音频)([1-9][0-9]*)(?: [^\r\n[\]]{1,128})?\]/gu)]
  if (tags.length !== prompt.split('@[').length - 1) unverified()
  for (const [, kind, index] of tags) {
    if (kind !== '图片' && kind !== '视频' && kind !== '音频') unverified()
    if (Number(index) > materials.filter(item => item.materialType === kinds[kind]).length) unverified()
  }
  return { ...saved.data, prompt }
}

async function target(change: Unpaid, read: Read) {
  const { name, args } = change
  const digest = (evidence: unknown) => 'sha256:' + stableSha256({ name, args, evidence })
  if (name === 'create_workflow_project') return { request: { name, args }, digest: digest(null) }
  const { scriptId } = args
  const detail = await read(prepareOfficialRead('get_script_detail', { scriptId }))
  const project = summarizeOfficialRead('get_script_detail', detail, { scriptId, projectId: scriptId })
  if (!row(detail) || !('state' in project) || project.state !== 'observed') unverified()
  if (deniedOfficialProjectAccess(detail, 'write')) unverified()
  const bind = (evidence: unknown) => digest([scriptId, detail.scriptName ?? null, evidence])
  if (name === 'create_storyboards') {
    const episode = (await inventory(read, scriptId, 'episodes')).find(item => same(item.episodeId, args.episodeId))
    if (!episode) unverified()
    const existing = await cards(read, scriptId, { episodeId: args.episodeId })
    if (existing.some(card => args.storyboards.some(input =>
      (input.sortOrder !== undefined && card.sortOrder === input.sortOrder)
      || (input.storyboardName !== undefined && input.storyboardName === card.storyboardName)))) unverified()
    return { request: { name, args }, digest: bind([episode, existing]) }
  }
  if (name === 'batch_update_storyboard_model') {
    const { scriptId: localProject, ...wire } = args
    const items = []
    for (const storyboardId of wire.storyboardIds) items.push(await oneCard(read, localProject, storyboardId))
    return { request: { name, args: wire }, digest: bind(items) }
  }
  const card = await oneCard(read, scriptId, args.storyboardId)
  if (name === 'add_storyboard_materials') {
    const { scriptId: localProject, ...wire } = args
    const selected = await versions(read, localProject, wire.materials.map(item => item.assetMaterialId), false)
    if (rows(card.materials).some(item => selected.some(version =>
      same(item.assetMaterialId, version.assetMaterialId) || item.materialUrl === version.url))) unverified()
    return { request: { name, args: wire }, digest: bind([card, selected]) }
  }
  const wire = args.modelConfig ? { ...args, modelConfig: promptEdit(card, args.modelConfig.prompt) } : args
  return { request: { name, args: wire }, digest: bind(card) }
}

async function guarded<T>(action: () => Promise<T>) {
  try {
    return await action()
  } catch (error) {
    if (error instanceof OfficialProductionError || error instanceof OfficialMcpError || error instanceof OfficialQuoteError) throw error
    if (error instanceof Error && error.name === 'AbortError') throw new OfficialProductionError('ABORTED')
    unverified()
  }
}

/**
 * Bind a non-generating change to the current project, episode, cards and selected material versions.
 * Reading a project proves visibility only. The host owns permission, actual dispatch and receipt storage.
 * @param change - The proposed operation, including local project and version IDs.
 * @param read - Account-bound, read-only lookup returning unwrapped provider data.
 * @returns A private deterministic digest for the confirmation check. A new project needs no read.
 * @throws {OfficialProductionError} For paid changes, missing or contradictory evidence, or cancellation.
 */
export async function verifyOfficialTarget(change: OfficialChange, read: Read): Promise<string> {
  const item = prepareOfficialChange(change.name, change.args)
  if (item.name === 'generate_image' || item.name === 'generate_video') unverified()
  return guarded(async () => (await target(item, read)).digest)
}

/**
 * Resolve the exact wire arguments without submitting. For unpaid changes compare the reviewed target with
 * the same read used to preserve saved fields. The host binds paid requests to their separately checked quote.
 * @param change - Local proposal. Raw links and provider authorization fields are never accepted.
 * @param read - Account-bound official reader used for project records and version lookup.
 * @param expectedTargetDigest - Required for unpaid changes. Omit for generation, where the host compares quotes.
 * @returns Private provider arguments and, for image references, the host-only version and purpose digest.
 * Include the digest in the approval check. Send only name and args. Never log resolved URLs.
 * @throws {OfficialProductionError} For an unreviewed, changed or unverifiable target.
 */
export async function buildOfficialChangeRequest(change: OfficialChange, read: Read,
  expectedTargetDigest?: string): Promise<Request & { readonly referenceDigest?: string }> {
  const item = prepareOfficialChange(change.name, change.args)
  return guarded(async () => {
    if (item.name === 'generate_image') {
      const { referenceAssetMaterialIds, ...args } = item.args
      if (!referenceAssetMaterialIds) return { name: item.name, args }
      const selected = await versions(read, args.scriptId, referenceAssetMaterialIds, true)
      const referenceDigest = 'sha256:' + stableSha256({ scriptId: args.scriptId, selected })
      return { name: item.name, args: { ...args, imageUrls: selected.map(entry => entry.url) }, referenceDigest }
    }
    if (item.name === 'generate_video') return { name: item.name, args: item.args }
    if (!expectedTargetDigest) unverified()
    const result = await target(item, read)
    if (result.digest !== expectedTargetDigest) throw new OfficialProductionError('JUBIAN_MCP_TARGET_CHANGED')
    return result.request
  })
}
