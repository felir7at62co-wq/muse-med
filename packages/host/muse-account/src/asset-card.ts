/**
 * The asset card of the chat: every image a drama needs (characters, scenes, props and posters) on one card, with each image's
 * versions, the version in use and what each version cost.
 *
 * `muse_asset_card` writes the list of assets into `<project>/assets/asset-card.json` and shows the card; `muse_asset_generate`
 * quotes, asks the owner's spending rule once and submits the images through the same gateway path as `image_generate`, then
 * returns. The Host follows each submitted image in the background and saves it as `<project>/assets/<category>/<name>-v<n>.<ext>`
 * when it is done, so the card fills in while the Bot does other work. With batches on, the spending question names the most
 * the call can cost with redos, and the conversation is told once the whole batch has ended: the Bot then looks at the images
 * and makes again the ones it finds wanting, without another question within that amount. An asset with a `base` (another
 * look of a character) is submitted only when its base has an image, which becomes its reference.
 * The card reads the file through `/api/muse-asset/card`, shows the pictures through `/api/muse-asset/image` and records the
 * version the person chose through `/api/muse-asset/pick`;
 * generating sends the Bot a message, so every spend goes through a tool call of the conversation.
 *
 * @module
 */
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-client-connection'
import { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import { defineTool, ToolArgsError, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { batchCardText, batchNotice, madeUnder, newestImage, redoRefusal } from './asset-batch.ts'
import { PORTRAIT_ID, type MuseGenerationClient } from './generation.ts'
import {
  GENERATION_RATIOS, IMAGE_CHECK, generationFailure, generationResult, type MuseGenerationUploads, type MuseImageGeneration,
  type MuseImageItem,
} from './generation-tools.ts'
import type {
  MuseGenerationJobId, MuseGenerationRatio, MuseGenerationRef, MusePortrait, MusePortraitId, MusePortraitStatus,
} from './generation-types.ts'

/** The tool that shows the card; its calls carry `{ kind, project }` for the chat to draw the card from. */
export const ASSET_CARD_TOOL = 'muse_asset_card'
/** The tool that makes the card's images. */
export const ASSET_GENERATE_TOOL = 'muse_asset_generate'

/** The kinds of asset the card groups, in the order it shows them. */
export const ASSET_CATEGORIES = ['character', 'scene', 'prop', 'poster'] as const
/** One kind of asset. */
export type AssetCategory = typeof ASSET_CATEGORIES[number]
/** Folder below `<project>/assets` the images of each kind are saved in. */
const FOLDERS: Readonly<Record<AssetCategory, string>> = { character: '角色', scene: '场景', prop: '道具', poster: '海报' }
const CATEGORY_WORDS: Readonly<Record<AssetCategory, string>> = { character: '角色', scene: '场景', prop: '道具', poster: '海报' }
const IMAGE_TYPES: Readonly<Record<string, string>> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }
const CARD_FILE = 'asset-card.json'
const ASSET_DIR = 'assets'
const MAX_ITEMS = 200
/** Most episodes the read progress of a card may count: the web console's limit. */
const MAX_EPISODES = 10_000
/**
 * Longest prompt, in UTF-16 units once line endings are unified and the ends trimmed: the gateway's limit for an image prompt,
 * which the web console also applies to the prompts of a card.
 */
const MAX_PROMPT = 8000
/** Job reads per poll interval across all followed images, so a large batch does not run into the gateway's read limit. */
const READS_PER_INTERVAL = 20
/** What the agent does after submitting a batch it will be told about. */
const BATCH_GUIDANCE = 'The images are made in the background. A notice comes to this conversation when the whole batch has ended, listing each image for you to look at, and it starts a turn here if none is running. Tell the person it has started; do not poll the card before then.'
/** Batches kept on a card; an older one can no longer cover a redo. */
const BATCHES_KEPT = 20
/** Added to the prompt of an image made from a base, whose picture is the last reference. */
const BASE_LINE = '\n\n最后一张参考图是这个角色的定妆图：脸、发型和体型要和它一致。'
const LEGACY_PUBLICATION_REVIEW = '旧发布回执缺少原请求或精确版本编号，请先在剧变核对，保留原发布记录'

/** One channel the gateway tried for a version and left, as the job reports it. */
export interface AssetAttempt {
  readonly model: string
  readonly error_kind: string
  /** The supplier may have charged this try although it gave no result. */
  readonly possible_double_charge?: boolean | undefined
}

/** One made, making or failed image of an asset. */
export interface AssetVersion {
  /** Version number within the asset, from 1. */
  readonly n: number
  readonly state: 'making' | 'done' | 'failed'
  /** When it was submitted, ISO 8601. */
  readonly at: string
  readonly request_id?: string | undefined
  readonly job_id?: string | undefined
  /** The quote it was submitted at, in fen; null when the gateway gave none. */
  readonly quote_fen: number | null
  /** What it cost, in fen, once made; null when the gateway recorded no price. */
  readonly cost_fen?: number | null | undefined
  /** The saved image, relative to the project. */
  readonly file?: string | undefined
  /** Why it was not made. */
  readonly reason?: string | undefined
  /** The gateway's result reference of the saved image, which the web console can show. */
  readonly ref?: string | undefined
  /** The model the gateway reports made this version, once its job ended. */
  readonly model?: string | undefined
  /** Channels the gateway tried and left before the one that answered, in order; empty when the first one answered. */
  readonly attempts?: readonly AssetAttempt[] | undefined
  /** This version in the drama's 剧变 asset library, once it was the version in use. */
  readonly jubian?: AssetJubian | undefined
  /** Receipts for earlier categories of this asset, kept when the asset's category changes. */
  readonly jubian_history?: Partial<Record<AssetCategory, AssetJubian>> | undefined
  /** This character image as a 剧变 portrait, once the gateway registered it. */
  readonly portrait?: AssetPortrait | undefined
  /** The batch whose agreed amount this version counts against, by its request key. */
  readonly batch?: string | undefined
  /** The version this one was made again for; it takes that one's place when that one is in use. */
  readonly redo_of?: number | undefined
  /** The base asset whose image this version waits for before it is submitted. */
  readonly waits_for?: string | undefined
  /** The base asset's image this one is made from, relative to the project. */
  readonly base_file?: string | undefined
}

/**
 * A character image registered as a 剧变 portrait: `pending` until the first video that names it, then `active`, or `failed`
 * with 剧变's reason, after which a video naming it uses the original image.
 */
export interface AssetPortrait {
  readonly char_id: MusePortraitId
  readonly status: MusePortraitStatus
  readonly fail_reason?: string | undefined
  /** When this computer last read the state from the gateway, ISO 8601. */
  readonly checked_at: string
}

/** The gateway's portrait registration, as the asset card calls it. */
export interface AssetPortraitService {
  /** Register a stored image as a portrait; free, and the same image returns the same portrait. */
  enrol(image: MuseGenerationRef, signal: AbortSignal): Promise<MusePortrait>
  /** Read where a portrait's enrolment stands. */
  status(id: MusePortraitId, signal: AbortSignal): Promise<MusePortrait>
  /** Upload an image of the project, for a version the gateway holds no reference of. */
  upload(project: string, file: string, signal: AbortSignal): Promise<MuseGenerationRef>
}

/**
 * The portrait service of the gateway: registration and reads through the current login, and uploads through the shared cache.
 * @param client - Current-login gateway transport.
 * @param uploads - The upload cache the generation tools share.
 * @returns The service.
 */
export function gatewayPortraits(client: Pick<MuseGenerationClient, 'enrolPortrait' | 'portrait'>,
  uploads: Pick<MuseGenerationUploads, 'upload'>): AssetPortraitService {
  return { enrol: async (image, signal) => await client.enrolPortrait(image, signal),
    status: async (id, signal) => await client.portrait(id, signal),
    upload: async (project, file, signal) => await uploads.upload(project, file, 'image', signal) }
}

/** Portrait registration of character images: the gateway calls, how many run at once and how often a pending one is read again. */
export interface AssetPortraitOptions {
  readonly service: AssetPortraitService
  /** Character images registered or read at once. */
  readonly concurrency: number
  /** How old a pending portrait's saved state may be before reading the card asks the gateway again. */
  readonly checkMs: number
}

/**
 * Where a version stands in the drama's 剧变 asset library: `syncing` while it is uploaded, published and reviewed by 剧变
 * (`status` is `hosting` while review, casting, or channel IDs need verification), `done` once storyboard cards and videos can use it,
 * `failed` with the reason, and `no-project` when the project names no 剧变 project. Records written before publication
 * existed mark `done` once registered and carry no `material_id`.
 */
export interface AssetJubian {
  readonly state: 'syncing' | 'done' | 'failed' | 'no-project'
  /** The uploaded image, kept so a retry publishes the same image under the same key. */
  readonly url?: string | undefined
  readonly status?: string | undefined
  readonly script_id?: number | undefined
  /** Include this category in the key when publishing an image already published under a different category. */
  readonly key_category?: AssetCategory | undefined
  /** The 剧变 image asset; later versions of the same item become versions of this asset. */
  readonly asset_id?: string | null | undefined
  /** The version's ID in that asset's version list. */
  readonly material_id?: number | null | undefined
  /** The version's 剧变 hosting ID, which storyboard cards reference. */
  readonly hs_asset_id?: string | null | undefined
  /** The idempotency key of the first publication of this image; every retry sends it again. */
  readonly publish_key?: string | undefined
  /** The 剧变 asset that first publication joined as a version, or null when it made a new asset; every retry keeps it. */
  readonly parent_asset_id?: number | null | undefined
  /** The first publication's name and category. A retry uses these even when the card has been edited. */
  readonly publish_name?: string | undefined
  readonly publish_category?: Exclude<AssetCategory, 'poster'> | undefined
  readonly reason?: string | undefined
}

/** The 剧变 service of `tool-jubian` (`jubianAssetSync`), as the asset card calls it. */
export interface AssetSyncService {
  upload(request: AssetSyncUploadRequest): Promise<AssetSyncUploaded>
  register(request: AssetSyncRegisterRequest): Promise<AssetSyncRegistered>
  publish(request: AssetSyncPublishRequest): Promise<AssetSyncPublished>
  selectVersion(request: AssetSyncSelectionRequest): Promise<AssetSyncPublished>
}

/** One uploaded image to publish, optionally as a new version of an existing 剧变 asset. */
export interface AssetSyncPublishRequest extends AssetSyncRegisterRequest {
  readonly parentAssetId?: number | undefined
  readonly scriptId?: number | undefined
  readonly castingKey?: string | undefined
  readonly signal?: AbortSignal | undefined
}

/** An exact published material, bound to the current selection's casting key. */
export interface AssetSyncSelectionRequest {
  readonly projectDir: string
  readonly kind: AssetSyncRegisterRequest['kind']
  readonly scriptId: number
  readonly assetId: number
  readonly materialId: number
  readonly url: string
  readonly castingKey: string
  readonly signal?: AbortSignal | undefined
}

/** Where a publication stands: `matchable`, `hosting` while 剧变 reviews, or `refused` with the reason. */
export interface AssetSyncPublished {
  readonly state: 'matchable' | 'hosting' | 'refused'
  readonly scriptId: number
  readonly assetId: number | null
  readonly materialId: number | null
  readonly hsAssetId: string | null
  readonly reason?: string | undefined
}

/** One image of the project to upload. */
export interface AssetSyncUploadRequest {
  readonly projectDir: string
  readonly file: string
  readonly signal?: AbortSignal | undefined
}

/** The uploaded URL, `no-project` when the project names no 剧变 project, or `refused` with the reason. */
export type AssetSyncUploaded =
  | { readonly state: 'uploaded'; readonly url: string }
  | { readonly state: 'no-project' }
  | { readonly state: 'refused'; readonly reason: string }

/** One uploaded image to register as a character, scene or prop under a stable key. */
export interface AssetSyncRegisterRequest {
  readonly projectDir: string
  readonly kind: 'character' | 'scene' | 'prop'
  readonly name: string
  readonly url: string
  readonly key: string
}

/** The readback status, the project and the asset ID when one was found. */
export interface AssetSyncRegistered {
  readonly status: string
  readonly scriptId: number
  readonly assetId: string | null
}

/** One asset: what it is, the prompt it is made from and its versions. */
export interface AssetItem {
  readonly id: string
  readonly category: AssetCategory
  readonly name: string
  readonly prompt: string
  readonly ratio?: MuseGenerationRatio | undefined
  /** Image model of this asset's quote and versions; absent, the default family's first available model that makes its ratio. */
  readonly model?: string | undefined
  /** Reference images, relative to the project. */
  readonly files?: readonly string[] | undefined
  /** The id of the asset whose image this one is made from, keeping the same face: another look of a character. */
  readonly base?: string | undefined
  /** Whether the person asked for readable words in the image, such as a prop's title; the prompt then asks only for no real brands. */
  readonly allow_text?: boolean | undefined
  /** The quote of one more version, in fen; null when the gateway gave none, absent before the first quote. */
  readonly quote_fen?: number | null | undefined
  /** The version in use. */
  readonly picked?: number | undefined
  /** Confirmation key for the current choice of version and category. */
  readonly casting_key?: string | undefined
  readonly versions: readonly AssetVersion[]
}

/** One agreed generate call: its assets, the most the person agreed it may cost, and what its conversation was told. */
export interface AssetBatch {
  readonly request_id: string
  /** The conversation that asked for it, which is told how it ended. */
  readonly session_id: string
  /** Whether the owner answered a money card for it. */
  readonly carded: boolean
  /** The assets it makes. */
  readonly ids: readonly string[]
  /** The most the person agreed the batch may cost, redos included, in fen; null when there was no price. */
  readonly limit_fen: number | null
  /** The newest version of each asset the conversation was told about; absent before the first notice. */
  readonly told?: Readonly<Record<string, number>> | undefined
}

/** How far the script has been read for the assets of a card: `done` episodes of `of`. */
export interface AssetCardRead {
  readonly done: number
  readonly of: number
}

/** The saved card of one project. */
export interface AssetCard {
  readonly version: 1
  readonly title?: string | undefined
  /** How far the script has been read for these assets; absent until a call of the card tool gives it. */
  readonly read?: AssetCardRead | undefined
  readonly items: readonly AssetItem[]
  readonly batches?: readonly AssetBatch[] | undefined
}

/** Where the card is in its life: what the card and the Bot see for each asset. */
export type AssetState = 'not-made' | 'making' | 'done' | 'failed'

/**
 * The state an asset shows: making while any version is being made, done once any version is made, failed when the last try
 * failed.
 * @param item - The asset.
 * @returns Its state.
 */
export function assetState(item: AssetItem): AssetState {
  if (item.versions.some(version => version.state === 'making')) return 'making'
  if (item.versions.some(version => version.state === 'done')) return 'done'
  return item.versions.length === 0 ? 'not-made' : 'failed'
}

/** Timing of the background follow of submitted images, and where the card is shown on the web. */
export interface AssetCardOptions {
  /** Interval between job reads; card changes within one interval reach the web console as one post. */
  readonly pollMs: number
  /** Send the card's newest state to the web console; absent, the card stays on this computer. */
  readonly publish?: ((card: Record<string, unknown>) => Promise<void>) | undefined
  /** How long an image is followed after it was submitted before it is shown as not made. */
  readonly followMs: number
  /** Register character images as 剧变 portraits; absent, none is registered. */
  readonly portraits?: AssetPortraitOptions | undefined
  /**
   * Make each generate call a batch its conversation reviews: the conversation is told when the batch has ended, and may make
   * an asset of it again `redos` times without another spending question. Absent, each call asks for what it submits and
   * nobody is told.
   */
  readonly batches?: {
    readonly redos: number
    readonly notify: (sessionId: string, text: string, summary: string) => Promise<boolean>
  } | undefined
}

const fail = (message: string): never => { throw new ToolArgsError([message]) }
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const NO_STORE = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
const json = (value: unknown, status = 200): Response => Response.json(value, { status, headers: NO_STORE })
const refuse = (status: number, message: string): Response => json({ error: message }, status)

/** Whether `path` is `folder` or below it. */
function isInside(folder: string, path: string): boolean {
  const inside = relative(folder, path)
  return inside === '' || (inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside))
}

