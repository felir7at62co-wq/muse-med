import type { PGlite } from '@electric-sql/pglite';
import { addDays, beijingDate, BEIJING_OFFSET_MS } from '../shared/board-period.ts';
import type { Observation, Topic, Work } from '../shared/types.ts';
import { isoText, scopedQuery } from './board-catalog.ts';

const scope = { platform: 'hongguo', board: '综合热播榜', origin: 'live' } as const;

/** A single topic's board sample on one collected Beijing day. */
export interface HongguoCatalogThemeDay {
  date: string;
  onBoardCount: number;
  heatSampleCount: number;
  heat: number | null;
}

/** Coverage of stored catalog heat by its recorded board and measurement-time range. */
export interface HongguoCatalogHeatSource {
  board: string | null;
  sampleCount: number;
  oldestObservedAt: string;
  latestObservedAt: string;
}

/** A source-evidence group's catalog coverage and same-batch board heat. */
export interface HongguoCatalogEvidence {
  catalogCount: number;
  catalogHeatSampleCount: number;
  catalogHeatSources: HongguoCatalogHeatSource[];
  onBoardCount: number | null;
  heatSampleCount: number | null;
  unsupportedHeatSamples: number | null;
  heat: number | null;
  series: (HongguoCatalogThemeDay & { unsupportedHeatSamples: number })[];
}

/** One topic over the collected Hongguo catalog and its separate board samples. */
export interface HongguoCatalogTheme {
  id: string;
  label: string;
  group: string;
  /** Mutually exclusive evidence from current source tags, or from title/description alone. */
  evidence: { platform: HongguoCatalogEvidence; textOnly: HongguoCatalogEvidence };
  catalogCount: number;
  catalogHeatSampleCount: number;
  catalogHeatSources: HongguoCatalogHeatSource[];
  onBoardCount: number | null;
  heatSampleCount: number | null;
  heat: number | null;
  change: number | null;
  since: string | null;
  series: HongguoCatalogThemeDay[];
}

/** Topic totals and board samples for the station's collected Hongguo works. */
export interface HongguoCatalogThemes {
  platform: 'hongguo';
  origin: 'live';
  population: 'collected';
  catalogCount: number;
  catalogHeatSampleCount: number;
  catalogHeatSources: HongguoCatalogHeatSource[];
  untagged: number;
  /** These two catalog counts can overlap. */
  evidenceCoverage: { missingTagsWorks: number; unclassifiedWorks: number };
  latestCatalogObservationAt: string | null;
  board: '综合热播榜';
  boardUpdatedAt: string | null;
  metric: { key: 'heat'; label: '热度' };
  windowDays: number;
  days: string[];
  themes: HongguoCatalogTheme[];
  generatedAt: string;
}

/** One collected drama and the latest board's independent observation. */
export interface HongguoCatalogThemeWork {
  id: string;
  sourceId: string;
  title: string | null;
  firstCollectedAt: string;
  observedAt: string;
  catalogHeat: number | null;
  catalogHeatObservedAt: string | null;
  catalogHeatSourceBoard: string | null;
  inBoard: boolean | null;
  rank: number | null;
  heat: number | null;
  heatObservedAt: string | null;
  topicEvidence: { source: 'platform' | 'text' | 'unknown'; evidence: string | null };
}

/** A stable page of the collected dramas carrying one topic. */
export interface HongguoCatalogThemeWorks {
  topicId: string;
  total: number;
  page: number;
  limit: number;
  items: HongguoCatalogThemeWork[];
  boardUpdatedAt: string | null;
  latestCatalogObservationAt: string | null;
}

interface HeatDay { count: number; heat: number | null; heatIds: Set<string>; unsupported: number }
interface EvidenceBucket { catalogCount: number; catalogHeatSampleCount: number; sources: Map<string, HongguoCatalogHeatSource>; days: Map<string, HeatDay> }
interface Bucket {
  topic: Topic;
  catalogCount: number;
  catalogHeatSampleCount: number;
  sources: Map<string, HongguoCatalogHeatSource>;
  days: Map<string, HeatDay>;
  evidence: { platform: EvidenceBucket; textOnly: EvidenceBucket };
}

function emptyEvidence(): EvidenceBucket {
  return { catalogCount: 0, catalogHeatSampleCount: 0, sources: new Map(), days: new Map() };
}

