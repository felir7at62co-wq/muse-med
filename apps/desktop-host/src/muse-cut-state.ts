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
import { rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { readProjectFile, refuseLinks, writeFileSafely } from './muse-cut-files.ts'

/** A direction a wipe or slide moves in. */
export type Direction = 'left' | 'right' | 'up' | 'down'

/** A subtitle line on the episode clock. */
export interface Cue {
  readonly id: string
  readonly startMs: number
  readonly endMs: number
  readonly text: string
  /** Who says the line, when the project names it. */
  readonly speaker?: string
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
  /** Picture effects that keep the length of the segment. */
  readonly effects?: readonly EffectKind[]
  /** Playback speed; the stretch of the file is `ms * rate` long. */
  readonly rate?: number
  /** A placeholder for a video package that is not made yet: `src` is empty, and the cut cannot be exported until it is filled. */
  readonly waiting?: true
}

/** A picture effect of a segment; the export renders each with a fixed ffmpeg filter. */
export type EffectKind = 'shake' | 'mono' | 'vignette' | 'flashback' | 'freeze'

/** Text drawn on the picture besides the subtitle lines, on the closed timeline: the watermark. */
export interface OnScreenText {
  readonly id: string
  readonly kind: 'watermark'
  readonly text: string
  readonly startMs: number
  /** Where it stops; to the end of the episode when absent. */
  readonly endMs?: number
  /** Where its bottom right corner sits, as fractions of the picture's width and height. */
  readonly x: number
  readonly y: number
  /** Font size on a 1080-pixel short edge. */
  readonly size: number
}

/** Music or a sound effect laid under the picture, on the closed timeline. */
export interface CutSound {
  readonly id: string
  readonly kind: 'bgm' | 'sfx'
  /** The audio file in the project. */
  readonly src: string
  readonly name: string
  readonly startMs: number
  readonly ms: number
  /** Where in the file it starts. */
  readonly srcInMs: number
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
  /** Music and sound effects. */
  readonly sounds?: readonly CutSound[]
  /** Text on the picture besides the subtitle lines; a cut without it burns the default watermark when `watermark` is true. */
  readonly texts?: readonly OnScreenText[]
  /** How many times the host saved this cut; a save names the one it started from, so an old card cannot overwrite a newer cut. */
  readonly revision?: number
  /** The size and time of each video the segments read when the cut was saved, to see later that a video changed. */
  readonly sources?: Readonly<Record<string, string>>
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

const MAX_SOURCES = 500
const MAX_SOUNDS = 500
const MAX_TEXTS = 50
const MAX_TEXT_CHARS = 200
const MAX_NAME = 200
/** Slowest and fastest playback speed of a segment: the numbers go into ffmpeg's `setpts` and `atempo`. */
const MIN_RATE = 0.25
const MAX_RATE = 4
const EFFECT_KINDS: ReadonlySet<string> = new Set<EffectKind>(['shake', 'mono', 'vignette', 'flashback', 'freeze'])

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
  const { id, segment, src, srcInMs, srcOutMs, episodeFromMs, startMs, ms, volume, waiting } = value
  // A placeholder for a package that is not made yet has no file; any other segment needs one.
  if (waiting !== undefined && waiting !== true) throw new Error(`${where} has waiting that is not true`)
  if (!text(id) || !text(segment) || typeof src !== 'string' || (waiting === true ? src !== '' : !text(src))) throw new Error(`${where} needs id, segment and src (empty only while waiting)`)
  if (![srcInMs, srcOutMs, episodeFromMs, startMs, ms, volume].every(finite)) throw new Error(`${where} has a time or volume that is not a number`)
  if ((srcOutMs as number) <= (srcInMs as number) || (ms as number) <= 0 || (startMs as number) < 0) throw new Error(`${where} has an empty or negative stretch`)
  if (![srcInMs, srcOutMs, episodeFromMs, startMs, ms].every(time => inRange(time, 0, MAX_MS)) || !inRange(volume, 0, MAX_VOLUME)) {
    throw new Error(`${where} has a time beyond 24 hours or a volume outside 0 to ${String(MAX_VOLUME)}`)
  }
  const { effects, rate } = value
  if (effects !== undefined && (!Array.isArray(effects) || effects.length > EFFECT_KINDS.size || !effects.every(effect => typeof effect === 'string' && EFFECT_KINDS.has(effect)))) {
    throw new Error(`${where} has unsupported effects. Choose up to ${String(EFFECT_KINDS.size)} entries from ${[...EFFECT_KINDS].join(', ')}.`)
  }
  if (rate !== undefined && !inRange(rate, MIN_RATE, MAX_RATE)) throw new Error(`${where} has a speed outside ${String(MIN_RATE)} to ${String(MAX_RATE)}`)
  const kinds = effects === undefined ? [] : [...new Set(effects as EffectKind[])]
  return {
    id, segment, src, srcInMs: srcInMs as number, srcOutMs: srcOutMs as number, episodeFromMs: episodeFromMs as number,
    startMs: startMs as number, ms: ms as number, volume: volume,
    ...kinds.length === 0 ? {} : { effects: kinds }, ...rate === undefined || rate === 1 ? {} : { rate },
    ...waiting === true ? { waiting } : {},
  }
}

function textOf(value: unknown, where: string): OnScreenText {
  if (!isRecord(value)) throw new Error(`${where} is not an object`)
  const { id, kind, text: words, startMs, endMs, x, y, size } = value
  if (!text(id) || kind !== 'watermark' || typeof words !== 'string' || words.trim() === '' || words.length > MAX_TEXT_CHARS) {
    throw new Error(`${where} needs id, kind watermark and a text of at most ${String(MAX_TEXT_CHARS)} characters`)
  }
  if (!inRange(startMs, 0, MAX_MS) || (endMs !== undefined && (!inRange(endMs, 0, MAX_MS) || endMs <= startMs))) throw new Error(`${where} has a wrong start or end`)
  if (!inRange(x, 0, 1) || !inRange(y, 0, 1) || !inRange(size, 12, 200)) throw new Error(`${where} has a place outside the picture or a size outside 12 to 200`)
  return { id, kind, text: words, startMs, ...endMs === undefined ? {} : { endMs }, x, y, size }
}

function soundOf(value: unknown, where: string): CutSound {
  if (!isRecord(value)) throw new Error(`${where} is not an object`)
  const { id, kind, src, name, startMs, ms, srcInMs, volume } = value
  if (!text(id) || !text(src) || typeof name !== 'string' || name.length > MAX_NAME || (kind !== 'bgm' && kind !== 'sfx')) throw new Error(`${where} needs id, kind (bgm or sfx), src and name`)
  if (!inRange(startMs, 0, MAX_MS) || !inRange(ms, 1, MAX_MS) || !inRange(srcInMs, 0, MAX_MS) || !inRange(volume, 0, MAX_VOLUME)) throw new Error(`${where} has a time or volume out of range`)
  return { id, kind, src, name, startMs, ms, srcInMs, volume }
}

function transitionOf(value: unknown, where: string, ids: ReadonlySet<string>): CutTransition {
  if (!isRecord(value)) throw new Error(`${where} is not an object`)
  const { type, ms, direction, from, to, xfade, fit } = value
  if (!text(type) || !text(xfade) || !text(from) || !text(to) || !finite(ms) || ms <= 0) throw new Error(`${where} needs type, xfade, from, to and a positive ms`)
  if (!XFADE_NAMES.has(xfade)) throw new Error(`${where} has an unsupported xfade name. Choose a supported transition such as fade.`)
  if (ms > MAX_TRANSITION_MS) throw new Error(`${where} is longer than ${String(MAX_TRANSITION_MS)} ms`)
  if (direction !== 'left' && direction !== 'right' && direction !== 'up' && direction !== 'down') throw new Error(`${where} has a direction that is not left, right, up or down`)
  if (fit !== 'exact' && fit !== 'approximate' && fit !== 'fallback') throw new Error(`${where} has a fit that is not exact, approximate or fallback`)
  if (!ids.has(from) || !ids.has(to)) throw new Error(`${where} joins a segment that is not in the cut`)
  return { type, ms, direction, from, to, xfade, fit }
}

function sourcesOf(value: unknown): Record<string, string> | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value) || Object.keys(value).length > MAX_SOURCES) throw new Error('cut.json: sources must be a short list of files')
  const sources: Record<string, string> = {}
  for (const [file, key] of Object.entries(value)) {
    if (file.length > 4096 || typeof key !== 'string' || key.length > 80) throw new Error('cut.json: a source is wrong')
    sources[file] = key
  }
  return sources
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
    const speaker = entry['speaker']
    if (speaker !== undefined && (typeof speaker !== 'string' || speaker.length > MAX_NAME)) throw new Error(`cues[${String(index)}] has a wrong speaker`)
    return { id: entry['id'], startMs: entry['startMs'], endMs: entry['endMs'], text: entry['text'], ...typeof speaker === 'string' && speaker !== '' ? { speaker } : {} }
  })
  const rawSounds = value['sounds']
  if (rawSounds !== undefined && (!Array.isArray(rawSounds) || rawSounds.length > MAX_SOUNDS)) throw new Error(`cut.json: sounds must be a list of at most ${String(MAX_SOUNDS)}`)
  const sounds = (rawSounds ?? []).map((entry: unknown, index: number) => soundOf(entry, `sounds[${String(index)}]`))
  const rawTexts = value['texts']
  if (rawTexts !== undefined && (!Array.isArray(rawTexts) || rawTexts.length > MAX_TEXTS)) throw new Error(`cut.json: texts must be a list of at most ${String(MAX_TEXTS)}`)
  const texts = rawTexts?.map((entry: unknown, index: number) => textOf(entry, `texts[${String(index)}]`))
  const revision = value['revision']
  if (revision !== undefined && (!Number.isInteger(revision) || !inRange(revision, 0, 1e9))) throw new Error('cut.json: revision must be a whole number')
  const sources = sourcesOf(value['sources'])
  return { version: 1, episode, fps, watermark, totalMs, segments: checked, transitions: transitions.map((entry, index) => transitionOf(entry, `transitions[${String(index)}]`, ids)), cues: lines, timelineCues: placed, ...sounds.length === 0 ? {} : { sounds }, ...texts === undefined ? {} : { texts }, ...revision === undefined ? {} : { revision: revision }, ...sources === undefined ? {} : { sources } }
}

