/**
 * Publish one uploaded image so a storyboard card and a video can use it the way they use an image 剧变 generated itself.
 *
 * Binding an image and submitting a video both require the asset's cast version in the project's version list to carry
 * `isUsed=1`, an `Active` hosting status with a hosting ID, the same URL as its asset, and consistent channel IDs. 剧变 sets these on its own
 * generations. An uploaded image gets them here, in the order 剧变's own asset page uses:
 * - a new image asset is registered (`POST /aigc/asset`, `isLocal: 1`), or the image is added as a version of an existing
 *   asset (`POST /aigc/material` with the asset's hosting group);
 * - the asset's version list is read until 剧变's hosting review marks the version `Active` or `Failed`;
 * - the version is confirmed as cast (`GET /aigc/material/confirm/{id}`);
 * - the project's version list and the asset are read back with the same rule the batch production library applies.
 * Every write goes through the write ledger under a stable key, so a repeated call replays instead of writing twice. No
 * step generates anything or costs money.
 *
 * @module
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { JubianError, type JubianClient, type JubianLedger } from '@deepseek-ai/dsh-jubian'
import { resolveMaterialChannelIds, responseRecords, trustedSubjectId, wireText } from '@deepseek-ai/dsh-jubian-api'
import { registerImageAsset, type AssetRegistrationScanOptions } from './asset-register.ts'
import { productionRows } from './project-inventory.ts'
import { bodyHash, need, requireKey, writeUnderLedger } from './write.ts'

type Row = Record<string, unknown>

type ImageIdentity = Pick<AssetPublishRequest, 'scriptId' | 'assetType' | 'url'>

/** An exact previously published image to make the version in use. */
export interface AssetVersionSelection extends ImageIdentity {
  readonly assetId: number
  readonly materialId: number
  readonly castingKey: string
}

/** One uploaded image to publish into one project's asset library. */
export interface AssetPublishRequest {
  readonly scriptId: number
  /** 1 character, 2 scene, 3 prop. */
  readonly assetType: 1 | 2 | 3
  readonly name: string
  /** The uploaded HTTPS image. */
  readonly url: string
  /** An image asset of the same project and type this image becomes a version of; absent, a new asset is made. */
  readonly parentAssetId?: number | undefined
  /** Stable key of this publication; the cast confirmation uses `<key>-confirm`. */
  readonly key: string
}

/**
 * `matchable`: a storyboard card and a video can use the version now. `hosting`: 剧变's hosting review or cast flag is not
 * there yet, or the generation channel IDs need verification. Calling again with the same request continues without
 * writing twice. `refused`: 剧变 refused the image or the asset does not fit; the reason says which.
 */
export type AssetPublishState = 'matchable' | 'hosting' | 'refused'

/** Where one publication stands, with every ID a trace record needs. */
export interface AssetPublication {
  readonly state: AssetPublishState
  readonly scriptId: number
  /** The 剧变 image asset the version belongs to. */
  readonly assetId: number | null
  /** The version's ID in the asset's version list; cast confirmation takes it. */
  readonly materialId: number | null
  /** The version's hosting ID; storyboard cards reference the image by it. */
  readonly hsAssetId: string | null
  /** For `hosting` and `refused`, why, in Chinese written by this package; 剧变's own text is never copied. */
  readonly reason?: string | undefined
}

/** How a publication reads, waits and registers. */
export interface AssetPublishOptions {
  /** Complete inventory bounds of a new asset's registration. */
  readonly scan: AssetRegistrationScanOptions
  /** Page bounds of the readback of the project's version list. */
  readonly inventory: { readonly pageSize: number; readonly pageLimit: number }
  /** How long one call waits for the hosting review before answering `hosting`, in milliseconds. */
  readonly waitMs: number
  /** Interval between reads of the asset's version list, in milliseconds. */
  readonly pollMs: number
  readonly signal?: AbortSignal | undefined
  /** The registration of a new asset; `registerImageAsset` when not given. */
  readonly register?: typeof registerImageAsset | undefined
  /** The Host's durable key for confirming this selection. Tool publications use a suffix of the publication key. */
  readonly castingKey?: string | undefined
}

/**
 * Validate and resolve publication timing and batch limits.
 * @param config - Deployment wait, poll interval, batch size and concurrency; absent fields use 120000 ms, 3000 ms, 20 and 3.
 * @returns Validated settings.
 * @throws {JubianError} `INVALID_ARGUMENT` when the wait is not 0–600000 ms, the poll interval not 500–60000 ms, the batch size
 *   not 1–100 or the concurrency not 1–8.
 */
