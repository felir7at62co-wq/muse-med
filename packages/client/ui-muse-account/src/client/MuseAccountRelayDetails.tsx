/** Current-account profile and relay observations from account-data-v1 services. */

import { useState, type ReactNode } from 'react'
import { Button, StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MuseAccountRelayDetails as RelayDetails, MuseAccountRelayUsage as RelayUsage } from '@deepseek-ai/dsh-muse-account/types'
import type { MuseAccountInjected, MuseAccountSectionProps } from './MuseAccountSection.tsx'
import type { MuseAccountLocaleKey } from './locales.ts'
import css from './MuseAccountDetails.module.css'
import { AccountFoldSummary, MuseAccountProfileSections } from './MuseAccountProfileSections.tsx'
import { MuseAccountHistory } from './MuseAccountHistory.tsx'
import { MuseAccountUsageFooter } from './MuseAccountUsageFooter.tsx'
import { MuseAccountUsageToolbar } from './MuseAccountUsageToolbar.tsx'
import { useAccountRead, type AccountQuery } from './account-read.ts'
import { summaryCount } from './summary-count.ts'

const periods = ['today', '7d', '30d'] as const
type RelayPeriod = typeof periods[number]
interface RelayDetailsProps extends Pick<MuseAccountSectionProps, 't'>, Pick<MuseAccountInjected, 'usage' | 'usageTimeoutMs'> {
  readonly value: RelayDetails
  readonly onInvalidSession: () => void
}
const summaryMetrics = [
  ['totalTokens', 'totalTokens'], ['inputTokens', 'inputTokens'], ['outputTokens', 'outputTokens'],
  ['requests', 'requestCount'], ['unreportedUsageRequests', 'unreportedUsageRequests'],
] as const satisfies ReadonlyArray<readonly [keyof RelayUsage['summary'], MuseAccountLocaleKey]>
const detailMetrics = [
  ['completedRequests', 'completedRequests'], ['failedRequests', 'failedRequests'],
  ['pendingRequests', 'pendingRequests'], ['unknownRequests', 'unknownRequests'],
  ['reportedUsageRequests', 'reportedRequestCount'], ['partialUsageRequests', 'partialUsageRequests'],
] as const satisfies ReadonlyArray<readonly [keyof RelayUsage['summary'], MuseAccountLocaleKey]>
const states = { completed: 'completedRequests', failed: 'failedRequests', pending: 'pendingRequests', unknown: 'unknownRequests' } as const
const reports = { reported: 'reportedUsage', partial: 'partialUsage', unreported: 'notReported' } as const
const errors = { request_rejected: 'requestRejected', upstream_http: 'upstreamHttpError',
  invalid_content_type: 'invalidContentType', transport: 'requestTransportError', cancelled: 'requestCancelled' } as const
const tokenColumns = ['inputTokens', 'outputTokens', 'totalTokens', 'cachedInputTokens', 'reasoningTokens'] as const

/**
 * Display the authenticated account's profile and the service's explicit information gaps at once, and read its usage pages
 * apart: a usage read that fails or outlasts `usageTimeoutMs` leaves the profile in place and offers a retry in the usage card.
 * @param props - Verified relay data, the usage read with its wait, invalid-session handling and localized copy.
 * @returns Account availability and a cursor-paginated request table.
 */
export function MuseAccountRelayDetails({ t, value, usage, usageTimeoutMs, onInvalidSession }: RelayDetailsProps): ReactNode {
  const [query, setQuery] = useState<AccountQuery<RelayPeriod>>({ period: '30d', offset: 0, revision: 0,
    cursor: undefined, range: undefined, previous: [] })
  const { result, busy, failed } = useAccountRead(usage, query, usageTimeoutMs, onInvalidSession)
  const firstPage = (): void => {
    setQuery(current => ({ ...current, offset: 0, revision: current.revision + 1, cursor: undefined, range: undefined, previous: [] }))
  }
  const title = t(value.history === undefined ? 'usageTitle' : 'relayDetailTitle')
  return <div className={css.details} data-muse-account-details>
    <section className={css.card} aria-label={title} aria-busy={result === undefined && busy}>
      <MuseAccountUsageToolbar t={t} title={title} periods={periods} period={query.period}
        displayedPeriod={result?.query.period} busy={busy} failed={failed} setQuery={setQuery} onRefresh={firstPage} />
      {result === undefined
        ? <>
          <p className={css.note}>{t('relayUsageScope')}</p>
          <div className={css.initial}>
            {busy ? <StateDot state="ongoing" /> : null}
            {failed ? <Button variant="outline" onClick={firstPage}>{t('usageRetry')}</Button> : null}
          </div>
        </>
        : <RelayUsagePage t={t} value={result.value} query={result.query} busy={busy} setQuery={setQuery} />}
    </section>
    {value.history === undefined ? null : <MuseAccountHistory t={t} value={value.history} />}
    <MuseAccountProfileSections t={t} account={value.profile?.account ?? value.account}
      groups={value.profile?.groups} organization={value.profile?.organization ?? value.organization} />
  </div>
}