/** A save that started from an older cut than the one on disk; carries the one on disk. */
export class CutConflict extends Error {
  readonly current: CutState | undefined
  readonly revision: number

  constructor(current: CutState | undefined) {
    super('the cut of this episode was saved from somewhere else in the meantime')
    this.current = current
    this.revision = current?.revision ?? 0
  }
}

/** What a save may say besides the cut. */
export interface SaveOptions {
  /** The revision the cut was made from. A cut on disk with another revision is not overwritten: {@link CutConflict}. */
  readonly base?: number
  /** The size and time of each video the segments read, kept with the cut. */
  readonly sources?: Readonly<Record<string, string>>
}

/** The parts of a cut a save compares: the edit itself, without the revision, and the marks of its videos. */
function sameCut(left: CutState, right: CutState): boolean {
  const part = (cut: CutState): string => JSON.stringify([
    cut.version, cut.episode, cut.fps, cut.watermark, cut.segments, cut.transitions, cut.cues, cut.timelineCues, cut.totalMs,
    cut.sounds ?? [], cut.texts ?? null,
    Object.entries(cut.sources ?? {}).toSorted(([left], [right]) => left.localeCompare(right)),
  ])
  return part(left) === part(right)
}

/**
 * Write a cut so a reader never sees half a file and a link in the way is not followed.
 *
 * A save that changes nothing keeps the revision it finds and leaves the file as it is: the card saves after every edit, and an
 * export saves the cut it is about to make, so a revision that moved without a change would make the card's next save look out of
 * date and lose its edit. The cut on disk gets the next revision when the edit or the marks of its videos differ.
 * Two saves at once must be run one after the other by the caller, since the revision is read before it is written.
 * @param root - The project folder.
 * @param path - Where `cut.json` goes; its folder is made.
 * @param cut - The state to keep; checked first, so a bad state never replaces a good file.
 * @param options - The revision the cut was made from and the videos it reads.
 * @returns The checked state as written, with its revision.
 * @throws {CutConflict} When `options.base` is not the revision on disk.
 */
