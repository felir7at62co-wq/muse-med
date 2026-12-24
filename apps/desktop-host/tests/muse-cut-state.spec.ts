/** Reading, checking and writing the cut.json of an episode. */
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { CutConflict, cutFrom, cutPath, loadCut, saveCut, setCutAside, type CutState } from '../src/muse-cut-state.ts'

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
  expect(path).toBe(join(dir, 'ep03', 'cut.json'))
  expect(await loadCut(path)).toBeUndefined()
  await saveCut(dir, path, cut())
  expect(await loadCut(path)).toEqual({ ...cut(), revision: 1 })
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

it('identifies the segment with an unsupported effect', () => {
  const invalid = broken((state) => { state.segments[0]!.effects = ['unlisted'] })
  expect(() => cutFrom(invalid)).toThrow(/segments\[0\] has unsupported effects/u)
})

it('only accepts supported xfade names in a transition filter', () => {
  const injected = broken((state) => { state.transitions[0]!.xfade = 'fade:x=1,split=3[a][b][c];[a]metadata=mode=print:file=/tmp/x,nullsink;[b]' })
  expect(() => cutFrom(injected)).toThrow(/unsupported xfade name/u)
  expect(() => cutFrom(broken((state) => { state.transitions[0]!.xfade = 'slideleft ' }))).toThrow(/xfade name/)
  for (const name of ['fade', 'fadeblack', 'fadewhite', 'smoothup', 'wipedown', 'slideright', 'circleopen', 'zoomin', 'dissolve', 'pixelize']) {
    expect(cutFrom(broken((state) => { state.transitions[0]!.xfade = name })).transitions[0]?.xfade).toBe(name)
  }
})

it('every value that goes into the command is a number in a range, and an xfade name has no room for anything else', () => {
  const hostile = ['fade;', 'fade,split', 'fade[a]', "fade'", 'fade"', 'fade:x=1', 'fade\n', 'fade=1', 'fade\\', 'metadata=mode=print:file=/tmp/x', ' fade', '', 'FADE', 'fade\0']
  for (const name of hostile) expect(() => cutFrom(broken((state) => { state.transitions[0]!.xfade = name })), name).toThrow()
  for (const value of [Number.NaN, Infinity, -1, 0, 10_001, 1e21, '800', null]) {
    expect(() => cutFrom(broken((state) => { state.transitions[0]!.ms = value })), String(value)).toThrow()
  }
  for (const field of ['srcInMs', 'srcOutMs', 'startMs', 'ms', 'episodeFromMs'] as const) {
    expect(() => cutFrom(broken((state) => { state.segments[0]![field] = 86_400_001 })), field).toThrow(/24 hours|empty/)
    expect(() => cutFrom(broken((state) => { state.segments[0]![field] = -5 })), field).toThrow()
  }
  for (const volume of [-0.1, 4.1, 1e21, Number.NaN]) {
    expect(() => cutFrom(broken((state) => { state.segments[0]!.volume = volume })), String(volume)).toThrow()
  }
  expect(() => cutFrom({ ...cut(), fps: 0 })).toThrow()
  expect(() => cutFrom({ ...cut(), fps: 1e9 })).toThrow()
  expect(() => cutFrom({ ...cut(), totalMs: 86_400_001 })).toThrow()
  expect(() => cutFrom(broken((state) => { state.cues[0]!.text = 'x'.repeat(2001) }))).toThrow(/cues\[0\]/)
  expect(() => cutFrom(broken((state) => { state.timelineCues[0]!.endMs = 1e12 }))).toThrow(/timelineCues\[0\]/)
  expect(cutFrom(broken((state) => { state.segments[0]!.volume = 4 })).segments[0]?.volume).toBe(4)
})

it('saves never write through a link, and two saves at once leave a whole file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cut-'))
  const outside = await mkdtemp(join(tmpdir(), 'outside-'))
  await mkdir(join(dir, 'exports'), { recursive: true })
  await symlink(outside, join(dir, 'exports', 'cut'))
  await expect(saveCut(dir, cutPath(join(dir, 'exports', 'cut'), 3), cut())).rejects.toThrow(/link/)
  expect(await readdir(outside)).toEqual([])
  const plain = await mkdtemp(join(tmpdir(), 'cut-'))
  const path = cutPath(plain, 3)
  await Promise.all([1, 2, 3, 4, 5].map(async n => saveCut(plain, path, { ...cut(), totalMs: 8600 + n })))
  expect((JSON.parse(await readFile(path, 'utf8')) as CutState).totalMs).toBeGreaterThan(8600)
  expect(await readdir(join(plain, 'ep03'))).toEqual(['cut.json'])
  // A link in place of the file itself is replaced by the file; its target is not written.
  const target = join(outside, 'target.txt')
  await writeFile(target, 'kept')
  await rm(path)
  await symlink(target, path)
  await saveCut(plain, path, cut())
  expect(await readFile(target, 'utf8')).toBe('kept')
  expect((await lstat(path)).isSymbolicLink()).toBe(false)
})

