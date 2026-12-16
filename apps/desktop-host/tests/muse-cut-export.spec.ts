/** The export command and the ASS file of an edited episode. With EXPORT_SAMPLE=<folder with a0.mp4> and ffmpeg it also exports. */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { assOf, buildExportPlan, runExport, xfadeOf } from '../src/muse-cut-export.ts'
import type { CutState, CutTransition } from '../src/muse-cut-state.ts'

const fonts = { subtitle: 'Test Subtitle', watermark: 'Test Mark', dir: '/fonts' }
const delivery = { width: 432, height: 768, fps: 30 }

/** Three segments of 4.0, 4.6 and 5.3 s cut from one file, with two subtitle lines. */
function cutWith(transitions: readonly CutTransition[], src = '/p/a0.mp4'): CutState {
  const segment = (id: string, from: number, ms: number, volume = 1) => ({
    id, segment: id, src, srcInMs: from, srcOutMs: from + ms, episodeFromMs: from, startMs: from, ms, volume,
  })
  const cues = [{ id: 'c1', startMs: 300, endMs: 2200, text: '你以为我不敢吗' }, { id: 'c2', startMs: 9000, endMs: 11000, text: 'a{b}\\c\nd' }]
  return {
    version: 1, episode: 1, fps: 30, watermark: true, totalMs: 13900,
    segments: [segment('seg:s1', 0, 4000), segment('seg:s3', 4000, 4600), segment('seg:s5', 8600, 5300)],
    transitions, cues, timelineCues: cues.map(cue => ({ cue: cue.id, startMs: cue.startMs, endMs: cue.endMs, text: cue.text })),
  }
}

const seam = (type: string, ms: number, from: string, to: string, xfade: string, fit: CutTransition['fit'] = 'exact', direction: CutTransition['direction'] = 'left'): CutTransition => ({ type, ms, direction, from, to, xfade, fit })
const graphOf = (args: readonly string[]): string => args[args.indexOf('-filter_complex') + 1] ?? ''

it('the ASS file has the renderer\'s styles, one line per subtitle piece and the watermark for the whole episode', () => {
  const ass = assOf(cutWith([]), { fonts, delivery })
  expect(ass).toMatch(/^\[Script Info\]/u)
  expect(ass).toMatch(/Style: Default,Test Subtitle,/u)
  expect(ass).toMatch(/Style: Watermark,Test Mark,/u)
  expect(ass).toMatch(/Dialogue: 0,0:00:00\.30,0:00:02\.20,Default,,0,0,0,,你以为我不敢吗/u)
  // Braces and backslashes cannot open an ASS override; a line break becomes \N.
  expect(ass).toMatch(/Dialogue: 0,0:00:09\.00,0:00:11\.00,Default,,0,0,0,,a\(b\)c\\Nd/u)
  expect(ass).toMatch(/Dialogue: 1,0:00:00\.00,0:00:13\.90,Watermark,,0,0,0,,\{\\an3\\pos\(1025,1810\)\}内容由AI生成/u)
  expect(assOf({ ...cutWith([]), watermark: false }, { fonts, delivery })).not.toContain('Watermark,,')
})

it('places an older cut’s enabled mark on the canvas in portrait and landscape without changing explicit text', () => {
  const portrait = { width: 432, height: 768, fps: 24 }
  const landscape = { width: 854, height: 480, fps: 24 }
  const oldCut = cutWith([])
  expect(assOf(oldCut, { fonts, delivery: portrait })).toContain('{\\an3\\pos(1025,1810)}内容由AI生成')
  const horizontal = assOf(oldCut, { fonts, delivery: landscape })
  expect(horizontal).toContain('PlayResX: 1922\nPlayResY: 1080')
  expect(horizontal).toContain('{\\an3\\pos(1824,1018)}内容由AI生成')
  expect(assOf({ ...oldCut, watermark: false }, { fonts, delivery: landscape })).not.toContain('Watermark,,')
  expect(assOf({ ...oldCut, texts: [] }, { fonts, delivery: landscape })).not.toContain('Watermark,,')
  const moved = { id: 'my-mark', kind: 'watermark' as const, text: 'my mark', startMs: 1000, endMs: 3000, x: 0.25, y: 0.75, size: 44 }
  const custom = assOf({ ...oldCut, watermark: false, texts: [moved] }, { fonts, delivery: landscape })
  expect(custom).toContain('0:00:01.00,0:00:03.00,Watermark,,0,0,0,,{\\an3\\pos(481,810)\\fs44}my mark')
  expect(custom).not.toContain('内容由AI生成')
})

it('a subtitle line can neither start a new line of the ASS file nor cut it short', () => {
  const tricky = { ...cutWith([]), timelineCues: [{ cue: 'c1', startMs: 0, endMs: 1000, text: 'a\rStyle: X\r\nb\u0000c\td\u001b' }] }
  const ass = assOf(tricky, { fonts, delivery })
  expect(ass).toContain('Default,,0,0,0,,a\\NStyle: X\\Nbc d\n')
  expect(ass).not.toMatch(/[\r\u0000\u001b]/u)
  expect(ass.trimEnd().split('\n').at(-1)).toMatch(/^Dialogue: 1,.*Watermark/u)
})

