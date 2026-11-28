// The export command and the ASS file of a cut. Run with: node --test
// With EXPORT_SAMPLE=<folder with a0.mp4> and ffmpeg on the path it also makes a real video and measures it.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { cutOf } from '../card/cut.ts'
import { docOf } from '../card/episode.ts'
import { assOf, buildExportPlan, runExport } from '../export.ts'

const shots = list => list.map((ms, index) => ({ id: `s${String(index + 1)}`, ms }))
const episode = { number: 1, state: 'done', video: 'file:///sample/a0.mp4', shots: shots([2100, 1900, 3200, 1400, 2600, 2700]) }
const timeline = docOf(episode).timelines[0]
const ids = timeline.items.filter(item => item.track === 'V1').map(item => item.id)
const cues = [{ id: 'c1', startMs: 300, endMs: 2200, text: '你以为我不敢吗' }, { id: 'c2', startMs: 9000, endMs: 11000, text: 'a{b}\\c\nd' }]
const cutWith = transitions => cutOf(1, { fps: timeline.fps, items: timeline.items, transitions }, cues)
const fonts = { subtitle: 'Test Subtitle', watermark: 'Test Mark', dir: '/fonts' }
const delivery = { width: 432, height: 768, fps: 30 }

test('the ASS file has the renderer\'s styles, one line per subtitle piece and the watermark for the whole episode', () => {
  const ass = assOf(cutWith([]), { fonts, delivery })
  assert.match(ass, /^\[Script Info\]/u)
  assert.match(ass, /Style: Default,Test Subtitle,/u)
  assert.match(ass, /Style: Watermark,Test Mark,/u)
  assert.match(ass, /Dialogue: 0,0:00:00\.30,0:00:02\.20,Default,,0,0,0,,你以为我不敢吗/u)
  assert.match(ass, /Dialogue: 0,0:00:09\.00,0:00:11\.00,Default,,0,0,0,,a\(b\)c\\Nd/u, 'braces and backslashes cannot open an ASS override; a break becomes \\N')
  assert.match(ass, /Dialogue: 1,0:00:00\.00,0:00:13\.90,Watermark,,0,0,0,,\{\\an3\\pos\(1025,1810\)\}内容由AI生成/u)
  assert.equal(assOf({ ...cutWith([]), watermark: false }, { fonts, delivery }).includes('Watermark,,'), false)
})

test('without transitions the segments are joined by concat and the length is the sum', () => {
  const plan = buildExportPlan(cutWith([]), { output: '/out/e1.mp4', fonts, delivery, burn: false })
  const graph = plan.args[plan.args.indexOf('-filter_complex') + 1]
  assert.equal(plan.expectedMs, 13900)
  assert.equal((graph.match(/concat=n=2:v=1:a=0/gu) ?? []).length, 2)
  assert.equal(graph.includes('xfade'), false)
  assert.deepEqual(plan.args.slice(0, 4), ['-nostdin', '-hide_banner', '-y', '-i'])
  assert.equal(plan.args.filter(arg => arg === '-i').length, 1, 'one input for one source file')
  assert.deepEqual(plan.notes, [])
})

test('a transition is centred on the seam: the clip before runs on by half, the clip after starts half early, the offset is half before the seam', () => {
  const plan = buildExportPlan(cutWith([{ id: 't', type: 'cross-dissolve', durationInFrames: 30, outgoingItemId: ids[0], incomingItemId: ids[1] }]), { output: '/out/e1.mp4', fonts, delivery, burn: false })
  const graph = plan.args[plan.args.indexOf('-filter_complex') + 1]
  assert.match(graph, /\[0:v\]trim=start=0\.000:end=4\.500/u, 'the first segment: 0 to 4.0 s of the file, plus 0.5 s')
  assert.match(graph, /\[0:v\]trim=start=3\.500:end=8\.600/u, 'the second starts 0.5 s early and ends where its segment ends')
  assert.match(graph, /xfade=transition=fade:duration=1\.000:offset=3\.500/u)
  assert.match(graph, /acrossfade=d=1\.000/u)
  assert.equal(plan.expectedMs, 13900)
})

test('a segment that starts at the beginning of the file holds its first frame for the part that is missing', () => {
  const plan = buildExportPlan(cutWith([{ id: 't', type: 'flash', durationInFrames: 15, outgoingItemId: 'none', incomingItemId: ids[0] }]), { output: '/out/e1.mp4', fonts, delivery, burn: false })
  assert.equal(plan.args[plan.args.indexOf('-filter_complex') + 1].includes('xfade'), false, 'a transition without a segment before it is left out')
  const withFirst = buildExportPlan(cutWith([{ id: 't', type: 'flash', durationInFrames: 15, outgoingItemId: ids[0], incomingItemId: ids[1] }]), { output: '/out/e1.mp4', fonts, delivery, burn: false })
  assert.match(withFirst.args[withFirst.args.indexOf('-filter_complex') + 1], /fadewhite/u)
})

test('an approximate or fallback transition is named in the notes', () => {
  const plan = buildExportPlan(cutWith([{ id: 't', type: 'page-curl', durationInFrames: 15, outgoingItemId: ids[0], incomingItemId: ids[1] }, { id: 'u', type: 'whip-pan', durationInFrames: 15, outgoingItemId: ids[1], incomingItemId: ids[2], direction: 'right' }]), { output: '/out/e1.mp4', fonts, delivery, burn: false })
  assert.deepEqual(plan.notes, ['page-curl: rendered as a dissolve (fade)', 'whip-pan: approximated (slideright)'])
})

test('burning adds the renderer\'s subtitle filter on the joined picture', () => {
  const plan = buildExportPlan(cutWith([]), { output: '/out/e1.mp4', fonts, delivery })
  const graph = plan.args[plan.args.indexOf('-filter_complex') + 1]
  assert.match(graph, /ass='\/out\/e1\.mp4\.ass':fontsdir='\/fonts'/u)
  assert.equal(plan.assPath, '/out/e1.mp4.ass')
})

const sample = process.env['EXPORT_SAMPLE']
test('a real export of a cut with two transitions is as long as the cut and has picture and sound', { skip: sample === undefined || !existsSync(join(sample ?? '', 'a0.mp4')) }, async () => {
  const src = join(sample ?? '', 'a0.mp4')
  const real = { ...episode, video: src }
  const doc = docOf(real).timelines[0]
  const v = doc.items.filter(item => item.track === 'V1').map(item => item.id)
  const cut = cutOf(1, { fps: doc.fps, items: doc.items, transitions: [{ id: 't1', type: 'cross-dissolve', durationInFrames: 15, outgoingItemId: v[0], incomingItemId: v[1] }, { id: 't2', type: 'whip-pan', durationInFrames: 12, outgoingItemId: v[1], incomingItemId: v[2], direction: 'left' }] }, cues)
  const dir = mkdtempSync(join(tmpdir(), 'muse-cut-export-'))
  const output = join(dir, 'e1.mp4')
  await runExport(buildExportPlan(cut, { output, fonts, delivery, burn: false }))
  const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', output], { encoding: 'utf8' }))
  const seconds = Number(probe.format.duration)
  assert.ok(Math.abs(seconds - 13.9) < 0.15, `duration ${String(seconds)}`)
  assert.deepEqual(probe.streams.map(s => s.codec_type).toSorted(), ['audio', 'video'])
  assert.deepEqual([probe.streams.find(s => s.codec_type === 'video').width, probe.streams.find(s => s.codec_type === 'video').height], [432, 768])
})
