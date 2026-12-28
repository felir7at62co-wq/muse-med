/**
 * Price one reviewed official generation from fresh, owner-scoped reads. The host
 * owns consent, duplicate prevention, dispatch and reconciliation. No order is sent here.
 */
import { MEDIA_ALLOWED_ORIGINS, seedanceVideoVersion, stableSha256, videoDurationRange } from '@deepseek-ai/dsh-jubian-api'
import type { ReviewedShot } from './official-advisory.ts'
import { projectAssets } from './official-change-target.ts'
import { assertOfficialMaterialRights, OfficialQuoteError } from './official-quote-rights.ts'
import { deniedOfficialProjectAccess, prepareOfficialRead, rejectedOfficialRow } from './official-read.ts'

export { OfficialQuoteError }

type Row = Readonly<Record<string, unknown>>
type Request = { name: string; args: Row }
type Read = (request: Request) => Promise<unknown>
type Scope = { scriptId: number; storyboardId?: number; episodeId?: number }
type Line = { fen: bigint; basis: string; fingerprint: string; images: number; voices: number }

type Issue = ConstructorParameters<typeof OfficialQuoteError>[0]
type Assets = () => Promise<Row[]>

function fail(code: Issue): never {
  throw new OfficialQuoteError(code)
}

function record(value: unknown, issue: Issue): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(issue)
  const row = value as Row
  if (rejectedOfficialRow(row)) fail(issue)
  return row
}

function positive(value: unknown, issue: Issue): number {
  const n = typeof value === 'string' && /^[1-9]\d{0,15}$/u.test(value) ? Number(value) : value
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n <= 0) fail(issue)
  return n
}

function checkScope(data: Row, scope: Scope): void {
  for (const [key, id] of Object.entries({ projectId: scope.scriptId, ...scope })) {
    if (data[key] !== undefined && positive(data[key], 'JUBIAN_MCP_QUOTE_SCOPE') !== id) fail('JUBIAN_MCP_QUOTE_SCOPE')
  }
}

function rows(value: unknown, issue: Issue): Row[] {
  if (!Array.isArray(value)) fail(issue)
  return value.map((entry: unknown) => record(entry, issue))
}

/** Never infer uniqueness from a partial page or the bounded, model-facing summary. */
function entries(data: Row, field: string, issue: Issue): Row[] {
  const list = rows(data[field], issue)
  if (data.total !== list.length || (data.pageNum !== undefined && data.pageNum !== 1)
    || (data.pages !== undefined && data.pages !== 1 && !(data.pages === 0 && !list.length))) fail(issue)
  return list
}

function one(list: Row[], issue: Issue): Row {
  if (list.length !== 1 || !list[0]) fail(issue)
  return list[0]
}

function parseSaved(value: unknown): unknown {
  if (typeof value !== 'string') return value
  if (value.length > 65_536) fail('JUBIAN_MCP_QUOTE_CARD')
  try { return JSON.parse(value) }
  catch (_error) { fail('JUBIAN_MCP_QUOTE_CARD') }
}

/** Ignore short-lived signing parameters. Keep the object path, version and media transformations. */
function resource(value: string): string {
  const url = URL.parse(value)
  if (!url || !MEDIA_ALLOWED_ORIGINS.some(origin => origin === url.origin) || url.username || url.password
    || !value.startsWith(url.origin + '/') || url.hash || url.pathname === '/') fail('JUBIAN_MCP_QUOTE_MATERIAL')
  const signing = /^(?:(?:x-tos-|x-amz-)(?:signature|algorithm|credential|date|expires|security-token|signedheaders)|signature|expires)$/iu
  for (const key of [...url.searchParams.keys()]) if (signing.test(key)) url.searchParams.delete(key)
  return url.href
}

