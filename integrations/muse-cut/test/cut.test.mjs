// MuseCut: arrival, split, join, versions, undo. These tests define the behaviour of src/cut.ts. Runs in the repository's vitest suite.
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { Cut, MIN_CLIP_MS, covers, rangeOf } from '../src/cut.ts'

const A0 = { key: 'A0', video: 'A', from: 0, to: 13900, source: 'a0', lo: 0, hi: 13900 }
const A1 = { key: 'A1', video: 'A', from: 4100, to: 8667, source: 'a1', lo: 4100, hi: 8667 }
const SHORT = { key: 'S', video: 'A', from: 4100, to: 8667, source: 's', lo: 0, hi: 3000 }
const B0 = { key: 'B0', video: 'B', from: 0, to: 15000, source: 'b0', lo: 0, hi: 15000 }
const span = (video, from, to) => ({ video, from, to })
const FIRST = [
  { id: 'a1', span: span('A', 0, 4100), take: A0 }, { id: 'a2', span: span('A', 4100, 8667), take: A0 }, { id: 'a3', span: span('A', 8667, 13900), take: A0 },
]
const SECOND = [
  { id: 'b1', span: span('B', 0, 2500), take: B0 }, { id: 'b2', span: span('B', 2500, 5533), take: B0 },
  { id: 'b3', span: span('B', 5533, 10000), take: B0 }, { id: 'b4', span: span('B', 10000, 15000), take: B0 },
]
const ids = cut => cut.clips().map(clip => clip.id)
const times = (cut, id) => { const clip = cut.clip(id); return [clip.inMs, clip.outMs] }
function packed(cut) {
  let end = 0
  for (const clip of cut.clips()) {
    assert.ok(clip.lo <= clip.inMs && clip.inMs < clip.outMs && clip.outMs <= clip.hi, JSON.stringify(clip))
    end += clip.outMs - clip.inMs
  }
  assert.equal(cut.durationMs, end)
}

test('a video loads as its shots, without an undo step', () => {
  const cut = new Cut(FIRST)
  assert.deepEqual(ids(cut), ['a1', 'a2', 'a3'])
  assert.deepEqual(times(cut, 'a2'), [4100, 8667])
  assert.equal(cut.canUndo, false)
  packed(cut)
})

test('a video that arrives stays through undo and redo', () => {
  const cut = new Cut(FIRST)
  cut.trimLeft('a1', 600)
  cut.remove('a2')
  cut.undo()
  cut.arrive(SECOND)
  assert.deepEqual(ids(cut), ['a1', 'a2', 'a3', 'b1', 'b2', 'b3', 'b4'])
  assert.equal(cut.canRedo, true)
  cut.redo()
  assert.deepEqual(ids(cut), ['a1', 'a3', 'b1', 'b2', 'b3', 'b4'])
  packed(cut)
  cut.undo()
  cut.undo()
  assert.deepEqual(ids(cut), ['a1', 'a2', 'a3', 'b1', 'b2', 'b3', 'b4'])
  assert.deepEqual(times(cut, 'a1'), [0, 4100])
  assert.equal(cut.canUndo, false)
  packed(cut)
})

test('a trim stays inside its own shot', () => {
  const cut = new Cut(FIRST)
  assert.equal(cut.trimLeft('a2', 100), false, 'not into the shot before')
  assert.equal(cut.trimRight('a2', 99_999), false, 'not into the shot after')
  assert.equal(cut.trimLeft('a2', 4600), true)
  assert.equal(cut.trimRight('a2', 8000), true)
  assert.deepEqual(times(cut, 'a2'), [4600, 8000])
  assert.equal(cut.trimLeft('a2', 99_999), true)
  assert.deepEqual(times(cut, 'a2'), [8000 - MIN_CLIP_MS, 8000])
  packed(cut)
})

