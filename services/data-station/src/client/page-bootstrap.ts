/** Reads the first-screen data the server embeds in the page, so the filter bar and its default list render without waiting for requests. */
import { z } from 'zod';
import { platformSchema } from '../shared/work-schema';
import { PAGE_BOOTSTRAP_ELEMENT, type PageBootstrap } from '../shared/types';
import type { CatalogDisplayCache } from './catalog-display-cache';
import { boardDaysQuery, collectedQuery, periodQuery } from './board-queries';

/** A confirmed account as `/api/session` and the embedded page data report it. */
export const sessionSchema = z.object({
  id: z.string().min(1).max(500), name: z.string(), role: z.enum(['admin', 'member']), mode: z.enum(['local-preview', 'server']),
  muse: z.object({ username: z.string().min(1).max(200), admin: z.boolean() }).optional(),
  department: z.string().max(200).optional(),
});


/**
 * Parses embedded first-screen data. The account is validated like `/api/session`; board fields carry the same trust as API responses from the same server.
 * @param text Content of the embedded JSON element.
 * @returns The data, or null when it is missing or malformed.
 */
export function parsePageBootstrap(text: string | null | undefined): PageBootstrap | null {
  if (!text) return null;
  try {
    const raw = JSON.parse(text) as Partial<Record<keyof PageBootstrap, unknown>>;
    const session = sessionSchema.safeParse(raw.session);
    const platform = platformSchema.safeParse(raw.platform);
    if (!session.success || !platform.success) return null;
    const value = raw as PageBootstrap;
    if (!value.rank) return null;
    return { session: session.data, rank: value.rank, platform: platform.data, catalog: value.catalog ?? null, period: value.period ?? null, days: value.days ?? null };
  } catch (_error) {
    // Malformed embedded data leaves the page to read everything over the API.
    return null;
  }
}

let read: PageBootstrap | null | undefined;

/** Returns the page's embedded first-screen data, read once per page load; null when the page has none. */
export function readPageBootstrap(): PageBootstrap | null {
  if (read === undefined) read = parsePageBootstrap(typeof document === 'undefined' ? null : document.getElementById(PAGE_BOOTSTRAP_ELEMENT)?.textContent);
  return read;
}

/**
 * Holds the embedded options and default list in a display cache as data read at `version`, so the first render needs no request.
 * A board is held only with its latest day and day list; a 全部收录 page under the query the page first asks for.
 * @param cache Cache of the embedded account.
 * @param bootstrap Embedded first-screen data.
 * @param version Data version the page starts at.
 */
export function seedDisplayCache(cache: CatalogDisplayCache, bootstrap: PageBootstrap, version: number): void {
  const { rank, platform, catalog, period, days } = bootstrap;
  cache.saveOptions(rank);
  if (catalog) cache.saveCatalog(collectedQuery({ platform, sort: 'heat', page: 1, category: null, range: null, q: '', tag: '' }), catalog, version);
  if (!period || !days || period.board !== rank.defaults.list || period.platform !== platform || period.period !== 'day') return;
  cache.savePeriod(periodQuery(platform, period.board, null, null), period, version);
  cache.savePeriod(periodQuery(platform, period.board, { from: period.date, to: period.date }, null), period, version);
  cache.saveBoardDays(boardDaysQuery(platform, period.board), days, version);
}
