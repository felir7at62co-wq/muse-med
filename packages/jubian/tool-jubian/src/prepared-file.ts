/** Project-bound reads of fingerprint-named prepared edits and deletion plans. */
import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { JubianError } from '@deepseek-ai/dsh-jubian'

type PreparedOperation = 'storyboard-edit' | 'storyboard-delete' | 'storyboard-audio' | 'audio-asset-delete' | 'model-settings'

/**
 * Decode a local card input without leaking its path, contents or parser excerpt.
 * @param path - Caller-resolved body file or verified canonical preview.
 * @param source - Prepared operation, single body field or zero-based batch item index.
 * @returns The untrusted value for the owning method's semantic checks.
 */
export async function readCardJson(path: string, source: PreparedOperation | 'body_path' | number): Promise<unknown> {
  const body = source === 'body_path' || typeof source === 'number'
  const code = body ? 'INVALID_ARGUMENT' : 'CONTRACT_CHANGED'
  const label = body ? 'Cannot read storyboard body' : 'Cannot read canonical prepared preview'
  const field = typeof source === 'number' ? `storyboards[${source}].body_path` : body ? source : source + '.prepared.json'
  let bytes: Buffer
  try { bytes = await readFile(path) }
  catch { throw new JubianError(code, `${label}: local ${field}; no write sent`) }
  let text: string | null = null
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    return JSON.parse(text)
  } catch {
    const offset = bytes.indexOf(0)
    const reason = offset >= 0 ? `NUL; byte_offset=${offset}` : text === null ? 'not strict UTF-8' : 'invalid JSON'
    const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
    throw new JubianError(code, `${label}: local ${field}; ${reason}; bytes=${bytes.length}; sha256_prefix=${digest}; no write sent`)
  }
}

/**
 * Read JSON only from the named operation's canonical preview in the bound project.
 * @param root - Resolved project directory whose provider binding was verified.
 * @param key - Lowercase SHA-256 preview fingerprint supplied as the idempotency key.
 * @param source - Caller-supplied preview location.
 * @param operation - Operation owning the prepared filename.
 * @returns Parsed JSON for the operation's fingerprint and field validation.
 * @throws {JubianError} `CONTRACT_CHANGED` for a mismatched path/key, linked source or unreadable JSON.
 */
export async function readPreparedJson(root: string, key: string, source: string,
  operation: PreparedOperation): Promise<unknown> {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new JubianError('CONTRACT_CHANGED', 'Prepared preview path/key mismatch')
  const directory = join(root, 'video_tasks')
  const path = join(directory, `${key}.${operation}.prepared.json`)
  if (resolve(source) !== path) throw new JubianError('CONTRACT_CHANGED', 'Prepared preview path/key mismatch')
  try {
    for (const directoryPath of [root, directory]) {
      const entry = await lstat(directoryPath)
      if (entry.isSymbolicLink() || !entry.isDirectory()) throw new JubianError('CONTRACT_CHANGED', 'Prepared preview directory must be a real directory')
    }
    const entry = await lstat(path)
    if (entry.isSymbolicLink() || !entry.isFile()) throw new JubianError('CONTRACT_CHANGED', 'Prepared preview must be a regular file')
    return await readCardJson(path, operation)
  } catch (error) {
    if (error instanceof JubianError) throw error
    throw new JubianError('CONTRACT_CHANGED', `Cannot read canonical prepared preview: local ${operation}.prepared.json; no write sent`)
  }
}