test('split, and join back', () => {
  const cut = new Cut(FIRST)
  assert.equal(cut.splitAt(6000), 'a2~2')
  assert.deepEqual([times(cut, 'a2'), times(cut, 'a2~2')], [[4100, 6000], [6000, 8667]])
  assert.deepEqual([cut.clip('a2').to, cut.clip('a2~2').from], [6000, 6000])
  assert.equal(cut.trimRight('a2', 7000), false, 'the split is an edge now')
  assert.equal(cut.trimRight('a2', 5500), true)
  assert.equal(cut.trimLeft('a2~2', 6400), true)
  packed(cut)
  assert.equal(cut.continuation('a2')?.id, 'a2~2')
  assert.equal(cut.join('a2'), true)
  assert.deepEqual(ids(cut), ['a1', 'a2', 'a3'])
  assert.deepEqual([times(cut, 'a2'), cut.clip('a2').to, cut.clip('a2').hi], [[4100, 8667], 8667, 8667], 'what was trimmed between them comes back')
  packed(cut)
  cut.undo()
  assert.deepEqual(ids(cut), ['a1', 'a2', 'a2~2', 'a3'])
  assert.deepEqual([times(cut, 'a2'), times(cut, 'a2~2')], [[4100, 5500], [6400, 8667]])
  packed(cut)
})

test('a wrong automatic cut can be joined, and split at the same place', () => {
  const cut = new Cut(SECOND)
  assert.equal(cut.join('b3'), true)
  assert.deepEqual(times(cut, 'b3'), [5533, 15000])
  assert.equal(cut.splitClip('b3', 12467), 'b3~2')
  assert.deepEqual(times(cut, 'b3~2'), [12467, 15000])
  assert.equal(cut.splitClip('b3', 10000), 'b3~3')
  assert.deepEqual([times(cut, 'b3'), times(cut, 'b3~3'), times(cut, 'b3~2')], [[5533, 10000], [10000, 12467], [12467, 15000]])
  assert.deepEqual(ids(cut), ['b1', 'b2', 'b3', 'b3~3', 'b3~2'])
  packed(cut)
})

test('only neighbours that continue each other can be joined', () => {
  const cut = new Cut([...FIRST, ...SECOND])
  assert.equal(cut.continuation('a3'), undefined, 'another video')
  assert.equal(cut.continuation('b4'), undefined, 'the last one')
  cut.move('a1', 1)
  assert.equal(cut.continuation('a2'), undefined, 'out of order')
  assert.equal(cut.join('a2'), false)
  cut.undo()
  cut.adopt('a2', A1)
  assert.equal(cut.continuation('a1'), undefined, 'another version')
  assert.equal(cut.continuation('a2'), undefined)
})

test('split too close to an edge does nothing', () => {
  const cut = new Cut(FIRST)
  assert.equal(cut.splitAt(4100), undefined)
  assert.equal(cut.splitAt(4100 + MIN_CLIP_MS - 1), undefined)
  assert.equal(cut.splitAt(99_999), undefined)
  assert.equal(cut.canUndo, false)
})

test('every version keeps its own trim', () => {
  const cut = new Cut(FIRST)
  cut.trimLeft('a2', 4500)
  assert.equal(cut.adopt('a2', A1), true)
  assert.deepEqual([cut.clip('a2').source, cut.clip('a2').take, times(cut, 'a2')], ['a1', 'A1', [4100, 8667]])
  packed(cut)
  cut.trimRight('a2', 8000)
  assert.equal(cut.adopt('a2', A0), true)
  assert.deepEqual(times(cut, 'a2'), [4500, 8667])
  assert.equal(cut.adopt('a2', A1), true)
  assert.deepEqual(times(cut, 'a2'), [4100, 8000])
  assert.equal(cut.adopt('a2', A1), false, 'already adopted')
  assert.equal(cut.adopt('a1', A1), false, 'made for another stretch')
  packed(cut)
  let steps = 0
  while (cut.canUndo) { cut.undo(); steps += 1; packed(cut) }
  assert.equal(steps, 5)
  assert.deepEqual([cut.clip('a2').take, times(cut, 'a2')], ['A0', [4100, 8667]])
})

test('a version of another length closes the gap', () => {
  const cut = new Cut(FIRST)
  assert.equal(cut.adopt('a2', SHORT), true)
  assert.deepEqual([times(cut, 'a2'), cut.durationMs], [[0, 3000], 4100 + 3000 + 5233])
  packed(cut)
  assert.equal(cut.adopt('a2', A0), true)
  assert.deepEqual([times(cut, 'a2'), cut.durationMs], [[4100, 8667], 13900])
  packed(cut)
})

test('a piece uses its part of a version made for the whole shot', () => {
  const cut = new Cut(FIRST)
  cut.splitAt(6000)
  assert.equal(covers(A1, cut.clip('a2~2')), true)
  assert.deepEqual(rangeOf(A1, cut.clip('a2~2')), [6000, 8667])
  assert.equal(cut.adopt('a2~2', A1), true)
  assert.deepEqual([cut.clip('a2~2').source, times(cut, 'a2~2')], ['a1', [6000, 8667]])
  packed(cut)
})

