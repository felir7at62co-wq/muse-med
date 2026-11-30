// The edit card before an episode is made: its plan opens with one placeholder per segment, a package that arrives fills its
// placeholders in place, and a cut with placeholders is saved but not exported. Runs in the repository's vitest suite.
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { cutOf, waitingPackage } from '../card/cut.ts'
import { FPS, docOf, packagePlacements, planSegments, segmentsOfEpisode } from '../card/episode.ts'
import { historyReduce } from '../../../third_party/openchatcut-card/src/editor/reducerHistory.ts'
import { activeEditorState } from '../../../third_party/openchatcut-card/src/editor/types.ts'
import { cutFrom } from '../../../apps/desktop-host/src/muse-cut-state.ts'
import { withProjectSources } from '../../../apps/desktop-host/src/muse-cut-sources.ts'

const shot = (id, ms) => ({ id, ms })
// P1 holds 3 s + 2 s (one segment), P2 a lone 2 s shot (shorter than 4 s, but a package is never joined to the next), P3 5 s + 5 s.
const packages = [
  { package: 1, name: 'EP02-P1', shots: [shot('s1', 3000), shot('s2', 2000)], status: 'ready', video: '/p/media/ep02/p1-clean.mp4', ms: 6000 },
  { package: 2, name: 'EP02-P2', shots: [shot('s3', 2000)], status: 'making' },
  { package: 3, name: 'EP02-P3', shots: [shot('s4', 5000), shot('s5', 5000)], status: 'waiting' },
]
const episode = { number: 2, state: 'plan', shots: packages.flatMap(item => item.shots), cues: [], packages }
const stateOf = doc => activeEditorState(doc)

test('a plan is cut by package: segments of at least 4 seconds never span two packages', () => {
  assert.deepEqual(planSegments(packages).map(({ segment, package: number }) => [segment.id, segment.fromMs, segment.ms, number]),
    [['seg:s1', 0, 5000, 1], ['seg:s3', 5000, 2000, 2], ['seg:s4', 7000, 5000, 3], ['seg:s5', 12000, 5000, 3]])
  assert.deepEqual(segmentsOfEpisode(episode).map(segment => segment.id), ['seg:s1', 'seg:s3', 'seg:s4', 'seg:s5'])
})

test('the plan opens with the arrived package playing at its real length and the others as placeholders', () => {
  const state = stateOf(docOf(episode))
  const v1 = state.items.filter(item => item.track === 'V1').toSorted((a, b) => a.startFrame - b.startFrame)
  assert.deepEqual(v1.map(item => [item.id, item.src, waitingPackage(item), item.startFrame, item.durationInFrames]), [
    ['seg:s1', '/p/media/ep02/p1-clean.mp4', undefined, 0, 180],
    ['seg:s3', '', 2, 180, 60], ['seg:s4', '', 3, 240, 150], ['seg:s5', '', 3, 390, 150],
  ])
  const cut = cutOf(2, state, [])
  assert.deepEqual(cut.segments.map(segment => [segment.id, segment.src, segment.waiting === true]), [
    ['seg:s1', '/p/media/ep02/p1-clean.mp4', false], ['seg:s3', '', true], ['seg:s4', '', true], ['seg:s5', '', true],
  ])
  assert.equal(cutFrom(JSON.parse(JSON.stringify(cut))).segments[1].waiting, true, 'the host keeps the placeholders of a saved cut')
})

test('a package that arrives later fills its placeholders where they are, each with its stretch of the video', () => {
  const state = stateOf(docOf(episode))
  const arrived = packages.map(item => (item.package === 3 ? { ...item, status: 'ready', video: '/p/media/ep02/p3.mp4', ms: 11000 } : item))
  const places = packagePlacements(state.items, arrived, FPS)
  assert.deepEqual(places.map(place => [place.id, place.src, place.srcInFrame, place.durationInFrames, place.epBaseMs]), [
    ['seg:s4', '/p/media/ep02/p3.mp4', 0, 165, 7000], ['seg:s5', '/p/media/ep02/p3.mp4', 165, 165, 7000],
  ])
})

test('a saved plan reopens with its placeholders and its edits, and fills the ones whose package arrived since', async () => {
  const state = stateOf(docOf(episode))
  const moved = historyReduce({ past: [], present: docOf(episode), future: [] }, { type: 'remove', id: 'seg:s3' })
  const saved = JSON.parse(JSON.stringify(cutOf(2, stateOf(moved.present), [])))
  const later = packages.map(item => (item.package === 3 ? { ...item, status: 'ready', video: '/p/media/ep02/p3.mp4', ms: 10000 } : item))
  const reopened = stateOf(docOf({ ...episode, packages: later, cut: saved }))
  assert.deepEqual(reopened.items.filter(item => item.track === 'V1').map(item => [item.id, item.src, waitingPackage(item)]), [
    ['seg:s1', '/p/media/ep02/p1-clean.mp4', undefined], ['seg:s4', '/p/media/ep02/p3.mp4', undefined], ['seg:s5', '/p/media/ep02/p3.mp4', undefined],
  ])
  await assert.rejects(withProjectSources('/p', cutOf(2, state, [])), /还有 3 段视频没生成好/u)
})

test('a package that arrives while the card is open fills its placeholders in one step, at their own lengths, closed up', async () => {
  const { filledDoc } = await import('../card/episode.ts')
  const doc = docOf(episode)
  const arrived = packages.map(item => (item.package === 3 ? { ...item, status: 'ready', video: '/p/media/ep02/p3.mp4', ms: 11000 } : item))
  assert.equal(filledDoc(doc, arrived, new Set([2])), undefined, 'a package that has not arrived fills nothing')
  const next = filledDoc(doc, arrived, new Set([3]))
  const v1 = stateOf(next).items.filter(item => item.track === 'V1').toSorted((a, b) => a.startFrame - b.startFrame)
  assert.deepEqual(v1.map(item => [item.id, item.src, waitingPackage(item), item.startFrame, item.srcInFrame, item.durationInFrames]), [
    ['seg:s1', '/p/media/ep02/p1-clean.mp4', undefined, 0, 0, 180], ['seg:s3', '', 2, 180, 0, 60],
    ['seg:s4', '/p/media/ep02/p3.mp4', undefined, 240, 0, 165], ['seg:s5', '/p/media/ep02/p3.mp4', undefined, 405, 165, 165],
  ])
  assert.ok(next.assets.some(asset => asset.src === '/p/media/ep02/p3.mp4' && asset.name === 'EP02-P3'))
})
