/** Appearance candidates retain the original decoded frame represented by an analysis thumbnail. */
import { afterEach, expect, it, vi } from 'vitest'
import sharp from 'sharp'
import { z } from 'zod'
import * as Video from '../src/index.ts'
import { scanReviewFrames } from '../src/review-scan.ts'
import { reviewSamplingFacts } from '../src/review-sampling.ts'
import { extractReviewFrame } from '../src/review-frame.ts'
import { probeVideo, runMedia } from '../src/media.ts'
import * as Media from '../src/media.ts'
import { cleanupPrepFixtures, encodeClip, policy, setup } from './prep-fixture.ts'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, platform: vi.fn(actual.platform) }
})

afterEach(cleanupPrepFixtures)

it('returns a structured tool failure when an analysis image has no original source time', async () => {
  const h = await setup({ requireCompleteReview: true })
  const source = await encodeClip(h, ['-f', 'lavfi', '-i', 'color=c=red:s=64x48:r=30:d=1',
    '-c:v', 'libx264'], 'source.mp4')
  await h.load({})
  const realMedia = Media.runMedia
  vi.spyOn(Media, 'runMedia').mockImplementation(async (...args) => {
    const output = await realMedia(...args)
    return args[1].includes('rawvideo')
      ? { ...output, diagnostic: output.diagnostic.replace(/lavfi\.scd\.time=[^\n]+\n/g, '') } : output
  })
  const result = await h.call('video_inspect', { method: 'scan', file_path: source })
  expect(result.isError).toBe(true)
  if (!result.isError) throw Error('Source time was missing')
  expect(result.error.info).toMatchObject({ code: 'VIDEO_SCAN_INCOMPLETE' })
})

const sourceCases: [string, readonly string[], number][] = [
  ['variable frame rate', ['-f', 'lavfi', '-i', 'testsrc2=s=192x108:r=30:d=3', '-vf',
    "select='not(mod(n,if(lt(n,30),2,7)))'", '-fps_mode', 'vfr'], 1.03],
  ['fractional frame rate', ['-f', 'lavfi', '-i', 'testsrc2=s=192x108:r=30000/1001:d=3', '-fps_mode', 'vfr'], 1.03],
  ['source clock gap', ['-f', 'lavfi', '-i', 'testsrc2=s=192x108:r=30:d=3', '-vf',
    "setpts='PTS+if(gte(N,45),2/TB,0)'", '-fps_mode', 'vfr'], 6],
  ['repeated low-rate images', ['-f', 'lavfi', '-i', 'testsrc2=s=192x108:r=1:d=3'], 1],
]

