/** Export synthetic clips and check their decoded frame boundaries and audio against the edit. */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { exportCut, resolveSettings } from '../src/muse-cut.ts'
import { cutFrom } from '../src/muse-cut-state.ts'

const ffmpeg = process.env['DSH_FFMPEG_PATH'] ?? 'ffmpeg'
const ffprobe = process.env['DSH_FFPROBE_PATH'] ?? 'ffprobe'
const available = (() => {
  try {
    execFileSync(ffmpeg, ['-version'], { stdio: 'ignore' })
    execFileSync(ffprobe, ['-version'], { stdio: 'ignore' })
    return true
  } catch { return false }
})()
const run = (program: string, args: string[]): Buffer => execFileSync(program, args, { maxBuffer: 16 * 1024 * 1024, timeout: 60_000 })
const media = (args: string[]): Buffer => run(ffmpeg, ['-nostdin', '-v', 'error', ...args])
const colors: Record<string, readonly number[]> = {
  red: [255, 0, 0], green: [0, 255, 0], blue: [0, 0, 255], yellow: [255, 255, 0], magenta: [255, 0, 255],
  cyan: [0, 255, 255], white: [255, 255, 255],
}
const argsOfColor = (color: string, seconds: number): string => `color=c=${color}:s=96x64:r=24:d=${String(seconds)}`
type Item = { readonly file: string; readonly from: number; readonly ms: number; readonly rate?: number }

