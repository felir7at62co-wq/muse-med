// The A2 edit card: speed, picture effects, music and sound effects, subtitle lines in the editor's history, and how the export renders
// them. Runs in the repository's vitest suite.
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { DEFAULT_WATERMARK, cutOf, gapsOf, placeCues, playedOf, soundsOf, timelineMsOf } from '../card/cut.ts'
import { docOf, textsOf } from '../card/episode.ts'
import { effectsOf, previewLook, speedOf } from '../card/effects.ts'
import { historyReduce } from '../../../third_party/openchatcut-card/src/editor/reducerHistory.ts'
import { activeEditorState } from '../../../third_party/openchatcut-card/src/editor/types.ts'
import { cutFrom } from '../../../apps/desktop-host/src/muse-cut-state.ts'
import { assOf, buildExportPlan, effectFilters, freezeFilter, soundFilter, tempoFilter } from '../../../apps/desktop-host/src/muse-cut-export.ts'
import { draftTextNotes } from '../../../apps/desktop-host/src/muse-cut-jianying.ts'
import { catalogTracks } from '../../../apps/desktop-host/src/muse-cut-sounds.ts'

const shots = list => list.map((ms, index) => ({ id: `s${String(index + 1)}`, ms }))
const cues = [{ id: 'c1', startMs: 500, endMs: 1500, text: '一', speaker: '周校尉' }, { id: 'c2', startMs: 5000, endMs: 6500, text: '二' }]
const episode = { number: 2, state: 'done', video: '/p/e2.mp4', shots: shots([4500, 5000, 5500]), cues }
const fonts = { subtitle: 'Zhuque', watermark: 'YaHei', dir: '/fonts' }

const reduce = (doc, ...actions) => actions.reduce((history, action) => historyReduce(history, action), { past: [], present: doc, future: [] })
const stateOf = history => activeEditorState(history.present)

test('a new episode has the picture track and empty tracks for sound effects and music, and its lines ride on the document', () => {
  const doc = docOf(episode)
  const timeline = doc.timelines[0]
  assert.deepEqual(timeline.trackOrder, ['V1', 'A2', 'A3'])
  assert.deepEqual(timeline.items.map(item => [item.id, item.track]), [['seg:s1', 'V1'], ['seg:s2', 'V1'], ['seg:s3', 'V1']])
  assert.deepEqual(doc.museCues.map(cue => cue.id), ['c1', 'c2'])
})

test('subtitle edits are steps of the editor history, and every timeline edit keeps the lines on the document', () => {
  const doc = docOf(episode)
  const edited = { ...doc, museCues: [{ ...cues[0], text: '改过' }, cues[1]] }
  const history = reduce(doc, { type: 'tl.setDoc', doc: edited }, { type: 'retime', id: 'seg:s2', durationInFrames: 60, ripple: true }, { type: 'setSpeed', id: 'seg:s3', rate: 2 })
  assert.equal(history.present.museCues[0].text, '改过', 'a retime and a speed change leave the lines alone')
  const undone = reduce(history.present, { type: 'undo' })
  assert.equal(undone.present.museCues[0].text, '改过')
  let back = history
  for (let step = 0; step < 3; step += 1) back = historyReduce(back, { type: 'undo' })
  assert.equal(back.present.museCues[0].text, '一', 'three undos take back the speed, the trim and the subtitle edit')
})

test('a segment played at another speed takes its stretch of the file in more or less time, and its lines follow', () => {
  const history = reduce(docOf(episode), { type: 'setSpeed', id: 'seg:s1', rate: 0.5 })
  const state = stateOf(history)
  const cut = cutOf(2, state, cues)
  assert.deepEqual([cut.segments[0].ms, cut.segments[0].srcOutMs, cut.segments[0].rate], [9000, 4500, 0.5])
  assert.equal(cut.segments[1].startMs, 9000, 'the next segment starts after the slowed one')
  assert.deepEqual(placeCues(cues, state).map(cue => [cue.cue, cue.startMs, cue.endMs]), [['c1', 1000, 3000], ['c2', 9500, 11000]])
  assert.deepEqual(playedOf(state)[0].rate, 0.5)
  assert.equal(speedOf(0.5), 'slow')
  assert.equal(speedOf(1), undefined)
})