/** Adds a board observation while tracking unknown metric labels or units separately. */
function addDay(days: Map<string, HeatDay>, date: string, id: string, heat: number | null, unsupported: boolean): void {
  const day = days.get(date) ?? { count: 0, heat: null, heatIds: new Set<string>(), unsupported: 0 };
  day.count++;
  if (heat !== null) { day.heat = (day.heat ?? 0) + heat; day.heatIds.add(id); }
  if (unsupported) day.unsupported++;
  days.set(date, day);
}

/** Only the canonical same-board heat metric is comparable in an evidence-group sum. */
function comparableHeat(metrics: Observation['metrics']): { value: number | null; unsupported: boolean } {
  const metric = metrics.find(item => item.key === 'heat');
  if (!metric || typeof metric.value !== 'number' || !Number.isFinite(metric.value)) return { value: null, unsupported: false };
  if (metric.label !== '热度' || (metric.unit !== undefined && metric.unit !== '')) return { value: null, unsupported: true };
  return { value: metric.value, unsupported: false };
}

function evidenceView(bucket: EvidenceBucket, days: string[], latest: string | null): HongguoCatalogEvidence {
  const current = latest ? bucket.days.get(latest) : undefined;
  return { catalogCount: bucket.catalogCount, catalogHeatSampleCount: bucket.catalogHeatSampleCount,
    catalogHeatSources: heatSources(bucket.sources), onBoardCount: latest ? current?.count ?? 0 : null,
    heatSampleCount: latest ? current?.heatIds.size ?? 0 : null, unsupportedHeatSamples: latest ? current?.unsupported ?? 0 : null,
    heat: current?.heat ?? null,
    series: days.map(date => { const day = bucket.days.get(date); return { date, onBoardCount: day?.count ?? 0,
      heatSampleCount: day?.heatIds.size ?? 0, unsupportedHeatSamples: day?.unsupported ?? 0, heat: day?.heat ?? null }; }) };
}

/** Metric keys from different sources and boards are never substituted. */
function heatOf(metrics: Observation['metrics']): number | null {
  const value = metrics.find(metric => metric.key === 'heat')?.value;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Counts a known stored heat value within its own recorded source. */
function addHeatSource(sources: Map<string, HongguoCatalogHeatSource>, work: Work): void {
  const key = work.board, observedAt = work.metricsObservedAt ?? work.observedAt;
  const source = sources.get(key) ?? { board: key || null, sampleCount: 0, oldestObservedAt: observedAt, latestObservedAt: observedAt };
  source.sampleCount++;
  if (Date.parse(observedAt) < Date.parse(source.oldestObservedAt)) source.oldestObservedAt = observedAt;
  if (Date.parse(observedAt) > Date.parse(source.latestObservedAt)) source.latestObservedAt = observedAt;
  sources.set(key, source);
}

/** Stable ordering of source coverage, with unranked catalog entries first. */
function heatSources(sources: Map<string, HongguoCatalogHeatSource>): HongguoCatalogHeatSource[] {
  return [...sources.values()].sort((a, b) => (a.board ?? '').localeCompare(b.board ?? '', 'zh-CN'));
}

/** Latest observation time in the catalog, not a whole-catalog refresh time. */
function catalogWatermark(works: readonly Work[]): string | null {
  return works.reduce<string | null>((latest, work) => latest === null || Date.parse(work.observedAt) > Date.parse(latest) ? work.observedAt : latest, null);
}

function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every(id => b.has(id));
}

function latestDay(days: Map<string, BoardThemeDay>): BoardThemeDay | null {
  const date = [...days.keys()].sort().at(-1);
  return date ? days.get(date)! : null;
}

interface BoardThemeDay {
  observedAt: string;
  rows: { work: Work; payload: Observation }[];
}