/**
 * The project folder of a request: a folder inside the Session's workspace, the workspace itself when none is named.
 * @param workspace - The Session's working folder.
 * @param project - The folder named, relative to the workspace or absolute.
 * @returns Its real path.
 * @throws {ToolArgsError} When it is outside the workspace or not a folder.
 */
export async function assetProject(workspace: string, project: string | undefined): Promise<string> {
  const root = await realpath(workspace)
  const target = await realpath(resolve(workspace, project ?? '.')).catch(() => fail(`找不到项目文件夹 ${project ?? '.'}。`))
  if (!isInside(root, target)) fail('项目文件夹必须在会话的工作区里。')
  if (!(await stat(target)).isDirectory()) fail('项目路径不是文件夹。')
  return target
}

/** The `assets` folder of a project, made when missing; a link that leads out of the project is refused. */
async function assetFolder(project: string): Promise<string> {
  const folder = join(project, ASSET_DIR)
  await mkdir(folder).catch((error: unknown) => { if ((error as { code?: unknown }).code !== 'EEXIST') throw error })
  const real = await realpath(folder)
  if (!isInside(project, real) || !(await stat(real)).isDirectory()) fail('项目里的 assets 不是项目里的文件夹。')
  return real
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const optionalString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)
const fen = (value: unknown): number | null | undefined => (value === null ? null : typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined)

/**
 * Read a saved card. The file lies in the workspace, where the Bot can change it, so each field is checked; a version or asset
 * that cannot be read is an error naming it, never silently dropped.
 * @param value - The parsed file.
 * @returns The card.
 * @throws {ToolArgsError} Naming the first field that cannot be read.
 */
export function assetCardFrom(value: unknown): AssetCard {
  if (!isObject(value) || value['version'] !== 1 || !Array.isArray(value['items'])) fail(`${CARD_FILE} 不是资产卡文件（要有 version: 1 和 items）。`)
  const card = value as Record<string, unknown>
  const items = (card['items'] as unknown[]).map((raw, index): AssetItem => {
    const at = `${CARD_FILE} 的第 ${index + 1} 个资产`
    if (!isObject(raw)) return fail(`${at}不是对象。`)
    const category = raw['category']
    if (typeof raw['id'] !== 'string' || !ASSET_CATEGORIES.includes(category as AssetCategory) || typeof raw['name'] !== 'string'
      || typeof raw['prompt'] !== 'string' || !Array.isArray(raw['versions'])) return fail(`${at}缺 id、category、name、prompt 或 versions。`)
    const ratio = raw['ratio']
    if (ratio !== undefined && !GENERATION_RATIOS.includes(ratio as MuseGenerationRatio)) fail(`${at}的 ratio 不对。`)
    const model = raw['model']
    if (model !== undefined && (typeof model !== 'string' || model === '')) fail(`${at}的 model 要是模型 ID。`)
    const files = raw['files']
    if (files !== undefined && !(Array.isArray(files) && files.every(file => typeof file === 'string'))) fail(`${at}的 files 要是路径列表。`)
    const allowText = raw['allow_text']
    if (allowText !== undefined && typeof allowText !== 'boolean') fail(`${at}的 allow_text 要是 true 或 false。`)
    const base = raw['base']
    if (base !== undefined && typeof base !== 'string') fail(`${at}的 base 要是另一个资产的 id。`)
    const versions = (raw['versions'] as unknown[]).map((version, place): AssetVersion => {
      const where = `${at}的第 ${place + 1} 版`
      if (!isObject(version) || typeof version['n'] !== 'number' || !['making', 'done', 'failed'].includes(version['state'] as string)
        || typeof version['at'] !== 'string' || fen(version['quote_fen']) === undefined) return fail(`${where}缺 n、state、at 或 quote_fen。`)
      const cost = version['cost_fen']
      return { n: version['n'], state: version['state'] as AssetVersion['state'], at: version['at'], quote_fen: fen(version['quote_fen']) ?? null,
        ...optional('request_id', optionalString(version['request_id'])), ...optional('job_id', optionalString(version['job_id'])),
        ...(cost === undefined ? {} : { cost_fen: fen(cost) ?? null }), ...optional('file', optionalString(version['file'])),
        ...optional('reason', optionalString(version['reason'])), ...optional('ref', optionalString(version['ref'])),
        ...optional('model', optionalString(version['model'])), ...optional('attempts', attemptsFrom(version['attempts'], where)),
        ...optional('jubian', jubianFrom(version['jubian'])),
        ...optional('jubian_history', jubianHistoryFrom(version['jubian_history'])),
        ...optional('portrait', portraitFrom(version['portrait'])), ...optional('batch', optionalString(version['batch'])),
        ...optional('redo_of', wholeNumber(version['redo_of'])),
        ...optional('waits_for', optionalString(version['waits_for'])), ...optional('base_file', optionalString(version['base_file'])) }
    })
    const picked = raw['picked']
    return { id: raw['id'], category: category as AssetCategory, name: raw['name'], prompt: raw['prompt'],
      ...(ratio === undefined ? {} : { ratio: ratio as MuseGenerationRatio }), ...optional('model', optionalString(model)),
      ...(files === undefined ? {} : { files: files as string[] }), ...(typeof allowText === 'boolean' ? { allow_text: allowText } : {}),
      ...optional('base', optionalString(base)),
      ...(raw['quote_fen'] === undefined ? {} : { quote_fen: fen(raw['quote_fen']) ?? null }),
      ...(typeof picked === 'number' ? { picked } : {}), ...optional('casting_key', optionalString(raw['casting_key'])), versions }
  })
  return { version: 1, ...optional('title', optionalString(card['title'])), ...optional('read', readFrom(card['read'])), items,
    ...optional('batches', batchesFrom(card['batches'])) }
}

