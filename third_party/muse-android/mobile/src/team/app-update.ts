// Pure Android app auto-update logic: semver comparison, Muse download feed reading and
// mandatory SHA-256 extraction. Kept React-Native-free so unit tests run directly under Node 24.
//
// Muse: the app reads Muse's own Android download feed (releases/feeds/android/download.json,
// the manifest apps/desktop/scripts/publish-muse-android.mjs writes and the download page reads),
// not DS Bot's GitHub releases. The feed names the APK on the gateway's /downloads/ path.

export const AUTO_CHECK_INTERVAL_MS = 4 * 60 * 60_000

const SHA256_RE = /^[0-9a-f]{64}$/u
const APK_NAME_RE = /^[A-Za-z0-9._-]+\.apk$/u
const FEED_MAX_BYTES = 16_384
const FETCH_TIMEOUT_MS = 15_000

export interface AndroidReleaseInfo {
  version: string
  apkName: string
  sha256: string
  size: number
  downloadUrls: string[]
}

export type UpdateCheckResult =
  | { status: 'available'; release: AndroidReleaseInfo; etag?: string }
  | { status: 'up-to-date'; currentVersion: string; etag?: string }
  | { status: 'unchanged' }

interface ParsedVersion {
  core: [bigint, bigint, bigint]
  pre: string[] | null
}

function parseVersion(version: unknown): ParsedVersion | null {
  if (typeof version !== 'string') return null
  const value = version.trim().replace(/^v/u, '')
  const sep = value.indexOf('-')
  const core = sep < 0 ? value : value.slice(0, sep)
  const pre = sep < 0 ? null : value.slice(sep + 1).split('.')
  const parts = core.split('.')
  if (parts.length === 0 || parts.length > 3 || parts.some(part => !/^\d+$/u.test(part)) || pre?.some(part => part === '')) {
    return null
  }
  return {
    core: [0, 1, 2].map(index => (index < parts.length ? BigInt(parts[index]) : 0n)) as [bigint, bigint, bigint],
    pre,
  }
}

export function isNewerVersion(candidate: string, current: string): boolean {
  const newer = parseVersion(candidate)
  const older = parseVersion(current)
  if (newer === null || older === null) return false
  for (let i = 0; i < 3; i += 1) {
    if (newer.core[i] !== older.core[i]) return newer.core[i] > older.core[i]
  }
  if (newer.pre === null) return older.pre !== null
  if (older.pre === null) return false
  for (let i = 0; i < Math.max(newer.pre.length, older.pre.length); i += 1) {
    const left = newer.pre[i]
    const right = older.pre[i]
    if (left === undefined) return false
    if (right === undefined) return true
    if (left === right) continue
    const leftNum = /^\d+$/u.test(left)
    const rightNum = /^\d+$/u.test(right)
    if (leftNum && rightNum) return BigInt(left) > BigInt(right)
    if (leftNum !== rightNum) return !leftNum
    return left > right
  }
  return false
}

export function isSafeUpdateUrl(raw: unknown, options: { allowLoopbackHttp?: boolean } = {}): raw is string {
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed !== raw || trimmed.length > 1024) return false
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return false
  }
  if (url.username !== '' || url.password !== '' || url.hostname === '') return false
  if (url.protocol === 'https:') return true
  if (options.allowLoopbackHttp === true && url.protocol === 'http:') {
    const host = url.hostname.toLowerCase()
    return host === '127.0.0.1' || host === 'localhost' || host === '10.0.2.2' || host === '[::1]'
  }
  return false
}

export function formatMegabytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  const mb = bytes / (1024 * 1024)
  return mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`
}

/**
 * Reads one Muse Android download feed entry.
 * @param value The parsed feed JSON.
 * @param options Whether a debug build may download over loopback HTTP.
 * @returns The release it names: a release version, an APK file name, its size, its SHA-256 and one download address.
 * @throws {Error} When any field is missing or malformed, so no unverifiable APK is ever offered.
 */
export function readAndroidFeed(value: unknown, options: { allowLoopbackHttp?: boolean } = {}): AndroidReleaseInfo {
  const entry = value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  if (entry === null || entry.schemaVersion !== 1 || entry.target !== 'android') throw new Error('The update information is invalid.')
  const { version, name, size, sha256, url } = entry
  if (typeof version !== 'string' || parseVersion(version) === null || version.startsWith('v')) throw new Error('The update information is invalid.')
  if (typeof name !== 'string' || !APK_NAME_RE.test(name)) throw new Error('The update information is invalid.')
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) throw new Error('The update information is invalid.')
  if (typeof sha256 !== 'string' || !SHA256_RE.test(sha256)) {
    throw new Error('Release does not provide a verified SHA-256 checksum for the Android APK.')
  }
  if (!isSafeUpdateUrl(url, options)) throw new Error('Only HTTPS update URLs are allowed')
  return { version, apkName: name, sha256, size, downloadUrls: [url] }
}

export interface CheckUpdateOptions {
  currentVersion: string
  /** The download feed this build reads (src/muse/release.ts). */
  feedUrl: string
  etag?: string
  fetch?: typeof globalThis.fetch
  allowLoopbackHttp?: boolean
}

async function readCapped(response: Response): Promise<string> {
  if (response.body === null) return await response.text()
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > FEED_MAX_BYTES) {
      await reader.cancel().catch(() => {})
      throw new Error('The update information is invalid.')
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

/**
 * Asks Muse's download feed whether a newer Android release exists.
 * @param options The installed version, the feed address and an optional ETag from the last answer.
 * @returns `available` with a verified-by-digest release, `up-to-date`, or `unchanged` when the feed answered 304.
 * @throws {Error} When the feed cannot be read, redirects off HTTPS, or names a release without a valid digest or HTTPS address.
 */
export async function checkAndroidUpdate(options: CheckUpdateOptions): Promise<UpdateCheckResult> {
  const fetchFn = options.fetch ?? globalThis.fetch
  const urlOpts = { allowLoopbackHttp: options.allowLoopbackHttp === true }
  const currentVersion = options.currentVersion.trim().replace(/^v/u, '')
  if (!isSafeUpdateUrl(options.feedUrl, urlOpts)) throw new Error('Only HTTPS update URLs are allowed')
  const headers: Record<string, string> = { accept: 'application/json', 'user-agent': `Muse-Android/${currentVersion || '0.0.0'}` }
  if (options.etag) headers['if-none-match'] = options.etag

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  let response: Response
  let text: string | null = null
  try {
    try {
      response = await fetchFn(options.feedUrl, { headers, cache: 'no-store', signal: controller.signal })
    } catch (failure) {
      throw new Error('Could not check for updates. Try again later.', { cause: failure })
    }
    if (response.url && !isSafeUpdateUrl(response.url, urlOpts)) throw new Error('Update source redirected to an insecure address')
    if (response.status === 304) return { status: 'unchanged' }
    if (!response.ok) throw new Error('Could not check for updates. Try again later.', { cause: new Error(`HTTP ${response.status}`) })
    text = await readCapped(response)
  } finally {
    clearTimeout(timer)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('The update information is invalid.')
  }
  const release = readAndroidFeed(parsed, urlOpts)
  const etag = response.headers.get('etag') ?? undefined
  if (!isNewerVersion(release.version, currentVersion)) return { status: 'up-to-date', currentVersion, ...(etag ? { etag } : {}) }
  return { status: 'available', release, ...(etag ? { etag } : {}) }
}
