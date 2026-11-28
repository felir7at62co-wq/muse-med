/** The frame strip and the sound peaks the timeline of the edit card draws on a clip. */
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { filmstripOf, peaksOf, probeVideo, stripPlan, waveformOf } from '../src/muse-cut-preview.ts'

const haveFfmpeg = ((): boolean => {
  try { execFileSync('ffmpeg', ['-hide_banner', '-filters'], { stdio: 'pipe' }); execFileSync('ffprobe', ['-version'], { stdio: 'pipe' }); return true } catch { return false }
})()

it('takes a frame about as wide as it is shown at the usual zoom, and never more than 1500 of them', () => {
  expect(stripPlan({ durationMs: 14_000, width: 1080, height: 1920 })).toEqual({ intervalMs: 436, count: 33, tileHeight: 64 })
  expect(stripPlan({ durationMs: 14_000, width: 1920, height: 1080 }).intervalMs).toBe(1378)
  expect(stripPlan({ durationMs: 14_000, width: 100, height: 1000 }).intervalMs).toBe(300)
  expect(stripPlan({ durationMs: 14_000, width: 4000, height: 100 }).intervalMs).toBe(1500)
  expect(stripPlan({ durationMs: 14_000, width: 0, height: 0 }).intervalMs).toBe(436)
  const wide = stripPlan({ durationMs: 3_000_000, width: 3840, height: 1080 })
  expect(wide.count * Math.round(64 * 3840 / 1080)).toBeLessThanOrEqual(65_535)
  const long = stripPlan({ durationMs: 3_000_000, width: 1080, height: 1920 })
  expect(long.count).toBeLessThanOrEqual(1500)
  expect(long.count * long.intervalMs).toBeGreaterThanOrEqual(3_000_000)
  expect(stripPlan({ durationMs: 10, width: 1080, height: 1920 }).count).toBe(1)
})

it('takes the loudest sample of each stretch and keeps the values between 0 and 1', () => {
  const samples = new Int16Array(16)
  samples[1] = 16384
  samples[9] = -32768
  expect(peaksOf(samples, 8, 2)).toEqual([0.5, 0, 1, 0])
  expect(peaksOf(new Int16Array(0), 8000, 50)).toEqual([])
  expect(peaksOf(new Int16Array([100]), 8000, 50)).toEqual([0.003])
})

/** A 3 second portrait video with a tone, made by ffmpeg itself. */
async function sample(withSound = true): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'muse-cut-preview-'))
  const file = join(dir, 'clip.mp4')
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=216x384:rate=15:duration=3',
    ...withSound ? ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:a', 'aac'] : [], '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file])
  return file
}

