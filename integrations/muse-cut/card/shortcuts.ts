/**
 * The keyboard shortcuts of the card: OpenChatCut's own catalog, dispatcher and timeline actions, bound as its editor binds them,
 * without the actions the card leaves out. Pen mode draws keyframes the export cannot carry; saving versions, the design panel, the
 * history and the layout belong to OpenChatCut's editor shell. Asking the AI quotes the selection to Muse, and export exports.
 *
 * @module
 */
import type { RefObject } from 'react'
import type { TimelineShortcutApi } from '../../../third_party/openchatcut-card/src/shortcuts/timelineApi'
import { useActionBindings } from '../../../third_party/openchatcut-card/src/shortcuts/useActionBindings'
import type { ActionBindings } from '../../../third_party/openchatcut-card/src/shortcuts/useActionBindings'
import { useShortcutDispatcher } from '../../../third_party/openchatcut-card/src/shortcuts/useShortcutDispatcher'

/** What the shortcuts act on. */
export interface ShortcutDeps {
  readonly undo: () => void
  readonly redo: () => void
  readonly timeline: RefObject<TimelineShortcutApi | null>
  readonly fps: number
  readonly selectAll: () => void
  readonly exportVideo: () => void
  readonly quote: () => void
}

/**
 * Bind the card's shortcuts while the card is mounted.
 * @param deps - The editor's undo and redo, the timeline's shortcut interface and the card's own actions.
 */
export function useCardShortcuts(deps: ShortcutDeps): void {
  const tl = (): TimelineShortcutApi | null => deps.timeline.current
  const seek = (by: number): void => { const api = tl(); if (api !== null) api.seekTo(api.getPlayhead() + by) }
  const bindings: ActionBindings = {
    'play-pause': () => tl()?.playPause(),
    'seek-back': () => { seek(-1) },
    'seek-fwd': () => { seek(1) },
    'seek-back-sec': () => { seek(-deps.fps) },
    'seek-fwd-sec': () => { seek(deps.fps) },
    'shuttle-back': () => tl()?.shuttle(-1),
    'shuttle-fwd': () => tl()?.shuttle(1),
    'shuttle-pause': () => tl()?.shuttle(0),
    'shuttle-jog-back': () => tl()?.shuttleJog(-1),
    'shuttle-jog-fwd': () => tl()?.shuttleJog(1),
    undo: () => { deps.undo() },
    redo: () => { deps.redo() },
    copy: () => tl()?.copySelected(),
    cut: () => tl()?.cutSelected(),
    paste: () => tl()?.pasteClipboard(),
    duplicate: () => tl()?.duplicateSelected(),
    delete: ({ shift }) => tl()?.deleteSelected(shift),
    split: () => tl()?.splitAtPlayhead(),
    'interaction-mode-selection': () => tl()?.setEditMode('selection'),
    'interaction-mode-trim': () => tl()?.setEditMode('trim'),
    'interaction-mode-slip': () => tl()?.setEditMode('slip'),
    'interaction-mode-rate-stretch': () => tl()?.setEditMode('rate-stretch'),
    'interaction-mode-blade': () => tl()?.setEditMode('blade'),
    'nudge-left': ({ shift }) => tl()?.nudgeSelected(-(shift ? 5 : 1)),
    'nudge-right': ({ shift }) => tl()?.nudgeSelected(shift ? 5 : 1),
    'trim-start': () => tl()?.trimSelectedToPlayhead('start'),
    'trim-end': () => tl()?.trimSelectedToPlayhead('end'),
    'select-all': () => { deps.selectAll() },
    'select-after': () => tl()?.selectAfterPlayhead(),
    'move-up': () => tl()?.moveSelectedTrack(-1),
    'move-down': () => tl()?.moveSelectedTrack(1),
    'move-left-boundary': () => tl()?.moveSelectedToBoundary('left'),
    'move-right-boundary': () => tl()?.moveSelectedToBoundary('right'),
    'prev-edit': () => tl()?.gotoEdit(-1),
    'next-edit': () => tl()?.gotoEdit(1),
    'zone-in': () => tl()?.setZoneIn(),
    'zone-out': () => tl()?.setZoneOut(),
    'zone-clear': () => tl()?.clearZone(),
    'zone-clip': () => tl()?.zoneFromClip(),
    'zone-selection': () => tl()?.zoneFromSelection(),
    'marker-add': () => tl()?.addMarker(false),
    'marker-shortcut-add-and-open': () => tl()?.addMarker(true),
    'marker-modify-at-playhead': () => tl()?.modifyMarkerAtPlayhead(),
    'marker-delete-at-playhead': () => tl()?.deleteMarkerAtPlayhead(),
    'marker-prev': () => tl()?.gotoMarker(-1),
    'marker-next': () => tl()?.gotoMarker(1),
    snapping: () => tl()?.toggleSnap(),
    'selection-mode': () => tl()?.setEditMode('selection'),
    'zoom-in': () => tl()?.zoomBy(1.4),
    'zoom-out': () => tl()?.zoomBy(1 / 1.4),
    'zoom-fit': () => tl()?.fitToView(),
    fullscreen: () => tl()?.fullscreenPreview(),
    'open-export': () => { deps.exportVideo() },
    'ask-ai': () => { deps.quote() },
  }
  useActionBindings(bindings)
  useShortcutDispatcher({ enabled: true })
}
