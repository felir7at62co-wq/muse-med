/** Wire types of the Douyin keyword search and mix listing served by `/api/douyin/*`. */

/** A Hongguo work in this station's catalog whose title matches a Douyin result. */
export interface HongguoMatch {
  workId: string;
  title: string;
  episodeCount: number | null;
  serialStatus: string | null;
}

/** The Douyin series (合集) a post belongs to, as the post states it. */
export interface DouyinMix {
  id: string;
  name: string;
  /** This post's place in the series, when Douyin states it. */
  episode: number | null;
  /** Episodes published so far, when Douyin states it. */
  episodes: number | null;
}

/** One public Douyin post from a search or a series. Missing counts are null, never zero. */
export interface DouyinPost {
  id: string;
  title: string;
  description: string;
  url: string;
  coverUrl: string | null;
  durationMs: number | null;
  createdAt: string | null;
  author: { name: string; secUid: string | null; handle: string | null };
  stats: { likes: number | null; comments: number | null; shares: number | null; saves: number | null };
  mix: DouyinMix | null;
  hongguo: HongguoMatch | null;
}

/** One public Douyin account from an account search. */
export interface DouyinAccount {
  secUid: string;
  name: string;
  handle: string | null;
  signature: string | null;
  avatarUrl: string | null;
  followers: number | null;
  posts: number | null;
  url: string;
}

/** One page; pass `cursor` back unchanged for the next page, which exists only when `hasMore`. */
export interface DouyinPage<T> {
  items: T[];
  cursor: string | null;
  hasMore: boolean;
  /** Whether this page came from the station's 24-hour cache instead of a new Douyin search. */
  cached: boolean;
  /** When the station read this page from Douyin, ISO time; a cached page keeps the time of the first read. */
  observedAt: string;
}

/** Whether this deployment can search Douyin. */
export interface DouyinSearchStatus {
  enabled: boolean;
}

/**
 * The administrator's saved limits, each for one Douyin account, so every added account adds as much again; kept across
 * restarts. The verification pause is kept with each managed account.
 */
export interface DouyinSearchSettings {
  /** Searches one account may start in any rolling hour. */
  perHour: number;
  /** Searches one account may start in any rolling 24 hours. */
  perDay: number;
  /** Topic (话题) play-count reads one account may make in any rolling 24 hours, counted apart from searches. */
  topicPerDay: number;
  /** An administrator turned every search and topic read off until they turn it on again. */
  stopped: boolean;
}

/** One account's reads in the rolling windows; `rotation` is DTK's own pool while no account is registered. */
export interface DouyinAccountUsage {
  account: string;
  lastHour: number;
  lastDay: number;
  topicLastDay: number;
}

/** What the administrator page shows. */
export interface DouyinSearchState extends DouyinSearchSettings {
  /** Searches started by every account in the last rolling hour and day; cached pages are not counted. */
  lastHour: number;
  lastDay: number;
  /** Topic reads by every account in the last rolling day. */
  topicLastDay: number;
  /** The same counts per account that read anything in the last day. */
  accounts: DouyinAccountUsage[];
}

/** `GET /api/admin/douyin-search`: the limits and usage, or `configured: false` while the station has no Douyin search service. */
export type DouyinSearchAdminView = (DouyinSearchState & { configured: true }) | { configured: false };