test('picture effects are kept on the clip, saved with the segment, read back by the host and restored by the card', () => {
  const history = reduce(docOf(episode), { type: 'updateProps', id: 'seg:s2', patch: { effects: ['shake', 'mono', 'made-up'] } })
  const state = stateOf(history)
  assert.deepEqual(effectsOf(state.items.find(item => item.id === 'seg:s2').props), ['shake', 'mono'])
  const cut = cutOf(2, state, cues)
  assert.deepEqual(cut.segments[1].effects, ['shake', 'mono'])
  assert.equal(cut.segments[0].effects, undefined)
  const checked = cutFrom(JSON.parse(JSON.stringify(cut)))
  assert.deepEqual(checked.segments[1].effects, ['shake', 'mono'])
  assert.deepEqual(checked.cues[0].speaker, '周校尉')
  const restored = docOf({ ...episode, cut: checked }).timelines[0].items.find(item => item.id === 'seg:s2')
  assert.deepEqual(restored.props.effects, ['shake', 'mono'])
  assert.throws(() => cutFrom({ ...JSON.parse(JSON.stringify(cut)), segments: [{ ...cut.segments[0], effects: ['explode'] }] }), /effect/u)
  assert.deepEqual(previewLook(['mono', 'vignette']), { filter: 'grayscale(1)', shake: false, vignette: true })
})

test('music and sound effects on their tracks become the sounds of the cut, and a restored cut puts them back', () => {
  const add = (id, track, startFrame, durationInFrames, name) => ({ type: 'add', startFrame, item: { id, track, kind: 'audio', name, src: `/p/media/sounds/${id}.mp3`, srcInFrame: 0, durationInFrames, volume: 0.4, props: { name } } })
  const history = reduce(docOf(episode), add('bgm:1', 'A3', 0, 300, '夜行'), add('sfx:1', 'A2', 90, 30, '蛇鸣'))
  const state = stateOf(history)
  assert.deepEqual(soundsOf(state).map(sound => [sound.id, sound.kind, sound.startMs, sound.ms, sound.name]), [['bgm:1', 'bgm', 0, 10000, '夜行'], ['sfx:1', 'sfx', 3000, 1000, '蛇鸣']])
  const cut = cutFrom(JSON.parse(JSON.stringify(cutOf(2, state, cues))))
  assert.equal(cut.sounds.length, 2)
  const items = docOf({ ...episode, cut }).timelines[0].items
  assert.deepEqual(items.filter(item => item.track !== 'V1').map(item => [item.id, item.track, item.startFrame]), [['bgm:1', 'A3', 0], ['sfx:1', 'A2', 90]])
  assert.throws(() => cutFrom({ ...cut, sounds: [{ ...cut.sounds[0], kind: 'voice' }] }), /kind/u)
})

