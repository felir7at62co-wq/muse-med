/** One authenticated account read per query that stops waiting after a set time. */

import { useEffect, useState } from 'react'
import type { MuseAccountDetailsRequest } from '@deepseek-ai/dsh-muse-account/types'
import type { MuseAccountOutcome } from './MuseAccountSection.tsx'

type Period = NonNullable<MuseAccountDetailsRequest['period']>

/** The page's usage query, its revision and the cursors behind the displayed page. */
export interface AccountQuery<P extends Period = Period> {
  readonly period: P
  readonly offset: number
  readonly revision: number
  readonly cursor: string | undefined
  readonly range: MuseAccountDetailsRequest['range']
  readonly previous: readonly { readonly cursor: string | undefined; readonly offset: number }[]
}

/** The last successful value with the query it answered, and the state of the current read. */
export interface AccountRead<T, Q> {
  readonly result: { readonly value: T; readonly query: Q } | undefined
  readonly busy: boolean
  readonly failed: boolean
}

/**
 * Read once per query object and discard answers after the query changes or the reader unmounts. A read that outlasts
 * `timeoutMs` fails like a refused one, and its late answer is dropped.
 * @param read - Authenticated Host read.
 * @param query - The query to read; a new object reads again.
 * @param timeoutMs - Milliseconds before an unanswered read counts as failed.
 * @param onInvalidSession - Called when the Host reports that the saved login is no longer valid.
 * @returns The last successful value with its query, and whether the current read is running or failed.
 */
export function useAccountRead<T, P extends Period>(read: (request: MuseAccountDetailsRequest) => Promise<MuseAccountOutcome<T>>,
  query: AccountQuery<P>, timeoutMs: number, onInvalidSession: () => void): AccountRead<T, AccountQuery<P>> {
  const [result, setResult] = useState<{ value: T; query: AccountQuery<P> }>()
  const [busy, setBusy] = useState(true)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let closed = false
    setBusy(true)
    setFailed(false)
    const timer = setTimeout(() => {
      closed = true
      setFailed(true)
      setBusy(false)
    }, timeoutMs)
    void read({ period: query.period, offset: query.offset, limit: 50,
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      ...(query.range === undefined ? {} : { range: query.range }) }).then((outcome) => {
      if (closed) return
      if (outcome.ok) setResult({ value: outcome.value, query })
      else if (outcome.code === 'muse-account/invalid-credentials') onInvalidSession()
      else setFailed(true)
    }).catch(() => { if (!closed) setFailed(true) }).finally(() => {
      clearTimeout(timer)
      if (!closed) setBusy(false)
    })
    return () => { closed = true; clearTimeout(timer) }
  }, [read, query, timeoutMs, onInvalidSession])

  return { result, busy, failed }
}
