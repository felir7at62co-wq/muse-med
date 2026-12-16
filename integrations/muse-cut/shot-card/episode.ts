/**
 * An episode as the chat's card host lists it (`cut-card-model.js` `episodeOf`), made into what the shot card cuts: one clip per
 * shot on the clock of the episode, the versions each shot can show, and the saved cut the export and the 剪映 draft read.
 *
 * The clock of an episode is the order its shots were planned in. A finished episode is one picture, so its shots are stretches of
 * it; an episode that is still being made is its video packages, each a stretch of that clock, filled as each video arrives. A
 * package that has no video yet is a placeholder version: its clips have no file and say where the package stands. No DOM here.
 *
 * @module
 */
import { covers, rangeOf } from '../src/cut.ts'
import type { Clip, NewClip, Take } from '../src/cut.ts'
import { MIN_SEGMENT_MS, segmentsOf } from '../card/segments.ts'

/** Where a video package stands while it is made (the host's `PackageStatus`). */
export type PackageStatus = 'waiting' | 'queued' | 'making' | 'failed' | 'unconfirmed' | 'ready' | 'media-unavailable'

/** One shot of the production, with its planned length. */
export interface ShotData { readonly id: string; readonly ms: number; readonly package?: number }

/** A newer version of a shot that the video project is making, or that failed, while the shot still shows its chosen one. */
export interface LatestData { readonly shot: string; readonly clipId: string; readonly status: PackageStatus; readonly reason?: string }

/** One video package of a production plan. */
export interface PackageData {
  readonly package: number
  readonly name: string
  readonly shots: readonly ShotData[]
  readonly status: PackageStatus
  readonly reason?: string
  /** The address of its video, once it is made. */
  readonly video?: string
  /** The clip of the video project the video is. */
  readonly clipId?: string
  readonly ms?: number
  /** The stretch of the video its shots play, when the video also covers other shots. */
  readonly part?: { readonly fromMs: number; readonly ms: number }
  readonly latest?: readonly LatestData[]
}

/** A subtitle line on the clock of the episode. */
export interface Cue { readonly id: string; readonly startMs: number; readonly endMs: number; readonly text: string; readonly speaker?: string }

/** One segment of a saved cut (`cut.json`). */
export interface SavedSegment {
  readonly id: string
  readonly segment?: string
  readonly src: string
  readonly srcInMs: number
  readonly srcOutMs: number
  readonly episodeFromMs: number
  readonly startMs: number
  readonly ms: number
  readonly volume: number
  readonly effects?: readonly string[]
  readonly rate?: number
  readonly waiting?: true
}

/** The saved cut as the card reads it back; what the card does not edit is kept as it was. */
export interface SavedCut {
  readonly segments: readonly SavedSegment[]
  readonly transitions?: readonly { readonly type: string; readonly ms: number; readonly direction: string; readonly from: string; readonly to: string; readonly xfade?: string; readonly fit?: string }[]
  readonly cues?: readonly Cue[]
  readonly sounds?: readonly Record<string, unknown>[]
  readonly texts?: readonly Record<string, unknown>[]
  readonly watermark?: boolean
  readonly revision?: number
}

/** One episode as the host lists it. */
export interface EpisodeData {
  readonly number: number
  readonly state: 'wait' | 'make' | 'plan' | 'done'
  readonly packages?: readonly PackageData[]
  readonly progress?: number
  /** The finished picture. */
  readonly video?: string
  readonly shots?: readonly ShotData[]
  readonly cues?: readonly Cue[]
  readonly cut?: SavedCut
  readonly epoch?: number
  readonly stale?: boolean
  /** Regenerated segments by segment id. */
  readonly versions?: Readonly<Record<string, { readonly src: string; readonly ms: number }>>
  readonly busy?: readonly string[]
  readonly byShot?: boolean
  readonly place?: { readonly project_id: string; readonly episode_id: string }
}

/** The one clock of an episode. */
export const CLOCK = 'E'
/** The key of the finished picture. */
export const PICTURE = 'E0'
/**
 * The key of the placeholder of a shot whose video has not come. Placeholders are kept by shot, not by package: the packages of a
 * video project are numbered in order and part or join as shots get other clips, so a package number names other shots later.
 */