const limits = { timeoutMs: 60_000 }
const toolsOf = (root: string) => ({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', root, cacheDirectory: join(root, 'cache'), running: new Map(), ...limits })

it.skipIf(!haveFfmpeg)('reads a video, makes its strip once, makes it again when the file changes, and reads its peaks', async () => {
  const file = await sample()
  const probe = await probeVideo(file, 'ffprobe', limits)
  expect(probe).toMatchObject({ width: 216, height: 384, hasAudio: true })
  expect(Math.abs(probe.durationMs - 3000)).toBeLessThan(100)
  const tools = toolsOf(join(file, '..'))
  const [strip, again] = await Promise.all([filmstripOf(file, tools), filmstripOf(file, tools)])
  expect(again).toEqual(strip)
  expect([strip[0], strip[1]]).toEqual([0xff, 0xd8])
  expect(strip.length).toBeLessThan(200_000)
  // ffmpeg writes the strip to its output and the host keeps it: nothing else of ffmpeg is left in the project.
  const kept = await readdir(join(file, '..', 'cache'))
  expect(kept).toHaveLength(1)
  expect(await readFile(join(file, '..', 'cache', kept[0] ?? ''))).toEqual(strip)
  const size = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', join(file, '..', 'cache', kept[0] ?? '')], { encoding: 'utf8' }).trim()
  const [width, height] = size.split(',').map(Number)
  expect(height).toBe(64)
  expect(width).toBeGreaterThan(36 * 6)
  const later = new Date(Date.now() + 60_000)
  await utimes(file, later, later)
  await filmstripOf(file, tools)
  expect(await readdir(join(file, '..', 'cache'))).toHaveLength(2)
  const wave = await waveformOf(file, tools)
  expect(wave.peaksPerSecond).toBe(50)
  expect(Math.abs(wave.peaks.length - 150)).toBeLessThan(10)
  expect(Math.max(...wave.peaks)).toBeGreaterThan(0.1)
  expect(wave.durationMs).toBeGreaterThan(2900)
  expect(await waveformOf(file, tools)).toEqual(wave)
})

it.skipIf(!haveFfmpeg)('a video without sound has no peaks but still has its length', async () => {
  const file = await sample(false)
  const wave = await waveformOf(file, toolsOf(join(file, '..')))
  expect(wave.peaks).toEqual([])
  expect(wave.durationMs).toBeGreaterThan(2900)
})

it('says why a file cannot be read', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-cut-preview-'))
  await mkdir(join(dir, 'x'))
  await writeFile(join(dir, 'broken.mp4'), 'not a video')
  const tools = toolsOf(dir)
  await expect(filmstripOf(join(dir, 'broken.mp4'), tools)).rejects.toThrow()
  await expect(filmstripOf(join(dir, 'missing.mp4'), tools)).rejects.toThrow()
  await expect(probeVideo(join(dir, 'broken.mp4'), join(dir, 'no-such-ffprobe'), limits)).rejects.toThrow(/没能运行/)
})

it.skipIf(!haveFfmpeg)('keeps the strip and the peaks below the project and refuses a link where they go', async () => {
  const file = await sample()
  const root = join(file, '..')
  const outside = await mkdtemp(join(tmpdir(), 'muse-cut-outside-'))
  await symlink(outside, join(root, 'cache'))
  const tools = toolsOf(root)
  await expect(filmstripOf(file, tools)).rejects.toThrow(/link/)
  await expect(waveformOf(file, tools)).rejects.toThrow(/link/)
  expect(await readdir(outside)).toEqual([])
})

it.skipIf(!haveFfmpeg)('a kept strip or peaks file that was made a link is not read through, and a broken peaks file is made again', async () => {
  const file = await sample()
  const root = join(file, '..')
  const tools = toolsOf(root)
  await filmstripOf(file, tools)
  await waveformOf(file, tools)
  const outside = await mkdtemp(join(tmpdir(), 'muse-cut-outside-'))
  await writeFile(join(outside, 'secret'), 'not for the card')
  const [strip, wave] = (await readdir(join(root, 'cache'))).toSorted((left, right) => (left.endsWith('.jpg') ? -1 : right.endsWith('.jpg') ? 1 : 0))
  await rm(join(root, 'cache', strip ?? ''))
  await symlink(join(outside, 'secret'), join(root, 'cache', strip ?? ''))
  await expect(filmstripOf(file, tools)).rejects.toThrow()
  await writeFile(join(root, 'cache', wave ?? ''), '{')
  expect((await waveformOf(file, tools)).peaks.length).toBeGreaterThan(100)
})

it.skipIf(!haveFfmpeg)('stops a run when its signal fires and settles only once ffmpeg has exited', async () => {
  const file = await sample()
  const stop = new AbortController()
  const run = probeVideo(file, 'ffprobe', { signal: stop.signal, timeoutMs: 60_000 })
  stop.abort(new Error('unloaded'))
  await expect(run).rejects.toMatchObject({ code: 'MUSE_CUT_MEDIA_STOPPED' })
  await expect(probeVideo(file, 'ffprobe', { signal: stop.signal, timeoutMs: 60_000 })).rejects.toMatchObject({ code: 'MUSE_CUT_MEDIA_STOPPED' })
})
