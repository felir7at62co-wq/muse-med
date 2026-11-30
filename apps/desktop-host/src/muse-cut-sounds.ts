/**
 * The music and sound-effect libraries of the edit card. A library is a public `catalog.json` (the format the BGM library of
 * `perception-bgm` publishes: `tracks` with `id`, `name`, `url`, `sha256`, `bytes`); the card lists it, and a picked entry is
 * downloaded into the project (`media/sounds/<kind>/`), its SHA-256 checked against the catalog, so the export reads a local file.
 *
 * @module
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { Readable } from 'node:stream'
import { isInside, writeFileSafely } from './muse-cut-files.ts'

/** A library the card offers: music or sound effects. */
export type SoundKind = 'bgm' | 'sfx'

/** One entry of a library, as the card lists it. */
export interface LibraryEntry {
  readonly id: string
  readonly name: string
  /** Length when the catalog states it, in milliseconds. */
  readonly ms?: number
  /** Group the card shows the entry under (sound effects), or mood words (music). */
  readonly tags: readonly string[]
}

/** A catalog entry with what a download needs. */
interface CatalogTrack extends LibraryEntry {
  readonly url: string
  readonly sha256: string
  readonly bytes: number
}

/** The audio extensions a sound may have; the export names the demuxer by them. */
export const AUDIO_TYPES: Readonly<Record<string, string>> = { '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.ogg': 'audio/ogg' }

/** Largest catalog and largest sound the host downloads. */
const MAX_CATALOG_BYTES = 8 * 1024 * 1024
const MAX_SOUND_BYTES = 40 * 1024 * 1024
/** How long a catalog read is reused. */
const CATALOG_TTL_MS = 10 * 60 * 1000

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined)

/**
 * The entries of a catalog. An entry missing its address, digest or size is left out; its address must lie on the catalog's own
 * origin, so a catalog cannot make the host fetch from elsewhere.
 * @param body - The parsed `catalog.json`.
 * @param catalogUrl - Where it was read from.
 * @returns The usable entries, in the catalog's order.
 */
export function catalogTracks(body: unknown, catalogUrl: string): CatalogTrack[] {
  const tracks = typeof body === 'object' && body !== null && Array.isArray((body as { tracks?: unknown }).tracks) ? (body as { tracks: unknown[] }).tracks : []
  const origin = new URL(catalogUrl).origin
  return tracks.flatMap((raw): CatalogTrack[] => {
    if (typeof raw !== 'object' || raw === null) return []
    const entry = raw as Record<string, unknown>
    const id = text(entry['id']), name = text(entry['name']), url = text(entry['url'])
    const sha256 = text(entry['sha256'])?.replace(/^sha256:/u, '').toLowerCase()
    const bytes = entry['bytes']
    if (id === undefined || name === undefined || url === undefined || sha256 === undefined || !/^[0-9a-f]{64}$/u.test(sha256)) return []
    if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > MAX_SOUND_BYTES) return []
    let address: URL
    try { address = new URL(url, catalogUrl) } catch { return [] }
    if (address.origin !== origin) return []
    const profile = entry['audio_profile'] as Record<string, unknown> | undefined
    const seconds = typeof entry['duration_seconds'] === 'number' ? entry['duration_seconds'] : profile?.['duration_seconds']
    const group = text(entry['group'])
    const moods = Array.isArray(entry['moods']) ? entry['moods'].filter((mood): mood is string => typeof mood === 'string') : []
    return [{ id, name: name.replace(/\.(mp3|m4a|aac|wav|ogg)$/iu, ''), url: address.href, sha256, bytes,
      ...(typeof seconds === 'number' && seconds > 0 ? { ms: Math.round(seconds * 1000) } : {}), tags: group === undefined ? moods.slice(0, 4) : [group] }]
  })
}

/** Reads the libraries of a deployment and downloads their entries into projects. */
export class SoundLibrary {
  readonly #catalogs: Readonly<Partial<Record<SoundKind, string>>>
  readonly #fetch: typeof fetch
  readonly #cache = new Map<SoundKind, { at: number; tracks: Promise<CatalogTrack[]> }>()

  /**
   * @param catalogs - The catalog address of each library the deployment offers.
   * @param fetcher - The network client.
   */
  constructor(catalogs: Readonly<Partial<Record<SoundKind, string>>>, fetcher: typeof fetch = fetch) {
    this.#catalogs = catalogs
    this.#fetch = fetcher
  }