export const waitingKey = (shot: string): string => `wait:${shot}`
/**
 * The key of one shot's stretch of a video: the video project's clip (or the plan's package) and the shot. The same clip covering the
 * same shot keeps its key however the packages are grouped, whether it is the chosen clip, a candidate, or one still being made.
 */
export const shotTakeKey = (video: string, shot: string): string => `${video}@${shot}`
/** The key of a regenerated segment. */
export const segmentKey = (segment: string): string => `v:${segment}`

/** A shot on the clock of the episode. */
export interface ShotSpan {
  readonly id: string
  /** From 1, in planned order. */
  readonly number: number
  readonly fromMs: number
  readonly ms: number
  /** The production segment it is regenerated with. */
  readonly segment: string
  readonly package?: number
}

/** A version of a stretch of the episode, as the card lists it. */
export interface TakeData extends Take {
  readonly state: 'queued' | 'running' | 'ready' | 'failed'
  readonly reason: string
  /** A placeholder for a shot whose package has no video yet. */
  readonly waiting?: PackageStatus
  /** The video project's clip, when the take is one. */
  readonly clipId?: string
  /** What a shot shows before anyone chose otherwise: the finished picture, its package's video, or its placeholder. */
  readonly base?: true
  /** The length of the whole file, when it is known. */
  readonly length?: number
}

/** What the card starts an episode from. */
export interface Plan {
  readonly shots: readonly ShotSpan[]
  readonly totalMs: number
  /** Every take the episode's clips can use now: the picture or the packages (placeholders too), and regenerated segments. */
  readonly takes: readonly TakeData[]
  /** The cut as it starts: the saved one, else one clip per shot. */
  readonly clips: readonly NewClip[]
  /** What the saved cut carries that the card does not edit, by clip id. */
  readonly carried: ReadonlyMap<string, Pick<SavedSegment, 'effects' | 'rate'>>
}

const sum = (shots: readonly { readonly ms: number }[]): number => shots.reduce((total, shot) => total + shot.ms, 0)

/** The words a package's place says, or a version's, when it has no picture. */
export function statusWords(status: PackageStatus): string {
  switch (status) {
    case 'waiting': return '待生成'
    case 'queued': return '排队'
    case 'making': return '生成中'
    case 'failed': return '失败'
    case 'unconfirmed': return '待确认'
    case 'media-unavailable': return '待取成片'
    case 'ready': return ''
  }
}

/** How a take whose package has no video is drawn: being made, or stopped. */
export function stateOfStatus(status: PackageStatus): TakeData['state'] {
  if (status === 'ready') return 'ready'
  if (status === 'queued' || status === 'waiting') return 'queued'
  if (status === 'making') return 'running'
  return 'failed'
}

/**
 * The shots of an episode on its clock, each with its production segment.
 * @param episode - The episode.
 * @returns The shots in planned order.
 */
export function shotsOf(episode: EpisodeData): ShotSpan[] {
  const minMs = episode.byShot === true ? 0 : MIN_SEGMENT_MS
  const out: ShotSpan[] = []
  let at = 0
  const groups: { shots: readonly ShotData[]; package: number | undefined }[] = episode.state === 'plan'
    ? (episode.packages ?? []).map(item => ({ shots: item.shots, package: item.package }))
    : [{ shots: episode.shots ?? [], package: undefined }]
  for (const group of groups) {
    // No segment spans two packages: each package is made as one video.
    for (const segment of segmentsOf(group.shots, minMs)) {
      for (const shot of segment.shots) {
        const known = group.shots.find(item => item.id === shot.id)
        const number = group.package ?? known?.package
        out.push({ id: shot.id, number: out.length + 1, fromMs: at, ms: shot.ms, segment: segment.id, ...number === undefined ? {} : { package: number } })
        at += shot.ms
      }
    }
  }
  return out
}

/**
 * The takes an episode starts with.
 * @param episode - The episode.
 * @param shots - Its shots ({@link shotsOf}).
 * @returns The picture of a finished episode, or for every shot of a plan its stretch of its package's video (a placeholder while
 *   there is none) and the newer version being made of it, and one take per regenerated segment.
 */
