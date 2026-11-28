// The state of an edited episode and the transitions Muse renders itself. Run with: node --test
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { baseSegmentId, cutOf, episodeFromMs, placeCues, playedOf } from '../card/cut.ts'
import { docOf } from '../card/episode.ts'
import { TRANSITIONS, lookAt, offeredTransitions, xfadeFor } from '../card/transitions.ts'

const shots = list => list.map((ms, index) => ({ id: `s${String(index + 1)}`, ms }))
const episode = { number: 3, state: 'done', video: 'file:///e3.mp4', shots: shots([2000, 2500, 5000, 1000, 1500, 3000]) }
const stateOf = (extra = {}) => { const timeline = docOf(episode).timelines[0]; return { fps: timeline.fps, items: timeline.items, transitions: [], ...extra } }
const cues = [{ id: 'c1', startMs: 500, endMs: 1500, text: '一' }, { id: 'c2', startMs: 5000, endMs: 6500, text: '二' }, { id: 'c3', startMs: 10000, endMs: 11000, text: '三' }]

test('every OpenChatCut visual transition type is mapped, and the card offers only what Muse renders itself', () => {
  const types = ['cross-dissolve', 'dip-to-black', 'soft-wipe', 'whip-pan', 'flash', 'luma-blend', 'page-curl', 'rack-focus', 'organic-dissolve', 'impact-shake', 'anticipation-zoom', 'clean-line-wipe', 'circle-wipe', 'radial-blur', 'glitch-cut', 'dip-to-color', 'custom-shader']
  for (const type of types) assert.ok(TRANSITIONS[type], type)
  const offered = offeredTransitions().map(([type]) => type)
  assert.deepEqual(offered.toSorted(), types.filter(type => TRANSITIONS[type].fit !== 'fallback').toSorted())
  assert.equal(offered.length, 12)
  for (const type of types.filter(t => TRANSITIONS[t].fit !== 'exact')) assert.ok(TRANSITIONS[type].drops, `${type} says what it loses`)
})

test('a type maps to its xfade name, by direction where it has one, and an unknown type falls back to a dissolve', () => {
  assert.deepEqual(xfadeFor('cross-dissolve'), { name: 'fade', fit: 'exact' })
  assert.equal(xfadeFor('whip-pan', 'right').name, 'slideright')
  assert.equal(xfadeFor('clean-line-wipe', 'up').name, 'wipeup')
  assert.equal(xfadeFor('soft-wipe').name, 'smoothleft')
  assert.deepEqual([xfadeFor('page-curl').name, xfadeFor('page-curl').fit], ['fade', 'fallback'])
  assert.equal(xfadeFor('something-new').name, 'fade')
})

test('the preview look moves from the outgoing picture to the incoming one', () => {
  assert.deepEqual(lookAt('fade', 0).incoming, { opacity: '0' })
  assert.deepEqual(lookAt('fade', 1).incoming, { opacity: '1' })
  assert.equal(lookAt('wipeleft', 0).incoming.clipPath, 'inset(0 0 0 100%)', 'nothing of the incoming picture yet')
  assert.equal(lookAt('wipeleft', 1).incoming.clipPath, 'inset(0 0 0 0%)', 'all of it at the end')
  const dip = lookAt('fadeblack', 0.5)
  assert.deepEqual([dip.outgoing.opacity, dip.incoming.opacity, dip.backdrop], ['0', '0', '#000'])
  assert.equal(lookAt('slideleft', 0).incoming.transform, 'translateX(100%)')
  assert.equal(lookAt('slideleft', 1).outgoing.transform, 'translateX(-100%)')
  assert.equal(lookAt('circleopen', 1).incoming.clipPath, 'circle(75% at 50% 50%)')
})

test('what the preview plays follows the clips and carries the transition into each', () => {
  const state = stateOf()
  const ids = state.items.filter(item => item.track === 'V1').map(item => item.id)
  const withTransition = { ...state, transitions: [{ id: 't1', type: 'flash', durationInFrames: 12, outgoingItemId: ids[0], incomingItemId: ids[1] }] }
  const played = playedOf(withTransition)
  assert.deepEqual(played.map(p => [p.id, p.fromMs, p.ms]), [['seg:s1', 0, 4500], ['seg:s3', 4500, 5000], ['seg:s4', 9500, 5500]])
  assert.equal(played[0].transition, undefined)
  assert.deepEqual(played[1].transition, { xfade: 'fadewhite', ms: 400 })
})

test('subtitle lines stay on their picture when the clips are untouched', () => {
  assert.deepEqual(placeCues(cues, stateOf()).map(c => [c.cue, c.startMs, c.endMs]), [['c1', 500, 1500], ['c2', 5000, 6500], ['c3', 10000, 11000]])
})

