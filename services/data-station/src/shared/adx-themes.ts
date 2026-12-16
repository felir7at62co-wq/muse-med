/** ADX topic views use source tags and keep the ranking source independent. */
export interface AdxTopic {
  id: string;
  label: string;
  group: string;
  /** `source-tag` is an unclassified original ADX label, not a newly inferred topic. */
  kind: 'dictionary' | 'source-tag';
}

/** A configured selection direction supported by an original ADX tag on the same work. */
export interface AdxDirectionHit { direction: string; evidenceTag: string }
/** A direction clue and the number of different works that supplied it during the window. */
export interface AdxTopicDirectionHit extends AdxDirectionHit { distinctWorks: number }

/** One calendar day's trusted snapshot and tag coverage. Unknown counts are null. */
export interface AdxTopicCoverageDay {
  date: string;
  status: 'complete' | 'suspect' | 'missing';
  hasSuspect: boolean;
  observedAt: string | null;
  total: number | null;
  uniqueWorks: number | null;
  taggedWorks: number | null;
  untaggedWorks: number | null;
  unclassifiedTaggedWorks: number | null;
}

/** Values in one original displayed suffix; null means the source showed a bare number. */
export interface AdxTopicHeatUnit { unit: string | null; validSamples: number; value: string }

/** Same-day sum of recognized ADX displayed heat values, not cumulative heat. */
export interface AdxTopicHeat {
  metric: 'consumeNum';
  validSamples: number | null;
  /** Legacy normalized value only for one supported non-w suffix; otherwise null. */
  value: string | null;
  /** Exact decimal sums kept separate by the original suffix; the display may have been rounded. */
  unitTotals: AdxTopicHeatUnit[] | null;
  missingSamples: number | null;
  unsupportedSamples: number | null;
}

/** A topic's known matched works on a day; an unknown or absent match is not asserted as zero. */
export interface AdxTopicDay {
  date: string;
  matchedWorks: number | null;
  heat: AdxTopicHeat;
  leader: { sourceId: string; title: string; rank: number } | null;
}

/** A source-tag topic with distinct works across the requested window. */
export interface AdxTopicRow extends AdxTopic {
  distinctWorks: number;
  consecutiveWorks: number;
  directionHits: AdxTopicDirectionHit[] | null;
  series: AdxTopicDay[];
}

/** The ADX observation scope and freshness, shared by the summary and works page. */
export interface AdxTopicScope {
  configured: boolean;
  source: 'ADX';
  board: '短剧热力榜';
  windowDays: 7 | 30;
  startDate: string;
  endDate: string;
  latestBoardDate: string | null;
  latestObservedAt: string | null;
  generatedAt: string;
  /** False when the data station has no loaded selection-direction rules. */
  directionsAvailable: boolean;
}

/** Paged ADX topic counts and every calendar day's snapshot coverage. */
export interface AdxTopicsResponse extends AdxTopicScope {
  coverage: { expectedDays: number; completeDays: number; suspectDays: number; missingDays: number; days: AdxTopicCoverageDay[] };
  themes: AdxTopicRow[];
  page: number;
  limit: number;
  total: number;
}

/** A topic-bearing appearance, preserving the source rank and the tag that matched it. */
export interface AdxTopicAppearance { date: string; rank: number; observedAt: string; evidence: string }
/** A unique ADX work, with its latest topic-bearing original metadata. */
export interface AdxTopicWork {
  sourceId: string;
  title: string;
  rank: number;
  lastBoardDate: string;
  observedAt: string;
  tags: string[] | null;
  sourceMetrics: { consumeNum: string | null; totalConsumeNum: string | null };
  materialCount: number | null;
  evidence: string;
  directionHits: AdxDirectionHit[] | null;
  appearances: AdxTopicAppearance[];
}
/** Paged works for one ADX topic. */
export interface AdxTopicWorksResponse extends AdxTopicScope {
  topic: AdxTopic;
  page: number;
  limit: number;
  total: number;
  items: AdxTopicWork[];
}