export function takesOf(episode: EpisodeData, shots: readonly ShotSpan[]): TakeData[] {
  const total = sum(shots)
  const takes: TakeData[] = []
  if (episode.state === 'done' && typeof episode.video === 'string' && total > 0) {
    takes.push({ key: PICTURE, video: CLOCK, from: 0, to: total, source: episode.video, lo: 0, hi: total, state: 'ready', reason: '', base: true, length: total })
  }
  if (episode.state === 'plan') {
    const spans = new Map(shots.map(shot => [shot.id, shot]))
    for (const item of episode.packages ?? []) {
      const planned = sum(item.shots)
      if (planned <= 0) continue
      const ready = item.status === 'ready' && typeof item.video === 'string'
      // A package's video is shared out over its shots by their planned lengths, as the host shares out a clip of several shots.
      const first = item.part?.fromMs ?? 0
      const length = Math.max(1, item.part?.ms ?? item.ms ?? planned)
      let inside = 0
      for (const shot of item.shots) {
        const span = spans.get(shot.id)
        const ms = shot.ms
        if (span === undefined || ms <= 0) continue
        const from = span.fromMs, to = span.fromMs + span.ms
        if (ready) {
          const lo = first + Math.round(inside / planned * length), hi = first + Math.round((inside + ms) / planned * length)
          takes.push({ key: shotTakeKey(item.clipId ?? `pkg:${String(item.package)}`, shot.id), video: CLOCK, from, to, source: item.video!, lo, hi: Math.max(lo + 1, hi),
            state: 'ready', reason: '', base: true, ...item.clipId === undefined ? {} : { clipId: item.clipId },
            ...item.ms === undefined ? {} : { length: item.ms } })
        } else {
          takes.push({ key: waitingKey(shot.id), video: CLOCK, from, to, source: '', lo: from, hi: to,
            state: stateOfStatus(item.status), reason: item.reason ?? '', waiting: item.status, base: true })
        }
        inside += ms
      }
      // A newer version of a shot that keeps showing its chosen one: it stands on the shot while it is made, or says why it failed.
      for (const job of item.latest ?? []) {
        const span = spans.get(job.shot)
        if (span === undefined || job.status === 'ready' || job.status === 'media-unavailable' || job.status === 'waiting') continue
        takes.push({ key: shotTakeKey(job.clipId, job.shot), video: CLOCK, from: span.fromMs, to: span.fromMs + span.ms, source: '', lo: 0, hi: span.ms,
          state: stateOfStatus(job.status), reason: job.reason ?? (job.status === 'unconfirmed' ? statusWords(job.status) : ''), clipId: job.clipId })
      }
    }
  }
  // A segment made again plays its own file from the start, over the stretch of the segment.
  const segments = new Map<string, { from: number; to: number }>()
  for (const shot of shots) {
    const had = segments.get(shot.segment)
    segments.set(shot.segment, { from: had?.from ?? shot.fromMs, to: shot.fromMs + shot.ms })
  }
  for (const [segment, version] of Object.entries(episode.versions ?? {})) {
    const span = segments.get(segment)
    if (span === undefined || !(version.ms > 0)) continue
    takes.push({ key: segmentKey(segment), video: CLOCK, from: span.from, to: span.to, source: version.src, lo: 0, hi: version.ms, state: 'ready', reason: '', length: version.ms })
  }
  return takes
}

/** The take a new clip of a shot starts with: the picture, or its package's video, placeholder or not. */
function baseTakeOf(takes: readonly TakeData[], shot: ShotSpan): TakeData | undefined {
  const span = { video: CLOCK, from: shot.fromMs, to: shot.fromMs + shot.ms }
  return takes.find(take => take.base === true && covers(take, span))
}

/**
 * What the card starts an episode from.
 * @param episode - The episode.
 * @param restoring - Whether the episode's saved cut is restored; without it every shot gets one clip.
 * @returns The shots, the takes and the clips; a saved cut is restored, every other episode starts with one clip per shot.
 */
