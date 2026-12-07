/**
 * Local reference-image upload: read a file, align it, and put it where the
 * workbench puts its own references.
 *
 * `gpt-image-2` accepts references as HTTPS URLs only, and the URL that works is
 * one the provider's own bucket serves. The destination is therefore read from
 * the public frontend bundle at call time rather than stored, and the upload is
 * signed with the object-storage scheme that bundle uses.
 *
 * Alignment is the one step this package cannot do itself: both edges must be
 * multiples of 16, and Node ships no image codec while this package adds no
 * runtime dependency. An already-aligned file is uploaded byte for byte; an
 * unaligned one is handed to the local `ffmpeg` binary when one can be found,
 * and otherwise the call fails with the exact size the caller must produce. It
 * never uploads an unaligned file silently — that would be a different request
 * from the one the provider's own client makes.
 */
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { JubianError, type JubianClient } from '@deepseek-ai/dsh-jubian'
import {
  alignedReferenceSize, buildReferenceObjectKey, extractAppScriptUrl, extractTosUploadConfig,
  readReferenceAudio, readReferenceImage, referenceMaterialItem, signTosObjectPut,
} from '@deepseek-ai/dsh-jubian-api'
import type { ReferenceFormat, ReferenceImage, TosUploadConfig } from '@deepseek-ai/dsh-jubian-api'

/** The workbench origin whose bundle carries the upload destination. */
const FRONTEND_URL = 'https://web.jubianai.net/'

/** One re-encode request, as the seam receives it. */
export interface ScaleRequest {
  /** The original file bytes. */
  bytes: Uint8Array
  /** The size the file actually has. */
  width: number
  height: number
  format: ReferenceFormat
  /** The size the provider's pipeline requires. */
  target: { width: number; height: number }
  /** Cancel local preparation; omission lets the re-encode finish normally. */
  signal?: AbortSignal
}

/** Everything the upload path takes from the outside world, injectable for tests. */
export interface ReferenceUploadDeps {
  /** Transport for the frontend bundle and the object upload. */
  fetch?: typeof fetch
  /** Re-encode step; defaults to a local `ffmpeg` run. */
  scaleImage?: (request: ScaleRequest) => Promise<Uint8Array>
  /** Clock used for the object key and the signature. */
  now?: () => Date
  /** Explicit `ffmpeg` path, taking precedence over the environment. */
  ffmpegPath?: string
}

/** Where a local `ffmpeg` may be found, in resolution order. */
const FFMPEG_ENV = ['DSH_JUBIAN_FFMPEG', 'FFMPEG_PATH', 'MUSE_FFMPEG_EXECUTABLE'] as const

/** The file extension one detected container format uses. */
const EXTENSIONS: Record<ReferenceFormat, string> = { jpeg: '.jpg', png: '.png', webp: '.webp' }

function fail(code: 'CONTRACT_CHANGED' | 'NETWORK_ERROR' = 'CONTRACT_CHANGED'): never {
  throw new JubianError(code)
}

/** Resolve the `ffmpeg` binary this call will use, or null when none is configured. */
function ffmpegBinary(explicit: string | undefined): string {
  if (explicit !== undefined && explicit.trim()) return explicit
  for (const name of FFMPEG_ENV) {
    const value = process.env[name]
    if (value !== undefined && value.trim()) return value
  }
  return 'ffmpeg'
}

/**
 * Re-encode one image to the required size with a local `ffmpeg`.
 *
 * The scale filter is the only transformation: the provider's rule is about the
 * frame's edges, not about its content, and re-encoding at all is what makes the
 * new size true of the pixels rather than only of a header.
 * @param request - Source bytes, detected format, target size and optional cancellation signal.
 * @param explicitPath - Configured binary path, or undefined to use the environment.
 * @returns The normalized bytes in the source format, after the child closes and temporary files are removed.
 * @throws {JubianError} `CONTRACT_CHANGED` when no usable `ffmpeg` produced a readable result.
 * @throws The cancellation reason when the supplied signal aborts preparation.
 */