interface RelayUsagePageProps extends Pick<MuseAccountSectionProps, 't'> {
  readonly value: RelayUsage
  /** The query this page answered. */
  readonly query: AccountQuery<RelayPeriod>
  readonly busy: boolean
  readonly setQuery: (update: (current: AccountQuery<RelayPeriod>) => AccountQuery<RelayPeriod>) => void
}

/** One displayed usage page: its period, summary, requests and cursor navigation that keeps the page's date range. */
function RelayUsagePage({ t, value: usage, query, busy, setQuery }: RelayUsagePageProps): ReactNode {
  const nextCursor = usage.nextCursor
  const previousPage = query.previous.at(-1)
  const range = { from: usage.from, to: usage.to }
  const number = (count: number | null | undefined): string => count === null || count === undefined ? t('notReported') : count.toLocaleString()
  return <>
    <p className={css.note}>{t('relayUsagePeriod', { from: usage.from, to: usage.to })}</p>
    {usage.summary.requests === 0
      ? usage.health.state === 'ok' && <p className={css.note}>{t('noUsage')}</p>
      : <dl className={css.overview} data-muse-usage-summary aria-busy={busy}>{summaryMetrics.map(([key, label]) => {
        const count = summaryCount(t, usage.summary[key])
        return <div key={key} className={key === 'totalTokens' ? css.totalMetric : undefined}>
          <dt>{t(label)}</dt><dd title={count.title}>{count.text}</dd>
        </div>
      })}</dl>}
    <p className={css.note}>{t('relayUsageScope')}</p>
    {usage.health.state === 'degraded' ? <p className={css.note} role="status">{t('usageDegraded')}</p> : null}
    <details className={css.fold}>
      <AccountFoldSummary title={t('usageRequests')} />
      <div className={css.body}>
        <dl className={css.breakdown}>{detailMetrics.map(([key, label]) => {
          const count = summaryCount(t, usage.summary[key])
          return <div key={key}><dt>{t(label)}</dt><dd title={count.title}>{count.text}</dd></div>
        })}</dl>
        <p className={css.note}>{t('usageMissing')}</p>
        {usage.items.length === 0 ? <p className={css.note}>{t('usageEmptyPage')}</p> : <div className={css.scroll}>
          <table className={css.table} aria-label={t('usageRequests')}><thead><tr>
            <th>{t('requestId')}</th><th>{t('dateUtc')}</th><th>{t('model')}</th>
            <th>{t('requestStatus')}</th><th>{t('usageReport')}</th><th>{t('usageSource')}</th>
            {tokenColumns.map(label => <th key={label} className={css.number}>{t(label)}</th>)}
          </tr></thead><tbody>{usage.items.map((row) => {
            const counts = row.usage
            const tokens = [
              ['inputTokens', counts?.input_tokens ?? counts?.prompt_tokens],
              ['outputTokens', counts?.output_tokens ?? counts?.completion_tokens], ['totalTokens', counts?.total_tokens],
              ['cachedInputTokens', counts?.prompt_cache_hit_tokens ?? counts?.input_tokens_details?.cached_tokens ?? counts?.prompt_tokens_details?.cached_tokens],
              ['reasoningTokens', counts?.reasoning_tokens ?? counts?.completion_tokens_details?.reasoning_tokens ?? counts?.output_tokens_details?.reasoning_tokens],
            ] as const
            const status = row.upstreamStatus ?? row.clientStatus
            return <tr key={row.requestId}>
              <td className={css.requestId}>{row.requestId}</td>
              <td>{new Date(row.startedAt).toISOString().replace('T', ' ').replace('Z', '')}</td>
              <td>{row.responseModel ?? row.forwardedModel ?? row.requestedModel ?? t('notReported')}</td>
              <td>{t(states[row.state])}{status === null ? null : <span className={css.detail}>{t('httpStatus', { status })}</span>}
                {row.errorKind === null ? null : <span className={css.detail}>{t(errors[row.errorKind])}</span>}</td>
              <td>{t(reports[row.usageStatus])}</td>
              <td>{t(row.channel === 'desktop-relay' ? 'sourceDesktopRelay' : 'sourceCloudRelay')}</td>
              {tokens.map(([key, count]) => <td key={key} className={css.number}>{number(count)}</td>)}
            </tr>
          })}</tbody></table>
        </div>}
        <MuseAccountUsageFooter t={t} busy={busy}
          start={usage.items.length === 0 ? 0 : query.offset + 1} end={query.offset + usage.items.length} total={usage.summary.requests}
          onPrevious={previousPage === undefined ? undefined : () => {
            setQuery(current => ({
              ...query, ...previousPage, revision: current.revision + 1, range, previous: query.previous.slice(0, -1),
            }))
          }} onNext={nextCursor === null ? undefined : () => {
            setQuery(current => ({ ...query, revision: current.revision + 1, cursor: nextCursor, range,
              offset: query.offset + usage.items.length, previous: [...query.previous, { cursor: query.cursor, offset: query.offset }] }))
          }} />
      </div>
    </details>
  </>
}
