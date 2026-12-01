/**
 * The transitions of OpenChatCut that Muse renders itself, without Remotion: in the preview with CSS, in the export with
 * ffmpeg's `xfade`, in the 剪映 draft where 剪映 has an equivalent. Each OpenChatCut type maps to one `xfade` transition;
 * `fit` says how close that is. A type with no equivalent falls back to a cross dissolve and is not offered in the card.
 *
 * @module
 */

/** How close the rendered look is to OpenChatCut's own. */
export type Fit = 'exact' | 'approximate' | 'fallback'

/** A direction a wipe or slide moves in. */
export type Direction = 'left' | 'right' | 'up' | 'down'

interface Entry {
  /** The `xfade` name; a function when the name depends on the direction. */
  readonly xfade: string | ((direction: Direction) => string)
  readonly fit: Fit
  /** What the look loses. */
  readonly drops?: string
  /** The label shown in the card; none for a type the card does not offer. */
  readonly label?: string
}

const byDirection = (prefix: string) => (direction: Direction): string => `${prefix}${direction}`

/** OpenChatCut's visual transition types. */
export type TransitionKind = 'cross-dissolve' | 'dip-to-black' | 'flash' | 'dip-to-color' | 'soft-wipe' | 'clean-line-wipe' | 'whip-pan'
  | 'circle-wipe' | 'anticipation-zoom' | 'organic-dissolve' | 'glitch-cut' | 'luma-blend' | 'page-curl' | 'rack-focus' | 'impact-shake'
  | 'radial-blur' | 'custom-shader'

/** OpenChatCut's visual transition types, and what renders each. */
export const TRANSITIONS: Readonly<Record<TransitionKind, Entry>> = {
  'cross-dissolve': { xfade: 'fade', fit: 'exact', label: '叠化' },
  'dip-to-black': { xfade: 'fadeblack', fit: 'exact', label: '闪黑' },
  flash: { xfade: 'fadewhite', fit: 'exact', label: '闪白' },
  'dip-to-color': { xfade: 'fadeblack', fit: 'approximate', drops: 'the chosen colour; it dips to black', label: '闪色' },
  'soft-wipe': { xfade: byDirection('smooth'), fit: 'approximate', drops: 'the exact softness of the edge', label: '柔化擦除' },
  'clean-line-wipe': { xfade: byDirection('wipe'), fit: 'approximate', drops: 'the white line along the edge', label: '划线擦除' },
  'whip-pan': { xfade: byDirection('slide'), fit: 'approximate', drops: 'the motion blur', label: '甩镜' },
  'circle-wipe': { xfade: 'circleopen', fit: 'approximate', drops: 'the exact easing', label: '圆形擦除' },
  'anticipation-zoom': { xfade: 'zoomin', fit: 'approximate', drops: 'the pull-back before the push', label: '推进' },
  'organic-dissolve': { xfade: 'dissolve', fit: 'approximate', drops: 'the light bloom', label: '光溶' },
  'glitch-cut': { xfade: 'pixelize', fit: 'approximate', drops: 'the colour split and scan lines', label: '故障切换' },
  'luma-blend': { xfade: 'fade', fit: 'approximate', drops: 'the brightness-driven blend', label: '叠加' },
  'page-curl': { xfade: 'fade', fit: 'fallback', drops: 'the page curl; ffmpeg has no equivalent' },
  'rack-focus': { xfade: 'fade', fit: 'fallback', drops: 'the focus pull' },
  'impact-shake': { xfade: 'fade', fit: 'fallback', drops: 'the shake' },
  'radial-blur': { xfade: 'fade', fit: 'fallback', drops: 'the radial blur' },
  'custom-shader': { xfade: 'fade', fit: 'fallback', drops: 'the custom shader' },
}