/** Use the actual saved values, including fields added by the provider. Audit timestamps have no purchase semantics. */
function business(value: unknown, depth = 0): unknown {
  if (depth > 32) fail('JUBIAN_MCP_QUOTE_CARD')
  if (Array.isArray(value)) return value.map((item: unknown) => business(item, depth + 1))
  if (value && typeof value === 'object') {
    const audit = /^(?:createBy|createTime|updateBy|updateTime|createdAt|updatedAt|timestamp)$/u
    return Object.fromEntries(Object.entries(value)
      .filter(([key, item]) => item !== undefined && !audit.test(key))
      .map(([key, item]) => [key, /url$/iu.test(key) && typeof item === 'string' && item ? resource(item) : business(item, depth + 1)]))
  }
  if (typeof value === 'number' && (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER)) fail('JUBIAN_MCP_QUOTE_CARD')
  return value
}

const materialError = 'JUBIAN_MCP_QUOTE_MATERIAL'
const linkKeys = ['storyboardMaterialId', 'assetMaterialId', 'materialId', 'materialKey', 'assetId', 'materialAssetId'] as const

function materialUrl(row: Row): string | undefined {
  const value = row.materialUrl ?? row.imageUrl ?? row.videoUrl ?? row.audioUrl ?? row.url
  if (value == null) return undefined
  if (typeof value !== 'string') fail(materialError)
  return resource(value)
}

/** A project asset ID identifies the parent. An attachment needs its own version or stable media object. */
function sameMaterial(item: Row, detail: Row): boolean {
  let linked = false
  for (const key of linkKeys) {
    const left = item[key], right = detail[key]
    if (left == null || right == null) continue
    if ((typeof left !== 'string' && typeof left !== 'number') || (typeof right !== 'string' && typeof right !== 'number')
      || String(left) !== String(right) || !String(left).trim()) return false
    linked = true
  }
  const url = materialUrl(item)
  if (url !== undefined && materialUrl(detail) !== url) return false
  return (linked || url !== undefined) && (item.materialType === undefined || item.materialType === detail.materialType)
    && (item.sortOrder === undefined || item.sortOrder === detail.sortOrder)
}

function checkLinks(embedded: Row[], details: Row[], scope: Scope): void {
  if (embedded.length !== details.length) fail(materialError)
  const used = new Set<Row>()
  for (const item of embedded) {
    checkScope(item, scope)
    assertOfficialMaterialRights(item)
    const detail = one(details.filter(other => sameMaterial(item, other)), materialError)
    if (used.has(detail)) fail(materialError)
    used.add(detail)
  }
}

/** A card may expose a channel subject ID as assetId. Only materialAssetId names its numeric parent in that case. */
function projectVersion(assets: Row[], detail: Row, scope: Scope): Row {
  const id = positive(detail.materialAssetId ?? detail.assetId, materialError)
  const asset = one(assets.filter(row => String(row.assetId) === String(id)), materialError)
  checkScope(asset, { scriptId: scope.scriptId })
  assertOfficialMaterialRights(asset)
  const kind = asset.assetType === 4 ? 'audio' : 'image'
  if (asset.scriptId == null || typeof asset.assetType !== 'number' || ![1, 2, 3, 4].includes(asset.assetType)
    || detail.materialType !== kind) fail(materialError)
  const saved = materialUrl(detail)
  const version = one(rows(asset.materials, materialError).filter(item => detail.assetMaterialId != null
    ? positive(item.assetMaterialId, materialError) === positive(detail.assetMaterialId, materialError)
    : saved !== undefined && typeof item.assetUrl === 'string' && resource(item.assetUrl) === saved), materialError)
  checkScope(version, { scriptId: scope.scriptId })
  assertOfficialMaterialRights(version)
  const assetMaterialId = positive(version.assetMaterialId, materialError)
  if (typeof version.assetUrl !== 'string' || (version.assetId !== undefined && positive(version.assetId, materialError) !== id)
    || (version.materialType !== undefined && version.materialType !== kind)) fail(materialError)
  const address = resource(version.assetUrl)
  const extension = kind === 'image' ? /\.(?:png|jpe?g)$/iu : /\.(?:mp3|wav|ogg|flac|aac)$/iu
  if (!extension.test(new URL(address).pathname) || (saved !== undefined && saved !== address)) fail(materialError)
  const registration: Record<string, unknown> = {}
  for (const key of ['hsAssetId', 'extAssetId', 'extGroupId']) {
    const current = version[key] ?? asset[key]
    const bound = key === 'hsAssetId' && detail.materialAssetId != null ? detail.assetId : detail[key]
    if (current != null && bound != null && current !== bound) fail(materialError)
    if (current != null) registration[key] = current
  }
  return { ...detail, materialAssetId: id, assetMaterialId, version, assetType: asset.assetType, registration }
}