export function planOf(episode: EpisodeData, restoring = true): Plan {
  const shots = shotsOf(episode)
  const takes = takesOf(episode, shots)
  const carried = new Map<string, Pick<SavedSegment, 'effects' | 'rate'>>()
  const fresh = shots.flatMap((shot): NewClip[] => {
    const take = baseTakeOf(takes, shot)
    return take === undefined ? [] : [{ id: shot.id, span: { video: CLOCK, from: shot.fromMs, to: shot.fromMs + shot.ms }, take, shot: shot.id }]
  })
  const saved = restoring ? episode.cut?.segments ?? [] : []
  const restored = saved.length === 0 ? undefined : restore(saved, shots, takes, carried)
  return { shots, totalMs: sum(shots), takes: restored?.takes ?? takes, clips: restored?.clips ?? fresh, carried }
}

/** The clips of a saved cut, with a take of their own for a file no take of the episode names any more. */
function restore(saved: readonly SavedSegment[], shots: readonly ShotSpan[], takes: readonly TakeData[], carried: Map<string, Pick<SavedSegment, 'effects' | 'rate'>>): { clips: NewClip[]; takes: TakeData[] } {
  const all = [...takes]
  const clips: NewClip[] = []
  for (const segment of saved) {
    const rate = segment.rate !== undefined && segment.rate > 0 ? segment.rate : 1
    const from = segment.episodeFromMs
    const span = { video: CLOCK, from, to: from + segment.ms * rate }
    const shot = shots.find(item => from >= item.fromMs - 1 && from < item.fromMs + item.ms) ?? shots.find(item => item.segment === segment.segment)
    let take: TakeData | undefined
    if (segment.waiting === true) {
      take = all.find(item => item.waiting !== undefined && covers(item, span))
      if (take === undefined) {
        // A placeholder saved over several shots: each shot inside it waits on its own placeholder now.
        const inside = all.filter(item => item.waiting !== undefined && item.from >= span.from - 1 && item.to <= span.to + 1)
        inside.forEach((item, index) => {
          const own = shots.find(other => Math.abs(other.fromMs - item.from) <= 1)
          clips.push({ id: index === 0 ? segment.id : `${segment.id}~w${String(index)}`, span: { video: CLOCK, from: item.from, to: item.to }, take: item,
            ...own === undefined ? {} : { shot: own.id }, volume: segment.volume })
        })
        continue
      }
    } else {
      take = all.find(item => item.source === segment.src && covers(item, span))
      if (take === undefined) {
        // A file the episode no longer lists (a version that was replaced): the clip keeps the stretch it had.
        take = { key: `file:${segment.src}|${String(from)}`, video: CLOCK, from: span.from, to: span.to, source: segment.src, lo: segment.srcInMs, hi: segment.srcOutMs, state: 'ready', reason: '' }
        all.push(take)
      }
    }
    if (take === undefined) continue
    if (segment.effects !== undefined || segment.rate !== undefined) carried.set(segment.id, { ...segment.effects === undefined ? {} : { effects: segment.effects }, ...segment.rate === undefined ? {} : { rate: segment.rate } })
    clips.push({ id: segment.id, span, take, ...shot === undefined ? {} : { shot: shot.id },
      ...segment.waiting === true ? {} : { inMs: segment.srcInMs, outMs: segment.srcOutMs }, volume: segment.volume })
  }
  return { clips, takes: all }
}

/** The shot a clip shows: the one its first moment lies in. */
export function shotOfClip(shots: readonly ShotSpan[], clip: Pick<Clip, 'from' | 'shot'>): ShotSpan | undefined {
  return shots.find(item => item.id === clip.shot) ?? shots.find(item => clip.from >= item.fromMs - 1 && clip.from < item.fromMs + item.ms)
}

/** Where a clip's first frame lies on the clock of the episode. */
export function clipFromMs(clip: Pick<Clip, 'from' | 'to' | 'lo' | 'hi' | 'inMs'>): number {
  const scale = (clip.to - clip.from) / Math.max(1, clip.hi - clip.lo)
  return Math.round(clip.from + (clip.inMs - clip.lo) * scale)
}

/** A subtitle line placed on the edited timeline. */
export interface PlacedCue { readonly cue: string; readonly startMs: number; readonly endMs: number; readonly text: string }

/** One clip of the cut with where it lies once the clips are joined. */
interface Laid { readonly clip: Clip; readonly startMs: number; readonly ms: number; readonly fromMs: number; readonly rate: number }

