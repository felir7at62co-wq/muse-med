/** Cuts the scene score misses are found from grayscale jumps, and a scan with few scene cuts says so. */
import { afterEach, expect, it, vi } from 'vitest'
import { differenceCuts } from '../src/review-scan.ts'
import { sparseCuts } from '../src/review.ts'
import type { ReviewFrame } from '../src/review-state.ts'
import { cleanupPrepFixtures, encodeClip, setup } from './prep-fixture.ts'

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, platform: vi.fn(actual.platform) }
})

afterEach(cleanupPrepFixtures)

const config = { reviewAnalysisFps: 4, reviewChangeThreshold: 0.12, reviewCheckpointSeconds: 5, reviewDiffCutThreshold: 0.06,
  reviewDiffCutRatio: 3, reviewChunkSeconds: 30, reviewMaxFrames: 1000, reviewMaxScanBytes: 1 << 20, sceneThreshold: 0.25,
  scenePaddingSeconds: 0.1, commandTimeoutMs: 30_000, graceMs: 1000 }

/** Thumbnails of uniform grey levels, one per analysis sample. */
function thumbnails(levels: readonly number[]): Uint8Array {
  const size = 48 * 32 * 3, bytes = new Uint8Array(levels.length * size)
  for (const [index, level] of levels.entries()) bytes.fill(level, index * size, (index + 1) * size)
  return bytes
}

it('finds a jump between two still shots and ignores a slow fade and steady motion', () => {
  expect(differenceCuts(thumbnails([...Array<number>(8).fill(100), ...Array<number>(8).fill(130)]), config, 10, 14)).toEqual([12])
  expect(differenceCuts(thumbnails(Array.from({ length: 16 }, (_, index) => 100 + index * 3)), config, 0, 4)).toEqual([])
  expect(differenceCuts(thumbnails(Array.from({ length: 16 }, (_, index) => index % 2 === 0 ? 100 : 130)), config, 0, 4)).toEqual([])
  const steps = [...Array<number>(8).fill(100), ...Array<number>(8).fill(130)]
  expect(differenceCuts(thumbnails(steps), { ...config, reviewDiffCutThreshold: 0 }, 0, 4))
    .toEqual([])
})

it('accepts a cut at the last thumbnail when a short interval has no neighboring jump', () => {
  expect(differenceCuts(thumbnails([100]), config, 10, 10.25)).toEqual([])
  expect(differenceCuts(thumbnails([100, 130]), config, 10, 10.5)).toEqual([10.25])
})

const frame = (reasons: string[], time = 0): ReviewFrame => ({ id: `F${time}`, time, reasons, exposed: false })

it('reports an episode of at least 30 seconds with fewer scene cuts a minute than configured', () => {
  const frames = [frame(['opening']), frame(['cut'], 10), frame(['cut_frame_diff'], 20), frame(['cut_frame_diff'], 30)]
  expect(sparseCuts(frames, 60, 2)).toMatchObject({ scene_cuts: 1, frame_diff_cuts: 2 })
  expect(sparseCuts(frames, 60, 2)?.notice).toMatch(/^这一集的 scene 切点检测只找到 1 个切点/u)
  expect(sparseCuts(frames, 60, 1)).toBeUndefined()
  expect(sparseCuts(frames, 29, 2)).toBeUndefined()
  expect(sparseCuts(frames, 60, 0)).toBeUndefined()
})

it('a scan of two similar shots records the cut the scene score missed and reports the sparse scene cuts', async () => {
  const h = await setup({ requireCompleteReview: true })
  const file = await encodeClip(h, ['-f', 'lavfi', '-i', 'color=c=0x808080:size=64x48:rate=10:d=20', '-f', 'lavfi', '-i',
    'color=c=0x939393:size=64x48:rate=10:d=20', '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0', '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p'], 'similar.mp4')
  await h.load({})
  const result = await h.call('video_inspect', { method: 'scan', file_path: file })
  expect(result.isError, JSON.stringify(result.content)).toBe(false)
  const value = JSON.parse(result.value as string) as { cut_detection?: { scene_cuts: number; frame_diff_cuts: number } }
  expect(value.cut_detection).toMatchObject({ scene_cuts: 0, frame_diff_cuts: 1 })
}, 120_000)
