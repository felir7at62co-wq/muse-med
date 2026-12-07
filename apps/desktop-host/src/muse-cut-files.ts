/**
 * Writing the files of the edit card without following links.
 *
 * The files the card keeps for an episode lie in the project folder, where the Bot's own tools can also write. A link put in
 * place of one of them (or of a folder above it) would send what the host writes to another place, so every write checks that
 * no part of the path below the project is a link, writes to a new file with a name nobody can guess, and puts it in place with
 * a rename, which replaces a link itself and never writes through it. A link made between the check and the write is not
 * caught; that needs the folder to be opened by handle, which Node cannot do.
 *
 * ffmpeg is different: it opens what it writes by name, follows a link it finds there, and its command line, which names the
 * file, can be read by every process of the same user. So it never writes in the project. It writes in a folder of the host's
 * own ({@link inPrivateFolder}), where the sandbox gives the Bot no write access, and the host moves the finished file into the
 * project ({@link moveIntoProject}).
 *
 * @module
 */
import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, mkdtemp, open, realpath, rm, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { renameAtomicTemp } from '@deepseek-ai/dsh-atomic-write'

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const isMissing = (error: unknown): boolean => typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
/** Turns the failure of a file that is not there into `undefined`; any other failure is thrown again. */
const missingAsUndefined = (error: unknown): undefined => { if (isMissing(error)) return undefined; throw error }

/**
 * Refuse a path with a link in it.
 * @param root - The project folder, as its real path; what is above it is not checked.
 * @param path - A path below the project.
 * @throws When the path is outside the project, the project folder or a part of the path that exists is a link, or a part is a file
 *   where a folder is needed.
 */
export async function refuseLinks(root: string, path: string): Promise<void> {
  const inside = relative(root, path)
  if (inside.startsWith('..') || isAbsolute(inside)) throw new Error(`${path} is outside the project`)
  // The project was resolved to its real path when the request came in; a link there now means it was replaced since.
  if ((await lstat(root)).isSymbolicLink()) throw new Error(`${root} is a link; the edit card does not write through links`)
  let at = root
  const parts = inside.split(sep).filter(part => part !== '')
  for (const [index, part] of parts.entries()) {
    at = join(at, part)
    const info = await lstat(at).catch((error: unknown) => { if (isMissing(error)) return undefined; throw error })
    if (info === undefined) return
    if (info.isSymbolicLink()) throw new Error(`${at} is a link; the edit card does not write through links`)
    if (index < parts.length - 1 && !info.isDirectory()) throw new Error(`${at} is not a folder`)
  }
}

/**
 * What a file named by a cut is, seen from the project: a file of the project with its fingerprint (its size and time, to see later that
 * it changed), a missing one, something the host does not look at, or a path the filesystem cannot answer for (a NUL, a link that
 * loops, a folder it may not search).
 */
export type ProjectFileMark =
  | { readonly kind: 'file'; readonly key: string }
  | { readonly kind: 'missing' }
  | { readonly kind: 'outside' }
  | { readonly kind: 'unreadable'; readonly reason: string }

/**
 * The fingerprint of a file a cut names, looked at only when it lies in the project. The path comes from `cut.json` or from the card,
 * so the host never looks at a file outside the project for it: no size or time of such a file can reach the card.
 * @param project - The real path of the project.
 * @param path - The file as the cut names it.
 * @returns The fingerprint of a regular file in the project, `missing` for a path in the project with nothing there, else `outside`
 *   (a relative path, a path outside the project, or a link from the project to a place outside it).
 */
export async function projectFingerprint(project: string, path: string): Promise<ProjectFileMark> {
  // A path the filesystem cannot answer for is a mark that cannot be taken, not a failure of the save that asked for it: the cut is
  // still what the user made, and the file it names is simply not measured.
  let real: string | undefined
  try {
    real = await realpath(path)
  } catch (error) {
    if (isMissing(error)) return { kind: 'missing' }
    return { kind: 'unreadable', reason: messageOf(error) }
  }
  if (!isInside(project, real)) return { kind: 'outside' }
  try {
    const info = await stat(real)
    return info.isFile() ? { kind: 'file', key: `${String(info.size)}:${String(Math.round(info.mtimeMs))}` } : { kind: 'outside' }
  } catch (error) {
    return { kind: 'unreadable', reason: messageOf(error) }
  }
}

/**
 * Make a folder below the project, step by step, refusing a link at any step.
 * @param root - The project folder.
 * @param directory - The folder to make.
 */
export async function ensureDirectory(root: string, directory: string): Promise<void> {
  await refuseLinks(root, directory)
  await mkdir(directory, { recursive: true })
  await refuseLinks(root, directory)
}

/**
 * A name beside a file for what is written first and renamed after.
 * @param path - The file that will be.
 * @returns A path nobody can have made in advance.
 */
export function stagingOf(path: string): string {
  return `${path}.${randomBytes(8).toString('hex')}.partial`
}

/**
 * Put a finished file in place.
 * @param root - The project folder.
 * @param staging - The file that was written, beside `path`.
 * @param path - Where it goes; a link there is replaced by the file, not followed.
 */
