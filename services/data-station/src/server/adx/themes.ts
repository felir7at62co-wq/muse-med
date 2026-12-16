/** Bounded topic projections over the already stored ADX ranking snapshots. */
import { createHash } from 'node:crypto';
import type { AdxDirectionHit, AdxTopic, AdxTopicAppearance, AdxTopicCoverageDay, AdxTopicDay, AdxTopicDirectionHit,
  AdxTopicRow, AdxTopicsResponse, AdxTopicScope, AdxTopicWork, AdxTopicWorksResponse } from '../../shared/adx-themes.ts';
import { addDays } from '../../shared/board-period.ts';
import { classifyTopics } from '../taxonomy.ts';
import { directionsHit } from '../hits/sink.ts';
import type { SinkRules } from '../hits/rules.ts';
import type { AdxSnapshot } from './contract.ts';
import { AdxWindowTooLarge, type AdxStore } from './store.ts';

/** Limits keep a request from turning unbounded source tags or configured rules into a long-running scan. */
const MAX_TAGS = 100_000, MAX_TAG_CHARS = 8_000_000, MAX_UNIQUE_TAGS = 20_000;
const MAX_DIRECTIONS = 200, MAX_TAG_KEYWORD_CHECKS = 3_000_000;
const SCALE = 10n ** 12n;

type Entry = AdxSnapshot['entries'][number];
type EvidenceTopic = AdxTopic & { evidence: string };
interface TagProjection { topics: EvidenceTopic[]; directions: AdxDirectionHit[] }
interface UnitBucket { unit: string | null; samples: number; sum: bigint }
interface DayBucket { count: number; samples: number; missing: number; unsupported: number; units: Map<string, UnitBucket>;
  leader: { sourceId: string; title: string; rank: number } }
interface DirectionBucket { evidenceTag: string; ids: Set<string> }
interface TopicBucket { topic: AdxTopic; days: Map<string, DayBucket>; works: Map<string, AdxTopicWork>; directions: Map<string, DirectionBucket> }

/** Query limits are validated at the route. */
export interface AdxTopicQuery { windowDays: 7 | 30; endDate: string; page: number; limit: number; direction?: 'hit' }

/** Parse the displayed decimal and preserve its exact suffix rather than guessing the meaning of w or W. */
function displayedHeat(text: string): { value: bigint; unit: string | null } | null {
  const match = /^(\d{1,30})(?:\.(\d{1,12}))?(万|亿|w|W)?$/u.exec(text.trim());
  if (!match) return null;
  const fraction = match[2] ?? '';
  return { value: BigInt(`${match[1]}${fraction}`) * 10n ** BigInt(12 - fraction.length), unit: match[3] ?? null };
}

/** Render a fixed-scale non-negative number exactly as a decimal string. */
function decimal(value: bigint): string {
  const whole = value / SCALE, part = (value % SCALE).toString().padStart(12, '0').replace(/0+$/u, '');
  return part ? `${whole}.${part}` : whole.toString();
}

/** Each source tag is classified separately so a phrase cannot be manufactured across tags. */
function tagProjector(rules: SinkRules | undefined): (tag: string) => TagProjection {
  const cache = new Map<string, TagProjection>();
  const keywordCount = Object.values(rules?.directions ?? {}).reduce((sum, words) => sum + words.length, 0);
  if (Object.keys(rules?.directions ?? {}).length > MAX_DIRECTIONS) throw new AdxWindowTooLarge();
  return tag => {
    const previous = cache.get(tag);
    if (previous) return previous;
    if (cache.size >= MAX_UNIQUE_TAGS || (cache.size + 1) * keywordCount > MAX_TAG_KEYWORD_CHECKS) throw new AdxWindowTooLarge();
    const known = classifyTopics({ title: null, description: '', tags: [tag] });
    const topics: EvidenceTopic[] = known.map(topic => ({ id: topic.id, label: topic.label, group: topic.group, kind: 'dictionary', evidence: tag }));
    if (!topics.length) topics.push({ id: `adx-tag-${createHash('sha256').update(tag, 'utf8').digest('hex')}`,
      label: tag, group: 'source-tag', kind: 'source-tag', evidence: tag });
    const directions = rules ? directionsHit({ title: null, description: '', category: '', tags: [tag] }, rules)
      .map(direction => ({ direction, evidenceTag: tag })) : [];
    const projection = { topics, directions };
    cache.set(tag, projection);
    return projection;
  };
}