/** Whether `done` of `of` episodes is a read progress the web console takes: integers, 1 ≤ of ≤ 10000 and 0 ≤ done ≤ of. */
const isRead = (done: unknown, of: unknown): boolean => typeof of === 'number' && Number.isSafeInteger(of) && of >= 1 && of <= MAX_EPISODES
  && typeof done === 'number' && Number.isSafeInteger(done) && done >= 0 && done <= of

/** The read progress as the file holds it; one that cannot be read is left out, so the card shows none. */
function readFrom(value: unknown): AssetCardRead | undefined {
  return isObject(value) && isRead(value['done'], value['of']) ? { done: value['done'] as number, of: value['of'] as number } : undefined
}

/** A prompt with its line endings unified and its ends trimmed, as the gateway and the web console measure it. */
const promptText = (prompt: string): string => prompt.replace(/\r\n?/gu, '\n').trim()

/**
 * The prompt as the web console takes it: line endings unified, control characters other than tab and line break removed and the
 * ends trimmed.
 * @param prompt - The asset's prompt.
 * @returns The text, absent when nothing is left or it is longer than the console takes.
 */
function webPrompt(prompt: string): string | undefined {
  const text = Array.from(promptText(prompt)).filter((char) => {
    const code = char.codePointAt(0) as number
    return code === 9 || code === 10 || (code >= 32 && code !== 127)
  }).join('').trim()
  return text === '' || text.length > MAX_PROMPT ? undefined : text
}

const wholeNumber = (value: unknown): number | undefined => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined)

/** The batches as the file holds them; one that cannot be read is left out, so it covers no redo and nobody is told. */
function batchesFrom(value: unknown): AssetBatch[] | undefined {
  if (!Array.isArray(value)) return undefined
  const batches = value.flatMap((raw): AssetBatch[] => {
    if (!isObject(raw)) return []
    const { request_id: requestId, session_id: sessionId, ids } = raw
    return typeof requestId === 'string' && typeof sessionId === 'string' && Array.isArray(ids) && ids.every(id => typeof id === 'string')
      ? [{ request_id: requestId, session_id: sessionId, carded: raw['carded'] === true, ids, limit_fen: fen(raw['limit_fen']) ?? null,
        ...optional('told', toldFrom(raw['told'])) }] : []
  })
  return batches.length === 0 ? undefined : batches
}

function toldFrom(value: unknown): Record<string, number> | undefined {
  if (!isObject(value)) return undefined
  return Object.fromEntries(Object.entries(value).flatMap(([id, n]) => (typeof n === 'number' ? [[id, n] as const] : [])))
}

/**
 * Read a version's recorded gateway tries.
 * @param value - The stored `attempts`, or undefined for a version written before they were kept.
 * @param where - The version, as a failure names it.
 * @returns The tries, or undefined when none were stored.
 * @throws {ToolArgsError} When a stored try lacks its model or error kind.
 */
function attemptsFrom(value: unknown, where: string): AssetAttempt[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) return fail(`${where}的 attempts 要是列表。`)
  return value.map((entry): AssetAttempt => {
    if (!isObject(entry) || typeof entry['model'] !== 'string' || typeof entry['error_kind'] !== 'string') {
      return fail(`${where}的 attempts 每项要有 model 和 error_kind。`)
    }
    return { model: entry['model'], error_kind: entry['error_kind'], ...(entry['possible_double_charge'] === true ? { possible_double_charge: true } : {}) }
  })
}

const JUBIAN_STATES = ['syncing', 'done', 'failed', 'no-project'] as const
const PORTRAIT_STATES: readonly MusePortraitStatus[] = ['pending', 'active', 'failed']

/** A version's portrait as the file holds it; one that cannot be read is left out, so the version is registered again. */
function portraitFrom(value: unknown): AssetPortrait | undefined {
  if (!isObject(value) || typeof value['char_id'] !== 'string' || !PORTRAIT_ID.test(value['char_id'])
    || !PORTRAIT_STATES.includes(value['status'] as MusePortraitStatus) || typeof value['checked_at'] !== 'string') return undefined
  return { char_id: brandString<MusePortraitId>(value['char_id']), status: value['status'] as MusePortraitStatus,
    ...optional('fail_reason', optionalString(value['fail_reason'])), checked_at: value['checked_at'] }
}

/** A portrait the gateway reported, as the version keeps it. */
const portraitRecord = (portrait: MusePortrait): AssetPortrait => ({ char_id: portrait.char_id, status: portrait.status,
  ...optional('fail_reason', portrait.fail_reason), checked_at: new Date().toISOString() })

/** A version's 剧变 record as the file holds it; one that cannot be read is left out, so the next pick registers again. */
function jubianFrom(value: unknown): AssetJubian | undefined {
  if (!isObject(value) || !JUBIAN_STATES.includes(value['state'] as AssetJubian['state'])) return undefined
  const script = value['script_id'], asset = value['asset_id'], material = value['material_id'], hosted = value['hs_asset_id'], parent = value['parent_asset_id']
  const category = ASSET_CATEGORIES.find(kind => kind === value['key_category'])
  const publishCategory = publishKind(value['publish_category'])
  const receipt: AssetJubian = { state: value['state'] as AssetJubian['state'], ...optional('url', optionalString(value['url'])),
    ...optional('status', optionalString(value['status'])), ...(typeof script === 'number' ? { script_id: script } : {}),
    ...optional('key_category', category), ...optional('publish_name', optionalString(value['publish_name'])),
    ...optional('publish_category', publishCategory),
    ...(typeof asset === 'string' || asset === null ? { asset_id: asset } : {}),
    ...(typeof material === 'number' || material === null ? { material_id: material } : {}),
    ...(typeof hosted === 'string' || hosted === null ? { hs_asset_id: hosted } : {}), ...optional('publish_key', optionalString(value['publish_key'])),
    ...(Number.isSafeInteger(parent) || parent === null ? { parent_asset_id: parent as number | null } : {}), ...optional('reason', optionalString(value['reason'])) }
  return needsPublicationReview(receipt) ? { ...receipt, state: 'syncing', status: 'hosting', reason: LEGACY_PUBLICATION_REVIEW } : receipt
}

function jubianHistoryFrom(value: unknown): AssetVersion['jubian_history'] {
  if (!isObject(value)) return undefined
  const entries = ASSET_CATEGORIES.flatMap((category) => {
    const receipt = jubianFrom(value[category])
    return receipt === undefined ? [] : [[category, receipt] as const]
  })
  return entries.length === 0 ? undefined : Object.fromEntries(entries)
}

/** Keep previous receipts without presenting them as publications of the new category. */
function reclassifyVersion(version: AssetVersion, previous: AssetCategory, category: AssetCategory): AssetVersion {
  const current = version.jubian_history?.[category]
  const history: Partial<Record<AssetCategory, AssetJubian>> = {}
  for (const kind of ASSET_CATEGORIES) {
    const receipt = version.jubian_history?.[kind]
    if (kind !== category && receipt !== undefined) history[kind] = receipt
  }
  if (version.jubian !== undefined) history[previous] = version.jubian
  return { ...version, jubian: current, jubian_history: Object.keys(history).length === 0 ? undefined : history }
}

function publishKind(value: unknown): AssetSyncRegisterRequest['kind'] | undefined {
  return value === 'character' || value === 'scene' || value === 'prop' ? value : undefined
}

function recordedMaterial(receipt: AssetJubian | undefined) {
  if (receipt?.url === undefined || typeof receipt.script_id !== 'number' || typeof receipt.material_id !== 'number') return undefined
  const assetId = Number(receipt.asset_id)
  if (!Number.isSafeInteger(assetId) || assetId <= 0 || !Number.isSafeInteger(receipt.material_id) || receipt.material_id <= 0
    || !Number.isSafeInteger(receipt.script_id) || receipt.script_id <= 0) return undefined
  return { scriptId: receipt.script_id, assetId, materialId: receipt.material_id, url: receipt.url }
}

function needsPublicationReview(receipt: AssetJubian | undefined): boolean {
  if (receipt === undefined || recordedMaterial(receipt) !== undefined) return false
  if (receipt.reason === LEGACY_PUBLICATION_REVIEW) return true
  if (receipt.publish_key !== undefined) {
    return receipt.publish_name === undefined || receipt.publish_category === undefined
      || receipt.parent_asset_id === undefined || receipt.url === undefined
  }
  return (receipt.publish_name === undefined || receipt.publish_category === undefined)
    && (receipt.state === 'done' || receipt.url !== undefined || receipt.asset_id != null)
}

function newCastingKey(): string {
  return `muse-asset-cast-${randomUUID()}`
}

/** Persist the operation before background work can confirm the version in 剧变. */
function chooseAssetVersion(item: AssetItem, n: number, categoryChanged = false): AssetItem {
  if (item.category === 'poster') return { ...item, picked: n, casting_key: undefined }
  const current = item.versions.find(version => version.n === n)?.jubian
  const same = item.picked === n && !categoryChanged
  if (same && item.casting_key !== undefined) return item
  const casting = same && current?.state !== 'done' && current?.publish_key !== undefined
    ? `${current.publish_key}-confirm` : newCastingKey()
  return { ...item, picked: n, casting_key: casting, versions: item.versions.map((version) => {
    if (version.n !== n || version.jubian === undefined) return version
    const reason = needsPublicationReview(version.jubian) ? LEGACY_PUBLICATION_REVIEW : undefined
    return { ...version, jubian: { ...version.jubian, state: 'syncing', status: 'hosting', reason } }
  }) }
}

function optional<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V }
}

/**
 * A file name stem for an asset name: path separators and characters Windows refuses become `_`.
 * @param name - The asset's name.
 * @returns At most 60 characters, never empty.
 */
