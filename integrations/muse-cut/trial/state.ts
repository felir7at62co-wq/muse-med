// What the page knows: sample media, the cut list, the versions of every shot, and what the reader is looking at.
import { Cut, covers, rangeOf } from '../src/cut.ts'
import type { Clip, Span, Take } from '../src/cut.ts'
import { $ } from './util.ts'

// ── media ──
interface MediaFile { durationMs: number; video: string; strip: string }
interface Point { t: number; s: number }
interface Found { cuts: Point[]; peaks: Point[]; duration: number }
interface Packed { media: Record<string, MediaFile>; found: Record<'a0' | 'b0', Found> }

const packed = JSON.parse($('media').textContent ?? '{}') as Packed
const STEP_MS = 500
const FRAME_W = 144, FRAME_H = 256

function blobUrl(base64: string, type: string): string {
  const raw = atob(base64)
  const bytes = new Uint8Array(raw.length)
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index)
  return URL.createObjectURL(new Blob([bytes], { type }))
}
const urls = new Map<string, string>()
const strips = new Map<string, HTMLImageElement>()
const loading: Promise<unknown>[] = []
for (const [source, file] of Object.entries(packed.media)) {
  urls.set(source, blobUrl(file.video, 'video/mp4'))
  const image = new Image()
  loading.push(new Promise((resolve) => { image.onload = resolve; image.onerror = resolve }))
  image.src = `data:image/jpeg;base64,${file.strip}`
  strips.set(source, image)
}
/** Resolves when every filmstrip can be drawn. */
export const stripsReady = Promise.all(loading)
export const urlOf = (source: string): string => urls.get(source) ?? ''
export const mediaLength = (source: string): number => packed.media[source]?.durationMs ?? 0

/** Draw the frame of a source near `ms`, inside `lo`-`hi`, cropped to fill the box. */
export function drawFrame(context: CanvasRenderingContext2D, source: string, ms: number, lo: number, hi: number, x: number, y: number, width: number, height: number): void {
  const image = strips.get(source)
  if (image === undefined || !image.complete || image.naturalWidth === 0) return
  const last = Math.floor(image.naturalWidth / FRAME_W) - 1
  const first = Math.ceil((lo + 1) / STEP_MS), end = Math.floor((hi - 20) / STEP_MS)
  const near = Math.round(ms / STEP_MS)
  const index = Math.max(0, Math.min(last, first <= end ? Math.max(first, Math.min(end, near)) : near))
  const scale = Math.max(width / FRAME_W, height / FRAME_H)
  const sw = width / scale, sh = height / scale
  context.drawImage(image, index * FRAME_W + (FRAME_W - sw) / 2, (FRAME_H - sh) / 2, sw, sh, x, y, width, height)
}

/** One frame on its own canvas: posters, chips, the picture that flies to the message box. */
export function poster(source: string, lo: number, hi: number, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  const ratio = Math.min(2, window.devicePixelRatio || 1)
  canvas.width = Math.round(width * ratio)
  canvas.height = Math.round(height * ratio)
  const context = canvas.getContext('2d')
  if (context !== null) drawFrame(context, source, lo + 120, lo, hi, 0, 0, canvas.width, canvas.height)
  return canvas
}

// ── versions ──
export interface Version extends Take {
  state: 'queued' | 'running' | 'ready' | 'failed'
  /** 0 to 1 while it runs. */
  progress: number
  reason: string
  /** Finished and not looked at yet. */
  fresh: boolean
}
export const versions: Version[] = []
export const version = (key: string): Version | undefined => versions.find(item => item.key === key)
/** Every version of a stretch, oldest first; the first is the video the shot was cut from. */
export const versionsOf = (span: Span): Version[] => versions.filter(item => covers(item, span))
export const numberOf = (span: Span, key: string): number => versionsOf(span).findIndex(item => item.key === key) + 1
/** The versions of a stretch that are being made. */
export const jobsOf = (span: Span): Version[] => versionsOf(span).filter(item => item.state === 'queued' || item.state === 'running')
export const freshOf = (span: Span): boolean => versionsOf(span).some(item => item.fresh)
export const takeRange = (take: Take, span: Span): [number, number] => rangeOf(take, span)

let made = 0
export function addVersion(take: Omit<Take, 'key'>, rest: Partial<Pick<Version, 'state' | 'progress' | 'reason' | 'fresh'>> = {}, key?: string): Version {
  made += 1
  const item: Version = { ...take, key: key ?? `v${String(made)}`, state: 'ready', progress: 1, reason: '', fresh: false, ...rest }
  versions.push(item)
  return item
}

// ── the two sample videos, cut where the detector cut them ──
/** Where a video was cut automatically, and where it may still have a cut. Milliseconds on its clock. */
export const points: Record<string, { cuts: number[]; maybe: number[] }> = {}
function detected(source: 'a0' | 'b0', video: string): { id: string; span: Span; take: Take }[] {
  const found = packed.found[source]
  const length = mediaLength(source)
  const cuts = found.cuts.map(point => Math.round(point.t * 1000))
  points[video] = { cuts, maybe: found.peaks.map(point => Math.round(point.t * 1000)).filter(ms => ms > 400 && ms < length - 400) }
  const base = addVersion({ video, from: 0, to: length, source, lo: 0, hi: length }, {}, `${video}0`)
  const edges = [0, ...cuts, length]
  return edges.slice(1).map((to, index) => ({ id: `${video}${String(index + 1)}`, span: { video, from: edges[index]!, to }, take: base }))
}
const first = detected('a0', 'A')
/** The video that is still being made when the page opens. */
export const second = { clips: detected('b0', 'B'), length: mediaLength('b0') }
export const cut = new Cut(first)

/** The media a new version of a stretch gets in this trial: the other looks of the same stretch, in turn. */
export function nextLook(span: Span): string {
  const names = span.video === 'A' ? ['a1', 'a2'] : ['b1', 'b2']
  const had = versionsOf(span).filter(item => item.source !== `${span.video.toLowerCase()}0` && item.state !== 'failed').length
  return names[had % names.length]!
}

// ── what the reader is looking at ──
export interface Placed { readonly clip: Clip; readonly start: number; readonly end: number; readonly index: number }
export interface View { readonly clip: string; readonly key: string; compare: boolean }
export const state = {
  layout: [] as Placed[],
  selected: first[0]?.id as string | undefined,
  /** Further selected clips. */
  also: new Set<string>(),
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
/** Draw a part of the page whenever something changed. */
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
  if (chosen() === undefined) state.selected = placedAt(Math.min(state.playhead, Math.max(0, at - 1)))?.clip.id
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
