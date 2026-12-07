/** One source-preserving daily ADX ranking returned to a station member. */
export interface AdxSnapshot {
  schema: 1; source: 'ADX'; board: '短剧热力榜'; sourceUrl: string; boardDate: string; observedAt: string;
  coverage: { total: number; pagesRead: number; partial: false };
  entries: { rank: number; sourceId: string; title: string; sourceMetrics: { consumeNum: string | null; totalConsumeNum: string | null };
    materialCount: number | null; tags: string[] | null }[];
}

/** Last complete board and independent status of the latest attempt. */
export interface AdxBoardResponse {
  configured: boolean; latest: AdxSnapshot | null;
  lastAttempt: { status: string; reason: string | null; finishedAt: string; detail?: { total: number; previousTotal: number; confirmedBy?: string } | null } | null;
}
