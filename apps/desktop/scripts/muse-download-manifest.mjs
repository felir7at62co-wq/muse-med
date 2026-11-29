/** The download page's per-platform manifest, written beside the update feed the installed apps already read. */
import { createHash } from 'node:crypto'
import { load } from 'js-yaml'

/** Public object store root, the same one the installed applications read. */
const PUBLIC = 'https://muse.tos-cn-beijing.volces.com'
/** Feed file each target publishes. */
const FEED = { 'mac-arm64': 'latest-mac.yml', 'win-x64': 'latest.yml' }
/** Installer each target offers on the download page. */
const INSTALLER = { 'mac-arm64': /\.dmg$/u, 'win-x64': /\.exe$/u }

/**
 * The installer the download page offers for one target: the DMG on macOS, the EXE on Windows.
 * @param {string} target Release target.
 * @param {string} version Product version.
 * @param {{files: {url: string, size: number, sha512: string}[], releaseDate?: string}} publication Update metadata with absolute URLs.
 * @param {{filename: string, key: string, size: number, sha256: string}[]} artifacts Verified release payloads.
 * @returns {{schemaVersion: number, target: string, version: string, releasedAt: string|null, name: string, size: number, sha256: string, url: string}} Download manifest.
 */
export function downloadManifest(target, version, publication, artifacts) {
  const preferred = target === 'mac-arm64' ? /\.dmg$/u : /\.exe$/u
  const payload = publication.files.find(file => preferred.test(file.url))
  if (!payload) throw new Error(`Muse mirror: ${target} has no installer for the download page`)
  const verified = artifacts.find(file => file.key.startsWith(`releases/${version}/${target}/`) && file.filename === (payload.url.split('/').pop()))
  if (!verified || verified.size !== payload.size) throw new Error(`Muse mirror: ${target} installer differs from the verified payload`)
  return entry(target, version, publication.releaseDate ?? null, verified.filename, verified.size, verified.sha256, payload.url)
}

/**
 * The same entry, built from bytes read back from the public object store.
 * @param {string} target Release target.
 * @param {{version: string, releasedAt: string|null, name: string, size: number, sha256: string, url: string}} facts Installer facts verified against the feed and the downloaded bytes.
 * @returns {{schemaVersion: number, target: string, version: string, releasedAt: string|null, name: string, size: number, sha256: string, url: string}} Download manifest.
 */
export function downloadManifestFromBytes(target, { version, releasedAt, name, size, sha256, url }) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u.test(version)) throw new Error('Muse download manifest: invalid version')
  if (typeof name !== 'string' || name.length === 0 || /[/\\]/u.test(name)) throw new Error('Muse download manifest: invalid filename')
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error('Muse download manifest: invalid size')
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(sha256)) throw new Error('Muse download manifest: invalid digest')
  const parsed = new URL(String(url))
  if (parsed.protocol !== 'https:') throw new Error('Muse download manifest: the installer address must be https')
  return entry(target, version, releasedAt, name, size, sha256, parsed.href)
}

function entry(target, version, releasedAt, name, size, sha256, url) {
  return { schemaVersion: 1, target, version, releasedAt, name, size, sha256, url }
}

/**
 * Read one public feed and the installer it names, checking the downloaded bytes against the feed's SHA-512.
 * @param {'mac-arm64'|'win-x64'} target Platform to read.
 * @param {typeof fetch} request Fetch implementation.
 * @returns {Promise<{version: string, releasedAt: string|null, name: string, size: number, sha256: string, url: string}>} Verified installer facts.
 */
export async function readInstaller(target, request = fetch) {
  if (!Object.hasOwn(FEED, target)) throw new Error('Muse download manifest: unknown target')
  const feed = await request(`${PUBLIC}/releases/feeds/${target}/${FEED[target]}`, { cache: 'no-store' })
  if (!feed.ok) throw new Error(`Muse download manifest: ${target} feed is unavailable`)
  const update = load(await feed.text())
  if (typeof update?.version !== 'string' || !Array.isArray(update.files)) throw new Error(`Muse download manifest: ${target} feed is malformed`)
  const file = update.files.find(entry => typeof entry?.url === 'string' && INSTALLER[target].test(entry.url))
  if (!file || typeof file.sha512 !== 'string' || !Number.isSafeInteger(file.size)) throw new Error(`Muse download manifest: ${target} feed names no installer`)
  const url = new URL(file.url, `${PUBLIC}/releases/feeds/${target}/`)
  if (url.origin !== PUBLIC || !url.pathname.startsWith(`/releases/${update.version}/${target}/`)) {
    throw new Error(`Muse download manifest: ${target} installer is not in its release directory`)
  }
  const response = await request(url.href)
  if (!response.ok || !response.body) throw new Error(`Muse download manifest: ${target} installer is unavailable`)
  const sha256 = createHash('sha256'), sha512 = createHash('sha512')
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    sha256.update(chunk)
    sha512.update(chunk)
  }
  if (size !== file.size || sha512.digest('base64') !== file.sha512) throw new Error(`Muse download manifest: ${target} bytes differ from its feed`)
  const releasedAt = typeof update.releaseDate === 'string' && !Number.isNaN(Date.parse(update.releaseDate)) ? update.releaseDate : null
  return { version: update.version, releasedAt, name: url.pathname.split('/').pop(), size, sha256: sha256.digest('hex'), url: url.href }
}
