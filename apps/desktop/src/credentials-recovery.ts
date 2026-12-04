/** Desktop recovery of the local credentials file after a YAML syntax failure. */

import { createHash } from 'node:crypto'
import { lstat, mkdtemp, open, realpath, rename, rmdir } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { parseDocument } from 'yaml'

const CREDENTIALS_FILENAME = '.credentials.yaml'

/** A verified syntax problem and the operation that backs up that exact file. */
export interface DesktopCredentialsRecovery {
  readonly path: string
  readonly position: { readonly line: number; readonly column: number } | undefined
  /** @returns The path of the private backup after the file is moved. */
  backUp(): Promise<string>
}

function sameRevision(a: BigIntStats, b: BigIntStats): boolean {
  return b.isFile() && a.dev === b.dev && a.ino === b.ino
    && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs
}

async function readRegularFile(path: string): Promise<{ bytes: Buffer; revision: BigIntStats } | undefined> {
  const revision = await lstat(path, { bigint: true })
  if (!revision.isFile()) return undefined
  const file = await open(path, 'r')
  try {
    if (!sameRevision(revision, await file.stat({ bigint: true }))) return undefined
    const bytes = await file.readFile()
    if (!sameRevision(revision, await lstat(path, { bigint: true }))) return undefined
    return { bytes, revision }
  } finally {
    await file.close()
  }
}

/**
 * Check the app-owned credentials path independently of the Host's diagnostic text. Only a YAML
 * syntax error enables recovery. Files at a different path, schema errors, and read failures stay
 * under normal Host validation.
 * @param home - The Desktop product's configured Harness home.
 * @param startupMessage - The failed Host's startup error, including plugin errors.
 * @returns A recovery action for the current revision of the malformed file, if confirmed.
 */
export async function inspectDesktopCredentialsRecovery(
  home: string, startupMessage: string,
): Promise<DesktopCredentialsRecovery | undefined> {
  const reportedPath = resolve(home, CREDENTIALS_FILENAME)
  const prefix = 'Error: credentials-local: invalid document at ' + reportedPath + ': '
  const reported = startupMessage.split(/\r?\n/u).find(line => line.trimStart().startsWith(prefix))?.trimStart()
  if (reported === undefined) return undefined
  const path = join(await realpath(home), CREDENTIALS_FILENAME)
  const damaged = await readRegularFile(path)
  if (damaged === undefined) return undefined
  // Use the local credentials provider's YAML syntax options. Its schema remains the Host's responsibility.
  const syntaxError = parseDocument(damaged.bytes.toString('utf8'), { prettyErrors: true, uniqueKeys: true }).errors[0]
  if (syntaxError === undefined) return undefined
  const position = syntaxError.linePos?.[0]
  const diagnostic = prefix + syntaxError.code + (position === undefined ? '' : ` at line ${position.line}, column ${position.col}`)
  if (reported !== diagnostic && !reported.startsWith(diagnostic + '; ')) return undefined
  const revision = damaged.revision
  const digest = createHash('sha256').update(damaged.bytes).digest('hex')
  return {
    path,
    position: position === undefined ? undefined : { line: position.line, column: position.col },
    backUp: async () => withFileLock(path, async () => {
      const current = await readRegularFile(path)
      if (current === undefined || !sameRevision(revision, current.revision)
        || createHash('sha256').update(current.bytes).digest('hex') !== digest) {
        throw new Error('The credentials file changed after Muse checked it.')
      }
      // A fresh private directory gives each recovery an unused path on the same volume.
      const backupDirectory = await mkdtemp(join(dirname(path), '.credentials-backup-'))
      const backup = join(backupDirectory, basename(path))
      try {
        if (!sameRevision(current.revision, await lstat(path, { bigint: true }))) {
          throw new Error('The credentials file changed after Muse checked it.')
        }
        await rename(path, backup)
      } catch (error) {
        await rmdir(backupDirectory).catch((_error: unknown) => { /* Preserve any contents another operation created. */ })
        throw error
      }
      return backup
    }),
  }
}
