/**
 * MuseCut: the cut list of one episode, edited with undo.
 *
 * Muse's own code. It imports no editing library and no third-party source; the behaviour it implements is defined by
 * `../test/cut.test.mjs`.
 *
 * A clip is a stretch of one generated video. Clips play in list order without gaps, so the list is the whole timeline and
 * a clip's start is the sum of the lengths before it. Times are whole milliseconds. Every operation that changes nothing
 * returns `false` and adds no undo step.
 *
 * @module
 */

/** A stretch of one generated video, on that video's own clock. */
export interface Span { readonly video: string; readonly from: number; readonly to: number }

/** A rendering of a stretch: `from`-`to` on the video's clock is `lo`-`hi` of the media file. */
export interface Take extends Span { readonly key: string; readonly source: string; readonly lo: number; readonly hi: number }

/** One row of the cut list. */
export interface Clip extends Span {
  readonly id: string
  /** Key of the adopted version. */
  readonly take: string
  readonly source: string
  /** The part of the media file the shot owns; a trim stays inside it. */
  readonly lo: number
  readonly hi: number
  readonly inMs: number
  readonly outMs: number
  /** 0 is muted, 1 is the original level. */
  readonly volume: number
  /** The production's shot this clip shows, when the clip comes from one. Pieces of a split keep it. */
  readonly shot?: string
}

/**
 * A clip to put into the list, with the version that shows it. A clip restored from a saved cut also brings the part of the
 * media it was trimmed to and its level; they are held inside the stretch the version gives it.
 */
export interface NewClip {
  readonly id: string; readonly span: Span; readonly take: Take; readonly shot?: string
  readonly inMs?: number; readonly outMs?: number; readonly volume?: number
}

/** The shortest clip a trim or split leaves behind. */
export const MIN_CLIP_MS = 100

interface Row extends Clip {
  /** Level to come back to when the clip is unmuted. */
  readonly volumeBeforeMute: number
  /** The part each version of this shot was last used with, by version key. */
  readonly trims: Readonly<Record<string, readonly [number, number]>>
}

type Rows = readonly Row[]

/**
 * Where a stretch of the video lies inside a version.
 * @param take - The version.
 * @param span - The stretch, on the video's clock.
 * @returns The first and the last millisecond of the stretch in the version's media file.
 */
export function rangeOf(take: Take, span: Span): [number, number] {
  const scale = (take.hi - take.lo) / (take.to - take.from)
  return [Math.round(take.lo + (span.from - take.from) * scale), Math.round(take.lo + (span.to - take.from) * scale)]
}

/**
 * Whether a version shows the whole stretch.
 * @param take - The version.
 * @param span - The stretch, on the video's clock.
 * @returns True when the version is of the same video and reaches at least from one end of the stretch to the other.
 */
export function covers(take: Span, span: Span): boolean {
  return take.video === span.video && take.from <= span.from + 1 && take.to >= span.to - 1
}

function rowOf({ id, span, take, shot, inMs, outMs, volume }: NewClip): Row {
  const [lo, hi] = rangeOf(take, span)
  const start = inMs === undefined || !Number.isFinite(inMs) ? lo : Math.max(lo, Math.min(Math.round(inMs), hi - Math.min(MIN_CLIP_MS, hi - lo)))
  const end = outMs === undefined || !Number.isFinite(outMs) ? hi : Math.max(start + Math.min(MIN_CLIP_MS, hi - start), Math.min(Math.round(outMs), hi))
  const level = volume === undefined || !Number.isFinite(volume) || volume < 0 ? 1 : volume
  const row: Row = { id, video: span.video, from: span.from, to: span.to, take: take.key, source: take.source, lo, hi, inMs: start, outMs: end, volume: level, volumeBeforeMute: level > 0 ? level : 1, trims: {} }
  return shot === undefined ? row : { ...row, shot }
}

function clipOf(row: Row): Clip {
  const { id, video, from, to, take, source, lo, hi, inMs, outMs, volume, shot } = row
  const clip: Clip = { id, video, from, to, take, source, lo, hi, inMs, outMs, volume }
  return shot === undefined ? clip : { ...clip, shot }
}

