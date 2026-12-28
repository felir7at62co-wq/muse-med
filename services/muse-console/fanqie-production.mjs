/** Production evidence shared by dated issues, live book reads and reserve eligibility. */
const specific = new Set(['真人剧', '仿真人', '2D漫', '3D漫']);
const pending = new Set(['season_conflict', 'season_pending', 'format_pending']);

/**
 * Read an explicit season field or an isolated marker. A title is never itself a season field.
 * @param {string|number|null} value Source label or positive season number.
 * @returns {number|null} Season number if the label is unambiguous.
 */
export function seasonNumber(value) {
  if (Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value !== 'string') return null;
  const label = value.normalize('NFKC').replace(/\s/g, '');
  const part = label.match(/^第?(\d+|[一二两三四五六七八九十]+)季$/u)?.[1]
    ?? label.match(/^(?:\d+|[一二两三四五六七八九十]+)$/u)?.[0];
  if (!part) return null;
  const digits = '零一二三四五六七八九';
  const numeral = part.replace('两', '二');
  const tens = numeral.match(/^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/u);
  const n = tens ? digits.indexOf(tens[1] || '一') * 10 + digits.indexOf(tens[2] || '零')
    : digits.includes(numeral) && numeral.length === 1 ? digits.indexOf(numeral) : Number(numeral);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * Check one drama without using the number of adaptations as season evidence.
 * @param {object} drama Observed format and explicit season fields.
 * @returns {string|null} A prohibition or the specific unresolved fact for this drama.
 */
export function dramaReviewReason(drama) {
  const seasons = seasonNumber(drama.seasons) ?? seasonNumber(drama.season);
  if (drama.format === '仿真人' && seasons >= 2) return 'photoreal_series';
  if (seasons) {
    const conflict = value => value !== null && value !== seasons;
    if (conflict(seasonNumber(drama.season)) || conflict(seasonNumber(drama.seasonEvidence))) return 'season_conflict';
    // A title can flag a contradiction. It cannot supply missing evidence or exclude the original.
    const title = typeof drama.title === 'string' ? drama.title.normalize('NFKC') : '';
    const marks = title.match(/第\s*(?:\d+|[一二两三四五六七八九十]+)\s*季/gu) ?? [];
    if (marks.some(mark => conflict(seasonNumber(mark)))) return 'season_conflict';
  }
  if (!specific.has(drama.format)) return 'format_pending';
  return drama.format === '仿真人' && !seasons ? 'season_pending' : null;
}

/**
 * Distinguish unresolved production facts from exclusions and incomplete coverage.
 * @param {string|null} reason Public review reason.
 * @returns {boolean} Whether a ranked work only needs production evidence.
 */
export function productionPending(reason) {
  return pending.has(reason);
}

/**
 * Check all visible dramas so that one unresolved format cannot hide a confirmed exclusion.
 * @param {object} [editions] Current visible snapshot.
 * @returns {string|null} Highest priority production issue.
 */
export function productionReason(editions) {
  let pendingReason = null;
  for (const drama of editions?.items ?? []) {
    const reason = dramaReviewReason(drama);
    if (reason === 'photoreal_series') return reason;
    if (reason && (!pendingReason || reason === 'season_conflict' ||
        (reason === 'season_pending' && pendingReason === 'format_pending'))) pendingReason = reason;
  }
  return pendingReason;
}

/**
 * Unmarked counts in retained archive copies may have been rounded before import.
 * @param {object} item One drama with a favorites count, its source and an optional accuracy flag.
 * @returns {boolean} Whether the number may be used as a raw per-drama threshold.
 */
export function exactFavorites(item) {
  return Number.isSafeInteger(item.favorites) && item.favorites >= 0 &&
    (item.favoritesExact ?? (item.fieldSources?.favorites ?? item.origin) !== 'archive');
}

/**
 * Add derived facts only to the visible response. Leave observations and replay digests untouched.
 * @param {object} editions Visible edition snapshot.
 * @returns {object} Per-drama review reasons and count precision.
 */
export function reviewedEditions(editions) {
  if (!editions?.items?.length) return editions;
  return {...editions, items: editions.items.map(item => ({...item,
    reviewReason: dramaReviewReason(item), favoritesExact: exactFavorites(item)}))};
}
