// The state of an edited episode and the transitions Muse renders itself. Runs in the repository's vitest suite.
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { closedAt, cutOf, episodeFromMs, keyOfCut, placeCues, playedOf, saveStep, segmentOfClip, versionPlacements } from '../card/cut.ts'
import { docOf, reopened } from '../card/episode.ts'
import { copyFor } from '../card/copy.ts'
import { splitTimelineItem } from '../../../third_party/openchatcut-card/src/editor/reducerOverwrite.ts'
import { TRANSITIONS, lookAt, offeredTransitions, xfadeFor } from '../card/transitions.ts'
import { cutFrom } from '../../../apps/desktop-host/src/muse-cut-state.ts'
import { cutDraftRequest } from '../../../apps/desktop-host/src/muse-cut-jianying.ts'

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
  // The host reads this state through its own copy of the types: what the card builds must pass its check unchanged.
  assert.deepEqual(cutFrom(JSON.parse(JSON.stringify(cut))), cut)
})

test('a regenerated clip keeps its place on the episode clock', () => {
  const regenerated = { ...episode, versions: { 'seg:s3': { src: 'file:///new.mp4', ms: 5000 } } }
  const timeline = docOf(regenerated).timelines[0]
  const item = timeline.items.find(i => i.id === 'seg:s3')
  assert.equal(item.src, 'file:///new.mp4')
  assert.equal(episodeFromMs(item, 30), 4500)
  assert.equal(episodeFromMs({ ...item, srcInFrame: 30 }, 30), 5500, 'trimming a second off its start moves its place on the clock by a second')
})

test('a clip split in two by the timeline keeps the segment of the production in both halves, and so does a restored cut', () => {
  const state = stateOf()
  const clip = state.items.find(item => item.id === 'seg:s3')
  // The timeline gives the new half an id of its own; the props it copies to both halves name the segment.
  const [left, right] = splitTimelineItem(state, clip, clip.startFrame + 60, 'item_7f3a')
  assert.equal(right.id, 'item_7f3a')
  assert.deepEqual([segmentOfClip(left), segmentOfClip(right)], ['seg:s3', 'seg:s3'])
  assert.equal(segmentOfClip(state.items.find(item => item.id === 'seg:s3~a')), 'seg:s3')
  const split = { ...state, items: state.items.flatMap(item => (item.id === clip.id ? [left, right] : [item])) }
  const cut = cutOf(3, split, cues)
  assert.deepEqual(cut.segments.map(segment => [segment.id, segment.segment]), [['seg:s1', 'seg:s1'], ['seg:s3', 'seg:s3'], ['item_7f3a', 'seg:s3'], ['seg:s4', 'seg:s4']])
  const restored = docOf({ ...episode, cut }).timelines[0].items
  assert.deepEqual(restored.filter(item => item.track === 'V1').map(segmentOfClip), ['seg:s1', 'seg:s3', 'seg:s3', 'seg:s4'])
  // A clip made before the card kept the segment in its props is named by its id.
  assert.equal(segmentOfClip({ id: 'seg:s9~a' }), 'seg:s9')
})

test('a new video of a segment plays in its clips from where each clip starts in the segment, fitted to the length of the video', () => {
  const at = (frames, from, src = 'file:///e3.mp4') => ({ id: `c${String(frames)}`, track: 'V1', kind: 'video', startFrame: 0, durationInFrames: frames, srcInFrame: from, src, props: { segment: 'seg:s3', epBaseMs: 0 } })
  // The segment starts 4.5 s into the episode and is 5 s long.
  const place = (item, ms) => versionPlacements([item], { id: 'seg:s3', fromMs: 4500, src: 'file:///new.mp4', ms }, 30)[0]
  // Untrimmed, and a new video of the same length: it plays from the start.
  assert.deepEqual(place(at(150, 135), 5000), { id: 'c150', src: 'file:///new.mp4', sourceFrames: 150, epBaseMs: 4500, srcInFrame: 0, durationInFrames: 150 })
  // Three seconds trimmed off its start: it plays from three seconds into the new video.
  assert.equal(place(at(60, 225), 5000).srcInFrame, 90)
  // The new video is shorter than the rest of the clip: the clip moves back so it ends with the video.
  assert.deepEqual([place(at(60, 225), 2500).srcInFrame, place(at(60, 225), 2500).durationInFrames], [15, 60])
  // The new video is shorter than the whole clip: the clip is shortened to it.
  assert.deepEqual([place(at(150, 135), 4000).srcInFrame, place(at(150, 135), 4000).durationInFrames], [0, 120])
  // A longer new video leaves the clip as long as it was.
  assert.deepEqual([place(at(60, 225), 9000).srcInFrame, place(at(60, 225), 9000).durationInFrames], [90, 60])
  // Its place on the clock of the episode stays where it was, so its subtitle lines stay with it.
  const moved = { ...at(60, 225), src: 'file:///new.mp4', props: { segment: 'seg:s3', epBaseMs: 4500 }, srcInFrame: place(at(60, 225), 5000).srcInFrame }
  assert.equal(episodeFromMs(moved, 30), episodeFromMs(at(60, 225), 30))
})