export async function scaleImageWithFfmpeg(request: ScaleRequest, explicitPath?: string): Promise<Uint8Array> {
  request.signal?.throwIfAborted()
  const directory = await mkdtemp(join(tmpdir(), 'jubian-reference-'))
  const extension = EXTENSIONS[request.format]
  const source = join(directory, `source${extension}`)
  const target = join(directory, `prepared${extension}`)
  try {
    await writeFile(source, request.bytes)
    try {
      await new Promise<void>((resolve, reject) => {
        let failure: Error | null = null
        const child = execFile(ffmpegBinary(explicitPath),
          ['-y', '-hide_banner', '-loglevel', 'error', '-i', source,
            '-vf', `scale=${request.target.width}:${request.target.height}`, '-frames:v', '1', target],
          { windowsHide: true, maxBuffer: 4 * 1024 * 1024,
            ...(request.signal === undefined ? {} : { signal: request.signal }) },
          (error) => { failure = error })
        child.once('close', () => {
          if (failure === null) resolve()
          else reject(failure)
        })
      })
    } catch (_error) {
      request.signal?.throwIfAborted()
      return fail()
    }
    request.signal?.throwIfAborted()
    const bytes = await readFile(target)
    const normalized = readReferenceImage(bytes)
    if (normalized.width !== request.target.width || normalized.height !== request.target.height) return fail()
    return bytes
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/**
 * Read the upload destination from the live frontend bundle.
 * @param client - Existing Jubian client whose history policy controls object uploads.
 * @param transport - HTTP transport used for frontend discovery.
 * @returns Current object-storage configuration; credentials remain Host-local.
 */
export async function loadTosConfig(client: Pick<JubianClient, 'assertHistoryWritable'>,
  transport: typeof fetch): Promise<TosUploadConfig> {
  client.assertHistoryWritable()
  let html: string
  let appJs: string
  try {
    const page = await transport(FRONTEND_URL, { redirect: 'follow' })
    if (!page.ok) return fail('NETWORK_ERROR')
    html = await page.text()
    const script = await transport(extractAppScriptUrl(html, FRONTEND_URL), { redirect: 'follow' })
    if (!script.ok) return fail('NETWORK_ERROR')
    appJs = await script.text()
  } catch (error) {
    if (error instanceof JubianError) throw error
    return fail('NETWORK_ERROR')
  }
  return extractTosUploadConfig(appJs)
}

/** Copy bytes into a plain `ArrayBuffer`-backed view, the shape a fetch body accepts. */
function asBody(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength))
  copy.set(bytes)
  return copy
}

/**
 * Put one object and confirm the provider accepted it.
 * @param client - Existing Jubian client whose history policy controls object uploads.
 * @param transport - Object-upload HTTP transport.
 * @param url - Signed object destination.
 * @param headers - Host-local signing headers.
 * @param payload - Unchanged upload bytes.
 * @returns Accepted object-storage HTTP status.
 */
export async function putObject(client: Pick<JubianClient, 'assertHistoryWritable'>,
  transport: typeof fetch, url: string, headers: Record<string, string>,
  payload: Uint8Array): Promise<number> {
  client.assertHistoryWritable()
  let response: Response
  try {
    response = await transport(url, { method: 'PUT', headers, body: asBody(payload) })
  } catch { return fail('NETWORK_ERROR') }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    return fail('NETWORK_ERROR')
  }
  return response.status
}

/** The refusal a caller gets when an unaligned image cannot be re-encoded locally. */
function alignmentRefusal(image: ReferenceImage, size: { width: number; height: number }): Record<string, unknown> {
  return {
    uploaded: false,
    status: 'alignment_required',
    source_width: image.width,
    source_height: image.height,
    required_width: size.width,
    required_height: size.height,
    guidance: `参考图 ${image.width}×${image.height} 的两条边必须是 16 的倍数（应为 ${size.width}×${size.height}）。`
      + '本机找不到可用的 ffmpeg，插件不会把不合规的图片上传上去。'
      + `请先把文件改成 ${size.width}×${size.height}`
      + `（例如 ffmpeg -i in -vf scale=${size.width}:${size.height} out），`
      + '或把 DSH_JUBIAN_FFMPEG 指向 ffmpeg 可执行文件（也可用 FFMPEG_PATH）后重试。',
  }
}

