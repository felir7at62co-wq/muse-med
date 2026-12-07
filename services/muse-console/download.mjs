/**
 * Reads the download page's per-platform manifests from the public object store.
 *
 * A failed read keeps the previous answer and reports `stale` when it serves that copy. A target with no known release
 * stays empty after a 404; failures to read its manifest are reported in `unavailable` and can be retried immediately.
 */

/** Public object store origin that holds the release feeds. */
export const DOWNLOAD_ORIGIN = 'https://muse.tos-cn-beijing.volces.com'
const DESKTOP = ['mac-arm64', 'win-x64']
const ANDROID = ['android']
const TARGETS = [...DESKTOP, ...ANDROID]

/** @typedef {{entry:ReturnType<typeof readDownloadEntry>, readAt:number|null, status:'available'|'missing'|'unavailable', expires:number}} CachedTarget */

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
 * @returns {{read(group?:'desktop'|'android'|'all'):Promise<{releases:Record<string, object>, stale:boolean, readAt:string|null, unavailable?:string[]}>}} Reader shared by the page and its JSON route.
 */
export function createDownloadSource({ origin = DOWNLOAD_ORIGIN, fetch: request = globalThis.fetch, timeoutMs = 10_000, cacheMs = 300_000, now = Date.now } = {}) {
  /** @type {Map<string, CachedTarget>} */
  const cached = new Map()
  /** @type {Map<string, Promise<CachedTarget>>} */
  const pending = new Map()
  async function fetchEntry(target) {
    const response = await request(`${origin}/releases/feeds/${target}/download.json`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs), redirect: 'error' })
    if (response.status !== 200) {
      await response.body?.cancel().catch(_error => { /* The HTTP status already identifies the failure. */ })
      if (response.status === 404) return null
      throw new Error(`Download manifest HTTP ${response.status}`)
    }
    const entry = readDownloadEntry(target, await response.json())
    if (!entry) throw new Error('Invalid download manifest')
    return entry
  }
  async function refresh(target) {
    const previous = cached.get(target)
    try {
      const entry = await fetchEntry(target), at = now()
      /** @type {CachedTarget} */
      const result = entry
        ? { entry, readAt: at, status: 'available', expires: at + cacheMs }
        : { entry: previous?.entry ?? null, readAt: previous?.readAt ?? null, status: 'missing', expires: at + cacheMs }
      cached.set(target, result)
      return result
    } catch (_error) {
      // Keep a known download usable while this target's latest manifest is unreachable.
      /** @type {CachedTarget} */
      const result = { entry: previous?.entry ?? null, readAt: previous?.readAt ?? null, status: 'unavailable', expires: now() }
      cached.set(target, result)
      return result
    }
  }
  function readTarget(target) {
    const previous = cached.get(target)
    if (previous && previous.expires > now()) return previous
    const running = pending.get(target)
    if (running) return running
    const loading = refresh(target).finally(() => { pending.delete(target) })
    pending.set(target, loading)
    return loading
  }
  return {
    async read(group = 'all') {
      const targets = group === 'desktop' ? DESKTOP : group === 'android' ? ANDROID : TARGETS
      const results = await Promise.all(targets.map(readTarget))
      const releases = {}
      let stale = false
      const readTimes = []
      const unavailable = []
      for (const [index, { entry, readAt, status }] of results.entries()) {
        const target = targets[index]
        if (status === 'unavailable') unavailable.push(target)
        if (entry && readAt !== null) {
          releases[target] = entry
          readTimes.push(readAt)
          if (status !== 'available') stale = true
        }
      }
      // The oldest moment any shown entry was read; null when nothing has ever been read.
      const readAt = readTimes.length ? new Date(Math.min(...readTimes)).toISOString() : null
      return { releases, stale, readAt, ...(unavailable.length ? { unavailable } : {}) }
    },
  }
}
