/** File-based counterexamples for production checks. Inputs are geometric patterns, captions and seeded test noise. */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { copyFile, link, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as runner from '../src/muse-cut-run.ts'
import { verifyProductionMedia } from '../src/production-media.ts'
import { audioChecks, SAMPLE_RATE } from '../src/production-media-sound.ts'
import { pictureChecks, FRAME_BYTES, FRAME_RATE, FRAME_SIZE } from '../src/production-media-picture.ts'

const ffmpeg = process.env.DSH_FFMPEG_PATH ?? 'ffmpeg'
const ffprobe = process.env.DSH_FFPROBE_PATH ?? 'ffprobe'
const installed = [ffmpeg, ffprobe].every((tool) => {
  try {
    execFileSync(tool, ['-version'], { stdio: 'ignore', timeout: 5000, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } })
    return true
  } catch (error) {
    if (typeof error === 'object' && error && 'code' in error && error.code === 'ENOENT') return false
    throw error
  }
})
let root: string
beforeAll(async () => { root = await realpath(await mkdtemp(join(tmpdir(), 'production-media-'))) })
afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }) })

it('restricts the child environment only when the caller opts in', async () => {
  const args = ['-e', 'process.stdout.write(process.env.MUSE_MEDIA_TEST_FLAG ?? "hidden")']
  const limits = { timeoutMs: 4000, stdoutBytes: 50 }
  vi.stubEnv('MUSE_MEDIA_TEST_FLAG', 'inherited')
  try {
    expect((await runner.runMedia(process.execPath, args, limits)).toString()).toBe('inherited')
    expect((await runner.runMedia(process.execPath, args, { ...limits, env: {} })).toString()).toBe('hidden')
  } finally {
    vi.unstubAllEnvs()
  }
})

it('stops a child on excessive output, timeout and cancellation', async () => {
  const limits = { timeoutMs: 4000, stdoutBytes: 4 }
  await expect(runner.runMedia(process.execPath, ['-e', 'console.log("limit")'], limits)).rejects.toMatchObject({ code: 'MUSE_CUT_MEDIA_TOO_LARGE' })
  const hold = ['-e', 'setTimeout(()=>{},10000)']
  await expect(runner.runMedia(process.execPath, hold, { timeoutMs: 30 })).rejects.toMatchObject({ code: 'MUSE_CUT_MEDIA_TIMEOUT' })
  const controller = new AbortController()
  const pending = runner.runMedia(process.execPath, hold, { ...limits, signal: controller.signal })
  controller.abort()
  await expect(pending).rejects.toMatchObject({ code: 'MUSE_CUT_MEDIA_STOPPED' })
})

it.each(['https://example.invalid/a.mp4', 'file:/sample.mp4', 'custom+local:fake.mp4', '//host/media.mp4',
  '../outside.mp4', '-i https://example.invalid/a.mp4', 'playlist.m3u8'])('refuses non-workspace input %s before decoding', async (file) => {
  const call = vi.spyOn(runner, 'runMedia')
  try {
    await expect(verifyProductionMedia({ root, file })).rejects.toHaveProperty('code',
      file === '../outside.mp4' ? 'MEDIA_REVIEW_INPUT' : 'MEDIA_REVIEW_PATH')
    expect(call).not.toHaveBeenCalled()
  } finally {
    call.mockRestore()
  }
})

it('refuses linked input and stops before capture on cancellation', async () => {
  const file = join(root, 'source.mp4')
  await writeFile(file, 'fixture')
  await link(file, join(root, 'alias.mp4'))
  await expect(verifyProductionMedia({ root, file })).rejects.toMatchObject({ code: 'MEDIA_REVIEW_INPUT' })
  if (process.platform !== 'win32') {
    await symlink(file, join(root, 'symlink.mp4'))
    await expect(verifyProductionMedia({ root, file: 'symlink.mp4' })).rejects.toMatchObject({ code: 'MEDIA_REVIEW_INPUT' })
  }
  const reason = new Error('cancelled')
  await expect(verifyProductionMedia({ root, file, signal: AbortSignal.abort(reason) })).rejects.toBe(reason)
  await expect(verifyProductionMedia({ root, file, endingSeconds: -1 })).rejects.toMatchObject({ code: 'INVALID_ARGS' })
  await expect(verifyProductionMedia({ root, file, music: Array<string>(9).fill('test.wav') })).rejects.toMatchObject({ code: 'INVALID_ARGS' })
})

const subtitles = '1\n00:00:00,500 --> 00:00:01,500\nCHECK ONE\n\n2\n00:00:02,500 --> 00:00:03,500\nSECOND TEST\n'