/** The official sort index restarts at one for each of image, video and audio. */
async function attachments(read: Read, scope: Scope, card: Row, config: Row, assets: Assets): Promise<Row[]> {
  const data = record(await read(prepareOfficialRead('list_storyboard_materials', { storyboardId: scope.storyboardId })), materialError)
  checkScope(data, scope)
  if (data.scriptId === undefined || data.storyboardId === undefined) fail(materialError)
  const details = entries(data, 'materials', materialError)
  const types = ['image', 'video', 'audio']
  const ids = new Set<number>(), keys = new Set<string>()
  const group = (item: Row) => typeof item.materialType === 'string' ? types.indexOf(item.materialType) : -1
  for (const item of details) {
    checkScope(item, scope)
    assertOfficialMaterialRights(item)
    const id = positive(item.storyboardMaterialId, materialError)
    if (ids.has(id) || group(item) < 0) fail(materialError)
    ids.add(id)
    positive(item.sortOrder, materialError)
    if (item.assetMaterialId != null) positive(item.assetMaterialId, materialError)
    else if (!materialUrl(item)) fail(materialError)
    if (item.materialKey != null) {
      if (typeof item.materialKey !== 'string' || !item.materialKey.trim() || keys.has(item.materialKey)) fail(materialError)
      keys.add(item.materialKey)
    }
  }
  details.sort((a, b) => group(a) - group(b) || Number(a.sortOrder) - Number(b.sortOrder))
  const counts = new Map<unknown, number>()
  for (const item of details) {
    const index = (counts.get(item.materialType) ?? 0) + 1
    if (Number(item.sortOrder) !== index) fail(materialError)
    counts.set(item.materialType, index)
  }
  const images = counts.get('image') ?? 0
  if ((config.genType === 1 && images !== 1) || (config.genType === 2 && images !== 2)
    || (config.genType === 3 && !images) || (config.genType === 4 && details.length)) fail(materialError)
  // Resolve URL-only links first. The saved card can name a different version of the same parent.
  const project = details.length ? await assets() : []
  const resolved = details.map(item => projectVersion(project, item, scope))
  checkLinks(rows(card.materials, materialError), resolved, scope)
  if (config.materialList != null) {
    const saved = rows(parseSaved(config.materialList), materialError)
    if (saved.length) checkLinks(saved, resolved, scope)
  }
  return resolved
}

async function readCard(read: Read, scriptId: number, storyboardId: number, episode?: unknown) {
  const data = record(await read(prepareOfficialRead('list_storyboards', { scriptId, storyboardId })), 'JUBIAN_MCP_QUOTE_SCOPE')
  const card = one(entries(data, 'storyboards', 'JUBIAN_MCP_QUOTE_SCOPE'), 'JUBIAN_MCP_QUOTE_SCOPE')
  const episodeId = positive(card.episodeId, 'JUBIAN_MCP_QUOTE_SCOPE')
  const scope = { scriptId, storyboardId, episodeId }
  checkScope(data, scope)
  checkScope(card, scope)
  if (card.scriptId === undefined || card.storyboardId === undefined || (episode !== undefined && episodeId !== episode)) {
    fail('JUBIAN_MCP_QUOTE_SCOPE')
  }
  return { card, scope }
}