it.each(sourceCases)('retains source frame identity across %s and chunk boundaries', async (_name, args, chunk) => {
  const h = await setup()
  const source = await encodeClip(h, [...args, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18',
    '-video_track_timescale', '90000'], 'source.mp4')
  const config = Video.Config({ reviewChangeThreshold: 0.01, reviewChunkSeconds: chunk })
  const ffmpeg = await h.ctx.subprocess.resolveExecutable('ffmpeg'), signal = new AbortController().signal
  const bounds = { timeoutMs: 20_000, maxBytes: 128 * 1024, graceMs: 1000 }
  const info = await probeVideo(h.ctx, 'ffprobe', source, policy(h.root), signal, bounds)
  const probe = await runMedia(h.ctx, ['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries',
    'frame=pts_time', '-of', 'json', source], policy(h.root), signal, bounds)
  const original = z.object({ frames: z.array(z.object({ pts_time: z.string() })) })
    .parse(JSON.parse(Buffer.from(probe.bytes).toString())).frames.map(frame => Number(frame.pts_time))
  const frames = await scanReviewFrames(h.ctx, source, info.duration_seconds, ffmpeg, config, policy(h.root), signal, () => {})
  const located = frames.filter(frame => frame.decode !== undefined)
  expect(located.length).toBeGreaterThan(1)
  for (const frame of located) {
    const decode = frame.decode!
    const first = original.findIndex(time => time >= decode.start_seconds)
    const index = first + decode.frame_index, expectedTime = original[index]!
    const image = await extractReviewFrame(h.ctx, ffmpeg, source, frame, info.duration_seconds, config, policy(h.root), signal)
    expect(image.decodedTime).toBeCloseTo(expectedTime, 4)
    const reference = await runMedia(h.ctx, [ffmpeg, '-nostdin', '-v', 'error', '-i', source, '-an', '-sn', '-dn',
      '-vf', `select='eq(n,${index})'`, '-frames:v', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'],
    policy(h.root), signal, bounds)
    const actualPixels = await sharp(image.bytes).removeAlpha().raw().toBuffer()
    const referencePixels = await sharp(reference.bytes).removeAlpha().raw().toBuffer()
    expect(actualPixels.equals(referencePixels), `${frame.time}: source frame ${index}`).toBe(true)
  }
}, 120_000)

it('returns the brief changed image that appearance analysis selected instead of a neighbouring source frame', async () => {
  const h = await setup()
  const source = await encodeClip(h, ['-f', 'lavfi', '-i', 'color=c=0xebebeb:s=320x180:r=30:d=3',
    '-vf', "drawbox=x=40:y=70:w=24:h=24:color=blue:t=fill:enable='not(between(n,9,11))',"
      + "drawbox=x=240:y=70:w=24:h=24:color=blue:t=fill:enable='between(n,9,11)'",
    '-c:v', 'libx264', '-crf', '0', '-pix_fmt', 'yuv420p'], 'brief-return.mp4')
  const config = Video.Config({ reviewChangeThreshold: 0.01 })
  const ffmpeg = await h.ctx.subprocess.resolveExecutable('ffmpeg'), signal = new AbortController().signal
  const frames = await scanReviewFrames(h.ctx, source, 3, ffmpeg, config, policy(h.root), signal, () => {})
  const appearances = frames.filter(frame => frame.reasons.includes('appearance_or_continuity'))
  const during = appearances.find(frame => frame.time >= 0.3 && frame.time < 0.4)
  expect(during, JSON.stringify(appearances)).toBeDefined()
  const image = await extractReviewFrame(h.ctx, ffmpeg, source, during!, 3, config, policy(h.root), signal)
  const rgb = await sharp(image.bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  let total = 0, count = 0
  for (let index = 0; index < rgb.data.length; index += rgb.info.channels) {
    if (rgb.data[index + 2]! > rgb.data[index]! + 70 && rgb.data[index + 2]! > rgb.data[index + 1]! + 70) {
      total += Math.floor(index / rgb.info.channels) % rgb.info.width; count++
    }
  }
  expect(count).toBeGreaterThan(0)
  expect(total / count / rgb.info.width).toBeGreaterThan(0.6)
  expect(image.decodedTime).toBe(during!.time)
})

it('retains the original frame and preceding sample for a cut detected only by thumbnail difference', async () => {
  const h = await setup()
  const source = await encodeClip(h, ['-f', 'lavfi', '-i', 'color=c=0x808080:s=64x48:r=30:d=3', '-vf',
    "drawbox=x=0:y=0:w=64:h=48:color=0x939393:t=fill:enable='between(n,9,11)'",
    '-c:v', 'libx264', '-crf', '0', '-pix_fmt', 'yuv420p'], 'thumbnail-cut.mp4')
  const config = Video.Config({})
  const ffmpeg = await h.ctx.subprocess.resolveExecutable('ffmpeg'), signal = new AbortController().signal
  const frames = await scanReviewFrames(h.ctx, source, 3, ffmpeg, config, policy(h.root), signal, () => {})
  expect(frames.some(frame => frame.reasons.includes('cut'))).toBe(false)
  const cut = frames.find(frame => frame.reasons.includes('cut_frame_diff') && frame.time >= 0.3 && frame.time < 0.4)
  expect(cut).toBeDefined()
  const before = frames.find(frame => frame.reasons.includes('before_cut') && frame.time < cut!.time)
  expect(before).toBeDefined()
  const changed = await extractReviewFrame(h.ctx, ffmpeg, source, cut!, 3, config, policy(h.root), signal)
  const preceding = await extractReviewFrame(h.ctx, ffmpeg, source, before!, 3, config, policy(h.root), signal)
  const [changedStats, precedingStats] = await Promise.all([sharp(changed.bytes).stats(), sharp(preceding.bytes).stats()])
  expect(changed.decodedTime).toBe(cut!.time)
  expect(preceding.decodedTime).toBe(before!.time)
  expect(changedStats.channels[0]!.mean - precedingStats.channels[0]!.mean).toBeGreaterThan(15)
})

it('refuses an empty decode interval within a source clock gap without committing it', async () => {
  const h = await setup()
  const source = await encodeClip(h, ['-f', 'lavfi', '-i', 'testsrc2=s=64x48:r=30:d=3', '-vf',
    "setpts='PTS+if(gte(N,45),2/TB,0)'", '-fps_mode', 'vfr', '-c:v', 'libx264', '-preset', 'ultrafast'], 'clock-gap.mp4')
  const config = Video.Config({ reviewChunkSeconds: 1.03 })
  const ffmpeg = await h.ctx.subprocess.resolveExecutable('ffmpeg'), signal = new AbortController().signal
  const committed: number[] = []
  await expect(scanReviewFrames(h.ctx, source, 5, ffmpeg, config, policy(h.root), signal,
    end => committed.push(end))).rejects.toMatchObject({ code: 'VIDEO_SCAN_INCOMPLETE' })
  // [2.06, 3.09) lies entirely inside the source's [1.5, 3.5) clock gap.
  expect(committed).toEqual([1.03, 2.06])
})

it('counts identical native pictures at different decoded source times as distinct sampling evidence', async () => {
  const h = await setup()
  const source = await encodeClip(h, ['-f', 'lavfi', '-i', 'color=c=red:s=64x48:r=30:d=12',
    '-c:v', 'libx264', '-crf', '0'], 'same-picture.mp4')
  const config = Video.Config({})
  const ffmpeg = await h.ctx.subprocess.resolveExecutable('ffmpeg'), signal = new AbortController().signal
  const frames = await scanReviewFrames(h.ctx, source, 12, ffmpeg, config, policy(h.root), signal, () => {})
  const points: { decoded_time: number }[] = [], pictures = new Set<string>()
  for (const frame of frames) {
    const image = await extractReviewFrame(h.ctx, ffmpeg, source, frame, 12, config, policy(h.root), signal)
    points.push({ decoded_time: image.decodedTime })
    pictures.add((await sharp(image.bytes).removeAlpha().raw().toBuffer()).toString('hex'))
  }
  expect(pictures.size).toBe(1)
  expect(reviewSamplingFacts(points)).toMatchObject({
    completion_scope: 'scan_and_candidate_observations', coverage: 'decoded_samples_only',
    candidates_with_decoded_time: 5, distinct_decoded_time_count: 5,
    repeated_decoded_time_candidates: 0, candidates_without_decoded_time: 0,
  })
})
