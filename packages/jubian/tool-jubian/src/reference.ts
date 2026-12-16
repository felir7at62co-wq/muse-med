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
import { join, resolve } from 'node:path'
import { JubianError, type JubianClient } from '@deepseek-ai/dsh-jubian'
import {
  alignedReferenceSize, buildReferenceObjectKey, extractAppScriptUrl, extractTosUploadConfig,
  readReferenceAudio, readReferenceImage, referenceMaterialItem, signTosObjectPut,
} from '@deepseek-ai/dsh-jubian-api'
import type { ReferenceFormat, ReferenceImage, TosUploadConfig } from '@deepseek-ai/dsh-jubian-api'
import { hashEpisodeFile } from './episode-delivery.ts'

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
 * @returns The uploaded URL and its material item, or an `alignment_required` refusal.
 * @throws {JubianError} `INVALID_ARGUMENT` when image_path is missing or the local file cannot be read,
 *   `CONTRACT_CHANGED` when its format or the bundle layout cannot be used, or `NETWORK_ERROR`
 *   when the frontend or the bucket could not be reached.
 */
export async function uploadReferenceMethod(client: Pick<JubianClient, 'assertHistoryWritable'>,
  args: { image_path?: string | undefined },
  deps: ReferenceUploadDeps = {}): Promise<Record<string, unknown>> {
  const path = args.image_path
  if (path === undefined || !path.trim()) {
    throw new JubianError('INVALID_ARGUMENT', 'upload_reference requires image_path')
  }
  const source = resolve(path)
  let bytes: Uint8Array
  try {
    bytes = await readFile(source)
  } catch (error) {
    if (error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw new JubianError('INVALID_ARGUMENT',
        'image_path points to a missing local file; verify the previous step created the image at that path; no upload was attempted')
    }
    throw new JubianError('INVALID_ARGUMENT',
      'image_path could not be read as a local file; check the path and file permissions; no upload was attempted')
  }
  return await uploadReferenceBytes(client, bytes, deps)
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
 * @returns The HTTPS audio item, measured duration and digest; no character asset or task is created.
 */
export async function uploadAudioReferenceMethod(client: Pick<JubianClient, 'assertHistoryWritable'>,
  args: { audio_path?: string | undefined },
  deps: ReferenceUploadDeps = {}): Promise<Record<string, unknown>> {
  if (!args.audio_path?.trim()) throw new JubianError('INVALID_ARGUMENT', 'upload_audio requires audio_path')
  const bytes = await readFile(resolve(args.audio_path))
  return await transferVoice(client, bytes, deps)
}

interface SampleOrder {
  token: string
  at: Date
  replay: boolean
  startMs: number
  signal: AbortSignal
  /** Multi-speaker samples require an approved digest and a live review of these exact files. */
  review?: (videoPath: string, clipPath: string, digest: string) => Promise<void>
}

function permittedVoiceDigest(bytes: Buffer, requireApproval: boolean): string {
  const digest = createHash('sha256').update(bytes).digest('hex')
  const held = process.env.MUSE_HELD_MEDIA_SHA256?.trim().toLowerCase().split(/[\s,]+/)
  const approved = process.env.MUSE_APPROVED_VOICE_SHA256?.trim().toLowerCase().split(/[\s,]+/)
  if (held?.includes(digest) || requireApproval && !approved || approved && !approved.includes(digest)
    || [...held ?? [], ...approved ?? []].some(value => !/^[a-f0-9]{64}$/.test(value))) {
    throw new JubianError('INVALID_ARGUMENT', '本地声线来源未通过核验，未上传。请核实授权及文件摘要，不要改名重试。')
  }
  return digest
}

async function transferVoice(client: Pick<JubianClient, 'assertHistoryWritable'>, bytes: Buffer,
  deps: ReferenceUploadDeps, seed?: SampleOrder) {
  const digest = permittedVoiceDigest(bytes, seed?.review !== undefined)
  const audio = readReferenceAudio(bytes)
  const transport = deps.fetch ?? fetch
  const now = deps.now?.() ?? new Date()
  const token = seed ? createHash('sha256').update(seed.token + digest).digest('hex').slice(0, 32) : randomBytes(16).toString('hex')
  const key = buildReferenceObjectKey(seed?.at ?? now, token, audio.extension)
    .replace('prod/sys-material-image/', 'prod/sys-material-video/')
  const config = await loadTosConfig(client, transport)
  const signed = signTosObjectPut({ config, key, payload: bytes, content_type: audio.content_type, now })
  seed?.signal.throwIfAborted()
  if (!seed?.replay) await putObject(client, transport, signed.url, signed.headers, bytes)
  return { materialType: 'audio', materialUrl: signed.url, sortOrder: 1, audioDuration: audio.duration_seconds,
    duration_verified: true, bytes: bytes.byteLength, paidRequests: 0,
    sha256: `sha256:${digest}`,
    next: '先按项目 audio_list/audio_get 核对已有声线，未登记时 register asset_type=4，再回读真实音频资产 ID。'
      + '已有同角色、同人生时期声线就复用并归档本地候选；没有时，把 URL、资产 ID、裸64位 SHA-256 与实测时长写入对应 voice_profiles 项。'
      + '时期用 voice_period_id 区分儿童与成年，换装不换声线；旧项目没有分期时才用 voice_profile。'
      + '用原 storyboard_id 的 audio_preview/audio_apply，引用带 character_id、voice_period_id、audio_asset_id，更新最终列表后回读并重新 prepare_video。不要重建卡。' }
}

/** Extract just two seconds of the original audio track, never a caller-supplied WAV.
 * @param client - History protection for object writes.
 * @param source - Verified original MP4 bytes.
 * @param seed - Stable order identity, sample offset, cancellation and the listening review required for multi-speaker orders.
 * @param deps - Local encoder and object transport.
 * @returns A stable object for replay, without re-uploading.
 */
export async function uploadGeneratedSample(client: Pick<JubianClient, 'assertHistoryWritable'>, source: Buffer,
  seed: SampleOrder, deps: ReferenceUploadDeps = {}): ReturnType<typeof transferVoice> {
  seed.signal.throwIfAborted()
  const directory = await mkdtemp(join(tmpdir(), 'muse-voice-'))
  try {
    const input = join(directory, 'source.mp4'), output = join(directory, 'clip.wav')
    await writeFile(input, source, { signal: seed.signal, flag: 'wx' })
    await new Promise<void>((accept, reject) => {
      execFile(ffmpegBinary(deps.ffmpegPath), ['-nostdin', '-v', 'error', '-n', '-protocol_whitelist', 'file',
        '-f', 'mov', '-enable_drefs', '0', '-i', input, '-map', '0:a:0', '-map_metadata', '-1',
        '-ss', String(seed.startMs / 1000), '-t', '2', '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', output],
      { windowsHide: true, signal: seed.signal, timeout: 30_000 }, (error) => {
        if (error) reject(new Error('新回片音轨未能在本机解码。'))
        else accept()
      })
    })
    const bytes = await readFile(output, { signal: seed.signal })
    if (readReferenceAudio(bytes).duration_seconds !== 2) throw new JubianError('INVALID_ARGUMENT', '回片独白不足两秒。')
    if (seed.review) {
      const digest = permittedVoiceDigest(bytes, true)
      await seed.review(input, output, digest)
      seed.signal.throwIfAborted()
      if ((await hashEpisodeFile(output, seed.signal)).sha256 !== digest
        || (await hashEpisodeFile(input, seed.signal)).sha256 !== createHash('sha256').update(source).digest('hex')) {
        throw new JubianError('INVALID_ARGUMENT', '听核期间原回片或样本发生变化，未上传。')
      }
    }
    return await transferVoice(client, bytes, deps, seed)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
