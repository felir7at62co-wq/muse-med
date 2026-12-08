/** Prepared review frame images answer `next` without decoding, and are deleted once a review holds every one of them. */
import { mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import * as Fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as Media from '../src/media.ts'
import { Config } from '../src/index.ts'
import { VideoPrep } from '../src/prep.ts'
import { PrepFrameStore, type PrepFrameInput } from '../src/prep-frame-store.ts'
import { framesProcessingVersion, PREP_FORMAT_VERSION, PrepKey } from '../src/prep-key.ts'
import { PrepStore } from '../src/prep-store.ts'
import { cleanupPrepFixtures, clip, encodeClip, policy, setup, type PrepFixture } from './prep-fixture.ts'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, platform: vi.fn(actual.platform) }
})
vi.mock('node:fs/promises', async importOriginal => ({ ...await importOriginal<typeof Fs>() }))

const roots: string[] = []
afterEach(async () => {
  await cleanupPrepFixtures()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

// The free-space floor is off so a busy test host's disk cannot skip frame decoding.
const REVIEW = { requireCompleteReview: true, prepPoolSize: 1, prepMinFreeBytes: 0 } as const

/** Count frame image decodes while running every media command for real. */
function decodeCounter() {
  const run = Media.runMedia
  let decodes = 0
  vi.spyOn(Media, 'runMedia').mockImplementation(async (...args) => {
    if (args[1].includes('image2pipe') && args[1].some(value => value.includes('showinfo'))) decodes += 1
    return await run(...args)
  })
  return { decodes: () => decodes }
}

interface Frame { id: string; decoded_time?: number; image?: { attachmentId: string } }

async function inspect(h: PrepFixture, args: Record<string, unknown>): Promise<{ frames: Frame[]; pending: number; total: number }> {
  const result = await h.call('video_inspect', args)
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  return JSON.parse(typeof result.value === 'string' ? result.value : JSON.stringify(result.value)) as
    { frames: Frame[]; pending: number; total: number }
}

/** The images and decoded times of one batch, which identify the decoded bytes through their content digests. */
const images = (frames: readonly Frame[]) => frames.map(frame => [frame.id, frame.image?.attachmentId, frame.decoded_time])

/** Number of frame image sets below the preprocessing directory. */
async function sets(directory: string): Promise<number> {
  let count = 0
  for (const key of await readdir(directory).catch(() => [] as string[])) {
    if ((await readdir(join(directory, key)).catch(() => [] as string[])).includes('frames')) count += 1
  }
  return count
}

/**
 * Hand the drama directory to `drama_prep` and wait until its background runs stored the frame images, so no `scan`
 * call races the run: a scan that already holds every image would delete the set it was delivered.
 */
async function prepared(h: PrepFixture, count = 1): Promise<void> {
  expect((await h.call('drama_prep', { directory: 'drama' })).isError).toBe(false)
  await vi.waitFor(async () => { expect(await sets(h.prepDirectory)).toBe(count) }, { timeout: 60_000, interval: 250 })
}

it.each(['red-blue', 'eleven-seconds', 'rational-time-base'] as const)(
  'prepared frame images of the %s fixture equal the live ones and decode nothing in the call', async (name) => {
    const h = await setup(REVIEW)
    await mkdir(join(h.root, 'drama'))
    const file = await clip(h, name, `drama/${name}.mp4`)
    await h.load({})
    // A scan returns its first batch of images in the same result.
    const live = await inspect(h, { method: 'scan', file_path: file })
    await h.load({ prepDirectory: h.prepDirectory })
    await prepared(h)
    const counter = decodeCounter()
    const cached = await inspect(h, { method: 'scan', file_path: file, fresh_scan: true })
    expect(counter.decodes(), 'no frame is decoded in the call').toBe(0)
    expect(images(cached.frames).length).toBeGreaterThan(0)
    expect(images(cached.frames)).toEqual(images(live.frames))
  }, 120_000,
)

it('deletes the prepared frame images once the review holds every one of them', async () => {
  const h = await setup({ ...REVIEW, reviewBatchFrames: 8 })
  await mkdir(join(h.root, 'drama'))
  const file = await encodeClip(h, ['-f', 'lavfi', '-i', 'color=c=red:size=32x32:rate=5:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'],
    'drama/one.mp4')
  await h.load({ prepDirectory: h.prepDirectory })
  await prepared(h)
  const counter = decodeCounter()
  const batch = await inspect(h, { method: 'scan', file_path: file })
  expect(batch.total).toBeLessThanOrEqual(8)
  expect(batch.frames).toHaveLength(batch.total)
  expect(counter.decodes()).toBe(0)
  expect(await sets(h.prepDirectory), 'every frame was delivered, so the copies are gone').toBe(0)
  // The review's own saved images answer the same batch again without the store.
  expect(images((await inspect(h, { method: 'next', file_path: file })).frames)).toEqual(images(batch.frames))
  expect(counter.decodes()).toBe(0)
}, 120_000)

it('stores no frame images when prepFrameMaxBytes is zero, and decodes them in the call', async () => {
  const h = await setup(REVIEW)
  const file = await clip(h, 'red-blue')
  await h.load({ prepDirectory: h.prepDirectory, prepFrameMaxBytes: 0 })
  const counter = decodeCounter()
  expect((await inspect(h, { method: 'scan', file_path: file })).frames.length).toBeGreaterThan(0)
  expect(counter.decodes()).toBeGreaterThan(0)
  expect(await sets(h.prepDirectory)).toBe(0)
}, 120_000)

it('initializes preprocessing without a reusable scan when scan storage is disabled', async () => {
  const h = await setup()
  const prep = new VideoPrep(h.ctx, Config({}), h.prepDirectory, 'fixture')
  try {
    await prep.prepare()
    const key = PrepKey('a'.repeat(64))
    expect(await prep.cachedScan(key, 4)).toBeUndefined()
    expect(await prep.frameImages(key, [{ id: 'F00001', time: 0, exposed: false, reasons: [] }])).toEqual(new Map())
  } finally { await prep.dispose() }
})

it('keeps preprocessing available when the startup frame sweep fails', async () => {
  const h = await setup(REVIEW)
  const config = Config(REVIEW)
  const prep = new VideoPrep(h.ctx, config, h.prepDirectory, 'fixture', 'scan-fixture')
  const sweep = vi.spyOn(PrepFrameStore.prototype, 'sweep').mockRejectedValueOnce(new Error('fixture sweep unavailable'))
  const warn = vi.spyOn(h.ctx.logger, 'warn').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  try {
    await expect(prep.prepare()).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledWith('video preprocessing could not sweep frame images: fixture sweep unavailable')
    expect(await prep.hasRoom()).toBe(true)
    const sweepInterval = Math.max(60_000, config.prepFrameTtlHours * 3_600_000 / 24)
    await vi.advanceTimersByTimeAsync(sweepInterval)
    expect(sweep).toHaveBeenCalledTimes(2)
  } finally {
    await prep.dispose()
    vi.useRealTimers()
    sweep.mockRestore()
    warn.mockRestore()
  }
})

it('requires frame decode identity to match and reports damaged bytes through preprocessing', async () => {
  const h = await setup(REVIEW)
  const config = Config(REVIEW)
  const scanProcessing = 'scan-fixture'
  const prep = new VideoPrep(h.ctx, config, h.prepDirectory, 'fixture', scanProcessing)
  const warn = vi.spyOn(h.ctx.logger, 'warn').mockImplementation(() => {})
  try {
    await prep.prepare()
    const processing = framesProcessingVersion({
      scanProcessing, frameMaxDimension: config.frameMaxDimension,
      frameFormat: config.frameFormat, frameJpegQuality: config.frameJpegQuality,
    })
    const store = new PrepFrameStore(h.prepDirectory, processing, config.frameFormat, () => {},
      { maxBytes: config.prepFrameMaxBytes, ttlMs: 3_600_000, lockWaitMs: config.commandTimeoutMs })
    const key = PrepKey('a'.repeat(64))
    const frame = { id: 'F00001', time: 1, exposed: false, reasons: [], decode: { start_seconds: 0, frame_index: 12 } }
    expect(await store.write(key, [{ frame, bytes: Buffer.from('stored preview'), decodedTime: 1 }])).toBe(true)
    const mismatched = { ...frame, decode: { ...frame.decode, frame_index: 13 } }
    expect(await prep.frameImages(key, [mismatched])).toEqual(new Map())
    const available = await prep.frameImages(key, [frame])
    expect(available.get(frame.id)).toMatchObject({ decodedTime: 1, bytes: Buffer.from('stored preview') })
    const record = (await store.index(key))?.frames[0]
    if (!record) throw new Error('Fixture frame index missing')
    await writeFile(join(h.prepDirectory, key, 'frames', record.file), 'damaged preview')
    expect(await prep.frameImages(key, [frame])).toEqual(new Map())
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('did not match its record'))
  } finally {
    warn.mockRestore()
    await prep.dispose()
  }
})

it('uses the same content key for a decoder version with or without a trailing line break', async () => {
  const h = await setup()
  await writeFile(join(h.root, 'source.mp4'), 'fixture video bytes')
  const target = await h.ctx.fs.resolve('source.mp4')
  const info = await h.ctx.fs.stat(target)
  if (!info) throw new Error('Fixture source file missing')
  const config = Config({})
  const first = new VideoPrep(h.ctx, config, h.prepDirectory, 'fixture')
  const second = new VideoPrep(h.ctx, config, h.prepDirectory, 'fixture')
  const run = vi.spyOn(Media, 'runMedia')
    .mockResolvedValueOnce({ bytes: Buffer.from('fixture ffmpeg'), diagnostic: '' })
    .mockResolvedValueOnce({ bytes: Buffer.from('fixture ffmpeg\nsecond line'), diagnostic: '' })
  try {
    const signal = new AbortController().signal
    const firstKey = await first.keyOf(target, info, 2, policy(h.root), signal)
    expect(await second.keyOf(target, info, 2, policy(h.root), signal)).toBe(firstKey)
    expect(run).toHaveBeenCalledTimes(2)
  } finally {
    run.mockRestore()
    await Promise.all([first.dispose(), second.dispose()])
  }
})

it('keeps its scan when decoded frames cannot fit in the frame store', async () => {
  const h = await setup(REVIEW)
  await mkdir(join(h.root, 'drama'))
  const video = await clip(h, 'red-blue', 'drama/first.mp4')
  const warn = vi.spyOn(h.ctx.logger, 'warn').mockImplementation(() => {})
  const write = vi.spyOn(PrepFrameStore.prototype, 'write').mockResolvedValue(false)
  await h.load({ prepDirectory: h.prepDirectory })
  expect((await h.call('drama_prep', { directory: 'drama' })).isError).toBe(false)
  await vi.waitFor(() => {
    expect(write).toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('they do not fit prepFrameMaxBytes'))
  }, { timeout: 30_000 })
  expect(await sets(h.prepDirectory)).toBe(0)
  expect((await inspect(h, { method: 'scan', file_path: video })).frames.length).toBeGreaterThan(0)
}, 60_000)

