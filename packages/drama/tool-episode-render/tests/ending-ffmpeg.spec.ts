/** Real offline evidence for ending timing and preservation through subtitle burning. */
import { execFile, spawnSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { COVERAGE_TEST_TIMEOUT_ENV, parseCoverageTestTimeout } from '../../../../scripts/coverage-partitions.ts'
import { buildEndingClip, requireEndingEffectFits } from '../src/ending.ts'
import { subtitleBurnFilter } from '../src/delivery.ts'
import { describeCommand, MediaCommandError, runFfmpeg } from '../src/ffmpeg.ts'
import { episodePaths, shotFileName } from '../src/paths.ts'
import { requireRenderedPicturePts } from '../src/picture-clock.ts'
import { renderEpisode } from '../src/render.ts'
import { readSourceRecord, sourceRecordPathFor } from '../src/source-record.ts'

const ffmpeg = process.env.MUSE_FFMPEG_EXECUTABLE || process.env.FFMPEG_PATH || 'ffmpeg'
const ffprobe = process.env.FFPROBE_PATH || (isAbsolute(ffmpeg)
  ? join(dirname(ffmpeg), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe') : 'ffprobe')
const available = spawnSync(ffmpeg, ['-version'], { windowsHide: true, stdio: 'ignore', timeout: 10_000 }).status === 0
// Burning subtitles needs an FFmpeg built with libass. Muse ships one: both desktop builds compile
// FFmpeg 9.0.2 with --enable-libass, and CI runs that build. A host build may leave libass out, and
// then there is no `ass` filter to ask for options at all, so ask the filter rather than the version.
const assFilter = available ? spawnSync(ffmpeg, ['-hide_banner', '-h', 'filter=ass'], {
  windowsHide: true, encoding: 'utf8', timeout: 10_000,
}) : undefined
const burnsSubtitles = assFilter?.status === 0 && `${assFilter.stdout}${assFilter.stderr}`.includes('fontsdir')
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })
const testBudgetMs = parseCoverageTestTimeout(process.env[COVERAGE_TEST_TIMEOUT_ENV]) ?? 60_000
const cleanupReserveMs = 10_000

it.skipIf(!burnsSubtitles)('publishes measured absolute cuts when three 24fps pictures with short audio tails are rendered at 60fps', async ({ task, signal }) => {
  const runner = createRunner(task.timeout - cleanupReserveMs, signal)
  const project = await mkdtemp(join(tmpdir(), 'dsh-render-picture-clock-'))
  cleanups.push(async () => { await runner.dispose(); await rm(project, { recursive: true, force: true }) })
  const toolkit = { ffmpeg, ffprobe, channel: runner }
  const paths = episodePaths(project, '01')
  await Promise.all([mkdir(paths.videoDir, { recursive: true }), mkdir(dirname(paths.masterAudio), { recursive: true }),
    mkdir(dirname(paths.timeline), { recursive: true })])
  for (const [index, color] of ['red', 'lime', 'blue'].entries()) {
    await runFfmpeg(toolkit, ['-n', '-v', 'error', '-f', 'lavfi', '-i', `color=${color}:s=64x64:r=24`,
      '-frames:v', '25', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(paths.videoDir, shotFileName(index + 1))])
  }
  await runFfmpeg(toolkit, ['-n', '-v', 'error', '-f', 'lavfi', '-i', 'sine=sample_rate=48000:duration=3.168', paths.masterAudio])
  await writeFile(paths.timeline, JSON.stringify({ body_end: 3.168, delivery: {
    width: 64, height: 64, fps: 60, visual_medium: 'animation_3d',
  }, clips: [{ shot: 1, start_us: 0, duration_us: 1_056_000 }, { shot: 2, start_us: 1_056_000, duration_us: 1_056_000 },
    { shot: 3, start_us: 2_112_000, duration_us: 1_056_000 }] }))
  await writeFile(paths.subtitle, '1\n00:00:00,000 --> 00:00:00,200\nTest\n')
  const mixProfile = join(project, 'mix.json')
  await writeFile(mixProfile, JSON.stringify({ schema_version: 1, mode: 'no_bgm', original_gain: 1, music_gain: 0, analysis_window_ms: 100 }))
  const result = await renderEpisode({
    toolkit, settings: { ffmpeg, ffprobe, preferNvenc: false, masterVolume: 1, bgmVolume: 0.24,
      fontsDir: project, subtitleFontFamily: 'sans-serif', watermarkFontFamily: 'sans-serif' },
    project, episode: '01', timelinePath: paths.timeline, subtitleSrt: paths.subtitle, lastShot: 3, mixProfile,
    output: paths.output, force: false, resume: true,
  })
  const clock = (await readSourceRecord(sourceRecordPathFor(result.output)))?.delivery_inputs?.picture_clock
  expect(clock).toMatchObject({ status: 'verified_cfr', evidence: 'verified_segment_frames_and_output_pts',
    fps: 60, body_end_frame: 191, body_end_us: 3_183_333, total_frames: 191 })
  if (clock === undefined) throw new Error('The native render did not record its picture clock')
  expect(clock.clips.map(clip => clip.end_frame)).toEqual([64, 127, 191])
  await requireRenderedPicturePts(toolkit, result.output, clock)

  const pixels = join(project, 'cuts.rgb')
  const selection = [63, 64, 126, 127, 190].map(index => `eq(n,${String(index)})`).join('+')
  await runFfmpeg(toolkit, ['-n', '-v', 'error', '-i', result.output, '-an',
    '-vf', `select='${selection}',scale=1:1`, '-fps_mode', 'passthrough', '-pix_fmt', 'rgb24', '-f', 'rawvideo', pixels])
  const actual = await readFile(pixels)
  const dominant = [0, 3, 6, 9, 12].map((start) => {
    const pixel = [...actual.subarray(start, start + 3)]
    return pixel.indexOf(Math.max(...pixel))
  })
  expect(dominant).toEqual([0, 1, 1, 2, 2])
}, testBudgetMs)

it.skipIf(!available)('pads a paired PCM bed to the body sample without looping or replacing the master', async ({ task, signal }) => {
  const runner = createRunner(task.timeout - cleanupReserveMs, signal)
  const project = await mkdtemp(join(tmpdir(), 'dsh-music-tail-'))
  cleanups.push(async () => { await runner.dispose(); await rm(project, { recursive: true, force: true }) })
  const toolkit = { ffmpeg, ffprobe, channel: runner }
  const paths = episodePaths(project, '01')
  await Promise.all([mkdir(paths.videoDir, { recursive: true }), mkdir(dirname(paths.masterAudio), { recursive: true }),
    mkdir(dirname(paths.timeline), { recursive: true })])
  const bgm = join(project, 'bed.wav'), mixProfile = join(project, 'mix.json')
  const source = async (filter: string, target: string) => {
    await runFfmpeg(toolkit, ['-v', 'error', '-y', '-f', 'lavfi', '-i', filter, target])
  }
  await source('testsrc2=s=96x64:r=60:d=2', join(paths.videoDir, shotFileName(1)))
  await source('sine=sample_rate=48000:duration=2', paths.masterAudio)
  const master = await readFile(paths.masterAudio)
  const writeTimeline = (durationUs: number) => writeFile(paths.timeline, JSON.stringify({ body_end: durationUs / 1_000_000, delivery: {
    width: 96, height: 64, fps: 60, visual_medium: 'animation_3d', audio: { require_music_decision: true },
  }, clips: [{ shot: 1, start_us: 0, duration_us: durationUs }] }))
  await writeTimeline(2_000_000)
  await writeFile(paths.subtitle, '1\n00:00:00,000 --> 00:00:00,200\nTest\n')
  await writeFile(mixProfile, JSON.stringify({ schema_version: 1, mode: 'legacy', original_gain: 1,
    music_gain: 0.3, analysis_window_ms: 100 }))
  const render = () => renderEpisode({
    toolkit, settings: { ffmpeg, ffprobe, preferNvenc: false, masterVolume: 1, bgmVolume: 0.24,
      fontsDir: project, subtitleFontFamily: 'sans-serif', watermarkFontFamily: 'sans-serif' },
    project, episode: '01', timelinePath: paths.timeline, subtitleSrt: paths.subtitle, lastShot: 1, mixProfile,
    bgm, output: paths.output, force: false, resume: true,
  })
  await source('sine=frequency=1200:sample_rate=48000:duration=1.959', bgm)
  await expect(render()).rejects.toMatchObject({ code: 'RENDER_MUSIC_INCOMPLETE' })
  await source('sine=frequency=1200:sample_rate=48000:duration=1.960', bgm)
  const result = await render()
  expect(result.warnings.join(' ')).toContain('补静音')
  const pcm = join(project, 'music.pcm')
  await runFfmpeg(toolkit, ['-v', 'error', '-n', '-i', result.audio_mix?.music_stem ?? '', '-f', 's16le', pcm])
  const bytes = await readFile(pcm)
  expect(bytes.length).toBe(96_000 * 4)
  expect(bytes.subarray(93_000 * 4, 94_080 * 4).some(value => value !== 0)).toBe(true)
  expect(bytes.subarray(94_080 * 4).every(value => value === 0)).toBe(true)
  expect((await readFile(paths.masterAudio)).equals(master)).toBe(true)

  // A complete stereo bed should reach the rounded picture boundary without a silent gap.
  await writeTimeline(1_999_000)
  for (const codec of ['pcm_s16le', 'pcm_f32le']) {
    await runFfmpeg(toolkit, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=sample_rate=48000:duration=2',
      '-ac', '2', '-c:a', codec, bgm])
    const complete = await render()
    expect(complete.warnings.join(' ')).not.toContain('补静音')
    expect(complete.audio_mix?.music_stem).toBeTruthy()
    if (codec === 'pcm_s16le') {
      await runFfmpeg(toolkit, ['-v', 'error', '-y', '-i', complete.audio_mix?.music_stem ?? '', '-f', 's16le', pcm])
      const full = await readFile(pcm)
      expect(full.length).toBe(96_000 * 4)
      expect(full.subarray(95_952 * 4).some(value => value !== 0)).toBe(true)
    }
  }
}, testBudgetMs)

