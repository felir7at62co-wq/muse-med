/**
 * Writing the files of the edit card without following links.
 *
 * The files the card keeps for an episode lie in the project folder, where the Bot's own tools can also write. A link put in
 * place of one of them (or of a folder above it) would send what the host writes to another place, so every write checks that
 * no part of the path below the project is a link, writes to a new file with a name nobody can guess, and puts it in place with
 * a rename, which replaces a link itself and never writes through it. A link made between the check and the write is not
 * caught; that needs the folder to be opened by handle, which Node cannot do.
 *
 * @module
 */
import { randomBytes } from 'node:crypto'
import { lstat, mkdir, rename, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'

const isMissing = (error: unknown): boolean => typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'

/**
 * Refuse a path with a link in it.
 * @param root - The project folder; what is above it is not checked.
 * @param path - A path below the project.
 * @throws When the path is outside the project or a part of it that exists is a link or is a file where a folder is needed.
 */
export async function refuseLinks(root: string, path: string): Promise<void> {
  const inside = relative(root, path)
  if (inside.startsWith('..') || isAbsolute(inside)) throw new Error(`${path} is outside the project`)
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
 * A short mark of a file's content, to see later that it changed: its size and its time.
 * @param path - The file.
 * @returns `size:time`, or `undefined` when the file is not there.
 */
export async function fingerprintOf(path: string): Promise<string | undefined> {
  const info = await stat(path).catch((error: unknown) => { if (isMissing(error)) return undefined; throw error })
  return info === undefined ? undefined : `${String(info.size)}:${String(Math.round(info.mtimeMs))}`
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
  await refuseLinks(root, dirname(path))
  await rename(staging, path)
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
  await writeFile(staging, data, { flag: 'wx' })
  await putInPlace(root, staging, path)
}