it('without transitions the segments are joined by concat and the length is the sum', () => {
  const plan = buildExportPlan(cutWith([]), { output: '/out/e1.mp4', fonts, delivery, burn: false })
  expect(plan.expectedMs).toBe(13900)
  expect(graphOf(plan.args).match(/concat=n=2:v=1:a=0/gu)).toHaveLength(2)
  expect(graphOf(plan.args)).not.toContain('xfade')
  expect(plan.args.slice(0, 8)).toEqual(['-nostdin', '-hide_banner', '-n', '-protocol_whitelist', 'file', '-f', 'mov', '-i'])
  expect(plan.args.filter(arg => arg === '-i')).toHaveLength(1)
  expect(plan.notes).toEqual([])
})

it('the xfade name comes from the type and direction, never from the file, so nothing can be put into the filter', () => {
  const hostile = { ...seam('whip-pan', 500, 'seg:s1', 'seg:s3', 'fade,metadata=mode=print:file=/tmp/x', 'approximate', 'right') }
  const graph = graphOf(buildExportPlan(cutWith([hostile]), { output: '/out/e1.mp4', fonts, delivery, burn: false }).args)
  expect(graph).toContain('xfade=transition=slideright:')
  expect(graph).not.toContain('metadata')
  const unknown = graphOf(buildExportPlan(cutWith([seam('something', 500, 'seg:s1', 'seg:s3', 'x')]), { output: '/out/e1.mp4', fonts, delivery, burn: false }).args)
  expect(unknown).toContain('xfade=transition=fade:')
  // A type named after a property every object has is no table entry either.
  for (const type of ['toString', 'valueOf', '__proto__', 'constructor']) expect(xfadeOf({ type, direction: 'left' })).toBe('fade')
  expect(xfadeOf({ type: 'clean-line-wipe', direction: 'up' })).toBe('wipeup')
  expect(xfadeOf({ type: 'circle-wipe', direction: 'left' })).toBe('circleopen')
})

it('the volume of a segment is kept between 0 and 4', () => {
  const loud = { ...cutWith([]), segments: cutWith([]).segments.map(segment => ({ ...segment, volume: 1e21 })) }
  expect(graphOf(buildExportPlan(loud, { output: '/out/e1.mp4', fonts, delivery, burn: false }).args)).toContain('volume=4')
})

it('a transition is centred on the seam: the clip before runs on by half, the clip after starts half early', () => {
  const plan = buildExportPlan(cutWith([seam('cross-dissolve', 1000, 'seg:s1', 'seg:s3', 'fade')]), { output: '/out/e1.mp4', fonts, delivery, burn: false })
  expect(graphOf(plan.args)).toMatch(/\[0:v\]trim=start=0\.000:end=4\.500/u)
  expect(graphOf(plan.args)).toMatch(/\[0:v\]trim=start=3\.500:end=8\.600/u)
  expect(graphOf(plan.args)).toMatch(/xfade=transition=fade:duration=1\.0+:offset=3\.50+/u)
  expect(graphOf(plan.args)).toMatch(/acrossfade=d=1\.000/u)
  expect(plan.expectedMs).toBe(13900)
})

it('every segment comes out exactly as long as the cut says, holding the last frame when its file ends early', () => {
  const graph = graphOf(buildExportPlan(cutWith([]), { output: '/out/e1.mp4', fonts, delivery, burn: false }).args)
  // The picture and the sound are padded by the whole length of the segment, then cut to it.
  expect(graph).toContain('[0:v]trim=start=4.000:end=8.600,setpts=PTS-4.000/TB,fps=30:start_time=0,'
    + 'tpad=start_mode=clone:start_duration=0.000:stop_mode=clone:stop_duration=4.600,trim=duration=4.600,')
  expect(graph).toContain('[0:a]atrim=start=4.000:end=8.600,asetpts=PTS-4.000/TB,aresample=48000:async=1:first_pts=0,adelay=0:all=1,apad=pad_dur=4.600,atrim=duration=4.600,')
})

it('names a segment whose file is shorter than the cut, and refuses one that starts after the end of its file', () => {
  const lengths = new Map([['/p/a0.mp4', 12_000]])
  const plan = buildExportPlan(cutWith([]), { output: '/out/e1.mp4', fonts, delivery, burn: false, sourceMs: lengths })
  expect(plan.notes).toEqual(['第 3 段的视频比剪辑短 1.9 秒，这段最后停在最后一帧'])
  expect(plan.expectedMs).toBe(13900)
  expect(buildExportPlan(cutWith([]), { output: '/out/e1.mp4', fonts, delivery, burn: false, sourceMs: new Map([['/p/a0.mp4', 13_900]]) }).notes).toEqual([])
  expect(() => buildExportPlan(cutWith([]), { output: '/out/e1.mp4', fonts, delivery, burn: false, sourceMs: new Map([['/p/a0.mp4', 8_000]]) })).toThrow(/第 3 段从它的视频结束以后开始/)
})

