/**
 * Which of the edit card's transitions 剪映 has, and which a draft would have to leave out.
 *
 * The names are those of pyJianYingDraft's `TransitionType` (its default branch, read 2026-11-28); only members of its free section
 * are used, because a paid transition cannot be opened without a 剪映 membership. A transition of 剪映 is added to the segment
 * before the seam and runs over it.
 *
 * @module
 */
import type { CutState, Direction } from './muse-cut-state.ts'

/** A transition a 剪映 draft can carry. */
export interface JianyingTransition {
  /** The id of the segment before the seam, which is the one that carries the transition in 剪映. */
  readonly from: string
  readonly to: string
  /** The member of pyJianYingDraft's `TransitionType`. */
  readonly name: string
  readonly durationUs: number
  /** The type the card used. */
  readonly type: string
  /** What the 剪映 look loses, when it is not the same. */
  readonly approximate?: string
}

/** A transition a draft leaves out, with why. */
export interface DroppedTransition {
  readonly type: string
  readonly from: string
  readonly to: string
  readonly reason: string
}

interface Equivalent {
  readonly name: string | ((direction: Direction) => string)
  readonly approximate?: string
}

const PUSH: Readonly<Record<Direction, string>> = { left: '向左', right: '向右', up: '向上', down: '向下' }
const WIPE: Readonly<Record<Direction, string>> = { left: '向左擦除', right: '向右擦除', up: '向上擦除', down: '向下擦除' }

const EQUIVALENTS: Readonly<Record<string, Equivalent>> = {
  'cross-dissolve': { name: '叠化' },
  'dip-to-black': { name: '闪黑' },
  flash: { name: '闪白' },
  'dip-to-color': { name: '闪黑', approximate: 'the colour of the dip' },
  'soft-wipe': { name: '渐变擦除', approximate: 'the direction and the softness of the edge' },
  'clean-line-wipe': { name: direction => WIPE[direction], approximate: 'the white line along the edge' },
  'whip-pan': { name: direction => PUSH[direction], approximate: 'the motion blur' },
  'circle-wipe': { name: '圆形遮罩', approximate: 'the exact shape of the opening' },
  'anticipation-zoom': { name: '推近', approximate: 'the pull back before the push' },
  'organic-dissolve': { name: '叠化', approximate: 'the organic edge' },
  'glitch-cut': { name: '故障', approximate: 'the exact glitch' },
  'luma-blend': { name: '叠化', approximate: 'the brightness-driven blend' },
  'page-curl': { name: '翻页', approximate: 'the curl of the page' },
  'radial-blur': { name: '模糊', approximate: 'the radial direction' },
}

/** What a cut's transitions come to in 剪映. */
export interface JianyingTransitions {
  readonly mapped: readonly JianyingTransition[]
  readonly dropped: readonly DroppedTransition[]
}

/**
 * Sort the transitions of a cut into those 剪映 has an equivalent for and those it has none for.
 * @param cut - The cut the card saved.
 * @returns The transitions a draft can carry, and the ones it leaves out with the reason, for the tool result to tell the person.
 */
export function jianyingTransitions(cut: CutState): JianyingTransitions {
  const mapped: JianyingTransition[] = []
  const dropped: DroppedTransition[] = []
  for (const transition of cut.transitions) {
    // The type comes from cut.json, so only the table's own entries count, never a property every object has.
    const equivalent = Object.hasOwn(EQUIVALENTS, transition.type) ? EQUIVALENTS[transition.type] : undefined
    if (equivalent === undefined) {
      dropped.push({ type: transition.type, from: transition.from, to: transition.to, reason: '剪映里没有对应的转场' })
      continue
    }
    const name = typeof equivalent.name === 'string' ? equivalent.name : equivalent.name(transition.direction)
    mapped.push({
      from: transition.from, to: transition.to, name, durationUs: Math.round(transition.ms * 1000), type: transition.type,
      ...equivalent.approximate === undefined ? {} : { approximate: equivalent.approximate },
    })
  }
  return { mapped, dropped }
}

/** One clip of the draft: which file, which stretch of it, and where it lies on the timeline. */
export interface CutDraftSegment {
  readonly id: string
  readonly src: string
  readonly src_in_us: number
  readonly duration_us: number
  readonly start_us: number
  readonly volume: number
}

/** A transition the generator is asked to place on the clip before its seam. */
export interface CutDraftTransition {
  readonly type: string
  readonly from: string
  readonly to: string
  /** The member of pyJianYingDraft's `TransitionType`. */
  readonly name: string
  readonly duration_us: number
  readonly approximate?: string
}

/** What `generate_cut_draft.py` reads: the cut in microseconds, the transitions in 剪映's names, and the canvas. */
export interface CutDraftRequest {
  readonly name: string
  readonly episode: number
  readonly width: number
  readonly height: number
  readonly fps: number
  readonly watermark: boolean
  readonly subtitle_font?: string
  readonly segments: readonly CutDraftSegment[]
  readonly transitions: readonly CutDraftTransition[]
  /** Transitions 剪映 has no equivalent for; the generator adds those it cannot place itself. */
  readonly dropped_transitions: readonly DroppedTransition[]
  readonly cues: readonly { readonly text: string; readonly start_us: number; readonly end_us: number }[]
}

