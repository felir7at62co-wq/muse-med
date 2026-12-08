/**
 * The disk side of the Bot recycle bin: moving a path in, counting it, keeping the log, and clearing out what is
 * past its time. Everything is best effort: a failure here is reported to the caller, which then deletes for real
 * as `rm` always did, so the recycle bin can never stop a deletion.
 */
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import {
  DELIVERABLE_DIR, LOG_FILE, OTHER_DIR, TRASH_DIR, classify, dayAge, dayName, logText, readLogLine, trashPath,
} from './bot-trash-rule.ts'
import type { TrashKind, TrashLogLine, TrashPolicy } from './bot-trash-rule.ts'

/** How far a count walks before it gives up and calls the path too large. */
const WALK_ENTRIES_MAX = 200_000
/** Least time between two clear-outs, in milliseconds. */
const PURGE_EVERY_MS = 3_600_000
/** The marker whose modification time is the last clear-out. */
const PURGE_MARK = '.清理'
/** A log kept longer than this many bytes is cut to the days the bin still holds. */
const LOG_COMPACT_BYTES = 1024 * 1024

/** What a walk under one path found. */
export interface Scan {
  /** Bytes counted so far. */
  readonly bytes: number
  /** Whether the byte limit or the entry limit was passed, which ended the walk. */
  readonly over: boolean
  /** Whether anything under the path is a deliverable, so that a folder holding one is kept as long as one. */
  readonly deliverable: boolean
}

/**
 * Add up the bytes under a path and see whether it holds a deliverable, stopping once the bytes pass a limit.
 * @param path - a file, link or directory.
 * @param relativePath - the path relative to the recycle bin's root, to classify what is under it.
 * @param limit - bytes after which the walk stops.
 * @returns what the walk found.
 */
export function scan(path: string, relativePath: string, limit: number): Scan {
  let bytes = 0
  let entries = 0
  let deliverable = false
  const pending = [{ path, relative: relativePath }]
  while (pending.length > 0) {
    const current = pending.pop() as { path: string; relative: string }
    entries += 1
    if (entries > WALK_ENTRIES_MAX) return { bytes, over: true, deliverable }
    const info = lstatSync(current.path)
    bytes += info.size
    if (bytes > limit) return { bytes, over: true, deliverable }
    if (!deliverable && classify(current.relative) === 'deliverable') deliverable = true
    if (info.isDirectory()) for (const name of readdirSync(current.path)) pending.push({ path: join(current.path, name), relative: `${current.relative}/${name}` })
  }
  return { bytes, over: false, deliverable }
}

/**
 * Add up the bytes under a path, stopping once they pass a limit.
 * @param path - a file, link or directory.
 * @param limit - bytes after which counting stops.
 * @returns the bytes counted, and whether the limit or the entry limit was passed.
 */
export function sizeUpTo(path: string, limit: number): { bytes: number; over: boolean } {
  const { bytes, over } = scan(path, '', limit)
  return { bytes, over }
}

/**
 * Whether a path is under a root, and where.
 * @param root - an absolute directory.
 * @param path - an absolute path.
 * @returns the path relative to the root with `/` separators, or undefined when it is the root, outside it or in the recycle bin.
 */
export function insideRoot(root: string, path: string): string | undefined {
  const inside = relative(root, path)
  if (inside === '' || inside === '..' || inside.startsWith(`..${sep}`) || resolve(inside) === inside) return undefined
  const portable = inside.split(sep).join('/')
  return portable === TRASH_DIR || portable.startsWith(`${TRASH_DIR}/`) ? undefined : portable
}

/** Where one deletion went, or why it was not moved. */
export type MoveOutcome =
  | { readonly moved: true; readonly to: string }
  | { readonly moved: false; readonly reason: 'cross-device' | 'unmoved' }

/**
 * Move one path into the recycle bin by renaming it.
 * @param root - the recycle bin's root.
 * @param path - the absolute path to move; it is renamed, never copied.
 * @param kind - `deliverable` or `other`.
 * @param relativePath - the path relative to the root.
 * @param now - the present.
 * @returns where it went (relative to the root), or why it stayed: a rename across disks would copy, so it is left to a real delete.
 */
export function moveToTrash(root: string, path: string, kind: 'deliverable' | 'other', relativePath: string, now: Date): MoveOutcome {
  try {
    const inTrash = trashPath(dayName(now), kind, relativePath)
    mkdirSync(dirname(join(root, inTrash)), { recursive: true })
    if (lstatSync(path).dev !== statSync(dirname(join(root, inTrash))).dev) return { moved: false, reason: 'cross-device' }
    let target = inTrash
    for (let count = 1; existsSync(join(root, target)); count += 1) target = `${inTrash}.${count}`
    renameSync(path, join(root, target))
    return { moved: true, to: target }
  } catch (error) {
    // A cross-disk rename, a read-only folder or a name too long all leave the path where it was.
    return { moved: false, reason: (error as NodeJS.ErrnoException).code === 'EXDEV' ? 'cross-device' : 'unmoved' }
  }
}

