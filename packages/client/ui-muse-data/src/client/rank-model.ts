/** The rank card's filter steps: Beijing dates, date choices, and the lists a category leaves. */
import type { MuseRankCategory, MuseRankFilter, MuseRankOptions } from '@deepseek-ai/dsh-muse-account/types'

/** A date choice: the list's default dates, the last 7 or 30 Beijing days, this month so far, or days picked on the calendar. */
export type DatePreset = 'latest' | 'week' | 'days30' | 'month' | 'pick'
/** One platform of the station's rank options. */
export type RankPlatform = MuseRankOptions['platforms'][number]
/** One list of a platform. */
export type RankList = RankPlatform['lists'][number]

/** Date choices in the order the date panel shows them. */
export const DATE_PRESETS: readonly DatePreset[] = ['latest', 'week', 'days30', 'month', 'pick']
const DAY_MS = 86_400_000
/** Beijing is UTC+8 all year. */
const BEIJING_OFFSET_MS = 8 * 3_600_000

/**
 * Today's Beijing date.
 * @param now - Milliseconds since the epoch.
 * @returns `YYYY-MM-DD`.
 */
export function beijingToday(now: number): string {
  return new Date(now + BEIJING_OFFSET_MS).toISOString().slice(0, 10)
}

/**
 * A Beijing date some days away.
 * @param day - `YYYY-MM-DD`.
 * @param days - Days to move, negative for earlier.
 * @returns `YYYY-MM-DD`.
 */
export function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

/**
 * Inclusive days from one date to another.
 * @param from - First date.
 * @param to - Last date, not before `from`.
 * @returns The day count.
 */
export function spanDays(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1
}

/**
 * The dates a choice stands for on a day.
 * @param preset - A choice other than `pick`.
 * @param today - Today's Beijing date.
 * @returns The inclusive dates, or null for the list's default dates.
 */
export function presetDates(preset: Exclude<DatePreset, 'pick'>, today: string): { from: string; to: string } | null {
  switch (preset) {
    case 'latest': return null
    case 'week': return { from: shiftDay(today, -6), to: today }
    case 'days30': return { from: shiftDay(today, -29), to: today }
    case 'month': return { from: `${today.slice(0, 8)}01`, to: today }
  }
}

/**
 * The choice a filter's dates match on a day.
 * @param filter - The filter's dates.
 * @param today - Today's Beijing date.
 * @returns The first choice whose dates are the filter's, or `pick`.
 */
export function presetOf(filter: Pick<MuseRankFilter, 'from' | 'to'>, today: string): DatePreset {
  if (filter.from === null || filter.to === null) return 'latest'
  const same = (preset: Exclude<DatePreset, 'pick' | 'latest'>) => {
    const dates = presetDates(preset, today)
    return dates?.from === filter.from && dates.to === filter.to
  }
  return same('week') ? 'week' : same('days30') ? 'days30' : same('month') ? 'month' : 'pick'
}

/**
 * The platform a filter names, or the first one the station lists.
 * @param options - The station's rank options.
 * @param filter - The filter.
 * @returns The platform, undefined only when the station lists none.
 */
export function platformOf(options: MuseRankOptions, filter: Pick<MuseRankFilter, 'platform'>): RankPlatform | undefined {
  return options.platforms.find(entry => entry.id === filter.platform) ?? options.platforms[0]
}

/**
 * The lists a platform shows under a category: those that rank every category or that one.
 * @param platform - The platform.
 * @param category - The chosen category, or null for all.
 * @returns The lists in the station's order.
 */
export function shownLists(platform: RankPlatform, category: MuseRankCategory | null): RankList[] {
  return platform.lists.filter(list => category === null || list.category === null || list.category === category)
}

/**
 * The filter after choosing a platform: its default list, the category kept where the platform has categories, first page.
 * @param filter - The current filter.
 * @param platform - The chosen platform.
 * @returns The next filter.
 */
export function withPlatform(filter: MuseRankFilter, platform: RankPlatform): MuseRankFilter {
  return { ...filter, platform: platform.id, list: platform.defaultList, category: platform.categories ? filter.category : null, page: 1 }
}

/**
 * The filter after choosing a category. A list that ranks another category gives way to the list that ranks the chosen one,
 * else to the platform's default list.
 * @param filter - The current filter.
 * @param platform - The filter's platform.
 * @param category - The chosen category, or null for all.
 * @returns The next filter.
 */
export function withCategory(filter: MuseRankFilter, platform: RankPlatform, category: MuseRankCategory | null): MuseRankFilter {
  const shown = shownLists(platform, category)
  const list = shown.some(entry => entry.id === filter.list) ? filter.list
    : shown.find(entry => entry.category !== null && entry.category === category)?.id ?? platform.defaultList
  return { ...filter, category, list, page: 1 }
}
