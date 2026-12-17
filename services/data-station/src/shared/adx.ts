/** One source-preserving daily ADX ranking returned to a station member. */
export interface AdxSnapshot {
  schema: 1; source: 'ADX'; board: '短剧热力榜'; sourceUrl: string; boardDate: string; observedAt: string;
  coverage: { total: number; pagesRead: number; partial: false };
  entries: { rank: number; sourceId: string; title: string; sourceMetrics: { consumeNum: string | null; totalConsumeNum: string | null };
    materialCount: number | null; tags: string[] | null }[];
}

/** The latest complete board for the requested Beijing date, or the newest complete board when no date is requested. */
export interface AdxBoardResponse {
  configured: boolean; latest: AdxSnapshot | null;
  /** Echoed even when that day has no complete board. */
  requestedDate?: string;
  /** Closest earlier date with a complete board. Older servers omit this field. */
  previousDate?: string | null;
  /** Latest collection across all dates, independent of the requested day. */
  lastAttempt: { status: string; reason: string | null; finishedAt: string; detail?: { total: number; previousTotal: number; confirmedBy?: string } | null } | null;
}
