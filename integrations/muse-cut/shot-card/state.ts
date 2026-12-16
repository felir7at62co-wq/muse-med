// What the card knows: the cut list, the versions of every shot, and what the reader is looking at.
import { Cut, covers, rangeOf } from '../src/cut.ts'
import type { Clip, Span, Take } from '../src/cut.ts'

export { drawFrame, poster, urlOf, mediaLength } from './media.ts'

// ── versions ──
export interface Version extends Take {
  state: 'queued' | 'running' | 'ready' | 'failed'
  /** 0 to 1 while it runs; the host reports no share, so a running version shows that it runs, not how far. */
  progress: number
  reason: string
  /** Finished and not looked at yet. */
  fresh: boolean
  /** A placeholder for a package that has no video yet: what its place says. */
  waiting?: string
  /** The video project's clip this version is. */
  clipId?: string
}
export const versions: Version[] = []
export const version = (key: string): Version | undefined => versions.find(item => item.key === key)
/** Every version of a stretch, oldest first; placeholders of packages are not versions of their own. */
export const versionsOf = (span: Span): Version[] => versions.filter(item => item.waiting === undefined && covers(item, span))
export const numberOf = (span: Span, key: string): number => versionsOf(span).findIndex(item => item.key === key) + 1
/** The versions of a stretch that are being made. */
export const jobsOf = (span: Span): Version[] => versionsOf(span).filter(item => item.state === 'queued' || item.state === 'running')
export const freshOf = (span: Span): boolean => versionsOf(span).some(item => item.fresh)
export const takeRange = (take: Take, span: Span): [number, number] => rangeOf(take, span)

/** Add a version, or bring the one with this key up to date. */
export function putVersion(take: Take, rest: Partial<Pick<Version, 'state' | 'progress' | 'reason' | 'fresh' | 'waiting' | 'clipId'>> = {}): Version {
  const had = version(take.key)
  if (had !== undefined) {
    Object.assign(had, take, rest)
    if (rest.waiting === undefined) delete had.waiting
    return had
  }
  const item: Version = { ...take, state: 'ready', progress: 1, reason: '', fresh: false, ...rest }
  versions.push(item)
  return item
}
/** Forget every version: another episode is shown. */
export function clearVersions(): void { versions.length = 0 }

/** Where a video was cut automatically, and where it may still have a cut. The host detects none, so no marks are offered. */
export const points: Record<string, { cuts: number[]; maybe: number[] }> = {}

/** The cut list of the episode on the card; a new episode or a newer saved cut replaces it. */
export let cut = new Cut([])
export function setCut(next: Cut): void { cut = next }

// ── what the reader is looking at ──
export interface Placed { readonly clip: Clip; readonly start: number; readonly end: number; readonly index: number }
export interface View { readonly clip: string; readonly key: string; compare: boolean }
export const state = {
  layout: [] as Placed[],
  selected: undefined as string | undefined,
  /** Further selected clips. */
  also: new Set<string>(),
  /** The reader took every clip out of the selection; nothing is selected again by itself. */
  selectionCleared: false,
  playhead: 0,
  /** A version on the big picture instead of the cut. */
  view: undefined as View | undefined,
  /** A drag is going on. */
  busy: false,
  /** The reader has touched the strip. */
  touched: false,
}
export const placed = (id: string | undefined): Placed | undefined => state.layout.find(item => item.clip.id === id)
export const chosen = (): Placed | undefined => placed(state.selected)
export const total = (): number => cut.durationMs
export function placedAt(ms: number): Placed | undefined {
  return state.layout.find(item => ms < item.end) ?? state.layout.at(-1)
}
/** Every selected clip, in playing order. */
export const picked = (): Placed[] => state.layout.filter(item => item.clip.id === state.selected || state.also.has(item.clip.id))

// ── drawing ──
type Draw = () => void
const draws: Draw[] = []
/** Draw a part of the card whenever something changed. */
export const onChange = (draw: Draw): void => { draws.push(draw) }

/** Recount the clips and draw everything. */
export function refresh(): void {
  let at = 0
  state.layout = cut.clips().map((clip, index) => {
    const item = { clip, start: at, end: at + clip.outMs - clip.inMs, index }
    at = item.end
    return item
  })
  state.playhead = Math.max(0, Math.min(state.playhead, at))
  if (chosen() === undefined && !state.selectionCleared) state.selected = placedAt(Math.min(state.playhead, Math.max(0, at - 1)))?.clip.id
  for (const id of [...state.also]) if (id === state.selected || placed(id) === undefined) state.also.delete(id)
  const view = state.view
  if (view !== undefined) {
    const clip = placed(view.clip)?.clip, take = version(view.key)
    if (clip === undefined || take === undefined || !covers(take, clip) || state.selected !== view.clip) state.view = undefined
  }
  for (const draw of draws) draw()
}

// ── edits ──
const before: (() => void)[] = [], after: (() => void)[] = []
/** Run before every edit (playback stops) and after one that changed the list. */
export const onEdit = (run: () => void, done: () => void): void => { before.push(run); after.push(done) }
/** Make one edit; everything is drawn again, and the picture follows the playhead. */
export function edit(change: () => boolean, around: (draw: () => void) => void = draw => { draw() }): boolean {
  for (const run of before) run()
  state.view = undefined
  let changed = false
  around(() => { changed = change(); refresh() })
  if (changed) for (const run of after) run()
  return changed
}
