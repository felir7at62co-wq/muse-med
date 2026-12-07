// The edit card on an episode of a video project: every shot is its own clip, however short, and a run of adjacent clips can be
// asked for again once it reaches 4 seconds. Runs in the repository's vitest suite.
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { cutOf, pictureItems, placeCues, shotRun } from '../card/cut.ts'
import { docOf, packagesBySegment, refilledDoc, segmentsOfEpisode } from '../card/episode.ts'
import { activeEditorState } from '../../../third_party/openchatcut-card/src/editor/types.ts'

const shot = (id, ms) => ({ id, ms })
// sh1 and sh2 are one clip being made, sh3 has none yet.
const packages = [
  { package: 1, name: '镜头 1–2', shots: [shot('sh1', 2000), shot('sh2', 1500)], status: 'making' },
  { package: 2, name: '镜头 3', shots: [shot('sh3', 3000)], status: 'waiting' },
]
const episode = { number: 1, state: 'plan', shots: packages.flatMap(item => item.shots), cues: [{ id: 'c1', startMs: 2500, endMs: 4000, text: '你来了' }], packages, byShot: true }

test('every shot of a video project is its own clip, however short', () => {
  assert.deepEqual(segmentsOfEpisode(episode).map(segment => [segment.id, segment.ms]), [['seg:sh1', 2000], ['seg:sh2', 1500], ['seg:sh3', 3000]])
  assert.deepEqual(segmentsOfEpisode({ ...episode, byShot: undefined }).map(segment => segment.id), ['seg:sh1', 'seg:sh3'], 'other plans keep 4-second segments')
})

test('a run of adjacent clips is asked for at 4 seconds or more; a gap in the picking is no run', () => {
  const state = activeEditorState(docOf(episode))
  const pictures = pictureItems(state)
  const cut = cutOf(1, state, episode.cues)
  const placed = placeCues(episode.cues, state)
  const run = ids => shotRun(pictures, ids, cut, segmentsOfEpisode(episode), placed)
  assert.deepEqual(run(['seg:sh1', 'seg:sh2']), { index: 1, segment: 'seg:sh1', fromMs: 0, atMs: 0, toMs: 3500, shots: ['sh1', 'sh2'], lines: ['你来了'], shortMs: 500 })
  assert.deepEqual(run(['seg:sh3', 'seg:sh2']), { index: 2, segment: 'seg:sh2', fromMs: 2000, atMs: 2000, toMs: 6500, shots: ['sh2', 'sh3'], lines: ['你来了'], shortMs: 0 })
  assert.equal(run(['seg:sh1', 'seg:sh3']), undefined)
  assert.equal(run([]), undefined)
})

test('a shot whose clip is made again takes the new clip in place, and a clip covering fewer shots plays only their stretch', () => {
  // sh1 and sh2 play clip a (3.5 s); then sh2 and sh3 are made again as clip b (5 s), so sh1 keeps the first 2 s of a.
  const made = [{ package: 1, name: '镜头 1–2', shots: [shot('sh1', 2000), shot('sh2', 1500)], status: 'ready', video: '/c/a.mp4', ms: 3500 }, packages[1]]
  const doc = docOf({ ...episode, packages: made })
  const v1 = d => activeEditorState(d).items.filter(item => item.track === 'V1').toSorted((a, b) => a.startFrame - b.startFrame)
  assert.deepEqual(v1(doc).map(item => [item.id, item.src, item.srcInFrame, item.durationInFrames]), [['seg:sh1', '/c/a.mp4', 0, 60], ['seg:sh2', '/c/a.mp4', 60, 45], ['seg:sh3', '', 0, 90]])
  const again = [
    { package: 1, name: '镜头 1', shots: [shot('sh1', 2000)], status: 'ready', video: '/c/a.mp4', ms: 3500, part: { fromMs: 0, ms: 2000 } },
    { package: 2, name: '镜头 2–3', shots: [shot('sh2', 1500), shot('sh3', 3000)], status: 'ready', video: '/c/b.mp4', ms: 5000 },
  ]
  assert.deepEqual([...packagesBySegment(again)], [['seg:sh1', 1], ['seg:sh2', 2], ['seg:sh3', 2]])
  const next = refilledDoc(doc, again)
  assert.deepEqual(v1(next).map(item => [item.id, item.src, item.srcInFrame, item.durationInFrames, item.startFrame, item.props.museWaiting]), [
    ['seg:sh1', '/c/a.mp4', 0, 60, 0, undefined], ['seg:sh2', '/c/b.mp4', 0, 50, 60, undefined], ['seg:sh3', '/c/b.mp4', 50, 100, 110, undefined],
  ])
  assert.ok(next.assets.some(asset => asset.src === '/c/b.mp4'))
  assert.equal(refilledDoc(next, again), undefined, 'once every shot plays its clip nothing changes')
})

test('a cut uses the original video ranges after deleting or reversing shots', () => {
  const ranges = (order) => {
    const packages = order.map((number, index) => ({
      package: index + 1, name: `镜头 ${number}`, shots: [shot(`sh${number}`, 2000)],
      status: 'ready', video: '/c/original.mp4', ms: 6000, part: { fromMs: (number - 1) * 2000, ms: 2000 },
    }))
    const state = activeEditorState(docOf({ ...episode, packages, shots: packages.flatMap(item => item.shots), cues: [] }))
    return cutOf(1, state, []).segments.map(item => [item.id, item.srcInMs, item.srcOutMs])
  }
  assert.deepEqual(ranges([1, 3]), [['seg:sh1', 0, 2000], ['seg:sh3', 4000, 6000]])
  assert.deepEqual(ranges([3, 2, 1]), [['seg:sh3', 4000, 6000], ['seg:sh2', 2000, 4000], ['seg:sh1', 0, 2000]])
})