function laid(clips: readonly Clip[], carried: ReadonlyMap<string, Pick<SavedSegment, 'effects' | 'rate'>>): Laid[] {
  let at = 0
  return clips.map((clip) => {
    const rate = carried.get(clip.id)?.rate ?? 1
    const ms = Math.max(1, Math.round((clip.outMs - clip.inMs) / rate))
    const item = { clip, startMs: at, ms, fromMs: clipFromMs(clip), rate }
    at += ms
    return item
  })
}

/**
 * Place the subtitle lines on the edited timeline, as the export burns them.
 * @param cues - The lines on the clock of the episode.
 * @param clips - The cut.
 * @param carried - The speed of a clip a saved cut kept.
 * @returns The pieces of each line still in the cut, in time order.
 */
export function placeCues(cues: readonly Cue[], clips: readonly Clip[], carried: ReadonlyMap<string, Pick<SavedSegment, 'effects' | 'rate'>> = new Map()): PlacedCue[] {
  const placed: PlacedCue[] = []
  const lay = laid(clips, carried)
  for (const cue of cues) {
    for (const item of lay) {
      const span = (item.clip.to - item.clip.from) / Math.max(1, item.clip.hi - item.clip.lo)
      const end0 = item.fromMs + (item.clip.outMs - item.clip.inMs) * span
      const start = Math.max(cue.startMs, item.fromMs)
      const end = Math.min(cue.endMs, end0)
      if (end - start < 1) continue
      const scale = item.ms / Math.max(1, end0 - item.fromMs)
      placed.push({ cue: cue.id, startMs: item.startMs + Math.round((start - item.fromMs) * scale), endMs: item.startMs + Math.round((end - item.fromMs) * scale), text: cue.text })
    }
  }
  return placed.toSorted((left, right) => left.startMs - right.startMs)
}

/** The saved state of an edited episode, as the host's `cut.json` holds it. */
export interface CutState {
  readonly version: 1
  readonly episode: number
  readonly fps: number
  readonly watermark: boolean
  readonly segments: readonly SavedSegment[]
  readonly transitions: readonly NonNullable<SavedCut['transitions']>[number][]
  readonly cues: readonly Cue[]
  readonly timelineCues: readonly PlacedCue[]
  readonly totalMs: number
  readonly sounds?: readonly Record<string, unknown>[]
  readonly texts?: readonly Record<string, unknown>[]
}

/** The watermark an episode gets when nothing says otherwise (`card/cut.ts` `DEFAULT_WATERMARK`). */
const DEFAULT_WATERMARK = { id: 'watermark', kind: 'watermark', text: '内容由AI生成', startMs: 0, x: 1025 / 1080, y: 1810 / 1920, size: 44 }

/**
 * The cut the host saves for an episode.
 * @param episode - The episode, with the cut it was saved with.
 * @param clips - The cut on the card.
 * @param plan - What the episode started from.
 * @param segmentOf - The production segment of a clip.
 * @returns The state the export and the 剪映 draft read; what the card does not edit comes from the saved cut.
 */
export function cutStateOf(episode: EpisodeData, clips: readonly Clip[], plan: Pick<Plan, 'carried'>, segmentOf: (clip: Clip) => string): CutState {
  const lay = laid(clips, plan.carried)
  const segments = lay.map(({ clip, startMs, ms, fromMs }): SavedSegment => {
    const keep = plan.carried.get(clip.id)
    const waiting = clip.source === ''
    return {
      id: clip.id, segment: segmentOf(clip), src: waiting ? '' : clip.source, srcInMs: clip.inMs, srcOutMs: clip.outMs, episodeFromMs: fromMs,
      startMs, ms, volume: clip.volume, ...keep?.effects === undefined || keep.effects.length === 0 ? {} : { effects: keep.effects },
      ...keep?.rate === undefined || keep.rate === 1 ? {} : { rate: keep.rate }, ...waiting ? { waiting: true as const } : {},
    }
  })
  const ids = new Set(clips.map(clip => clip.id))
  const transitions = (episode.cut?.transitions ?? []).filter(item => ids.has(item.from) && ids.has(item.to))
  const cues = [...(episode.cut?.cues ?? episode.cues ?? [])]
  const last = segments.at(-1)
  const texts = episode.cut?.texts ?? (episode.cut?.watermark === false ? [] : [DEFAULT_WATERMARK])
  return {
    version: 1, episode: episode.number, fps: 30, watermark: texts.some(text => text['kind'] === 'watermark'), segments, transitions, cues,
    texts, timelineCues: placeCues(cues, clips, plan.carried), totalMs: last === undefined ? 0 : last.startMs + last.ms,
    ...episode.cut?.sounds === undefined || episode.cut.sounds.length === 0 ? {} : { sounds: episode.cut.sounds },
  }
}