describe.skipIf(!available || process.platform === 'win32')('the edit export frame and audio clocks', () => {
  let root: string
  let project: string
  let video: string
  let cyan: string
  let white: string
  let silent: string
  let delayed: string
  let videoDelayed: string

  beforeAll(() => {
    // The card exports from the real project path (`projectIn`); macOS puts tmpdir() under the /var link.
    root = realpathSync(mkdtempSync(join(tmpdir(), 'muse-cut-sync-')))
    project = join(root, 'project')
    mkdirSync(join(project, 'media'), { recursive: true })
    mkdirSync(join(project, 'editing'), { recursive: true })
    video = join(project, 'media', 'colors.mp4')
    cyan = join(project, 'media', 'cyan.mp4')
    white = join(project, 'media', 'white.mp4')
    silent = join(project, 'media', 'silent.mp4')
    delayed = join(project, 'media', 'delayed.mp4')
    videoDelayed = join(project, 'media', 'video-delayed.mp4')
    const graph = ['red', '0x00ff00', 'blue', 'yellow', 'magenta'].map((color, i) => `${argsOfColor(color, 1)}[c${String(i)}]`).join(';')
      + ';[c0][c1][c2][c3][c4]concat=n=5:v=1:a=0[out]'
    const make = (input: string, seconds: number, destination: string) => media(['-f', 'lavfi', '-i', input,
      '-f', 'lavfi', '-i', `sine=frequency=500:sample_rate=48000:duration=${String(seconds)}`,
      '-c:v', 'libx264', '-threads', '1', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', destination])
    make(graph, 5, video)
    make(argsOfColor('cyan', 1.25), 1.25, cyan)
    make(argsOfColor('white', 0.75), 0.75, white)
    media(['-i', cyan, '-map', '0:v', '-c', 'copy', silent])
    media(['-i', video, '-itsoffset', '0.25', '-i', video, '-map', '0:v', '-map', '1:a', '-c', 'copy', '-copyts', delayed])
    media(['-itsoffset', '0.25', '-i', video, '-i', video, '-map', '0:v', '-map', '1:a', '-c', 'copy', '-copyts', videoDelayed])
  }, 60_000)
  afterAll(() => { if (root !== undefined) rmSync(root, { recursive: true, force: true }) })

  async function render(fps: number, items: readonly Item[], transitionMs?: number) {
    writeFileSync(join(project, 'editing', '01-timeline.json'), JSON.stringify({ delivery: { width: 96, height: 64, fps } }))
    let totalMs = 0
    const segments = items.map((item, index) => {
      const startMs = totalMs
      totalMs += item.ms
      const id = `seg:s${String(index + 1)}`
      return { id, segment: id, src: item.file, srcInMs: item.from, srcOutMs: item.from + item.ms * (item.rate ?? 1),
        episodeFromMs: item.from, startMs, ms: item.ms, volume: 1, ...item.rate === undefined ? {} : { rate: item.rate } }
    })
    const transitions = transitionMs === undefined ? [] : [{ type: 'cross-dissolve', ms: transitionMs, direction: 'left',
      from: 'seg:s2', to: 'seg:s3', xfade: 'fade', fit: 'exact' }]
    const cut = cutFrom({ version: 1, episode: 1, fps, watermark: false, totalMs, segments, transitions, cues: [], timelineCues: [] })
    const settings = resolveSettings({ ffmpegPath: ffmpeg, ffprobePath: ffprobe, stagingDirectory: join(root, 'staging') })
    const result = await exportCut(project, cut, settings)
    const probe = JSON.parse(run(ffprobe, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,duration,nb_frames', '-of', 'json', result.output]).toString()) as {
      format: { duration: string }
      streams: { codec_type: string; duration: string; nb_frames: string }[]
    }
    const picture = probe.streams.find(stream => stream.codec_type === 'video')
    const audio = probe.streams.find(stream => stream.codec_type === 'audio')
    expect(picture).toBeDefined()
    expect(audio).toBeDefined()
    const frames = Math.round(totalMs * fps / 1000)
    expect(Number(picture?.nb_frames)).toBe(frames)
    expect(Number(picture?.duration)).toBeCloseTo(frames / fps, 2)
    expect(Number(audio?.duration)).toBeCloseTo(totalMs / 1000, 2)
    expect(result.durationMs).toBe(Math.round(Number(probe.format.duration) * 1000))
    const rgb = media(['-i', result.output, '-map', '0:v:0', '-vf', 'scale=4:4:flags=area', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'])
    expect(rgb.length / 48).toBe(frames)
    const pixels = Array.from({ length: frames }, (_, frame) => [rgb[frame * 48] ?? 0, rgb[frame * 48 + 1] ?? 0, rgb[frame * 48 + 2] ?? 0])
    const labels = pixels.map(pixel => Object.entries(colors).toSorted((a, b) =>
      a[1].reduce((sum, value, i) => sum + (value - (pixel[i] ?? 0)) ** 2, 0)
        - b[1].reduce((sum, value, i) => sum + (value - (pixel[i] ?? 0)) ** 2, 0))[0]?.[0])
    const changes = labels.flatMap((label, frame) => frame === 0 || label !== labels[frame - 1] ? [{ frame, label }] : [])
    return { result, changes, pixels, totalMs }
  }

  const variable = (): Item[] => [{ file: video, from: 0, ms: 1000 }, { file: cyan, from: 0, ms: 1250 },
    { file: video, from: 2000, ms: 1000 }, { file: white, from: 0, ms: 750 }, { file: video, from: 4000, ms: 1000 }]

  it('aligns the original and variable-length replacement cuts at 24 and 29.97 fps', async () => {
    const original = Array.from({ length: 5 }, (_, index) => ({ file: video, from: index * 1000, ms: 1000 }))
    expect((await render(24, original)).changes).toEqual(['red', 'green', 'blue', 'yellow', 'magenta'].map((label, i) => ({ frame: i * 24, label })))
    for (const fps of [24, 29.97]) {
      const result = await render(fps, variable())
      expect(result.changes).toEqual([0, 1000, 2250, 3250, 4000].map((ms, i) => ({ frame: Math.round(ms * fps / 1000), label: ['red', 'cyan', 'blue', 'white', 'magenta'][i] })))
    }
  }, 120_000)

  it('rounds successive short shots on the whole timeline and renders a fractional-frame transition', async () => {
    const short = Array.from({ length: 10 }, (_, i) => ({ file: i % 2 === 0 ? cyan : white, from: 0, ms: 100 }))
    const shortResult = await render(24, short)
    expect(shortResult.changes).toEqual(short.map((_, i) => ({ frame: Math.round(i * 100 * 24 / 1000), label: i % 2 === 0 ? 'cyan' : 'white' })))
    const transition = await render(29.97, variable(), 333)
    const greenAtSeam = transition.pixels[Math.round(2250 * 29.97 / 1000)]?.[1] ?? 0
    expect(greenAtSeam).toBeGreaterThan(20)
    expect(greenAtSeam).toBeLessThan(230)
  }, 120_000)

  it('keeps silence for a silent shot and a delayed source audio stream', async () => {
    const withSilence = variable().map((item, i) => i === 1 ? { ...item, file: silent } : item)
    const silence = await render(24, withSilence)
    const samples = (path: string) => media(['-i', path, '-map', '0:a:0', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-'])
    const rms = (pcm: Buffer, start: number): number => {
      let sum = 0
      for (let i = 0; i < 4800; i++) sum += pcm.readFloatLE((Math.round(start * 48000) + i) * 4) ** 2
      return Math.sqrt(sum / 4800)
    }
    const first = samples(silence.result.output)
    expect(rms(first, 0.4)).toBeGreaterThan(0.01)
    expect(rms(first, 1.35)).toBeLessThan(0.0005)
    expect(rms(first, 2.5)).toBeGreaterThan(0.01)
    const delay = await render(24, [{ file: delayed, from: 0, ms: 1000 }])
    const second = samples(delay.result.output)
    expect(rms(second, 0.05)).toBeLessThan(0.0005)
    expect(rms(second, 0.35)).toBeGreaterThan(0.01)
    const pictureDelay = await render(24, [{ file: videoDelayed, from: 0, ms: 3000 }])
    expect(pictureDelay.changes).toEqual([{ frame: 0, label: 'red' }, { frame: 30, label: 'green' }, { frame: 54, label: 'blue' }])
  }, 120_000)
})
