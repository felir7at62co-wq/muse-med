/** Type-only compatibility for plugins that consume the exported video batch row types. */

import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { GlobalStandardProps, InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { MuseVideoBatchActivities } from '@deepseek-ai/dsh-muse-account/types'
import type { MuseAccountOutcome } from './MuseAccountSection.tsx'

/** The page a background bubble is on: one Bot, or a group with its member Bot ids. */
export type BackgroundSourcePlace = { readonly botId: string } | { readonly roomId: string; readonly members: readonly string[] }

/** One piece of work in a background bubble; `label` and `note` are already translated. */
export interface BackgroundSourceRow {
  /** Unique within its kind of work. */
  readonly id: string
  readonly label: string
  /** Status of the reported work. */
  readonly state: 'running' | 'queued' | 'waiting' | 'failed' | 'stopping'
  /** Completed and total parts when progress is available. */
  readonly progress?: { readonly done: number; readonly total: number } | undefined
  /** Optional status text for the row. */
  readonly note?: string | undefined
  /** On a group page, the member Bot the work belongs to. */
  readonly botId?: string | undefined
  /** Stop action for work that can still be interrupted. */
  readonly stop?: (() => Promise<void>) | undefined
}

/** One kind of work in a background bubble; empty `rows` leaves the kind out. */
export interface BackgroundSourceGroup {
  readonly title: string
  /** At most 20 rows. */
  readonly rows: readonly BackgroundSourceRow[]
}

/** Operations supplied by a video batch consumer. */
export interface VideoBatchSourceInjected {
  /** Milliseconds between reads while the bubble is shown. */
  readonly pollMs: number
  /** Read the batches the page's conversations confirmed. */
  readonly read: (sessionIds: readonly SessionId[]) => Promise<MuseAccountOutcome<MuseVideoBatchActivities>>
  /** Stop one batch for the person. */
  readonly stop: (batchId: string) => Promise<MuseAccountOutcome<void>>
}

/** Compatibility props for a consumer that presents a set of video batches. */
export type VideoBatchSourceProps = GlobalStandardProps & {
  place: BackgroundSourcePlace
  sessionIds: readonly SessionId[]
  report: (group: BackgroundSourceGroup) => void
} & PropsLocale<'settings.museAccount'> & InjectFace<VideoBatchSourceInjected>
