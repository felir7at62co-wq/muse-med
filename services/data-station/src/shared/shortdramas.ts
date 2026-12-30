/** Types shared by the station's 短剧创作者中心 connector, its routes and the clients that read them. */

/** The four work rankings of the source, named by platform and kind. */
export const SHORTDRAMAS_BOARDS = ['hongguo_hot', 'hongguo_rating', 'hongguo_upcoming', 'douyin_hot'] as const;
/** One of {@link SHORTDRAMAS_BOARDS}. */
export type ShortdramasBoard = (typeof SHORTDRAMAS_BOARDS)[number];

/** Every failure carries one of these fixed codes and never the response, the URL or the Cookie. */
export const SHORTDRAMAS_REASONS = ['login-expired', 'access-denied', 'risk-control', 'rate-limited', 'network', 'site-changed',
  'incomplete', 'paused', 'budget-exhausted', 'not-configured'] as const;
/** One of {@link SHORTDRAMAS_REASONS}. */
export type ShortdramasReason = (typeof SHORTDRAMAS_REASONS)[number];

/** The source's name as returned with every ranking. */
export const SHORTDRAMAS_SOURCE = '短剧创作者中心';
/** The only host the station reads; ranking responses name it so a reader knows where the data came from. */
export const SHORTDRAMAS_ORIGIN = 'https://www.shortdramas.com';

/** A director, writer or actor of a work, as the source names them. */
export interface ShortdramasPerson { name: string; role: string | null }

/** One ranked work with the source's own metrics; text fields are the source's words, not the station's. */
export interface ShortdramasItem {
  /** The source's book id as a string (64-bit ids must not pass through a number), or null when the source gives none. */
  id: string | null; rank: number; title: string; genreType: number | null;
  metricType: string | null; metricValue: number; changeType: number | null; changeAmount: string | null;
  directors: ShortdramasPerson[]; writers: ShortdramasPerson[]; actors: ShortdramasPerson[];
  heatTrend: { date: string; value: number }[]; companies: string[]; description: string | null;
}

/** The latest attempt to read the source, successful or not. */
export interface ShortdramasLastRead {
  status: 'ok' | 'failed'; reason: ShortdramasReason | null; finishedAt: string; board: ShortdramasBoard; returned: number;
}

/** Requests used against today's allowance (a Beijing day). */
export interface ShortdramasBudget { usedToday: number; limit: number }

/** What an administrator sees: secret-free state of the stored login. */
export interface ShortdramasAdminStatus {
  manageable: boolean; saved: boolean; updatedAt: string | null; cookieExpiresAt: string | null; paused: boolean;
  lastRead: ShortdramasLastRead | null; budget: ShortdramasBudget;
}

/** What a station member sees. */
export interface ShortdramasMemberStatus {
  configured: boolean; paused: boolean; lastRead: ShortdramasLastRead | null; budget: ShortdramasBudget;
}

/** Result of one supervised read of the first ranking. */
export interface ShortdramasProbeResult {
  ok: boolean; reason: ShortdramasReason | null; finishedAt: string; returned: number; sample: { rank: number; title: string }[];
}

/** A ranked work with its rank in the board's previous stored day. */
export interface ShortdramasRankedItem extends ShortdramasItem {
  /**
   * The work's rank on `previousPeriod`, matched by book id, or by title when the source gives no id;
   * null without an earlier day, for a new arrival or when identity is ambiguous.
   */
  previousRank: number | null;
  /** True only when a possible match cannot be identified reliably. Never count it as new. */
  previousRankAmbiguous?: true;
}

/** A page of one ranking with how old the reading is. */
export interface ShortdramasRanking {
  source: typeof SHORTDRAMAS_SOURCE; sourceUrl: string; board: ShortdramasBoard;
  /** The Beijing day (`YYYY-MM-DD`) of this reading; a day keeps its last successful reading. */
  period: string;
  /** The latest earlier Beijing day with a stored reading, or null when this is the board's first. */
  previousPeriod: string | null;
  /** When the station read this ranking from the source. */
  observedAt: string;
  /** Equal to `observedAt`; saved-ranking reads always set `fromCache` to true. */
  cachedAt: string; fromCache: boolean;
  /** True when the freshness interval has elapsed or the current clock precedes the observation. */
  stale: boolean;
  returned: number; requested: 100; offset: number; items: ShortdramasRankedItem[];
}

/** The Beijing days with a stored reading of one board, newest first. */
export interface ShortdramasPeriods {
  board: ShortdramasBoard;
  periods: { period: string; observedAt: string; returned: number }[];
}

/**
 * One read of the source's 版权 IP library for an administrator checking which novel fields exist: the IP list page or one IP's detail.
 * `adaptation` is the source's `ip_adaptation_type` (3 is the 漫剧 library the plugin reads); `sortType` is the list's `sort_type`.
 */
export type ShortdramasIpProbeRequest =
  | { kind: 'list'; adaptation: string; sortType: string; page: number }
  | { kind: 'detail'; adaptation: string; ipId: string; bookId: string };

/** One path of a source response: its value types, how many times it held a non-empty value, masked samples and, for arrays, the shortest and longest length. */
export interface ShortdramasFieldFormat { path: string; types: string[]; seen: number; samples: string[]; lengths?: [number, number] }

/** What an IP library read returned: field formats only, nothing stored. `first` names the first listed IP so its detail can be read next. */
export interface ShortdramasIpProbeResult {
  ok: true; kind: ShortdramasIpProbeRequest['kind']; finishedAt: string;
  total: number | null; hasMore: boolean | null; rows: number | null; first: { ipId: string; bookId: string } | null;
  fields: ShortdramasFieldFormat[];
}
