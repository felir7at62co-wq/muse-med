/** Prepared review frame images answer `next` without decoding, and are deleted once a review holds every one of them. */
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Config } from '../src/index.ts'
import * as Media from '../src/media.ts'
import { VideoPrep } from '../src/prep.ts'
import { PrepFrameStore, type PrepFrameInput } from '../src/prep-frame-store.ts'
import { framesProcessingVersion, PREP_FORMAT_VERSION, PrepKey } from '../src/prep-key.ts'
import { PrepStore } from '../src/prep-store.ts'
import { cleanupPrepFixtures, clip, encodeClip, policy, setup, type PrepFixture } from './prep-fixture.ts'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, platform: vi.fn(actual.platform) }
})
vi.mock('node:fs/promises', { spy: true })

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

it('clears a failed frame sweep on the next scheduled pass and stops sweeping on disposal', async () => {
  const h = await setup()
  const prep = new VideoPrep(h.ctx, Config({ prepFrameTtlHours: 1, prepFrameMaxBytes: 10_000 }), h.prepDirectory, 'ocr', 'scan')
  const sweep = vi.spyOn(PrepFrameStore.prototype, 'sweep')
    .mockRejectedValueOnce(new Error('Fixture sweep interrupted')).mockResolvedValue(0)
  const warn = vi.spyOn(h.ctx.logger, 'warn').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  try {
    await prep.prepare()
    expect(warn).toHaveBeenCalledWith('video preprocessing could not sweep frame images: Fixture sweep interrupted')
    await vi.advanceTimersByTimeAsync(150_000)
    expect(sweep).toHaveBeenCalledTimes(2)
    await prep.dispose()
    await vi.advanceTimersByTimeAsync(150_000)
    expect(sweep).toHaveBeenCalledTimes(2)
  } finally {
    await prep.dispose()
    vi.useRealTimers()
  }
})

it('decodes on demand when prepared images do not fit the frame budget', async () => {
  const h = await setup(REVIEW)
  await mkdir(join(h.root, 'drama'))
  const file = await clip(h, 'red-blue', 'drama/source.mp4')
  const budgetReached = Promise.withResolvers<undefined>()
  const warn = vi.spyOn(h.ctx.logger, 'warn').mockImplementation((message) => {
    if (String(message).includes('they do not fit prepFrameMaxBytes')) budgetReached.resolve(undefined)
  })
  const counter = decodeCounter()
  try {
    await h.load({ prepDirectory: h.prepDirectory, prepFrameMaxBytes: 1 })
    const prepared = await h.call('drama_prep', { directory: 'drama' })
    expect(prepared.isError, JSON.stringify(prepared.content)).toBe(false)
    await budgetReached.promise
    expect(await sets(h.prepDirectory)).toBe(0)
    const before = counter.decodes()
    const preview = await inspect(h, { method: 'scan', file_path: file })
    expect(preview.frames.some(frame => frame.image !== undefined)).toBe(true)
    expect(counter.decodes()).toBeGreaterThan(before)
  } finally {
    warn.mockRestore()
  }
}, 60_000)

it('answers only cached images with matching scan positions and usable bytes', async () => {
  const h = await setup()
  const config = Config({ prepFrameMaxBytes: 10_000, frameFormat: 'png' })
  const prep = new VideoPrep(h.ctx, config, h.prepDirectory, 'ocr', 'scan')
  const version = framesProcessingVersion({ scanProcessing: 'scan', frameMaxDimension: config.frameMaxDimension,
    frameFormat: config.frameFormat, frameJpegQuality: config.frameJpegQuality })
  const store = new PrepFrameStore(h.prepDirectory, version, 'png', () => {}, { maxBytes: 10_000, ttlMs: 60_000, lockWaitMs: 5000 })
  const key = PrepKey('a'.repeat(64))
  const frame = { id: 'F00001', time: 0, reasons: ['opening' as const], exposed: false }
  const warn = vi.spyOn(h.ctx.logger, 'warn').mockImplementation(() => {})
  try {
    await store.write(key, [input(frame.id, 24)])
    const matching = await prep.frameImages(key, [frame, { ...frame, id: 'F00002' }])
    expect([...matching.keys()]).toEqual([frame.id])
    expect(await prep.frameImages(key, [{ ...frame, time: 1 }])).toEqual(new Map())
    await writeFile(join(h.prepDirectory, key, 'frames', frame.id + '.png'), Buffer.alloc(24))
    expect(await prep.frameImages(key, [frame])).toEqual(new Map())
    expect(warn).toHaveBeenCalledWith(`video preprocessing frame ${key}/${frame.id} did not match its record and was not used`)
  } finally {
    await prep.dispose()
  }
})

it('uses the complete decoder identity without a line break and supports OCR without a scan store', async () => {
  const h = await setup()
  const prep = new VideoPrep(h.ctx, Config({}), h.prepDirectory, 'ocr')
  const file = join(h.root, 'source.mp4')
  await writeFile(file, 'fixture media bytes')
  const target = await h.ctx.fs.resolve(file)
  const info = await h.ctx.fs.stat(target)
  if (info === undefined) throw new Error('Missing fixture media')
  vi.spyOn(h.ctx.subprocess, 'resolveExecutable').mockResolvedValue('fixture-ffmpeg')
  vi.spyOn(Media, 'runMedia').mockResolvedValue({ bytes: Buffer.from('ffmpeg version fixture'), diagnostic: '' })
  try {
    const key = await prep.key({ target, info, policy: policy(h.root),
      metadata: { duration_seconds: 1, width: 32, height: 32, video_codec: 'h264', has_audio: false } }, new AbortController().signal)
    expect(key).toMatch(/^[0-9a-f]{64}$/u)
    expect(await prep.cachedScan(key, 1)).toBeUndefined()
  } finally {
    await prep.dispose()
  }
})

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