test('a clip that already plays the new video of its segment, as a restored cut does, is not moved again', () => {
  const regenerated = { ...episode, versions: { 'seg:s3': { src: 'file:///new.mp4', ms: 5000 } } }
  const items = docOf(regenerated).timelines[0].items
  assert.deepEqual(versionPlacements(items, { id: 'seg:s3', fromMs: 4500, src: 'file:///new.mp4', ms: 5000 }, 30), [])
  const saved = cutOf(3, { fps: 30, items, transitions: [] }, cues)
  const restored = docOf({ ...regenerated, cut: saved }).timelines[0].items
  assert.deepEqual(versionPlacements(restored, { id: 'seg:s3', fromMs: 4500, src: 'file:///new.mp4', ms: 5000 }, 30), [])
  // Before the version, both the picture and the sound of the segment are placed.
  const before = docOf(episode).timelines[0].items
  assert.deepEqual(versionPlacements(before, { id: 'seg:s3', fromMs: 4500, src: 'file:///new.mp4', ms: 5000 }, 30).map(placement => placement.id), ['seg:s3', 'seg:s3~a'])
})

test('going back to an episode starts from where the card left it, unless the page started the episode again', () => {
  const state = stateOf()
  const left = { epoch: 0, cut: cutOf(3, { ...state, items: state.items.filter(item => !item.id.startsWith('seg:s3')) }, cues) }
  // The page still has the cut it read before the card's last edit was saved.
  const page = { ...episode, cut: cutOf(3, state, cues), epoch: 0 }
  const again = docOf(reopened(page, left)).timelines[0].items.filter(item => item.track === 'V1').map(item => item.id)
  assert.deepEqual(again, ['seg:s1', 'seg:s4'])
  // The page started the episode again (a newer cut saved elsewhere, or a reset): the card follows the page.
  assert.equal(reopened({ ...page, epoch: 1 }, left).cut, page.cut)
  assert.equal(reopened(page, undefined), page)
  // The same epoch, but the page has a newer cut: someone saved it while the card was away, so the page's is shown, not the card's.
  const newer = { ...page, cut: { ...page.cut, revision: (left.cut.revision ?? 0) + 1 } }
  assert.equal(reopened(newer, left).cut, newer.cut)
  // A page cut that is the card's, or older, leaves the card's own edits in place.
  assert.equal(reopened({ ...page, cut: { ...page.cut, revision: left.cut.revision } }, left).cut, left.cut)
})

test('a saved cut restores the clips, the transitions and the lines as they were left', () => {
  const state = stateOf()
  const ids = state.items.filter(item => item.track === 'V1').map(item => item.id)
  const kept = { ...state, items: state.items.filter(item => !item.id.startsWith(ids[1])), transitions: [{ id: 't1', type: 'whip-pan', durationInFrames: 12, outgoingItemId: ids[0], incomingItemId: ids[2], direction: 'right' }] }
  const edited = cues.map(cue => (cue.id === 'c1' ? { ...cue, text: '改过的字' } : cue))
  const saved = cutOf(3, kept, edited)
  assert.equal(saved.segments.length, ids.length - 1)
  const restored = docOf({ ...episode, cut: saved }).timelines[0]
  assert.deepEqual(restored.items.filter(item => item.track === 'V1').map(item => item.id), [ids[0], ids[2], ids[3]].slice(0, saved.segments.length))
  const again = cutOf(3, { fps: restored.fps, items: restored.items, transitions: restored.transitions }, saved.cues)
  assert.deepEqual(again.segments, saved.segments)
  assert.deepEqual(again.transitions, saved.transitions)
  assert.deepEqual([again.totalMs, again.cues, again.timelineCues], [saved.totalMs, saved.cues, saved.timelineCues])
  assert.equal(restored.transitions[0].trackId, 'V1')
  assert.equal(docOf({ ...episode, cut: { segments: [], transitions: [], cues: [] } }).timelines[0].items.length > 0, true, 'an empty saved cut falls back to the shots')
})