const listOf = (rows: Rows): string => `${JSON.stringify(rows.map(clipOf), null, 2)}\n`

/** Replace the row with this id. Returns undefined when there is no such row. */
function changed(rows: Rows, id: string, change: (row: Row) => Row): Rows | undefined {
  const index = rows.findIndex(row => row.id === id)
  const row = rows[index]
  return row === undefined ? undefined : rows.with(index, change(row))
}

/** The next free id for a piece of this clip: `a2` makes `a2~2`, `a2~3`, and so on. */
function pieceId(rows: Rows, id: string): string {
  const root = id.replace(/~\d+$/u, '')
  let index = 2
  while (rows.some(row => row.id === `${root}~${String(index)}`)) index += 1
  return `${root}~${String(index)}`
}

/** A cut list with edit operations and undo. */
export class Cut {
  #present: Rows
  #past: Rows[] = []
  #future: Rows[] = []
  /** The list before the outermost open gesture. */
  #base: Rows | undefined
  #depth = 0

  /**
   * @param clips - The clips of the first video, in order.
   */
  constructor(clips: readonly NewClip[]) {
    this.#present = clips.map(rowOf)
  }

  #edit(change: (rows: Rows) => Rows | undefined): boolean {
    const before = this.#present
    const after = change(before)
    if (after === undefined || listOf(after) === listOf(before)) return false
    this.#present = after
    if (this.#depth === 0) {
      this.#past.push(before)
      this.#future = []
    }
    return true
  }

  /**
   * The list, in order.
   * @returns One row per clip.
   */
  clips(): Clip[] {
    return this.#present.map(clipOf)
  }

  /**
   * The list as text, for whoever builds on it.
   * @returns Indented JSON of {@link Cut.clips}, with a closing newline.
   */
  toJson(): string {
    return listOf(this.#present)
  }

  /**
   * One clip.
   * @param id - The clip's id.
   * @returns The clip, or undefined when there is none with this id.
   */
  clip(id: string): Clip | undefined {
    return this.clips().find(clip => clip.id === id)
  }

  /** Length of the whole cut. */
  get durationMs(): number {
    return this.#present.reduce((sum, row) => sum + row.outMs - row.inMs, 0)
  }

  /**
   * A video arrives at the end of the list. Nobody edited, so undo and redo keep it.
   * @param clips - The clips of the new video, in order.
   */
  arrive(clips: readonly NewClip[]): void {
    const added = clips.map(rowOf)
    const append = (rows: Rows): Rows => [...rows, ...added]
    this.#present = append(this.#present)
    this.#past = this.#past.map(append)
    this.#future = this.#future.map(append)
    if (this.#base !== undefined) this.#base = append(this.#base)
  }

  /**
   * Show the clips that use one version in another, without an undo step: a placeholder whose video has arrived, or a version
   * chosen somewhere else. Each clip shows the whole stretch the new version gives it; undo and redo keep the change. The same
   * version from another file (a version that played through a preview and is now a file of the project) keeps the trim, at the
   * same place in the picture.
   * @param key - The key of the version the clips use now.
   * @param take - The version they use from now on; it has to show the stretch of each clip.
   * @param only - Only these clips, when given.
   * @returns The ids of the clips that changed.
   */
  retake(key: string, take: Take, only?: ReadonlySet<string>): string[] {
    const changed = new Set<string>()
    const swap = (rows: Rows): Rows => rows.map((row) => {
      if (row.take !== key || (only !== undefined && !only.has(row.id)) || !covers(take, row)) return row
      const [lo, hi] = rangeOf(take, row)
      if (key === take.key) {
        if (row.source === take.source && row.lo === lo && row.hi === hi) return row
        changed.add(row.id)
        const scale = (hi - lo) / Math.max(1, row.hi - row.lo)
        const inMs = Math.min(hi - 1, Math.max(lo, Math.round(lo + (row.inMs - row.lo) * scale)))
        const outMs = Math.max(inMs + 1, Math.min(hi, Math.round(lo + (row.outMs - row.lo) * scale)))
        return { ...row, source: take.source, lo, hi, inMs, outMs }
      }
      changed.add(row.id)
      return { ...row, take: take.key, source: take.source, lo, hi, inMs: lo, outMs: hi, trims: {} }
    })
    this.#present = swap(this.#present)
    this.#past = this.#past.map(swap)
    this.#future = this.#future.map(swap)
    if (this.#base !== undefined) this.#base = swap(this.#base)
    return [...changed]
  }

  /**
   * Move the in-point inside the shot. Later clips follow.
   * @param id - The clip.
   * @param inMs - The wanted point in the media file; it is held inside the shot and short of the out-point.
   * @returns Whether the clip changed.
   */
  trimLeft(id: string, inMs: number): boolean {
    if (!Number.isFinite(inMs)) return false
    return this.#edit(rows => changed(rows, id, (row) => {
      const next = Math.max(row.lo, Math.min(Math.round(inMs), Math.max(row.inMs, row.outMs - MIN_CLIP_MS)))
      return { ...row, inMs: next }
    }))
  }

  /**
   * Move the out-point inside the shot. Later clips follow.
   * @param id - The clip.
   * @param outMs - The wanted point in the media file; it is held inside the shot and after the in-point.
   * @returns Whether the clip changed.
   */
  trimRight(id: string, outMs: number): boolean {
    if (!Number.isFinite(outMs)) return false
    return this.#edit(rows => changed(rows, id, (row) => {
      const shortest = Math.min(MIN_CLIP_MS, row.outMs - row.inMs)
      return { ...row, outMs: row.inMs + Math.max(shortest, Math.min(row.hi, Math.round(outMs)) - row.inMs) }
    }))
  }

  /**
   * Split a clip at a point of its media.
   * @param id - The clip.
   * @param mediaMs - The point in the media file.
   * @returns The id of the right-hand clip, or undefined when a piece would be shorter than {@link MIN_CLIP_MS}.
   */
  splitClip(id: string, mediaMs: number): string | undefined {
    const index = this.#present.findIndex(row => row.id === id)
    const row = this.#present[index]
    if (row === undefined || !Number.isFinite(mediaMs)) return undefined
    const at = Math.round(mediaMs)
    if (at - row.inMs < MIN_CLIP_MS || row.outMs - at < MIN_CLIP_MS) return undefined
    const newId = pieceId(this.#present, id)
    const clock = row.from + (at - row.lo) * (row.to - row.from) / (row.hi - row.lo)
    const left: Row = { ...row, outMs: at, to: clock, hi: at, trims: {} }
    const right: Row = { ...row, id: newId, inMs: at, from: clock, lo: at, trims: {} }
    return this.#edit(rows => rows.toSpliced(index, 1, left, right)) ? newId : undefined
  }

  /**
   * Split the clip under a point of the sequence.
   * @param sequenceMs - Time since the start of the cut.
   * @returns The id of the right-hand clip, or undefined when no clip can be split there.
   */
  splitAt(sequenceMs: number): string | undefined {
    const at = Math.round(sequenceMs)
    let start = 0
    for (const row of this.#present) {
      const end = start + row.outMs - row.inMs
      if (start < at && at < end) return this.splitClip(row.id, row.inMs + at - start)
      start = end
    }
    return undefined
  }

  /**
   * The next clip, when it goes on where this one stops: same video, same shot, same version, no cut between them in the media.
   * @param id - The clip.
   * @returns The next clip, or undefined.
   */
  continuation(id: string): Clip | undefined {
    const index = this.#present.findIndex(row => row.id === id)
    const left = this.#present[index], right = this.#present[index + 1]
    if (left === undefined || right === undefined) return undefined
    const goesOn = left.video === right.video && left.shot === right.shot && left.take === right.take && left.source === right.source && left.hi === right.lo && Math.abs(left.to - right.from) < 1
    return goesOn ? clipOf(right) : undefined
  }

  /**
   * Make one shot of a clip and the one that continues it. What was trimmed away between them comes back.
   * @param id - The left-hand clip.
   * @returns Whether the two were joined.
   */
  join(id: string): boolean {
    const index = this.#present.findIndex(row => row.id === id)
    const left = this.#present[index], right = this.continuation(id)
    if (left === undefined || right === undefined) return false
    return this.#edit(rows => rows.toSpliced(index, 2, { ...left, to: right.to, hi: right.hi, outMs: right.outMs, trims: {} }))
  }

  /**
   * Use another version of the shot. Each version keeps the trim it had when it was last used.
   * @param id - The clip.
   * @param take - The version; it has to show the whole stretch of the clip.
   * @returns Whether the clip changed.
   */
  adopt(id: string, take: Take): boolean {
    return this.#edit(rows => changed(rows, id, (row) => {
      if (row.take === take.key || !covers(take, row)) return row
      const [lo, hi] = rangeOf(take, row)
      const trims = { ...row.trims, [row.take]: [row.inMs, row.outMs] as const }
      const [inMs, outMs] = trims[take.key] ?? [lo, hi]
      return { ...row, source: take.source, take: take.key, lo, hi, inMs, outMs, trims }
    }))
  }

  /**
   * Move one clip to a place in the list.
   * @param id - The clip.
   * @param index - The place, counted without the clip itself.
   * @returns Whether the order changed.
   */
  move(id: string, index: number): boolean {
    return this.#edit((rows) => {
      const row = rows.find(other => other.id === id)
      if (row === undefined) return undefined
      return rows.filter(other => other !== row).toSpliced(Math.max(0, Math.min(index, rows.length - 1)), 0, row)
    })
  }

  /**
   * Remove a clip; later clips close the gap.
   * @param id - The clip.
   * @returns Whether the clip was there.
   */
  remove(id: string): boolean {
    return this.#edit(rows => rows.filter(row => row.id !== id))
  }

  /**
   * Mute or unmute a clip.
   * @param id - The clip.
   * @param muted - True to mute, false to bring back the level it had.
   * @returns Whether the clip changed.
   */
  mute(id: string, muted: boolean): boolean {
    return this.#edit(rows => changed(rows, id, (row) => {
      if ((row.volume === 0) === muted) return row
      return muted ? { ...row, volumeBeforeMute: row.volume, volume: 0 } : { ...row, volume: row.volumeBeforeMute > 0 ? row.volumeBeforeMute : 1 }
    }))
  }

  /** Whether there is an edit to undo. */
  get canUndo(): boolean { return this.#past.length > 0 }

  /** Whether there is an undone edit to redo. */
  get canRedo(): boolean { return this.#future.length > 0 }

  /**
   * Take back the last undo step. Does nothing during a gesture.
   * @returns Whether the list changed.
   */
  undo(): boolean {
    const previous = this.#depth === 0 ? this.#past.pop() : undefined
    if (previous === undefined) return false
    this.#future.push(this.#present)
    this.#present = previous
    return true
  }

  /**
   * Redo the last undone step. Does nothing during a gesture.
   * @returns Whether the list changed.
   */
  redo(): boolean {
    const next = this.#depth === 0 ? this.#future.pop() : undefined
    if (next === undefined) return false
    this.#past.push(this.#present)
    this.#present = next
    return true
  }

  /** Start a drag: every edit until {@link Cut.endGesture} becomes one undo step. */
  beginGesture(): void {
    if (this.#depth === 0) this.#base = this.#present
    this.#depth += 1
  }

  /** End a drag. A drag that came back to where it started leaves no undo step. */
  endGesture(): void {
    if (this.#depth === 0) return
    this.#depth -= 1
    const base = this.#base
    if (this.#depth > 0 || base === undefined) return
    this.#base = undefined
    if (listOf(base) === listOf(this.#present)) {
      this.#present = base
      return
    }
    this.#past.push(base)
    this.#future = []
  }

  /**
   * Several edits as one undo step.
   * @param edits - Calls the edit operations.
   * @returns Whether the list changed.
   */
  group(edits: () => void): boolean {
    const list = this.toJson()
    this.beginGesture()
    try {
      edits()
    } finally {
      this.endGesture()
    }
    return this.toJson() !== list
  }
}
