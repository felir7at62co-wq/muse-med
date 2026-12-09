/** The preprocessing store keeps one atomically written entry per content key, reads anything else as absent, and never
 * deletes stored text to stay within its capacity. */
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import * as Fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { PREP_FORMAT_VERSION, PREP_SCAN_FORMAT_VERSION, PrepKey } from '../src/prep-key.ts'
import { PrepStore, type PrepEntry, type PrepScanEntry } from '../src/prep-store.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, readdir: vi.fn(actual.readdir), stat: vi.fn(actual.stat) }
})

const roots: string[] = []
afterEach(async () => {
  vi.mocked(Fs.readdir).mockReset()
  vi.mocked(Fs.stat).mockReset()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function store(maxBytes = 0) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-prep-store-'))
  roots.push(root)
  const warn = vi.fn<(message: string) => void>()
  const directory = join(root, 'prep')
  return { root, directory, warn, store: new PrepStore(directory, 'v1', warn, { maxBytes, lockWaitMs: 5000 }) }
}

const key = PrepKey('a'.repeat(64))
const entry: PrepEntry = { format: PREP_FORMAT_VERSION, key, processing: 'v1', size: 2048, duration_seconds: 2,
  language_requested: 'auto', language_used: 'zh-Hans-CN', samples: { 0: 0, 500000: 5120 },
  recognitions: { 0: { timestamp_seconds: 0, image_width: 64, image_height: 48, lines: [] },
    5120: { timestamp_seconds: 0.5, image_width: 64, image_height: 48, lines: [{ text: '字幕',
      bounding_box: { x: 1, y: 2, width: 3, height: 4 }, words: [] }] } } }

/** An entry whose recognized lines dominate its size. */
function heavy(name: string, frames: number): PrepEntry {
  const samples: PrepEntry['samples'] = {}, recognitions: PrepEntry['recognitions'] = {}
  for (let index = 0; index < frames; index += 1) {
    samples[String(index * 500_000)] = index
    recognitions[String(index)] = { timestamp_seconds: index / 2, image_width: 64, image_height: 48,
      lines: [{ text: `字幕${index}`.padEnd(200, '字'), bounding_box: { x: 1, y: 2, width: 3, height: 4 }, words: [] }] }
  }
  return { ...entry, key: PrepKey(name.repeat(64)), samples, recognitions }
}

/** Serialized size of one entry as the store writes it. */
const bytes = (value: PrepEntry): number => Buffer.byteLength(JSON.stringify(value) + '\n')

/** Total bytes of every stored file below one directory, as the store measures them. */
async function directorySize(path: string): Promise<number> {
  let total = 0
  for (const item of await readdir(path, { recursive: true, withFileTypes: true })) {
    if (item.isFile() && item.name !== 'capacity.lock') total += (await stat(join(item.parentPath, item.name))).size
  }
  return total
}

it('replaces one key\'s entry as a whole and reads it back', async () => {
  const h = await store()
  await expect(h.store.read(key)).resolves.toBeUndefined()
  await h.store.write(entry)
  await expect(h.store.write({ ...entry, language_used: 'en-US' })).resolves.toEqual({ stored: true })
  await expect(h.store.read(key)).resolves.toEqual({ ...entry, language_used: 'en-US' })
  expect(await readFile(join(h.directory, key, 'ocr.json'), 'utf8')).toMatch(/\n$/u)
  if (process.platform !== 'win32') {
    expect((await stat(join(h.directory, key, 'ocr.json'))).mode & 0o777).toBe(0o600)
    expect((await stat(join(h.directory, key))).mode & 0o777).toBe(0o700)
  }
  expect(h.warn).not.toHaveBeenCalled()
})

it('reads a truncated, foreign or other-version entry as absent and names it in the operator log', async () => {
  const h = await store()
  const path = join(h.directory, key, 'ocr.json')
  await mkdir(join(h.directory, key), { recursive: true })
  for (const text of ['{"format":1,', JSON.stringify({ ...entry, processing: 'v2' }), JSON.stringify({ ...entry, key: 'b'.repeat(64) }),
    JSON.stringify({ ...entry, format: PREP_FORMAT_VERSION + 1 })]) {
    await writeFile(path, text)
    await expect(h.store.read(key)).resolves.toBeUndefined()
  }
  expect(h.warn).toHaveBeenCalledTimes(4)
  expect(h.warn).toHaveBeenCalledWith(`video preprocessing entry ${key} was ignored: it is unreadable or belongs to another processing version`)
})

it('reports a read failure other than a missing entry', async () => {
  const h = await store()
  await mkdir(join(h.directory, key, 'ocr.json'), { recursive: true })
  await expect(h.store.read(key)).rejects.toMatchObject({ code: 'EISDIR' })
})

it('creates its directory and proves that it accepts a file, leaving nothing behind', async () => {
  const h = await store()
  await h.store.prepare()
  expect(await readdir(h.directory)).toEqual([])
  await writeFile(join(h.root, 'file'), 'not a directory')
  const blocked = new PrepStore(join(h.root, 'file', 'prep'), 'v1', h.warn, { maxBytes: 0, lockWaitMs: 5000 })
  const refused = await blocked.prepare().then(() => undefined, (error: unknown) => error)
  expect(refused).toBeInstanceOf(Error)
  expect(['ENOTDIR', 'EEXIST']).toContain((refused as NodeJS.ErrnoException).code)
})

it('keeps every stored entry and refuses a write that would pass the capacity, even transiently', async () => {
  const first = heavy('1', 10), second = heavy('2', 10)
  // Room for both entries once, but not for a grown second entry beside its predecessor during the atomic replace.
  const capacity = bytes(first) + bytes(second) + bytes(heavy('2', 3))
  const h = await store(capacity)
  await expect(h.store.write(first)).resolves.toEqual({ stored: true })
  await expect(h.store.write(second)).resolves.toEqual({ stored: true })
  await expect(h.store.hasRoom()).resolves.toBe(true)
  const grown = heavy('2', 20)
  const refused = await h.store.write(grown)
  expect(refused).toEqual({ stored: false, usedBytes: await directorySize(h.directory) })
  await expect(h.store.hasRoom()).resolves.toBe(false)
  // Nothing stored was given up: both earlier entries read back unchanged.
  await expect(h.store.read(first.key as PrepKey)).resolves.toEqual(first)
  await expect(h.store.read(second.key as PrepKey)).resolves.toEqual(second)
  expect(await directorySize(h.directory)).toBeLessThanOrEqual(capacity)
  await expect(h.store.write(heavy('3', 10))).resolves.toMatchObject({ stored: false })
  expect(await directorySize(h.directory)).toBeLessThanOrEqual(capacity)
})

it('counts files in nested directories, and has room again once an operator freed space after a refusal', async () => {
  const h = await store(4096)
  // Frame image sets have their own budget; any other nested file counts.
  await mkdir(join(h.directory, key, 'notes'), { recursive: true })
  await writeFile(join(h.directory, key, 'notes', 'note.txt'), Buffer.alloc(4096))
  await expect(h.store.write(entry)).resolves.toMatchObject({ stored: false, usedBytes: 4096 })
  expect(await readdir(join(h.directory, key))).toEqual(['notes'])
  await expect(h.store.hasRoom()).resolves.toBe(false)
  await rm(join(h.directory, key, 'notes'), { recursive: true })
  await expect(h.store.hasRoom()).resolves.toBe(true)
  await expect(h.store.write(entry)).resolves.toEqual({ stored: true })
})

it('never measures without a capacity', async () => {
  const h = await store(0)
  await expect(h.store.write(heavy('4', 50))).resolves.toEqual({ stored: true })
  await expect(h.store.hasRoom()).resolves.toBe(true)
  expect(await readdir(h.directory)).toEqual(['4'.repeat(64)])
})

it('has room again when an operator removed the whole directory after a refusal', async () => {
  const h = await store(10)
  await expect(h.store.write(heavy('5', 1))).resolves.toEqual({ stored: false, usedBytes: 0 })
  await mkdir(join(h.directory, 'external'), { recursive: true })
  await writeFile(join(h.directory, 'external', 'blob'), Buffer.alloc(64))
  await expect(h.store.write(heavy('5', 1))).resolves.toEqual({ stored: false, usedBytes: 64 })
  await expect(h.store.hasRoom()).resolves.toBe(false)
  await rm(h.directory, { recursive: true })
  await expect(h.store.hasRoom()).resolves.toBe(true)
})

it('counts a file that a concurrent write removed after the listing as empty, and reports other measuring faults', async () => {
  const h = await store(1_000_000)
  await h.store.write(entry)
  vi.mocked(Fs.stat).mockRejectedValueOnce(Object.assign(new Error('renamed away'), { code: 'ENOENT' }))
  await expect(h.store.write(entry)).resolves.toEqual({ stored: true })
  vi.mocked(Fs.stat).mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }))
  await expect(h.store.write(entry)).rejects.toMatchObject({ code: 'EACCES' })
  if (process.platform === 'win32' || process.getuid?.() === 0) return
  await chmod(join(h.directory, key), 0o000)
  try {
    await expect(h.store.write(entry)).rejects.toMatchObject({ code: 'EACCES' })
  } finally { await chmod(join(h.directory, key), 0o700) }
})

