/** Request queries of the 数据榜 lists; the display cache keys entries by them. */
import { COLLECTED_PAGE_SIZE, type RankCategory } from '../shared/rank';
import type { Platform } from '../shared/types';
import type { DateRange } from './rank-dates';

/**
 * Request query of one live board: the latest collected day without a range, else the inclusive range.
 * @param category 大类 to keep, or null for every row.
 */
export function periodQuery(platform: Platform, board: string, range: DateRange | null, category: RankCategory | null): string {
  const query = new URLSearchParams({ platform, board, origin: 'live' });
  if (range) { query.set('from', range.from); query.set('to', range.to); }
  if (category) query.set('category', category);
  return query.toString();
}

/** Request query of one live board's collected-day list. */
export function boardDaysQuery(platform: Platform, board: string): string {
  return new URLSearchParams({ platform, board, origin: 'live' }).toString();
}

/** What a 全部收录 page asks `/api/works` for. */
export interface CollectedRequest {
  platform: Platform;
  sort: 'heat' | 'recent';
  page: number;
  category: RankCategory | null;
  range: DateRange | null;
  q: string;
  tag: string;
}

/** Request query of one 全部收录 page; a search covers every first-collected date. */
export function collectedQuery(request: CollectedRequest): string {
  return worksQuery(request, true);
}

/** Request query of the topic counts beside a 全部收录 page: the same scope without page, sort or topic. */
export function collectedFacetQuery(request: CollectedRequest): string {
  return worksQuery(request, false);
}

function worksQuery(request: CollectedRequest, paged: boolean): string {
  const query = new URLSearchParams(paged ? { origin: 'live', sort: request.sort, page: String(request.page), limit: String(COLLECTED_PAGE_SIZE) } : {});
  query.set('platform', request.platform);
  const q = request.q.trim();
  if (q) query.set('q', q);
  if (request.tag && paged) query.set('tag', request.tag);
  if (request.category) query.set('category', request.category);
  if (request.range && !q) { query.set('from', request.range.from); query.set('to', request.range.to); }
  return query.toString();
}