const tariffError = 'JUBIAN_MCP_QUOTE_TARIFF'
const specError = 'JUBIAN_MCP_QUOTE_SPEC'
const durationError = 'JUBIAN_MCP_QUOTE_DURATION'
const balanceError = 'JUBIAN_MCP_QUOTE_BALANCE'

/** Exact arithmetic for the same decimal precision as the read-only account view. */
const scale = 10n ** 16n
function money(value: unknown, issue: Issue): bigint {
  if (typeof value !== 'string' && !(typeof value === 'number' && value <= Number.MAX_SAFE_INTEGER)) fail(issue)
  const amount = String(value)
  if (!/^\d{1,24}(?:\.\d{1,16})?$/u.test(amount)) fail(issue)
  const [whole = '', fraction = ''] = amount.split('.')
  return BigInt(whole + fraction.padEnd(16, '0'))
}

function yuan(amount: bigint): string {
  const fraction = String(amount % scale).padStart(16, '0').replace(/0+$/u, '')
  return String(amount / scale) + '.' + fraction.padEnd(2, '0')
}

function ceil(n: bigint, d: bigint): bigint {
  return (n + d - 1n) / d
}

function videoLimits(rate: Row, spec: Row, modelId: string, config: Row, seconds: number): boolean {
  let upperBound = false
  for (const row of [rate, spec]) {
    for (const field of ['maxDuration', 'maxDurationSeconds']) {
      if (row[field] == null) continue
      if (seconds > positive(row[field], durationError)) fail(durationError)
      upperBound = true
    }
    for (const field of ['minDuration', 'minDurationSeconds']) {
      if (row[field] != null && seconds < positive(row[field], durationError)) fail(durationError)
    }
    for (const choices of [row.durations, row.durationList]) {
      if (choices == null) continue
      if (!Array.isArray(choices) || !choices.map((v: unknown) => positive(v, durationError)).includes(seconds)) fail(durationError)
      upperBound = true
    }
    if (row.duration != null) {
      if (positive(row.duration, durationError) !== seconds) fail(durationError)
      upperBound = true
    }
    if (row.genType !== undefined && row.genType !== config.genType) fail(specError)
    if (row.genTypes !== undefined) {
      const op = one(rows(row.genTypes, specError).filter(item => item.type === config.genType), specError)
      if ((op.modelId !== undefined && op.modelId !== modelId) || (config.modelGenerationTypeId != null
        && positive(op.id, specError) !== positive(config.modelGenerationTypeId, specError))) fail(specError)
    }
  }
  // A live channel limit can be stricter than the range known for that model family.
  const range = videoDurationRange(modelId)
  if (range && (seconds < range.minimum || seconds > range.maximum)) fail(durationError)
  return upperBound || range !== null
}

function safeCode(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-z0-9_-]{1,64}(?:\.[0-9][a-z0-9_-]{0,32})*$/iu.test(value)
    || value.length > 80 || /^(?:sk-|token|secret|password|authorization|api[-_]?key)|[a-z0-9]{28}/iu.test(value)) fail(tariffError)
  return value
}

/** Use a provider code or one of the observed names. Never quote arbitrary catalogue prose in the confirmation. */
function platformLabel(rate: Row, config: Row): string {
  const platform = rate.platformId ?? config.platformId
  if (platform !== undefined) return safeCode(platform)
  const names = ['福州欢畅', '酷爱AI', '多元探索（grok）', '智链AI', '方舟', '羽点']
  if (typeof rate.platformName === 'string' && names.includes(rate.platformName)) return rate.platformName
  if (typeof rate.platformName !== 'string' || !rate.platformName.trim()) fail(tariffError)
  return '平台名摘要 ' + stableSha256(rate.platformName).slice(0, 12)
}