interface InterruptionFacts {
  timedOut: boolean
  cancelled: boolean
  killed: boolean
  signal: string | null
  errorCode: string | number | null
  exitCode: number | null
  elapsedMs: number
  timeoutMs: number
  pid: number | undefined
}

class FixtureInterruption extends Error {
  readonly stderr: string

  constructor(readonly command: string, readonly args: readonly string[], stderr: string, readonly facts: InterruptionFacts) {
    super(`Ending fixture command interrupted: ${describeCommand(command, args)}; ${JSON.stringify(facts)}; ${stderr.slice(-4000)}`)
    this.name = 'FixtureInterruption'
    this.stderr = stderr.slice(-4000)
  }
}

/** One total command budget, with every interrupted child reaped before cleanup completes. */
function createRunner(budgetMs: number, signal?: AbortSignal) {
  const deadline = performance.now() + budgetMs
  const active = new Map<ChildProcess, { closed: Promise<void>; cancel: () => void }>()
  let disposed = false
  let disposal: Promise<void> | undefined
  const dispose = () => {
    if (disposal !== undefined) return disposal
    disposed = true
    const remaining = [...active]
    for (const [, child] of remaining) child.cancel()
    disposal = Promise.all(remaining.map(([, child]) => child.closed)).then(() => undefined)
    return disposal
  }
  cleanups.push(dispose)
  const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/KEY|SECRET|TOKEN|PASSWORD/iu.test(key)))
  const run = async (command: string, args: readonly string[]) => await new Promise<{
    code: number
    stdout: string
    stderr: string
    interrupted: boolean
    signal: string | null
  }>((resolve, reject) => {
    if (disposed || signal?.aborted) throw new Error('Ending fixture already disposed or cancelled')
    const started = performance.now(), timeoutMs = Math.max(1, Math.floor(deadline - started))
    let timedOut = false, cancelled = false
    const child = execFile(command, [...args], { windowsHide: true, encoding: 'utf8', env: environment,
      maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => {
      const facts: InterruptionFacts = {
        timedOut, cancelled, killed: child.killed, signal: error?.signal ?? child.signalCode,
        errorCode: error?.code ?? null, exitCode: error === null ? 0 : typeof error.code === 'number' ? error.code : null,
        elapsedMs: Math.round(performance.now() - started), timeoutMs, pid: child.pid,
      }
      if (facts.timedOut || facts.cancelled || facts.killed || facts.signal !== null) {
        reject(new FixtureInterruption(command, args, stderr, facts))
        return
      }
      resolve({ code: error === null ? 0 : typeof error.code === 'number' ? error.code : 127, stdout, stderr,
        interrupted: error?.killed ?? false, signal: error?.signal ?? null })
    })
    const timer = setTimeout(() => { timedOut = true; child.kill() }, timeoutMs)
    const cancel = () => { cancelled = true; clearTimeout(timer); child.kill() }
    signal?.addEventListener('abort', cancel, { once: true })
    const closed = new Promise<void>((done) => { child.once('close', () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      active.delete(child)
      done()
    }) })
    active.set(child, { closed, cancel })
    if (signal?.aborted) cancel()
  })
  return { run, dispose }
}