it('ignores an invalid frame index, a mismatched key and old processing settings', async () => {
  const { directory, store, warn } = await frameStore(10_000)
  const key = PrepKey('a'.repeat(64))
  const frame = { ...input('F00001', 10), frame: { id: 'F00001', time: 1, decode: { start_seconds: 0.5, frame_index: 3 } } }
  await store.write(key, [frame])
  const path = join(directory, key, 'frames', 'index.json')
  const recorded = await store.index(key)
  expect(recorded?.frames[0]?.decode).toEqual({ start_seconds: 0.5, frame_index: 3 })
  for (const badIndex of ['{', JSON.stringify({ ...recorded, key: 'wrong-key' }),
    JSON.stringify({ ...recorded, processing: 'frames-v0' })]) {
    await writeFile(path, badIndex)
    await expect(store.index(key)).resolves.toBeUndefined()
  }
  expect(warn).toHaveBeenCalledTimes(3)
  await rm(path)
  await mkdir(path)
  await expect(store.index(key)).rejects.toMatchObject({ code: 'EISDIR' })
})

it('keeps a read index when its touch finds a deleted file and propagates other touch failures', async () => {
  const { store } = await frameStore(10_000)
  const key = PrepKey('a'.repeat(64))
  await store.write(key, [input('F00001', 10)])
  const touch = vi.mocked(fs.utimes)
  touch.mockRejectedValueOnce(Object.assign(new Error('Deleted during read'), { code: 'ENOENT' }))
  await expect(store.index(key)).resolves.toMatchObject({ key, frames: [{ id: 'F00001' }] })
  const failure = Object.assign(new Error('Cannot touch the index'), { code: 'EACCES' })
  touch.mockRejectedValueOnce(failure)
  await expect(store.index(key)).rejects.toBe(failure)
})

it('distinguishes changed and removed frame copies from an inaccessible frame path', async () => {
  const { directory, store } = await frameStore(10_000)
  const key = PrepKey('a'.repeat(64))
  await store.write(key, [input('F00001', 10)])
  const record = (await store.index(key))?.frames[0]
  if (record === undefined) throw new Error('Expected the stored frame')
  const path = join(directory, key, 'frames', record.file)
  await writeFile(path, 'short')
  await expect(store.image(key, record)).resolves.toBeUndefined()
  await rm(path)
  await expect(store.image(key, record)).resolves.toBeUndefined()
  await mkdir(path)
  await expect(store.image(key, record)).rejects.toMatchObject({ code: 'EISDIR' })
})

it('includes the index in the frame budget and removes the rejected staging directory', async () => {
  const { directory, store } = await frameStore(10)
  const key = PrepKey('a'.repeat(64))
  await expect(store.write(key, [input('F00001', 10)])).resolves.toBe(false)
  expect(await readdir(join(directory, key))).toEqual([])
})

it('sweeps orphan frames using the directory time and tolerates concurrent cache cleanup', async () => {
  const { directory, store } = await frameStore(10_000, 60_000)
  const [orphan, removed, surviving] = [PrepKey('a'.repeat(64)), PrepKey('b'.repeat(64)), PrepKey('c'.repeat(64))]
  await writeFile(join(directory, 'unrelated-file'), '')
  for (const key of [orphan, removed, surviving]) await store.write(key, [input('F00001', 10)])
  const orphanPath = join(directory, orphan, 'frames')
  await rm(join(orphanPath, 'index.json'))
  const old = new Date(Date.now() - 120_000)
  await utimes(orphanPath, old, old)

  const missingIndex = join(directory, removed, 'frames', 'index.json')
  const missingDir = join(directory, removed, 'frames')
  const missingFrame = join(directory, surviving, 'frames', 'F00001.png')
  const gone = Object.assign(new Error('Removed during scan'), { code: 'ENOENT' })
  const actual = await vi.importActual<typeof fs>('node:fs/promises')
  vi.mocked(fs.stat).mockImplementation(async (path, options) => {
    if (path === missingIndex || path === missingDir || path === missingFrame) throw gone
    return await actual.stat(path, options)
  })
  await expect(store.sweep()).resolves.toBe(1)
  expect(await readdir(join(directory, orphan))).toEqual([])
  expect(await readdir(join(directory, surviving))).toEqual(['frames'])
})

it.each(['index.json', 'F00001.png'])('surfaces storage permission errors while checking %s', async (name) => {
  const { directory, store } = await frameStore(10_000)
  const key = PrepKey('a'.repeat(64))
  await store.write(key, [input('F00001', 10)])
  const inaccessible = join(directory, key, 'frames', name)
  const failure = Object.assign(new Error('Permission denied'), { code: 'EACCES' })
  const actual = await vi.importActual<typeof fs>('node:fs/promises')
  vi.mocked(fs.stat).mockImplementation(async (path, options) => {
    if (path === inaccessible) throw failure
    return await actual.stat(path, options)
  })
  await expect(store.sweep()).rejects.toBe(failure)
})

it('surfaces a permission error when enumerating the cache directory', async () => {
  const { store } = await frameStore(10_000)
  const failure = Object.assign(new Error('Cannot enumerate frame cache'), { code: 'EACCES' })
  vi.mocked(fs.readdir).mockRejectedValueOnce(failure)
  await expect(store.sweep()).rejects.toBe(failure)
})