test('mute, unmute, move, remove, and a group as one step', () => {
  const cut = new Cut(FIRST)
  assert.equal(cut.mute('a1', true), true)
  assert.equal(cut.mute('a1', true), false)
  assert.equal(cut.clip('a1').volume, 0)
  assert.equal(cut.mute('a1', false), true)
  assert.equal(cut.clip('a1').volume, 1)
  assert.equal(cut.move('a3', 0), true)
  assert.deepEqual(ids(cut), ['a3', 'a1', 'a2'])
  packed(cut)
  assert.equal(cut.group(() => { cut.remove('a1'); cut.remove('a2') }), true)
  assert.deepEqual(ids(cut), ['a3'])
  cut.undo()
  assert.deepEqual(ids(cut), ['a3', 'a1', 'a2'])
  assert.equal(cut.group(() => undefined), false)
  packed(cut)
})

test('a drag is one step, and none when it came back', () => {
  const cut = new Cut(FIRST)
  cut.beginGesture()
  for (let ms = 4200; ms < 5000; ms += 50) cut.trimLeft('a2', ms)
  cut.endGesture()
  cut.undo()
  assert.deepEqual([times(cut, 'a2'), cut.canUndo], [[4100, 8667], false])
  cut.beginGesture()
  cut.trimLeft('a2', 5000)
  cut.trimLeft('a2', 4100)
  cut.endGesture()
  assert.equal(cut.canUndo, false)
})

test('random edits keep the list packed, and undo reaches the first list', () => {
  let seed = 7
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 }
  for (let round = 0; round < 30; round += 1) {
    const cut = new Cut([...FIRST, ...SECOND])
    const first = cut.toJson()
    for (let step = 0; step < 60; step += 1) {
      const clips = cut.clips()
      const clip = clips[Math.floor(random() * clips.length)]
      if (clip === undefined) break
      const at = clip.lo + random() * (clip.hi - clip.lo)
      const kind = Math.floor(random() * 9)
      if (kind === 0) cut.trimLeft(clip.id, at)
      else if (kind === 1) cut.trimRight(clip.id, at)
      else if (kind === 2) cut.splitClip(clip.id, at)
      else if (kind === 3) cut.join(clip.id)
      else if (kind === 4) cut.move(clip.id, Math.floor(random() * clips.length))
      else if (kind === 5 && clips.length > 3) cut.remove(clip.id)
      else if (kind === 6) cut.adopt(clip.id, [A0, A1, SHORT, B0][Math.floor(random() * 4)])
      else if (kind === 7) cut.undo()
      else cut.redo()
      packed(cut)
      assert.equal(new Set(ids(cut)).size, ids(cut).length)
    }
    while (cut.canUndo) { cut.undo(); packed(cut) }
    assert.equal(cut.toJson(), first)
  }
})

test('a clip knows its shot, and the pieces of a split keep it', () => {
  const cut = new Cut(FIRST.map((clip, index) => ({ ...clip, shot: `s${String(index + 1)}` })))
  assert.deepEqual(cut.clips().map(clip => clip.shot), ['s1', 's2', 's3'])
  cut.splitAt(6000)
  assert.deepEqual(cut.clips().map(clip => clip.shot), ['s1', 's2', 's2', 's3'])
  assert.equal(cut.join('a2'), true)
  assert.deepEqual(cut.clips().map(clip => clip.shot), ['s1', 's2', 's3'])
  cut.move('a3', 0)
  assert.deepEqual(cut.clips().map(clip => [clip.id, clip.shot]), [['a3', 's3'], ['a1', 's1'], ['a2', 's2']])
  assert.equal('shot' in new Cut(FIRST).clip('a1'), false, 'a clip without a shot shows none')
})

test('neighbours of different shots are not joined', () => {
  const left = { id: 'p1', span: span('A', 0, 4100), take: A0 }, right = { id: 'p2', span: span('A', 4100, 8667), take: A0 }
  assert.equal(new Cut([{ ...left, shot: 'x' }, { ...right, shot: 'x' }]).continuation('p1')?.id, 'p2')
  assert.equal(new Cut([{ ...left, shot: 'x' }, { ...right, shot: 'y' }]).continuation('p1'), undefined)
})
