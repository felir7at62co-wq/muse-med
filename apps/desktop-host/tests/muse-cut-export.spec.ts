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
  expect(graphOf(plan.args)).toMatch(/xfade=transition=fade:duration=1\.000:offset=3\.500/u)
  expect(graphOf(plan.args)).toMatch(/acrossfade=d=1\.000/u)
  expect(plan.expectedMs).toBe(13900)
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
  await runExport(buildExportPlan(cut, { output, fonts, delivery, burn: false }), { root: dir })
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', output], { encoding: 'utf8' })) as { format: { duration: string }; streams: { codec_type: string; width?: number; height?: number }[] }
  expect(Math.abs(Number(probe.format.duration) - 13.9)).toBeLessThan(0.15)
  expect(probe.streams.map(stream => stream.codec_type).toSorted()).toEqual(['audio', 'video'])
  const video = probe.streams.find(stream => stream.codec_type === 'video')
  expect([video?.width, video?.height]).toEqual([432, 768])
})
