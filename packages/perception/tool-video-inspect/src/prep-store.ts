/** Host-level preprocessing store: per content key, the OCR text results and the complete-review scan, shared by every Session. */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { PREP_FRAMES_DIRECTORY, PREP_FRAMES_STAGING_PREFIX } from './prep-frame-store.ts'
import { PREP_FORMAT_VERSION, PREP_SCAN_FORMAT_VERSION, type PrepKey } from './prep-key.ts'

const boxSchema = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
const lineSchema = z.object({ text: z.string(), bounding_box: boxSchema,
  words: z.array(z.object({ text: z.string(), bounding_box: boxSchema })) })
const recognitionSchema = z.object({ timestamp_seconds: z.number(), image_width: z.number().int().positive(),
  image_height: z.number().int().positive(), lines: z.array(lineSchema) })
const entrySchema = z.object({ format: z.literal(PREP_FORMAT_VERSION), key: z.string(), processing: z.string(),
  size: z.number().int().nonnegative(), duration_seconds: z.number().positive(), language_requested: z.string(),
  language_used: z.string().exactOptional(), samples: z.record(z.string(), z.number().int().nonnegative()),
  recognitions: z.record(z.string(), recognitionSchema) })

const scanFrameSchema = z.object({ id: z.string(), time: z.number(), reasons: z.array(z.string()),
  decode: z.object({ start_seconds: z.number().nonnegative(), frame_index: z.number().int().nonnegative() }).exactOptional() })
const scanEntrySchema = z.object({ format: z.literal(PREP_SCAN_FORMAT_VERSION), key: z.string(), processing: z.string(),
  duration_seconds: z.number().positive(), frames: z.array(scanFrameSchema) })

/**
 * One content key's complete-review scan: every candidate frame the whole-video scan found, in time order, with the
 * decode position of each cut frame. Observations and images are never stored here.
 */
export type PrepScanEntry = z.infer<typeof scanEntrySchema>

/** Recognition of one source frame, addressed by its presentation timestamp. */
export type StoredRecognition = z.infer<typeof recognitionSchema>
/**
 * Everything stored for one content key: for each prepared sample time in whole microseconds, the presentation timestamp
 * of the source frame the live extraction selected there, and each such frame's recognition keyed by that timestamp.
 * Whether a range is ready is derived from the current sampling grid, never stored.
 */
export type PrepEntry = z.infer<typeof entrySchema>

/** Outcome of one write: either the entry replaced the stored one, or the directory had no room for it. */
export type PrepWriteResult = { stored: true } | { stored: false; usedBytes: number }

/** Deployment bounds of one store. */
export interface PrepStoreLimits {
  /** Largest total size of every file below the directory, in bytes; zero means no limit. */
  maxBytes: number
  /** Longest wait for another writer's capacity check, in milliseconds. */
  lockWaitMs: number
}

/**
 * The Host directory holding every content key's results. An entry written by another processing version or layout is
 * reported as absent, never as partial evidence. Every write replaces the complete entry file atomically. Stored
 * recognition text is never deleted to make room: a write that would take the directory past its capacity is not made,
 * and the stored entry it would have replaced stays as it was.
 */
export class PrepStore {
  /** Stored bytes measured when a write was last refused for capacity; undefined while every write fit. */
  private refusedAt: number | undefined

  /**
   * @param directory - Absolute Host directory; {@link prepare} creates it.
   * @param processing - Processing version written into and required of every entry.
   * @param warn - Operator log line for an entry that was ignored.
   * @param limits - Capacity and lock wait of the directory.
   */
  constructor(readonly directory: string, readonly processing: string, private readonly warn: (message: string) => void,
    private readonly limits: PrepStoreLimits) {}

  private entryPath(key: PrepKey): string { return join(this.directory, key, 'ocr.json') }

  private scanPath(key: PrepKey): string { return join(this.directory, key, 'scan.json') }