async function frameStore(maxBytes: number, ttlMs = 3_600_000) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-prep-frames-'))
  roots.push(root)
  const warn = vi.fn<(message: string) => void>()
  const directory = join(root, 'prep')
  await mkdir(directory)
  return { directory, warn, store: new PrepFrameStore(directory, 'frames-v1', 'png', warn, { maxBytes, ttlMs, lockWaitMs: 5000 }) }
}

const input = (id: string, size: number): PrepFrameInput => ({ frame: { id, time: 0 }, bytes: new Uint8Array(size).fill(7),
  decodedTime: 0 })

it('gives the least recently read set way to a new one within the budget, and refuses a set larger than the budget', async () => {
  // Each set is one 1,000-byte image plus an index of a few hundred bytes, so two sets fit and a third does not.
  const { directory, warn, store } = await frameStore(3000)
  const [first, second, third] = [PrepKey('a'.repeat(64)), PrepKey('b'.repeat(64)), PrepKey('c'.repeat(64))]
  expect(await store.write(first, [input('F00001', 1000)])).toBe(true)
  expect(await store.write(second, [input('F00001', 1000)])).toBe(true)
  const old = new Date(Date.now() - 60_000)
  await utimes(join(directory, second, 'frames', 'index.json'), old, old)
  await utimes(join(directory, first, 'frames', 'index.json'), new Date(), new Date())
  expect(await store.write(third, [input('F00001', 1000)])).toBe(true)
  expect(await store.index(second)).toBeUndefined()
  expect((await store.index(first))?.frames).toHaveLength(1)
  expect(warn).toHaveBeenCalledWith(expect.stringContaining(`evicted the frame images of ${second}`))
  expect(await store.write(second, [input('F00001', 3001)])).toBe(false)
  const record = (await store.index(third))?.frames[0]
  expect(record === undefined ? undefined : await store.image(third, record)).toEqual(Buffer.from(new Uint8Array(1000).fill(7)))
})

