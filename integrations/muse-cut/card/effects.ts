/**
 * The picture effects the card offers for a segment. Each one is rendered by ffmpeg in the export and shown in the preview with
 * CSS; the export holds the authoritative filter (`apps/desktop-host/src/muse-cut-export.ts`), the card only names the effect.
 * Slow and fast motion change how long the segment plays and are kept as the clip's playback rate, not as an effect.
 *
 * @module
 */

/** A picture effect that keeps the length of its segment. */
export type EffectKind = 'shake' | 'mono' | 'vignette' | 'flashback' | 'freeze'

/** A speed change of a segment: the clip's playback rate. */
export type SpeedKind = 'slow' | 'fast'

/** The playback rate of each speed change. */
export const SPEEDS: Readonly<Record<SpeedKind, number>> = { slow: 0.5, fast: 2 }

/** The picture effects, in the order the card lists them, with their Chinese names. */
export const EFFECTS: readonly (readonly [EffectKind | SpeedKind, string])[] = [
  ['slow', '慢放'], ['fast', '快放'], ['freeze', '定格'], ['shake', '震屏'], ['mono', '黑白'], ['vignette', '暗角'], ['flashback', '闪回'],
]

const KINDS: ReadonlySet<string> = new Set<EffectKind>(['shake', 'mono', 'vignette', 'flashback', 'freeze'])

/**
 * Whether a name is a picture effect that keeps the length of its segment.
 * @param name - A name read from a clip or a saved cut.
 * @returns True for an effect the export can render.
 */
export function isEffectKind(name: unknown): name is EffectKind {
  return typeof name === 'string' && KINDS.has(name)
}

/**
 * The effects stored on a clip, each once, in the card's order.
 * @param props - The props of a picture clip.
 * @returns The known effects; anything else in the props is left out.
 */
export function effectsOf(props: Readonly<Record<string, unknown>> | undefined): EffectKind[] {
  const stored = props?.['effects']
  if (!Array.isArray(stored)) return []
  return EFFECTS.map(([kind]) => kind).filter((kind): kind is EffectKind => isEffectKind(kind) && stored.includes(kind))
}

/**
 * The speed change a playback rate stands for.
 * @param rate - The clip's playback rate.
 * @returns `slow`, `fast`, or undefined for normal speed.
 */
export function speedOf(rate: number | undefined): SpeedKind | undefined {
  if (rate === undefined || Math.abs(rate - 1) < 1e-3) return undefined
  return rate < 1 ? 'slow' : 'fast'
}

/**
 * The CSS the preview puts on the picture for a segment's effects.
 * @param effects - The effects of the segment that plays.
 * @returns `filter` and an animation class; `freeze` is shown by the player, `vignette` by an overlay.
 */
export function previewLook(effects: readonly EffectKind[]): { filter: string; shake: boolean; vignette: boolean } {
  const filters: string[] = []
  if (effects.includes('mono')) filters.push('grayscale(1)')
  if (effects.includes('flashback')) filters.push('sepia(.55) saturate(.7) contrast(1.08) brightness(1.08) blur(.4px)')
  return { filter: filters.join(' '), shake: effects.includes('shake'), vignette: effects.includes('vignette') }
}

/** How long a freeze holds the last frame of its segment, in milliseconds; the segment keeps its length. */
export const FREEZE_MS = 1000