test('the export renders speed, effects and freezes, and mixes the music and sound effects under the picture', () => {
  assert.equal(tempoFilter(1), '')
  assert.equal(tempoFilter(0.5), 'atempo=0.5000,')
  assert.equal(tempoFilter(4), 'atempo=2.0000,atempo=2.0000,')
  assert.equal(tempoFilter(0.25), 'atempo=0.5000,atempo=0.5000,')
  assert.match(effectFilters(['shake', 'mono', 'vignette'], { width: 720, height: 1280, fps: 30 }), /^,crop=.*,scale=720:1280,hue=s=0,vignette=angle=PI\/4$/u)
  assert.equal(effectFilters([], { width: 720, height: 1280, fps: 30 }), '')
  assert.equal(freezeFilter(4000, 4400), ',trim=end=3.000,tpad=stop_mode=clone:stop_duration=1.400,trim=duration=4.400')
  assert.match(soundFilter({ id: 'b', kind: 'bgm', src: '/p/a.mp3', name: 'x', startMs: 2000, ms: 8000, srcInMs: 500, volume: 0.35 }),
    /^atrim=start=0\.500:duration=8\.000,asetpts=PTS-STARTPTS,volume=0\.35,afade=t=out:st=7\.200:d=0\.800,adelay=2000:all=1,aresample=48000$/u)
  const history = reduce(docOf(episode), { type: 'setSpeed', id: 'seg:s1', rate: 2 }, { type: 'updateProps', id: 'seg:s2', patch: { effects: ['freeze'] } },
    { type: 'add', startFrame: 0, item: { id: 'bgm:1', track: 'A3', kind: 'audio', name: 'm', src: '/p/media/sounds/m.mp3', srcInFrame: 0, durationInFrames: 120, volume: 0.35, props: { name: 'm' } } })
  const cut = cutOf(2, stateOf(history), cues)
  const plan = buildExportPlan(cut, { output: '/s/cut.mp4', fonts, delivery: { width: 720, height: 1280, fps: 30 } })
  const graph = plan.args[plan.args.indexOf('-filter_complex') + 1]
  assert.match(graph, /setpts=\(PTS-0\.000\/TB\)\/2,fps=30:start_time=0,/u, 'the fast segment, timed from its source start')
  assert.match(graph, /atempo=2\.0000,/u)
  assert.match(graph, /tpad=stop_mode=clone:stop_duration=1\.000,trim=duration=5\.000,trim=end_frame=150,setpts=PTS-STARTPTS\[v1\]/u, 'the frozen end of the second segment')
  assert.match(graph, /\[1:a\]atrim=start=0\.000:duration=4\.000/u, 'the music is the second input')
  assert.match(graph, /amix=inputs=2:duration=first:dropout_transition=0:normalize=0\[mix\]/u)
  assert.deepEqual(plan.args.slice(plan.args.indexOf('/p/media/sounds/m.mp3') - 3, plan.args.indexOf('/p/media/sounds/m.mp3')), ['-f', 'mp3', '-i'])
  assert.equal(plan.args[plan.args.indexOf('-map', plan.args.indexOf('-map') + 1) + 1], '[mix]')
  assert.ok(plan.notes.some(note => note.includes('快放')))
})

test('a library lists only entries it can download from its own origin with a digest to check', () => {
  const sha = 'a'.repeat(64)
  const tracks = catalogTracks({ tracks: [
    { id: '1', name: '夜行.mp3', url: 'https://lib.example/bgm/tracks/1', sha256: `sha256:${sha}`, bytes: 1000, audio_profile: { duration_seconds: 65.5 }, moods: ['calm', 'sad'] },
    { id: '2', name: 'far', url: 'https://elsewhere.example/2', sha256: sha, bytes: 10 },
    { id: '3', name: 'no digest', url: 'https://lib.example/3', bytes: 10 },
    { id: '4', name: '蛇鸣', url: 'tracks/4.wav', sha256: sha, bytes: 10, group: '动物' },
  ] }, 'https://lib.example/bgm/catalog.json')
  assert.deepEqual(tracks.map(track => [track.id, track.name, track.ms, track.tags]), [['1', '夜行', 65500, ['calm', 'sad']], ['4', '蛇鸣', undefined, ['动物']]])
  assert.equal(tracks[1].url, 'https://lib.example/bgm/tracks/4.wav')
})