it('sweeps a set nobody read within the time limit and a staging directory a stopped process left behind', async () => {
  const { directory, store } = await frameStore(10_000, 60_000)
  const [kept, stale] = [PrepKey('a'.repeat(64)), PrepKey('b'.repeat(64))]
  await store.write(kept, [input('F00001', 10)])
  await store.write(stale, [input('F00001', 10)])
  const old = new Date(Date.now() - 120_000)
  await utimes(join(directory, stale, 'frames', 'index.json'), old, old)
  const leftover = join(directory, kept, '.frames-left-over')
  await mkdir(leftover)
  await writeFile(join(leftover, 'F00001.png'), 'x')
  await utimes(leftover, old, old)
  expect(await store.sweep()).toBe(2)
  expect(await store.index(stale)).toBeUndefined()
  expect(await store.index(kept)).toBeDefined()
  expect(await readdir(join(directory, kept))).toEqual(['frames'])
})

it('reads a frame whose file no longer matches its record as absent', async () => {
  const { directory, warn, store } = await frameStore(10_000)
  const key = PrepKey('a'.repeat(64))
  await store.write(key, [input('F00001', 10)])
  const record = (await store.index(key))?.frames[0]
  await writeFile(join(directory, key, 'frames', 'F00001.png'), 'changed!!!')
  expect(record === undefined ? 'missing' : await store.image(key, record)).toBeUndefined()
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('did not match its record'))
})

