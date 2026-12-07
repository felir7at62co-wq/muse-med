/** Reports a DS Bot page's video batches to its background bubble while the bubble is shown; renders nothing. */

import { useEffect, useRef } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { MuseVideoBatchActivities } from '@deepseek-ai/dsh-muse-account/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { MuseAccountOutcome } from './MuseAccountSection.tsx'
import { videoBatchRows } from './video-batch-source.ts'

/** Video batch reads and stops injected by the account registration. */
export interface VideoBatchSourceInjected {
  /** Milliseconds between reads while the bubble is shown. */
  readonly pollMs: number
  /** Read the batches the page's conversations confirmed. */
  readonly read: (sessionIds: readonly SessionId[]) => Promise<MuseAccountOutcome<MuseVideoBatchActivities>>
  /** Stop one batch for the person. */
  readonly stop: (batchId: string) => Promise<MuseAccountOutcome<void>>
}

/** Full props assembled by DS Bot's background bubble. */
export type VideoBatchSourceProps = PropsRuntime<'bot.background.source'>
  & PropsLocale<'settings.museAccount'>
  & InjectFace<VideoBatchSourceInjected>

/** Failures after which no later read of the page can succeed: video is not offered here, or the reader is another person. */
const FINAL = new Set(['muse-gen/not-offered', 'muse-gen/forbidden'])

/**
 * Read the page's batches now and every `pollMs`, and report them as one kind of work. A stop reads again at once. A failed
 * read keeps the last report and tries again; a final failure reports no rows and stops reading. Changing the page's
 * conversations starts over.
 * @param props - The page, its conversations, the report callback, the reads and the copy.
 * @returns nothing; the bubble draws the rows.
 */
export function VideoBatchSource(props: VideoBatchSourceProps): null {
  const latest = useRef(props)
  latest.current = props
  const conversations = props.sessionIds.join('\n')
  useEffect(() => {
    const { sessionIds } = latest.current
    let timer: ReturnType<typeof setTimeout> | undefined
    let reads = 0, closed = false
    const refresh = async (): Promise<void> => {
      clearTimeout(timer)
      reads += 1
      const own = reads
      const outcome = await latest.current.read(sessionIds)
      // A newer read, or the page closing, replaces this answer.
      if (closed || own !== reads) return
      const { t, place, report, stop } = latest.current
      if (!outcome.ok && FINAL.has(outcome.code)) {
        report({ title: t('video.title'), rows: [] })
        return
      }
      if (outcome.ok) {
        report({ title: t('video.title'), rows: videoBatchRows(outcome.value, place, t, async (batchId) => {
          const stopped = await stop(batchId)
          if (!stopped.ok) throw new Error(latest.current.t('video.stopFailed'))
          if (!closed) void refresh()
        }) })
      }
      timer = setTimeout(() => { void refresh() }, latest.current.pollMs)
    }
    void refresh()
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [conversations])
  return null
}