export async function putInPlace(root: string, staging: string, path: string): Promise<void> {
  await renameAtomicTemp(staging, path, () => refuseLinks(root, dirname(path)))
}

/**
 * Write a file all at once.
 * @param root - The project folder.
 * @param path - The file; its folder is made.
 * @param data - What to write.
 */
export async function writeFileSafely(root: string, path: string, data: string | Uint8Array): Promise<void> {
  await ensureDirectory(root, dirname(path))
  const staging = stagingOf(path)
  const handle = await open(staging, 'wx')
  try {
    try { await handle.writeFile(data) } finally { await handle.close() }
    await putInPlace(root, staging, path)
  } catch (error) {
    // The new file is this call's own, so it goes when the write or the rename fails.
    await rm(staging, { force: true })
    throw error
  }
}

/**
 * Whether a path lies inside a folder or is the folder itself.
 * @param folder - An absolute folder.
 * @param path - An absolute path.
 * @returns False when the path is outside the folder.
 */
export function isInside(folder: string, path: string): boolean {
  const inside = relative(folder, path)
  return inside === '' || (!inside.startsWith('..') && !isAbsolute(inside))
}

/**
 * Run some work in a new folder of the host's own, and remove the folder when the work is done.
 * @param base - The host's folder for this work, outside every folder the Bot may write; made when it is missing.
 * @param work - What runs; it gets the new folder. Its processes must have exited when it settles, since the folder is removed then.
 * @returns What the work returns.
 */
export async function inPrivateFolder<T>(base: string, work: (folder: string) => Promise<T>): Promise<T> {
  await mkdir(base, { recursive: true, mode: 0o700 })
  const folder = await mkdtemp(join(base, 'run-'))
  try { return await work(folder) } finally { await rm(folder, { recursive: true, force: true }) }
}

/**
 * Move a file that ffmpeg wrote in a folder of {@link inPrivateFolder} into the project.
 * @param root - The project folder.
 * @param file - The finished file.
 * @param path - Where it goes below the project; its folder is made, and a link at the name is replaced, not followed.
 * @throws When the file is not a regular file with content, or a part of the path below the project is a link.
 */
export async function moveIntoProject(root: string, file: string, path: string): Promise<void> {
  const info = await lstat(file).catch((error: unknown) => { if (isMissing(error)) return undefined; throw error })
  if (info === undefined || !info.isFile() || info.size === 0) throw new Error(`ffmpeg 没有写出 ${basename(path)}`)
  await ensureDirectory(root, dirname(path))
  try {
    await putInPlace(root, file, path)
  } catch (error) {
    if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 'EXDEV')) throw error
    // The project is on another volume: the file is copied beside its place under a new name, and renamed there.
    const staging = stagingOf(path)
    try {
      await copyFile(file, staging, constants.COPYFILE_EXCL)
      await putInPlace(root, staging, path)
    } catch (copyError) {
      // Cleaning up after a failed copy must not replace the failure that is worth reporting.
      await rm(staging, { force: true }).catch(() => undefined)
      throw copyError
    }
    await rm(staging, { force: true }).catch(() => undefined)
  }
}

/** Largest project file the card reads: timelines, subtitles, cuts and lists are far smaller. */
const MAX_PROJECT_FILE_BYTES = 64 * 1024 * 1024

/**
 * Read a file below the project that the host wrote, refusing a link anywhere below the project.
 *
 * Only a regular file is read, and it is opened non-blocking: the cache names the card's previews are made from are predictable, so a
 * Bot that puts a pipe or a device in a cache file's place must not be able to hold a request or the plugin's teardown open.
 * @param root - The project folder.
 * @param path - The file.
 * @returns Its bytes, or `undefined` when it is not there.
 * @throws When a part of the path is a link, the file is not a regular file, is larger than 64 MiB, or cannot be read.
 */
export async function readFileSafely(root: string, path: string): Promise<Buffer<ArrayBuffer> | undefined> {
  await refuseLinks(root, path)
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(missingAsUndefined)
  if (handle === undefined) return undefined
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new Error(`${basename(path)} 不是普通文件`)
    if (info.size > MAX_PROJECT_FILE_BYTES) throw new Error(`${basename(path)} 超过 ${String(MAX_PROJECT_FILE_BYTES / 1024 / 1024)} MiB`)
    return await handle.readFile()
  } finally { await handle.close() }
}

/**
 * Read a file of the project that the Bot may have made: only a regular file is read, so a pipe or a device in its place
 * cannot hold the host, and a file larger than 64 MiB is refused.
 * @param path - The file; a link is followed.
 * @returns Its text, or `undefined` when it is not there.
 * @throws When it is not a regular file, is too large or cannot be read.
 */
export async function readProjectFile(path: string): Promise<string | undefined> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK).catch(missingAsUndefined)
  if (handle === undefined) return undefined
  try {
    const info = await handle.stat()
    if (!info.isFile()) throw new Error(`${basename(path)} 不是普通文件`)
    if (info.size > MAX_PROJECT_FILE_BYTES) throw new Error(`${basename(path)} 太大了`)
    return (await handle.readFile('utf8')).replace(/^\uFEFF/u, '')
  } finally { await handle.close() }
}
