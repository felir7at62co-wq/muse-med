/**
 * On-disk history of the files Muse sessions read and write: copies of each observed content and a
 * journal of who changed the file, under one directory per session working directory, kept within
 * a per-file version count and a per-directory byte ceiling by deleting the oldest copies.
 * @module
 */

import { createHash, randomBytes } from 'node:crypto'
import { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Limits one history directory keeps. */
export interface FileHistoryLimits {
  /** Copies kept per file; older ones are deleted first. */
  readonly keepVersions: number
  /** Bytes all copies in one history directory may use; the oldest copies anywhere in it go first. */
  readonly maxStoreBytes: number
  /** Larger files are journaled but not copied. */
  readonly maxFileBytes: number
}

/**
 * Who changed a file, as far as the Host can tell. `tool` is exact. `shell` names the sessions whose
 * shell or code calls were running when the change was found; `unknown` is any other program.
 */
export type FileWriter =
  | { readonly kind: 'tool'; readonly session: string }
  | { readonly kind: 'shell'; readonly sessions: readonly string[] }
  | { readonly kind: 'unknown' }

/** One journal line: a content of `path` and who produced it. */
export interface FileHistoryEntry {
  /** Unix epoch milliseconds the change was recorded. */
  readonly at: number
  /** Absolute path of the file. */
  readonly path: string
  /** {@link fileSignature} of the content this entry describes. */
  readonly signature: string
  readonly writer: FileWriter
}

const COPY_SUFFIX = '.bak'
const JOURNAL = 'journal.jsonl'

/**
 * Write `content` to `target` through a temporary file in the same directory that no other writer
 * shares, so two processes or plugin instances writing the same name both succeed and the last
 * rename wins. A failed write or rename removes its temporary file before rethrowing.
 * @param target - absolute destination path.
 * @param content - bytes or text to write.
 */
async function replaceFile(target: string, content: Buffer | string): Promise<void> {
  const slash = target.lastIndexOf('/')
  const temporary = `${target.slice(0, slash + 1)}.${target.slice(slash + 1)}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`
  try {
    await writeFile(temporary, content)
    await rename(temporary, target)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')
}

/**
 * Identify the current content of a regular file without reading it: device, inode, size and both
 * nanosecond timestamps, so any write, including an atomic replace, changes it.
 * @param path - absolute path.
 * @returns the signature, or undefined when the path is absent or not a regular file.
 */
export async function fileSignature(path: string): Promise<string | undefined> {
  try {
    const info = await stat(path, { bigint: true })
    return info.isFile() ? `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}` : undefined
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
}

interface CopyRecord {
  readonly path: string
  readonly name: string
  readonly size: number
}

/** Every copy directly under `<directory>/files/<file key>/`. */
async function copiesUnder(directory: string): Promise<CopyRecord[]> {
  const files = join(directory, 'files')
  let keys: string[]
  try {
    keys = await readdir(files)
  } catch (error) {
    if (isMissing(error)) return []
    throw error
  }
  const found: CopyRecord[] = []
  for (const key of keys) {
    let names: string[]
    try {
      names = (await readdir(join(files, key))).filter(name => name.endsWith(COPY_SUFFIX) && !name.startsWith('.'))
    } catch (error) {
      if (isMissing(error)) continue
      throw error
    }
    for (const name of names) {
      try {
        found.push({ path: join(files, key, name), name, size: (await stat(join(files, key, name))).size })
      } catch (error) {
        if (!isMissing(error)) throw error
      }
    }
  }
  return found
}

/**
 * The bytes all history directories under one root may use together. The first charge scans the
 * root once; later writes and deletions in this process update the count, and copies another process
 * writes under the same root count from this process's next start.
 */
export class FileHistoryBudget {
  private copies: CopyRecord[] | undefined
  private usedBytes = 0
  private queue: Promise<unknown> = Promise.resolve()

  /**
   * @param root - absolute directory holding one history directory per working directory.
   * @param maxTotalBytes - bytes all of them may use; the oldest copies anywhere under the root go first.
   */
  constructor(readonly root: string, private readonly maxTotalBytes: number) {}

  /**
   * Count a new copy and delete the oldest copies under the root, never `keep`, until the total fits.
   * @param copy - the copy just written.
   * @returns the copies deleted.
   */
  charge(copy: CopyRecord): Promise<readonly string[]> {
    const result = this.queue.then(async () => {
      if (this.copies === undefined) {
        const directories = await readdir(this.root).catch((error: unknown) => {
          if (isMissing(error)) return []
          throw error
        })
        const found: CopyRecord[] = []
        for (const directory of directories) found.push(...await copiesUnder(join(this.root, directory)))
        this.copies = found.sort((a, b) => a.name.localeCompare(b.name))
        this.usedBytes = found.reduce((total, record) => total + record.size, 0)
      }
      if (!this.copies.some(record => record.path === copy.path)) {
        const at = this.copies.findIndex(record => record.name.localeCompare(copy.name) > 0)
        this.copies.splice(at === -1 ? this.copies.length : at, 0, copy)
        this.usedBytes += copy.size
      }
      const deleted: string[] = []
      for (const record of [...this.copies]) {
        if (this.usedBytes <= this.maxTotalBytes) break
        if (record.path === copy.path) continue
        await rm(record.path, { force: true })
        this.forget(record.path)
        deleted.push(record.path)
      }
      return deleted
    })
    this.queue = result.catch(() => undefined)
    return result
  }

  /**
   * Stop counting a copy a history directory deleted itself.
   * @param path - absolute path of the deleted copy.
   */
  forget(path: string): void {
    if (this.copies === undefined) return
    const index = this.copies.findIndex(record => record.path === path)
    const record = this.copies[index]
    if (record === undefined) return
    this.usedBytes = Math.max(0, this.usedBytes - record.size)
    this.copies.splice(index, 1)
  }
}

/** One history directory. Operations on it run one at a time through {@link FileHistoryStore.run}. */
export class FileHistoryStore {
  private usedBytes: number | undefined
  private queue: Promise<unknown> = Promise.resolve()

  /**
   * @param root - absolute history directory; created on first write.
   * @param limits - retention limits.
   * @param budget - the limit this directory shares with the other history directories under the same root.
   */
  constructor(readonly root: string, private readonly limits: FileHistoryLimits, private readonly budget?: FileHistoryBudget) {}

  /**
   * Run one task after every task queued before it.
   * @param task - work on this store.
   * @returns the task's result.
   */
  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task, task)
    this.queue = result.catch(() => undefined)
    return result
  }

  /**
   * Copy the file's current content unless the newest copy already holds the same bytes, then apply
   * the retention limits. Call inside {@link run}.
   * @param path - absolute path of the file.
   * @param now - Unix epoch milliseconds naming the copy.
   * @returns the copy's path relative to {@link root}, or undefined for an absent, non-regular or oversized file.
   */
  async capture(path: string, now: number): Promise<string | undefined> {
    let info
    try {
      info = await stat(path)
    } catch (error) {
      if (isMissing(error)) return undefined
      throw error
    }
    if (!info.isFile() || info.size > this.limits.maxFileBytes) return undefined
    let bytes: Buffer
    try {
      bytes = await readFile(path)
    } catch (error) {
      if (isMissing(error)) return undefined
      throw error
    }
    const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
    const directory = await this.fileDirectory(path)
    const copies = await this.copies(directory)
    const newest = copies.at(-1)
    if (newest?.endsWith(`-${digest}${COPY_SUFFIX}`)) return this.relative(directory, newest)
    await this.ensureUsage()
    const name = `${String(now).padStart(15, '0')}-${digest}${COPY_SUFFIX}`
    await replaceFile(join(directory, name), bytes)
    const used = (this.usedBytes ?? 0) + bytes.length
    this.usedBytes = used
    const expired = [...copies, name].slice(0, Math.max(0, copies.length + 1 - this.limits.keepVersions))
    for (const old of expired) await this.remove(join(directory, old))
    if (this.usedBytes > this.limits.maxStoreBytes) await this.trimStore(join(directory, name))
    if (this.budget !== undefined) {
      const deleted = await this.budget.charge({ path: join(directory, name), name, size: bytes.length })
      // The shared limit deleted copies here; count this directory again before its next write.
      if (deleted.some(path => path.startsWith(`${this.root}/`))) this.usedBytes = undefined
    }
    return this.relative(directory, name)
  }

  /**
   * Append one journal line for the entry's file, keeping the journal at most four times
   * `keepVersions` lines long. Call inside {@link run}.
   * @param entry - the change to record.
   */
  async record(entry: FileHistoryEntry): Promise<void> {
    const directory = await this.fileDirectory(entry.path)
    const journal = join(directory, JOURNAL)
    await appendFile(journal, `${JSON.stringify(entry)}\n`)
    const lines = (await readFile(journal, 'utf8')).split('\n').filter(line => line.length > 0)
    const limit = this.limits.keepVersions * 4
    if (lines.length > limit) {
      await replaceFile(journal, `${lines.slice(-limit).join('\n')}\n`)
    }
  }

  /**
   * Find the newest journal entry for a file whose content matches a signature; another Host
   * process writing the same history directory is found this way. Call inside {@link run}.
   * @param path - absolute path of the file.
   * @param signature - the content to look for.
   * @returns the entry, or undefined when none matches.
   */
  async find(path: string, signature: string): Promise<FileHistoryEntry | undefined> {
    let text: string
    try {
      text = await readFile(join(this.fileDirectoryPath(path), JOURNAL), 'utf8')
    } catch (error) {
      if (isMissing(error)) return undefined
      throw error
    }
    for (const line of text.split('\n').reverse()) {
      if (line.length === 0) continue
      let entry: FileHistoryEntry
      try {
        entry = JSON.parse(line) as FileHistoryEntry
      } catch {
        // A line cut short by a concurrent trim is skipped; earlier lines still answer.
        continue
      }
      if (entry.path === path && entry.signature === signature) return entry
    }
    return undefined
  }

  private fileDirectoryPath(path: string): string {
    return join(this.root, 'files', createHash('sha256').update(path).digest('hex').slice(0, 24))
  }

  private async fileDirectory(path: string): Promise<string> {
    const directory = this.fileDirectoryPath(path)
    await mkdir(directory, { recursive: true })
    try {
      // The original path, for people looking for a file's copies.
      await writeFile(join(directory, 'path'), `${path}\n`, { flag: 'wx' })
    } catch (error) {
      if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST')) throw error
    }
    return directory
  }

  private relative(directory: string, name: string): string {
    return join(directory.slice(this.root.length + 1), name)
  }

  private async copies(directory: string): Promise<string[]> {
    return (await readdir(directory)).filter(name => name.endsWith(COPY_SUFFIX) && !name.startsWith('.')).sort()
  }

  private async remove(path: string): Promise<void> {
    let size = 0
    try {
      size = (await stat(path)).size
    } catch (error) {
      if (!isMissing(error)) throw error
      return
    }
    await rm(path, { force: true })
    this.usedBytes = Math.max(0, (this.usedBytes ?? 0) - size)
    this.budget?.forget(path)
  }

  private allCopies(): Promise<CopyRecord[]> {
    return copiesUnder(this.root)
  }

  private async ensureUsage(): Promise<void> {
    if (this.usedBytes !== undefined) return
    this.usedBytes = (await this.allCopies()).reduce((total, copy) => total + copy.size, 0)
  }

  /** Delete the oldest copies in the whole directory until it fits, never the copy just written. */
  private async trimStore(keep: string): Promise<void> {
    const copies = (await this.allCopies()).sort((a, b) => a.name.localeCompare(b.name))
    this.usedBytes = copies.reduce((total, copy) => total + copy.size, 0)
    for (const copy of copies) {
      if (this.usedBytes <= this.limits.maxStoreBytes) break
      if (copy.path === keep) continue
      await this.remove(copy.path)
    }
  }
}
