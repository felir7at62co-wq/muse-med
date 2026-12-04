/** DS Bot's `bot.background.source` slot and the rows this Host's video batches give it. */

import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import type { MuseVideoBatchActivities, MuseVideoBatchActivity } from '@deepseek-ai/dsh-muse-account/types'
import type { MuseAccountLocaleKey } from './locales.ts'

/** The page a background bubble is on: one Bot, or a group with its member Bot ids. */
export type BackgroundSourcePlace = { readonly botId: string } | { readonly roomId: string; readonly members: readonly string[] }

/** One piece of work in a background bubble; `label` and `note` are already translated. */
export interface BackgroundSourceRow {
  /** Unique within its kind of work. */
  readonly id: string
  readonly label: string
  /** Running, queued, waiting, failed or stopping; DS Bot draws a failed row with a red dot. */
  readonly state: 'running' | 'queued' | 'waiting' | 'failed' | 'stopping'
  /** Finished and total parts; DS Bot draws no progress without it. */
  readonly progress?: { readonly done: number; readonly total: number } | undefined
  /** The status line; without it DS Bot uses its own words for `state`. */
  readonly note?: string | undefined
  /** On a group page, the member Bot the work belongs to. */
  readonly botId?: string | undefined
  /** The stop button's action; DS Bot shows no stop button without it, and reports a rejection and restores the button. */
  readonly stop?: (() => Promise<void>) | undefined
}

/** One kind of work in a background bubble; empty `rows` leaves the kind out. */
export interface BackgroundSourceGroup {
  readonly title: string
  /** At most 20 rows. */
  readonly rows: readonly BackgroundSourceRow[]
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    /**
     * One kind of work in the background bubble of a DS Bot Bot or group page, which DS Bot declares and draws. Each entry
     * renders nothing and reports its rows whenever they change; `sessionIds` are the page's conversations. DS Bot mounts
     * the entries while the page shows its bubble and drops an entry's rows when it unmounts.
     */
    'bot.background.source': {
      kind: 'list'
      scope: 'root'
      owner: { place: BackgroundSourcePlace; sessionIds: readonly SessionId[]; report: (group: BackgroundSourceGroup) => void }
    }
  }
}

/** Rows one kind of work may report. */
const ROWS = 20

type Translate = TranslateNS<'settings.museAccount'>
type Stop = NonNullable<MuseVideoBatchActivity['stop']>
type Status = Pick<BackgroundSourceRow, 'state' | 'note' | 'stop'>

const REASONS: { readonly [R in Stop['reason']]: MuseAccountLocaleKey } = {
  failed: 'video.reason.failed', uncertain: 'video.reason.uncertain', 'over-estimate': 'video.reason.overEstimate',
  'stopped-by-person': 'video.reason.stoppedByPerson', interrupted: 'video.reason.interrupted',
}

/** Why a batch stops: a failed shot's own sentence, or the translated reason. */
function reasonOf(halted: MuseVideoBatchActivity['stop'], t: Translate): string {
  if (halted?.reason === 'failed' && halted.text !== undefined) return halted.text
  return t(REASONS[halted?.reason ?? 'failed'])
}

const STATUS: { readonly [S in MuseVideoBatchActivity['state']]: (batch: MuseVideoBatchActivity, t: Translate, stop: () => Promise<void>) => Status } = {
  running: ({ totals, stop: halted }, t, stop) => {
    if (halted === undefined) return { state: 'running', note: t('video.running', { done: totals.done, total: totals.shots }), stop }
    if (halted.reason === 'stopped-by-person') return { state: 'stopping', note: t('video.stopping', { running: totals.running }) }
    return { state: 'failed', note: t('video.failing', { reason: reasonOf(halted, t), running: totals.running }) }
  },
  interrupted: ({ totals }, t, stop) => ({ state: 'waiting', note: t('video.interrupted', { done: totals.done, total: totals.shots }), stop }),
  stopped: ({ stop: halted }, t) => ({ state: 'failed', note: t('video.failed', { reason: reasonOf(halted, t) }) }),
}

/**
 * The background bubble rows of a page's video batches. A running or interrupted batch can be stopped; a batch that only
 * follows its in-flight shots or has stopped cannot. On a group page a row names its member Bot. Batches past the row
 * limit share one last row.
 * @param activities - The page's batches.
 * @param place - The page.
 * @param t - Translates this package's copy.
 * @param stop - Stops one batch.
 * @returns At most 20 rows, newest batch first.
 */
export function videoBatchRows(
  activities: MuseVideoBatchActivities, place: BackgroundSourcePlace, t: Translate, stop: (batchId: string) => Promise<void>,
): BackgroundSourceRow[] {
  const members = 'members' in place ? place.members : []
  const rows = activities.batches.map((batch): BackgroundSourceRow => {
    const { count, first, last } = batch.episodes
    const range = count === 1 ? first : `${first}–${last}`
    const owner = batch.bot_id !== undefined && members.includes(batch.bot_id) ? { botId: batch.bot_id } : {}
    return { id: batch.batch_id, label: batch.project === null ? range : `${batch.project} · ${range}`,
      progress: { done: batch.totals.done, total: batch.totals.shots }, ...owner,
      ...STATUS[batch.state](batch, t, async () => { await stop(batch.batch_id) }) }
  })
  if (activities.more === 0) return rows
  const kept = rows.slice(0, ROWS - 1)
  return [...kept, { id: 'more', label: t('video.more', { count: rows.length - kept.length + activities.more }), state: 'running' }]
}
