/**
 * Selection marks for the lead Bots who choose dramas: readings and a ranking score, never a decision. Every threshold,
 * word table and weight comes from the `selection` rules, so a rules file can change them without code.
 */
import type { HitMarks } from '../../shared/hits.ts';
import type { HitRules } from './rules.ts';

/** What one drama offers the marks. */
export interface MarkInput {
  /** Board label, tags and category, searched for genre and period words. */
  board: string;
  tags: string[];
  category: string;
  description: string;
  /** First observation of the drama on any Hongguo board or catalog, ISO time. */
  firstSeenAt: string | null;
  /** 收藏 as measured, before any genre factor. */
  collection: number | null;
  /** The newest daily Douyin topic reading, when there is one. */
  douyin: { gain: number | null; rising: boolean } | null;
  /** A confirmed adaptation of a Fanqie novel goes to the B line. */
  fanqieIp: boolean;
  /** Current time in milliseconds. */
  now: number;
}

const DAY_MS = 86_400_000;
const has = (text: string, words: readonly string[]) => words.some(word => word !== '' && text.includes(word));

/**
 * The selection marks and score of one drama.
 * @param input - The drama's readings.
 * @param rules - The `selection` rules.
 * @returns Marks the board and the lead Bots read; `score` ranks dramas within one genre.
 */
export function selectionMarks(input: MarkInput, rules: HitRules['selection']): HitMarks {
  const text = [input.board, ...input.tags, input.category].join(' ');
  const genre = has(text, rules.comicWords) ? '漫剧' : has(text, rules.aiWords) ? 'AI' : '真人';
  const firstSeen = input.firstSeenAt === null ? Number.NaN : Date.parse(input.firstSeenAt);
  const isNew = Number.isFinite(firstSeen) && input.now - firstSeen <= rules.newWithinDays * DAY_MS;
  const period = `${text} ${input.description}`;
  const modern = has(period, rules.ancientWords) ? false : has(period, rules.modernWords) ? true : null;
  const collectionAdjusted = input.collection === null ? null
    : Math.round(input.collection * (genre === '漫剧' ? rules.comicCollectionFactor : 1));
  const gain = input.douyin?.gain ?? null;
  const overLine = gain !== null && gain >= rules.douyinGainLine;
  const rising = input.douyin?.rising ?? false;
  const { weights } = rules;
  // 收藏 counts by order of magnitude: 1万 adds nothing, every tenfold above it adds a quarter of the weight, up to the full weight.
  const collectionPart = collectionAdjusted !== null && collectionAdjusted > 10_000
    ? Math.min(1, (Math.log10(collectionAdjusted) - 4) / 4) * weights.collection : 0;
  const score = Math.round((overLine ? weights.douyinOverLine : 0) + (rising ? weights.douyinRising : 0) + (isNew ? weights.isNew : 0)
    + (modern === true ? weights.modern : 0) + collectionPart);
  return { line: input.fanqieIp ? 'B' : 'A', genre, isNew, firstSeenAt: input.firstSeenAt, douyinGain: gain, douyinOverLine: overLine,
    douyinRising: rising, collectionAdjusted, modern, score };
}
