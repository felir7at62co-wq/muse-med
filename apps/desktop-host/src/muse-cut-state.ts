/**
 * The saved edit state of an episode (`cut.json`), which the edit card writes and the export and the 剪映 draft read.
 *
 * The types repeat those of `integrations/muse-cut/card/cut.ts`, which builds the state in the card: the host compiles only
 * its own `src`. `integrations/muse-cut/test/cut.card.test.mjs` passes what the card builds through {@link cutFrom}, so
 * a difference between the two shows there. The file crosses a process boundary (the card, the host, another tool), so what is
 * read is checked field by field and a broken file is refused with the field named.
 *
 * @module
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'


/** A direction a wipe or slide moves in. */
export type Direction = 'left' | 'right' | 'up' | 'down'

/** A subtitle line on the episode clock. */
export interface Cue {
  readonly id: string
  readonly startMs: number
  readonly endMs: number
  readonly text: string
}

/** A subtitle line placed on the edited timeline. A line that crosses an edit comes as several pieces. */
export interface PlacedCue {
  readonly cue: string
  readonly startMs: number
  readonly endMs: number
  readonly text: string
}

/** One segment of the edited episode, in timeline order. */
export interface CutSegment {
  readonly id: string
  /** The segment of the production this clip comes from; a clip split in two keeps it. */
  readonly segment: string
  /** The file the picture and sound come from. */
  readonly src: string
  readonly srcInMs: number
  readonly srcOutMs: number
  /** Where this stretch lies on the clock of the episode. */
  readonly episodeFromMs: number
  readonly startMs: number
  readonly ms: number
  readonly volume: number
}

/** A transition between two segments. */
export interface CutTransition {
  readonly type: string
  readonly ms: number
  readonly direction: Direction
  readonly from: string
  readonly to: string
  /** The `xfade` name that renders it, and how close that is. */
  readonly xfade: string
  readonly fit: 'exact' | 'approximate' | 'fallback'
}