/**
 * Upload one local reference image and return the material item that names it.
 *
 * The returned `material_url` is what an asset request's `materialList` or a
 * generation's `references` must use. The call is free and creates no task, but
 * it does write one object into the provider's bucket, so a caller that only
 * needs a URL it already has should not call it.
 * @param client - Existing Jubian client whose history policy controls object uploads.
 * @param args - `image_path`, the local file to upload.
 * @param deps - Optional transport, re-encode, clock and `ffmpeg` path overrides.
 * @param sessionDirectory - The calling Session's working directory, which a relative image_path names a file in.
 * @returns The uploaded URL and its material item, or an `alignment_required` refusal.
 * @throws {JubianError} `INVALID_ARGUMENT` when image_path is missing, relative without a Session directory, or the local file
 *   cannot be read, `CONTRACT_CHANGED` when its format or the bundle layout cannot be used, or `NETWORK_ERROR`
 *   when the frontend or the bucket could not be reached.
 */
export async function uploadReferenceMethod(client: Pick<JubianClient, 'assertHistoryWritable'>,
  args: { image_path?: string | undefined },
  deps: ReferenceUploadDeps = {}, sessionDirectory?: string): Promise<Record<string, unknown>> {
  const path = args.image_path
  if (path === undefined || !path.trim()) {
    throw new JubianError('INVALID_ARGUMENT', 'upload_reference requires image_path')
  }
  return await uploadReferenceBytes(client, await readLocalFile('image_path', 'image', path, sessionDirectory), deps)
}

/**
 * Resolve a model-supplied local path. A relative path names a file in the calling Session's working directory, the
 * directory its shell commands run in, and is never resolved against the Host process directory.
 * @param field - The argument that named the path, quoted in the refusal.
 * @param path - The path as the model gave it.
 * @param sessionDirectory - The calling Session's working directory; absent for a call without a Session.
 * @param nothing - What the refusal says did not happen, such as `no upload was attempted`.
 * @returns The absolute path.
 * @throws {JubianError} `INVALID_ARGUMENT` for a relative path when the call has no Session working directory.
 */
export function sessionLocalPath(field: string, path: string, sessionDirectory: string | undefined, nothing: string): string {
  if (isAbsolute(path)) return resolve(path)
  if (sessionDirectory === undefined) {
    throw new JubianError('INVALID_ARGUMENT',
      `${field} is a relative path and this call has no Session working directory; give an absolute path; ${nothing}`)
  }
  return resolve(sessionDirectory, path)
}

/**
 * Read a model-supplied local file, resolved by {@link sessionLocalPath}. Failure details omit the path and the
 * filesystem's own message.
 */
async function readLocalFile(field: 'image_path' | 'audio_path', kind: 'image' | 'audio', path: string,
  sessionDirectory: string | undefined): Promise<Uint8Array> {
  const source = sessionLocalPath(field, path, sessionDirectory, 'no upload was attempted')
  const where = isAbsolute(path) ? '' : ' in the Session working directory'
  try {
    return await readFile(source)
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw new JubianError('INVALID_ARGUMENT',
        `${field} points to a missing local file${where}; verify the previous step created the ${kind} at that path; no upload was attempted`)
    }
    throw new JubianError('INVALID_ARGUMENT',
      `${field} could not be read as a local file${where}; check the path and file permissions; no upload was attempted`)
  }
}

/**
 * Upload Host-verified image bytes without accepting a model-supplied file path.
 * @param client - Existing Jubian client whose history policy controls object uploads.
 * @param bytes - Exact bytes read by a trusted Host service.
 * @param deps - Optional transport, re-encode, clock and `ffmpeg` path overrides.
 * @returns The uploaded URL and measured image identity, or an alignment refusal.
 */