it('a bad state never replaces a good file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cut-'))
  const path = join(dir, 'cut.json')
  await saveCut(dir, path, cut())
  await expect(saveCut(dir, path, { ...cut(), segments: [] })).rejects.toThrow(/non-empty/)
  expect((JSON.parse(await readFile(path, 'utf8')) as CutState).segments).toHaveLength(2)
})

it('each save gets the next revision, a save from an older revision is refused with the cut on disk, and nothing is overwritten', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cut-'))
  const path = cutPath(dir, 3)
  expect((await saveCut(dir, path, cut(), { base: 0 })).revision).toBe(1)
  expect((await saveCut(dir, path, { ...cut(), totalMs: 8601 }, { base: 1, sources: { '/p/e3.mp4': '4:12' } })).revision).toBe(2)
  const loaded = await loadCut(path)
  expect([loaded?.revision, loaded?.totalMs, loaded?.sources]).toEqual([2, 8601, { '/p/e3.mp4': '4:12' }])
  const refused = await saveCut(dir, path, { ...cut(), totalMs: 7000 }, { base: 1 }).catch((error: unknown) => error)
  expect(refused).toBeInstanceOf(CutConflict)
  expect([(refused as CutConflict).revision, (refused as CutConflict).current?.totalMs]).toEqual([2, 8601])
  expect((await loadCut(path))?.totalMs).toBe(8601)
  await expect(saveCut(dir, path, cut(), { base: 0 })).rejects.toBeInstanceOf(CutConflict)
  // The same cut again is not an edit: the revision the card knows stays valid, so its next save is not mistaken for an old one.
  expect((await saveCut(dir, path, { ...cut(), totalMs: 8601 }, { base: 2, sources: { '/p/e3.mp4': '4:12' } })).revision).toBe(2)
  expect((await saveCut(dir, path, { ...cut(), totalMs: 8602 }, { base: 2 })).revision).toBe(3)
})

it('a save takes the marks of its videos as part of the cut: another mark is another cut', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cut-'))
  const path = cutPath(dir, 3)
  expect((await saveCut(dir, path, cut(), { sources: { '/p/e3.mp4': '4:12' } })).revision).toBe(1)
  expect((await saveCut(dir, path, cut(), { base: 1, sources: { '/p/e3.mp4': '4:12' } })).revision).toBe(1)
  expect((await saveCut(dir, path, cut(), { base: 1, sources: { '/p/e3.mp4': '9:99' } })).revision).toBe(2)
  expect((await saveCut(dir, path, cut(), { base: 2 })).revision).toBe(3)
})

it('a file that is not a cut is put aside and the card’s cut is saved over it, so no edits are lost', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cut-'))
  const path = cutPath(dir, 3)
  await saveCut(dir, path, cut())
  await writeFile(path, '{ not json')
  const saved = await saveCut(dir, path, { ...cut(), totalMs: 8601 }, { base: 1 })
  expect([saved.revision, saved.totalMs]).toEqual([1, 8601])
  expect((await loadCut(path))?.totalMs).toBe(8601)
  const names = await readdir(join(dir, 'ep03'))
  expect(names.filter(name => /^cut\.replaced-.*\.json$/u.test(name))).toHaveLength(1)
  expect(await readFile(join(dir, 'ep03', names.find(name => name.startsWith('cut.replaced-')) ?? ''), 'utf8')).toBe('{ not json')
})

it('the revision and the marks of the videos are checked like the rest', () => {
  expect(cutFrom({ ...cut(), revision: 4, sources: { '/p/a.mp4': '1:2' } })).toMatchObject({ revision: 4, sources: { '/p/a.mp4': '1:2' } })
  for (const revision of [-1, 1.5, '2', 1e10, Number.NaN]) expect(() => cutFrom({ ...cut(), revision }), String(revision)).toThrow(/revision/)
  expect(() => cutFrom({ ...cut(), sources: 'x' })).toThrow(/sources/)
  expect(() => cutFrom({ ...cut(), sources: { '/p/a.mp4': 5 } })).toThrow(/source is wrong/)
  expect(() => cutFrom({ ...cut(), sources: { ['x'.repeat(5000)]: '1' } })).toThrow(/source is wrong/)
  expect(() => cutFrom({ ...cut(), sources: Object.fromEntries(Array.from({ length: 501 }, (_, n) => [`/p/${String(n)}.mp4`, '1:1'])) })).toThrow(/sources/)
})

it('puts a cut aside beside itself, reports when there is none, and refuses a link in the way', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cut-'))
  const path = cutPath(dir, 3)
  expect(await setCutAside(dir, path)).toBe(false)
  await saveCut(dir, path, cut())
  expect(await setCutAside(dir, path)).toBe(true)
  const names = await readdir(join(dir, 'ep03'))
  expect(names).toHaveLength(1)
  expect(names[0]).toMatch(/^cut\.replaced-.*\.json$/u)
  expect(await loadCut(path)).toBeUndefined()
  const outside = await mkdtemp(join(tmpdir(), 'outside-'))
  await rm(join(dir, 'ep03'), { recursive: true })
  await symlink(outside, join(dir, 'ep03'))
  await expect(setCutAside(dir, path)).rejects.toThrow(/link/)
})
