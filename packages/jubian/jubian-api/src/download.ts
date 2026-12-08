/**
 * Bounded media transfer for the download method.
 *
 * Jubian's media lives on a public TOS CDN that needs no credential, so this
 * module sends no Authorization header at all. What it does enforce is the
 * boundary the product established: an explicit origin allowlist that can never
 * come from the candidate URL itself, a byte ceiling per media kind, no redirect
 * following, and a decoded-header check so a saved file's extension is not a
 * guess. The caller receives bytes plus a digest; writing them is a separate,
 * explicit step.
 */
import { createHash } from 'node:crypto'
import { JubianError } from '@deepseek-ai/dsh-jubian'

/** The origins this plugin accepts media from; never read from the URL being fetched. */
export const MEDIA_ALLOWED_ORIGINS = [
  'https://jubian-aigc.tos-cn-beijing.volces.com',
  'https://101.aigc.jubianai.net',
  'https://jubian-drama.tos-ap-southeast-1.volces.com',
] as const

/** Byte ceilings per media kind, matching the product's own hard limits. */
export const MEDIA_LIMITS = { image: 64 * 1024 * 1024, video: 512 * 1024 * 1024 } as const

/** The media kinds this module recognises. */
export type MediaKind = 'image' | 'video'

/** One downloaded payload, decoded enough to trust its kind. */
export interface DownloadedMedia {
  bytes: Uint8Array
  media_type: string
  /** Provider media kind the header proved. */
  kind: MediaKind
  sha256: string
}

/** How one download call picks its transport, its allowlist and its limits. */
export interface DownloadMediaOptions {
  /** Explicit kind: the caller knows whether it asked for a still or a video. */
  kind: MediaKind
  /** Origin allowlist; defaults to {@link MEDIA_ALLOWED_ORIGINS}. */
  allowedOrigins?: readonly string[]
  /** Refuse a body larger than this many bytes; defaults to the module's cap. */
  maxBytes?: number
  /** Abort the request after this many milliseconds. */
  timeoutMs?: number
  /** Transport override, used by tests. */
  fetch?: typeof fetch
  /** Caller-owned cancellation, raced against the timeout. */
  signal?: AbortSignal
}

function reject(): never { throw new JubianError('CONTRACT_CHANGED') }

/** Package-authored detail for one transfer failure; provider body text never enters it. */
const DETAIL = {
  noBody: 'the response carried no readable body',
  notMedia: 'the body is not a supported image or video',
  broken: 'the media stream failed before the body ended',
  timedOut: 'the media download timed out before completion',
} as const

/**
 * Detail naming the byte ceiling a body crossed.
 * @param maximum - the enforced ceiling in bytes.
 * @param kind - the requested media kind.
 * @returns the model-facing detail.
 */
function overflow(maximum: number, kind: MediaKind): string {
  return `the body exceeded the ${maximum}-byte ${kind} limit`
}

/**
 * Detail naming the HTTP answer and the recovery the caller should take.
 * @param status - the non-2xx status the media host returned.
 * @param kind - the requested media kind, which names the provider field to re-read.
 * @returns the model-facing detail.
 */
function unreachable(status: number, kind: MediaKind): string {
  return `the media host answered HTTP ${status}; the result URL may have expired, so re-read the task `
    + `for a fresh ${kind === 'video' ? 'video_url' : 'image result URL'}`
}

/**
 * Parse a media URL and prove it sits on an allowed, credential-free origin.
 * @param source - Candidate URL.
 * @param origins - Allowed origins.
 * @returns The parsed URL.
 */
function parseOrigin(source: string, origins: readonly string[]): URL {
  if (typeof source !== 'string' || source.length > 16384 || !source.isWellFormed()
    || /[\u0000-\u0020\u007f]/.test(source)) reject()
  let url: URL
  try { url = new URL(source) } catch { return reject() }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) reject()
  if (!origins.includes(url.origin)) {
    throw new JubianError('CONTRACT_CHANGED', 'This Jubian media origin is not supported. No download request was sent.')
  }
  return url
}