async function catalogue(read: Read, config: Row, scope: Scope, video: boolean) {
  const { ratio, resolution } = config
  if (typeof ratio !== 'string' || typeof resolution !== 'string' || !/^(?:[1-9]\d{1,3}p|(?:1|1\.5|2|4)K)$/iu.test(resolution)) fail(specError)
  const standardId = positive(config.standardId, tariffError)
  const type = video ? 1 : 2
  const filter = video ? { modelType: type, modelId: config.modelId } : { modelType: type }
  const data = record(await read(prepareOfficialRead('list_charge_standards', filter)), tariffError)
  checkScope(data, scope)
  const rate = one(entries(data, 'models', tariffError).filter(row => positive(row.standardId, tariffError) === standardId), tariffError)
  const modelId = safeCode(rate.modelId)
  checkScope(rate, scope)
  if (video && config.modelId !== modelId) fail(tariffError)
  for (const row of [data, rate]) {
    if ((row.modelType !== undefined && row.modelType !== type)
      || (row.modelTypeDesc !== undefined && row.modelTypeDesc !== (video ? '视频' : '图片'))
      || (row.modelId !== undefined && row.modelId !== modelId)
      || (row.standardId !== undefined && positive(row.standardId, tariffError) !== standardId)) fail(tariffError)
  }
  if (rate.platformId != null && config.platformId != null && rate.platformId !== config.platformId) fail(tariffError)
  if (rate.unitPrice == null || rate.unit == null || rate.unitDivisor == null || money(rate.unitPrice, tariffError) <= 0n) fail(tariffError)
  const requested = { standardId, ratio, resolution, pageNum: 1, pageSize: 50 }
  const page = record(await read(prepareOfficialRead('list_video_standards', requested)), specError)
  const list = entries(page, 'standards', specError)
  const specIds = new Set<number>()
  for (const row of [page, ...list]) {
    checkScope(row, scope)
    if ((row.standardId !== undefined && positive(row.standardId, specError) !== standardId)
      || (row.modelId !== undefined && row.modelId !== modelId)
      || (row.resolution !== undefined && row.resolution !== resolution) || (row.ratio !== undefined && row.ratio !== ratio)
      || (row.platformId != null && row.platformId !== (rate.platformId ?? config.platformId))) fail(specError)
    if (row === page) continue
    const id = positive(row.videoStandardId, specError)
    if (specIds.has(id) || row.modelId !== modelId || row.ratio !== ratio || row.resolution !== resolution) fail(specError)
    specIds.add(id)
  }
  const quality = config.quality
  const spec = one(list.filter(row => (!video || positive(row.videoStandardId, specError) === positive(config.videoStandardId, specError))
    && (quality == null || quality === row.quality)), specError)
  if (spec.unitPrice != null && money(spec.unitPrice, tariffError) !== money(rate.unitPrice, tariffError)) fail(tariffError)
  if (spec.price != null && money(spec.price, tariffError) !== money(rate.unitPrice, tariffError)) fail(tariffError)
  if ((spec.unit != null && rate.unit !== spec.unit) || (spec.unitDivisor != null
    && money(spec.unitDivisor, tariffError) !== money(rate.unitDivisor, tariffError))) fail(tariffError)
  const platform = platformLabel(rate, config)
  return { rate, spec, modelId, standardId, specId: positive(spec.videoStandardId, specError), platform, resolution, ratio }
}

type Selection = Awaited<ReturnType<typeof catalogue>>

