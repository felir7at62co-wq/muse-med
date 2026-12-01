/**
 * Prepared complete-review frame images, one set per content key, kept only until a review has received them. Frame
 * images are disposable copies: they have their own byte budget, the oldest set gives way to a new one, a set every
 * frame of which a review has received is deleted at once, and a set nobody read within the time limit is swept.
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { PREP_FRAMES_FORMAT_VERSION, type PrepKey } from './prep-key.ts'

/** Directory of one key's frame set below its key directory. */
export const PREP_FRAMES_DIRECTORY = 'frames'
/** Name prefix of a frame set being written; such a directory never answers a read. */
export const PREP_FRAMES_STAGING_PREFIX = '.frames-'
const INDEX = 'index.json'
const LOCK = 'frames-capacity'

const frameSchema = z.object({ id: z.string(), time: z.number(),
  decode: z.object({ start_seconds: z.number().nonnegative(), frame_index: z.number().int().nonnegative() }).exactOptional(),
  decoded_time: z.number().nonnegative(), file: z.string().regex(/^F\d+\.(png|jpeg)$/u), bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u) })
const indexSchema = z.object({ format: z.literal(PREP_FRAMES_FORMAT_VERSION), key: z.string(), processing: z.string(),
  frames: z.array(frameSchema) })

/** Index of one stored frame set: each frame's scan identity, decoded time, file and digest. */
export type PrepFrameIndex = z.infer<typeof indexSchema>
/** One stored frame of a set. */
export type PrepFrameRecord = PrepFrameIndex['frames'][number]

/** One frame image to store, decoded exactly as a live `next` decodes it. */
export interface PrepFrameInput {
  /** Scan identity and decode position of the frame. */
  frame: Pick<PrepFrameRecord, 'id' | 'time' | 'decode'>
  /** Encoded image bytes. */
  bytes: Uint8Array
  /** Presentation time of the decoded frame. */
  decodedTime: number
}

/** Deployment bounds of the frame images. */
export interface PrepFrameLimits {
  /** Largest combined size of every stored frame set, in bytes; zero stores no frame image. */
  maxBytes: number
  /** A set nobody read for this long is deleted by {@link PrepFrameStore.sweep}, in milliseconds. */
  ttlMs: number
  /** Longest wait for another writer's budget check, in milliseconds. */
  lockWaitMs: number
}

/** Frame image sets of one preprocessing directory. */
export class PrepFrameStore {
  /**
   * @param directory - The preprocessing store directory; each set lives below its key's directory.
   * @param processing - Frame processing version written into and required of every set.
   * @param format - Encoding of every stored image, which names its file extension.
   * @param warn - Operator log line for a set that was ignored, evicted or swept.
   * @param limits - Budget, time limit and lock wait.
   */
  constructor(readonly directory: string, readonly processing: string, private readonly format: 'png' | 'jpeg',
    private readonly warn: (message: string) => void,
    private readonly limits: PrepFrameLimits) {}

  private setPath(key: PrepKey): string { return join(this.directory, key, PREP_FRAMES_DIRECTORY) }