/**
 * Prove which media kind a payload actually is from its own header bytes.
 * @param bytes - Downloaded payload.
 * @returns The media type and kind, or undefined when no supported header matches.
 */
function decodeHeader(bytes: Uint8Array): { media_type: string; kind: MediaKind } | undefined {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length >= 8 && view.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    return { media_type: 'image/png', kind: 'image' }
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { media_type: 'image/jpeg', kind: 'image' }
  }
  if (bytes.length >= 12 && view.toString('ascii', 0, 4) === 'RIFF' && view.toString('ascii', 8, 12) === 'WEBP') {
    return { media_type: 'image/webp', kind: 'image' }
  }
  if (bytes.length >= 16 && view.toString('ascii', 4, 8) === 'ftyp'
    && view.readUInt32BE(0) >= 16 && view.readUInt32BE(0) <= bytes.length
    && /^(isom|iso[2-9]|mp4[12]|avc1|dash|M4[ABPV] |qt  )$/.test(view.toString('ascii', 8, 12))) {
    return { media_type: 'video/mp4', kind: 'video' }
  }
  return undefined
}

/**
 * Download one bounded media payload from an allowed origin.
 * @param source - Media URL as the provider reported it.
 * @param options - Explicit kind, limits and optional cancellation.
 * @returns The complete bytes, their decoded kind and their digest.
 * @throws {JubianError} `NETWORK_ERROR` when the host answers non-2xx or the transport fails, and
 *   `CONTRACT_CHANGED` when the origin, size, or body is not acceptable. Each failure carries a
 *   package-authored detail naming the cause and the recovery; no provider body text is copied.
 */
export async function downloadMedia(source: string, options: DownloadMediaOptions): Promise<DownloadedMedia> {
  const origins = options.allowedOrigins ?? MEDIA_ALLOWED_ORIGINS
  const ceiling = MEDIA_LIMITS[options.kind]
  const maximum = options.maxBytes ?? ceiling
  const timeoutMs = options.timeoutMs ?? 60000
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > ceiling) reject()
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000
    || !Array.isArray(origins) || !origins.length) reject()
  const url = parseOrigin(source, origins)
  const transport = options.fetch ?? fetch
  const timeout = AbortSignal.timeout(timeoutMs)
  const signal = options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout])
  let response: Response
  try {
    response = await transport(url.href, { method: 'GET', credentials: 'omit', redirect: 'error', signal })
  } catch { throw new JubianError('NETWORK_ERROR', timeout.aborted ? DETAIL.timedOut : undefined) }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    // The download is credential-free, so the status classifies the transfer, not this account.
    throw new JubianError('NETWORK_ERROR', unreachable(response.status, options.kind))
  }
  const reader = response.body?.getReader()
  if (!reader) throw new JubianError('CONTRACT_CHANGED', DETAIL.noBody)
  const chunks: Uint8Array[] = []
  let size = 0
  let exceeded = false
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > maximum) { exceeded = true; reject() }
      chunks.push(chunk.value)
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    if (exceeded) throw new JubianError('CONTRACT_CHANGED', overflow(maximum, options.kind))
    if (timeout.aborted) throw new JubianError('NETWORK_ERROR', DETAIL.timedOut)
    throw error instanceof JubianError ? error : new JubianError('CONTRACT_CHANGED', DETAIL.broken)
  } finally { reader.releaseLock() }
  const merged = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength }
  const decoded = decodeHeader(merged)
  if (decoded === undefined) throw new JubianError('CONTRACT_CHANGED', DETAIL.notMedia)
  if (decoded.kind !== options.kind) {
    throw new JubianError('CONTRACT_CHANGED', `the body is ${decoded.media_type}, not the requested ${options.kind}`)
  }
  return { bytes: merged, media_type: decoded.media_type, kind: decoded.kind,
    sha256: `sha256:${createHash('sha256').update(merged).digest('hex')}` }
}