export function resolveAssetPublishSettings(config: {
  assetPublishWaitMs?: number
  assetPublishPollMs?: number
  assetPublishBatchMaxItems?: number
  assetPublishBatchConcurrency?: number
} = {}):
{ waitMs: number; pollMs: number; maxItems: number; concurrency: number } {
  const waitMs = config.assetPublishWaitMs ?? 120_000, pollMs = config.assetPublishPollMs ?? 3_000
  const maxItems = config.assetPublishBatchMaxItems ?? 20, concurrency = config.assetPublishBatchConcurrency ?? 3
  const within = (value: number, low: number, high: number): boolean => Number.isSafeInteger(value) && value >= low && value <= high
  if (!within(waitMs, 0, 600_000) || !within(pollMs, 500, 60_000) || !within(maxItems, 1, 100) || !within(concurrency, 1, 8)) {
    throw new JubianError('INVALID_ARGUMENT', 'assetPublishWaitMs must be 0..600000, assetPublishPollMs 500..60000, '
      + 'assetPublishBatchMaxItems 1..100 and assetPublishBatchConcurrency 1..8')
  }
  return { waitMs, pollMs, maxItems, concurrency }
}

function record(value: unknown): Row | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : undefined
}

function positive(value: unknown): number | null {
  const number = typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : value
  return typeof number === 'number' && Number.isSafeInteger(number) && number > 0 ? number : null
}

const hostingOf = (row: Row): string => (wireText(row.hsAssetStatus) ?? '').trim().toLowerCase()

/** Read one image asset and check it can take a version of this request. */
async function parentOf(client: JubianClient, request: ImageIdentity, assetId: number, signal?: AbortSignal): Promise<Row> {
  const answer = await client.request({ method: 'GET', path: `/aigc/asset/${assetId}`, ...(signal === undefined ? {} : { signal }) })
  const parent = record(answer.data)
  if (parent === undefined || positive(parent.id) !== assetId) {
    throw new JubianError('CONTRACT_CHANGED', `剧变没有读回资产 ${assetId}`)
  }
  if (positive(parent.scriptId) !== request.scriptId) throw new JubianError('INVALID_ARGUMENT', `资产 ${assetId} 不属于项目 ${request.scriptId}`)
  if (Number(parent.assetType) !== request.assetType) throw new JubianError('INVALID_ARGUMENT', `资产 ${assetId} 的类别和这张图的类别不同`)
  if (String(parent.delFlag) !== '0') throw new JubianError('INVALID_ARGUMENT', `资产 ${assetId} 已在剧变删除`)
  return parent
}

/** The asset's version whose image is this URL, when the version list holds exactly one. */
async function versionOf(client: JubianClient, scriptId: number, assetId: number, url: string, signal?: AbortSignal, materialId?: number):
Promise<Row | undefined> {
  const answer = await client.request({ method: 'GET',
    path: `/aigc/material/getGeneratedImageByAssetId?assetId=${assetId}`, ...(signal === undefined ? {} : { signal }) })
  const rows = responseRecords(answer.data)
  if (rows.some(row => (row.assetId !== undefined && positive(row.assetId) !== assetId)
    || (row.scriptId !== undefined && positive(row.scriptId) !== scriptId))) {
    throw new JubianError('CONTRACT_CHANGED', `资产 ${assetId} 的版本列表含有其他资产或项目的记录`)
  }
  const candidates = materialId === undefined ? rows : rows.filter(row => positive(row.id ?? row.materialId) === materialId)
  const matches = candidates.filter(row => (row.assetUrl ?? row.url ?? row.materialUrl) === url)
  if (matches.length > 1 || (materialId !== undefined && candidates.length > 1)) {
    throw new JubianError('CONTRACT_CHANGED', `资产 ${assetId} 有多个版本是同一张图`)
  }
  if (materialId !== undefined && candidates.length === 1 && matches.length === 0) {
    throw new JubianError('CONTRACT_CHANGED', `资产 ${assetId} 的已保存版本 ${materialId} 已指向另一张图`)
  }
  return matches[0]
}

