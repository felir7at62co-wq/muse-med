// The segments of an episode and its timeline project. Runs in the repository's vitest suite.
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { docOf, playedSegments, segmentOfItem } from '../card/episode.ts'
import { segmentsOf } from '../card/segments.ts'

const shots = list => list.map((ms, index) => ({ id: `s${String(index + 1)}`, ms }))
const lengths = list => segmentsOf(shots(list)).map(segment => segment.ms)
const ids = list => segmentsOf(shots(list)).map(segment => segment.shots.map(shot => shot.id).join('+'))

test('a shot of four seconds or more stands alone', () => {
  assert.deepEqual(lengths([4000, 5200, 8700]), [4000, 5200, 8700])
  assert.deepEqual(ids([4000, 5200, 8700]), ['s1', 's2', 's3'])
})

test('short shots always join forward until four seconds are reached', () => {
  assert.deepEqual(ids([1500, 1500, 2000, 4500]), ['s1+s2+s3', 's4'])
  assert.deepEqual(lengths([1500, 1500, 2000, 4500]), [5000, 4500])
  assert.deepEqual(ids([3900, 100, 5000]), ['s1+s2', 's3'], 'the sum reaching exactly four seconds closes the segment')
})

test('a short shot in front of a long one takes the long one with it, never the one before', () => {
  assert.deepEqual(ids([5000, 2000, 6000]), ['s1', 's2+s3'])
})

test('a short tail joins the segment before it', () => {
  assert.deepEqual(ids([5000, 1000, 1500]), ['s1+s2+s3'])
  assert.deepEqual(lengths([5000, 1000, 1500]), [7500])
})

test('nothing before a short tail: the shots stay one short segment', () => {
  assert.deepEqual(lengths([1000, 1500]), [2500])
  assert.deepEqual(segmentsOf([]), [])
})

test('segments follow each other without a gap and keep every shot once', () => {
  const list = [1200, 3300, 800, 4100, 2500, 2600, 900, 6000, 1100]
  const segments = segmentsOf(shots(list))
  let at = 0
  for (const segment of segments) {
    assert.equal(segment.fromMs, at)
    assert.equal(segment.ms, segment.shots.reduce((sum, shot) => sum + shot.ms, 0))
    at += segment.ms
  }
  assert.equal(at, list.reduce((sum, ms) => sum + ms, 0))
  assert.deepEqual(segments.flatMap(segment => segment.shots.map(shot => shot.id)), list.map((_ms, index) => `s${String(index + 1)}`))
  for (const segment of segments.slice(0, -1)) assert.ok(segment.ms >= 4000)
})

test('every segment but the last is at least four seconds for any list of shots', () => {
  let seed = 5
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 }
  for (let round = 0; round < 200; round += 1) {
    const list = Array.from({ length: 1 + Math.floor(random() * 25) }, () => 300 + Math.floor(random() * 7000))
    const segments = segmentsOf(shots(list))
    assert.equal(segments.reduce((sum, segment) => sum + segment.ms, 0), list.reduce((sum, ms) => sum + ms, 0))
    for (const segment of segments.slice(0, segments.length > 1 ? undefined : 0)) assert.ok(segment.ms >= 4000, `${String(segment.ms)} in ${list.join(',')}`)
  }
})

const episode = { number: 3, state: 'done', video: 'file:///e3.mp4', shots: shots([2000, 2500, 5000, 1000, 1500, 3000]) }

test('each segment plays its own stretch of the finished episode', () => {
  assert.deepEqual(playedSegments(episode).map(s => [s.fromMs, s.ms, s.src, s.srcFromMs]), [[0, 4500, 'file:///e3.mp4', 0], [4500, 5000, 'file:///e3.mp4', 4500], [9500, 5500, 'file:///e3.mp4', 9500]])
})

test('a regenerated segment plays its own file from the start, the others keep their stretch', () => {
  const played = playedSegments({ ...episode, versions: { 'seg:s3': { src: 'file:///new.mp4', ms: 5000 } } })
  assert.deepEqual(played.map(s => [s.src, s.srcFromMs]), [['file:///e3.mp4', 0], ['file:///new.mp4', 0], ['file:///e3.mp4', 9500]])
})

test('the timeline project has a video clip and an audio clip per segment, joined end to start', () => {
  const doc = docOf(episode)
  const timeline = doc.timelines[0]
  const video = timeline.items.filter(item => item.track === 'V1')
  const audio = timeline.items.filter(item => item.track === 'A1')
  assert.deepEqual(video.map(item => item.id), ['seg:s1', 'seg:s3', 'seg:s4'])
  assert.deepEqual(audio.map(item => segmentOfItem(item.id)), video.map(item => item.id))
  let end = 0
  for (const item of video) { assert.equal(item.startFrame, end); end += item.durationInFrames }
  assert.deepEqual([timeline.fps, timeline.trackOrder], [30, ['V1', 'A1']])
  assert.equal(video[1].srcInFrame, Math.round(4.5 * 30))
})