function matchedTags(entry: Entry, project: (tag: string) => TagProjection): { topics: EvidenceTopic[]; directions: AdxDirectionHit[]; hasKnown: boolean } {
  const topics = new Map<string, EvidenceTopic>(), directions = new Map<string, AdxDirectionHit>();
  for (const tag of entry.tags ?? []) {
    if (!tag.trim()) continue;
    const projected = project(tag);
    for (const topic of projected.topics) if (!topics.has(topic.id)) topics.set(topic.id, topic);
    for (const direction of projected.directions) if (!directions.has(direction.direction)) directions.set(direction.direction, direction);
  }
  const values = [...topics.values()];
  return { topics: values, directions: [...directions.values()], hasKnown: values.some(topic => topic.kind === 'dictionary') };
}

/** Accumulate one unique source work once for each topic on this particular day. */
function addWork(bucket: TopicBucket, topic: EvidenceTopic, entry: Entry, snapshot: AdxSnapshot, directions: AdxDirectionHit[]): void {
  const date = snapshot.boardDate, rawHeat = entry.sourceMetrics.consumeNum;
  const day = bucket.days.get(date) ?? { count: 0, samples: 0, missing: 0, unsupported: 0, units: new Map<string, UnitBucket>(),
    leader: { sourceId: entry.sourceId, title: entry.title, rank: entry.rank } };
  day.count++;
  if (rawHeat === null || !rawHeat.trim()) day.missing++;
  else {
    const parsed = displayedHeat(rawHeat);
    if (!parsed) day.unsupported++;
    else {
      day.samples++;
      const key = parsed.unit ?? '', group = day.units.get(key) ?? { unit: parsed.unit, samples: 0, sum: 0n };
      group.samples++;
      group.sum += parsed.value;
      day.units.set(key, group);
    }
  }
  if (entry.rank < day.leader.rank) day.leader = { sourceId: entry.sourceId, title: entry.title, rank: entry.rank };
  bucket.days.set(date, day);
  const old = bucket.works.get(entry.sourceId);
  const appearances: AdxTopicAppearance[] = old?.appearances ?? [];
  appearances.push({ date, rank: entry.rank, observedAt: snapshot.observedAt, evidence: topic.evidence });
  bucket.works.set(entry.sourceId, { sourceId: entry.sourceId, title: entry.title, rank: entry.rank, lastBoardDate: date,
    observedAt: snapshot.observedAt, tags: entry.tags, sourceMetrics: entry.sourceMetrics, materialCount: entry.materialCount,
    evidence: topic.evidence, directionHits: directions.length ? directions : null, appearances });
  for (const hit of directions) {
    const group = bucket.directions.get(hit.direction) ?? { evidenceTag: hit.evidenceTag, ids: new Set<string>() };
    group.ids.add(entry.sourceId);
    bucket.directions.set(hit.direction, group);
  }
}

function directionsOf(bucket: TopicBucket): AdxTopicDirectionHit[] | null {
  const hits = [...bucket.directions.entries()].map(([direction, value]) => ({ direction, evidenceTag: value.evidenceTag, distinctWorks: value.ids.size }));
  return hits.length ? hits.sort((a, b) => a.direction.localeCompare(b.direction, 'zh-CN')) : null;
}

function consecutive(appearances: AdxTopicAppearance[]): boolean {
  return appearances.some((item, index) => index > 0 && addDays(appearances[index - 1]!.date, 1) === item.date);
}

interface Projection { scope: AdxTopicScope; days: AdxTopicCoverageDay[]; topics: TopicBucket[] }

/** Build the exact source-only population once, before filtering or pagination. */
async function project(store: AdxStore, query: AdxTopicQuery, rules: SinkRules | undefined, now: number): Promise<Projection> {
  const startDate = addDays(query.endDate, 1 - query.windowDays);
  const window = await store.themeWindow(startDate, query.endDate);
  const scope: AdxTopicScope = { configured: window.configured, source: 'ADX', board: '短剧热力榜', windowDays: query.windowDays,
    startDate, endDate: query.endDate, latestBoardDate: window.latestBoardDate, latestObservedAt: window.latestObservedAt,
    generatedAt: new Date(now).toISOString(), directionsAvailable: rules !== undefined };
  const snapshots = new Map(window.snapshots.map(snapshot => [snapshot.boardDate, snapshot]));
  const suspects = new Set(window.suspectDates), topics = new Map<string, TopicBucket>();
  const projectTag = tagProjector(rules);
  let tagCount = 0, tagChars = 0;
  const days: AdxTopicCoverageDay[] = [];
  for (let index = 0; index < query.windowDays; index++) {
    const date = addDays(startDate, index), snapshot = snapshots.get(date), hasSuspect = suspects.has(date);
    if (!snapshot) {
      days.push({ date, status: hasSuspect ? 'suspect' : 'missing', hasSuspect, observedAt: null,
        total: null, uniqueWorks: null, taggedWorks: null, untaggedWorks: null, unclassifiedTaggedWorks: null });
      continue;
    }
    const unique = new Map<string, Entry>();
    for (const entry of [...snapshot.entries].sort((a, b) => a.rank - b.rank)) if (!unique.has(entry.sourceId)) unique.set(entry.sourceId, entry);
    let taggedWorks = 0, untaggedWorks = 0, unclassifiedTaggedWorks = 0;
    for (const entry of unique.values()) {
      const tags = (entry.tags ?? []).filter(tag => tag.trim());
      tagCount += tags.length;
      for (const tag of tags) tagChars += tag.length;
      if (tagCount > MAX_TAGS || tagChars > MAX_TAG_CHARS) throw new AdxWindowTooLarge();
      if (tags.length) taggedWorks++; else untaggedWorks++;
      const matched = matchedTags(entry, projectTag);
      if (tags.length && !matched.hasKnown) unclassifiedTaggedWorks++;
      for (const topic of matched.topics) {
        let bucket = topics.get(topic.id);
        if (!bucket) {
          bucket = { topic: { id: topic.id, label: topic.label, group: topic.group, kind: topic.kind }, days: new Map(), works: new Map(), directions: new Map() };
          topics.set(topic.id, bucket);
        }
        addWork(bucket, topic, entry, snapshot, matched.directions);
      }
    }
    days.push({ date, status: 'complete', hasSuspect, observedAt: snapshot.observedAt, total: snapshot.coverage.total,
      uniqueWorks: unique.size, taggedWorks, untaggedWorks, unclassifiedTaggedWorks });
  }
  return { scope, days, topics: [...topics.values()] };
}