/** Claim one existing-asset version under the ledger writer lock before dispatch. */
async function reservePublicationTarget(ledger: JubianLedger, scriptId: number, assetId: number, url: string, key: string): Promise<void> {
  const target = bodyHash({ scriptId, assetId, url }).slice('sha256:'.length)
  const path = join(ledger.root, 'asset-publication-targets', `${target}.v1`)
  const marker = `${bodyHash({ key })}\n`
  const existing = await readFile(path, 'utf8').catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw new JubianError('CONTRACT_CHANGED', '无法读取发布记录，请保留原发布 key 并核对账本')
  })
  if (existing === marker) return
  if (existing !== undefined) {
    throw new JubianError('INVALID_ARGUMENT', `资产 ${assetId} 的这张图已有发布记录，请沿用原发布 key 核对`)
  }
  await writeFileAtomic(path, marker, { mode: 0o600, dirMode: 0o700 })
}

/**
 * Publish one uploaded image so storyboard cards and videos can use it.
 * @param client - Authenticated 剧变 transport.
 * @param ledger - Write ledger; every write is recorded under the request's key before it is sent.
 * @param request - The project, the type, the name, the uploaded URL, an optional existing asset and the stable key.
 * @param options - Inventory bounds, hosting-review timing and cancellation.
 * @returns Where the publication stands, with the asset, version and hosting IDs found so far.
 * @throws {JubianError} `INVALID_ARGUMENT` when the request or the existing asset does not fit, `CONTRACT_CHANGED` when 剧变's
 *   answers cannot be read, and the transport's codes when 剧变 cannot be reached.
 */
export async function publishImageAsset(client: JubianClient, ledger: JubianLedger, request: AssetPublishRequest,
  options: AssetPublishOptions): Promise<AssetPublication> {
  const key = requireKey(request.key), { scriptId, url } = request, signal = options.signal
  const cancellation = signal === undefined ? {} : { signal }
  const castingKey = requireKey(options.castingKey ?? `${key}-confirm`)
  signal?.throwIfAborted()
  let assetId: number
  if (request.parentAssetId === undefined) {
    const registered = await (options.register ?? registerImageAsset)(client, ledger, { script_id: scriptId,
      asset_type: request.assetType, asset_name: request.name, asset_url: url, idempotency_key: key }, options.scan)
    const created = positive(registered['created_asset_id'])
    if (registered['status'] !== 'verified' || created === null) {
      return { state: 'refused', scriptId, assetId: null, materialId: null, hsAssetId: null,
        reason: '登记后没有读回唯一的新资产；用原来的 key 再查一次，不要换 key 重新登记' }
    }
    assetId = created
  } else {
    assetId = request.parentAssetId
    const parent = await parentOf(client, request, assetId, signal)
    if (await ledger.find(key) === undefined && await versionOf(client, scriptId, assetId, url, signal) !== undefined
      && await ledger.find(key) === undefined) {
      throw new JubianError('INVALID_ARGUMENT', `资产 ${assetId} 已存在这张图的版本，请核对原发布 key`)
    }
    await writeUnderLedger(client, ledger, key, 'asset_register', () => ({ scriptId, assetId, assetName: request.name,
      assetUrl: url, hsGroupId: wireText(parent.groupId) ?? null, hsAssetType: 'Image' }),
    async body => await client.request({ method: 'POST', path: '/aigc/material', body: need(body), ...cancellation }),
    undefined, { scriptId, verifyReplayBody: true, beforeReserve: async () => {
      signal?.throwIfAborted()
      await reservePublicationTarget(ledger, scriptId, assetId, url, key)
      signal?.throwIfAborted()
    } })
  }
  return await confirmImageVersion(client, ledger, request, assetId, castingKey, options)
}

/**
 * Make a previously published material the version in use and verify its current provider state.
 * @param client - Authenticated 剧变 transport.
 * @param ledger - Ledger for the selected version's confirmation.
 * @param request - Saved project, category, asset, material and URL with this selection's confirmation key.
 * @param options - Inventory bounds, review timing and cancellation.
 * @returns The exact version's verified state, or the reason it still needs confirmation.
 */
export async function selectImageAssetVersion(client: JubianClient, ledger: JubianLedger, request: AssetVersionSelection,
  options: AssetPublishOptions): Promise<AssetPublication> {
  const key = requireKey(request.castingKey)
  options.signal?.throwIfAborted()
  await parentOf(client, request, request.assetId, options.signal)
  return await confirmImageVersion(client, ledger, request, request.assetId, key, options, request.materialId)
}

