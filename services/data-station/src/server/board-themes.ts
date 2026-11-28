import type { PGlite } from '@electric-sql/pglite';
import type { Observation, Work } from '../shared/types.ts';
import { heatMetricOf, type ThemeBoard, type ThemeDay, type ThemeRow, type ThemeWork } from '../shared/themes.ts';
import { addDays, beijingDate, BEIJING_OFFSET_MS } from '../shared/board-period.ts';
import { isoText, scopedQuery, type BoardScope } from './board-catalog.ts';

/** A board scope that always names its platform. */
export type PlatformBoardScope = BoardScope & Required<Pick<BoardScope, 'platform'>>;

/** SQL for Beijing midnight at the start of the day containing a timestamptz expression. */
function dayStart(column: string): string {
  return `((date_trunc('day', (${column} AT TIME ZONE 'UTC') + interval '8 hours') - interval '8 hours') AT TIME ZONE 'UTC')`;
}

/** Returns the UTC instant of Beijing midnight at the start of `date`. */
function beijingMidnight(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) - BEIJING_OFFSET_MS).toISOString();
}

/** Metric value of one observation by key, or null when absent or unknown. */
function metricOf(payload: Observation, key: string): number | null {
  const value = payload.metrics.find(metric => metric.key === key)?.value;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** One topic's total within one collected day. */
interface Bucket { label: string; group: string; count: number; heat: number | null; works: ThemeWork[]; }

/**
 * Sums each topic's heat over the works carrying it, for every collected day of the window ending at the
 * board's latest collected day.
 *
 * A day uses its last collection, as board periods do. Topics come from each work's own tags and text, not
 * from that day's observation. Works without any topic are counted separately, never as one shared topic.
 * @param database Store holding `observations` and `works`.
 * @param lookup Returns a current work by ID; observations of works outside the scope's platform and origin are ignored.
 * @param scope Board, origin and platform.
 * @param windowDays Calendar days looked back from the latest collected day, both ends included (1–90).
 * @param now Current time, used for the answer's `generatedAt`.
 * @returns The topics over the window, or null when that board has never been collected or has no collection in the window.
 */
export async function projectBoardThemes(database: PGlite, lookup: (id: string) => Work | undefined, scope: PlatformBoardScope,
  windowDays: number, now: number): Promise<ThemeBoard | null> {
  const { params, where, add } = scopedQuery(scope);
  const latest = await database.query<{ observed_at: string }>(`
    SELECT ${isoText('o.observed_at')} AS observed_at FROM observations o WHERE ${where('o')} ORDER BY o.observed_at DESC LIMIT 1`, params);
  const newest = latest.rows[0]?.observed_at;
  if (!newest) return null;
  const end = beijingDate(newest), start = addDays(end, -(windowDays - 1));
  const lower = add(beijingMidnight(start)), upper = add(beijingMidnight(addDays(end, 1)));
  const result = await database.query<{ observed_at: string; work_id: string; payload: Observation }>(`
    WITH RECURSIVE days(observed_at) AS (
      (SELECT o.observed_at FROM observations o WHERE ${where('o')}
        AND o.observed_at >= ${lower}::timestamptz AND o.observed_at < ${upper}::timestamptz ORDER BY o.observed_at DESC LIMIT 1)
      UNION ALL
      SELECT (SELECT o.observed_at FROM observations o WHERE ${where('o')}
        AND o.observed_at >= ${lower}::timestamptz AND o.observed_at < ${dayStart('d.observed_at')} ORDER BY o.observed_at DESC LIMIT 1)
      FROM days d WHERE d.observed_at IS NOT NULL
    )
    SELECT ${isoText('d.observed_at')} AS observed_at, o.work_id, o.payload
    FROM days d JOIN observations o ON o.board=$1 AND o.origin=$2 AND o.observed_at=d.observed_at
    WHERE d.observed_at IS NOT NULL
  `, params);
  // Each Beijing day's last collection, keyed by date.
  const byDay = new Map<string, { observedAt: string; rows: { work: Work; payload: Observation }[] }>();
  for (const row of result.rows) {
    const work = lookup(row.work_id);
    if (work?.platform !== scope.platform || work.origin !== scope.origin) continue;
    const date = beijingDate(row.observed_at);
    const day = byDay.get(date) ?? { observedAt: row.observed_at, rows: [] };
    if (row.observed_at > day.observedAt) day.observedAt = row.observed_at;
    day.rows.push({ work, payload: row.payload });
    byDay.set(date, day);
  }
  if (!byDay.size) return null;
  const dates = [...byDay.keys()].sort(), lastDate = dates.at(-1)!;
  const latestDay = byDay.get(lastDate)!;
  const metric = heatMetricOf(scope.platform, latestDay.rows.flatMap(row => row.payload.metrics.map(({ key, label }) => ({ key, label }))));
  // Each topic's day-by-day totals; a day the topic is absent from is left out of its series.
  const series = new Map<string, Map<string, ThemeDay>>();
  const works = new Map<string, ThemeWork[]>();
  let untagged = 0;
  for (const date of dates) {
    const last = date === lastDate, buckets = new Map<string, Bucket>();
    for (const { work, payload } of byDay.get(date)!.rows) {
      const topics = work.topics ?? [];
      if (!topics.length) { if (last) untagged++; continue; }
      const heat = metric ? metricOf(payload, metric.key) : null;
      for (const topic of topics) {
        const bucket = buckets.get(topic.id) ?? { label: topic.label, group: topic.group, count: 0, heat: null, works: [] };
        bucket.count++;
        if (heat !== null) bucket.heat = (bucket.heat ?? 0) + heat;
        if (last) bucket.works.push({ id: work.id, title: work.title, rank: payload.rank });
        buckets.set(topic.id, bucket);
      }
    }
    for (const [id, bucket] of buckets) {
      const days = series.get(id) ?? new Map<string, ThemeDay>();
      days.set(date, { date, count: bucket.count, heat: bucket.heat });
      series.set(id, days);
      if (last) works.set(id, bucket.works.sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.id.localeCompare(b.id)));
    }
  }
  // Labels come from the latest day that carries the topic, so a topic gone from the latest day keeps its name.
  const labels = new Map<string, { label: string; group: string }>();
  for (const date of dates) for (const { work } of byDay.get(date)!.rows) for (const topic of work.topics ?? []) if (!labels.has(topic.id)) labels.set(topic.id, { label: topic.label, group: topic.group });
  const themes: ThemeRow[] = [];
  for (const [id, days] of series) {
    const points = [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
    const latestPoint = days.get(lastDate) ?? null;
    const firstHeat = points.find(point => point.heat !== null && point.heat > 0) ?? null;
    const change = firstHeat && latestPoint?.heat != null && firstHeat.date !== latestPoint.date
      ? (latestPoint.heat - firstHeat.heat!) / firstHeat.heat! : null;
    themes.push({ id, ...labels.get(id)!, count: latestPoint?.count ?? 0, heat: latestPoint?.heat ?? null,
      change, since: change === null ? null : firstHeat!.date, series: points, works: works.get(id) ?? [] });
  }
  themes.sort((a, b) => (b.heat ?? -1) - (a.heat ?? -1) || b.count - a.count || a.label.localeCompare(b.label, 'zh-CN'));
  return { platform: scope.platform, board: scope.board, origin: scope.origin, windowDays, days: dates, metric,
    themes, works: latestDay.rows.length, untagged, updatedAt: latestDay.observedAt, generatedAt: new Date(now).toISOString() };
}