  /**
   * Create the directory and prove that it accepts a new file, so an unusable directory fails before any work.
   * @throws The filesystem error when the directory cannot be created or written.
   */
  async prepare(): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const probe = join(this.directory, `.write-check-${randomUUID()}`)
    await writeFile(probe, '', { mode: 0o600, flag: 'wx' })
    await rm(probe)
  }

  /**
   * Read one key's entry.
   * @param key - Content key of the source.
   * @returns The entry, or undefined when it is absent, unreadable or from another processing version.
   */
  async read(key: PrepKey): Promise<PrepEntry | undefined> {
    const text = await readText(this.entryPath(key))
    if (text === undefined) return undefined
    const entry = entrySchema.safeParse(parseJson(text))
    if (!entry.success || entry.data.key !== key || entry.data.processing !== this.processing) {
      this.warn(`video preprocessing entry ${key} was ignored: it is unreadable or belongs to another processing version`)
      return undefined
    }
    return entry.data
  }

  /**
   * Read one key's stored scan.
   * @param key - Content key of the source.
   * @param processing - Scan processing version the entry must carry.
   * @returns The scan, or undefined when it is absent, unreadable or from another scan processing version.
   */
  async readScan(key: PrepKey, processing: string): Promise<PrepScanEntry | undefined> {
    const text = await readText(this.scanPath(key))
    if (text === undefined) return undefined
    const entry = scanEntrySchema.safeParse(parseJson(text))
    if (!entry.success || entry.data.key !== key || entry.data.processing !== processing) {
      this.warn(`video preprocessing scan ${key} was ignored: it is unreadable or belongs to another scan processing version`)
      return undefined
    }
    return entry.data
  }

  /**
   * Replace one key's stored scan atomically when the directory has room for it, under the same capacity rule as
   * {@link write}.
   * @param entry - Complete scan; its key names the directory it is written to.
   * @returns Whether the scan was stored, or the directory's size when it had no room.
   */
  async writeScan(entry: PrepScanEntry): Promise<PrepWriteResult> {
    return await this.put(this.scanPath(entry.key as PrepKey), JSON.stringify(entry) + '\n')
  }

  /**
   * Replace one key's entry atomically when the directory has room for it. With a capacity, the measurement and the
   * write hold one lock file, so concurrent writers, in other processes too, stay within it together; the new bytes
   * must fit beside the file they replace, because both exist until the atomic rename.
   * @param entry - Complete entry; its key names the directory it is written to.
   * @returns Whether the entry was stored, or the directory's size when it had no room.
   */
  async write(entry: PrepEntry): Promise<PrepWriteResult> {
    return await this.put(this.entryPath(entry.key as PrepKey), JSON.stringify(entry) + '\n')
  }

  /** Replace one stored file atomically when the directory has room for its text. */
  private async put(path: string, text: string): Promise<PrepWriteResult> {
    const replace = async (): Promise<void> => {
      await writeFileAtomic(path, text, { mode: 0o600, dirMode: 0o700 })
    }
    if (this.limits.maxBytes <= 0) {
      await replace()
      return { stored: true }
    }
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    return await withFileLock(join(this.directory, CAPACITY_LOCK), async (): Promise<PrepWriteResult> => {
      const used = await directoryBytes(this.directory)
      if (used + Buffer.byteLength(text) > this.limits.maxBytes) {
        this.refusedAt = used
        return { stored: false, usedBytes: used }
      }
      await replace()
      return { stored: true }
    }, { waitMs: this.limits.lockWaitMs })
  }

  /**
   * Whether more results may still fit: true until a write is refused for capacity, and again once the stored files
   * shrank below their size at that refusal, as when an operator removed entries. Only a refused store is measured.
   * @returns False while the store is full.
   */
  async hasRoom(): Promise<boolean> {
    if (this.refusedAt === undefined) return true
    if (await directoryBytes(this.directory) >= this.refusedAt) return false
    this.refusedAt = undefined
    return true
  }

  /**
   * Free bytes available to this process on the store's filesystem; the store directory is created first.
   * @returns Available bytes.
   */
  async freeBytes(): Promise<number> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 })
    const facts = await statfs(this.directory)
    return facts.bavail * facts.bsize
  }
}

/** Name of the lock file that serializes capacity checks; its own few bytes are not stored results. */
const CAPACITY_LOCK = 'capacity'

/**
 * Sum of the sizes of every stored text file below one directory; a directory that does not exist holds none. Lock
 * files and frame image sets, which have their own budget, are not counted.
 */
async function directoryBytes(path: string): Promise<number> {
  let entries
  try { entries = await readdir(path, { withFileTypes: true }) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw error
  }
  let total = 0
  for (const entry of entries) {
    if (entry.name.endsWith('.lock') || entry.name === PREP_FRAMES_DIRECTORY
      || entry.name.startsWith(PREP_FRAMES_STAGING_PREFIX)) continue
    const child = join(path, entry.name)
    total += entry.isDirectory() ? await directoryBytes(child) : await fileBytes(child)
  }
  return total
}

/** Size of one file; a file a concurrent write renamed or removed after the listing holds no bytes now. */
async function fileBytes(path: string): Promise<number> {
  try { return (await stat(path)).size } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw error
  }
}

/** Text of one stored file; a file that does not exist reads as undefined. */
async function readText(path: string): Promise<string | undefined> {
  try { return await readFile(path, 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/** Parse stored JSON; a truncated or foreign file reads as absent. */
function parseJson(text: string): unknown {
  let value: unknown
  try { value = JSON.parse(text) } catch (error) {
    // A partial file written outside this store's atomic replacement is treated like a missing entry.
    void error
    return undefined
  }
  return value
}