async function confirmImageVersion(client: JubianClient, ledger: JubianLedger, identity: ImageIdentity, assetId: number,
  castingKey: string, options: AssetPublishOptions, savedMaterialId?: number): Promise<AssetPublication> {
  const { scriptId, url } = identity, { signal } = options
  const cancellation = signal === undefined ? {} : { signal }
  const waiting = (reason: string, row?: Row): AssetPublication => ({ state: 'hosting', scriptId, assetId,
    materialId: row === undefined ? savedMaterialId ?? null : positive(row.id ?? row.materialId),
    hsAssetId: row === undefined ? null : String(trustedSubjectId(row.hsAssetId) ?? '') || null, reason })
  const deadline = Date.now() + options.waitMs
  let version: Row
  for (;;) {
    signal?.throwIfAborted()
    const found = await versionOf(client, scriptId, assetId, url, signal, savedMaterialId)
    const hosting = found === undefined ? '' : hostingOf(found)
    if (found !== undefined && hosting === 'failed') {
      return { state: 'refused', scriptId, assetId, materialId: positive(found.id ?? found.materialId), hsAssetId: null,
        reason: '剧变素材库的审核没有通过这张图；换一张图再传' }
    }
    if (found !== undefined && hosting === 'active' && trustedSubjectId(found.hsAssetId) !== null) { version = found; break }
    if (Date.now() >= deadline) {
      return waiting(found === undefined ? '剧变还没有列出这个版本；稍后用同一个 key 再发一次'
        : '剧变素材库还在审核这张图；稍后用同一个 key 再发一次', found)
    }
    await delay(options.pollMs, undefined, signal === undefined ? {} : { signal })
  }
  const materialId = positive(version.id ?? version.materialId)
  if (materialId === null) throw new JubianError('CONTRACT_CHANGED', `资产 ${assetId} 的版本没有编号`)
  const path = `/aigc/material/confirm/${materialId}`, isUsed = wireText(version.isUsed)?.trim() === '1'
  const previous = await ledger.find(castingKey)
  const legacyConfirmation = previous?.method === 'confirm_casting' && previous.script_id === scriptId
    && previous.request_sha256 === bodyHash(undefined)
  if (previous !== undefined || !isUsed) {
    await writeUnderLedger(client, ledger, castingKey, 'confirm_casting',
      () => legacyConfirmation ? undefined : { path, assetId, assetUrl: url },
      async () => await client.request({ method: 'GET', path, ...cancellation }), undefined,
      { scriptId, verifyReplayBody: true, beforeReserve: () => { signal?.throwIfAborted() } })
  }
  const cast = (await productionRows(client, scriptId, 'material', options.inventory.pageSize, options.inventory.pageLimit, signal))
    .filter(row => positive(row.assetId) === assetId && wireText(row.isUsed)?.trim() === '1')
  const parent = await parentOf(client, identity, assetId, signal)
  const [used, ...more] = cast
  const hsAssetId = trustedSubjectId(used?.hsAssetId)
  if (used === undefined || more.length > 0 || positive(used.id ?? used.materialId) !== materialId
    || positive(used.scriptId) !== scriptId || hostingOf(used) !== 'active' || hsAssetId === null
    || String(hsAssetId) !== String(trustedSubjectId(version.hsAssetId)) || used.assetUrl !== url
    || (parent.url ?? parent.assetUrl) !== url) {
    return waiting('确认出演后，剧变还没有把这张图记为这个资产在用的版本；稍后用同一个 key 再发一次', version)
  }
  try { resolveMaterialChannelIds(used, parent) } catch (error) {
    if (!(error instanceof JubianError)) throw error
    return waiting('剧变尚未提供一致的素材渠道编号，分镜暂不能绑定；核对该版本后用同一个 key 再查', version)
  }
  return { state: 'matchable', scriptId, assetId, materialId, hsAssetId: String(hsAssetId) }
}

/** One image of `jubian_asset publish_batch`, with its own key. */
export interface AssetPublishItem {
  readonly asset_type: number
  readonly asset_name: string
  readonly asset_url: string
  readonly parent_asset_id?: number | undefined
  readonly idempotency_key: string
}

/** The arguments `jubian_asset publish` and `publish_batch` take. */
export interface AssetPublishArgs {
  readonly method: 'publish' | 'publish_batch'
  readonly script_id?: number | undefined
  readonly asset_type?: number | undefined
  readonly asset_name?: string | undefined
  readonly asset_url?: string | undefined
  readonly parent_asset_id?: number | undefined
  readonly idempotency_key?: string | undefined
  readonly publications?: readonly AssetPublishItem[] | undefined
}

/** What a tool call of publication needs besides the client and ledger. */
export interface AssetPublishMethodOptions extends AssetPublishOptions {
  /** Checks a name against the deployment's ceiling; throws when it is too long. */
  readonly checkName: (name: string) => void
  /** Most images one batch takes. */
  readonly maxItems: number
  /** Images published at the same time within one batch. */
  readonly concurrency: number
}

