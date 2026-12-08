/** A prepared complete-review scan answers `scan` with the frames a live scan finds, without decoding in the call. */
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as Media from '../src/media.ts'
import { PREP_SCAN_FORMAT_VERSION } from '../src/prep-key.ts'
import { storedScanFrames } from '../src/prep-scan.ts'
import type { PrepScanEntry } from '../src/prep-store.ts'
import { VideoPrep } from '../src/prep.ts'
import { scanPreparingNotice } from '../src/review.ts'
import { cleanupPrepFixtures, clip, encodeClip, setup, type PrepFixture } from './prep-fixture.ts'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, platform: vi.fn(actual.platform) }
})

afterEach(cleanupPrepFixtures)

const REVIEW = { requireCompleteReview: true, prepPoolSize: 1 } as const

it('reuses a stored scan only for its original duration and within the current frame budget', () => {
  const entry: PrepScanEntry = { format: PREP_SCAN_FORMAT_VERSION, key: 'source', processing: 'processing',
    duration_seconds: 2, frames: [{ id: 'F00001', time: 0, reasons: ['opening'] }] }

  expect(storedScanFrames(entry, 2, 1)).toEqual([{ ...entry.frames[0], exposed: false }])
  expect(storedScanFrames(entry, 2.5, 1)).toBeUndefined()
  expect(storedScanFrames(entry, 2, 0)).toBeUndefined()
})

/** Whether one media command is a pass of the whole-video scan. */
const isScan = (argv: readonly string[]): boolean => argv.some(value => value.includes('metadata=print')
  || value.includes('scale=48:32,format=rgb24'))

/** Count every scan pass while running every media command for real; `fail` refuses the first that many scan passes. */
function scanCounter(options: { fail?: number } = {}) {
  const run = Media.runMedia
  let scans = 0, refused = 0
  vi.spyOn(Media, 'runMedia').mockImplementation(async (...args) => {
    if (isScan(args[1])) {
      scans += 1
      if (refused < (options.fail ?? 0)) { refused += 1; throw new Error('scan decoder unavailable') }
    }
    return await run(...args)
  })
  return { scans: () => scans }
}

/** One `scan` call's result with the review identity, random by design and part of each frame image name, replaced. */
async function scan(h: PrepFixture, file: string): Promise<Record<string, unknown>> {
  const result = await h.call('video_inspect', { method: 'scan', file_path: file, fresh_scan: true })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  const text = typeof result.value === 'string' ? result.value : JSON.stringify(result.value)
  const { review_id: id } = JSON.parse(text) as { review_id: string }
  // A rescan's map to the frames it replaced names the earlier review; the frame map test below reads it.
  const { frame_map: _map, ...rest } = JSON.parse(text.replaceAll(id, '<review>')) as Record<string, unknown>
  return rest
}

it.each(['red-blue', 'eleven-seconds', 'rational-time-base'] as const)(
  'a prepared scan of the %s fixture returns the frames of a live scan and decodes nothing in the call', async (name) => {
    const h = await setup(REVIEW)
    const file = await clip(h, name)
    const counter = scanCounter()
    await h.load({})
    const live = await scan(h, file)
    expect(live.total as number).toBeGreaterThan(1)
    await h.load({ prepDirectory: h.prepDirectory })
    const waited = await scan(h, file)
    const before = counter.scans()
    const cached = await scan(h, file)
    expect(counter.scans(), 'a stored scan runs no scan pass').toBe(before)
    expect(waited).toEqual(live)
    expect(cached).toEqual(live)
  }, 120_000,
)

it('answers a scan that is still preparing with a notice and keeps the saved review', async () => {
  const h = await setup(REVIEW)
  const file = await clip(h, 'eleven-seconds')
  await h.load({})
  const live = await scan(h, file)
  await h.load({ prepDirectory: h.prepDirectory, prepWaitMs: 0 })
  const preparing = await scan(h, file)
  expect(preparing).toMatchObject({ total: 0, complete: false })
  expect(String(preparing.notice)).toMatch(/^这一集的画面扫描正在后台准备/u)
  const status = await h.call('video_inspect', { method: 'status', file_path: file })
  expect((JSON.parse(status.value as string) as { total: number }).total, 'the earlier review stays').toBe(live.total)
  await vi.waitFor(async () => { expect(await scan(h, file)).toEqual(live) }, { timeout: 60_000, interval: 500 })
}, 120_000)

it('scans in the call when the background scan failed', async () => {
  const h = await setup(REVIEW)
  const file = await clip(h, 'red-blue')
  await h.load({})
  const live = await scan(h, file)
  const counter = scanCounter({ fail: 1 })
  await h.load({ prepDirectory: h.prepDirectory, prepWaitMs: 60_000 })
  expect(await scan(h, file)).toEqual(live)
  expect(counter.scans(), 'the refused background pass, then the call\'s own two passes').toBe(3)
  expect(await scan(h, file)).toEqual(live)
  expect(counter.scans(), 'the next call scans directly after the known failure').toBe(5)
}, 120_000)

it('scans in the call when the background scan finishes without room to save its frames', async () => {
  const h = await setup(REVIEW)
  const file = await clip(h, 'red-blue')
  await h.load({})
  const live = await scan(h, file)
  const counter = scanCounter()
  await h.load({ prepDirectory: h.prepDirectory, prepWaitMs: 60_000, prepMaxBytes: 1 })

  expect(await scan(h, file)).toEqual(live)
  expect(counter.scans()).toBe(4)
}, 120_000)