it('distinguishes a changed, static or incomplete picture and independently validates the embedded text', () => {
  const picture = Buffer.alloc(FRAME_BYTES * FRAME_RATE * 6, 90)
  const overlay = Buffer.alloc(FRAME_BYTES * FRAME_RATE * 2)
  overlay.fill(255, 0, FRAME_BYTES * 4)
  picture.fill(255, FRAME_BYTES * FRAME_RATE * 4, FRAME_BYTES * (FRAME_RATE * 4 + 4))
  const ass = 'Dialogue: 0,0:00:00.50,0:00:01.50,Default,,0,0,0,,CHECK ONE\nDialogue: 0,0:00:02.50,0:00:03.50,Default,,0,0,0,,SECOND TEST'
  expect(pictureChecks(picture, [overlay], 4, 2, ass, 'mov_text', subtitles).map(c => c.status)).toEqual(['pass', 'pass', 'pass'])
  picture.fill(135, FRAME_BYTES * (FRAME_RATE * 4 + 4))
  expect(pictureChecks(picture, [overlay], 4, 2, subtitles, 'mov_text', subtitles.replace('ONE', 'TWO')).map(c => c.status)).toEqual(['fail', 'pass', 'fail'])
  expect(pictureChecks(picture.subarray(0, FRAME_BYTES * 20), [], 4, 2, subtitles, '', undefined).map(c => c.status)).toEqual(['fail', 'fail', 'fail'])
  expect(pictureChecks(picture, [], 4, 2, 'broken --> reference', '', undefined).at(-1)?.status).toBe('review')
  expect(pictureChecks(picture, [], 4, 2, subtitles, 'unknown', undefined).at(-1)?.status).toBe('review')
})

it('does not promote silence, repeated cues or a partial match to complete music', async () => {
  const samples = Int16Array.from({ length: SAMPLE_RATE * 2 }, (_, t) => ((t * (t + 17)) % 10000) - 5000)
  const mix = Int16Array.from([...samples, ...samples, ...samples])
  const signal = new AbortController().signal
  expect((await audioChecks(mix, [samples, samples], samples, 4, 2, signal)).at(-1)?.status).toBe('review')
  mix.fill(0, SAMPLE_RATE, SAMPLE_RATE * 5)
  expect((await audioChecks(mix, [samples], undefined, 4, 2, signal)).at(-1)?.status).toBe('fail')
  const empty = new Int16Array(SAMPLE_RATE * 2)
  expect((await audioChecks(mix, [empty], empty, 4, 2, signal)).map(c => c.status)).toEqual(['pass', 'review', 'review'])
})

it('distinguishes timed strokes from a single-frame flash and a permanent watermark', () => {
  const picture = Buffer.alloc(FRAME_BYTES * FRAME_RATE * 6, 90)
  const check = () => pictureChecks(picture, [], 4, 2, subtitles, '', undefined).at(-1)
  const mark = (index: number) => {
    for (let y = 88; y < 96; y++) {
      for (let x = 60; x < 80; x += 3) picture[index * FRAME_BYTES + y * FRAME_SIZE + x] = 230
    }
  }
  mark(8)
  mark(24)
  expect(check()?.status).toBe('review')
  for (let i = 4; i < 12; i++) {
    mark(i)
    mark(i + 16)
  }
  expect(check()?.status).toBe('review')
  expect(check()?.evidence).toContain('2 处在起、中、末均检出')
  for (let i = 0; i < 6 * FRAME_RATE; i++) mark(i)
  expect(check()?.status).toBe('review')
})