it('a transition that does not join two neighbours in the cut is left out', () => {
  const lone = buildExportPlan(cutWith([seam('flash', 500, 'seg:s5', 'seg:s1', 'fadewhite')]), { output: '/out/e1.mp4', fonts, delivery, burn: false })
  expect(graphOf(lone.args)).not.toContain('xfade')
  const joined = buildExportPlan(cutWith([seam('flash', 500, 'seg:s1', 'seg:s3', 'fadewhite')]), { output: '/out/e1.mp4', fonts, delivery, burn: false })
  expect(graphOf(joined.args)).toMatch(/fadewhite/u)
})

it('an approximate or fallback transition is named in the notes', () => {
  const plan = buildExportPlan(cutWith([
    seam('page-curl', 500, 'seg:s1', 'seg:s3', 'fade', 'fallback'),
    seam('whip-pan', 500, 'seg:s3', 'seg:s5', 'slideright', 'approximate', 'right'),
  ]), { output: '/out/e1.mp4', fonts, delivery, burn: false })
  expect(plan.notes).toEqual(['page-curl: rendered as a dissolve (fade)', 'whip-pan: approximated (slideright)'])
})

it('a plain cut before a transition is given the same timebase on both sides, or ffmpeg refuses the xfade', () => {
  const cut = cutWith([seam('cross-dissolve', 500, 'seg:s3', 'seg:s5', 'fade')])
  const graph = graphOf(buildExportPlan(cut, { output: '/out/e1.mp4', fonts, delivery, burn: false }).args)
  // The second seam is a concat, the third an xfade: the joined picture sits on ffmpeg's default timebase while a clip is on 1/fps.
  expect(graph).toContain('concat=n=2:v=1:a=0[m1]')
  expect(graph).toMatch(/\[m1\]settb=1\/30\[x2a\];\[v2\]settb=1\/30\[x2b\];\[x2a\]\[x2b\]xfade=transition=fade/u)
})

const haveFfmpeg = ((): boolean => {
  try { execFileSync('ffmpeg', ['-hide_banner', '-version'], { stdio: 'pipe' }); return true } catch { return false }
})()

it.skipIf(!haveFfmpeg || process.platform === 'win32')('a real export of a plain cut followed by an xfade makes the video', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'muse-cut-mixed-'))
  const source = join(dir, 'a0.mp4')
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=216x384:rate=15:duration=6',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', source])
  const output = join(dir, 'e1.mp4')
  const cut = cutWith([seam('cross-dissolve', 400, 'seg:s3', 'seg:s5', 'fade')], source)
  const plan = buildExportPlan(cut, { output, fonts, delivery: { width: 216, height: 384, fps: 15 }, burn: false })
  await runExport(plan, { timeoutMs: 120_000 })
  const probed = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', output], { encoding: 'utf8' })
  const probe = JSON.parse(probed) as { format: { duration: string }; streams: { codec_type: string }[] }
  expect(Math.abs(Number(probe.format.duration) - 13.9)).toBeLessThan(0.2)
  expect(probe.streams.map(stream => stream.codec_type).toSorted()).toEqual(['audio', 'video'])
})

it('burning adds the renderer\'s subtitle filter on the joined picture', () => {
  const plan = buildExportPlan(cutWith([]), { output: '/out/e1.mp4', fonts, delivery })
  expect(graphOf(plan.args)).toMatch(/ass='\/out\/e1\.mp4\.ass':fontsdir='\/fonts'/u)
  expect(plan.assPath).toBe('/out/e1.mp4.ass')
})

const sample = process.env['EXPORT_SAMPLE']
it.skipIf(sample === undefined || !existsSync(join(sample, 'a0.mp4')))('a real export of a cut with two transitions is as long as the cut and has picture and sound', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'muse-cut-export-'))
  const output = join(dir, 'e1.mp4')
  const cut = cutWith([seam('cross-dissolve', 500, 'seg:s1', 'seg:s3', 'fade'), seam('whip-pan', 400, 'seg:s3', 'seg:s5', 'slideleft', 'approximate')], join(sample ?? '', 'a0.mp4'))
  await runExport(buildExportPlan(cut, { output, fonts, delivery, burn: false }), { timeoutMs: 120_000 })
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', output], { encoding: 'utf8' })) as { format: { duration: string }; streams: { codec_type: string; width?: number; height?: number }[] }
  expect(Math.abs(Number(probe.format.duration) - 13.9)).toBeLessThan(0.15)
  expect(probe.streams.map(stream => stream.codec_type).toSorted()).toEqual(['audio', 'video'])
  const video = probe.streams.find(stream => stream.codec_type === 'video')
  expect([video?.width, video?.height]).toEqual([432, 768])
})
