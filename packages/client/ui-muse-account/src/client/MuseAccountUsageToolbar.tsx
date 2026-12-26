/** Usage period and refresh controls shared by profile and relay account views. */

import type { ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MuseAccountSectionProps } from './MuseAccountSection.tsx'
import type { AccountQuery } from './account-read.ts'
import type { MuseAccountLocaleKey } from './locales.ts'
import css from './MuseAccountDetails.module.css'

type Period = AccountQuery['period']

/** Both the selector and the last successful report use the same localized period names. */
export const periodCopy: Readonly<Record<Period, MuseAccountLocaleKey>> = {
  today: 'periodToday', '7d': 'periodWeek', '30d': 'periodMonth', all: 'periodAll',
}

interface UsageToolbarProps<P extends Period> extends Pick<MuseAccountSectionProps, 't'> {
  readonly title: string
  readonly periods: readonly P[]
  readonly period: P
  readonly busy: boolean
  readonly setQuery: (update: (current: AccountQuery<P>) => AccountQuery<P>) => void
  readonly onRefresh: () => void
}

/**
 * Changing the period clears pagination and any fixed date range. Each account view owns its refresh behavior.
 * @param props - Localized heading and copy, supported periods, selected period, read state and query actions.
 * @returns The usage heading and controls, disabled during a read.
 */
export function MuseAccountUsageToolbar<P extends Period>(props: UsageToolbarProps<P>): ReactNode {
  const { t, title, periods, period, busy, setQuery, onRefresh } = props
  return <div className={css.toolbar}>
    <div className={css.caption}>
      <h4 className={css.heading}>{title}</h4>
      <p className={css.note}>{t('accountScope')}</p>
    </div>
    <div className={css.actions}>
      <label className={css.period}>{t('usagePeriod')}
        <select value={period} disabled={busy} onChange={(event) => {
          const next = event.currentTarget.value as P
          setQuery(current => ({ period: next, offset: 0, revision: current.revision + 1,
            cursor: undefined, range: undefined, previous: [] }))
        }}>
          {periods.map(item => <option key={item} value={item}>{t(periodCopy[item])}</option>)}
        </select>
      </label>
      <Button variant="outline" size="sm" disabled={busy} onClick={onRefresh}>{t('refreshUsage')}</Button>
    </div>
  </div>
}