  /**
   * Read one key's frame index and mark the set as read now, so the time limit counts from the last read.
   * @param key - Content key of the source.
   * @returns The index, or undefined when the set is absent, unreadable or from another frame processing version.
   */
  async index(key: PrepKey): Promise<PrepFrameIndex | undefined> {
    const path = join(this.setPath(key), INDEX)
    let text: string
    try { text = await readFile(path, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
    const parsed = indexSchema.safeParse(parseJson(text))
    if (!parsed.success || parsed.data.key !== key || parsed.data.processing !== this.processing) {
      this.warn(`video preprocessing frames ${key} were ignored: unreadable or from another frame processing version`)
      return undefined
    }
    const now = new Date()
    try { await utimes(path, now, now) } catch (error) {
      // A set deleted after the read leaves nothing to keep; the read result is still the one just parsed.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    return parsed.data
  }

  /**
   * Read one stored frame's image after checking it against its record.
   * @param key - Content key of the source.
   * @param record - The frame's index record.
   * @returns The bytes, or undefined when the file is gone or no longer matches its digest.
   */
  async image(key: PrepKey, record: PrepFrameRecord): Promise<Uint8Array | undefined> {
    let bytes: Buffer
    try { bytes = await readFile(join(this.setPath(key), record.file)) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
    if (bytes.length !== record.bytes || createHash('sha256').update(bytes).digest('hex') !== record.sha256) {
      this.warn(`video preprocessing frame ${key}/${record.id} did not match its record and was not used`)
      return undefined
    }
    return bytes
  }

  /**
   * Store one key's frame set. Older sets are deleted, least recently read first, until the new set fits the budget;
   * a set larger than the whole budget is not stored. The set is written to a staging directory and renamed into place,
   * so a read never sees part of one.
   * @param key - Content key of the source.
   * @param frames - Every frame image of the set.
   * @returns Whether the set was stored.
   */
  async write(key: PrepKey, frames: readonly PrepFrameInput[]): Promise<boolean> {
    if (this.limits.maxBytes <= 0 || frames.reduce((sum, frame) => sum + frame.bytes.length, 0) > this.limits.maxBytes) return false
    await mkdir(join(this.directory, key), { recursive: true, mode: 0o700 })
    const staging = join(this.directory, key, `${PREP_FRAMES_STAGING_PREFIX}${randomUUID()}`)
    try {
      await mkdir(staging, { mode: 0o700 })
      const records: PrepFrameRecord[] = []
      for (const { frame, bytes, decodedTime } of frames) {
        const file = `${frame.id}.${this.format}`
        await writeFile(join(staging, file), bytes, { mode: 0o600, flag: 'wx' })
        records.push({ id: frame.id, time: frame.time, ...frame.decode === undefined ? {} : { decode: { ...frame.decode } },
          decoded_time: decodedTime, file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
      }
      const index: PrepFrameIndex = { format: PREP_FRAMES_FORMAT_VERSION, key, processing: this.processing, frames: records }
      const text = JSON.stringify(index) + '\n'
      await writeFile(join(staging, INDEX), text, { mode: 0o600, flag: 'wx' })
      // The budget counts the index too, as the sets it is compared with are measured on disk.
      const total = records.reduce((sum, record) => sum + record.bytes, 0) + Buffer.byteLength(text)
      return await withFileLock(join(this.directory, LOCK), async () => {
        if (!await this.makeRoom(key, total)) return false
        await rm(this.setPath(key), { recursive: true, force: true })
        await rename(staging, this.setPath(key))
        return true
      }, { waitMs: this.limits.lockWaitMs })
    } finally {
      await rm(staging, { recursive: true, force: true })
    }
  }

  /**
   * Delete one key's frame set, as soon as a review has received every frame of it.
   * @param key - Content key of the source.
   */
  async delete(key: PrepKey): Promise<void> {
    await rm(this.setPath(key), { recursive: true, force: true })
  }

  /**
   * Delete every set nobody read within the time limit, and every staging directory older than it that a stopped
   * process left behind.
   * @returns Number of directories deleted.
   */
  async sweep(): Promise<number> {
    const cutoff = Date.now() - this.limits.ttlMs
    let removed = 0
    for (const set of await this.sets(true)) {
      if (set.readAt >= cutoff) continue
      await rm(set.path, { recursive: true, force: true })
      removed += 1
    }
    if (removed > 0) this.warn(`video preprocessing removed ${removed} frame set(s) nobody read within the time limit`)
    return removed
  }

  /** Delete the least recently read sets other than `key`'s until `bytes` more fit the budget. */
  private async makeRoom(key: PrepKey, bytes: number): Promise<boolean> {
    const sets = (await this.sets(false)).filter(set => set.key !== key).sort((left, right) => left.readAt - right.readAt)
    let used = sets.reduce((sum, set) => sum + set.bytes, 0)
    while (used + bytes > this.limits.maxBytes) {
      const oldest = sets.shift()
      if (oldest === undefined) return false
      await rm(oldest.path, { recursive: true, force: true })
      used -= oldest.bytes
      this.warn(`video preprocessing evicted the frame images of ${oldest.key} to stay within prepFrameMaxBytes`)
    }
    return true
  }

  /** Every stored set, and with `staging` every staging directory, with its size and last read time. */
  private async sets(staging: boolean): Promise<{ key: string; path: string; bytes: number; readAt: number }[]> {
    const found: { key: string; path: string; bytes: number; readAt: number }[] = []
    for (const key of await names(this.directory)) {
      for (const name of await names(join(this.directory, key))) {
        const isSet = name === PREP_FRAMES_DIRECTORY, isStaging = name.startsWith(PREP_FRAMES_STAGING_PREFIX)
        if (!isSet && !(staging && isStaging)) continue
        const path = join(this.directory, key, name)
        const marker = await modified(isSet ? join(path, INDEX) : path) ?? await modified(path)
        if (marker === undefined) continue
        found.push({ key, path, bytes: await bytesOf(path), readAt: marker })
      }
    }
    return found
  }
}

/** Names inside one directory; a directory that is gone or is not a directory has none. */
async function names(path: string): Promise<string[]> {
  try { return await readdir(path) } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return []
    throw error
  }
}

/** Modification time of one path in milliseconds; a path that is gone has none. */
async function modified(path: string): Promise<number | undefined> {
  try { return (await stat(path)).mtimeMs } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/** Combined size of the files directly inside one directory. */
async function bytesOf(path: string): Promise<number> {
  let total = 0
  for (const name of await names(path)) {
    try { total += (await stat(join(path, name))).size } catch (error) {
      // A set deleted while it was measured holds no bytes now.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  return total
}

/** Parse stored JSON; a truncated or foreign file reads as absent. */
function parseJson(text: string): unknown {
  let value: unknown
  try { value = JSON.parse(text) } catch (error) {
    // A partial index cannot come from this store, which renames whole sets into place; it reads as missing.
    void error
    return undefined
  }
  return value
}