it('reports its own child deadline through the media channel and reaps the child', async ({ signal }) => {
  const runner = createRunner(150, signal)
  const caught = await runFfmpeg({ ffmpeg: process.execPath, ffprobe: process.execPath, channel: runner },
    ['-e', 'setInterval(() => {}, 1000)']).catch((error: unknown) => error)
  expect(caught).toBeInstanceOf(FixtureInterruption)
  if (!(caught instanceof FixtureInterruption)) throw new Error('Missing fixture interruption')
  expect(caught.facts).toMatchObject({ timedOut: true, cancelled: false, killed: true })
  expect(caught.message).toContain('"signal":')
  expect(caught.message).toContain('"errorCode":')
  await runner.dispose()
  const pid = caught.facts.pid
  if (pid === undefined) throw new Error('Missing interrupted child PID')
  expect(() => process.kill(pid, 0)).toThrow()
}, testBudgetMs)

it.skipIf(!burnsSubtitles)('keeps decoded ending frames beside the audio when concat color properties change', async ({ task, signal }) => {
  const runner = createRunner(task.timeout - cleanupReserveMs, signal)
  const project = await mkdtemp(join(tmpdir(), 'dsh-ending-concat-'))
  cleanups.push(async () => { await runner.dispose(); await rm(project, { recursive: true, force: true }) })
  const command = async (args: string[]) => {
    const result = await runner.run(ffmpeg, ['-threads', '1', '-filter_threads', '1', ...args])
    expect(result.code, result.stderr).toBe(0)
    return result
  }
  const body = join(project, 'body.mp4'), ending = join(project, 'ending.mp4')
  // The real PNG/blend ending loses the BT.709 matrix tag retained by body video.
  // FFmpeg rebuilds the burn graph at this transition and resets filter-local N.
  await command(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=64x64:r=60:d=3',
    '-vf', 'setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-threads', '1', body])
  await command(['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=64x64:r=60:d=2',
    '-vf', 'setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=unknown',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-threads', '1', ending])
  const list = join(project, 'concat.txt'), base = join(project, 'base.mp4'), ass = join(project, 'display.ass')
  await writeFile(list, [body, ending].map(path => `file '${path.replaceAll('\\', '/')}'`).join('\n') + '\n')
  await command(['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', base])
  await writeFile(ass, '[Script Info]\nScriptType: v4.00+\nPlayResX: 64\nPlayResY: 64\n'
    + '[Events]\nFormat: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text\n')
  const output = join(project, 'output.mp4')
  await command(['-y', '-v', 'error', '-i', base, '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=5',
    '-t', '5', '-vf', subtitleBurnFilter(ass, project, { width: 64, height: 64, fps: 60 }),
    '-map', '0:v:0', '-map', '1:a:0', '-r', '60', '-c:v', 'libx264', '-preset', 'ultrafast', '-threads', '1',
    '-c:a', 'aac', output])
  const probed = await runner.run(ffprobe, ['-v', 'error', '-count_frames',
    '-show_entries', 'stream=codec_type,duration,nb_read_frames', '-of', 'json', output])
  expect(probed.code, probed.stderr).toBe(0)
  expect(JSON.parse(probed.stdout)).toMatchObject({ streams: [
    { codec_type: 'video', duration: '5.000000', nb_read_frames: '300' },
    { codec_type: 'audio', duration: '5.000000' },
  ] })
  const frame = join(project, 'tail.rgb')
  await command(['-y', '-v', 'error', '-ss', '4.9', '-i', output, '-frames:v', '1',
    '-vf', 'scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', frame])
  const pixels = await readFile(frame)
  expect(pixels.length).toBe(3)
  expect(pixels[2]).toBeGreaterThan(200)
  expect(pixels[0]).toBeLessThan(20)
}, testBudgetMs)

it('keeps an ordinary command failure distinct from a fixture interruption', async ({ task, signal }) => {
  const runner = createRunner(task.timeout - cleanupReserveMs, signal)
  const caught = await runFfmpeg({ ffmpeg: process.execPath, ffprobe: process.execPath, channel: runner },
    ['-e', 'process.stderr.write("ordinary fixture failure"); process.exit(7)']).catch((error: unknown) => error)
  expect(caught).toBeInstanceOf(MediaCommandError)
  expect(caught).toMatchObject({ code: 7, stderr: 'ordinary fixture failure' })
}, testBudgetMs)

it('distinguishes cancellation from expiry of the child deadline', async () => {
  const controller = new AbortController(), runner = createRunner(testBudgetMs - cleanupReserveMs, controller.signal)
  const pending = runner.run(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
    .catch((error: unknown) => error)
  controller.abort()
  expect(await pending).toMatchObject({ facts: { timedOut: false, cancelled: true, killed: true } })
}, testBudgetMs)

it.skipIf(!available)('stretches all source motion across two seconds without a repeated or black-padded second half', async ({ task, signal }) => {
  // CI already grants 90 s to this case; reserve 10 s for reporting, child exit and directory cleanup.
  const runner = createRunner(task.timeout - cleanupReserveMs, signal)
  const project = await mkdtemp(join(tmpdir(), 'dsh-ending-fit-'))
  const toolkit = { ffmpeg, ffprobe, channel: runner }
  const { run } = runner
  const cleanup = async () => { await runner.dispose(); await rm(project, { recursive: true, force: true }) }
  cleanups.push(cleanup)
  const command = async (args: string[]) => {
    const result = await run(ffmpeg, args)
    expect(result.interrupted, result.stderr).toBe(false)
    expect(result.signal, result.stderr).toBeNull()
    expect(result.code, result.stderr).toBe(0)
    return result
  }
  try {
    const source = join(project, 'effect.mp4'), base = join(project, 'base.png'), output = join(project, 'ending.mp4')
    await command(['-n', '-v', 'error', '-f', 'lavfi', '-i', 'color=white:s=64x64:r=50:d=1.02',
      '-vf', 'fade=t=in:st=0:d=1.02', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', source])
    await command(['-n', '-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=64x64:d=0.1', '-frames:v', '1', base])
    const timing = await requireEndingEffectFits(toolkit, source, 'stretch_to_window')
    expect(timing).toEqual({ fit: 'stretch_to_window', sourceDurationSeconds: 1.02, targetDurationSeconds: 2, speed: 0.51 })
    await buildEndingClip(toolkit, base, source, output, 'libx264', ['-preset', 'ultrafast'],
      { width: 64, height: 64, fps: 24 }, timing)
    const probed = await run(ffprobe, ['-v', 'error', '-show_entries', 'stream=duration,nb_frames', '-of', 'json', output])
    expect(probed.interrupted, probed.stderr).toBe(false)
    expect(probed.signal, probed.stderr).toBeNull()
    expect(probed.code, probed.stderr).toBe(0)
    expect(JSON.parse(probed.stdout)).toMatchObject({ streams: [{ duration: '2.000000', nb_frames: '48' }] })
    const means: number[] = []
    for (const start of [0.2, 0.8, 1.4, 1.8]) {
      const measured = await command(['-v', 'error', '-ss', String(start), '-i', output, '-frames:v', '1',
        '-vf', 'signalstats,metadata=mode=print:file=-', '-f', 'null', '-'])
      const match = /lavfi\.signalstats\.YAVG=([\d.]+)/u.exec(measured.stdout)
      if (match === null) throw new Error('Missing decoded brightness measurement')
      means.push(Number(match[1]))
    }
    for (let index = 1; index < means.length; index++) {
      const current = means[index], previous = means[index - 1]
      if (current === undefined || previous === undefined) throw new Error('Missing ending observation')
      expect(current - previous).toBeGreaterThan(15)
    }
  } finally {
    await cleanup()
  }
}, testBudgetMs)