const NEXT = 'matchable 的版本现在就能用 jubian_storyboard select_assets 绑进分镜卡并用于出视频；'
  + 'hosting 表示审核、出演状态或分镜所需的渠道编号仍待核对，按原因处理并沿用原 key；'
  + 'refused 说明了原因，换图或换资产后用新 key 再发。'

function requestOf(scriptId: number, item: AssetPublishItem): AssetPublishRequest {
  if (item.asset_type !== 1 && item.asset_type !== 2 && item.asset_type !== 3) {
    throw new JubianError('INVALID_ARGUMENT', 'asset_type 必须是 1（角色）、2（场景）或 3（道具）')
  }
  let address: URL
  try { address = new URL(item.asset_url) } catch (error) {
    // A string that is not a URL is the caller's mistake; it is reported as such.
    void error
    throw new JubianError('INVALID_ARGUMENT', 'asset_url 必须是 upload_reference 返回的 HTTPS 图片地址')
  }
  if (address.protocol !== 'https:' || address.username || address.password) {
    throw new JubianError('INVALID_ARGUMENT', 'asset_url 必须是不带账号信息的 HTTPS 图片地址')
  }
  if (!item.asset_name.trim()) throw new JubianError('INVALID_ARGUMENT', 'asset_name 不能为空')
  const parent = item.parent_asset_id === undefined ? undefined : positive(item.parent_asset_id)
  if (parent === null) throw new JubianError('INVALID_ARGUMENT', 'parent_asset_id 必须是正整数')
  return { scriptId, assetType: item.asset_type, name: item.asset_name, url: item.asset_url, key: requireKey(item.idempotency_key),
    ...(parent === undefined ? {} : { parentAssetId: parent }) }
}

/**
 * Run `jubian_asset publish` (one image) or `publish_batch` (several, each with its own key).
 * @param client - Authenticated 剧变 transport.
 * @param ledger - Write ledger.
 * @param args - The project and one image, or the project and its list of images.
 * @param options - Publication timing, inventory bounds, the name check and the batch limits.
 * @returns One publication, or the batch's publications in request order with their counts.
 * @throws {JubianError} `INVALID_ARGUMENT` when the project, an image or the batch size does not fit, before anything is written.
 */
export async function publishAssetMethod(client: JubianClient, ledger: JubianLedger, args: AssetPublishArgs,
  options: AssetPublishMethodOptions): Promise<Record<string, unknown>> {
  const scriptId = positive(args.script_id)
  if (scriptId === null) throw new JubianError('INVALID_ARGUMENT', 'script_id 必须是剧变项目的正整数 ID')
  const items: AssetPublishItem[] = args.method === 'publish'
    ? [{ asset_type: Number(args.asset_type), asset_name: args.asset_name ?? '', asset_url: args.asset_url ?? '',
      ...(args.parent_asset_id === undefined ? {} : { parent_asset_id: args.parent_asset_id }), idempotency_key: args.idempotency_key ?? '' }]
    : [...args.publications ?? []]
  if (!items.length || items.length > options.maxItems) {
    throw new JubianError('INVALID_ARGUMENT', `publications 须有 1–${options.maxItems} 张图`)
  }
  const requests = items.map((item) => { const request = requestOf(scriptId, item); options.checkName(request.name); return request })
  if (new Set(requests.map(request => request.key)).size !== requests.length) {
    throw new JubianError('INVALID_ARGUMENT', '同一批里每张图的 idempotency_key 必须不同')
  }
  const results: Record<string, unknown>[] = Array.from({ length: requests.length }, () => ({}))
  let cursor = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor++, request = requests[index]
      if (request === undefined) return
      try {
        results[index] = { index, idempotency_key: request.key, ...await publishImageAsset(client, ledger, request, options) }
      } catch (error) {
        if (options.signal?.aborted === true) throw error
        results[index] = { index, idempotency_key: request.key, state: 'error',
          error: error instanceof JubianError ? error.message : '发布失败；用同一个 key 再发一次核对' }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(options.concurrency, requests.length) }, async () => { await worker() }))
  if (args.method === 'publish') return { publication: results[0], next: NEXT }
  const count = (state: string): number => results.filter(row => row['state'] === state).length
  return { publications: results, matchable: count('matchable'), hosting: count('hosting'), refused: count('refused'),
    errors: count('error'), next: NEXT }
}
