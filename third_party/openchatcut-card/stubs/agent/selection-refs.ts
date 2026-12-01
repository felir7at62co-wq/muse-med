// Stand-in for upstream src/agent/selection-refs: "add to AI chat" on a clip hands the clip to the edit card, which quotes it into
// Muse's message box; picking references on the canvas is not offered. Muse code, covered by the licence of this directory.
import type { TimelineItem } from '../../src/editor/types'

/** The event the card listens to; its detail is `{ kind: 'item', itemId }`. */
export const MUSE_SELECTION_EVENT = 'muse-selection-ref'

export const emitSelectionRef = (reference: unknown): void => {
  if (typeof reference !== 'object' || reference === null || (reference as { kind?: unknown }).kind !== 'item') return
  window.dispatchEvent(new CustomEvent(MUSE_SELECTION_EVENT, { detail: reference }))
}
export const itemRef = (item: TimelineItem, ..._rest: unknown[]): { kind: 'item'; itemId: string; id: string } => ({ kind: 'item', itemId: item.id, id: item.id })
export const resolveTimelinePick = (..._args: unknown[]): undefined => undefined
export const timerangeRef = (..._args: unknown[]): { kind: 'timerange'; id: string } => ({ kind: 'timerange', id: 'timerange' })
export const useSelectionRefMode = (): boolean => false
