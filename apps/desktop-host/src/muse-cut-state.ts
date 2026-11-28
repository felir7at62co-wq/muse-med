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
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileSafely } from './muse-cut-files.ts'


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

/** The `xfade` names the export may use: what a transition of the card renders as, and nothing else, since the name goes into a filter. */
export const XFADE_NAMES: ReadonlySet<string> = new Set([
  'fade', 'fadeblack', 'fadewhite', 'circleopen', 'zoomin', 'dissolve', 'pixelize',
  ...['smooth', 'wipe', 'slide'].flatMap(prefix => ['left', 'right', 'up', 'down'].map(direction => `${prefix}${direction}`)),
])

/** Longest time anything in a cut may be, 24 hours: the numbers go into an ffmpeg command, so each is kept in a range. */
const MAX_MS = 24 * 60 * 60 * 1000
const MAX_TRANSITION_MS = 10_000
const MAX_VOLUME = 4
const MAX_CUE_CHARS = 2000
const MAX_CUES = 5000
const inRange = (value: unknown, low: number, high: number): value is number => finite(value) && value >= low && value <= high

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
  if (![srcInMs, srcOutMs, episodeFromMs, startMs, ms].every(time => inRange(time, 0, MAX_MS)) || !inRange(volume, 0, MAX_VOLUME)) {
    throw new Error(`${where} has a time beyond 24 hours or a volume outside 0 to ${String(MAX_VOLUME)}`)
  }
  return {
    id, segment, src, srcInMs: srcInMs as number, srcOutMs: srcOutMs as number, episodeFromMs: episodeFromMs as number,
    startMs: startMs as number, ms: ms as number, volume: volume,
  }
}

function transitionOf(value: unknown, where: string, ids: ReadonlySet<string>): CutTransition {
  if (!isRecord(value)) throw new Error(`${where} is not an object`)
  const { type, ms, direction, from, to, xfade, fit } = value
  if (!text(type) || !text(xfade) || !text(from) || !text(to) || !finite(ms) || ms <= 0) throw new Error(`${where} needs type, xfade, from, to and a positive ms`)
  if (!XFADE_NAMES.has(xfade)) throw new Error(`${where} has an xfade name that is not one of the transitions of the card`)
  if (ms > MAX_TRANSITION_MS) throw new Error(`${where} is longer than ${String(MAX_TRANSITION_MS)} ms`)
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
  if (!inRange(fps, 1, 240) || !inRange(totalMs, 0, MAX_MS) || typeof watermark !== 'boolean') throw new Error('cut.json: fps, totalMs or watermark is wrong')
  if (!Array.isArray(segments) || segments.length === 0) throw new Error('cut.json: segments must be a non-empty list')
  const checked = segments.map((entry, index) => segmentOf(entry, `segments[${String(index)}]`))
  const ids = new Set(checked.map(segment => segment.id))
  if (ids.size !== checked.length) throw new Error('cut.json: two segments have the same id')
  if (!Array.isArray(transitions) || !Array.isArray(cues) || !Array.isArray(timelineCues)) throw new Error('cut.json: transitions, cues and timelineCues must be lists')
  if (cues.length > MAX_CUES || timelineCues.length > MAX_CUES) throw new Error(`cut.json: more than ${String(MAX_CUES)} subtitle lines`)
  const placed = timelineCues.map((entry, index): PlacedCue => {
    if (!isRecord(entry) || !text(entry['cue']) || typeof entry['text'] !== 'string' || entry['text'].length > MAX_CUE_CHARS
      || !inRange(entry['startMs'], 0, MAX_MS) || !inRange(entry['endMs'], 0, MAX_MS)) throw new Error(`timelineCues[${String(index)}] is wrong`)
    return { cue: entry['cue'], startMs: entry['startMs'], endMs: entry['endMs'], text: entry['text'] }
  })
  const lines = cues.map((entry, index) => {
    if (!isRecord(entry) || !text(entry['id']) || typeof entry['text'] !== 'string' || entry['text'].length > MAX_CUE_CHARS
      || !inRange(entry['startMs'], 0, MAX_MS) || !inRange(entry['endMs'], 0, MAX_MS)) throw new Error(`cues[${String(index)}] is wrong`)
    return { id: entry['id'], startMs: entry['startMs'], endMs: entry['endMs'], text: entry['text'] }
  })
  return { version: 1, episode, fps, watermark, totalMs, segments: checked, transitions: transitions.map((entry, index) => transitionOf(entry, `transitions[${String(index)}]`, ids)), cues: lines, timelineCues: placed }
}

/**
 * Write a cut so a reader never sees half a file and a link in the way is not followed.
 * @param root - The project folder.
 * @param path - Where `cut.json` goes; its folder is made.
 * @param cut - The state to keep; checked first, so a bad state never replaces a good file.
 * @returns The checked state.
 */
export async function saveCut(root: string, path: string, cut: unknown): Promise<CutState> {
  const checked = cutFrom(JSON.parse(JSON.stringify(cut)))
  await writeFileSafely(root, path, `${JSON.stringify(checked, null, 2)}\n`)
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