export function assetStem(name: string): string {
  const stem = Array.from(name.replace(/[\\/:*?"<>|\u0000-\u001f]/gu, '_').replace(/^\.+/u, '_').trim()).slice(0, 60).join('')
  return stem === '' ? 'asset' : stem
}

/**
 * The card as the web console keeps it: the drama title (the folder's name when the card has none), how far the script has been read,
 * and for each asset its kind, name, prompt, aspect ratio, version in use and quote, and each version's state, cost, result reference,
 * reason and 剧变 state. A prompt the console would refuse (empty, or longer than 8000 characters) is left out. File paths and job IDs
 * stay on this computer.
 * @param project - The project folder.
 * @param card - The card.
 * @returns The body of `POST /console/api/asset-cards`.
 */
export function webCardOf(project: string, card: AssetCard): Record<string, unknown> {
  return { project: Array.from(card.title ?? basename(project)).slice(0, 100).join(''), ...optional('read', card.read),
    items: card.items.map(item => ({ id: item.id, category: item.category, name: Array.from(item.name).slice(0, 100).join(''),
      ...optional('prompt', webPrompt(item.prompt)), ...(item.picked === undefined ? {} : { picked: item.picked }), ...optional('ratio', item.ratio),
      ...(item.quote_fen === undefined ? {} : { quote_fen: item.quote_fen }),
      versions: item.versions.slice(-50).map(version => ({ n: version.n, state: version.state, at: version.at, quote_fen: version.quote_fen,
        ...(version.cost_fen === undefined ? {} : { cost_fen: version.cost_fen }), ...optional('ref', version.ref),
        ...(version.reason === undefined ? {} : { reason: Array.from(version.reason).slice(0, 300).join('') }),
        ...(version.jubian === undefined ? {} : { jubian: { state: version.jubian.state,
          ...(typeof version.jubian.asset_id === 'string' ? { asset_id: version.jubian.asset_id } : {}) } }) })) })) }
}

/** What the Bot reads back about the card: each asset's state, the image in use and what is left to make. */
function summaryOf(project: string, card: AssetCard): object {
  const items = card.items.map((item) => {
    const picked = item.versions.find(version => version.n === item.picked && version.state === 'done')
    return { id: item.id, category: item.category, name: item.name, state: assetState(item), versions: item.versions.filter(version => version.state === 'done').length,
      ...optional('model', item.model), ...optional('base', item.base), ...(picked?.file === undefined ? {} : { image: picked.file }),
      ...optional('image_model', picked?.model), ...(picked?.attempts === undefined ? {} : { image_retries: picked.attempts.length }),
      ...(picked?.attempts?.some(attempt => attempt.possible_double_charge === true) === true
        ? { image_possible_double_charge: true } : {}),
      ...(picked?.jubian?.state === 'done' && typeof picked.jubian.asset_id === 'string' ? { jubian_asset_id: picked.jubian.asset_id } : {}),
      ...(item.category === 'character' && picked?.portrait !== undefined ? { portrait: `portrait:${picked.portrait.char_id}`,
        portrait_status: picked.portrait.status, ...optional('portrait_fail_reason', picked.portrait.fail_reason) } : {}),
      ...(item.quote_fen === undefined ? {} : { quote_fen: item.quote_fen }) }
  })
  const open = card.items.filter(item => ['not-made', 'failed'].includes(assetState(item)))
  const left = open.some(item => item.quote_fen == null) ? null : open.reduce((sum, item) => sum + (item.quote_fen ?? 0), 0)
  const spent = card.items.flatMap(item => item.versions).reduce((sum, version) => sum + (version.state === 'done' ? version.cost_fen ?? version.quote_fen ?? 0 : 0), 0)
  return { project, card_file: join(ASSET_DIR, CARD_FILE), ...optional('title', card.title), ...optional('read', card.read), items,
    left_to_make: open.length,
    left_quote_fen: left, spent_fen: spent }
}

/**
 * Register the asset card's tools, routes and background follow.
 * @param ctx - Scope with the tool registry, the connection and the stored Sessions.
 * @param images - Image quoting, submission, job reads and saving, as `image_generate` does them.
 * @param options - Timing of the background follow.
 */
export function mountMuseAssetCard(ctx: Context, images: MuseImageGeneration, options: AssetCardOptions): void {
  const stop = new AbortController()
  const following = new Map<string, Promise<void>>()
  ctx.effect(() => async () => { stop.abort(); await Promise.allSettled([...following.values()]) }, 'muse-account: stop following asset images')

  /** Read live: the follow can be stopped during any await. */
  const stopped = (): boolean => stop.signal.aborted
  /** Work this scope waits for when it goes away: follows, 剧变 syncs and portraits. Work already running under `key` is joined. */
  const own = async (key: string, work: () => Promise<void>): Promise<void> => {
    const known = following.get(key)
    if (known !== undefined || stopped()) {
      await known
      return
    }
    const running = work().catch((error: unknown) => { ctx.logger.warn('muse-account: asset card background work failed', error) })
      .finally(() => { following.delete(key) })
    following.set(key, running)
    await running
  }

  const turns = new Map<string, Promise<unknown>>()
  /** Work on one card file runs one piece after another: each reads the file, changes it and writes it. */
  const inTurn = async <T>(project: string, work: () => Promise<T>): Promise<T> => {
    const run = (turns.get(project) ?? Promise.resolve()).catch(() => undefined).then(work)
    turns.set(project, run)
    try { return await run } finally { if (turns.get(project) === run) turns.delete(project) }
  }
  const load = async (project: string): Promise<AssetCard | undefined> => {
    const path = join(project, ASSET_DIR, CARD_FILE)
    const text = await readFile(path, 'utf8').catch((error: unknown) => {
      if ((error as { code?: unknown }).code === 'ENOENT') return undefined
      throw error
    })
    if (text === undefined) return undefined
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch (error) { return fail(`${CARD_FILE} 不是 JSON：${messageOf(error)}`) }
    return assetCardFrom(parsed)
  }
  /** The saved card of a project, an empty one when there is none. */
  const loadOrEmpty = async (project: string): Promise<AssetCard> => await load(project) ?? { version: 1, items: [] }
  /** Change the card of a project in its turn; `change` gets the saved card (an empty one when there is none). */
  type Changed<T> = { card: AssetCard; value: T }
  const update = async <T>(project: string, change: (card: AssetCard) => Changed<T> | Promise<Changed<T>>): Promise<Changed<T>> => {
    const changed = await inTurn(project, async () => {
      const done = await change(await loadOrEmpty(project))
      await writeFileAtomic(join(await assetFolder(project), CARD_FILE), `${JSON.stringify(done.card, null, 2)}\n`, { mode: 0o644 })
      return done
    })
    publishLater(project)
    return changed
  }
  // Card changes reach the web console once per poll interval, the newest state each time; one post at a time per project.
  const waiting = new Map<string, ReturnType<typeof setTimeout>>()
  const dirty = new Set<string>()
  ctx.effect(() => () => { for (const timer of waiting.values()) clearTimeout(timer) }, 'muse-account: stop posting asset cards')
  const publishLater = (project: string): void => {
    const publish = options.publish
    if (publish === undefined || stopped() || waiting.has(project)) return
    waiting.set(project, setTimeout(() => {
      waiting.delete(project)
      dirty.add(project)
      void own(`publish\0${project}`, async () => {
        while (dirty.delete(project) && !stopped()) {
          const card = await inTurn(project, async () => await load(project))
          if (card === undefined) return
          try { await publish(webCardOf(project, card)) } catch (error) {
            ctx.logger.warn('muse-account: the asset card could not reach the web console', error)
          }
        }
      })
    }, options.pollMs))
  }
  type VersionPatch = (version: AssetVersion, item: AssetItem) => Partial<AssetVersion> & { picked?: number; casting_key?: string }
  const changeVersion = async (project: string, id: string, n: number, patch: VersionPatch) => {
    await update(project, card => ({ value: undefined, card: { ...card, items: card.items.map((item) => {
      if (item.id !== id) return item
      const version = item.versions.find(each => each.n === n)
      if (version === undefined) return item
      const { picked, casting_key, ...rest } = patch(version, item)
      return { ...item, ...optional('picked', picked), ...optional('casting_key', casting_key),
        versions: item.versions.map(each => (each.n === n ? { ...each, ...rest } : each)) }
    }) } }))
  }


  /**
   * Put the version in use of one asset into the drama's 剧变 asset library, when `tool-jubian` provides `jubianAssetSync` and the
   * asset is a character, scene or prop, so storyboard cards and videos can use it. Upload and publication are free. The uploaded
   * URL is kept on the version first, so a retry publishes the same image under the same key. The first version published makes
   * the 剧变 asset; later versions of the same asset become its versions there. When the person picks another version meanwhile,
   * that one follows.
   * @param project - The project folder.
   * @param id - The asset.
   * @param again - Whether a version whose last try failed, or whose project named no 剧变 project, is tried again.
   */
  const syncPicked = (project: string, id: string, again: boolean): void => {
    const sync = ctx.get('jubianAssetSync') as AssetSyncService | undefined
    if (sync === undefined) return
    void own(`sync\0${project}\0${id}`, async () => {
      let retry = again
      for (;;) {
        const card = await inTurn(project, async () => await load(project))
        const item = card?.items.find(each => each.id === id)
        const version = item?.versions.find(each => each.n === item.picked && each.state === 'done')
        if (item === undefined || version?.file === undefined || item.category === 'poster' || stopped()) return
        const was = version.jubian?.state
        if (was === 'done' || (!retry && (was === 'failed' || was === 'no-project' || version.jubian?.reason === LEGACY_PUBLICATION_REVIEW))) return
        retry = false
        await syncVersion(sync, project, item, version, version.file)
        const after = (await inTurn(project, async () => await load(project)))?.items.find(each => each.id === id)
        if (after?.picked === version.n && after.category === item.category && after.casting_key === item.casting_key) return
      }
    })
  }
  const syncVersion = async (sync: AssetSyncService, project: string, item: AssetItem, version: AssetVersion,
    file: string): Promise<void> => {
    const saved = version.jubian
    const keyCategory = saved?.key_category ?? (saved === undefined && version.jubian_history !== undefined ? item.category : undefined)
    let receipt: AssetJubian = { ...saved, ...optional('key_category', keyCategory), state: 'syncing' }
    const set = async (fields: Partial<AssetJubian>): Promise<void> => {
      receipt = { ...receipt, ...fields }
      await changeVersion(project, item.id, version.n, (current, live) => {
        if (live.category !== item.category) return { jubian_history: { ...current.jubian_history, [item.category]: receipt } }
        if (live.picked === version.n && live.casting_key !== item.casting_key) {
          return { jubian: { ...receipt, state: 'syncing', status: 'hosting' } }
        }
        return { jubian: receipt }
      })
    }
    const material = recordedMaterial(saved)
    const castingKey = item.casting_key ?? (saved?.publish_key === undefined ? undefined : `${saved.publish_key}-confirm`)
    const kind = publishKind(saved?.publish_category ?? item.category)
    if (kind === undefined) return
    if (needsPublicationReview(saved) || kind !== item.category || (material !== undefined && castingKey === undefined)) {
      await set({ state: 'syncing', status: 'hosting', reason: LEGACY_PUBLICATION_REVIEW })
      return
    }
    try {
      const signal = stop.signal
      let perform: () => Promise<AssetSyncPublished>
      if (material !== undefined && castingKey !== undefined) {
        await set({ status: 'hosting', reason: undefined })
        perform = async () => await sync.selectVersion({ projectDir: project, kind, ...material, castingKey, signal })
      } else {
        let url = saved?.url, key = saved?.publish_key, parent = saved?.parent_asset_id
        const name = saved?.publish_name ?? (item.name.includes('｜') ? item.name : `全剧｜${CATEGORY_WORDS[kind]}｜${item.name}`)
        await set({ publish_name: name, publish_category: kind, status: undefined, reason: undefined })
        if (url === undefined) {
          const uploaded = await sync.upload({ projectDir: project, file, signal })
          if (uploaded.state === 'no-project') { await set({ state: 'no-project' }); return }
          if (uploaded.state === 'refused') { await set({ state: 'failed', reason: uploaded.reason }); return }
          url = uploaded.url
        }
        if (key === undefined) {
          // Read the first parent from receipts in this category. Reuse the saved parent and key for every later attempt.
          parent = item.versions.map(each => each.n === version.n ? undefined : each.jubian)
            .filter(each => each?.state === 'done' && typeof each.material_id === 'number' && typeof each.asset_id === 'string')
            .map(each => Number(each?.asset_id)).find(id => Number.isSafeInteger(id) && id > 0) ?? null
          const hash = createHash('sha256').update(`${project}\0${item.id}\0${String(version.n)}\0${url}\0${String(parent ?? '')}`)
          if (keyCategory !== undefined) hash.update(`\0${keyCategory}`)
          key = `muse-asset-publish-${hash.digest('hex').slice(0, 32)}`
        }
        await set({ url, publish_key: key, parent_asset_id: parent ?? null })
        const request: AssetSyncPublishRequest = { projectDir: project, kind, name, url, key,
          ...optional('parentAssetId', parent ?? undefined), ...optional('scriptId', saved?.script_id),
          ...optional('castingKey', castingKey), signal }
        perform = async () => await sync.publish(request)
      }
      const deadline = Date.now() + options.followMs
      for (;;) {
        const published = await perform()
        const ids = { script_id: published.scriptId,
          asset_id: published.assetId === null ? receipt.asset_id ?? null : String(published.assetId),
          material_id: published.materialId ?? receipt.material_id ?? null,
          hs_asset_id: published.hsAssetId ?? receipt.hs_asset_id ?? null }
        if (published.state === 'matchable') { await set({ state: 'done', status: 'matchable', reason: undefined, ...ids }); return }
        if (published.state === 'refused') { await set({ state: 'failed', status: undefined, reason: published.reason, ...ids }); return }
        if (Date.now() >= deadline) {
          const reason = published.reason
            ?? `剧变过了 ${Math.round(options.followMs / 60_000)} 分钟还没确认这张图；在资产卡上再选一次即可接着查`
          await set({ state: 'failed', status: 'hosting', reason, ...ids })
          return
        }
        await set({ status: 'hosting', reason: published.reason, ...ids })
        const live = (await inTurn(project, async () => await load(project)))?.items.find(each => each.id === item.id)
        if (live?.picked !== version.n || live.category !== item.category || live.casting_key !== item.casting_key) return
        await sleep(options.pollMs, undefined, { signal })
      }
    } catch (error) {
      if (stopped()) return
      await set({ state: 'failed', status: undefined, reason: messageOf(error) })
    }
  }

  // Character images registered or read at once: a waiter takes the slot a finished registration frees.
  let freeSlots = options.portraits?.concurrency ?? 0
  const slotWaiters: Array<() => void> = []
  const inSlot = async (work: () => Promise<void>): Promise<void> => {
    while (freeSlots === 0) await new Promise<void>((resolve) => { slotWaiters.push(resolve) })
    freeSlots -= 1
    try { await work() } finally {
      freeSlots += 1
      slotWaiters.shift()?.()
    }
  }
  /** A made version as registration needs it: its number, its saved file and the gateway's reference when it has one. */
  type MadeVersion = Pick<AssetVersion, 'n' | 'ref'> & { readonly file: string }
  /**
   * Register a made character version as a 剧变 portrait; free. A version the gateway holds no reference of is uploaded first.
   * A failure leaves the version without a portrait until its next registration: a card read or a pick.
   */
  const enrol = (portraits: AssetPortraitOptions, project: string, id: string, version: MadeVersion): Promise<void> =>
    own(`portrait\0${project}\0${id}\0${String(version.n)}`, async () => { await inSlot(async () => {
      const image = version.ref === undefined ? await portraits.service.upload(project, version.file, stop.signal)
        : brandString<MuseGenerationRef>(version.ref)
      const enrolled = await portraits.service.enrol(image, stop.signal)
      await changeVersion(project, id, version.n, () => ({ portrait: portraitRecord(enrolled) }))
    }) })
  /** Read a pending portrait's state from the gateway again. */
  const recheck = (portraits: AssetPortraitOptions, project: string, id: string, n: number, charId: MusePortraitId): Promise<void> =>
    own(`portrait-state\0${project}\0${id}\0${String(n)}`, async () => { await inSlot(async () => {
      const state = await portraits.service.status(charId, stop.signal)
      await changeVersion(project, id, n, () => ({ portrait: portraitRecord(state) }))
    }) })
  /**
   * Register the version in use of each character that has no portrait yet, and read a pending one again once its saved state
   * is older than `checkMs`.
   * @returns The work started or joined.
   */
  const portraitWork = (project: string, card: AssetCard): Array<Promise<void>> => {
    const portraits = options.portraits
    if (portraits === undefined) return []
    return card.items.flatMap((item) => {
      const picked = item.versions.find(version => version.n === item.picked && version.state === 'done')
      if (item.category !== 'character' || picked?.file === undefined) return []
      if (picked.portrait === undefined) return [enrol(portraits, project, item.id, { n: picked.n, file: picked.file, ref: picked.ref })]
      const stale = picked.portrait.status === 'pending' && Date.now() - Date.parse(picked.portrait.checked_at) >= portraits.checkMs
      return stale ? [recheck(portraits, project, item.id, picked.n, picked.portrait.char_id)] : []
    })
  }

  // Job reads of all followed images share one budget, so with many in flight each is read less often.
  let followed = 0
  const readEvery = (): number => Math.max(options.pollMs, Math.ceil(followed * options.pollMs / READS_PER_INTERVAL))

  /** Read a done image's job until it is done, then save it; a failure or a follow that runs out marks the version failed. */
  const followOne = async (project: string, item: AssetItem, version: AssetVersion): Promise<void> => {
    const since = Date.parse(version.at)
    const jobId = brandString<MuseGenerationJobId>(version.job_id ?? '')
    for (;;) {
      if (stopped()) return
      if (Date.now() - since > options.followMs) {
        await changeVersion(project, item.id, version.n, () => ({ state: 'failed', reason: `过了 ${Math.round(options.followMs / 60_000)} 分钟还没出完；可以用 generation_job get 查任务 ${version.job_id ?? ''}` }))
        return
      }
      let job
      try { job = await images.job(jobId, stop.signal) } catch (_error) {
        // A read that fails is tried again at the next interval; the gateway may be busy for a moment.
        if (stopped()) return
        await sleep(readEvery(), undefined, { signal: stop.signal }).catch(() => undefined)
        continue
      }
      if (job.state === 'queued' || job.state === 'running') {
        await sleep(readEvery(), undefined, { signal: stop.signal }).catch(() => undefined)
        continue
      }
      // The model that answered and the channels tried before it, as the gateway reports them, for checking each image.
      const attempts = job.attempts?.map(attempt => ({ model: attempt.model, error_kind: attempt.error_kind,
        ...(attempt.possible_double_charge === true ? { possible_double_charge: true } : {}) }))
      const made = { ...optional('model', job.model ?? undefined), ...optional('attempts', attempts) }
      if (job.state !== 'done') {
        await changeVersion(project, item.id, version.n, () => ({ state: 'failed', ...made,
          reason: job.error?.text ?? (job.state === 'canceled' ? '任务被取消了' : '网关不确定这张图出没出') }))
        return
      }
      const cost = job.cost?.fen ?? null
      let saved: string | undefined, ref: string | undefined, code: string | undefined
      try {
        const files = await images.saveInto(project, [ASSET_DIR, FOLDERS[item.category]], job, `${assetStem(item.name)}-v${version.n}`, stop.signal)
        for (const file of files) {
          if ('path' in file) { saved ??= file.path; ref ??= file.ref } else code ??= file.code
        }
      } catch (error) {
        if (stopped()) return
        code = generationFailure(error).code
      }
      const outcome = { first: false }
      const file = saved?.split(sep).join('/')
      await changeVersion(project, item.id, version.n, (_version, current) => {
        if (file === undefined) return { state: 'failed', cost_fen: cost, ...made, reason: `出好了但没存下来（${code ?? 'unavailable'}）` }
        outcome.first = current.picked === undefined || current.picked === version.redo_of
        return { state: 'done', cost_fen: cost, file, ...optional('ref', ref), ...made,
          ...(outcome.first ? { picked: version.n, casting_key: newCastingKey() } : {}) }
      })
      if (outcome.first) syncPicked(project, item.id, false)
      // Every new character version is registered at once, so a later pick of it can be used in a video right away.
      if (options.portraits !== undefined && item.category === 'character' && file !== undefined) {
        void enrol(options.portraits, project, item.id, { n: version.n, file, ref })
      }
      return
    }
  }
  const readCard = async (project: string): Promise<AssetCard | undefined> => await inTurn(project, async () => await load(project))
  const versionOf = (card: AssetCard | undefined, id: string, n: number) => {
    const item = card?.items.find(each => each.id === id)
    const version = item?.versions.find(each => each.n === n)
    return card === undefined || item === undefined || version === undefined ? undefined : { card, item, version }
  }
  const batchOf = (card: AssetCard, version: AssetVersion): AssetBatch | undefined =>
    card.batches?.find(batch => batch.request_id === version.batch)

  /** Submit an image that waited for its base. */
  const sendOne = (project: string, id: string, n: number): Promise<void> => own(`send\0${project}\0${id}\0${String(n)}`, async () => {
    const found = versionOf(await readCard(project), id, n)
    if (found === undefined) return
    const { card, item, version } = found
    if (version.state !== 'making' || version.job_id !== undefined || version.waits_for !== undefined || version.request_id === undefined) return
    const batch = batchOf(card, version)
    if (!promised.has(`${project}\0${version.request_id}`)) {
      await changeVersion(project, id, n, () => ({ state: 'failed', reason: 'Muse 重启过，这张没有接着提交；要的话再出一次' }))
      advance(project)
      return
    }
    try {
      const sent = await images.send(project, imageItem(project, item, version.base_file),
        { request_id: version.request_id, ...optional('project', card.title), carded: batch?.carded === true,
          ...optional('sessionId', batch?.session_id) }, stop.signal)
      await changeVersion(project, id, n, () => ({ job_id: sent.job_id, quote_fen: sent.fen, at: new Date().toISOString() }))
    } catch (error) {
      if (stopped()) return
      // A refused submission, such as an empty wallet, ends this image; nothing is sent again by itself.
      const failure = generationFailure(error)
      await changeVersion(project, id, n, () => ({ state: 'failed', reason: failure.reason ?? failure.code }))
    }
    advance(project)
  })

  /** Start whatever each version being made still needs, unless somebody is already doing it. */
  const follow = (project: string, card: AssetCard): void => {
    for (const item of card.items) {
      for (const version of item.versions) {
        if (version.state === 'making' && version.job_id !== undefined) {
          void own(`${project}\0${item.id}\0${String(version.n)}`, async () => {
            followed += 1
            try { await followOne(project, item, version) } finally { followed -= 1 }
            advance(project)
          })
        } else if (version.state === 'making' && version.waits_for === undefined && version.request_id !== undefined) {
          void sendOne(project, item.id, version.n)
        }
      }
    }
  }

  /** Request keys and batches a call is still submitting: their waiting images and notices stay until it has recorded the answer. */
  const submitting = new Set<string>()
  // What the person agreed to is held here too: the card file is the agent's to write, so it alone cannot allow spending.
  // A Host that restarted holds nothing, so a redo is asked about again and an image still waiting is not submitted.
  /** Images that wait for a base and are to be submitted once it is there, by project and request key. */
  const promised = new Set<string>()
  /** What each batch may still spend on redos, and the calls already counted against it, by project and batch. */
  const allowances = new Map<string, { fen: number; readonly counted: Set<string> }>()

  /** Release each image whose base is ready, and give up on one whose base never came. */
  const release = async (project: string, card: AssetCard): Promise<AssetCard> => {
    const ready = (version: AssetVersion, now: AssetCard): boolean => version.state === 'making'
      && version.waits_for !== undefined && ![...submitting].some(key => madeUnder(key, version))
      && now.items.find(each => each.id === version.waits_for)?.versions.some(each => each.state === 'making') !== true
    if (!card.items.some(item => item.versions.some(version => ready(version, card)))) return card
    return (await update(project, now => ({ value: undefined, card: { ...now, items: now.items.map(item => ({ ...item,
      versions: item.versions.map((version) => {
        if (!ready(version, now)) return version
        const base = now.items.find(each => each.id === version.waits_for)
        const good = base === undefined ? undefined
          : base.versions.find(each => each.n === base.picked && each.state === 'done') ?? newestImage(base)
        const { waits_for: _waited, ...rest } = version
        return good?.file === undefined ? { ...rest, state: 'failed' as const, reason: '定妆图没出成，这张没提交，没花钱' }
          : { ...rest, base_file: good.file }
      }) })) } }))).card
  }

  /** Tell the conversation of each batch whose images have ended since it was last told. */
  const report = async (project: string, card: AssetCard): Promise<void> => {
    const batches = options.batches
    if (batches === undefined) return
    for (const batch of card.batches ?? []) {
      if (submitting.has(batch.request_id)) continue
      const notice = batchNotice(card, batch, batches.redos)
      // A conversation that cannot be reached now is told at a later read of the card.
      if (notice === undefined || !await batches.notify(batch.session_id, notice.text, notice.summary)) continue
      await update(project, now => ({ value: undefined, card: { ...now,
        ...optional('batches', now.batches?.map(each => (each.request_id === batch.request_id ? { ...each, told: notice.told } : each))) } }))
    }
  }

  const moved = new Set<string>()
  /** Move a project's batches on after something in it settled; calls made while it runs are folded into one more round. */
  const advance = (project: string): void => {
    moved.add(project)
    void own(`advance\0${project}`, async () => {
      while (moved.delete(project) && !stopped()) {
        const card = await readCard(project)
        if (card === undefined) return
        const released = await release(project, card)
        follow(project, released)
        await report(project, released)
      }
      // A call that arrived as the work was ending is still marked, and starts it again.
    }).then(() => { if (moved.has(project) && !stopped()) advance(project) })
  }
  /** Follow every version being made that nobody follows yet, as after a restart of the Host. */
  const followAll = (project: string, card: AssetCard): void => {
    follow(project, card)
    const waits = card.items.some(item => item.versions.some(version => version.waits_for !== undefined))
    if (card.batches !== undefined || waits) advance(project)
    for (const item of card.items) {
      // A version in use that was never put into 剧变, as one picked before this Host could, goes now.
      const picked = item.versions.find(version => version.n === item.picked && version.state === 'done')
      if (picked !== undefined && item.category !== 'poster' && (picked.jubian === undefined || picked.jubian.state === 'syncing')) {
        syncPicked(project, item.id, false)
      }
    }
    void portraitWork(project, card)
  }

  const toolProject = async (exec: ToolRunContext, project: string | undefined): Promise<string> => {
    const cwd = exec.agent?.session.header.cwd
    if (cwd === undefined || cwd === '') fail('需要在一个有工作目录的对话里用资产卡。')
    return await assetProject(cwd as string, project)
  }
  /** A reference image named by the Bot, as the card keeps it: relative to the project, inside it, an image file. */
  const referenceOf = async (project: string, file: string): Promise<string> => {
    const full = await realpath(resolve(project, file)).catch(() => fail(`找不到参考图 ${file}。`))
    if (!isInside(project, full) || IMAGE_TYPES[extname(full).toLowerCase()] === undefined) fail(`参考图 ${file} 要是项目里的 png、jpg 或 webp。`)
    return relative(project, full).split(sep).join('/')
  }
  /** An asset as one image request: its own references, and its base's image last. */
  function imageItem(project: string, item: AssetItem, baseFile?: string): MuseImageItem {
    const files = [...item.files ?? [], ...(baseFile === undefined ? [] : [baseFile])]
    return { prompt: item.prompt + (baseFile === undefined ? '' : BASE_LINE),
      ...(item.ratio === undefined ? {} : { ratio: item.ratio }), ...optional('model', item.model),
      ...(files.length === 0 ? {} : { files: files.map(file => join(project, file)) }),
      ...(item.allow_text === true ? { allow_text: true } : {}),
      purpose: item.category === 'poster' ? 'poster' : 'asset' }
  }
  const output = {
    schema: { type: 'object', additionalProperties: true },
    render: (_args: unknown, result: Record<string, unknown>) => [{ type: 'text' as const, text: JSON.stringify(result) }],
  } as const

  ctx.effect(() => ctx.tools.register(defineTool({
    name: ASSET_CARD_TOOL, deferLoading: true,
    description: 'Show the asset card in the chat: every image asset of a drama (characters, scenes, props, posters) grouped by kind, with each asset\'s versions, the version in use, what each cost and a quote for the ones not made. The person can generate all, make another version of one, choose the version in use and quote an asset into the chat from the card. '
      + 'Call it with the assets taken from the script; each item needs a category, a name and the prompt the image is made from. Calling again with the same name and category (or id) changes that asset and keeps its versions; new names are added; remove takes ids away. '
      + 'Write each prompt in the layout the muse-asset-design skill gives for its kind. A scene is one asset with one image; add another asset for another angle only when a shot needs it. A character with several looks gets one asset per look, with base on each other look naming the main one, so they keep the same face. '
      + 'Each asset\'s quote is for its model and ratio, the ones muse_asset_generate makes it with; a price or an image from image_generate is for that call alone, and its image never becomes a version on the card. '
      + 'Assets this call could not quote are in cannot_quote with the gateway\'s code and reason; when the model or ratio is the cause, alternatives or channels list the models with the ratios and counts each makes, and naming one of them in model, or changing ratio, lets the card quote and make that asset. '
      + 'The card is kept in assets/asset-card.json of the project; images are saved as assets/<kind>/<name>-v<n>.<ext>, and image in the result is the file of the version in use, to use as the reference for later shots; image_model is the model that made it and image_retries how many channels the gateway tried and left before that model (image_possible_double_charge when one of them may have charged without a result), and every version\'s model and tries are kept in the card file. '
      + 'When the project\'s project_config.json names a 剧变 project, the version in use of each character, scene and prop is also published into that project\'s 剧变 asset library (free), ready for storyboard cards and videos once 剧变 has reviewed it; later versions of the same asset become versions of the same 剧变 asset, and jubian_asset_id in the result is its asset ID there. '
      + 'With Muse video on, each character\'s images are also registered with 剧变 as portraits (free) and this call waits for the version in use: portrait in the result (portrait:c_…) goes into video_generate refs for that character, and portrait_status is pending until the first video that uses it, then active, or failed with portrait_fail_reason (a video then uses the original image after the money card says so). '
      + 'The title also names the card in the web console, where the team sees it with each asset\'s prompt and with read, how many episodes of the script have been read for these assets. Calling it changes nothing that costs money; muse_asset_generate makes the images.',
    parameters: {
      project: { type: 'string', description: 'Drama project folder in the workspace; the workspace when omitted.' },
      title: { type: 'string', description: 'Drama title, written the same way every time; recorded with the images and naming the card in the web console.' },
      read: { type: 'object', additionalProperties: false, description: `How far the script has been read for these assets: done episodes of of in all, whole numbers with 1 ≤ of ≤ ${MAX_EPISODES} and 0 ≤ done ≤ of. Omitted keeps the saved value.`, properties: {
        done: { type: 'integer', required: true, description: 'Episodes read.' },
        of: { type: 'integer', required: true, description: 'Episodes in the script.' },
      } },
      items: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
        id: { type: 'string', description: 'An id from an earlier result, to change that asset.' },
        category: { type: 'string', required: true, enum: [...ASSET_CATEGORIES] },
        name: { type: 'string', required: true, description: 'Short name, as the script names it.' },
        prompt: { type: 'string', required: true, description: `Full image prompt, at most ${MAX_PROMPT} characters.` },
        ratio: { type: 'string', enum: [...GENERATION_RATIOS], description: 'Aspect ratio; the model default when omitted.' },
        model: { type: 'string', description: 'Image model ID from generation_job models, which lists the ratios and counts each model makes; this asset\'s quote and later versions use it. Omitted keeps the asset\'s model; an empty string goes back to the default: the first available model of the default image family that makes the ratio.' },
        files: { type: 'array', items: { type: 'string' }, description: 'Reference images in the project, such as a character\'s image for a poster.' },
        base: { type: 'string', description: 'For another look of a character: the id or name of the asset holding its main look, which is made first and becomes this one\'s reference. Omitted keeps the setting; an empty string removes it.' },
        allow_text: { type: 'boolean', description: 'true when the story needs readable words in the image, such as a prop\'s title, written out in the prompt; otherwise the prompt asks for no readable text. Omitted keeps the asset\'s setting.' },
      } } },
      remove: { type: 'array', items: { type: 'string' }, description: 'Ids of assets to take off the card; their saved images stay.' },
    },
    output: { ...output, presentationMeta: (_args, result) => ({ kind: ASSET_CARD_TOOL, project: result['project'] ?? null }) },
    async execute(args, exec) {
      const project = await toolProject(exec, args.project)
      if (args.read !== undefined && !isRead(args.read.done, args.read.of)) fail(`read 要是整数：1 ≤ of ≤ ${MAX_EPISODES}，0 ≤ done ≤ of。`)
      const notes: string[] = []
      const cannotQuote: JsonValue[] = []
      const { card } = await update(project, async (saved) => {
        const removed = new Set(args.remove ?? [])
        let items = saved.items.filter(item => !removed.has(item.id))
        let next = items.reduce((most, item) => Math.max(most, Number(/^a(\d+)$/u.exec(item.id)?.[1] ?? 0)), 0)
        const toQuote = new Set<string>()
        for (const given of args.items ?? []) {
          if (given.name.trim() === '' || given.prompt.trim() === '') fail('每个资产都要有名字和提示词。')
          if (promptText(given.prompt).length > MAX_PROMPT) fail(`${given.name.trim()} 的提示词超过 ${MAX_PROMPT} 字，出图网关不收。`)
          const files = given.files === undefined ? undefined
            : await Promise.all(given.files.map(async file => await referenceOf(project, file)))
          const known = given.id === undefined
            ? items.find(item => item.category === given.category && item.name === given.name.trim())
            : items.find(item => item.id === given.id) ?? fail(`资产卡里没有 ${given.id}。`)
          const model = given.model === undefined ? known?.model : given.model.trim() === '' ? undefined : given.model.trim()
          const fields = { category: given.category, name: given.name.trim(), prompt: given.prompt,
            ...(given.ratio === undefined ? {} : { ratio: given.ratio }), ...optional('model', model), ...(files === undefined ? {} : { files }),
            ...(given.allow_text === undefined ? {} : { allow_text: given.allow_text }) }
          if (known === undefined) {
            next += 1
            const item: AssetItem = { id: `a${next}`, ...fields, versions: [] }
            items = [...items, item]
            toQuote.add(item.id)
          } else {
            const changed = known.category !== fields.category || known.prompt !== fields.prompt
              || known.ratio !== (fields.ratio ?? known.ratio) || known.model !== model || files !== undefined
            const versions = known.category === fields.category ? known.versions
              : known.versions.map(version => reclassifyVersion(version, known.category, fields.category))
            const { model: _replaced, ...kept } = known
            const current = { ...kept, ...fields, versions }
            const selected = current.picked === undefined || known.category === current.category
              ? current : chooseAssetVersion(current, current.picked, true)
            items = items.map(item => (item.id === known.id ? selected : item))
            if (changed || known.quote_fen === undefined) toQuote.add(known.id)
          }
        }
        if (items.length > MAX_ITEMS) fail(`一张资产卡最多 ${MAX_ITEMS} 个资产。`)
        // Bases are resolved after every asset of the call is on the card, so a look may name one listed after it.
        for (const given of args.items ?? []) {
          if (given.base === undefined) continue
          const look = items.find(item => (given.id === undefined
            ? item.category === given.category && item.name === given.name.trim() : item.id === given.id)) as AssetItem
          const named = given.base.trim()
          const base = named === '' ? undefined : items.find(item => item.id === named)
            ?? items.find(item => item.category === 'character' && item.name === named) ?? fail(`资产卡里没有 base ${named}。`)
          if (base !== undefined && (base.id === look.id || base.base !== undefined || items.some(item => item.base === look.id))) {
            fail(`${look.name} 的 base 要是另一个自己没有 base 的资产（主造型）。`)
          }
          items = items.map(item => (item.id === look.id ? { ...item, base: base?.id } : item))
        }
        const kept = new Set(items.map(item => item.id))
        items = items.map(item => (item.base !== undefined && !kept.has(item.base) ? { ...item, base: undefined } : item))
        const quoteOf = async (part: readonly AssetItem[]) =>
          await images.quote(exec, { ...optional('project', args.title ?? saved.title), items: part.map(item => imageItem(project, item)) })
        const priced = (of: ReadonlyMap<string, number | null | undefined>) => {
          items = items.map((item) => {
            if (!of.has(item.id)) return item
            const { quote_fen: _old, ...rest } = item
            const fen = of.get(item.id)
            return fen === undefined ? rest : { ...rest, quote_fen: fen }
          })
        }
        // An unquoted asset loses its earlier quote, which was for another model, ratio or prompt; the next call quotes it again.
        const refused = (item: AssetItem, error: unknown) => {
          exec.signal.throwIfAborted()
          const { state: _state, guidance: _guidance, ...failure } = generationFailure(error)
          cannotQuote.push(generationResult({ id: item.id, name: item.name, ...optional('model', item.model), ...optional('ratio', item.ratio),
            ...failure }))
          priced(new Map([[item.id, undefined]]))
        }
        const quoting = items.filter(item => toQuote.has(item.id))
        for (let start = 0; start < quoting.length; start += images.maxItems) {
          const part = quoting.slice(start, start + images.maxItems)
          try {
            const prices = await quoteOf(part)
            priced(new Map(part.map((item, index) => [item.id, prices[index] ?? null])))
          } catch (error) {
            exec.signal.throwIfAborted()
            // One asset the gateway cannot quote refuses the whole part, so each of several is quoted alone to name the ones it refuses.
            for (const item of part) {
              if (part.length === 1) { refused(item, error); continue }
              try { priced(new Map([[item.id, (await quoteOf([item]))[0] ?? null]])) } catch (alone) { refused(item, alone) }
            }
          }
        }
        return { value: undefined, card: { version: 1, ...optional('title', args.title ?? saved.title), ...optional('read', args.read ?? saved.read),
          items, ...optional('batches', saved.batches) } }
      })
      if (cannotQuote.length > 0) notes.push(`有 ${cannotQuote.length} 个资产按现在的提示词、模型和比例报不出价，卡上不显示它们的价钱，muse_asset_generate 也可能出不了；原因和能用的模型在 cannot_quote 里`)
      followAll(project, card)
      // The summary names each character's portrait for video references, so this call waits for their registration.
      await Promise.all(portraitWork(project, card))
      const latest = await inTurn(project, async () => await loadOrEmpty(project))
      const unregistered = options.portraits === undefined ? 0 : latest.items.filter(item => item.category === 'character'
        && item.versions.some(version => version.n === item.picked && version.state === 'done' && version.portrait === undefined)).length
      if (unregistered > 0) notes.push(`有 ${unregistered} 个角色的人像这次没登记上，视频先用它们的图片文件；下次读资产卡会再试`)
      return { ...summaryOf(project, latest), ...(cannotQuote.length === 0 ? {} : { cannot_quote: cannotQuote }),
        ...(notes.length === 0 ? {} : { notes }) }
    },
  })), `muse-account: ${ASSET_CARD_TOOL}`)

  const redos = options.batches?.redos ?? 0
  const batchNote = options.batches === undefined ? ''
    : `The spending question names the first price and the most the call can cost if each image is made again ${redos} times. When the whole batch has ended, a notice comes to this conversation listing each image and the batch number: look at them, change the prompt of any you find wanting with muse_asset_card, and call this again with its id, a new request_id and redo_of_batch; within the agreed amount nobody is asked again. `
  ctx.effect(() => ctx.tools.register(defineTool({
    name: ASSET_GENERATE_TOOL, deferLoading: true,
    description: 'Make images for the asset card through the company gateway, charged to the signed-in person: one new version of each asset named, or of every asset not made yet (and every one whose last try failed) when ids is omitted. '
      + 'Name every asset that needs making in one call: they are made at the same time. A look with a base is submitted once its base has an image, and a base with no image yet is made with it. '
      + 'Each asset is made with the model and ratio the card quotes it at. It quotes, asks the owner\'s spending rule once for the whole call (the money card appears only from the owner\'s limit up) and returns once the images are submitted; the card shows each image as it is done and saves it into the project, so nothing more needs calling. '
      + batchNote
      + 'An asset already being made is skipped. After an uncertain result, call again with the same request_id and ids to read the original receipts; never use a new request_id for the same images.',
    parameters: {
      project: { type: 'string', description: 'Drama project folder in the workspace; the workspace when omitted.' },
      ids: { type: 'array', items: { type: 'string' }, description: 'Asset ids to make one more version of.' },
      request_id: { type: 'string', required: true, description: 'Stable submission key of 1–50 letters, digits, - or _.' },
      redo_of_batch: { type: 'string', description: 'The batch number from a batch\'s notice, when making again images of it you found wanting; ids names them.' },
    },
    output,
    async execute(args, exec) {
      const project = await toolProject(exec, args.project)
      if (!/^[A-Za-z0-9_-]{1,50}$/u.test(args.request_id)) fail('request_id 必须是 1–50 个字母、数字、- 或 _。')
      const card = await load(project) ?? fail('这个项目还没有资产卡；先用 muse_asset_card 列出资产。')
      const earlier = args.redo_of_batch === undefined ? undefined
        : card.batches?.find(batch => batch.request_id === args.redo_of_batch) ?? fail(`资产卡里没有批次 ${args.redo_of_batch}。`)
      if (earlier !== undefined && args.ids === undefined) fail('重出要在 ids 里写明是哪几个资产。')
      if (args.redo_of_batch === args.request_id) fail('重出要换一个新的 request_id。')
      const wanted = args.ids === undefined
        ? card.items.filter(item => ['not-made', 'failed'].includes(assetState(item)))
        : args.ids.map(id => card.items.find(item => item.id === id) ?? fail(`资产卡里没有 ${id}。`))
      const making = wanted.filter(item => assetState(item) === 'making' && !item.versions.some(version => madeUnder(args.request_id, version)))
      const asked = wanted.filter(item => !making.includes(item))
      const baseOf = (item: AssetItem): AssetItem | undefined => card.items.find(each => each.id === item.base)
      // A look whose base has no image and none on the way gets its base made too.
      const needed = asked.flatMap((item) => {
        const base = baseOf(item)
        return base === undefined || asked.includes(base) || assetState(base) === 'making' || newestImage(base) !== undefined ? [] : [base]
      })
      const chosen = [...new Set([...needed, ...asked])]
      if (chosen.length === 0) return { state: 'nothing', ...(making.length === 0 ? {} : { skipped_making: making.map(item => item.id) }), summary: '没有要出的图。' }
      const waiting = chosen.filter((item) => {
        const base = baseOf(item)
        return base !== undefined && (chosen.includes(base) || assetState(base) === 'making')
      })
      const ready = chosen.filter(item => !waiting.includes(item))
      /** The image a look is made from now: its base's version in use, else its newest. */
      const baseFile = (item: AssetItem): string | undefined => {
        const base = baseOf(item)
        if (base === undefined) return undefined
        return (base.versions.find(version => version.n === base.picked && version.state === 'done') ?? newestImage(base))?.file
      }
      const prices = new Map<string, number | null>()
      for (let start = 0; start < chosen.length; start += images.maxItems) {
        const part = chosen.slice(start, start + images.maxItems)
        const quoted = await images.quote(exec, { ...optional('project', card.title), items: part.map(item => imageItem(project, item)) })
        part.forEach((item, index) => prices.set(item.id, quoted[index] ?? null))
      }
      const total = [...prices.values()].some(price => price === null) ? null
        : [...prices.values()].reduce<number>((sum, price) => sum + (price ?? 0), 0)
      const allowance = earlier === undefined ? undefined : allowances.get(`${project}\0${earlier.request_id}`)
      const counted = allowance?.counted.has(args.request_id) === true
      const refusal = earlier === undefined ? undefined
        : redoRefusal(card, earlier, chosen.map(item => ({ item, fen: prices.get(item.id) ?? null })), redos, args.request_id)
          ?? (allowance === undefined ? 'Muse 重启过，那一批的同意记录没了'
            : !counted && (total ?? 0) > allowance.fen ? '超过了那一批同意的金额' : undefined)
      const covered = options.batches !== undefined && refusal === undefined ? earlier : undefined
      if (covered !== undefined && allowance !== undefined && !counted) {
        allowance.fen -= total ?? 0
        allowance.counted.add(args.request_id)
      }
      // Making images again within what the person agreed to for their batch is not asked about; anything else is asked
      // once for the whole call, for the most it can cost.
      const approved = covered === undefined
        ? await images.approve(exec, batchCardText(card.title, chosen.length, total, redos), total === null ? null : total * (1 + redos))
        : { carded: covered.carded }
      if ('refused' in approved) {
        return { state: 'not-confirmed', submitted: 0, of: chosen.length, reason: approved.refused, results: [],
          guidance: 'Nothing was submitted or charged. The same call can be sent again unchanged once the person agrees.' }
      }
      const sessionId = exec.agent?.id
      // The batch this call's versions count against: the one it makes images of again, or a new one of its own.
      const batchId = covered?.request_id ?? (options.batches === undefined || sessionId === undefined ? undefined : args.request_id)
      /** What a new version of this call records about its batch; one made again names the version it was made for. */
      const tag = (item: AssetItem): Pick<AssetVersion, 'batch' | 'redo_of'> => {
        const replaced = earlier === undefined ? undefined
          : (item.versions.find(version => version.n === item.picked && version.state === 'done') ?? newestImage(item) ?? item.versions.at(-1))?.n
        return { ...optional('batch', batchId), ...optional('redo_of', replaced) }
      }
      const waitKey = (item: AssetItem): string => `${args.request_id}-w-${item.id}`
      for (const item of waiting) promised.add(`${project}\0${waitKey(item)}`)
      if (covered === undefined && batchId !== undefined && total !== null) {
        allowances.set(`${project}\0${batchId}`, { fen: total * redos, counted: new Set() })
      }
      const results: JsonValue[] = []
      let submitted = 0
      const held = [args.request_id, ...(batchId === undefined ? [] : [batchId])]
      for (const key of held) submitting.add(key)
      try {
        // The batch and the looks that wait are recorded before anything is submitted.
        await update(project, (now) => {
          const items = now.items.map((item) => {
            const recorded = item.versions.some(version => version.request_id === waitKey(item))
            if (recorded || !waiting.some(each => each.id === item.id)) return item
            const n = item.versions.reduce((most, version) => Math.max(most, version.n), 0) + 1
            const version: AssetVersion = { n, state: 'making', at: new Date().toISOString(), request_id: waitKey(item),
              quote_fen: prices.get(item.id) ?? null, ...optional('waits_for', item.base), ...tag(item) }
            return { ...item, versions: [...item.versions, version] }
          })
          const known = now.batches?.some(batch => batch.request_id === batchId) === true
          const batches = batchId === undefined || sessionId === undefined || known
            ? now.batches
            : [...now.batches ?? [], { request_id: batchId, session_id: sessionId, carded: approved.carded,
              ids: chosen.map(item => item.id), limit_fen: total === null ? null : total * (1 + redos) }].slice(-BATCHES_KEPT)
          return { value: undefined, card: { ...now, items, ...optional('batches', batches) } }
        })
        for (let start = 0, part = 1; start < ready.length; start += images.maxItems, part += 1) {
          const chunk = ready.slice(start, start + images.maxItems)
          const key = ready.length <= images.maxItems ? args.request_id : `${args.request_id}-p${part}`
          const answer = await images.submit(exec, { label: `资产卡生图${card.title === undefined ? '' : `「${card.title}」`}`, request_id: key,
            ...optional('project', card.title), items: chunk.map(item => imageItem(project, item, baseFile(item))), approved })
          if (answer.state === 'not-confirmed') break
          results.push(answer.result)
          const at = new Date().toISOString()
          const { card: written } = await update(project, now => ({ value: undefined, card: { ...now,
            items: now.items.map((item) => {
              const place = chunk.findIndex(each => each.id === item.id)
              const outcome = answer.items[place]
              if (place < 0 || outcome === undefined) return item
              // A repeat of the same request reads the original receipt: the version it made stays the one version.
              const again = item.versions.find(version => version.request_id === outcome.request_id)
              const n = again?.n ?? item.versions.reduce((most, version) => Math.max(most, version.n), 0) + 1
              const from = optional('base_file', baseFile(chunk[place] as AssetItem))
              const counted = again === undefined ? tag(chunk[place] as AssetItem)
                : { ...optional('batch', again.batch), ...optional('redo_of', again.redo_of) }
              const version: AssetVersion = again?.state === 'done' ? again : outcome.job_id === undefined
                ? { n, state: 'failed', at, request_id: outcome.request_id, quote_fen: outcome.fen, reason: outcome.reason ?? outcome.code ?? 'unavailable',
                  ...counted }
                : { n, state: 'making', at: again?.at ?? at, request_id: outcome.request_id, job_id: outcome.job_id, quote_fen: outcome.fen,
                  ...from, ...counted }
              if (outcome.job_id !== undefined) submitted += 1
              return { ...item,
                versions: again === undefined ? [...item.versions, version] : item.versions.map(each => (each.n === n ? version : each)) }
            }) } }))
          follow(project, written)
        }
      } finally {
        for (const key of held) submitting.delete(key)
        const written = await readCard(project)
        if (written !== undefined) followAll(project, written)
      }
      return { state: submitted + waiting.length === chosen.length ? 'submitted' : 'partial', submitted, of: chosen.length,
        ...optional('batch', batchId),
        ...(earlier === undefined ? {} : { redo_covered: covered !== undefined, ...optional('not_covered_because', refusal) }),
        ...(waiting.length === 0 ? {} : { waiting_for_base: waiting.map(item => item.id) }),
        ...(making.length === 0 ? {} : { skipped_making: making.map(item => item.id) }),
        results,
        guidance: options.batches === undefined
          ? `The card shows each image when it is done and saves it into the project; muse_asset_card reads the files back. ${IMAGE_CHECK}`
          : BATCH_GUIDANCE }
    },
  })), `muse-account: ${ASSET_GENERATE_TOOL}`)

  // This tool spends money, so its spending is asked under every permission mode, as image_generate's is.
  ctx.inject(['approval'], (scope) => {
    const approval = scope.get('approval')
    if (approval !== undefined) scope.effect(() => approval.allowMoneyAsks(ASSET_GENERATE_TOOL), `muse-account: ${ASSET_GENERATE_TOOL} asks spending under every policy`)
  })

  const requestProject = async (sessionId: unknown, project: unknown, signal: AbortSignal): Promise<string | Response> => {
    if (typeof sessionId !== 'string' || sessionId === '' || sessionId.length > 256) return refuse(400, 'sessionId required')
    const workspace = (await ctx.sessionPersistence.stat(SessionId(sessionId), { signal }))?.header.cwd
    if (workspace === undefined || workspace === '') return refuse(404, 'session not found')
    try { return await assetProject(workspace, typeof project === 'string' && project !== '' ? project : undefined) } catch (error) { return refuse(403, messageOf(error)) }
  }
  const route = (path: string, methods: Array<'GET' | 'POST'>, handle: (request: Request) => Promise<Response>): void => {
    ctx.effect(() => ctx.connection.fetch.register({ path, methods, requestBody: 'buffered', fetch: async (request) => {
      try { return await handle(request) } catch (error) { return refuse(error instanceof ToolArgsError ? 400 : 500, messageOf(error)) }
    } }), `muse-account: ${path}`)
  }

  route('/api/muse-asset/card', ['GET'], async (request) => {
    const url = new URL(request.url)
    const project = await requestProject(url.searchParams.get('sessionId'), url.searchParams.get('project'), request.signal)
    if (project instanceof Response) return project
    const card = await inTurn(project, async () => await load(project))
    if (card !== undefined) followAll(project, card)
    return json({ project, card: card ?? { version: 1, items: [] } })
  })

  route('/api/muse-asset/image', ['GET'], async (request) => {
    const url = new URL(request.url)
    const project = await requestProject(url.searchParams.get('sessionId'), url.searchParams.get('project'), request.signal)
    if (project instanceof Response) return project
    const path = url.searchParams.get('path') ?? ''
    if (path === '' || path.includes('\0')) return refuse(400, 'path required')
    const file = await realpath(resolve(project, path)).catch(() => undefined)
    const type = file === undefined ? undefined : IMAGE_TYPES[extname(file).toLowerCase()]
    if (file === undefined || type === undefined) return refuse(404, 'not found')
    const assets = await realpath(join(project, ASSET_DIR)).catch(() => undefined)
    if (assets === undefined || !isInside(project, assets) || !isInside(assets, file)) return refuse(403, 'the image is outside the assets folder')
    if (!(await lstat(file)).isFile()) return refuse(404, 'not found')
    return new Response(await readFile(file), { headers: { 'content-type': type, 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' } })
  })

  route('/api/muse-asset/pick', ['POST'], async (request) => {
    const body: unknown = await request.json().catch(() => undefined)
    if (!isObject(body) || typeof body['id'] !== 'string' || typeof body['n'] !== 'number') return refuse(400, 'id and n required')
    const project = await requestProject(body['sessionId'], body['project'], request.signal)
    if (project instanceof Response) return project
    const id = body['id'], n = body['n']
    const { card } = await update(project, (saved) => {
      const item = saved.items.find(each => each.id === id) ?? fail(`资产卡里没有 ${id}。`)
      if (!item.versions.some(version => version.n === n && version.state === 'done')) fail(`${CATEGORY_WORDS[item.category]}「${item.name}」没有做好的第 ${n} 版。`)
      return { value: undefined, card: { ...saved, items: saved.items.map(each => (each.id === id ? chooseAssetVersion(each, n) : each)) } }
    })
    syncPicked(project, id, true)
    void portraitWork(project, card)
    return json({ project, card })
  })
}