it.each(['failed', 'settled'] as const)('scans live when preprocessing is already %s without frames', async (status) => {
  const h = await setup(REVIEW)
  const file = await clip(h, 'red-blue')
  await h.load({ prepDirectory: h.prepDirectory })
  vi.spyOn(VideoPrep.prototype, 'scanResult').mockResolvedValueOnce(status === 'failed' ? 'failed' : undefined)
  const request = vi.spyOn(VideoPrep.prototype, 'request').mockImplementation(() => {})
  const wait = vi.spyOn(VideoPrep.prototype, 'await').mockResolvedValue({ kind: 'settled' })
  try {
    const counter = scanCounter()
    expect(await scan(h, file)).toMatchObject({ complete: false })
    expect(counter.scans()).toBe(2)
    expect(wait).toHaveBeenCalledTimes(status === 'settled' ? 1 : 0)
  } finally { request.mockRestore(); wait.mockRestore() }
}, 90_000)

it('prepares the scan of every episode drama_prep reads ahead, so scanning a later episode decodes nothing', async () => {
  const h = await setup(REVIEW)
  await mkdir(join(h.root, 'drama'))
  for (const [index, colour] of ['red', 'green', 'blue'].entries()) {
    await encodeClip(h, ['-f', 'lavfi', '-i', `color=c=${colour}:size=32x32:rate=5:d=1`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p'],
      `drama/第${index + 1}集.mp4`)
  }
  const counter = scanCounter()
  await h.load({ prepDirectory: h.prepDirectory, prepLookaheadEpisodes: 2 })
  await h.call('drama_prep', { directory: 'drama' })
  await vi.waitFor(async () => {
    const value = (await h.call('drama_prep', { directory: 'drama' })).value as { episodes: { status: string }[] }
    // Each episode's OCR fails without a recognizer here, which settles its run after the scan was stored.
    expect(value.episodes.every(episode => episode.status !== 'queued' && episode.status !== 'running')).toBe(true)
  }, { timeout: 60_000, interval: 250 })
  const before = counter.scans()
  expect(before, 'two passes for each one-second episode').toBe(6)
  expect(await scan(h, 'drama/第3集.mp4')).toMatchObject({ complete: false })
  expect(counter.scans()).toBe(before)
}, 120_000)

it('words the waiting time in seconds below a minute and a half, otherwise in minutes', () => {
  expect(scanPreparingNotice(45)).toContain('约 45 秒')
  expect(scanPreparingNotice(180)).toContain('约 3 分钟')
})

it('a rescan maps every earlier frame number to the new frame at the same source time and archives the map', async () => {
  interface Pair { from: string; to: string; from_seconds: number; to_seconds: number }
  interface ScanResult { review_id: string; total: number; frame_map?: { file: string } }
  const h = await setup(REVIEW)
  const file = await clip(h, 'eleven-seconds')
  await h.load({})
  const read = (value: unknown) => JSON.parse(typeof value === 'string' ? value : JSON.stringify(value)) as ScanResult
  const before = read((await h.call('video_inspect', { method: 'scan', file_path: file })).value)
  expect(before).not.toHaveProperty('frame_map')
  const after = read((await h.call('video_inspect', { method: 'scan', file_path: file, fresh_scan: true })).value)
  expect(after.review_id).not.toBe(before.review_id)
  expect(after.frame_map).toMatchObject({ from_review_id: before.review_id, source_changed: false, changed: [],
    unchanged: before.total, unmatched: [] })
  const archive = after.frame_map?.file ?? ''
  expect(archive).toContain(join('frame-maps', `${after.review_id}.json`))
  const archivePath = isAbsolute(archive) ? archive : join(h.root, archive)
  const archived = JSON.parse(await readFile(archivePath, 'utf8')) as { to_review_id: string; pairs: Pair[] }
  expect(archived.to_review_id).toBe(after.review_id)
  expect(archived.pairs).toHaveLength(before.total)
  // The earlier batch carries the decoded time of each shown frame and the rescan the planned time, within the tolerance.
  expect(archived.pairs.filter(pair => pair.from !== pair.to || Math.abs(pair.from_seconds - pair.to_seconds) > 0.5)).toEqual([])
}, 120_000)

it('keeps the earlier review as the rescan source when its frame map cannot be written', async () => {
  const h = await setup(REVIEW)
  const file = await clip(h, 'red-blue')
  await h.load({})
  const read = (value: unknown) => JSON.parse(String(value)) as { review_id: string; frame_map?: { from_review_id: string } }
  const original = await h.call('video_inspect', { method: 'scan', file_path: file })
  expect(original.isError).toBe(false)
  const previous = read(original.value)
  const observations = join(h.root, '.muse', 'video-observations')
  await mkdir(observations, { recursive: true })
  const mapDirectory = join(observations, 'frame-maps')
  await writeFile(mapDirectory, 'This file prevents a frame map from being written.')

  const failed = await h.call('video_inspect', { method: 'scan', file_path: file, fresh_scan: true })
  expect(failed.isError).toBe(true)
  const status = await h.call('video_inspect', { method: 'status', file_path: file })
  expect(read(status.value).review_id).toBe(previous.review_id)

  await unlink(mapDirectory)
  const retried = await h.call('video_inspect', { method: 'scan', file_path: file, fresh_scan: true })
  expect(retried.isError).toBe(false)
  expect(read(retried.value).frame_map?.from_review_id).toBe(previous.review_id)
}, 120_000)
