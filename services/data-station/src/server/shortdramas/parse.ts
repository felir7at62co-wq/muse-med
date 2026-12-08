/** Validation of a ranking response from the source, and the fixed failure codes of a read. */
import type { ShortdramasItem, ShortdramasPerson, ShortdramasReason } from '../../shared/shortdramas.ts';

/** A failed read; the message is a fixed code and never carries the response, the URL or the Cookie. */
export class ShortdramasReadError extends Error {
  constructor(readonly reason: ShortdramasReason) {
    super(reason);
    this.name = 'ShortdramasReadError';
  }
}

type Row = Record<string, unknown>;
const record = (value: unknown): Row | null => typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Row : null;

/**
 * Maps a response that was delivered but answered with a failure code to one of the fixed reasons.
 * The source's own message decides the class; it is read here and never passed on.
 */
export function reasonForCode(code: unknown, message: unknown): ShortdramasReason {
  const text = typeof message === 'string' ? message : '';
  if (code === 401 || code === -401 || /登录|未登录|login|token|cookie|session|expired/i.test(text)) return 'login-expired';
  if (code === 429 || /频繁|限流|too many|rate/i.test(text)) return 'rate-limited';
  if (/验证|安全|风控|captcha|risk|verify/i.test(text)) return 'risk-control';
  if (code === 403 || /权限|无权|forbidden|denied/i.test(text)) return 'access-denied';
  return 'site-changed';
}

const bookId = (value: unknown): string | null | undefined => {
  if (value === 0 || value === '0') return null;
  if (typeof value === 'string' && /^\d+$/.test(value)) return value;
  return Number.isSafeInteger(value) && (value as number) > 0 ? String(value) : undefined;
};
const people = (value: unknown): ShortdramasPerson[] => Array.isArray(value)
  ? value.flatMap((item): ShortdramasPerson[] => {
    const person = record(item);
    return typeof person?.user_name === 'string' ? [{ name: person.user_name, role: typeof person.role_name === 'string' ? person.role_name : null }] : [];
  }) : [];

/**
 * Validates and projects a work ranking: only the listed fields are kept and a ranking with a row that cannot be verified fails as a whole.
 * A window shorter than the 100 asked for is kept as the source gave it.
 * @param response - The decoded response body.
 * @returns The ranked works in rank order.
 * @throws ShortdramasReadError `site-changed` when the shape is not a ranking, the source's failure reason when it answered with a failure code, and `incomplete` when a row, a rank or an identity cannot be verified.
 */
export function parseRanking(response: unknown): ShortdramasItem[] {
  const top = record(response);
  if (!top || !('code' in top)) throw new ShortdramasReadError('site-changed');
  if (top.code !== 0) throw new ShortdramasReadError(reasonForCode(top.code, top.msg ?? top.message));
  const rows = record(top.data)?.list;
  if (!Array.isArray(rows)) throw new ShortdramasReadError('site-changed');
  if (rows.length > 100) throw new ShortdramasReadError('incomplete');
  const ids = new Set<string>();
  return rows.map((raw, index): ShortdramasItem => {
    const row = record(raw);
    const id = bookId(row?.book_id);
    const value = row?.rank_value;
    if (!row || id === undefined || typeof row.title !== 'string' || !row.title.trim() || String(row.rank) !== String(index + 1)
      || id !== null && ids.has(id) || typeof value !== 'number' || !Number.isFinite(value)) throw new ShortdramasReadError('incomplete');
    if (id !== null) ids.add(id);
    const trends = Array.isArray(row.hot_value_trend) ? row.hot_value_trend : [];
    return {
      id, rank: index + 1, title: row.title,
      genreType: Number.isSafeInteger(row.genre_type) ? row.genre_type as number : null,
      metricType: typeof row.rank_type === 'string' ? row.rank_type : null, metricValue: value,
      changeType: Number.isSafeInteger(row.change_type) ? row.change_type as number : null,
      changeAmount: typeof row.change_num === 'string' ? row.change_num : null,
      directors: people(row.directors), writers: people(row.script_writers), actors: people(row.actors),
      heatTrend: trends.flatMap((item): { date: string; value: number }[] => {
        const point = record(item);
        return typeof point?.Date === 'string' && /^\d{8}$/.test(point.Date) && typeof point.HotValue === 'number' && Number.isFinite(point.HotValue)
          ? [{ date: point.Date, value: point.HotValue }] : [];
      }),
      companies: Array.isArray(row.production_companies)
        ? row.production_companies.flatMap(item => typeof record(item)?.user_name === 'string' ? [record(item)!.user_name as string] : []) : [],
      description: typeof row.video_desc === 'string' ? row.video_desc : null,
    };
  });
}
