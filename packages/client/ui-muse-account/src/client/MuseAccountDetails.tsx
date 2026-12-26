/** Current-account profile, group membership and paginated model usage. */

import { useState, type ReactNode } from 'react'
import { Button, StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MuseAccountFullDetails, MuseAccountDetailsRequest } from '@deepseek-ai/dsh-muse-account/types'
import type { MuseAccountInjected, MuseAccountSectionProps } from './MuseAccountSection.tsx'
import type { MuseAccountLocaleKey } from './locales.ts'
import css from './MuseAccountDetails.module.css'
import { MuseAccountRelayDetails } from './MuseAccountRelayDetails.tsx'
import { AccountFoldSummary, MuseAccountProfileSections } from './MuseAccountProfileSections.tsx'
import { MuseAccountUsageFooter } from './MuseAccountUsageFooter.tsx'
import { useAccountRead, type AccountQuery } from './account-read.ts'
import { summaryCount } from './summary-count.ts'

type Period = NonNullable<MuseAccountDetailsRequest['period']>
type DetailsProps = Pick<MuseAccountSectionProps, 't'>
  & Pick<MuseAccountInjected, 'details' | 'detailsTimeoutMs' | 'usage' | 'usageTimeoutMs'> & {
    readonly onInvalidSession: () => void
  }
const periods: readonly Period[] = ['today', '7d', '30d', 'all']
const periodCopy: Record<Period, MuseAccountLocaleKey> = {
  today: 'periodToday', '7d': 'periodWeek', '30d': 'periodMonth', all: 'periodAll',
}
const detailMetrics = [['cachedInputTokens', 'cachedInputTokens'], ['reasoningTokens', 'reasoningTokens']] as const
const tokenMetrics = [
  ['inputTokens', 'inputTokens'], ['outputTokens', 'outputTokens'], ['totalTokens', 'totalTokens'],
  ...detailMetrics,
] as const satisfies ReadonlyArray<readonly [keyof MuseAccountFullDetails['usage']['summary'], MuseAccountLocaleKey]>
const metrics = [
  ['requests', 'requestCount'], ['reportedRequests', 'reportedRequestCount'], ...tokenMetrics,
] as const satisfies ReadonlyArray<readonly [keyof MuseAccountFullDetails['usage']['summary'], MuseAccountLocaleKey]>
const summaryMetrics = [
  ['totalTokens', 'totalTokens'], ['inputTokens', 'inputTokens'], ['outputTokens', 'outputTokens'],
  ['requests', 'requestCount'], ['reportedRequests', 'reportedRequestCount'],
] as const satisfies ReadonlyArray<readonly [keyof MuseAccountFullDetails['usage']['summary'], MuseAccountLocaleKey]>

function timestamp(value: string): string {
  return new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
}

/**
 * Read only the verified account's details and discard responses after the account page closes. A read that outlasts
 * `detailsTimeoutMs` fails like a refused one and its late answer is discarded. Account-data-v1 services answer without usage;
 * their view reads usage pages itself, so a slow usage read never holds back the profile.
 * @param props - Authenticated reads, their waits, localized copy and invalid-session handling.
 * @returns Profile and usage sections whose pagination retains the displayed query after a failed read.
 */