test('a gap left by a plain delete takes no time in the cut, the subtitle lines or the preview clock', () => {
  const state = stateOf()
  const ids = state.items.filter(item => item.track === 'V1').map(item => item.id)
  const gap = { ...state, items: state.items.filter(item => !item.id.startsWith(ids[1])) }
  const cut = cutOf(3, gap, cues)
  assert.deepEqual(cut.segments.map(s => [s.id, s.startMs, s.ms]), [['seg:s1', 0, 4500], ['seg:s4', 4500, 5500]])
  assert.equal(cut.totalMs, 10000)
  assert.deepEqual(cut.timelineCues.map(p => [p.cue, p.startMs, p.endMs]), [['c1', 500, 1500], ['c3', 4500 + 500, 4500 + 1500]])
  assert.equal(closedAt(gap, 2000), 2000, 'before the gap nothing moves')
  assert.equal(closedAt(gap, 6000), 4500, 'inside the gap is the start of the clip after it')
  assert.equal(closedAt(gap, 10000), 5000, 'a time on the clip after the gap is counted from where that clip now starts')
  assert.equal(closedAt(gap, 99000), 10000, 'past the end is the end')
})

test('the card speaks the language of the page: Chinese for any Chinese tag, English otherwise', () => {
  assert.equal(copyFor('zh-CN')('Episode {n}', { n: 3 }), '第 3 集')
  assert.equal(copyFor('zh')('Export 剪映 draft'), '导出剪映草稿')
  assert.equal(copyFor('en')('Episode {n}', { n: 3 }), 'Episode 3')
  assert.equal(copyFor(undefined)('Show in Finder'), 'Show in Finder')
  assert.equal(copyFor('zh-CN')('Episode {n}'), '第 {n} 集', 'a placeholder without a value stays as it is')
})

test('across many episodes cut from awkward frame counts, every clip ends exactly where the next starts, in the cut and in the 剪映 request', () => {
  // A small fixed-seed generator, so the episodes are the same on every run.
  let seed = 20261128
  const next = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  let checked = 0
  for (let run = 0; run < 400; run += 1) {
    const count = 3 + Math.floor(next() * 10)
    let at = 0
    const items = []
    for (let index = 0; index < count; index += 1) {
      const frames = 30 + Math.floor(next() * 150)
      const srcIn = Math.floor(next() * 200)
      const base = { name: String(index), src: 'file:///e.mp4', srcInFrame: srcIn, durationInFrames: frames, startFrame: at, volume: 1, props: { epBaseMs: 0, segment: `seg:s${String(index)}` } }
      items.push({ ...base, id: `seg:s${String(index)}`, track: 'V1', kind: 'video' }, { ...base, id: `seg:s${String(index)}~a`, track: 'A1', kind: 'audio' })
      at += frames
    }
    const lines = [{ id: 'c1', startMs: 0, endMs: 900_000, text: '一句贯穿全集的字幕' }]
    const cut = cutFrom(JSON.parse(JSON.stringify(cutOf(1, { fps: 30, items, transitions: [] }, lines))))
    cut.segments.forEach((segment, index) => {
      const following = cut.segments[index + 1]
      if (following !== undefined) assert.equal(segment.startMs + segment.ms, following.startMs, `run ${String(run)}: segment ${String(index)} meets the next`)
      assert.equal(segment.srcOutMs - segment.srcInMs, segment.ms, 'the stretch of the file is as long as the clip')
    })
    cut.timelineCues.forEach((piece, index) => {
      const following = cut.timelineCues[index + 1]
      if (following !== undefined) assert.ok(piece.endMs <= following.startMs, `run ${String(run)}: a subtitle piece ends before the next starts`)
    })
    const request = cutDraftRequest(cut, { name: 'x', width: 1080, height: 1920, fps: 30 })
    request.segments.forEach((segment, index) => {
      const following = request.segments[index + 1]
      if (following !== undefined) assert.equal(segment.start_us + segment.duration_us, following.start_us)
    })
    checked += 1
  }
  assert.equal(checked, 400)
})

test('the cut a card opens with is not saved, a change is, and a change the user undid is not', () => {
  // The first cut the card shows is the one the host already has.
  assert.equal(saveStep(undefined, '{"a":1}'), 'seed')
  // An edit the user made and then undid leaves the cut as it was saved.
  assert.equal(saveStep('{"a":1}', '{"a":1}'), 'skip')
  // A real change is saved, and the same cut saved twice is not saved again.
  assert.equal(saveStep('{"a":1}', '{"a":2}'), 'save')
  assert.equal(saveStep('{"a":2}', '{"a":2}'), 'skip')
  const cut = { version: 1, episode: 1, fps: 30, watermark: true, segments: [], transitions: [], cues: [], timelineCues: [], totalMs: 0 }
  assert.equal(keyOfCut(cut), JSON.stringify(cut))
  assert.equal(saveStep(keyOfCut(cut), keyOfCut({ ...cut, totalMs: 1 })), 'save')
})