/** What the export and the 剪映 draft read. */
export interface CutState {
  readonly version: 1
  readonly episode: number
  readonly fps: number
  readonly watermark: boolean
  readonly segments: readonly CutSegment[]
  readonly transitions: readonly CutTransition[]
  /** The lines as edited, on the episode clock. */
  readonly cues: readonly Cue[]
  /** The same lines placed on the edited timeline, ready to burn or to write into a draft. */
  readonly timelineCues: readonly PlacedCue[]
  readonly totalMs: number
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const text = (value: unknown): value is string => typeof value === 'string' && value !== ''

/**
 * Where the cut of an episode lies inside its export folder.
 * @param exportsDir - The `exports` folder of the project.
 * @param episode - The episode number.
 * @returns `exports/ep03/cut.json` for episode 3.
 */
export function cutPath(exportsDir: string, episode: number): string {
  return join(exportsDir, `ep${String(episode).padStart(2, '0')}`, 'cut.json')
}

function segmentOf(value: unknown, where: string): CutSegment {
  if (!isRecord(value)) throw new Error(`${where} is not an object`)
  const { id, segment, src, srcInMs, srcOutMs, episodeFromMs, startMs, ms, volume } = value
  if (!text(id) || !text(segment) || !text(src)) throw new Error(`${where} needs id, segment and src`)
  if (![srcInMs, srcOutMs, episodeFromMs, startMs, ms, volume].every(finite)) throw new Error(`${where} has a time or volume that is not a number`)
  if ((srcOutMs as number) <= (srcInMs as number) || (ms as number) <= 0 || (startMs as number) < 0) throw new Error(`${where} has an empty or negative stretch`)
  return {
    id, segment, src, srcInMs: srcInMs as number, srcOutMs: srcOutMs as number, episodeFromMs: episodeFromMs as number,
    startMs: startMs as number, ms: ms as number, volume: volume as number,
  }
}

function transitionOf(value: unknown, where: string, ids: ReadonlySet<string>): CutTransition {
  if (!isRecord(value)) throw new Error(`${where} is not an object`)
  const { type, ms, direction, from, to, xfade, fit } = value
  if (!text(type) || !text(xfade) || !text(from) || !text(to) || !finite(ms) || ms <= 0) throw new Error(`${where} needs type, xfade, from, to and a positive ms`)
  if (direction !== 'left' && direction !== 'right' && direction !== 'up' && direction !== 'down') throw new Error(`${where} has a direction that is not left, right, up or down`)
  if (fit !== 'exact' && fit !== 'approximate' && fit !== 'fallback') throw new Error(`${where} has a fit that is not exact, approximate or fallback`)
  if (!ids.has(from) || !ids.has(to)) throw new Error(`${where} joins a segment that is not in the cut`)
  return { type, ms, direction, from, to, xfade, fit }
}

/**
 * Check a parsed `cut.json`.
 * @param value - The parsed JSON.
 * @returns The cut, with only the known fields.
 * @throws When a field is missing, mistyped, or a transition names a segment that is not in the cut.
 */
export function cutFrom(value: unknown): CutState {
  if (!isRecord(value)) throw new Error('cut.json is not an object')
  if (value['version'] !== 1) throw new Error('cut.json: version must be 1')
  const { episode, fps, watermark, totalMs, segments, transitions, cues, timelineCues } = value
  if (!finite(episode) || !Number.isInteger(episode) || episode < 1) throw new Error('cut.json: episode must be a positive integer')
  if (!finite(fps) || fps <= 0 || !finite(totalMs) || totalMs < 0 || typeof watermark !== 'boolean') throw new Error('cut.json: fps, totalMs or watermark is wrong')
  if (!Array.isArray(segments) || segments.length === 0) throw new Error('cut.json: segments must be a non-empty list')
  const checked = segments.map((entry, index) => segmentOf(entry, `segments[${String(index)}]`))
  const ids = new Set(checked.map(segment => segment.id))
  if (ids.size !== checked.length) throw new Error('cut.json: two segments have the same id')
  if (!Array.isArray(transitions) || !Array.isArray(cues) || !Array.isArray(timelineCues)) throw new Error('cut.json: transitions, cues and timelineCues must be lists')
  const placed = timelineCues.map((entry, index): PlacedCue => {
    if (!isRecord(entry) || !text(entry['cue']) || typeof entry['text'] !== 'string' || !finite(entry['startMs']) || !finite(entry['endMs'])) throw new Error(`timelineCues[${String(index)}] is wrong`)
    return { cue: entry['cue'], startMs: entry['startMs'], endMs: entry['endMs'], text: entry['text'] }
  })
  const lines = cues.map((entry, index) => {
    if (!isRecord(entry) || !text(entry['id']) || typeof entry['text'] !== 'string' || !finite(entry['startMs']) || !finite(entry['endMs'])) throw new Error(`cues[${String(index)}] is wrong`)
    return { id: entry['id'], startMs: entry['startMs'], endMs: entry['endMs'], text: entry['text'] }
  })
  return { version: 1, episode, fps, watermark, totalMs, segments: checked, transitions: transitions.map((entry, index) => transitionOf(entry, `transitions[${String(index)}]`, ids)), cues: lines, timelineCues: placed }
}

/**
 * Write a cut so a reader never sees half a file.
 * @param path - Where `cut.json` goes; its folder is made.
 * @param cut - The state to keep; checked first, so a bad state never replaces a good file.
 * @returns The checked state.
 */
export async function saveCut(path: string, cut: unknown): Promise<CutState> {
  const checked = cutFrom(JSON.parse(JSON.stringify(cut)))
  await mkdir(dirname(path), { recursive: true })
  const staging = `${path}.${String(process.pid)}.tmp`
  await writeFile(staging, `${JSON.stringify(checked, null, 2)}\n`, 'utf8')
  await rename(staging, path)
  return checked
}

/**
 * Read a saved cut.
 * @param path - The `cut.json` path.
 * @returns The cut, or `undefined` when no cut was saved yet.
 * @throws When the file exists and is not a valid cut.
 */
export async function loadCut(path: string): Promise<CutState | undefined> {
  let raw: string
  try { raw = await readFile(path, 'utf8') } catch (error) {
    if (isRecord(error) && error['code'] === 'ENOENT') return undefined
    throw error
  }
  return cutFrom(JSON.parse(raw.replace(/^﻿/u, '')))
}