/** Seedance's recorded formula includes the first frame. Pixel count cannot be reconstructed from "720p". */
function usage(offer: Selection, seconds: number, inputs: Row[]) {
  const { rate, spec, modelId } = offer
  const divisor = money(rate.unitDivisor, tariffError)
  const unit = rate.unit
  if (divisor === scale && (unit === '元/条' || unit === '条')) return { amount: 1n, divisor, note: '元/条' }
  if (divisor === scale && !seconds && (unit === '元/张' || unit === '张')) return { amount: 1n, divisor, note: '元/张' }
  if (divisor === scale && seconds && (unit === '元/秒' || unit === '秒')) return { amount: BigInt(seconds), divisor, note: '元/秒' }
  if (unit !== '元/百万tokens' || divisor !== 1_000_000n * scale) fail(tariffError)
  const issue = 'JUBIAN_MCP_QUOTE_USAGE'
  if (!seconds || !seedanceVideoVersion(modelId) || spec.ratio === 'adaptive' || spec.frames !== 24
    || inputs.some(row => row.materialType === 'video')) fail(issue)
  const width = positive(spec.width, issue), height = positive(spec.height, issue)
  const tokens = ceil(BigInt(width) * BigInt(height) * (BigInt(seconds) * 24n + 1n), 1024n)
  return { amount: tokens, divisor, note: `元/百万tokens，${width}×${height}，24 帧/秒，每条约 ${String(tokens)} tokens` }
}

function line(offer: Selection, scope: Scope, config: Row, inputs: Row[], seconds: number, count: number, target: unknown): Line {
  const { rate, spec, modelId, standardId, specId } = offer
  const knownLimit = !seconds || videoLimits(rate, spec, modelId, config, seconds)
  const { amount, divisor, note } = usage(offer, seconds, inputs)
  const price = money(rate.unitPrice, tariffError)
  const fen = ceil(price * amount * BigInt(count) * 100n, divisor)
  const source = `${modelId}（${offer.platform}），${offer.resolution} ${offer.ratio}，收费行 ${standardId}，规格 ${specId}`
  const part = scope.storyboardId ? `分镜 ${scope.storyboardId}，` : ''
  const length = seconds ? `${seconds} 秒 × ${count} 条` + (knownLimit ? '' : '（时长上限未公布）') : `${count} 张`
  const basis = part + source + '，' + yuan(price) + ' ' + note + '，' + length + '，约 ' + yuan(fen * scale / 100n) + ' 元'
  const fingerprint = stableSha256(business({ scope, config, inputs, target, rate, spec, count, seconds, fen: String(fen) }))
  const images = seconds ? inputs.filter(item => item.materialType === 'image').length
    : Array.isArray(config.imageUrls) ? config.imageUrls.length : 0
  return { fen, basis, fingerprint, images, voices: inputs.filter(item => item.materialType === 'audio').length }
}

/** Only the separately matched project materials can provide a source file or an existing voice or likeness. */
function checkSavedSources(config: Row): void {
  assertOfficialMaterialRights(config)
  for (const [key, value] of Object.entries(config)) {
    if (value == null || value === '' || value === false || (Array.isArray(value) && !value.length)) continue
    if (key === 'materialList' || /^(?:voice|portrait)(?:Authorized|Status)$/u.test(key)) continue
    if (/(?:url|uri|file|base64|voice|portrait|speaker|timbre|faceid|reference|clone)/iu.test(key)
      || (typeof value === 'string' && /:\/\/|data:(?:image|audio|video)|\bbase64,/iu.test(value))
      || typeof value === 'object') fail('JUBIAN_MCP_QUOTE_RIGHTS')
  }
}