test('deleting a clip removes its lines and moves the later ones earlier', () => {
  const state = stateOf()
  const first = state.items.find(item => item.id === 'seg:s1')
  const removed = { ...state, items: state.items.filter(item => item.id !== 'seg:s1' && item.id !== 'seg:s1~a').map(item => ({ ...item, startFrame: item.startFrame - first.durationInFrames })) }
  assert.deepEqual(placeCues(cues, removed).map(c => [c.cue, c.startMs]), [['c2', 500], ['c3', 5500]])
})

test('moving a clip moves its lines with it', () => {
  const state = stateOf()
  const [a, b, c] = ['seg:s1', 'seg:s3', 'seg:s4'].map(id => state.items.find(item => item.id === id))
  const reordered = { ...state, items: state.items.map(item => {
    if (item.id === c.id) return { ...item, startFrame: 0 }
    if (item.id === a.id) return { ...item, startFrame: c.durationInFrames }
    if (item.id === b.id) return { ...item, startFrame: c.durationInFrames + a.durationInFrames }
    return item
  }) }
  const placed = placeCues(cues, reordered)
  assert.deepEqual(placed.map(p => [p.cue, p.startMs]), [['c3', 500], ['c1', 5500 + 500], ['c2', 5500 + 4500 + 500]].map(([cue, ms]) => [cue, cue === 'c3' ? 500 : cue === 'c1' ? 5500 + 500 : 5500 + 4500 + 500]))
})

test('trimming the start of a clip cuts the line that begins there', () => {
  const state = stateOf()
  const trimmed = { ...state, items: state.items.map(item => (item.id === 'seg:s1' ? { ...item, srcInFrame: 30, durationInFrames: item.durationInFrames - 30 } : item.id === 'seg:s1~a' ? { ...item, srcInFrame: 30, durationInFrames: item.durationInFrames - 30 } : item.startFrame > 0 ? { ...item, startFrame: item.startFrame - 30 } : item)) }
  const first = placeCues(cues, trimmed)[0]
  assert.deepEqual([first.cue, first.startMs, first.endMs], ['c1', 0, 500], 'one second of the line was trimmed away at the start, and the rest sits at the start')
})

test('the cut state lists segments, transitions with their xfade, lines on the episode clock and on the timeline', () => {
  const state = stateOf()
  const ids = state.items.filter(item => item.track === 'V1').map(item => item.id)
  const cut = cutOf(3, { ...state, transitions: [{ id: 't1', type: 'page-curl', durationInFrames: 15, outgoingItemId: ids[1], incomingItemId: ids[2] }, { id: 't2', type: 'cross-dissolve', durationInFrames: 9, outgoingItemId: 'gone', incomingItemId: ids[2] }] }, cues)
  assert.deepEqual([cut.version, cut.episode, cut.fps, cut.watermark, cut.totalMs], [1, 3, 30, true, 15000])
  assert.deepEqual(cut.segments.map(s => [s.id, s.segment, s.src, s.startMs, s.ms, s.episodeFromMs]), [['seg:s1', 'seg:s1', 'file:///e3.mp4', 0, 4500, 0], ['seg:s3', 'seg:s3', 'file:///e3.mp4', 4500, 5000, 4500], ['seg:s4', 'seg:s4', 'file:///e3.mp4', 9500, 5500, 9500]])
  assert.deepEqual(cut.transitions.map(t => [t.type, t.ms, t.xfade, t.fit, t.from, t.to]), [['page-curl', 500, 'fade', 'fallback', 'seg:s3', 'seg:s4']], 'a transition whose clip is gone is left out, and a type without an equivalent says so')
  assert.deepEqual(cut.cues.map(c => c.id), ['c1', 'c2', 'c3'])
  assert.equal(cut.timelineCues.length, 3)
})

test('a regenerated clip keeps its place on the episode clock', () => {
  const regenerated = { ...episode, versions: { 'seg:s3': { src: 'file:///new.mp4', ms: 5000 } } }
  const timeline = docOf(regenerated).timelines[0]
  const item = timeline.items.find(i => i.id === 'seg:s3')
  assert.equal(item.src, 'file:///new.mp4')
  assert.equal(episodeFromMs(item, 30), 4500)
  assert.equal(episodeFromMs({ ...item, srcInFrame: 30 }, 30), 5500, 'trimming a second off its start moves its place on the clock by a second')
})

test('a clip split in two keeps the segment of the production', () => {
  assert.equal(baseSegmentId('seg:s3~2'), 'seg:s3')
  assert.equal(baseSegmentId('seg:s3~a'), 'seg:s3')
  assert.equal(baseSegmentId('seg:s3'), 'seg:s3')
})
