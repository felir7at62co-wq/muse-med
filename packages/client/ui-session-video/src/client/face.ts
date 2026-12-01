/** Session video queries and conversation-owned navigation callbacks. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionVideoAnalysis, SessionVideoSource, SessionVideoSourceId } from '@deepseek-ai/dsh-session-video/types'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type { VideoStore } from './store.ts'
import type { VideoTarget, VideoWorkspaceNavigation } from './target-selection.ts'
import type { Occurrence, TokenSpan } from '@deepseek-ai/dsh-client-ui-conversation/client'

/** One source director or the video library in the current conversation. */
export type VideoCardPlacement = 'footer' | `delivered:${number}:${number}` | `generated:${SessionVideoSourceId}`
  | `viewed:${number}:${SessionVideoSourceId}`

/** Transient request to navigate a player at one transcript location. */
export interface VideoCardRequest {
  readonly placement: VideoCardPlacement
  readonly revision: number
  readonly navigation: VideoWorkspaceNavigation | null
}

/** Unwrapped Host queries and conversation-local card controls. */
export interface VideoInjected {
  readonly detectShots: (sessionId: SessionId, id: SessionVideoSourceId, version: string,
    signal: AbortSignal) => Promise<SessionVideoAnalysis>
  readonly pixelsPerSecond: number
  readonly hooks: { readonly videoCard: ObservableSnapshot<VideoCardRequest | null> }
  /** Reveal a video card at its transcript location, optionally with exact navigation. */
  readonly openWorkspace: (placement: VideoCardPlacement, navigation?: VideoWorkspaceNavigation | null) => void
  /** Collapse only the card that owns the current player. */
  readonly closeWorkspace: (placement: VideoCardPlacement) => void
  /** Retry the inventory of existing resource readers without opening another workspace. */
  readonly refreshVideos: () => void
  /** Open this Session's composer file picker when it accepts attachments. */
  readonly addVideoAttachment: () => boolean
  /** Insert a video chip after the captured selection; false means the draft refused the edit. */
  readonly addTargetReference: (target: VideoTarget, label: string, span: TokenSpan) => boolean
  /** Remove only an identity-matched video chip; unrelated references are refused. */
  readonly removeTargetReference: (occurrence: Occurrence) => boolean
  /** Add one read-only chip at the captured insertion, or remove this plugin's mode chips before editing. */
  readonly setReviewMode: (enabled: boolean, span: TokenSpan) => boolean
}
/** Store and locale shared by the conversation's video cards. */
export type VideoShared = PropsStore<VideoStore> & PropsLocale<'sessionVideo'> & InjectFace<VideoInjected>
/** Show one selected recording using the conversation's existing composer. */
export type VideoWorkspaceProps = Pick<PropsRuntime<'conversation.chat.footer'>, 'sessionId' | 'useResource' | 'useInput' | 'inputActions'>
  & Omit<VideoShared, 'useVideoCard' | 'openWorkspace' | 'closeWorkspace'> & {
    readonly navigation: VideoWorkspaceNavigation | null
    readonly navigationKey: number
    /** A permanent director card starts on its recorded output. */
    readonly director?: {
      readonly placement: Exclude<VideoCardPlacement, 'footer'>
      readonly source: SessionVideoSource
    }
    /** The separately opened video library can be dismissed. */
    readonly onClose?: () => void
  }
