/** Summary counts of the account page, shortened the way the reader's language shortens numbers. */

import type { MuseAccountSectionProps } from './MuseAccountSection.tsx'

/**
 * A summary count shortened the reader's way, with one decimal at most: 1.2万 and 1953.7亿 in Chinese, 15.8M in English.
 * Request tables keep exact counts.
 * @param t - Localized copy; its `numberLocale` names the reader's number format.
 * @param count - The count, or null or undefined when it was not reported.
 * @returns The short text and, for a reported count, the exact count for a hover title.
 */
export function summaryCount(t: MuseAccountSectionProps['t'], count: number | null | undefined): { readonly text: string; readonly title: string | undefined } {
  if (count === null || count === undefined) return { text: t('notReported'), title: undefined }
  const locale = t('numberLocale')
  return { text: new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(count), title: count.toLocaleString(locale) }
}