it('leaves an unreadable, mismatched or obsolete frame index unused', async () => {
  const { directory, warn, store } = await frameStore(10_000)
  const key = PrepKey('a'.repeat(64))
  await store.write(key, [input('F00001', 10)])
  const path = join(directory, key, 'frames', 'index.json')
  const valid = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
  for (const text of ['{"format":', JSON.stringify({ ...valid, key: PrepKey('b'.repeat(64)) }),
    JSON.stringify({ ...valid, processing: 'frames-v0' })]) {
    await writeFile(path, text)
    await expect(store.index(key)).resolves.toBeUndefined()
  }
  expect(warn).toHaveBeenCalledTimes(3)
})

it('keeps a parsed index if its set is removed while refreshing the read time', async () => {
  const { store } = await frameStore(10_000)
  const key = PrepKey('a'.repeat(64))
  await store.write(key, [input('F00001', 10)])
  const touch = vi.spyOn(Fs, 'utimes')
  try {
    touch.mockRejectedValueOnce(Object.assign(new Error('fixture removed'), { code: 'ENOENT' }))
    await expect(store.index(key)).resolves.toMatchObject({ key })
    touch.mockRejectedValueOnce(Object.assign(new Error('fixture denied'), { code: 'EACCES' }))
    await expect(store.index(key)).rejects.toMatchObject({ code: 'EACCES' })
  } finally { touch.mockRestore() }
})