/**
 * Add one line to the deletion log; a log that cannot be written never stops a deletion.
 * @param root - the recycle bin's root.
 * @param line - what happened.
 */
export function appendLog(root: string, line: TrashLogLine): void {
  try {
    mkdirSync(join(root, TRASH_DIR), { recursive: true })
    appendFileSync(join(root, TRASH_DIR, LOG_FILE), logText(line))
  } catch {
    // The deletion has happened; its record is the only thing lost.
  }
}

/** The kept folders of the bin, oldest first: day, class folder, age in days. */
function keptFolders(root: string, now: Date): { path: string; day: string; kind: TrashKind; age: number }[] {
  const bin = join(root, TRASH_DIR)
  const folders: { path: string; day: string; kind: TrashKind; age: number }[] = []
  for (const day of readdirSync(bin)) {
    const age = dayAge(day, now)
    if (age === undefined) continue
    for (const [folder, kind] of [[DELIVERABLE_DIR, 'deliverable'], [OTHER_DIR, 'other']] as const) {
      if (existsSync(join(bin, day, folder))) folders.push({ path: join(bin, day, folder), day, kind, age })
    }
  }
  return folders.toSorted((left, right) => right.age - left.age)
}

/**
 * Clear out what has stayed past its time, and the oldest past the size cap, at most once an hour.
 * @param root - the recycle bin's root.
 * @param policy - the days and size the bin keeps.
 * @param now - the present.
 * @returns whether a clear-out ran.
 */
export function purge(root: string, policy: TrashPolicy, now: Date): boolean {
  const bin = join(root, TRASH_DIR)
  const mark = join(bin, PURGE_MARK)
  try {
    if (!existsSync(bin)) return false
    if (existsSync(mark) && now.getTime() - statSync(mark).mtimeMs < PURGE_EVERY_MS) return false
    writeFileSync(mark, '')
    utimesSync(mark, now, now)
    for (const folder of keptFolders(root, now)) {
      if (folder.age > (folder.kind === 'deliverable' ? policy.deliverableDays : policy.otherDays)) rmSync(folder.path, { recursive: true, force: true })
    }
    // Past the cap the oldest other files go first, then the oldest deliverables.
    let remaining = sizeUpTo(bin, Number.MAX_SAFE_INTEGER).bytes
    const order = ['other', 'deliverable'] as const
    for (const kind of order) {
      for (const folder of keptFolders(root, now).filter(item => item.kind === kind)) {
        if (remaining <= policy.capBytes) break
        remaining -= sizeUpTo(folder.path, Number.MAX_SAFE_INTEGER).bytes
        rmSync(folder.path, { recursive: true, force: true })
      }
    }
    compactLog(root, policy, now)
    for (const day of readdirSync(bin)) {
      if (dayAge(day, now) === undefined || readdirSync(join(bin, day)).length > 0) continue
      rmSync(join(bin, day), { recursive: true, force: true })
    }
    return true
  } catch {
    // A clear-out that fails is tried again an hour later; deletions go on.
    return false
  }
}

function compactLog(root: string, policy: TrashPolicy, now: Date): void {
  const file = join(root, TRASH_DIR, LOG_FILE)
  if (!existsSync(file) || statSync(file).size < LOG_COMPACT_BYTES) return
  const from = now.getTime() - (Math.max(policy.deliverableDays, policy.otherDays) + 16) * 86_400_000
  const kept = readFileSync(file, 'utf8').split('\n').filter((text) => {
    const line = readLogLine(text)
    return line !== undefined && Date.parse(line.at) >= from
  })
  writeFileSync(file, kept.map(text => `${text}\n`).join(''))
}

/**
 * Read the deletion log.
 * @param root - the recycle bin's root.
 * @returns every line that parses, oldest first.
 */
export function readLog(root: string): TrashLogLine[] {
  try {
    return readFileSync(join(root, TRASH_DIR, LOG_FILE), 'utf8').split('\n').flatMap((text) => {
      const line = readLogLine(text)
      return line === undefined ? [] : [line]
    })
  } catch {
    // No log yet means nothing was deleted.
    return []
  }
}

/**
 * Put a kept path back where it was.
 * @param root - the recycle bin's root.
 * @param kept - the path in the bin, relative to the root.
 * @param original - where it was, relative to the root.
 * @returns the path it was put back to, or the reason it was not.
 */
export function restore(root: string, kept: string, original: string): { readonly restored: string } | { readonly failed: 'missing' | 'exists' | 'outside' | 'error' } {
  const from = join(root, kept)
  const to = join(root, original)
  if (insideRoot(root, from) !== undefined || !from.startsWith(join(root, TRASH_DIR) + sep)) return { failed: 'outside' }
  if (insideRoot(root, to) === undefined) return { failed: 'outside' }
  if (!existsSync(from)) return { failed: 'missing' }
  if (existsSync(to)) return { failed: 'exists' }
  try {
    mkdirSync(dirname(to), { recursive: true })
    renameSync(from, to)
    return { restored: original }
  } catch {
    // The restore leaves the kept copy where it is.
    return { failed: 'error' }
  }
}