  /**
   * Which libraries this deployment offers.
   * @returns The kinds with a catalog.
   */
  kinds(): SoundKind[] {
    return (['bgm', 'sfx'] as const).filter(kind => this.#catalogs[kind] !== undefined)
  }

  /**
   * The entries of a library.
   * @param kind - Music or sound effects.
   * @param signal - Stops the read.
   * @returns The entries, empty when the deployment has no such library.
   * @throws When the catalog cannot be read.
   */
  async list(kind: SoundKind, signal?: AbortSignal): Promise<LibraryEntry[]> {
    return (await this.#tracks(kind, signal)).map(({ id, name, ms, tags }) => ({ id, name, tags, ...(ms === undefined ? {} : { ms }) }))
  }

  /**
   * Put an entry of a library into a project, once: a file of the same digest already there is reused.
   * @param project - The project folder (its real path).
   * @param kind - Music or sound effects.
   * @param id - The entry.
   * @param signal - Stops the download.
   * @returns The file in the project and the entry's name and length.
   * @throws When the entry is unknown, the download fails, is too large, or its digest differs from the catalog's.
   */
  async fetchInto(project: string, kind: SoundKind, id: string, signal?: AbortSignal):
  Promise<{ path: string; name: string; ms?: number }> {
    const track = (await this.#tracks(kind, signal)).find(entry => entry.id === id)
    if (track === undefined) throw new Error('曲库里没有这一项')
    const extension = extname(new URL(track.url).pathname).toLowerCase()
    const path = join(project, 'media', 'sounds', kind, `${track.sha256.slice(0, 16)}${Object.hasOwn(AUDIO_TYPES, extension) ? extension : '.mp3'}`)
    const result = { path, name: track.name, ...(track.ms === undefined ? {} : { ms: track.ms }) }
    const kept = await stat(path).catch(() => undefined)
    if (kept?.isFile() === true && kept.size === track.bytes) return result
    const response = await this.#fetch(track.url, { signal: signal ?? null, redirect: 'error' }).catch((error: unknown) => {
      throw new Error(`下载不了（${error instanceof Error ? error.message : String(error)}）`)
    })
    if (!response.ok) throw new Error(`下载失败：${String(response.status)}`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength !== track.bytes || bytes.byteLength > MAX_SOUND_BYTES) throw new Error('下载的大小和曲库写的不一样')
    if (createHash('sha256').update(bytes).digest('hex') !== track.sha256) throw new Error('下载的内容和曲库写的不一样')
    await writeFileSafely(project, path, bytes)
    return result
  }

  #tracks(kind: SoundKind, signal?: AbortSignal): Promise<CatalogTrack[]> {
    const url = this.#catalogs[kind]
    if (url === undefined) return Promise.resolve([])
    const cached = this.#cache.get(kind)
    if (cached !== undefined && Date.now() - cached.at < CATALOG_TTL_MS) return cached.tracks
    const tracks = (async () => {
      const response = await this.#fetch(url, { signal: signal ?? null, redirect: 'error' }).catch((error: unknown) => {
        throw new Error(`连不上曲库（${error instanceof Error ? error.message : String(error)}）`)
      })
      if (!response.ok) throw new Error(`曲库读不到：${String(response.status)}`)
      const body = await response.text()
      if (body.length > MAX_CATALOG_BYTES) throw new Error('曲库太大')
      return catalogTracks(JSON.parse(body), url)
    })()
    this.#cache.set(kind, { at: Date.now(), tracks })
    tracks.catch(() => { if (this.#cache.get(kind)?.tracks === tracks) this.#cache.delete(kind) })
    return tracks
  }
}

/**
 * Serve a sound of the project to the card's player, with byte ranges so it can seek.
 * @param project - The project folder (its real path).
 * @param path - The file the card asks for.
 * @param range - The request's `Range` header.
 * @returns The response: the file or the asked range, 403 outside `media/sounds`, 404 when missing.
 */
export async function serveSound(project: string, path: string | null, range: string | null): Promise<Response> {
  const refuse = (status: number, error: string): Response => Response.json({ error }, { status })
  if (path === null || path === '' || path.includes('\0')) return refuse(400, 'path required')
  const file = await realpath(path).catch(() => undefined)
  if (file === undefined) return refuse(404, 'not found')
  if (!isInside(join(project, 'media', 'sounds'), file)) return refuse(403, 'only the sounds of the project are served')
  const type = AUDIO_TYPES[extname(file).toLowerCase()]
  const info = await stat(file)
  if (type === undefined || !info.isFile()) return refuse(403, 'not a sound')
  const headers = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=300', 'x-content-type-options': 'nosniff' }
  const match = range === null ? null : /^bytes=(\d*)-(\d*)$/u.exec(range)
  if (match === null) return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream, { headers: { ...headers, 'content-length': String(info.size) } })
  const start = match[1] === '' ? Math.max(0, info.size - Number(match[2])) : Number(match[1])
  const end = match[1] !== '' && match[2] !== '' ? Math.min(info.size - 1, Number(match[2])) : info.size - 1
  if (start > end || start >= info.size) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${String(info.size)}` } })
  return new Response(Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream, {
    status: 206, headers: { ...headers, 'content-range': `bytes ${String(start)}-${String(end)}/${String(info.size)}`, 'content-length': String(end - start + 1) },
  })
}