export function MuseAccountDetails({ t, details, detailsTimeoutMs, usage, usageTimeoutMs, onInvalidSession }: DetailsProps): ReactNode {
  const [query, setQuery] = useState<AccountQuery>({ period: '30d', offset: 0, revision: 0,
    cursor: undefined, range: undefined, previous: [] })
  const { result, busy, failed } = useAccountRead(details, query, detailsTimeoutMs, onInvalidSession)

  const reload = (): void => { setQuery(current => ({ ...current, revision: current.revision + 1 })) }
  const unknown = t('notReported')
  const number = (value: number | null): string => value === null ? unknown : value.toLocaleString()
  if (result === undefined) return <div className={css.details} data-muse-account-details aria-busy={busy}>
    <div className={css.initial}>
      {busy ? <StateDot state="ongoing" /> : null}
      {failed ? <Button variant="outline" disabled={busy} onClick={reload}>{t('detailsRetry')}</Button> : null}
    </div>
  </div>
  const value = result.value
  if (value.protocol === 'account-data-v1') return <MuseAccountRelayDetails t={t} value={value} usage={usage}
    usageTimeoutMs={usageTimeoutMs} onInvalidSession={onInvalidSession} />
  const ledger = value.usage
  return <div className={css.details} data-muse-account-details aria-busy={busy}>
    <section className={css.card} aria-label={t('usageTitle')}>
      <div className={css.toolbar}>
        <div className={css.caption}>
          <h4 className={css.heading}>{t('usageTitle')}</h4>
          <p className={css.note}>{t('accountScope')}</p>
        </div>
        <div className={css.actions}>
          <label className={css.period}>{t('usagePeriod')}
            <select value={query.period} disabled={busy} onChange={(event) => {
              const period = event.currentTarget.value as Period
              setQuery(current => ({ period, offset: 0, revision: current.revision + 1,
                cursor: undefined, range: undefined, previous: [] }))
            }}>{periods.map(period => <option key={period} value={period}>{t(periodCopy[period])}</option>)}</select>
          </label>
          <Button variant="outline" size="sm" disabled={busy} onClick={reload}>{t('refreshUsage')}</Button>
        </div>
      </div>
      {failed ? <p className={css.note} role="status">{t('detailsUnavailable')}</p> : null}
      <p className={css.note}>{t('usageDisplayedPeriod', { period: t(periodCopy[result.query.period]) })}</p>
      <dl className={css.overview} data-muse-usage-summary>{summaryMetrics.map(([key, label]) => {
        const count = summaryCount(t, ledger.summary[key])
        return <div key={key} className={key === 'totalTokens' ? css.totalMetric : undefined}>
          <dt>{t(label)}</dt><dd title={count.title}>{count.text}</dd>
        </div>
      })}</dl>
      <p className={css.note}>{t('usageScope')}</p>
      <div className={css.metadata}>
        <span>{t('usageTrackingSince', { date: timestamp(ledger.since) })}</span>
        <span>{t('usageUpdatedAt', { date: timestamp(ledger.updatedAt) })}</span>
      </div>
      <details className={css.fold}>
        <AccountFoldSummary title={t('usageRequests')} />
        <div className={css.body}>
          <dl className={css.breakdown}>{detailMetrics.map(([key, label]) => {
            const count = summaryCount(t, ledger.summary[key])
            return <div key={key}><dt>{t(label)}</dt><dd title={count.title}>{count.text}</dd></div>
          })}</dl>
          <p className={css.note}>{t('usageMissing')}</p>
          {ledger.recent.length === 0 ? <p className={css.note}>{t('noUsage')}</p> : <div className={css.scroll}>
            <table className={css.table} aria-label={t('usageRequests')}><thead><tr>
              <th>{t('requestId')}</th><th>{t('date')}</th><th>{t('provider')}</th><th>{t('model')}</th><th>{t('requestStatus')}</th><th>{t('usageSource')}</th>
              {tokenMetrics.map(([key, label]) => <th key={key} className={css.number}>{t(label)}</th>)}
            </tr></thead><tbody>{ledger.recent.map(row => <tr key={row.id}>
              <td className={css.requestId}>{row.id}</td><td>{timestamp(row.at)}</td><td>{row.provider}</td><td>{row.model}</td><td>{row.status === null ? unknown : t('httpStatus', { status: row.status })}</td>
              <td>{t(row.source === 'desktop-direct' ? 'sourceDesktop' : 'sourceGateway')}</td>
              {tokenMetrics.map(([key]) => <td key={key} className={css.number}>{number(row[key])}</td>)}
            </tr>)}</tbody></table>
          </div>}
          <MuseAccountUsageFooter t={t} busy={busy}
            start={ledger.pagination.total === 0 ? 0 : ledger.pagination.offset + 1}
            end={ledger.pagination.offset + ledger.recent.length} total={ledger.pagination.total}
            onPrevious={ledger.pagination.offset === 0 ? undefined : () => {
              setQuery(current => ({ ...result.query, revision: current.revision + 1,
                offset: Math.max(0, ledger.pagination.offset - ledger.pagination.limit) }))
            }} onNext={ledger.pagination.hasMore ? () => {
              setQuery(current => ({ ...result.query, revision: current.revision + 1,
                offset: ledger.pagination.offset + ledger.pagination.limit }))
            } : undefined} />
          <h5 className={css.heading}>{t('usageByModel')}</h5>
          {ledger.byModel.length === 0 ? <p className={css.note}>{t('noUsage')}</p> : <div className={css.scroll}>
            <table className={css.table} aria-label={t('usageByModel')}><thead><tr>
              <th>{t('provider')}</th><th>{t('model')}</th>{metrics.map(([key, label]) => <th key={key} className={css.number}>{t(label)}</th>)}
            </tr></thead><tbody>{ledger.byModel.map(row => <tr key={`${row.provider}:${row.model}`}>
              <td>{row.provider}</td><td>{row.model}</td>
              {metrics.map(([key]) => <td key={key} className={css.number}>{number(row[key])}</td>)}
            </tr>)}</tbody></table>
          </div>}
          <h5 className={css.heading}>{t('usageByDay')}</h5>
          {ledger.byDay.length === 0 ? <p className={css.note}>{t('noUsage')}</p> : <div className={css.scroll}>
            <table className={css.table} aria-label={t('usageByDay')}><thead><tr>
              <th>{t('date')}</th>{metrics.map(([key, label]) => <th key={key} className={css.number}>{t(label)}</th>)}
            </tr></thead><tbody>{ledger.byDay.map(row => <tr key={row.date}>
              <td>{row.date}</td>{metrics.map(([key]) => <td key={key} className={css.number}>{number(row[key])}</td>)}
            </tr>)}</tbody></table>
          </div>}
        </div>
      </details>
    </section>
    <MuseAccountProfileSections t={t} account={value.account} groups={value.groups} />
  </div>
}
