/** Reading, checking and writing the cut.json of an episode. */
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { cutFrom, cutPath, loadCut, saveCut, type CutState } from '../src/muse-cut-state.ts'

const cut = (): CutState & Record<string, unknown> => ({
  version: 1, episode: 3, fps: 30, watermark: true, totalMs: 8600,
  segments: [
    { id: 'seg:s1', segment: 'seg:s1', src: '/p/e3.mp4', srcInMs: 0, srcOutMs: 4000, episodeFromMs: 0, startMs: 0, ms: 4000, volume: 1 },
    { id: 'seg:s3', segment: 'seg:s3', src: '/p/e3.mp4', srcInMs: 4000, srcOutMs: 8600, episodeFromMs: 4000, startMs: 4000, ms: 4600, volume: 1 },
  ],
  transitions: [{ type: 'whip-pan', ms: 800, direction: 'left', from: 'seg:s1', to: 'seg:s3', xfade: 'slideleft', fit: 'approximate' }],
  cues: [{ id: 'c1', startMs: 300, endMs: 2200, text: '你以为我不敢吗' }],
  timelineCues: [{ cue: 'c1', startMs: 300, endMs: 2200, text: '你以为我不敢吗' }],
})
/** The same state with one field changed, so a test can break it. */
type Part = Record<string, unknown>
const broken = (change: (state: { segments: Part[]; transitions: Part[]; cues: Part[]; timelineCues: Part[] }) => void): unknown => {
  const state = JSON.parse(JSON.stringify(cut())) as { segments: Part[]; transitions: Part[]; cues: Part[]; timelineCues: Part[] }
  change(state)
  return state
}

it('a cut that was saved is read back whole', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cut-'))
  const path = cutPath(dir, 3)
  expect(path.endsWith('ep03/cut.json')).toBe(true)
  expect(await loadCut(path)).toBeUndefined()
  await saveCut(path, cut())
  expect(await loadCut(path)).toEqual(cut())
})

it('a cut file with a byte-order mark is read, and a file that is not readable is an error', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cut-'))
  const path = join(dir, 'cut.json')
  await writeFile(path, `﻿${JSON.stringify(cut())}`, 'utf8')
  expect((await loadCut(path))?.episode).toBe(3)
  await expect(loadCut(dir)).rejects.toThrow()
})

it('unknown fields are dropped and a bad one is named', () => {
  expect('extra' in cutFrom({ ...cut(), extra: 1 })).toBe(false)
  expect(() => cutFrom(null)).toThrow(/not an object/)
  expect(() => cutFrom({ ...cut(), version: 2 })).toThrow(/version must be 1/)
  expect(() => cutFrom({ ...cut(), episode: 0 })).toThrow(/episode/)
  expect(() => cutFrom({ ...cut(), fps: 0 })).toThrow(/fps/)
  expect(() => cutFrom({ ...cut(), segments: [] })).toThrow(/non-empty/)
  expect(() => cutFrom({ ...cut(), cues: 'x' })).toThrow(/must be lists/)
  const bad = broken((state) => { state.segments[1]!.srcOutMs = 4000 })
  expect(() => cutFrom(bad)).toThrow(/segments\[1\] has an empty/)
  const text = broken((state) => { state.segments[0]!.src = '' })
  expect(() => cutFrom(text)).toThrow(/needs id, segment and src/)
  const nan = broken((state) => { state.segments[0]!.ms = 'long' })
  expect(() => cutFrom(nan)).toThrow(/not a number/)
  const same = broken((state) => { state.segments[1]!.id = 'seg:s1' })
  expect(() => cutFrom(same)).toThrow(/same id/)
  expect(() => cutFrom({ ...cut(), segments: [null] })).toThrow(/not an object/)
  const cueBad = broken((state) => { state.cues[0]!.startMs = 'x' })
  expect(() => cutFrom(cueBad)).toThrow(/cues\[0\] is wrong/)
  const placedBad = broken((state) => { state.timelineCues[0]!.cue = '' })
  expect(() => cutFrom(placedBad)).toThrow(/timelineCues\[0\] is wrong/)
})

it('a transition must join segments that are in the cut, with a known direction and fit', () => {
  const lost = broken((state) => { state.transitions[0]!.to = 'seg:gone' })
  expect(() => cutFrom(lost)).toThrow(/not in the cut/)
  const dir = broken((state) => { state.transitions[0]!.direction = 'sideways' })
  expect(() => cutFrom(dir)).toThrow(/direction/)
  const fit = broken((state) => { state.transitions[0]!.fit = 'nearly' })
  expect(() => cutFrom(fit)).toThrow(/fit/)
  const type = broken((state) => { state.transitions[0]!.ms = 0 })
  expect(() => cutFrom(type)).toThrow(/positive ms/)
  expect(() => cutFrom({ ...cut(), transitions: [3] })).toThrow(/not an object/)
})

it('a bad state never replaces a good file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cut-'))
  const path = join(dir, 'cut.json')
  await saveCut(path, cut())
  await expect(saveCut(path, { ...cut(), segments: [] })).rejects.toThrow(/non-empty/)
  expect((JSON.parse(await readFile(path, 'utf8')) as CutState).segments).toHaveLength(2)
})