it('reports a directory scan failure instead of assuming space is available', async () => {
  const h = await store(10)
  await expect(h.store.write(entry)).resolves.toMatchObject({ stored: false })
  vi.mocked(Fs.readdir).mockRejectedValueOnce(Object.assign(new Error('fixture listing denied'), { code: 'EACCES' }))
  await expect(h.store.hasRoom()).rejects.toMatchObject({ code: 'EACCES' })
  await expect(h.store.hasRoom()).resolves.toBe(false)
})

it('creates the store directory before reporting the free space on its disk', async () => {
  const h = await store()
  expect(await h.store.freeBytes()).toBeGreaterThan(0)
  expect((await stat(h.directory)).isDirectory()).toBe(true)
})

const scanEntry: PrepScanEntry = { format: PREP_SCAN_FORMAT_VERSION, key, processing: 'scan-v1', duration_seconds: 2,
  frames: [{ id: 'F00001', time: 0, reasons: ['opening'] }, { id: 'F00002', time: 1, reasons: ['cut'],
    decode: { start_seconds: 0, frame_index: 10 } }] }

it('keeps a scan beside the OCR entry and reads a scan of another scan version as absent', async () => {
  const { directory, warn, store: prep } = await store()
  await prep.prepare()
  expect(await prep.write(entry)).toEqual({ stored: true })
  expect(await prep.writeScan(scanEntry)).toEqual({ stored: true })
  expect((await readdir(join(directory, key))).sort()).toEqual(['ocr.json', 'scan.json'])
  expect(await prep.readScan(key, 'scan-v1')).toEqual(scanEntry)
  expect(await prep.read(key)).toEqual(entry)
  expect(await prep.readScan(key, 'scan-v2')).toBeUndefined()
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('another scan processing version'))
  expect(await prep.readScan(PrepKey('b'.repeat(64)), 'scan-v1')).toBeUndefined()
})

it('does not store a scan that would pass the capacity and keeps the stored one', async () => {
  const { store: prep } = await store(1)
  await prep.prepare()
  expect(await prep.writeScan(scanEntry)).toMatchObject({ stored: false })
  expect(await prep.readScan(key, 'scan-v1')).toBeUndefined()
  expect(await prep.hasRoom()).toBe(false)
})
