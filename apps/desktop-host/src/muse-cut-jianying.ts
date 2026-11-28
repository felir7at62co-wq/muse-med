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
    const equivalent = EQUIVALENTS[transition.type]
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
