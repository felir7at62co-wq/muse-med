// The magnetic picture track of the edit card: clips follow one another, the clips around them make way, sound effects ride along,
// and every change stays one step of the editor's history. Runs in the repository's vitest suite.
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { gapsOf } from '../card/cut.ts'
import { MAGNET, docOf } from '../card/episode.ts'
import { historyReduce } from '../../../third_party/openchatcut-card/src/editor/reducerHistory.ts'
import { activeEditorState } from '../../../third_party/openchatcut-card/src/editor/types.ts'
import { magnetize, museMagnetPlan } from '../../../third_party/openchatcut-card/src/editor/museMagnet.ts'

const shots = list => list.map((ms, index) => ({ id: `s${String(index + 1)}`, ms }))
// Three clips of 135, 150 and 165 frames: 0–135, 135–285, 285–450.
const episode = { number: 2, state: 'done', video: '/p/e2.mp4', shots: shots([4500, 5000, 5500]), cues: [] }
const reduce = (history, ...actions) => actions.reduce((next, action) => historyReduce(next, action), history)
const start = doc => ({ past: [], present: doc, future: [] })
const stateOf = history => activeEditorState(history.present)
const placed = (state, track = 'V1') => state.items.filter(item => item.track === track).toSorted((a, b) => a.startFrame - b.startFrame).map(item => [item.id, item.startFrame, item.durationInFrames])
const sound = (id, track, startFrame, durationInFrames) => ({ type: 'add', startFrame, item: { id, track, kind: 'audio', name: id, src: `/p/media/sounds/${id}.mp3`, srcInFrame: 0, durationInFrames, volume: 1, props: { name: id } } })
const withSounds = () => reduce(start(docOf(episode)), sound('sfx:a', 'A2', 150, 20), sound('bgm:a', 'A3', 0, 450))

test('an episode opens with the picture track magnetic, its sound effects linked and its music fixed', () => {
  assert.deepEqual(docOf(episode).timelines[0].museMagnet, { track: 'V1', linked: true, fixed: ['A3'] })
  assert.equal(MAGNET.track, 'V1')
})

test('deleting a clip closes its gap, the sound effect on a later clip moves with it, the music stays, and undo brings all back at once', () => {
  const before = withSounds()
  const after = reduce(before, { type: 'remove', id: 'seg:s1' })
  assert.deepEqual(placed(stateOf(after)), [['seg:s2', 0, 150], ['seg:s3', 150, 165]])
  assert.deepEqual(placed(stateOf(after), 'A2'), [['sfx:a', 15, 20]], 'the sound effect 15 frames into the second clip is still 15 frames into it')
  assert.deepEqual(placed(stateOf(after), 'A3'), [['bgm:a', 0, 450]])
  assert.deepEqual(gapsOf(stateOf(after)), [])
  assert.deepEqual(stateOf(reduce(after, { type: 'undo' })).items, stateOf(before).items)
})

test('a clip made longer pushes the clips after it instead of being refused', () => {
  const after = reduce(start(docOf(episode)), { type: 'retime', id: 'seg:s1', durationInFrames: 140 })
  assert.deepEqual(placed(stateOf(after)), [['seg:s1', 0, 140], ['seg:s2', 140, 150], ['seg:s3', 290, 165]])
  const slower = reduce(start(docOf(episode)), { type: 'setSpeed', id: 'seg:s2', rate: 0.5 })
  assert.deepEqual(placed(stateOf(slower)).map(([id, at]) => [id, at]), [['seg:s1', 0], ['seg:s2', 135], ['seg:s3', 435]])
})

test('a clip dragged onto another changes places with it, and the drop is one step', () => {
  const state = stateOf(start(docOf(episode)))
  const drag = { id: 'seg:s3', mode: 'move', baseStart: 285, baseDur: 165, baseTrack: 'V1', deltaF: -280 }
  const plan = museMagnetPlan(state, drag, [])
  assert.deepEqual([...plan.entries()].toSorted((a, b) => a[1] - b[1]), [['seg:s3', 0], ['seg:s1', 165], ['seg:s2', 300]])
  const items = state.items.map(item => ({ ...item, startFrame: plan.get(item.id) ?? item.startFrame }))
  const after = reduce(start(docOf(episode)), { type: 'setFullState', state: { ...state, items } })
  assert.deepEqual(placed(stateOf(after)).map(([id]) => id), ['seg:s3', 'seg:s1', 'seg:s2'])
  assert.equal(after.past.length, 1)
  assert.equal(museMagnetPlan(state, { ...drag, deltaF: -10 }, []).get('seg:s3'), 285, 'a small drag leaves the clip where it was')
})

test('a trimmed clip keeps its start while the clips after it follow its new end', () => {
  const state = stateOf(start(docOf(episode)))
  const longer = museMagnetPlan(state, { id: 'seg:s2', mode: 'trim-left', baseStart: 135, baseDur: 150, baseTrack: 'V1', deltaF: -30 }, [])
  assert.deepEqual([longer.get('seg:s2'), longer.get('seg:s3')], [135, 315])
  const shorter = museMagnetPlan(state, { id: 'seg:s1', mode: 'trim-right', baseStart: 0, baseDur: 135, baseTrack: 'V1', deltaF: -35 }, [])
  assert.deepEqual([shorter.get('seg:s2'), shorter.get('seg:s3')], [100, 250])
  assert.equal(museMagnetPlan(state, { id: 'sfx', mode: 'move', baseStart: 0, baseDur: 10, baseTrack: 'A2', deltaF: 5 }, []), null)
})

test('with the magnet off gaps stay; turning it on closes them in one step; with linking off the sound effects stay put', () => {
  const loose = reduce(withSounds(), { type: 'setFullState', state: { ...stateOf(withSounds()), museMagnet: undefined } }, { type: 'remove', id: 'seg:s1' })
  assert.deepEqual(gapsOf(stateOf(loose)), [{ from: 0, to: 135 }])
  const on = reduce(loose, { type: 'setFullState', state: { ...stateOf(loose), museMagnet: MAGNET } })
  assert.deepEqual(gapsOf(stateOf(on)), [])
  assert.deepEqual(placed(stateOf(on), 'A2'), [['sfx:a', 15, 20]])
  assert.deepEqual(gapsOf(stateOf(reduce(on, { type: 'undo' }))), [{ from: 0, to: 135 }])
  const unlinked = reduce(withSounds(), { type: 'setFullState', state: { ...stateOf(withSounds()), museMagnet: { ...MAGNET, linked: false } } }, { type: 'remove', id: 'seg:s1' })
  assert.deepEqual(placed(stateOf(unlinked), 'A2'), [['sfx:a', 150, 20]])
})

test('a linked sound effect that would land on another one stays where it was', () => {
  const clip = (id, startFrame, durationInFrames, track = 'V1') => ({ id, track, startFrame, durationInFrames })
  const before = { items: [clip('a', 0, 100), clip('b', 100, 100), clip('x', 120, 30, 'A2'), clip('y', 30, 40, 'A2')], museMagnet: MAGNET }
  const after = magnetize(before, { ...before, items: before.items.filter(item => item.id !== 'a') })
  assert.deepEqual(after.items.map(item => [item.id, item.startFrame]), [['b', 0], ['x', 120], ['y', 30]], 'x would land on y at 20–50')
  assert.equal(magnetize(after, after), after, 'a closed track is left as it is')
})