/**
 * The `xfade` transition that renders an OpenChatCut transition.
 * @param type - The OpenChatCut transition type.
 * @param direction - The direction of a wipe or slide; left when not given.
 * @returns The `xfade` name, how close it is, and what the look loses.
 */
export function xfadeFor(type: string, direction: Direction = 'left'): { name: string; fit: Fit; drops?: string } {
  const entry = isTransitionKind(type) ? TRANSITIONS[type] : TRANSITIONS['custom-shader']
  const name = typeof entry.xfade === 'function' ? entry.xfade(direction) : entry.xfade
  return { name, fit: entry.fit, ...(entry.drops === undefined ? {} : { drops: entry.drops }) }
}

/**
 * Whether a type read from a saved cut is one of OpenChatCut's transition types.
 * @param type - The type as saved.
 * @returns True for a type of {@link TRANSITIONS}, and never for a property every object has.
 */
export function isTransitionKind(type: string): type is TransitionKind {
  return Object.hasOwn(TRANSITIONS, type)
}

/**
 * The types the card offers, with their labels.
 * @returns Pairs of type and label, for the types Muse renders itself.
 */
export function offeredTransitions(): [TransitionKind, string][] {
  return Object.entries(TRANSITIONS).flatMap(([type, entry]): [TransitionKind, string][] => (entry.label === undefined || !isTransitionKind(type) ? [] : [[type, entry.label]]))
}

/** The look of the two pictures at one moment of a transition. */
export interface Look {
  readonly outgoing: Readonly<Record<string, string>>
  readonly incoming: Readonly<Record<string, string>>
  /** A colour the picture dips through, when the transition has one. */
  readonly backdrop?: string
}

const clamp = (value: number): number => Math.min(1, Math.max(0, value))

/**
 * What the preview shows part way through a transition, with CSS properties.
 * @param xfade - The `xfade` name from {@link xfadeFor}.
 * @param progress - 0 at the start, 1 at the end.
 * @returns The style of the outgoing and the incoming picture.
 */
export function lookAt(xfade: string, progress: number): Look {
  const p = clamp(progress)
  // The incoming picture is uncovered from the side the wipe comes from: wipeleft moves its edge leftward from the right.
  const edge = (side: string): string => {
    const hidden = String((1 - p) * 100)
    return side === 'left' ? `inset(0 0 0 ${hidden}%)` : side === 'right' ? `inset(0 ${hidden}% 0 0)` : side === 'up' ? `inset(${hidden}% 0 0 0)` : `inset(0 0 ${hidden}% 0)`
  }
  if (xfade === 'fadeblack' || xfade === 'fadewhite') {
    const backdrop = xfade === 'fadeblack' ? '#000' : '#fff'
    return { outgoing: { opacity: String(clamp(1 - 2 * p)) }, incoming: { opacity: String(clamp(2 * p - 1)) }, backdrop }
  }
  const wipe = /^(?:wipe|smooth)(left|right|up|down)$/u.exec(xfade)
  if (wipe?.[1] !== undefined) return { outgoing: {}, incoming: { clipPath: edge(wipe[1]) } }
  const slide = /^slide(left|right|up|down)$/u.exec(xfade)
  if (slide?.[1] !== undefined) {
    const axis = slide[1] === 'left' || slide[1] === 'right' ? 'X' : 'Y'
    const sign = slide[1] === 'left' || slide[1] === 'up' ? 1 : -1
    return { outgoing: { transform: `translate${axis}(${String(-sign * p * 100)}%)` }, incoming: { transform: `translate${axis}(${String(sign * (1 - p) * 100)}%)` } }
  }
  if (xfade === 'circleopen') return { outgoing: {}, incoming: { clipPath: `circle(${String(p * 75)}% at 50% 50%)` } }
  if (xfade === 'zoomin') return { outgoing: {}, incoming: { opacity: String(p), transform: `scale(${String(1.25 - 0.25 * p)})` } }
  return { outgoing: {}, incoming: { opacity: String(p) } }
}
