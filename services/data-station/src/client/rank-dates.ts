/** Date choices of the 数据榜 filter bar and the inclusive Beijing date ranges they stand for. */
import { addDays, beijingDate, rangeDays } from '../shared/board-period';

/** `latest` and `all` carry no range: a board shows its latest collected day, a collection shows every work. */
export const DATE_PRESETS = ['latest', 'all', 'last7', 'last30', 'month', 'custom'] as const;
export type DatePreset = typeof DATE_PRESETS[number];
/** A chosen date preset; `custom` carries its own inclusive range. */
export interface DateChoice { preset: DatePreset; from?: string; to?: string; }
/** An inclusive range of Beijing dates. */
export interface DateRange { from: string; to: string; }

export const DATE_PRESET_LABELS: Record<DatePreset, string> = { latest: '最新一天', all: '不限', last7: '近 7 天', last30: '近 30 天', month: '本月', custom: '自选' };
/** Presets offered for a board, and for 全部收录 (which filters by first-collected date). */
export const BOARD_PRESETS: readonly DatePreset[] = ['latest', 'last7', 'last30', 'month', 'custom'];
export const COLLECTED_PRESETS: readonly DatePreset[] = ['all', 'last7', 'last30', 'month', 'custom'];

/** Today's Beijing date. */
export function beijingToday(now: number = Date.now()): string {
  return beijingDate(new Date(now).toISOString());
}

/**
 * Keeps a choice valid for the kind of list shown: `latest` belongs to boards and `all` to collections.
 * @param choice Current choice.
 * @param board Whether the shown list is a board (or the 抖音日增榜) rather than a collection.
 */
export function choiceFor(choice: DateChoice, board: boolean): DateChoice {
  if (board && choice.preset === 'all') return { preset: 'latest' };
  if (!board && choice.preset === 'latest') return { preset: 'all' };
  return choice;
}

/**
 * The inclusive range a choice stands for.
 * @param choice Chosen preset.
 * @param today Today's Beijing date.
 * @returns The range, or null for `latest`, `all` and an incomplete custom choice.
 */
export function resolveDates(choice: DateChoice, today: string): DateRange | null {
  switch (choice.preset) {
    case 'latest': case 'all': return null;
    case 'last7': return { from: addDays(today, -6), to: today };
    case 'last30': return { from: addDays(today, -29), to: today };
    case 'month': return { from: `${today.slice(0, 7)}-01`, to: today };
    case 'custom': return choice.from && choice.to ? { from: choice.from, to: choice.to } : null;
  }
}

/**
 * Moves a range by its own length, so one day moves a day and seven days move seven.
 * @param range Range shown now.
 * @param direction -1 for earlier, 1 for later.
 */
export function shiftDates(range: DateRange, direction: -1 | 1): DateRange {
  const length = rangeDays(range.from, range.to);
  return { from: addDays(range.from, direction * length), to: addDays(range.to, direction * length) };
}

/**
 * Checks a custom range against the station's limit.
 * @returns A message for the visitor, or null when the range can be read.
 */
export function rangeProblem(range: DateRange, maxDays: number): string | null {
  const days = rangeDays(range.from, range.to);
  if (days < 1) return '开始日期不能晚于结束日期';
  if (days > maxDays) return `最多选 ${maxDays} 天`;
  return null;
}

/** Short `MM-DD` form, with the year only when the range spans two years. */
export function rangeText(range: DateRange): string {
  const short = (date: string) => date.slice(5);
  const sameYear = range.from.slice(0, 4) === range.to.slice(0, 4);
  if (range.from === range.to) return range.from;
  return sameYear ? `${short(range.from)} 至 ${short(range.to)}` : `${range.from} 至 ${range.to}`;
}