function topicRow(bucket: TopicBucket, days: AdxTopicCoverageDay[]): AdxTopicRow {
  const series: AdxTopicDay[] = days.map(({ date }) => {
    const day = bucket.days.get(date);
    if (!day) return { date, matchedWorks: null, heat: { metric: 'consumeNum', validSamples: null, value: null,
      unitTotals: null, missingSamples: null, unsupportedSamples: null }, leader: null };
    const units = [...day.units.values()].sort((a, b) => (a.unit ?? '').localeCompare(b.unit ?? ''));
    const only = units.length === 1 ? units[0] : undefined;
    const multiplier = only?.unit === '万' ? 10_000n : only?.unit === '亿' ? 100_000_000n : 1n;
    // The original w/W suffix is not converted into an unlabelled value; mixed suffixes are never added together.
    const value = only && only.unit !== 'w' && only.unit !== 'W' ? decimal(only.sum * multiplier) : null;
    return { date, matchedWorks: day.count, heat: { metric: 'consumeNum', validSamples: day.samples, value,
      unitTotals: units.map(unit => ({ unit: unit.unit, validSamples: unit.samples, value: decimal(unit.sum) })),
      missingSamples: day.missing, unsupportedSamples: day.unsupported }, leader: day.leader };
  });
  return { ...bucket.topic, distinctWorks: bucket.works.size,
    consecutiveWorks: [...bucket.works.values()].filter(work => consecutive(work.appearances)).length,
    directionHits: directionsOf(bucket), series };
}

/** Read a bounded page of source-backed topics and all days' coverage. */
export async function adxTopics(store: AdxStore, query: AdxTopicQuery, rules: SinkRules | undefined, now: number): Promise<AdxTopicsResponse> {
  const model = await project(store, query, rules, now);
  const topics = model.topics.filter(topic => query.direction !== 'hit' || topic.directions.size > 0)
    .sort((a, b) => b.works.size - a.works.size || a.topic.id.localeCompare(b.topic.id));
  const { page, limit } = query;
  return { ...model.scope, coverage: { expectedDays: query.windowDays,
    completeDays: model.days.filter(day => day.status === 'complete').length,
    suspectDays: model.days.filter(day => day.status === 'suspect').length,
    missingDays: model.days.filter(day => day.status === 'missing').length, days: model.days },
  themes: topics.slice((page - 1) * limit, page * limit).map(topic => topicRow(topic, model.days)), page, limit, total: topics.length };
}

/** Read a bounded page of distinct ADX works for one topic, or null if the topic has no evidence in the window. */
export async function adxTopicWorks(store: AdxStore, query: AdxTopicQuery, id: string, rules: SinkRules | undefined,
  now: number): Promise<AdxTopicWorksResponse | null> {
  const model = await project(store, query, rules, now), bucket = model.topics.find(topic => topic.topic.id === id);
  if (!bucket) return null;
  const works = [...bucket.works.values()].sort((a, b) => b.lastBoardDate.localeCompare(a.lastBoardDate) || a.rank - b.rank || a.sourceId.localeCompare(b.sourceId));
  const { page, limit } = query;
  return { ...model.scope, topic: bucket.topic, page, limit, total: works.length, items: works.slice((page - 1) * limit, page * limit) };
}
