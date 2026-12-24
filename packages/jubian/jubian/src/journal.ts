/** Strict NDJSON reads and verified publication of one Jubian journal under the ledger writer lock. */
import { isUtf8 } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import { basename, join } from 'node:path'
import { JubianError } from './error.ts'

type Row = Record<string, unknown>
type Phase = 'begin' | 'settle' | 'pre_dispatch_abort' | 'resume'
type Source = { file?: string; retained: boolean; stage: Phase | 'read' }

function digest(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex').slice(0, 16)
}

function failure(source: Source, reason: string, bytes?: Buffer): JubianError {
  const name = source.file ? basename(source.file) : ''
  const file = !name || /^\d{4}-\d{2}-\d{2}\.ndjson$/u.test(name) ? name : 'file-' + digest(name)
  const details = [
    `source=${source.retained ? 'video-reservations' : 'daily'}${file ? '/' + file : ''}`,
    'stage=' + source.stage, 'type=NDJSON', reason,
  ]
  if (bytes) details.push(`bytes=${bytes.length}`, 'sha256_prefix=' + digest(bytes))
  return new JubianError('JUBIAN_LEDGER_INTEGRITY', details.join('; ')
    + (source.stage === 'settle' ? '。回执写入未确认，请求可能已生效。' : '。不能据此认定没有旧单。')
    + '暂停付费提交和写卡，保留原文件与原键。先只读核对平台记录，仅从核实完整的备份恢复后再查 unresolved；勿删账或换键重发。')
}

function ioFailure(source: Source, operation: string, error: unknown): JubianError {
  const code = (error as NodeJS.ErrnoException).code
  return failure(source, operation + (code && /^E[A-Z0-9]+$/u.test(code) ? ':' + code : ''))
}

function hasIdentity(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isRow(value: unknown): value is Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Row
  if (!hasIdentity(row.idempotency_key)) return false
  switch (row.phase) {
    case 'begin':
      return hasIdentity(row.record_id) && hasIdentity(row.method) && hasIdentity(row.at) && hasIdentity(row.request_sha256)
    case 'settle':
      return row.outcome === 'accepted' || row.outcome === 'unknown'
    case 'pre_dispatch_abort': case 'resume': case 'metadata':
      return true
    default:
      return false
  }
}

function parse(source: Source, bytes: Buffer): Row[] {
  const rows: Row[] = []
  let start = 0
  let line = 0
  while (start < bytes.length) {
    line++
    const newline = bytes.indexOf(10, start)
    const raw = bytes.subarray(start, newline < 0 ? bytes.length : newline)
    const reject = (reason: string, offset?: number) => failure(source,
      `${reason}; line=${line}; line_start_byte=${start}` + (offset === undefined ? '' : `; byte_offset=${start + offset}`), bytes)
    const nul = raw.indexOf(0)
    if (nul >= 0) throw reject('NUL', nul)
    if (!isUtf8(raw)) throw reject('INVALID_UTF8')
    const text = raw.toString('utf8')
    if (text.trim()) {
      let row: unknown
      try { row = JSON.parse(text) }
      catch { throw reject('INVALID_JSON') }
      if (!isRow(row)) throw reject('INVALID_RECORD')
      row.retained_video_reservation = source.retained
      rows.push(row)
    }
    start += raw.length + 1
  }
  if (!rows.length) throw failure(source, 'EMPTY_JOURNAL', bytes)
  return rows
}

/**
 * Enumerate daily journals. Only an absent directory means there are no files to read.
 * @param directory - Resolved daily or video reservation directory.
 * @param retained - Whether the directory holds independent video reservations.
 * @returns Journal paths in chronological order.
 */
export async function listJournals(directory: string, retained: boolean): Promise<string[]> {
  let names: string[]
  try { names = await fs.readdir(directory) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw ioFailure({ retained, stage: 'read' }, 'LIST_FAILED', error)
  }
  return names.filter(name => name.endsWith('.ndjson')).sort().map(name => join(directory, name))
}

/**
 * Read a journal already discovered by directory enumeration. A lost file is not an empty history.
 * @param file - Enumerated NDJSON path.
 * @param retained - Whether this file belongs to the independent video reservations.
 * @returns Validated lines in their original order.
 */
export async function readJournal(file: string, retained: boolean): Promise<Row[]> {
  const source: Source = { file, retained, stage: 'read' }
  let bytes: Buffer
  try { bytes = await fs.readFile(file) }
  catch (error) { throw ioFailure(source, 'READ_FAILED', error) }
  return parse(source, bytes)
}

/**
 * Publish a byte-preserving append while the caller holds the root writer lock.
 * @param file - Daily NDJSON path.
 * @param retained - Whether this file belongs to the independent video reservations.
 * @param stage - Ledger transition being committed.
 * @param rows - Complete records, validated together before publication.
 * @throws A ledger failure before dispatch or an uncertain settlement. Never resend to resolve either.
 */
export async function appendJournal(file: string, retained: boolean, stage: Phase, rows: readonly Row[]): Promise<void> {
  const source = { file, retained, stage }
  if (!rows.length || rows.some(row => row.phase !== stage || !isRow(row))) throw failure(source, 'INVALID_NEW_RECORD')
  const lines = rows.map(row => JSON.stringify(row)).join('\n') + '\n'
  let prior: Buffer | undefined
  try { prior = await fs.readFile(file) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw ioFailure(source, 'READ_FAILED', error)
  }
  const suffix = Buffer.from(prior && prior.at(-1) !== 10 ? '\n' + lines : lines)
  if (prior) parse(source, prior)
  const next = prior ? Buffer.concat([prior, suffix]) : suffix
  const temporary = `${file}.${randomUUID()}.tmp`
  let handle: fs.FileHandle
  try { handle = await fs.open(temporary, 'wx', 0o600) }
  catch (error) { throw ioFailure(source, 'STAGE_FAILED', error) }
  try {
    try {
      await handle.writeFile(next)
      await handle.sync()
    } finally { await handle.close() }
    const staged = await fs.readFile(temporary)
    if (!staged.equals(next)) throw failure(source, 'STAGE_MISMATCH', staged)
    if (prior && !(await fs.readFile(file)).equals(prior)) throw failure(source, 'JOURNAL_CHANGED')
    await fs.rename(temporary, file)
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined)
    if (error instanceof JubianError) throw error
    throw ioFailure(source, 'COMMIT_FAILED', error)
  }
}
