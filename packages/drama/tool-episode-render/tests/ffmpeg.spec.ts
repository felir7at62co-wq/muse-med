/** The external-process edge: the spawn channel, the two ffmpeg wrappers, and ffprobe parsing. */

import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import {
  captureFfmpeg,
  createFileCaptureChannel,
  createMediaToolkit,
  createSpawnChannel,
  describeCommand,
  exitCodeOf,
  concatLineOf,
  filterPathValue,
  firstStreamOfType,
  frameRateOf,
  MediaCommandError,
  probeMedia,
  runFfmpeg,
  subtitleFilterMissing,
  subtitleFilterMissingMessage,
} from '../src/ffmpeg.ts'
import type { ProcessChannel } from '../src/types.ts'
import { probeHandler, probeJson, stubChannel, type StubHandler } from './harness.ts'

const captureDirectories = vi.hoisted(() => [] as string[])
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, mkdtemp: async (...args: Parameters<typeof actual.mkdtemp>) => {
    const directory = await actual.mkdtemp(...args)
    captureDirectories.push(directory)
    return directory
  } }
})

/** Build a toolkit over a stub channel. */
function toolkit(handlers: readonly StubHandler[]) {
  return createMediaToolkit({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', channel: stubChannel(handlers).channel })
}

describe('describeCommand', () => {
  it('joins the executable and its arguments with single spaces', () => {
    expect(describeCommand('ffmpeg', ['-y', '-i', 'a b.mp4'])).toBe('ffmpeg -y -i a b.mp4')
  })
})

describe('exitCodeOf', () => {
  it('keeps the code a process reported', () => {
    expect(exitCodeOf(3)).toBe(3)
  })

  it('reports a process that ended without a code as 127', () => {
    expect(exitCodeOf(null)).toBe(127)
  })
})

describe('runFfmpeg', () => {
  it('resolves when the command succeeds', async () => {
    const channel = stubChannel([() => ({})])
    await expect(runFfmpeg(createMediaToolkit({ ffmpeg: 'f', ffprobe: 'p', channel: channel.channel }),
      ['-y'])).resolves.toBeUndefined()
    expect(channel.calls[0]).toEqual({ command: 'f', args: ['-y'] })
  })

  it('throws a MediaCommandError naming the command, the exit code, and stderr', async () => {
    const toolkitStub = toolkit([() => ({ code: 2, stderr: 'Invalid argument' })])
    const error = await runFfmpeg(toolkitStub, ['-y', '-i', 'x.mp4']).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(MediaCommandError)
    const failure = error as MediaCommandError
    expect(failure.name).toBe('MediaCommandError')
    expect(failure.code).toBe(2)
    expect(failure.command).toBe('ffmpeg')
    expect(failure.args).toEqual(['-y', '-i', 'x.mp4'])
    expect(failure.stderr).toBe('Invalid argument')
    expect(failure.message).toContain('ffmpeg -y -i x.mp4 退出码 2')
    expect(failure.message).toContain('Invalid argument')
  })
})

describe('captureFfmpeg', () => {
  it('returns the outcome without judging the exit code', async () => {
    const outcome = await captureFfmpeg(toolkit([() => ({ code: 9, stdout: 'out', stderr: 'err' })]), ['-x'])
    expect(outcome).toEqual({ code: 9, stdout: 'out', stderr: 'err' })
  })
})

describe('createSpawnChannel', () => {
  const node = process.execPath

  it('captures standard output from a real process', async () => {
    const outcome = await createSpawnChannel().run(node, ['-e', 'process.stdout.write(String(1+1))'])
    expect(outcome).toEqual({ code: 0, stdout: '2', stderr: '' })
  })

  it('reports a non-zero exit with the captured standard error', async () => {
    const outcome = await createSpawnChannel().run(node, ['-e', 'process.stderr.write(String(7));process.exit(3)'])
    expect(outcome.code).toBe(3)
    expect(outcome.stderr).toBe('7')
  })

  it('reports a missing executable as exit code 127 with the spawn error', async () => {
    const missing = join(tmpdir(), 'drama-render-no-such-binary-9f27')
    const outcome = await createSpawnChannel().run(missing, [])
    expect(outcome.code).toBe(127)
    expect(outcome.stderr.length).toBeGreaterThan(0)
  })
})

describe('createFileCaptureChannel', () => {
  const node = process.execPath

  it('does not start a process or create capture files for an already cancelled operation', async () => {
    const before = captureDirectories.length
    const stopped = Error('media operation cancelled')
    const channel = createFileCaptureChannel(AbortSignal.abort(stopped))
    await expect(channel.run(node, ['-e', 'process.exit(0)'])).rejects.toBe(stopped)
    expect(captureDirectories).toHaveLength(before)
  })

  it('captures standard output and error through files', async () => {
    const outcome = await createFileCaptureChannel().run(node, [
      '-e', "process.stdout.write('out');process.stderr.write('err')",
    ])
    expect(outcome).toEqual({ code: 0, stdout: 'out', stderr: 'err' })
  })

  it('preserves an ordinary non-zero exit and its stderr', async () => {
    const outcome = await createFileCaptureChannel().run(node, [
      '-e', "process.stderr.write('bad');process.exit(6)",
    ])
    expect(outcome).toEqual({ code: 6, stdout: '', stderr: 'bad' })
  })

  it('reports a missing executable as exit code 127', async () => {
    const missing = join(tmpdir(), 'drama-render-file-channel-no-such-binary-9f27')
    const outcome = await createFileCaptureChannel().run(missing, [])
    expect(outcome.code).toBe(127)
    expect(outcome.stderr.length).toBeGreaterThan(0)
  })

  it('removes its temporary directory after success and failure', async () => {
    const before = captureDirectories.length
    await createFileCaptureChannel().run(node, ['-e', 'process.exit(0)'])
    await createFileCaptureChannel().run(node, ['-e', 'process.exit(4)'])
    const owned = captureDirectories.slice(before)
    expect(owned).toHaveLength(2)
    for (const directory of owned) await expect(stat(directory)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('stops an already running process and removes its capture files on cancellation', async () => {
    const before = captureDirectories.length
    const stop = new AbortController()
    const reason = Error('stop owned media processing')
    const running = createFileCaptureChannel(stop.signal).run(node, [
      '-e', "process.stdout.write('ready');setInterval(() => {}, 1000)",
    ])
    try {
      await vi.waitFor(async () => {
        const directory = captureDirectories[before]
        if (directory === undefined) throw Error('Capture files not yet allocated')
        expect(await readFile(join(directory, 'stdout.txt'), 'utf8')).toBe('ready')
      }, { timeout: 5_000 })
    } finally {
      stop.abort(reason)
      await expect(running).rejects.toBe(reason)
    }
    const directory = captureDirectories[before]
    if (directory === undefined) throw Error('Missing capture directory from the test process')
    await expect(stat(directory)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('createMediaToolkit', () => {
  it('uses the file-capture channel when none is injected', () => {
    const built = createMediaToolkit({ ffmpeg: 'f', ffprobe: 'p' })
    expect(built.ffmpeg).toBe('f')
    expect(built.ffprobe).toBe('p')
    expect(built.channel).toBeDefined()
  })

  it('keeps an injected channel', () => {
    const channel: ProcessChannel = { run: async () => ({ code: 0, stdout: '', stderr: '' }) }
    expect(createMediaToolkit({ ffmpeg: 'f', ffprobe: 'p', channel }).channel).toBe(channel)
  })
})

describe('probeMedia', () => {
  it('reads streams and container facts, tolerating string and number fields', async () => {
    const file = 'C:/proj/video/02/shot_001.mp4'
    const media = await probeMedia(toolkit([
      () => ({
        stdout: JSON.stringify({
          streams: [
            { codec_type: 'video', codec_name: 'h264', width: 1440, height: '2560', avg_frame_rate: '60/1' },
            { codec_type: 'audio', codec_name: 'aac', sample_rate: 48000, channels: 2 },
            { codec_type: 'data', codec_name: 'bin_data', width: 'not-a-number' },
          ],
          format: { duration: 114.733332, size: '123', bit_rate: 8_000_000 },
        }),
      }),
    ]), file)
    expect(media.durationSeconds).toBe(114.733332)
    expect(media.sizeBytes).toBe(123)
    expect(media.bitRateBps).toBe(8_000_000)
    expect(media.streams).toHaveLength(3)
    expect(media.streams[0]).toEqual({
      codecType: 'video', codecName: 'h264', width: 1440, height: 2560, avgFrameRate: '60/1',
    })
    expect(media.streams[1]).toEqual({
      codecType: 'audio', codecName: 'aac', sampleRate: 48000, channels: 2,
    })
    expect(media.streams[2]).toEqual({ codecType: 'data', codecName: 'bin_data' })
  })

  it('reports an absent format block as zeroes', async () => {
    const media = await probeMedia(toolkit([() => ({ stdout: JSON.stringify({ streams: [] }) })]), 'x.mp4')
    expect(media).toEqual({ streams: [], durationSeconds: 0, sizeBytes: 0, bitRateBps: 0 })
  })

  it('throws a MediaCommandError when ffprobe exits non-zero', async () => {
    const error = await probeMedia(toolkit([() => ({ code: 1, stderr: 'No such file' })]), 'x.mp4')
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(MediaCommandError)
    expect((error as MediaCommandError).message).toContain('No such file')
  })

  it('fails loud when the report is not JSON', async () => {
    await expect(probeMedia(toolkit([() => ({ stdout: 'not json' })]), 'x.mp4'))
      .rejects.toThrow('没有返回 JSON')
  })

  it('fails loud when the report carries no streams array', async () => {
    await expect(probeMedia(toolkit([() => ({ stdout: '{"format":{}}' })]), 'x.mp4'))
      .rejects.toThrow('没有 streams 数组')
  })

  it('fails loud when the report is not an object at all', async () => {
    await expect(probeMedia(toolkit([() => ({ stdout: '"a string"' })]), 'x.mp4'))
      .rejects.toThrow('没有 streams 数组')
  })
})

describe('probeJson', () => {
  it('omits the audio stream when the spec declares none', () => {
    const document = JSON.parse(probeJson({ video: {}, audio: false })) as { streams: { codec_type: string }[] }
    expect(document.streams.map(stream => stream.codec_type)).toEqual(['video'])
  })
})

describe('firstStreamOfType', () => {
  it('finds the first stream of one type and reports an absent type', () => {
    const media = {
      streams: [{ codecType: 'video', codecName: 'h264' }, { codecType: 'audio', codecName: 'aac' }],
      durationSeconds: 0,
      sizeBytes: 0,
      bitRateBps: 0,
    }
    expect(firstStreamOfType(media, 'audio')?.codecName).toBe('aac')
    expect(firstStreamOfType(media, 'subtitle')).toBeUndefined()
  })
})

describe('frameRateOf', () => {
  it('divides the reported rate', () => {
    expect(frameRateOf({ codecType: 'video', codecName: 'h264', avgFrameRate: '60/1' })).toBe(60)
  })

  it('falls back to the nominal rate', () => {
    expect(frameRateOf({ codecType: 'video', codecName: 'h264', rFrameRate: '30000/1001' })).toBeCloseTo(29.97, 2)
  })

  it('reports zero for an absent stream', () => {
    expect(frameRateOf(undefined)).toBe(0)
  })

  it('reports zero when no rate field is present', () => {
    expect(frameRateOf({ codecType: 'video', codecName: 'h264' })).toBe(0)
  })

  it('reports zero for a zero denominator', () => {
    expect(frameRateOf({ codecType: 'video', codecName: 'h264', avgFrameRate: '60/0' })).toBe(0)
  })

  it('reports zero when the fields do not parse', () => {
    expect(frameRateOf({ codecType: 'video', codecName: 'h264', avgFrameRate: 'N/A' })).toBe(0)
  })
})

const haveFfmpeg = spawnSync('ffmpeg', ['-hide_banner', '-version'], { stdio: 'ignore' }).status === 0

describe('concatLineOf', () => {
  it('writes one instruction with forward slashes and an escaped quote', () => {
    expect(concatLineOf('/w/ep 01/a.mp4')).toBe("file '/w/ep 01/a.mp4'")
    expect(concatLineOf('C:\\shots\\a.mp4')).toBe("file 'C:/shots/a.mp4'")
    expect(concatLineOf("/w/Tom's drama/a.mp4")).toBe(String.raw`file '/w/Tom'\''s drama/a.mp4'`)
  })

  it('refuses a path whose line break would add an instruction of its own, or a NUL that ends the text early', () => {
    for (const path of ['/w/a\nb.mp4', '/w/a\rb.mp4', '/w/a\0b.mp4', "/w/ok.mp4\nfile '/etc/hosts'"]) {
      expect(() => concatLineOf(path), JSON.stringify(path)).toThrow(/line break or NUL/u)
    }
  })
})

describe('filterPathValue', () => {
  it('quotes a Windows path with forward slashes and an escaped drive colon', () => {
    expect(filterPathValue('C:\\Windows\\Fonts')).toBe(String.raw`'C\:/Windows/Fonts'`)
  })

  it('leaves an ordinary POSIX path as it is inside the quotes', () => {
    expect(filterPathValue('/usr/share/fonts')).toBe("'/usr/share/fonts'")
  })

  it('escapes what would end the value, the option or the filter', () => {
    expect(filterPathValue("/w/Tom's drama/x=y:z\\q ")).toBe(String.raw`'/w/Tom\'\''s drama/x\=y\:z\\q\ '`)
  })

  it.skipIf(!haveFfmpeg || process.platform === 'win32')('makes ffmpeg open the file the path names, whatever characters the folders hold', () => {
    const root = mkdtempSync(join(tmpdir(), 'filter-path-'))
    for (const name of ["Tom's drama", 'a:b', 'x,y;z[1]', 'e=f', 'back\\slash', " x',scale=8:8,", '工作间 %d']) {
      const file = join(root, name, 'v.mp4')
      mkdirSync(join(root, name))
      execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=32x32:rate=5:duration=1', '-pix_fmt', 'yuv420p', file])
      // The `movie` filter reads its file option as `ass` and `fontsdir` do; a path that broke out would open another file or add a filter.
      const run = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `movie=${filterPathValue(file)},trim=end_frame=1`, '-f', 'null', '-'], { encoding: 'utf8' })
      expect({ name, status: run.status, stderr: run.stderr.trim() }).toEqual({ name, status: 0, stderr: '' })
    }
  })
})

describe('probeHandler', () => {
  it('answers an unregistered path like a missing file', async () => {
    const channel = stubChannel([probeHandler({})])
    const outcome = await channel.channel.run('ffprobe', ['x.mp4'])
    expect(outcome.code).toBe(1)
  })
})

describe('subtitleFilterMissing', () => {
  const run = vi.fn<ProcessChannel['run']>()
  const listing = (rows: string, code = 0) => {
    run.mockReset().mockResolvedValue({ code, stdout: `Filters:\n  ------\n${rows}`, stderr: '' })
    return createMediaToolkit({ ffmpeg: '/opt/homebrew/bin/ffmpeg', ffprobe: 'ffprobe', channel: { run } })
  }
  const parse = "[AVFilterGraph @ 0x1] No option name near '/w/display.ass:fontsdir=/w/fonts'"

  it('reports a missing ass filter only when the burn failed that way and the filter list has no ass row', async () => {
    expect(await subtitleFilterMissing(listing(' .. scale             V->V       Scale the input video size.\n'), parse)).toBe(true)
    expect(run).toHaveBeenCalledWith('/opt/homebrew/bin/ffmpeg', ['-hide_banner', '-filters'])
    expect(await subtitleFilterMissing(listing(' .. scale             V->V       Scale.\n'), "No such filter: 'ass'")).toBe(true)
    expect(await subtitleFilterMissing(listing(' T. ass               V->V       Render ASS subtitles onto input video.\n'), parse)).toBe(false)
    // A filter whose name only contains "ass" is not the ass filter.
    expect(await subtitleFilterMissing(listing(' .. bass              A->A       Boost or cut lower frequencies.\n'), parse)).toBe(true)
    expect(await subtitleFilterMissing(listing('', 1), parse)).toBe(false)
    // Another failure is not checked against the filter list at all.
    expect(await subtitleFilterMissing(listing(' .. scale   V->V   Scale.\n'), 'Invalid data found when processing input')).toBe(false)
    expect(run).not.toHaveBeenCalled()
    const thrown = createMediaToolkit({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe',
      channel: { run: vi.fn(async () => { throw new Error('spawn ENOENT') }) } })
    expect(await subtitleFilterMissing(thrown, parse)).toBe(false)
  })

  it('names the FFmpeg without libass and what to use instead', () => {
    expect(subtitleFilterMissingMessage('/opt/homebrew/bin/ffmpeg'))
      .toBe('烧字幕要用 FFmpeg 的 ass 滤镜，但 /opt/homebrew/bin/ffmpeg 编译时没带 libass，没有这个滤镜。'
        + '请换一个带 libass 的 FFmpeg：用 Muse 桌面版自带的那份，或在 ffmpegPath 里指定一个带 libass 的。')
  })
})
