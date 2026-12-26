/** A verified personal balance. The sidebar receives only the localized non-monetary description. */

import type { ReactNode } from 'react'
import type { AccountCredit } from './account-credit.ts'
import type { MuseAccountLocaleKey } from './locales.ts'
import type { MuseAccountSectionProps } from './MuseAccountSection.tsx'

type Translate = MuseAccountSectionProps['t']

const creditCopy = {
  pending: 'creditPending', signedOut: 'creditSignedOut', unknown: 'creditUnknown', changed: 'creditUnknown', offline: 'creditOffline',
  unallocated: 'creditUnallocated', off: 'creditOff', record: 'creditRecord', limited: 'creditLimited', denied: 'creditDenied',
} satisfies Record<Exclude<AccountCredit['state'], 'funded'>, MuseAccountLocaleKey>

/**
 * Describe a credit status without exposing an amount in the sidebar.
 * @param credit - Ledger state for the current login.
 * @param t - Account dictionary.
 * @returns A localized description for the existing account button.
 */
export function creditDescription(credit: AccountCredit, t: Translate): string {
  if (credit.state === 'funded') return t(credit.leftFen > 0 ? 'creditAvailable' : 'creditEmpty')
  return t(creditCopy[credit.state])
}

/**
 * Show the available yuan, including fractional fen if reported by the ledger.
 * @param props - Verified account credit and localized copy. Older hosts can omit credit.
 * @returns A single amount or its availability, independently of the account's usage request.
 */
export function MuseAccountBalance({ t, credit = { state: 'unknown' } }: {
  readonly t: Translate
  readonly credit?: AccountCredit | undefined
}): ReactNode {
  const amount = credit.state === 'funded'
    ? new Intl.NumberFormat(t('numberLocale'), {
      style: 'currency', currency: 'CNY', currencyDisplay: 'narrowSymbol', maximumFractionDigits: 6,
    }).format(credit.leftFen / 100)
    : creditDescription(credit, t)
  return <div data-muse-account-balance={credit.state}>
    <span>{t('creditBalance')}</span>
    <strong>{amount}</strong>
  </div>
}