async function videoLine(read: Read, scriptId: number, storyboardId: number, assets: Assets,
  observe?: (shot: ReviewedShot) => void): Promise<Line> {
  const { card, scope } = await readCard(read, scriptId, storyboardId)
  const config = record(parseSaved(card.modelConfig), 'JUBIAN_MCP_QUOTE_CARD')
  checkScope(config, scope)
  if (typeof config.prompt !== 'string' || !config.prompt.trim() || typeof config.modelId !== 'string' || !config.modelId.trim()
    || typeof config.ratio !== 'string' || typeof config.resolution !== 'string'
    || ![1, 2, 3, 4].some(type => config.genType === type)
    || [config.backupModelList, config.backupModelIds].some(value => value != null && (!Array.isArray(value) || value.length > 0))) {
    fail('JUBIAN_MCP_QUOTE_CARD')
  }
  const seconds = positive(config.duration, durationError)
  checkSavedSources(config)
  const count = positive(config.genNum, 'JUBIAN_MCP_QUOTE_CARD')
  positive(config.standardId, tariffError)
  positive(config.videoStandardId, specError)
  const inputs = await attachments(read, scope, card, config, assets)
  const offer = await catalogue(read, config, scope, true)
  const item = line(offer, scope, config, inputs, seconds, count, {
    storyboardName: card.storyboardName, sortOrder: card.sortOrder, prompt: card.prompt,
  })
  // Only the saved display ordinal, never its database ID, can scope local scene references.
  const number = card.episodeCount
  observe?.({ storyboardId, prompt: config.prompt, hasAudio: item.voices > 0,
    ...(typeof number === 'number' && Number.isSafeInteger(number) && number > 0 ? { episodeNumber: number } : {}) })
  return item
}

async function imageLine(read: Read, scriptId: number, args: Row, project: Row): Promise<Line> {
  const count = args.genNum === undefined ? 1 : positive(args.genNum, 'INVALID_ARGS')
  const style = args.style === undefined ? project.scriptStyle : args.style
  if (typeof style !== 'number' || !Number.isInteger(style) || style < 0 || style > 6) fail('JUBIAN_MCP_QUOTE_CARD')
  if (count > 15 || typeof args.prompt !== 'string' || !args.prompt.trim() || typeof args.ratio !== 'string'
    || typeof args.resolution !== 'string') fail('INVALID_ARGS')
  const urls = args.imageUrls ?? []
  if (!Array.isArray(urls)) fail(materialError)
  const images = urls.map((item: unknown) => typeof item === 'string' && /\.(?:png|jpe?g)$/iu.test(item) ? resource(item) : fail(materialError))
  if (images.length > 12 || new Set(images).size !== images.length) fail(materialError)
  const config = { ...args, style, imageUrls: images }
  const { card, scope } = args.scene === 'storyboard'
    ? await readCard(read, scriptId, positive(args.storyboardId, 'INVALID_ARGS'), args.episodeId)
    : { card: null, scope: { scriptId } }
  const offer = await catalogue(read, config, scope, false)
  if (count > 1 && /mid[-_ ]?journey|nano[-_ ]?banana/iu.test(offer.modelId + ' ' + String(offer.rate.modelName))) fail(specError)
  return line(offer, scope, config, [], 0, count, card)
}

async function readProject(scriptId: number, read: Read, access: 'read' | 'write'): Promise<Row> {
  const project = record(await read(prepareOfficialRead('get_script_detail', { scriptId })), 'JUBIAN_MCP_QUOTE_SCOPE')
  if (project.scriptId === undefined && project.projectId === undefined) fail('JUBIAN_MCP_QUOTE_SCOPE')
  checkScope(project, { scriptId })
  if (deniedOfficialProjectAccess(project, access)) fail('JUBIAN_MCP_QUOTE_PERMISSION')
  return project
}

/** API payers and project creators can differ. Without a payer ID, visibility remains bound to the key. */
function payerOf(data: Row): string | null {
  if (data.userId == null) return null
  if (typeof data.userId === 'string' && /^[1-9][0-9]{0,39}$/u.test(data.userId)) return data.userId
  return String(positive(data.userId, balanceError))
}

/**
 * Verify who may inspect a prior claim without pricing or authorizing another purchase.
 * @param scriptId - Project in the exact saved request.
 * @param read - Approved owner-scoped reads for this invocation.
 * @returns The current payer ID for a host-only visibility check, or null for key binding.
 */
export async function readOfficialReceiptPayer(scriptId: unknown, read: Read): Promise<string | null> {
  await readProject(positive(scriptId, 'INVALID_ARGS'), read, 'read')
  return payerOf(record(await read(prepareOfficialRead('get_balance', {})), balanceError))
}

