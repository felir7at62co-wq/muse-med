/** Transient video selection shared by the conversation's video cards. */
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'
import type { SessionVideoAnalysis, SessionVideoShotId, SessionVideoSourceId } from '@deepseek-ai/dsh-session-video/types'
import type { VideoCardPlacement } from './face.ts'
import type { VideoEpisodeFilter } from './target-selection.ts'

/** Source-local seek retained while the video workspace changes presentation. */
export interface VideoSeek {
  readonly sourceId: SessionVideoSourceId
  readonly time: number
  readonly revision: number
}

/** Browsing and playhead coordinates for one director or the video library. */
export interface VideoViewState {
  selected: SessionVideoSourceId | null
  selectedEpisode: VideoEpisodeFilter
  selectedShot: SessionVideoShotId | null
  zoom: number
  seek: VideoSeek | null
  handledNavigation: number | null
}

/** One conversation's shared observations and independent views. */
export interface VideoState {
  analyses: Readonly<Record<string, SessionVideoAnalysis>>
  views: Partial<Record<VideoCardPlacement, VideoViewState>>
  composerPlacement: VideoCardPlacement
}

type VideoActions = {
  analysis: (draft: VideoState, value: SessionVideoAnalysis) => void
  retryFailed: (draft: VideoState) => void
  activateView: (draft: VideoState, placement: VideoCardPlacement) => void
  select: (draft: VideoState, id: SessionVideoSourceId, placement?: VideoCardPlacement) => void
  previewSource: (draft: VideoState, id: SessionVideoSourceId, placement: VideoCardPlacement) => void
  selectEpisode: (draft: VideoState, episode: VideoEpisodeFilter, placement?: VideoCardPlacement) => void
  selectShot: (draft: VideoState,
    value: { readonly sourceId: SessionVideoSourceId; readonly shotId: SessionVideoShotId; readonly time: number },
    placement?: VideoCardPlacement) => void
  setZoom: (draft: VideoState, zoom: number, placement?: VideoCardPlacement) => void
  seekTo: (draft: VideoState, value: { readonly sourceId: SessionVideoSourceId; readonly time: number },
    placement?: VideoCardPlacement) => void
  dismissNavigation: (draft: VideoState, key: number, placement?: VideoCardPlacement) => void
}

const INITIAL_VIEW: Readonly<VideoViewState> = {
  selected: null, selectedEpisode: 'all', selectedShot: null, zoom: 1, seek: null, handledNavigation: null,
}

/** Read a view without allocating state for an untouched card.
 * @param state - Current conversation video state.
 * @param placement - Card position, or the library by default.
 * @returns The placement's snapshot or shared initial view.
 */
export function videoView(state: VideoState, placement: VideoCardPlacement = 'footer'): Readonly<VideoViewState> {
  return state.views[placement] ?? INITIAL_VIEW
}

function editView(draft: VideoState, placement: VideoCardPlacement): VideoViewState {
  return draft.views[placement] ??= { ...INITIAL_VIEW }
}

/** Create Session-scoped selection and successful source observations.
 * @returns The declared store handle shared by this plugin's registrations.
 */
export function createVideoStore(): EngineStoreHandle<VideoState, VideoActions> {
  return defineStore({
    init: (): VideoState => ({ analyses: {}, views: {}, composerPlacement: 'footer' }),
    actions: {
      analysis: (draft, value: SessionVideoAnalysis) => { draft.analyses = { ...draft.analyses, [value.sourceId]: value } },
      retryFailed: (draft) => { draft.analyses = Object.fromEntries(Object.entries(draft.analyses).filter(([, analysis]) => analysis.state === 'ready')) },
      activateView: (draft, placement: VideoCardPlacement) => { draft.composerPlacement = placement },
      select: (draft, id: SessionVideoSourceId, placement: VideoCardPlacement = 'footer') => {
        const view = editView(draft, placement)
        view.selected = id
        view.selectedShot = null
        draft.composerPlacement = placement
      },
      previewSource: (draft, id, placement) => {
        const view = editView(draft, placement)
        view.selected = id
        view.selectedShot = null
        view.seek = null
      },
      selectEpisode: (draft, episode: VideoEpisodeFilter, placement: VideoCardPlacement = 'footer') => {
        editView(draft, placement).selectedEpisode = episode
      },
      selectShot: (draft, value, placement: VideoCardPlacement = 'footer') => {
        const view = editView(draft, placement)
        view.selected = value.sourceId
        view.selectedShot = value.shotId
        view.seek = { sourceId: value.sourceId, time: value.time, revision: (view.seek?.revision ?? 0) + 1 }
        draft.composerPlacement = placement
      },
      setZoom: (draft, zoom: number, placement: VideoCardPlacement = 'footer') => { editView(draft, placement).zoom = zoom },
      seekTo: (draft, value, placement: VideoCardPlacement = 'footer') => {
        const view = editView(draft, placement)
        view.selected = value.sourceId
        view.seek = { ...value, revision: (view.seek?.revision ?? 0) + 1 }
        draft.composerPlacement = placement
      },
      dismissNavigation: (draft, key: number, placement: VideoCardPlacement = 'footer') => {
        editView(draft, placement).handledNavigation = key
      },
    },
  })
}
/** Shared Session store type for native slot props. */
export type VideoStore = ReturnType<typeof createVideoStore>