/** Reads the final Hongguo board batch per Beijing day, intersected with the supplied catalog. */
async function boardDays(database: PGlite, catalog: readonly Work[], windowDays: number): Promise<Map<string, BoardThemeDay>> {
  const byId = new Map(catalog.map(work => [work.id, work]));
  const { params, where, add } = scopedQuery(scope);
  const latest = await database.query<{ observed_at: string }>(`
    SELECT ${isoText('o.observed_at')} AS observed_at FROM observations o WHERE ${where('o')} ORDER BY o.observed_at DESC LIMIT 1`, params);
  const newest = latest.rows[0]?.observed_at;
  if (!newest) return new Map();
  const end = beijingDate(newest), start = addDays(end, -(windowDays - 1));
  const midnight = (date: string) => new Date(Date.parse(`${date}T00:00:00.000Z`) - BEIJING_OFFSET_MS).toISOString();
  const lower = add(midnight(start)), upper = add(midnight(addDays(end, 1)));
  const dayStart = "((date_trunc('day', (d.observed_at AT TIME ZONE 'UTC') + interval '8 hours') - interval '8 hours') AT TIME ZONE 'UTC')";
  const result = await database.query<{ observed_at: string; work_id: string; payload: Observation }>(`
    WITH RECURSIVE days(observed_at) AS (
      (SELECT o.observed_at FROM observations o WHERE ${where('o')}
        AND o.observed_at >= ${lower}::timestamptz AND o.observed_at < ${upper}::timestamptz ORDER BY o.observed_at DESC LIMIT 1)
      UNION ALL
      SELECT (SELECT o.observed_at FROM observations o WHERE ${where('o')}
        AND o.observed_at >= ${lower}::timestamptz AND o.observed_at < ${dayStart} ORDER BY o.observed_at DESC LIMIT 1)
      FROM days d WHERE d.observed_at IS NOT NULL
    )
    SELECT ${isoText('d.observed_at')} AS observed_at, o.work_id, o.payload
    FROM days d JOIN observations o ON ${where('o')} AND o.observed_at=d.observed_at
    WHERE d.observed_at IS NOT NULL
  `, params);
  const byDay = new Map<string, BoardThemeDay>();
  for (const row of result.rows) {
    const work = byId.get(row.work_id);
    if (!work) continue;
    const date = beijingDate(row.observed_at);
    const day = byDay.get(date) ?? { observedAt: row.observed_at, rows: [] };
    day.rows.push({ work, payload: row.payload });
    byDay.set(date, day);
  }
  return byDay;
}

/**
 * Builds topic counts from every collected live Hongguo work, with separate board-only heat samples.
 * @param database Observation store.
 * @param catalog Current collected works, already filtered to live Hongguo and classified by the repository.
 * @param windowDays Inclusive Beijing calendar days ending on the latest board day.
 * @param now Response creation time in milliseconds.
 * @returns Catalog totals and independently observed board samples.
 */