test('the watermark is text on the picture: it starts as the standard mark, is edited and saved beside the lines, and an old cut keeps its switch', () => {
  assert.deepEqual(docOf(episode).museTexts, [DEFAULT_WATERMARK])
  assert.deepEqual(textsOf({ segments: [], transitions: [], cues: [], watermark: false }), [], 'a cut that turned the mark off starts without it')
  const moved = { ...DEFAULT_WATERMARK, text: 'AI 生成', x: 0.32, y: 0.08, size: 60, startMs: 2000, endMs: 9000 }
  const history = reduce(docOf(episode), { type: 'tl.setDoc', doc: { ...docOf(episode), museTexts: [moved] } })
  assert.deepEqual(history.present.museTexts, [moved])
  assert.deepEqual(historyReduce(history, { type: 'undo' }).present.museTexts, [DEFAULT_WATERMARK], 'an edit of the mark is undone like a line')
  const cut = cutFrom(JSON.parse(JSON.stringify(cutOf(2, stateOf(history), cues, { texts: [moved] }))))
  assert.deepEqual([cut.watermark, cut.texts], [true, [moved]])
  assert.equal(cutOf(2, stateOf(history), cues, { texts: [] }).watermark, false)
  assert.deepEqual(docOf({ ...episode, cut }).museTexts, [moved], 'a saved cut restores the mark as it was left')
  assert.throws(() => cutFrom({ ...cut, texts: [{ ...moved, x: 1.5 }] }), /place/u)
  assert.throws(() => cutFrom({ ...cut, texts: [{ ...moved, text: ' ' }] }), /text/u)
  assert.throws(() => cutFrom({ ...cut, texts: [{ ...moved, endMs: 1000 }] }), /end/u)
})

test('the export burns each mark where, when and how large the card put it, and the draft says it uses the standard mark', () => {
  const state = stateOf(reduce(docOf(episode)))
  const standard = assOf(cutOf(2, state, cues, { texts: [DEFAULT_WATERMARK] }), { fonts, delivery: { width: 720, height: 1280, fps: 30 } })
  assert.match(standard, /Dialogue: 1,0:00:00\.00,0:00:15\.00,Watermark,,0,0,0,,\{\\an3\\pos\(1025,1810\)\\fs44\}内容由AI生成/u)
  const moved = { ...DEFAULT_WATERMARK, text: 'AI 生成', x: 0.5, y: 0.1, size: 60, startMs: 2000, endMs: 9000 }
  const ass = assOf(cutOf(2, state, cues, { texts: [moved] }), { fonts, delivery: { width: 720, height: 1280, fps: 30 } })
  assert.match(ass, /Dialogue: 1,0:00:02\.00,0:00:09\.00,Watermark,,0,0,0,,\{\\an3\\pos\(540,192\)\\fs60\}AI 生成/u)
  assert.doesNotMatch(assOf(cutOf(2, state, cues, { texts: [] }), { fonts }), /Watermark,,/u, 'no mark when the list has none')
  assert.match(assOf(cutOf(2, state, cues), { fonts }), /内容由AI生成/u, 'a cut saved before texts keeps the fixed mark')
  assert.deepEqual(draftTextNotes(cutOf(2, state, cues, { texts: [DEFAULT_WATERMARK] })), [])
  assert.equal(draftTextNotes(cutOf(2, state, cues, { texts: [moved] })).length, 1)
})

test('a gap left on the picture track is found for its hint, and text placed on the joined clock is drawn where the picture is', () => {
  const loose = reduce(docOf(episode), { type: 'setFullState', state: { ...stateOf(reduce(docOf(episode))), museMagnet: undefined } })
  const state = stateOf(historyReduce(loose, { type: 'move', id: 'seg:s3', startFrame: 300 }))
  assert.deepEqual(gapsOf(state), [{ from: 285, to: 300 }], 'with the magnet off, moving the last clip half a second later leaves a gap before it')
  assert.equal(timelineMsOf(state, 9500), 10000, 'the joined clock skips the gap the timeline still draws')
  assert.equal(timelineMsOf(state, 1000), 1000)
  assert.deepEqual(gapsOf(stateOf(reduce(docOf(episode)))), [])
})
