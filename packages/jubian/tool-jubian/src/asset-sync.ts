/**
 * `jubianAssetSync`: put one image of a local drama project into that drama's 剧变 asset library, for a Host service that
 * keeps its own record of which image is in use (Muse's asset card). It uploads the file as a reference image and registers
 * it as a character, scene or prop of the project named by `jubian_script_id` in the project's `project_config.json`.
 * `publish` does what registration does and then waits for 剧变's hosting review and confirms the version as cast, so storyboard
 * cards and videos can use it like an image 剧变 generated; with an existing asset it adds the image as that asset's new version.
 * No step generates anything or costs money; writes go through the same write ledger, idempotency keys and readback as
 * `jubian_asset register` and `publish`.
 *
 * @module
 */
import { readFile, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { JubianError, type JubianClient, type JubianLedger } from '@deepseek-ai/dsh-jubian'
import { publishImageAsset, selectImageAssetVersion, type AssetPublication, type AssetPublishOptions } from './asset-publish.ts'
import { registerImageAsset, type AssetRegistrationScanOptions } from './asset-register.ts'
import { requireAssetNameLength, type AssetNameLimit } from './naming.ts'
import { uploadReferenceBytes, type ReferenceUploadDeps } from './reference.ts'
import { recoveryProject } from './video-recovery-project.ts'

/** The service name other plugins read with `ctx.get`. */
export const ASSET_SYNC_SERVICE = 'jubianAssetSync'

/** The 剧变 asset type of each kind an image asset can be; 剧变 has no poster type. */
export const ASSET_SYNC_TYPES = { character: 1, scene: 2, prop: 3 } as const

/** A kind of asset 剧变 can hold. */
export type AssetSyncKind = keyof typeof ASSET_SYNC_TYPES

/** What uploading one image did. */
export type AssetSyncUpload =
  | { readonly state: 'uploaded'; readonly url: string }
  | { readonly state: 'no-project' }
  | { readonly state: 'refused'; readonly reason: string }

/** What registering one uploaded image did. */
export interface AssetSyncRegistration {
  /** `verified` when the readback found exactly this asset; other values are the ledger's readback states. */
  readonly status: string
  readonly scriptId: number
  readonly assetId: string | null
}

/** One image to upload: the project folder and the image inside it. */
export interface AssetSyncUploadRequest {
  readonly projectDir: string
  readonly file: string
  readonly signal?: AbortSignal | undefined
}

/** One uploaded image to register: the project folder, the kind, the asset name, the uploaded URL and a stable key. */
export interface AssetSyncRegisterRequest {
  readonly projectDir: string
  readonly kind: AssetSyncKind
  readonly name: string
  readonly url: string
  readonly key: string
}

/** One uploaded image to publish: as `AssetSyncRegisterRequest`, plus the existing asset it becomes a version of. */
export interface AssetSyncPublishRequest extends AssetSyncRegisterRequest {
  readonly parentAssetId?: number | undefined
  readonly scriptId?: number | undefined
  readonly castingKey?: string | undefined
  readonly signal?: AbortSignal | undefined
}

/** One exact previously published image and this selection's stable casting key. */
export interface AssetSyncSelectionRequest {
  readonly projectDir: string
  readonly kind: AssetSyncKind
  readonly scriptId: number
  readonly assetId: number
  readonly materialId: number
  readonly url: string
  readonly castingKey: string
  readonly signal?: AbortSignal | undefined
}

/** Puts one image of a local drama project into its 剧变 asset library. */
export interface JubianAssetSync {
  /**
   * Upload an image file of the project as a reference image. Free; makes one object in the provider's bucket.
   * @param request - The project folder and the image inside it.
   * @returns The uploaded URL, `no-project` when the folder names no 剧变 project, or `refused` with the reason.
   */
  upload(request: AssetSyncUploadRequest): Promise<AssetSyncUpload>
  /**
   * Register an uploaded image as an asset of the project. Free; one ledger record per key, so the same key never registers twice.
   * @param request - The project folder, the kind, the asset name, the uploaded URL and a stable key.
   * @returns The readback status and the asset ID when one was found.
   * @throws {JubianError} When the key was used with other arguments, the name is too long, or 剧变 cannot be reached.
   */
  register(request: AssetSyncRegisterRequest): Promise<AssetSyncRegistration>
  /**
   * Publish an uploaded image so storyboard cards and videos can use it: register it as a new asset, or add it as a version of
   * `parentAssetId`, wait for 剧变's hosting review and confirm it as cast. Free; a repeated call with the same key continues
   * without writing twice.
   * @param request - The project folder, the kind, the asset name, the uploaded URL, a stable key and an optional existing asset.
   * @returns Where the publication stands, with the asset, version and hosting IDs found so far.
   * @throws {JubianError} When the project names no 剧变 project, the name is too long, the existing asset does not fit, or 剧变
   *   cannot be reached.
   */
  publish(request: AssetSyncPublishRequest): Promise<AssetPublication>
  /**
   * Confirm a saved published material as the version in use and read it back.
   * @param request - The bound project folder, exact material and this selection's stable casting key.
   * @returns The version's current state in 剧变.
   * @throws {JubianError} The project binding changed or the saved material identity cannot be verified.
   */
  selectVersion(request: AssetSyncSelectionRequest): Promise<AssetPublication>
}

/** What the service writes and reads with. */
export interface AssetSyncDeps {
  readonly client: JubianClient
  readonly ledger: JubianLedger
  readonly scan: AssetRegistrationScanOptions
  readonly nameLimit?: AssetNameLimit | undefined
  readonly upload?: ReferenceUploadDeps | undefined
  /** Publication timing and readback bounds. */
  readonly publish: Pick<AssetPublishOptions, 'inventory' | 'waitMs' | 'pollMs'>
  /** The upload and registration steps; `uploadReferenceBytes` and `registerImageAsset` when not given. */
  readonly steps?: {
    readonly upload: typeof uploadReferenceBytes
    readonly register: typeof registerImageAsset
    readonly publish: typeof publishImageAsset
  } | undefined
}

const inside = (root: string, path: string): boolean => {
  const rest = relative(root, path)
  return rest !== '' && rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest)
}