/** One selected stretch of the cut, as the chat quotes it. */
export interface Range {
  /** Its place in the cut, from 1. */
  readonly index: number
  readonly shots: readonly string[]
  readonly atMs: number
  readonly toMs: number
  readonly src: string
  readonly srcInMs: number
  readonly srcOutMs: number
  readonly lines: readonly string[]
  readonly clipId?: string
  /** The production segment the shot is made again with, and its whole planned length. */
  readonly segment?: string
  readonly segmentMs?: number
}

/** What the card hands the chat for the selected clips: each one's place, file and lines, and the shots they show. */
export interface Selection {
  readonly episode: number
  readonly ranges: readonly Range[]
  /** The shots, in the order of the cut, each once. */
  readonly shots: readonly string[]
  readonly fromMs: number
  readonly toMs: number
  readonly ms: number
  readonly segment: string
  readonly place?: { readonly project_id: string; readonly episode_id: string; readonly shot_ids: readonly string[] }
}

/**
 * The selected clips as one request: every clip with where it lies, where its picture comes from and the lines over it. Clips that
 * are not next to each other stay apart; nothing between them is added.
 * @param episode - The episode.
 * @param layout - The cut in order, with each clip's start and end.
 * @param picked - The ids of the selected clips.
 * @param shots - The shots of the episode.
 * @param takes - The takes, to name the video project's clip a picture is.
 * @param carried - What the saved cut kept, for the speed of a clip.
 * @returns The request, or undefined when nothing is selected.
 */
export function selectionOf(
  episode: EpisodeData, layout: readonly { readonly clip: Clip; readonly start: number; readonly end: number; readonly index: number }[], picked: ReadonlySet<string>,
  shots: readonly ShotSpan[], takes: readonly Pick<TakeData, 'key' | 'clipId'>[], carried: ReadonlyMap<string, Pick<SavedSegment, 'effects' | 'rate'>> = new Map(),
): Selection | undefined {
  const cues = episode.cut?.cues ?? episode.cues ?? []
  const placed = placeCues(cues, layout.map(item => item.clip), carried)
  const ranges = layout.filter(item => picked.has(item.clip.id)).map((item): Range => {
    const shot = shotOfClip(shots, item.clip)
    const clipId = takes.find(take => take.key === item.clip.take)?.clipId
    const lines = [...new Map(placed.filter(cue => cue.endMs > item.start && cue.startMs < item.end).map(cue => [cue.cue, cue.text])).values()]
    const segmentMs = shot === undefined ? 0 : shots.filter(other => other.segment === shot.segment).reduce((total, other) => total + other.ms, 0)
    return { index: item.index + 1, shots: shot === undefined ? [] : [shot.id], atMs: item.start, toMs: item.end, src: item.clip.source,
      srcInMs: item.clip.inMs, srcOutMs: item.clip.outMs, lines, ...clipId === undefined ? {} : { clipId },
      ...shot === undefined ? {} : { segment: shot.segment, segmentMs } }
  })
  const first = ranges[0], last = ranges.at(-1)
  if (first === undefined || last === undefined) return undefined
  const ids = [...new Set(ranges.flatMap(range => range.shots))]
  const segment = shots.find(item => item.id === ids[0])?.segment ?? ''
  return {
    episode: episode.number, ranges, shots: ids, fromMs: first.atMs, toMs: last.toMs, ms: ranges.reduce((total, range) => total + range.toMs - range.atMs, 0), segment,
    ...episode.place === undefined ? {} : { place: { ...episode.place, shot_ids: ids } },
  }
}

/** The range of a take a clip of a shot shows. */
export const rangeIn = rangeOf
