/** Shared navigation for the current account's request pages. */

import type { ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MuseAccountSectionProps } from './MuseAccountSection.tsx'
import css from './MuseAccountDetails.module.css'

interface UsageFooterProps extends Pick<MuseAccountSectionProps, 't'> {
  readonly busy: boolean
  readonly start: number
  readonly end: number
  readonly total: number
  readonly onPrevious?: (() => void) | undefined
  readonly onNext?: (() => void) | undefined
}

/**
 * Display the current request range and available navigation.
 * @param props - Localized page bounds, loading state and available navigation actions.
 * @returns The request range and both page controls.
 */
export function MuseAccountUsageFooter(props: UsageFooterProps): ReactNode {
  const { t, busy, start, end, total, onPrevious, onNext } = props
  return <div className={css.pagination}>
    <p className={css.note}>{t('usagePage', { start, end, total })}</p>
    <div className={css.actions}>
      <Button variant="outline" size="sm" disabled={busy || onPrevious === undefined} onClick={onPrevious}>{t('previousPage')}</Button>
      <Button variant="outline" size="sm" disabled={busy || onNext === undefined} onClick={onNext}>{t('nextPage')}</Button>
    </div>
  </div>
}