it('reports unreadable paths separately from a removed frame', async () => {
  const { directory, store } = await frameStore(10_000)
  const key = PrepKey('a'.repeat(64))
  await store.write(key, [input('F00001', 10)])
  const record = (await store.index(key))?.frames[0]
  if (record === undefined) throw new Error('Fixture frame missing')
  const frame = join(directory, key, 'frames', record.file)
  const index = join(directory, key, 'frames', 'index.json')
  await rm(frame)
  await expect(store.image(key, record)).resolves.toBeUndefined()
  await mkdir(frame)
  await expect(store.image(key, record)).rejects.toMatchObject({ code: 'EISDIR' })
  await rm(index)
  await mkdir(index)
  await expect(store.index(key)).rejects.toMatchObject({ code: 'EISDIR' })
})

it('treats the index bytes as part of the writing budget', async () => {
  const { directory, store } = await frameStore(10)
  const key = PrepKey('a'.repeat(64))
  expect(await store.write(key, [input('F00001', 10)])).toBe(false)
  expect(await readdir(join(directory, key))).toEqual([])
})

it('sweeps an old set whose index had already been removed', async () => {
  const { directory, store, warn } = await frameStore(10_000, 60_000)
  const key = PrepKey('a'.repeat(64))
  const set = join(directory, key, 'frames')
  await store.write(key, [input('F00001', 10)])
  await rm(join(set, 'index.json'))
  const old = new Date(Date.now() - 120_000)
  await utimes(set, old, old)
  expect(await store.sweep()).toBe(1)
  expect(await readdir(join(directory, key))).toEqual([])
  expect(await store.sweep()).toBe(0)
  expect(warn).toHaveBeenCalledTimes(1)
})

it('skips a set removed during enumeration and reports other metadata or listing failures', async () => {
  const { directory, store } = await frameStore(10_000)
  const key = PrepKey('a'.repeat(64))
  const set = join(directory, key, 'frames')
  await store.write(key, [input('F00001', 10)])
  const stat = Fs.stat
  const missing = Object.assign(new Error('fixture set removed'), { code: 'ENOENT' })
  const denied = Object.assign(new Error('fixture access denied'), { code: 'EACCES' })
  const metadata = vi.spyOn(Fs, 'stat').mockImplementation(async (path, options) => {
    if (path === set || path === join(set, 'index.json')) throw missing
    return await stat(path, options)
  })
  const listing = vi.spyOn(Fs, 'readdir')
  try {
    await expect(store.sweep()).resolves.toBe(0)
    metadata.mockRejectedValueOnce(denied)
    await expect(store.sweep()).rejects.toBe(denied)
    listing.mockRejectedValueOnce(denied)
    await expect(store.sweep()).rejects.toBe(denied)
  } finally { metadata.mockRestore(); listing.mockRestore() }
})

it('counts no bytes for a frame removed after listing and propagates other size errors', async () => {
  const { directory, store } = await frameStore(10_000)
  const key = PrepKey('a'.repeat(64))
  await store.write(key, [input('F00001', 10)])
  const frame = join(directory, key, 'frames', 'F00001.png')
  const stat = Fs.stat
  const error = Object.assign(new Error('fixture measuring fault'), { code: 'ENOENT' })
  const metadata = vi.spyOn(Fs, 'stat').mockImplementation(async (path, options) => {
    if (path === frame) throw error
    return await stat(path, options)
  })
  try {
    await expect(store.sweep()).resolves.toBe(0)
    error.code = 'EACCES'
    await expect(store.sweep()).rejects.toBe(error)
  } finally { metadata.mockRestore() }
})

it('does not count frame images toward the text budget', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-prep-frames-'))
  roots.push(root)
  const directory = join(root, 'prep'), key = PrepKey('a'.repeat(64))
  const frames = new PrepFrameStore(directory, 'frames-v1', 'png', () => undefined, { maxBytes: 1_000_000, ttlMs: 60_000, lockWaitMs: 5000 })
  await mkdir(directory)
  await frames.write(key, [input('F00001', 100_000)])
  const text = new PrepStore(directory, 'v1', () => undefined, { maxBytes: 10_000, lockWaitMs: 5000 })
  expect(await text.write({ format: PREP_FORMAT_VERSION, key, processing: 'v1', size: 1, duration_seconds: 1,
    language_requested: 'auto', samples: {}, recognitions: {} })).toEqual({ stored: true })
})