async function funds(read: Read, fen: bigint) {
  const data = record(await read(prepareOfficialRead('get_balance', {})), balanceError)
  const available = money(data.availableAmount, balanceError)
  if (data.remainingAmount !== undefined) {
    const withheld = data.withholdAmount === undefined ? 0n : money(data.withholdAmount, balanceError)
    if (money(data.remainingAmount, balanceError) - withheld < available) fail(balanceError)
  }
  if (available * 100n < fen * scale) fail('JUBIAN_MCP_QUOTE_FUNDS')
  return { balanceCny: yuan(available), payerId: payerOf(data) }
}

/**
 * Compute a local CNY estimate. Repeat from fresh reads after consent and compare the fingerprint before dispatch.
 * @param request - Validated generate_video or generate_image request, including any references resolved by the host.
 * @param read - Owner-bound, revalidated MCP read returning unwrapped data. A rejection stops all remaining lookups.
 * @param observe - Local preview collector for verified video inputs. Omitted during submission.
 * @returns The estimate, basis, digest, label, balance and rights notice. The optional payer ID is for host-only receipt isolation.
 * @throws {OfficialQuoteError} If a target, price, input, specification or sufficient balance cannot be confirmed.
 */
export async function quoteOfficialGeneration(request: Request, read: Read, observe?: (shot: ReviewedShot) => void): Promise<{
  estimateCny: string
  basis: string
  fingerprint: string
  label: string
  balanceCny: string
  payerId: string | null
  rightsNotice: string
}> {
  const { name, args } = request
  const video = name === 'generate_video'
  if (!video && (name !== 'generate_image' || (args.scene !== 'workflow' && args.scene !== 'storyboard'))) fail('INVALID_ARGS')
  const scriptId = positive(args.scriptId, 'INVALID_ARGS')
  const ids = video && Array.isArray(args.storyboardIds)
    ? args.storyboardIds.map((item: unknown) => positive(item, 'INVALID_ARGS')) : []
  if (video && (!ids.length || ids.length > 50 || ids.length !== new Set(ids).size)) fail('INVALID_ARGS')
  const project = await readProject(scriptId, read, 'write')
  const lines: Line[] = []
  if (video) {
    let versions: Promise<Row[]> | undefined
    const assets = () => versions ??= projectAssets(read, scriptId)
    for (const id of ids) lines.push(await videoLine(read, scriptId, id, assets, observe))
  } else lines.push(await imageLine(read, scriptId, args, project))
  const total = lines.reduce((sum, entry) => sum + entry.fen, 0n)
  if (total <= 0n || total > BigInt(Number.MAX_SAFE_INTEGER)) fail(tariffError)
  const { balanceCny, payerId } = await funds(read, total)
  const estimateCny = yuan(total * scale / 100n)
  const fingerprint = stableSha256({
    source: 'jubian-official', name, scriptId, payerId, estimateCny, items: lines.map(entry => entry.fingerprint),
  })
  const label = `剧变项目 ${scriptId} · ` + (video ? `${ids.length} 张分镜生成视频` : args.scene === 'workflow' ? '生成资产图' : '分镜融合生图')
  const basis = lines.map(entry => entry.basis).join('\n') + '。逐项向上取整到分。平台未承诺费用上限，实扣以剧变结算为准。'
  const images = lines.reduce((sum, entry) => sum + entry.images, 0)
  const voices = lines.reduce((sum, entry) => sum + entry.voices, 0)
  const rightsNotice = images || voices ? `本次引用项目图片 ${images} 次、声音 ${voices} 次。请确认已取得相关素材、肖像和声音的本次使用授权。`
    : '本次未挂载参考素材。请确认已取得本次创作所需授权。'
  return { estimateCny, basis, fingerprint, label, balanceCny, payerId, rightsNotice }
}