/** The project's 剧变 ID, or nothing when the folder has no `project_config.json` naming one. */
async function scriptIdOf(projectDir: string, signal?: AbortSignal): Promise<{ directory: string; scriptId: number } | undefined> {
  try {
    const project = await recoveryProject(resolve(projectDir), signal)
    return { directory: project.directory, scriptId: project.scriptId }
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw new JubianError('INVALID_ARGUMENT', `项目的 project_config.json 读不出 jubian_script_id：${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * Make the service.
 * @param deps - The 剧变 transport and ledger of `tool-jubian`, the inventory bounds of registration and the name ceiling.
 * @returns The service.
 */
export function jubianAssetSync(deps: AssetSyncDeps): JubianAssetSync {
  return {
    async upload({ projectDir, file, signal }) {
      const project = await scriptIdOf(projectDir, signal)
      if (project === undefined) return { state: 'no-project' }
      const full = await realpath(resolve(project.directory, file)).catch(() => undefined)
      if (full === undefined || !inside(project.directory, full)) return { state: 'refused', reason: '图片不在项目文件夹里' }
      const bytes = await readFile(full, signal === undefined ? {} : { signal })
      const answer = await (deps.steps?.upload ?? uploadReferenceBytes)(deps.client, bytes, deps.upload ?? {})
      const url = answer['materialUrl']
      if (typeof url === 'string') return { state: 'uploaded', url }
      return { state: 'refused', reason: typeof answer['guidance'] === 'string' ? answer['guidance'] : '图片没有上传' }
    },
    async register({ projectDir, kind, name, url, key }) {
      const project = await scriptIdOf(projectDir)
      if (project === undefined) throw new JubianError('INVALID_ARGUMENT', '项目没有 project_config.json 的 jubian_script_id，不能登记到剧变')
      requireAssetNameLength(name, deps.nameLimit, 'asset_name')
      const result = await (deps.steps?.register ?? registerImageAsset)(deps.client, deps.ledger, { script_id: project.scriptId,
        asset_type: ASSET_SYNC_TYPES[kind], asset_name: name, asset_url: url, idempotency_key: key }, deps.scan)
      const assetId = result['created_asset_id']
      return { status: typeof result['status'] === 'string' ? result['status'] : 'unconfirmed', scriptId: project.scriptId,
        assetId: typeof assetId === 'string' || typeof assetId === 'number' ? String(assetId) : null }
    },
    async publish({ projectDir, kind, name, url, key, parentAssetId, scriptId, castingKey, signal }) {
      const project = await scriptIdOf(projectDir, signal)
      if (project === undefined) throw new JubianError('INVALID_ARGUMENT', '项目没有 project_config.json 的 jubian_script_id，不能发布到剧变')
      if (scriptId !== undefined && project.scriptId !== scriptId) throw new JubianError('INVALID_ARGUMENT', '剧变项目已改变，请核对原发布回执')
      requireAssetNameLength(name, deps.nameLimit, 'asset_name')
      return await (deps.steps?.publish ?? publishImageAsset)(deps.client, deps.ledger, { scriptId: project.scriptId,
        assetType: ASSET_SYNC_TYPES[kind], name, url, key, parentAssetId },
      { ...deps.publish, scan: deps.scan, signal, castingKey, ...(deps.steps === undefined ? {} : { register: deps.steps.register }) })
    },
    async selectVersion({ projectDir, kind, scriptId, assetId, materialId, url, castingKey, signal }) {
      const project = await scriptIdOf(projectDir, signal)
      if (project?.scriptId !== scriptId) throw new JubianError('INVALID_ARGUMENT', '剧变项目已改变，请核对原版本回执')
      return await selectImageAssetVersion(deps.client, deps.ledger, {
        scriptId, assetType: ASSET_SYNC_TYPES[kind], assetId, materialId, url, castingKey,
      }, { ...deps.publish, scan: deps.scan, signal })
    },
  }
}
