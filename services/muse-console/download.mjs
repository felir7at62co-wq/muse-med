/**
 * Reads the download page's per-platform manifests from the public object store.
 *
 * The page carries no version, size or digest of its own: whatever this module returns is what the publish step wrote
 * beside the update feed. A failed read keeps the previous answer and reports `stale`, and the page still opens with
 * whatever was last known — an empty answer is a first deployment, not an error page.
 */

/** Public object store origin that holds the release feeds. */
export const DOWNLOAD_ORIGIN = 'https://muse.tos-cn-beijing.volces.com'
/** Platforms the page offers, in the order they are read: the desktop app, then the Android app. */
const TARGETS = ['mac-arm64', 'win-x64', 'android']

/**
 * Validate one platform's manifest.
 * @param {string} target Platform the manifest belongs to.
 * @param {unknown} value Parsed JSON.
 * @returns {{target: string, version: string, releasedAt: string|null, name: string, size: number, sha256: string, url: string}|null} Entry, or null when malformed.
 */
export function readDownloadEntry(target, value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const entry = /** @type {Record<string, unknown>} */ (value)
  if (entry.target !== target || entry.schemaVersion !== 1) return null
  const { version, releasedAt, name, size, sha256, url } = entry
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u.test(version)) return null
  if (typeof name !== 'string' || name.length === 0 || name.length > 200 || /[/\\\u0000-\u001f\u007f]/u.test(name)) return null
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) return null
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(sha256)) return null
  let parsed
  try {
    parsed = new URL(String(url))
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  if (releasedAt !== null && (typeof releasedAt !== 'string' || Number.isNaN(Date.parse(releasedAt)))) return null
  return { schemaVersion: 1, target, version, releasedAt: releasedAt ?? null, name, size, sha256, url: parsed.href }
}

/**
 * Create the reader.
 * @param {{origin?:string, fetch?:typeof fetch, timeoutMs?:number, cacheMs?:number, now?:()=>number}} options Public origin, fetch seam, timeouts and clock.
 * @returns {{read():Promise<{releases:Record<string, object>, stale:boolean, readAt:string|null}>}} Reader shared by the page and its JSON route.
 */
export function createDownloadSource({ origin = DOWNLOAD_ORIGIN, fetch: request = globalThis.fetch, timeoutMs = 10_000, cacheMs = 300_000, now = Date.now } = {}) {
  /** @type {Map<string, {value: object, at: number}>} */
  const last = new Map()
  let cached = null
  async function fetchEntry(target) {
    const response = await request(`${origin}/releases/feeds/${target}/download.json`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs), redirect: 'error' })
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {})
      return null
    }
    const value = readDownloadEntry(target, await response.json())
    if (value) last.set(target, { value, at: now() })
    return value
  }
  return {
    async read() {
      if (cached && cached.at + cacheMs > now()) return cached.value
      const releases = {}
      let stale = false
      const readTimes = []
      for (const target of TARGETS) {
        let value = null
        try {
          value = await fetchEntry(target)
        } catch {
          // An unreachable or malformed answer falls back to the last good copy below.
          value = null
        }
        const remembered = last.get(target) ?? null
        if (value) {
          releases[target] = value
          readTimes.push(now())
        } else if (remembered) {
          releases[target] = remembered.value
          readTimes.push(remembered.at)
          stale = true
        }
      }
      // The oldest moment any shown entry was read; null when nothing has ever been read.
      const readAt = readTimes.length ? new Date(Math.min(...readTimes)).toISOString() : null
      const answer = { releases, stale, readAt }
      cached = { at: now(), value: answer }
      return answer
    },
  }
}