export async function projectHongguoCatalogThemes(database: PGlite, catalog: readonly Work[], windowDays: number,
  now: number): Promise<HongguoCatalogThemes> {
  const buckets = new Map<string, Bucket>();
  const sources = new Map<string, HongguoCatalogHeatSource>();
  let untagged = 0, missingTagsWorks = 0, catalogHeatSampleCount = 0;
  for (const work of catalog) {
    const topics = work.topics ?? [], hasHeat = heatOf(work.metrics) !== null;
    if (hasHeat) { catalogHeatSampleCount++; addHeatSource(sources, work); }
    if (!topics.length) untagged++;
    if (!work.tags.some(tag => tag.trim())) missingTagsWorks++;
    for (const topic of topics) {
      const bucket = buckets.get(topic.id) ?? { topic, catalogCount: 0, catalogHeatSampleCount: 0, sources: new Map(), days: new Map(),
        evidence: { platform: emptyEvidence(), textOnly: emptyEvidence() } };
      const evidence = topic.source === 'platform' ? bucket.evidence.platform : bucket.evidence.textOnly;
      bucket.catalogCount++;
      evidence.catalogCount++;
      if (hasHeat) {
        bucket.catalogHeatSampleCount++; addHeatSource(bucket.sources, work);
        evidence.catalogHeatSampleCount++; addHeatSource(evidence.sources, work);
      }
      buckets.set(topic.id, bucket);
    }
  }
  const byDay = await boardDays(database, catalog, windowDays);
  const days = [...byDay.keys()].sort(), latest = days.at(-1) ?? null;
  for (const date of days) {
    for (const { work, payload } of byDay.get(date)!.rows) {
      const value = heatOf(payload.metrics);
      for (const topic of work.topics ?? []) {
        const bucket = buckets.get(topic.id);
        if (!bucket) continue;
        addDay(bucket.days, date, work.id, value, false);
        const comparable = comparableHeat(payload.metrics);
        const evidence = topic.source === 'platform' ? bucket.evidence.platform : bucket.evidence.textOnly;
        addDay(evidence.days, date, work.id, comparable.value, comparable.unsupported);
      }
    }
  }
  const themes: HongguoCatalogTheme[] = [];
  for (const [id, bucket] of buckets) {
    const current = latest ? bucket.days.get(latest) : undefined;
    const baselineDate = latest ? addDays(latest, -(windowDays - 1)) : null;
    const baseline = baselineDate ? bucket.days.get(baselineDate) : undefined;
    const comparable = baselineDate !== latest && baseline?.heat != null && baseline.heat > 0 && current?.heat != null
      && sameIds(baseline.heatIds, current.heatIds);
    const series = days.map(date => {
      const day = bucket.days.get(date);
      return { date, onBoardCount: day?.count ?? 0, heatSampleCount: day?.heatIds.size ?? 0, heat: day?.heat ?? null };
    });
    themes.push({ id, label: bucket.topic.label, group: bucket.topic.group,
      evidence: { platform: evidenceView(bucket.evidence.platform, days, latest), textOnly: evidenceView(bucket.evidence.textOnly, days, latest) },
      catalogCount: bucket.catalogCount,
      catalogHeatSampleCount: bucket.catalogHeatSampleCount, catalogHeatSources: heatSources(bucket.sources), onBoardCount: latest ? current?.count ?? 0 : null,
      heatSampleCount: latest ? current?.heatIds.size ?? 0 : null, heat: current?.heat ?? null,
      change: comparable ? (current!.heat! - baseline!.heat!) / baseline!.heat! : null,
      since: comparable ? baselineDate : null, series });
  }
  themes.sort((a, b) => b.catalogCount - a.catalogCount || a.id.localeCompare(b.id));
  return { ...scope, population: 'collected', catalogCount: catalog.length, catalogHeatSampleCount,
    catalogHeatSources: heatSources(sources), untagged, evidenceCoverage: { missingTagsWorks, unclassifiedWorks: untagged },
    latestCatalogObservationAt: catalogWatermark(catalog), boardUpdatedAt: latestDay(byDay)?.observedAt ?? null,
    metric: { key: 'heat', label: '热度' }, windowDays, days, themes, generatedAt: new Date(now).toISOString() };
}

/**
 * Pages catalog works using the same topics as the summary and reports their latest board membership separately.
 * @param database Observation store.
 * @param catalog Current collected live Hongguo works with repository-derived topics.
 * @param topicId One topic ID returned by the summary.
 * @param page One-based page number.
 * @param limit Page size.
 * @returns A page, or null when the catalog has no such topic; `unclassified` can return an empty page.
 */
export async function projectHongguoCatalogThemeWorks(database: PGlite, catalog: readonly Work[], topicId: string,
  page: number, limit: number): Promise<HongguoCatalogThemeWorks | null> {
  const matching = catalog.filter(work => topicId === 'unclassified' ? !work.topics?.length : work.topics?.some(topic => topic.id === topicId))
    .sort((a, b) => a.id.localeCompare(b.id));
  if (!matching.length && topicId !== 'unclassified') return null;
  const latest = latestDay(await boardDays(database, catalog, 1));
  const members = new Map(latest?.rows.map(({ work, payload }) => [work.id, payload]) ?? []);
  const items = matching.slice((page - 1) * limit, page * limit).map((work): HongguoCatalogThemeWork => {
    const observation = members.get(work.id), catalogHeat = heatOf(work.metrics);
    const heat = observation ? heatOf(observation.metrics) : null;
    const evidence = work.topics?.find(topic => topic.id === topicId);
    return { id: work.id, sourceId: work.sourceId, title: work.title, firstCollectedAt: work.firstCollectedAt ?? work.observedAt,
      observedAt: work.observedAt, catalogHeat, catalogHeatObservedAt: catalogHeat === null ? null : work.metricsObservedAt ?? work.observedAt,
      catalogHeatSourceBoard: catalogHeat === null ? null : work.board || null, inBoard: latest ? !!observation : null,
      rank: observation?.rank ?? null, heat, heatObservedAt: heat === null ? null : observation!.observedAt,
      topicEvidence: { source: evidence?.source ?? 'unknown', evidence: evidence?.evidence ?? null } };
  });
  return { topicId, total: matching.length, page, limit, items, boardUpdatedAt: latest?.observedAt ?? null,
    latestCatalogObservationAt: catalogWatermark(catalog) };
}
