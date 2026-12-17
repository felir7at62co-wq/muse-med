/** `verify`: the delivery verdict, the two detection passes, and the subtitle bounds. */

import { mkdir, readFile, rm, rmdir, symlink } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { fileSha256 } from '../src/cache.ts'
import { sourceRecordPathFor, type DeliverySourceRecord } from '../src/source-record.ts'
import { createMediaToolkit } from '../src/ffmpeg.ts'
import { NO_MEDIA } from '../src/report.ts'
import { resolveSettings } from '../src/index.ts'
import type { MediaFacts, SubtitleCue } from '../src/types.ts'
import {
  decodeAt,
  decodeChecks,
  decodeProbePoints,
  deliveryChecks,
  detectBlackSegments,
  detectSilenceSegments,
  parseBlackSegments,
  parseSilenceSegments,
  subtitleChecks,
  verifyEpisode,
} from '../src/verify.ts'
import {
  cleanup, decodeHandler, isProbe, outputPath, probeHandler, probeJson, srtDocument, stubChannel, tempProject,
  timelineJson, writePlaceholder, type ProbeSpec, type StubHandler,
} from './harness.ts'

const temporary: string[] = []

afterEach(async () => {
  await Promise.all(temporary.splice(0).map(async (dir) => { await cleanup(dir) }))
})