/** What the draft is made with, besides the cut. */
export interface CutDraftOptions {
  readonly name: string
  readonly width: number
  readonly height: number
  readonly fps: number
  readonly subtitleFont?: string
}

const us = (ms: number): number => Math.round(ms * 1000)

/** Rounding of a millisecond either way, which two neighbouring segments may differ by in a cut saved by an older card. */
const ROUNDING_US = 1000

/**
 * The segments of a cut as clips of one 剪映 track, which takes no overlap: each clip ends where the next one starts when the two
 * differ by a millisecond of rounding, a clip that runs further into the next one is cut there, and a real gap stays.
 * @param cut - The cut.
 * @returns The clips in timeline order.
 * @throws When two segments start at the same time, which no card makes.
 */
export function cutDraftSegments(cut: CutState): CutDraftSegment[] {
  const ordered = cut.segments.toSorted((left, right) => left.startMs - right.startMs)
  return ordered.map((segment, index) => {
    const start = us(segment.startMs)
    const own = us(segment.ms)
    const next = ordered[index + 1]
    const room = next === undefined ? own : us(next.startMs) - start
    const duration = Math.abs(room - own) <= ROUNDING_US ? room : Math.min(own, room)
    if (duration <= 0) throw new Error(`片段 ${segment.id} 和下一段在时间线上同时开始，没法放进剪映草稿`)
    return {
      id: segment.id, src: segment.src, src_in_us: us(segment.srcInMs), duration_us: duration, start_us: start, volume: segment.volume,
    }
  })
}

/**
 * The subtitle lines of a cut as pieces of one 剪映 text track, which takes no overlap either: a line still showing when the next one
 * starts ends there, and nothing goes past the end of the picture.
 * @param cut - The cut.
 * @param endUs - Where the picture ends.
 * @returns The lines in time order, without empty ones.
 */
export function cutDraftCues(cut: CutState, endUs: number): CutDraftRequest['cues'] {
  const lines = cut.timelineCues.filter(piece => piece.text.trim() !== '')
    .map(piece => ({ text: piece.text, start_us: us(piece.startMs), end_us: Math.min(us(piece.endMs), endUs) }))
    .toSorted((left, right) => left.start_us - right.start_us)
  return lines.flatMap((line, index) => {
    const end = Math.min(line.end_us, lines[index + 1]?.start_us ?? line.end_us)
    return end - line.start_us >= ROUNDING_US ? [{ ...line, end_us: end }] : []
  })
}

/** The watermark of a cut that has not been changed from the delivery standard; the draft generator draws only this one. */
const STANDARD_MARK = { text: '内容由AI生成', x: 1025 / 1080, y: 1810 / 1920, size: 44 }

/**
 * What the person should know about the text on the picture of a draft: the draft generator draws the standard watermark only.
 * @param cut - The cut the draft is made from.
 * @returns A note when a watermark was changed in the card, none otherwise.
 */
export function draftTextNotes(cut: CutState): string[] {
  const changed = (cut.texts ?? []).some(text => text.text !== STANDARD_MARK.text || Math.abs(text.x - STANDARD_MARK.x) > 1e-3
    || Math.abs(text.y - STANDARD_MARK.y) > 1e-3 || text.size !== STANDARD_MARK.size || text.startMs !== 0 || text.endMs !== undefined)
  return changed ? ['剪映草稿里的水印用标准文字和位置，已保存剪辑中改过的水印只在导出的视频里'] : []
}

/**
 * The request the cut draft generator reads.
 * @param cut - A cut whose sources were already checked to be videos of the project.
 * @param options - The draft's name, the canvas and the subtitle font.
 * @returns The request, with the transitions sorted into those 剪映 has and those it has none for.
 * @throws When two segments of the cut start at the same time.
 */
export function cutDraftRequest(cut: CutState, options: CutDraftOptions): CutDraftRequest {
  const { mapped, dropped } = jianyingTransitions(cut)
  const segments = cutDraftSegments(cut)
  const last = segments.at(-1)
  return {
    name: options.name, episode: cut.episode, width: options.width, height: options.height, fps: options.fps, watermark: cut.watermark,
    ...options.subtitleFont === undefined ? {} : { subtitle_font: options.subtitleFont },
    segments,
    transitions: mapped.map(item => ({
      type: item.type, from: item.from, to: item.to, name: item.name, duration_us: item.durationUs,
      ...item.approximate === undefined ? {} : { approximate: item.approximate },
    })),
    dropped_transitions: dropped,
    cues: cutDraftCues(cut, last === undefined ? 0 : last.start_us + last.duration_us),
  }
}