export async function saveCut(root: string, path: string, cut: unknown, options: SaveOptions = {}): Promise<CutState> {
  const checked = cutFrom(JSON.parse(JSON.stringify(cut)))
  // A file that is not a cut is put aside before the card's cut replaces it: it may be an edit someone made by hand with one field
  // wrong, and refusing the save would leave the card unable to save at all while the edits made before this one are lost.
  let existing: CutState | undefined
  let broken = false
  try {
    existing = await loadCut(path)
  } catch {
    broken = true
    await setCutAside(root, path)
  }
  const revision = existing?.revision ?? 0
  if (!broken && options.base !== undefined && options.base !== revision) throw new CutConflict(existing)
  const next: CutState = { ...checked, ...options.sources === undefined ? {} : { sources: options.sources } }
  if (existing !== undefined && sameCut(existing, next)) return { ...next, revision }
  const written: CutState = { ...next, revision: revision + 1 }
  await writeFileSafely(root, path, `${JSON.stringify(written, null, 2)}\n`)
  return written
}

/**
 * Put the saved cut of an episode aside, so the card starts again from the shots; the old file stays beside it.
 * @param root - The project folder.
 * @param path - The `cut.json` path.
 * @returns Whether there was a cut to put aside.
 */
export async function setCutAside(root: string, path: string): Promise<boolean> {
  await refuseLinks(root, dirname(path))
  const aside = path.replace(/\.json$/u, `.replaced-${new Date().toISOString().replaceAll(/[:.]/gu, '-')}.json`)
  return await rename(path, aside).then(() => true, (error: unknown) => {
    if (isRecord(error) && error['code'] === 'ENOENT') return false
    throw error
  })
}

/**
 * Read a saved cut.
 * @param path - The `cut.json` path.
 * @returns The cut, or `undefined` when no cut was saved yet.
 * @throws When the file exists and is not a valid cut.
 */
export async function loadCut(path: string): Promise<CutState | undefined> {
  const raw = await readProjectFile(path)
  if (raw === undefined) return undefined
  const value: unknown = JSON.parse(raw)
  return cutFrom(value)
}
