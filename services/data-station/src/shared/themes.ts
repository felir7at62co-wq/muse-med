import type { DataOrigin, Platform } from './types.ts';

/**
 * The metric summed into a topic's heat, by platform, in order of preference; the first key the platform's
 * latest collection has a value for is used. Values of different platforms are never added together.
 */
const HEAT_KEYS: Record<Platform, readonly string[]> = {
  hongguo: ['heat', 'likes'],
  lvpaopao: ['likes', 'recommendations'],
  fanqie: ['currentReaders', 'heat'],
  qimao: ['currentReaders', 'heat'],
  douyin: ['video_plays', 'play'],
};

/**
 * A work's heat: its first preferred heat metric that has a value.
 * @param work A work's platform and metrics.
 * @returns The value, or null when none of the platform's heat metrics is known.
 */
export function workHeat(work: { platform: Platform; metrics: readonly { key: string; value: number | null }[] }): number | null {
  for (const key of HEAT_KEYS[work.platform]) {
    const value = work.metrics.find(metric => metric.key === key)?.value;
    if (value != null) return value;
  }
  return null;
}

/**
 * Returns the metric key summed into heat for one platform from the keys its collection carries.
 * @param platform Platform being aggregated.
 * @param keys Metric keys present in that platform's latest collection, in the order they were stored.
 * @returns The chosen key and its label, or null when the collection carries none of the preferred keys.
 */
export function heatMetricOf(platform: Platform, keys: readonly { key: string; label: string }[]): { key: string; label: string } | null {
  for (const key of HEAT_KEYS[platform]) {
    const found = keys.find(metric => metric.key === key);
    if (found) return { key: found.key, label: found.label };
  }
  return keys[0] ?? null;
}

/** One collected day of a topic: the works on the board carrying it and their summed heat. */
export interface ThemeDay {
  date: string;
  /** Works on the board that day carrying the topic. */
  count: number;
  /** Sum of those works' heat values; null when none was known. */
  heat: number | null;
}

/** One work carrying a topic on the window's latest collected day. */
export interface ThemeWork {
  id: string;
  title: string | null;
  rank: number | null;
}

/** One topic over the window: how many works carry it, their summed heat, and how that heat moved. */
export interface ThemeRow {
  id: string;
  label: string;
  /** Topic group from the taxonomy (era, setting, plot, relationship, identity, style, other). */
  group: string;
  /** Works carrying the topic on the latest collected day. */
  count: number;
  /** Summed heat of those works; null when none was known. */
  heat: number | null;
  /**
   * Heat change against `since`, as a fraction: 0.25 is a quarter more. Null when either side is unknown or
   * `since` is the latest day (nothing to compare).
   */
  change: number | null;
  /** The earlier day `change` compares against: the topic's first day with heat in the window. */
  since: string | null;
  /** The collected days of the window the topic appeared on, oldest first; a day it was absent from is left out (`ThemeBoard.days` lists every collected day). */
  series: ThemeDay[];
  /** Works carrying the topic on the latest collected day, by rank. */
  works: ThemeWork[];
}

/** 题材大盘: each topic's heat summed over the works carrying it, day by day. */
export interface ThemeBoard {
  platform: Platform;
  board: string;
  origin: DataOrigin;
  /** Calendar days looked back from the latest collected day, both ends included. */
  windowDays: number;
  /** Collected days within the window, oldest first. */
  days: string[];
  /** The metric summed into heat. */
  metric: { key: string; label: string } | null;
  themes: ThemeRow[];
  /** Works on the latest collected day. */
  works: number;
  /** Works on the latest collected day carrying no topic. */
  untagged: number;
  /** Time of the latest collection used. */
  updatedAt: string | null;
  generatedAt: string;
}