describe.skipIf(!installed)('real local MP4 capture', () => {
  const media = (...args: string[]) => execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-n', ...args],
    { cwd: root, timeout: 8000, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } })
  const input = () => ({ root, file: 'complete.mp4', ffmpeg, ffprobe, endingSeconds: 2, endingEffect: 'effect.mp4',
    endingAudio: '3.wav', music: ['1.wav', '2.wav'], expectedMusicCount: 2, subtitles: 'target.srt' })
  beforeAll(async () => {
    await writeFile(join(root, 'target.srt'), subtitles)
    for (const seed of [1, 2, 3, 4]) media('-f', 'lavfi', '-i', `anoisesrc=d=2:a=0.32:r=16000:seed=${seed}`, '-c:a', 'pcm_s16le', `${seed}.wav`)
    const base = 'color=c=0x365069:s=192x320:r=24:d=6,drawbox=x=56:y=48:w=68:h=64:color=0x87b6cc:t=fill'
    const effect = "color=black:s=192x320:r=24:d=2,drawbox=x=18:y=52:w=88:h=172:color=white:t=fill:enable='between(t,0.25,0.76)'"
    media('-f', 'lavfi', '-i', effect, '-c:v', 'mpeg4', '-q:v', '2', 'effect.mp4')
    media('-f', 'lavfi', '-i', base, '-i', 'effect.mp4', '-i', '1.wav', '-i', '2.wav', '-i', '3.wav', '-i', 'target.srt',
      '-filter_complex', '[1:v]tpad=start_duration=4:color=black[ref];[0:v][ref]blend=all_mode=screen:all_opacity=0.90:shortest=1[v];[2:a][3:a][4:a]concat=n=3:v=0:a=1[a]',
      '-map', '[v]', '-map', '[a]', '-map', '5:s', '-c:v', 'mpeg4', '-q:v', '2', '-c:s', 'mov_text', '-c:a', 'aac', '-b:a', '96k', 'complete.mp4')
    media('-f', 'lavfi', '-i', base, '-i', 'complete.mp4', '-filter_complex', '[1:a]atrim=end=3.95,apad=whole_dur=6[a]',
      '-map', '0:v', '-map', '[a]', '-c:v', 'mpeg4', '-q:v', '2', '-c:a', 'aac', '-b:a', '96k', 'missing.mp4')
  }, 20_000)

  it('binds coverage to the edit plan, including incomplete and undeclared cue lists', async () => {
    const { expectedMusicCount, ...withoutPlan } = input()
    for (const request of [withoutPlan, { ...input(), music: ['1.wav'] }, { ...input(), expectedMusicCount: 1 }]) {
      const report = await verifyProductionMedia(request)
      expect(report.status).toBe('review')
      expect(report.checks.filter(check => check.status !== 'pass').map(check => check.id)).toEqual(['music'])
    }
    const single = await verifyProductionMedia({ ...withoutPlan, music: ['1.wav'], expectedMusicCount: 1 })
    expect(single.checks.at(-1)?.status).toBe('pass')
    for (const invalid of [0, expectedMusicCount + 0.5, 9]) {
      await expect(verifyProductionMedia({ ...input(), expectedMusicCount: invalid })).rejects.toMatchObject({ code: 'INVALID_ARGS' })
    }
  }, 15_000)

  it('decodes and binds the mix, visual effect and timed captions to their bytes without sharing ambient settings', async () => {
    vi.stubEnv('MUSE_MEDIA_TEST_FLAG', 'hidden')
    const call = vi.spyOn(runner, 'runMedia')
    try {
      const report = await verifyProductionMedia(input())
      expect(report.status).toBe('pass')
      expect(report.checks).toHaveLength(7)
      expect(report.sha256).toBe(createHash('sha256').update(await readFile(join(root, 'complete.mp4'))).digest('hex'))
      expect(report.references.map(ref => ref.role)).toEqual(['subtitles', 'effect', 'sound', 'music-1', 'music-2'])
      expect(call.mock.calls.length).toBeGreaterThan(5)
      for (const [, args, bounds] of call.mock.calls) {
        expect(bounds.env).toBeDefined()
        expect(bounds.env?.MUSE_MEDIA_TEST_FLAG).toBeUndefined()
        expect(args).toContain('-protocol_whitelist')
        expect(args).toContain('file')
      }
    } finally {
      call.mockRestore()
      vi.unstubAllEnvs()
    }
  }, 15_000)

  it('detects missing visual effect, silent ending and absent captions despite valid streams', async () => {
    const report = await verifyProductionMedia({ ...input(), file: 'missing.mp4' })
    expect(report.status).toBe('fail')
    expect(report.checks.filter(c => c.status === 'fail').map(c => c.id)).toEqual(['ending-effect', 'subtitles', 'ending-audio'])
    const minimal = await verifyProductionMedia({ root, file: 'complete.mp4', ffmpeg, ffprobe })
    expect(minimal.status).toBe('review')
    expect(minimal.references).toEqual([])
    expect(minimal.checks.find(c => c.id === 'ending')).toMatchObject({ status: 'review' })
    expect(minimal.checks.some(c => c.id.startsWith('ending-'))).toBe(false)
    const body = await verifyProductionMedia({ root, file: 'missing.mp4', ffmpeg, ffprobe, endingSeconds: 0 })
    expect(body.checks.some(c => c.id.startsWith('ending'))).toBe(false)
    expect(body.checks.filter(c => c.status === 'fail')).toEqual([])
  }, 15_000)

  it('rejects reordered or different reference waveforms and a mismatched sound despite non-silent audio', async () => {
    const different = await verifyProductionMedia({ ...input(), music: ['1.wav', '4.wav'], endingAudio: '4.wav' })
    expect(different.checks.filter(c => c.status === 'fail').map(c => c.id)).toEqual(['ending-audio', 'music'])
    const reversed = await verifyProductionMedia({ ...input(), music: ['2.wav', '1.wav'] })
    const check = reversed.checks.find(c => c.id === 'music')
    expect(check?.status).toBe('fail')
    expect(check?.evidence).toContain('顺序')
  }, 15_000)

  it('invalidates an observation if the file at the same path was replaced while the decoder read its private copy', async () => {
    const file = join(root, 'changed.mp4')
    await copyFile(join(root, 'complete.mp4'), file)
    const real = runner.runMedia
    const call = vi.spyOn(runner, 'runMedia').mockImplementationOnce(async (...args) => {
      await copyFile(join(root, 'missing.mp4'), file)
      return await real(...args)
    })
    try {
      await expect(verifyProductionMedia({ ...input(), file })).rejects.toMatchObject({ code: 'MEDIA_REVIEW_CHANGED' })
    } finally {
      call.mockRestore()
    }
  }, 15_000)
})