/** Build a toolkit over a stub channel. */
function toolkit(handlers: readonly StubHandler[]) {
  return createMediaToolkit({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', channel: stubChannel(handlers).channel })
}

/** The delivered file's measured facts, all inside the delivery specification. */
function goodMedia(overrides: Partial<MediaFacts> = {}): MediaFacts {
  return {
    durationSeconds: 116.733332,
    sizeBytes: 400_000_000,
    bitrateBps: 27_000_000,
    videoCodec: 'h264',
    width: 1440,
    height: 2560,
    fps: 60,
    hasAudio: true,
    audioCodec: 'aac',
    audioSampleRate: 48_000,
    ...overrides,
  }
}

/** One cue at the given boundaries. */
function cue(index: number, startSeconds: number, endSeconds: number): SubtitleCue {
  return { index, startSeconds, endSeconds, text: '台词' }
}

/** The blackdetect log for one closed stretch. */
function blackLog(start: number, end: number, duration: number): string {
  return `[blackdetect @ 0x1] black_start:${String(start)} black_end:${String(end)} black_duration:${String(duration)}\n`
}

describe('deliveryChecks', () => {
  it('passes a delivery that meets the specification', () => {
    const checks = deliveryChecks(goodMedia(), 116.733332)
    expect(checks.map(check => check.id)).toEqual(['duration', 'video_stream', 'frame_rate', 'audio_stream', 'bitrate_floor'])
    expect(checks.every(check => check.ok)).toBe(true)
    expect(checks.every(check => check.fix === '')).toBe(true)
    expect(checks[0]?.detail).toBe('实测 116.733332s，应为 116.733332s，差 0.000000s')
  })

  it('fails a duration that drifts past the tolerance', () => {
    const [duration] = deliveryChecks(goodMedia(), 116)
    expect(duration?.ok).toBe(false)
    expect(duration?.fix).toContain('重跑 render')
  })

  it('fails a picture outside the delivery geometry', () => {
    const [, geometry] = deliveryChecks(goodMedia({ width: 1080, height: 1920 }), 116.733332)
    expect(geometry?.ok).toBe(false)
    expect(geometry?.detail).toBe('实测 1080x1920 h264')
  })

  it('fails a non-H.264 delivery', () => {
    const [, geometry] = deliveryChecks(goodMedia({ videoCodec: 'hevc' }), 116.733332)
    expect(geometry?.ok).toBe(false)
  })

  it('fails a frame rate outside the delivery rate', () => {
    const [, , fps] = deliveryChecks(goodMedia({ fps: 30 }), 116.733332)
    expect(fps?.ok).toBe(false)
    expect(fps?.fix).toContain('fps=60')
  })

  it('fails a delivery with no audio stream', () => {
    const [, , , audio] = deliveryChecks(goodMedia({ hasAudio: false }), 116.733332)
    expect(audio?.ok).toBe(false)
    expect(audio?.detail).toBe('实测 音轨=缺失')
  })

  it('fails an audio track that is not 48 kHz AAC', () => {
    const [, , , audio] = deliveryChecks(goodMedia({ audioSampleRate: 32_000 }), 116.733332)
    expect(audio?.ok).toBe(false)
    expect(audio?.detail).toBe('实测 音轨=aac 32000Hz')
  })

  it('fails a delivery below the bitrate floor', () => {
    const [, , , , bitrate] = deliveryChecks(goodMedia({ bitrateBps: 4_000_000 }), 116.733332)
    expect(bitrate?.ok).toBe(false)
    expect(bitrate?.detail).toBe('实测 4.000 Mbps，下限 4.6 Mbps')
  })
})

describe('decodeProbePoints', () => {
  it('samples the head, the middle, and just inside the tail', () => {
    const points = decodeProbePoints(116.733332)
    expect(points.map(point => point.label)).toEqual(['首', '中', '尾'])
    expect(points[0]?.seconds).toBeCloseTo(0.05, 6)
    expect(points[1]?.seconds).toBeCloseTo(116.733332 / 2, 6)
    expect(points[2]?.seconds).toBeCloseTo(116.633332, 6)
  })

  it('never seeks before the file start', () => {
    expect(decodeProbePoints(0)).toEqual([
      { label: '首', seconds: 0 },
      { label: '中', seconds: 0 },
      { label: '尾', seconds: 0 },
    ])
  })
})

describe('decodeAt', () => {
  it('retains an empty diagnostic when a decoder exits without stderr', async () => {
    const result = await decodeAt(toolkit([() => ({ code: 2, stderr: '' })]), 'out.mp4', { label: '首', seconds: 0 })
    expect(result).toMatchObject({ frames: 0, error: '' })
  })
  it('seeks, decodes one frame, and counts what the decoder produced', async () => {
    const channel = stubChannel([decodeHandler(2)])
    const probe = await decodeAt(
      createMediaToolkit({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', channel: channel.channel }),
      'out.mp4', { label: '尾', seconds: 116.633332 })
    expect(probe.frames).toBe(2)
    expect(probe.error).toBe('')
    expect(channel.calls[0]?.args).toEqual([
      '-v', 'info', '-ss', '116.633', '-i', 'out.mp4', '-frames:v', '1', '-vf', 'showinfo', '-an', '-f', 'null', '-',
    ])
  })

  it('reports the decoder diagnostic when the command itself fails', async () => {
    const probe = await decodeAt(toolkit([decodeHandler(0, 1)]), 'out.mp4', { label: '尾', seconds: 10 })
    expect(probe.frames).toBe(0)
    expect(probe.error).toBe('Invalid NAL unit size')
  })
})

describe('decodeChecks', () => {
  it('includes the failed decoder diagnostic in each sampled position', async () => {
    const [check] = await decodeChecks(toolkit([decodeHandler(0, 1)]), 'out.mp4', 1)
    expect(check?.ok).toBe(false)
    expect(check?.detail).toContain('（Invalid NAL unit size）')
  })
  it('passes a file that decodes at every sampled position', async () => {
    const [check] = await decodeChecks(toolkit([decodeHandler(2), () => ({})]), 'out.mp4', 116.733332)
    expect(check?.id).toBe('decode_probe')
    expect(check?.ok).toBe(true)
    expect(check?.detail).toBe('首 0.050s 解出 2 帧；中 58.367s 解出 2 帧；尾 116.633s 解出 2 帧；全片音画解码通过')
    expect(check?.fix).toBe('')
  })

  it('rejects corrupt AAC even when every sampled picture decodes', async () => {
    const [check] = await decodeChecks(toolkit([
      decodeHandler(),
      call => call.args.includes('-xerror') && call.args.includes('0:a:0')
        ? { code: 1, stderr: '[aac] Number of scalefactor bands in group exceeds limit\n' }
        : undefined,
    ]), 'out.mp4', 102.842)
    expect(check?.ok).toBe(false)
    expect(check?.detail).toContain('Number of scalefactor bands')
  })

  it('rejects a silent nonzero full decoder exit even when sampled pictures decode', async () => {
    const [check] = await decodeChecks(toolkit([decodeHandler(),
      call => call.args.includes('-xerror') ? { code: 1, stderr: '' } : undefined,
    ]), 'out.mp4', 102.842)
    expect(check?.ok).toBe(false)
    expect(check?.detail).toContain('退出码 1')
  })

  it('fails a file whose container describes more picture than it decodes', async () => {
    // The reported failure: duration, frame rate, and bitrate all read normal, and a
    // seek past the real end exits 0 with nothing decoded.
    const [check] = await decodeChecks(toolkit([decodeHandler(0)]), 'out.mp4', 116.733332)
    expect(check?.ok).toBe(false)
    expect(check?.severity).toBe('failure')
    expect(check?.detail).toContain('尾 116.633s 解出 0 帧')
    expect(check?.fix).toContain('setpts')
  })
})

describe('parseBlackSegments', () => {
  it('reads a closed stretch', () => {
    expect(parseBlackSegments(blackLog(0, 2.5, 2.5), 100)).toEqual([{ startSeconds: 0, durationSeconds: 2.5 }])
  })

  it('closes a stretch that is still black when the file ends', () => {
    expect(parseBlackSegments('[blackdetect @ 0x1] black_start:98.5\n', 100))
      .toEqual([{ startSeconds: 98.5, durationSeconds: 1.5 }])
  })

  it('reports nothing for a log without black frames', () => {
    expect(parseBlackSegments('frame= 840 fps=60\n', 100)).toEqual([])
  })
})

describe('parseSilenceSegments', () => {
  it('pairs a start line with its duration line', () => {
    const log = '[silencedetect @ 0x1] silence_start: 0\n'
      + '[silencedetect @ 0x1] silence_end: 4.5 | silence_duration: 4.5\n'
    expect(parseSilenceSegments(log, 100)).toEqual([{ startSeconds: 0, durationSeconds: 4.5 }])
  })

  it('closes a stretch the file never ends', () => {
    expect(parseSilenceSegments('[silencedetect @ 0x1] silence_start: 97\n', 100))
      .toEqual([{ startSeconds: 97, durationSeconds: 3 }])
  })

  it('ignores a duration line that follows no start', () => {
    expect(parseSilenceSegments('[silencedetect @ 0x1] silence_end: 4 | silence_duration: 4\n', 100)).toEqual([])
  })

  it('reports nothing for a log without silence', () => {
    expect(parseSilenceSegments('size=N/A time=00:01:56.73\n', 100)).toEqual([])
  })
})

describe('detectBlackSegments', () => {
  it('runs the detection pass and reads its log', async () => {
    const channel = stubChannel([() => ({ stderr: blackLog(10, 12, 2) })])
    const segments = await detectBlackSegments(
      createMediaToolkit({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', channel: channel.channel }), 'out.mp4', 116)
    expect(segments).toEqual([{ startSeconds: 10, durationSeconds: 2 }])
    expect(channel.calls[0]?.args).toEqual([
      '-v', 'info', '-i', 'out.mp4', '-vf', 'blackdetect=d=0.1:pix_th=0.1', '-an', '-f', 'null', '-',
    ])
  })

  it('fails loud when the detection pass itself fails', async () => {
    await expect(detectBlackSegments(toolkit([() => ({ code: 1, stderr: 'Invalid data' })]), 'out.mp4', 116))
      .rejects.toThrow('黑帧检测失败')
  })
})

describe('detectSilenceSegments', () => {
  it('runs the detection pass and reads its log', async () => {
    const channel = stubChannel([() => ({ stderr: '[silencedetect @ 0x1] silence_end: 4 | silence_duration: 4\n' })])
    const segments = await detectSilenceSegments(
      createMediaToolkit({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', channel: channel.channel }), 'out.mp4', 116)
    expect(segments).toEqual([])
    expect(channel.calls[0]?.args).toEqual([
      '-v', 'info', '-i', 'out.mp4', '-af', 'silencedetect=noise=-50dB:d=1', '-vn', '-f', 'null', '-',
    ])
  })

  it('fails loud when the detection pass itself fails', async () => {
    await expect(detectSilenceSegments(toolkit([() => ({ code: 1, stderr: 'Invalid data' })]), 'out.mp4', 116))
      .rejects.toThrow('静音检测失败')
  })
})

describe('subtitleChecks', () => {
  it('accepts cues inside the picture and reports an empty subtitle as a warning', () => {
    const [bounds, present] = subtitleChecks([cue(1, 1, 2)], 114.733332, 116.733332)
    expect(bounds?.ok).toBe(true)
    expect(bounds?.detail).toBe('1 条字幕都在 0–114.733s 之内')
    expect(present?.severity).toBe('warning')
    expect(present?.ok).toBe(true)

    const [emptyBounds, emptyPresent] = subtitleChecks([], 114.733332, 116.733332)
    expect(emptyBounds?.ok).toBe(true)
    expect(emptyBounds?.detail).toBe('0 条字幕都在 0–114.733s 之内')
    expect(emptyPresent?.ok).toBe(false)
    expect(emptyPresent?.fix).toContain('没有任何 cue')
  })

  it('fails a cue that runs into the ending', () => {
    const [bounds] = subtitleChecks([cue(2, 114, 115.5)], 114.733332, 116.733332)
    expect(bounds?.ok).toBe(false)
    expect(bounds?.detail).toBe('第 2 条 114.000–115.500s')
    expect(bounds?.fix).toContain('body_end')
  })

  it('fails a cue that ends after the delivered file', () => {
    const [bounds] = subtitleChecks([cue(1, 1, 2)], 1, 1.5)
    expect(bounds?.ok).toBe(false)
  })

  it('fails a cue with a negative start', () => {
    const [bounds] = subtitleChecks([cue(1, -1, 2)], 114.733332, 116.733332)
    expect(bounds?.ok).toBe(false)
  })

  it('fails a cue whose end precedes its start', () => {
    const [bounds] = subtitleChecks([cue(1, 5, 4)], 114.733332, 116.733332)
    expect(bounds?.ok).toBe(false)
  })
})

describe('NO_MEDIA', () => {
  it('is the empty measurement every non-measuring method reports', () => {
    expect(NO_MEDIA).toEqual({
      durationSeconds: 0, sizeBytes: 0, bitrateBps: 0, videoCodec: '', width: 0, height: 0, fps: 0,
      hasAudio: false, audioCodec: '', audioSampleRate: 0,
    })
  })
})

describe('verifyEpisode', () => {
  /** Build a delivered file plus the timeline and subtitle that describe it. */
  async function delivered(): Promise<{ project: string; output: string; timeline: string; subtitle: string }> {
    const project = await tempProject()
    temporary.push(project)
    const output = join(project, 'export', 'ep02.mp4')
    const timeline = join(project, 'editing', '02-timeline.json')
    const subtitle = join(project, 'editing', '02.srt')
    await writePlaceholder(output, 'delivered')
    await writePlaceholder(timeline, timelineJson([
      { shot: 1, startUs: 0, durationUs: 5_050_000 },
      { shot: 2, startUs: 5_050_000, durationUs: 109_683_332 },
    ], 114.733332))
    await writePlaceholder(subtitle, srtDocument([{ start: '00:00:01,680', end: '00:00:03,580', text: '台词' }]))
    // A delivery normally carries the record its render wrote; without it every check
    // below is answering about a file nobody can prove was the one reviewed.
    await writePlaceholder(sourceRecordPathFor(output), JSON.stringify({
      version: 1, episode: '02', rendered_at: new Date().toISOString(),
      output: { path: output, sha256: await fileSha256(output), size_bytes: 9,
        duration_seconds: 116.733332 },
      inputs: ['sha256:shot-1'], encoder: 'libx264', checks: [],
    }))
    return { project, output, timeline, subtitle }
  }

  async function pictureDelivery(configured = true) {
    const files = await delivered()
    const first = join(files.project, 'video', '02', 'shot_001.mp4')
    const second = join(files.project, 'video', '02', 'shot_002.mp4')
    await writePlaceholder(first, 'first prepared body shot')
    await writePlaceholder(second, 'second prepared body shot')
    if (configured) await writePlaceholder(join(files.project, 'project_config.json'), JSON.stringify({
      project_bible: { delivery: { min_source_short_edge_px: 1080 } },
    }))
    const recordPath = sourceRecordPathFor(files.output)
    const record = JSON.parse(await readFile(recordPath, 'utf8')) as DeliverySourceRecord
    const videos = [{ shot: 1, sha256: await fileSha256(first) }, { shot: 2, sha256: await fileSha256(second) }]
    const writeRecord = async (selections: unknown = videos, episode = '02') => {
      await writePlaceholder(recordPath, JSON.stringify({ ...record, episode,
        delivery_inputs: { timeline_sha256: await fileSha256(files.timeline), videos: selections },
      }))
    }
    await writeRecord()
    const verify = async (firstProbe: ProbeSpec = { video: { width: 1080, height: 1918 } },
      beforeProbe?: StubHandler, episode = '02') => {
      const media = stubChannel([
        ...(beforeProbe === undefined ? [] : [beforeProbe]),
        probeHandler({ [files.output]: { durationSeconds: 116.733332, video: {}, audio: {} },
          [first]: firstProbe, [second]: { video: { width: 1080, height: 1918 } } }),
        decodeHandler(), () => ({}),
      ])
      const report = await verifyEpisode({
        toolkit: createMediaToolkit({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', channel: media.channel }),
        settings: resolveSettings({}), project: files.project, episode,
        output: files.output, timelinePath: files.timeline, subtitleSrt: files.subtitle,
      })
      return { report, check: report.checks.find(check => check.id === 'source_picture_resolution'),
        probes: media.calls.filter(isProbe).map(outputPath) }
    }
    return { ...files, first, second, recordPath, videos, writeRecord, verify }
  }

  it.each([{ width: 480, height: 854, ok: false }, { width: 1080, height: 1918, ok: true }])(
    'reports $width×$height for a bound source independently of the 1440×2560 export', async ({ width, height, ok }) => {
      const f = await pictureDelivery()
      const { report, check, probes } = await f.verify({ video: { width, height } })
      expect(report.ok).toBe(true)
      expect(report.media).toMatchObject({ width: 1440, height: 2560 })
      expect(check).toMatchObject({ severity: 'warning', ok })
      expect(check?.detail).toContain(`镜头 1 ${width}×${height}`)
      expect(check?.detail).toContain('镜头 2 1080×1918')
      expect(check?.detail).toContain('短边目标 1080')
      expect(probes).toEqual([f.output, f.first, f.second])
    })

  it('omits the source picture check for an unconfigured project even when the receipt has digests', async () => {
    const f = await pictureDelivery(false)
    const { report, check, probes } = await f.verify()
    expect(report.ok).toBe(true)
    expect(check).toBeUndefined()
    expect(probes).toEqual([f.output])
  })

  it.each(['missing', 'different episode', 'bad shape', 'wrong number', 'duplicate', 'invalid requested episode'] as const)(
    'reports unverified source dimensions without probing when the output binding is %s', async (variant) => {
      const f = await pictureDelivery()
      let episode = '02'
      if (variant === 'missing') await rm(f.recordPath)
      if (variant === 'different episode') await f.writeRecord(f.videos, '03')
      if (variant === 'bad shape') await f.writeRecord({ videos: f.videos })
      if (variant === 'wrong number') await f.writeRecord([f.videos[0]])
      if (variant === 'duplicate') await f.writeRecord([f.videos[0], f.videos[0]])
      if (variant === 'invalid requested episode') {
        episode = '../02'
        await f.writeRecord(f.videos, episode)
      }
      const { report, check, probes } = await f.verify(undefined, undefined, episode)
      expect(report.ok).toBe(variant !== 'different episode')
      expect(check).toMatchObject({ severity: 'warning', ok: false })
      expect(check?.detail).toContain('镜头 1 尺寸未核实')
      expect(check?.detail).toContain('镜头 2 尺寸未核实')
      expect(probes).toEqual([f.output])
    })

  it.each(['missing', 'hash changed', 'directory', 'other shot', 'no picture', 'changes during probe'] as const)(
    'reports the individually unverified source when the prepared shot is %s', async (variant) => {
      const f = await pictureDelivery()
      if (variant === 'missing') await rm(f.first)
      if (variant === 'hash changed') await writePlaceholder(f.first, 'different bytes at the same path')
      if (variant === 'directory') {
        await rm(f.first)
        await mkdir(f.first)
      }
      if (variant === 'other shot') await f.writeRecord([{ ...f.videos[0], shot: 99 }, f.videos[1]])
      const changing: StubHandler | undefined = variant === 'changes during probe' ? call =>
        isProbe(call) && outputPath(call) === f.first ? { stdout: probeJson({ video: { width: 1080, height: 1918 } }),
          after: () => writePlaceholder(f.first, 'replaced while ffprobe ran') } : undefined : undefined
      const { report, check, probes } = await f.verify(variant === 'no picture' ? { audio: {} } : undefined, changing)
      expect(report.ok).toBe(true)
      expect(check).toMatchObject({ severity: 'warning', ok: false })
      expect(check?.detail).toContain('镜头 1 尺寸未核实')
      expect(check?.detail).toContain('镜头 2 1080×1918')
      const inspectedFirst = variant === 'no picture' || variant === 'changes during probe'
      expect(probes).toEqual([f.output, ...(inspectedFirst ? [f.first] : []), f.second])
    })

  it('does not probe a prepared path redirected into another episode even if bytes match', async () => {
    const f = await pictureDelivery()
    const otherEpisode = join(f.project, 'video', '03')
    const prepared = dirname(f.first)
    for (const source of [f.first, f.second]) {
      await writePlaceholder(join(otherEpisode, basename(source)), await readFile(source, 'utf8'))
    }
    await rm(f.first)
    await rm(f.second)
    await rmdir(prepared)
    await symlink(otherEpisode, prepared, 'junction')
    const { check, probes } = await f.verify()
    expect(check).toMatchObject({ severity: 'warning', ok: false })
    expect(check?.detail).toContain('镜头 1 尺寸未核实')
    expect(probes).toEqual([f.output])
  })

  it.each(['animation_3d', 'photorealistic'] as const)('verifies duration and geometry using a %s snapshot', async (visualMedium) => {
    const files = await delivered()
    const document = JSON.parse(await readFile(files.timeline, 'utf8')) as Record<string, unknown>
    await writePlaceholder(files.timeline, JSON.stringify({ ...document,
      delivery: { visual_medium: visualMedium, width: 1920, height: 1080, fps: 30 } }))
    const report = await verifyEpisode({
      toolkit: toolkit([probeHandler({ [files.output]: { durationSeconds: 114.733332,
        video: { width: 1920, height: 1080, fps: 30 }, audio: {} } }), decodeHandler(), () => ({})]),
      settings: resolveSettings({}), project: files.project, episode: '02',
      output: files.output, timelinePath: files.timeline, subtitleSrt: files.subtitle,
    })
    expect(report.expected_duration_seconds).toBe(visualMedium === 'animation_3d' ? 114.733332 : 116.733332)
    expect(report.checks.find(check => check.id === 'duration')?.ok).toBe(visualMedium === 'animation_3d')
    expect(report.checks.find(check => check.id === 'video_stream')?.ok).toBe(true)
    expect(report.checks.find(check => check.id === 'frame_rate')?.ok).toBe(true)
    expect(report.warnings).toEqual([])
  })

  it.each(['output', 'other', 'corrupt'] as const)('reports a %s ban decision without deleting the delivery', async (kind) => {
    const files = await delivered()
    const { runDramaVideo } = await import('../src/video.ts')
    if (kind === 'corrupt') await writePlaceholder(join(files.project, 'video-bans.json'), '{broken')
    else {
      const video = kind === 'output' ? files.output : join(files.project, 'unused.mp4')
      if (kind === 'other') await writePlaceholder(video, 'unused source')
      await runDramaVideo({ method: 'ban', project: files.project, video, labels: ['字幕错误'] })
    }
    const report = await verifyEpisode({
      toolkit: toolkit([probeHandler({ [files.output]: { durationSeconds: 116.733332, video: {}, audio: {} } }),
        decodeHandler(), () => ({})]),
      settings: resolveSettings({ fontsDir: '' }), project: files.project, episode: '02',
      output: files.output, timelinePath: files.timeline, subtitleSrt: files.subtitle,
    })
    const check = report.checks.find(row => row.id === 'video_bans')
    expect(check?.ok).toBe(kind === 'other')
    expect(check?.detail).toContain(kind === 'output' ? '输出版本已禁用' : kind === 'other' ? '未命中禁用 SHA256' : '禁用清单损坏')
    expect(await readFile(files.output, 'utf8')).toBe('delivered')
  })

  it('warns when the delivery carries no record of what was rendered and checked', async () => {
    const files = await delivered()
    await rm(sourceRecordPathFor(files.output))
    const report = await verifyEpisode({
      toolkit: toolkit([
        probeHandler({ [files.output]: { durationSeconds: 116.733332, video: {}, audio: {} } }),
        decodeHandler(),
        () => ({}),
      ]),
      settings: resolveSettings({ fontsDir: '' }),
      project: files.project, episode: '02', output: files.output, timelinePath: files.timeline, subtitleSrt: files.subtitle,
    })
    const check = report.checks.find(item => item.id === 'output_source_record')
    expect(check).toMatchObject({ ok: false, severity: 'warning' })
    expect(report.ok).toBe(true)
    expect(check?.detail).toContain('没有来源清单')
    expect(report.warnings.join(' ')).toContain('无法证明当前文件就是当初检查过的那个')
  })

  it.each(['episode', 'path'] as const)('rejects a receipt for a different %s even when the output bytes match', async (field) => {
    const files = await delivered()
    const receipt = sourceRecordPathFor(files.output)
    const stored = JSON.parse(await readFile(receipt, 'utf8')) as { episode: string; output: { path: string; sha256: string } }
    if (field === 'episode') stored.episode = '03'
    else stored.output.path = join(files.project, 'export', 'different-output.mp4')
    await writePlaceholder(receipt, JSON.stringify(stored))
    const report = await verifyEpisode({
      toolkit: toolkit([probeHandler({ [files.output]: { durationSeconds: 116.733332, video: {}, audio: {} } }),
        decodeHandler(), () => ({})]),
      settings: resolveSettings({ fontsDir: '' }), project: files.project, episode: '02',
      output: files.output, timelinePath: files.timeline, subtitleSrt: files.subtitle,
    })
    expect(report.ok).toBe(false)
    const check = report.checks.find(item => item.id === 'output_source_record')
    expect(check).toMatchObject({ ok: false, severity: 'failure' })
    expect(check?.detail).toContain(field === 'episode' ? '集号' : '输出路径')
    expect(await fileSha256(files.output)).toBe(stored.output.sha256)
  })

  it.each(['legacy', 'relative', 'episode-less', 'normalized'] as const)('preserves %s path compatibility when the bytes match', async (variant) => {
    const files = await delivered()
    const receipt = sourceRecordPathFor(files.output)
    const stored = JSON.parse(await readFile(receipt, 'utf8')) as { episode: string; output: { path?: string } }
    if (variant === 'legacy') delete stored.output.path
    else if (variant === 'relative') stored.output.path = 'export/02.mp4'
    else if (variant === 'episode-less') stored.episode = ''
    else stored.output.path = `${dirname(files.output)}${sep}.${sep}${basename(files.output)}`
    await writePlaceholder(receipt, JSON.stringify(stored))
    const report = await verifyEpisode({
      toolkit: toolkit([probeHandler({ [files.output]: { durationSeconds: 116.733332, video: {}, audio: {} } }),
        decodeHandler(), () => ({})]),
      settings: resolveSettings({ fontsDir: '' }), project: files.project, episode: '02',
      output: files.output, timelinePath: files.timeline, subtitleSrt: files.subtitle,
    })
    expect(report.ok).toBe(true)
    expect(report.checks.find(item => item.id === 'output_source_record')).toMatchObject({
      ok: variant === 'normalized', severity: variant === 'normalized' ? 'failure' : 'warning',
    })
  })

  it('fails a delivery whose bytes changed after its record was written', async () => {
    const files = await delivered()
    // The same path now holds different bytes. Every technical check below still
    // passes, so only the digest comparison can say that the review is stale.
    await writePlaceholder(files.output, 'replaced after the record')
    const report = await verifyEpisode({
      toolkit: toolkit([
        probeHandler({ [files.output]: { durationSeconds: 116.733332, video: {}, audio: {} } }),
        decodeHandler(),
        () => ({}),
      ]),
      settings: resolveSettings({ fontsDir: '' }),
      project: files.project, episode: '02', output: files.output, timelinePath: files.timeline, subtitleSrt: files.subtitle,
    })
    const check = report.checks.find(item => item.id === 'output_source_record')
    expect(check?.ok).toBe(false)
    expect(report.failures.join(' ')).toContain('output_source_record')
    expect(report.failures.join(' ')).toContain('已经被换过')
  })

  it('reports banned copied selections without claiming historical output identity or deleting output', async () => {
    const files = await delivered()
    const { runDramaVideo } = await import('../src/video.ts')
    const source = join(files.project, 'video', '02', 'shot_001.mp4')
    await writePlaceholder(source, 'banned copy')
    await runDramaVideo({ method: 'ban', project: files.project, video: source, labels: ['人物对调'], reason: '用户明确禁用' })
    const report = await verifyEpisode({
      toolkit: toolkit([
        probeHandler({ [files.output]: { durationSeconds: 116.733332, video: {}, audio: {} } }),
        decodeHandler(),
        () => ({}),
      ]),
      settings: resolveSettings({ fontsDir: '' }),
      project: files.project, episode: '02', output: files.output, timelinePath: files.timeline, subtitleSrt: files.subtitle,
    })
    expect(report.ok).toBe(false)
    const banCheck = report.checks.find(check => check.id === 'video_bans')
    expect(banCheck?.ok).toBe(false)
    expect(banCheck?.detail).toContain('当前选片含禁用素材')
    expect(report.failures.join(' ')).toContain('人物对调')
    expect(report.not_checked).toContain('output_source_mapping')
    expect(report.written).toEqual([])
    expect(await readFile(files.output, 'utf8')).toBe('delivered')
  })

  it.each([
    { start: 0, duration: 114.083332, ok: false, label: 'audio lost before body end' },
    { start: 0.250, duration: 116.483332, ok: false, label: 'audio shifted late with the same end' },
    { start: 0, duration: 116.733332 - 1024 / 48_000, ok: true, label: 'one AAC frame shorter' },
    { start: 0, duration: 114.733332, ok: true, label: 'intentional silent ending' },
  ])('checks actual stream times for $label', async ({ start, duration, ok }) => {
    const files = await delivered()
    const report = await verifyEpisode({
      toolkit: toolkit([
        probeHandler({
          [files.output]: {
            durationSeconds: 116.733332, sizeBytes: 400_000_000, bitRateBps: 27_000_000,
            video: { startSeconds: 0, durationSeconds: 116.733332 },
            audio: { startSeconds: start, durationSeconds: duration },
          },
        }),
        decodeHandler(),
        () => ({}),
      ]),
      settings: resolveSettings({}),
      project: files.project, episode: '02', output: files.output, timelinePath: files.timeline, subtitleSrt: files.subtitle,
    })
    expect(report.checks.find(check => check.id === 'av_stream_clock')).toMatchObject({ ok, severity: 'failure' })
    expect(report.ok).toBe(ok)
  })

  it('reports every check and passes a delivery that meets the specification', async () => {
    const files = await delivered()
    const report = await verifyEpisode({
      toolkit: toolkit([
        probeHandler({
          [files.output]: {
            durationSeconds: 116.733332, sizeBytes: 400_000_000, bitRateBps: 27_000_000, video: {}, audio: {},
          },
        }),
        decodeHandler(2),
        () => ({ stderr: '' }),
      ]),
      settings: resolveSettings({}),
      project: files.project,
      episode: '02',
      output: files.output,
      timelinePath: files.timeline,
      subtitleSrt: files.subtitle,
    })
    expect(report.ok).toBe(true)
    expect(report.checks.map(check => check.id)).toEqual([
      'duration', 'video_stream', 'frame_rate', 'audio_stream', 'bitrate_floor', 'decode_probe',
      'black_frames', 'fade_to_black', 'silence', 'long_pauses', 'subtitle_bounds', 'subtitle_present',
      'output_source_record',
    ])
    expect(report.failures).toEqual([])
    expect(report.warnings[0]).toContain('未设置 visual_medium')
    expect(report.clips.map(clip => clip.source)).toEqual(['', ''])
    expect(report.clips[0]).toMatchObject({ shot: 1, start_us: 0, duration_us: 5_050_000 })
    expect(report.body_end_seconds).toBe(114.733332)
    expect(report.expected_duration_seconds).toBe(116.733332)
    expect(report.media).toEqual({
      duration_seconds: 116.733332,
      size_bytes: 400_000_000,
      bitrate_bps: 27_000_000,
      video_codec: 'h264',
      width: 1440,
      height: 2560,
      fps: 60,
      has_audio: true,
      audio_codec: 'aac',
      audio_sample_rate: 48000,
    })
    expect(report.summary).toEqual({ shots: 2, encoded: 0, reused: 0, checks: 13, failed_checks: 0, warnings: 1 })
    expect(report.written).toEqual([])
    expect(report.log_path).toBe('')
  })

  it('reports a black hole, a silent stretch, and a cue past the picture with their repairs', async () => {
    const files = await delivered()
    await writePlaceholder(files.subtitle, srtDocument([{ start: '00:01:54,000', end: '00:01:56,000', text: '越界' }]))
    const report = await verifyEpisode({
      toolkit: toolkit([
        probeHandler({ [files.output]: { durationSeconds: 100, sizeBytes: 1, bitRateBps: 1_000_000, video: { width: 1080, height: 1920, fps: 30 }, audio: { codec: 'mp3', sampleRate: 44100 } } }),
        decodeHandler(),
        call => call.args.some(argument => argument.startsWith('blackdetect'))
          ? { stderr: blackLog(10, 12, 2) }
          : undefined,
        call => call.args.some(argument => argument.startsWith('silencedetect'))
          ? { stderr: '[silencedetect @ 0x1] silence_start: 0\n[silencedetect @ 0x1] silence_end: 5 | silence_duration: 5\n' }
          : {},
      ]),
      settings: resolveSettings({}),
      project: files.project,
      episode: '02',
      output: files.output,
      timelinePath: files.timeline,
      subtitleSrt: files.subtitle,
    })
    expect(report.ok).toBe(false)
    expect(report.failures.map(failure => failure.split(':')[0])).toEqual([
      'duration', 'video_stream', 'frame_rate', 'audio_stream', 'bitrate_floor', 'black_frames', 'silence', 'subtitle_bounds',
    ])
    expect(report.checks.find(check => check.id === 'black_frames')?.detail).toBe('10.000s 起持续 2.000s')
    expect(report.checks.find(check => check.id === 'silence')?.detail).toBe('0.000s 起持续 5.000s')
    expect(report.checks.find(check => check.id === 'subtitle_bounds')?.detail).toBe('第 1 条 114.000–116.000s')
    expect(report.checks.find(check => check.id === 'fade_to_black')?.ok).toBe(false)
    expect(report.checks.find(check => check.id === 'long_pauses')?.ok).toBe(false)
  })

  it('reports a file with no video and no audio stream at all', async () => {
    const files = await delivered()
    const report = await verifyEpisode({
      toolkit: toolkit([
        probeHandler({ [files.output]: { durationSeconds: 0, sizeBytes: 0, bitRateBps: 0, video: undefined, audio: false } }),
        () => ({ stderr: '' }),
      ]),
      settings: resolveSettings({}),
      project: files.project,
      episode: '02',
      output: files.output,
      timelinePath: files.timeline,
      subtitleSrt: files.subtitle,
    })
    expect(report.media).toEqual({
      duration_seconds: 0,
      size_bytes: 0,
      bitrate_bps: 0,
      video_codec: '',
      width: 0,
      height: 0,
      fps: 0,
      has_audio: false,
      audio_codec: '',
      audio_sample_rate: 0,
    })
    expect(report.ok).toBe(false)
    expect(report.failures.map(failure => failure.split(':')[0])).toContain('video_stream')
    // A file with no picture cannot answer the decode probe either, and the check
    // reports that rather than treating an empty stream list as "nothing to decode".
    expect(report.checks.find(check => check.id === 'decode_probe')?.ok).toBe(false)
  })
})