export async function uploadReferenceBytes(client: Pick<JubianClient, 'assertHistoryWritable'>, bytes: Uint8Array,
  deps: ReferenceUploadDeps = {}): Promise<Record<string, unknown>> {
  const image: ReferenceImage = readReferenceImage(bytes)
  const size = alignedReferenceSize(image)
  const transport = deps.fetch ?? fetch
  const now = deps.now?.() ?? new Date()
  let payload = bytes
  if (!size.aligned) {
    const scaler = deps.scaleImage ?? (async (request: ScaleRequest) =>
      await scaleImageWithFfmpeg(request, deps.ffmpegPath))
    try {
      payload = await scaler({ bytes, width: image.width, height: image.height, format: image.format,
        target: { width: size.width, height: size.height } })
    } catch {
      return alignmentRefusal(image, size)
    }
  }
  const key = buildReferenceObjectKey(now, randomBytes(16).toString('hex'), image.extension)
  const config = await loadTosConfig(client, transport)
  const signed = signTosObjectPut({ config, key, payload, content_type: image.content_type, now })
  await putObject(client, transport, signed.url, signed.headers, payload)
  return { ...referenceMaterialItem(signed.url, 1),
    format: image.format,
    source_width: image.width,
    source_height: image.height,
    width: size.width,
    height: size.height,
    reencoded: !size.aligned,
    bytes: payload.byteLength,
    sha256: `sha256:${createHash('sha256').update(payload).digest('hex')}`,
    next: '把这个 material_url 作为 gpt-image-2 的参考图 URL 使用（image_generate 的 references），'
      + '或放进资产的 materialList。上传本身免费、不创建任务。' }
}

/**
 * Upload one measured PCM voice reference using the workbench's media-object directory.
 * @param client - Existing Jubian client whose history policy controls object uploads.
 * @param args - Local audio_path of a complete PCM WAV no longer than 15 seconds.
 * @param deps - Optional workbench/object transport and clock.
 * @param sessionDirectory - The calling Session's working directory, which a relative audio_path names a file in.
 * @returns The HTTPS audio item, measured duration and digest; no character asset or task is created.
 */
export async function uploadAudioReferenceMethod(client: Pick<JubianClient, 'assertHistoryWritable'>,
  args: { audio_path?: string | undefined },
  deps: ReferenceUploadDeps = {}, sessionDirectory?: string): Promise<Record<string, unknown>> {
  const path = args.audio_path
  if (path === undefined || !path.trim()) throw new JubianError('INVALID_ARGUMENT', 'upload_audio requires audio_path')
  const bytes = await readLocalFile('audio_path', 'audio', path, sessionDirectory)
  const audio = readReferenceAudio(bytes)
  const transport = deps.fetch ?? fetch
  const now = deps.now?.() ?? new Date()
  const key = buildReferenceObjectKey(now, randomBytes(16).toString('hex'), audio.extension)
    .replace('prod/sys-material-image/', 'prod/sys-material-video/')
  const config = await loadTosConfig(client, transport)
  const signed = signTosObjectPut({ config, key, payload: bytes, content_type: audio.content_type, now })
  await putObject(client, transport, signed.url, signed.headers, bytes)
  return { materialType: 'audio', materialUrl: signed.url, sortOrder: 1, audioDuration: audio.duration_seconds,
    duration_verified: true, bytes: bytes.byteLength, paidRequests: 0,
    sha256: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
    next: '先按项目 audio_list/audio_get 核对已有声线，未登记时 register asset_type=4，再回读真实音频资产 ID。'
      + '已有同角色、同人生时期声线就复用并归档本地候选；没有时，把 URL、资产 ID、裸64位 SHA-256 与实测时长写入对应 voice_profiles 项。'
      + '时期用 voice_period_id 区分儿童与成年，换装不换声线；旧项目没有分期时才用 voice_profile。'
      + '用原 storyboard_id 的 audio_preview/audio_apply，引用带 character_id、voice_period_id、audio_asset_id，更新最终列表后回读并重新 prepare_video。不要重建卡。' }
}
