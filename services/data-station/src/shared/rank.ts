/** Wire types of the unified 数据榜 filter: 大类, platform, list and dates, shared by the station page, the console and desktop Muse. */
import type { Platform, Work } from './types.ts';

/** 大类 ids: 漫剧 (3D 漫剧), AI 剧 (AI 真人短剧) and 真人剧. */
export const RANK_CATEGORIES = ['manju', 'ai', 'real'] as const;
export type RankCategory = typeof RANK_CATEGORIES[number];

/** Platforms whose rows are Hongguo dramas, so a 大类 can filter them; other platforms answer a 大类 with 400. */
export const CATEGORY_PLATFORMS: readonly Platform[] = ['hongguo', 'douyin'];

/** List id of a platform's 全部收录. */
export const COLLECTED_LIST = 'all';
/** List id of the 抖音日增榜, ranked by daily Douyin topic gains. */
export const DOUYIN_GAIN_LIST = 'douyin-gain';
/** Rows per 全部收录 page in the station page; the embedded first screen holds the first page. */
export const COLLECTED_PAGE_SIZE = 10;

/**
 * How a list is read:
 * - `collected`: `/api/works` (全部收录 of a catalog platform);
 * - `douyin-collected`: `/api/douyin-collection` (抖音全部收录);
 * - `board`: `/api/boards/period` with the list id as the board name;
 * - `douyin-gain`: `/api/douyin-topic/board`.
 */
export type RankListKind = 'collected' | 'douyin-collected' | 'board' | 'douyin-gain';

/** One list a platform offers. */
export interface RankList {
  /** `all`, `douyin-gain`, or the stored board name. */
  id: string;
  label: string;
  kind: RankListKind;
  /** The one 大类 this board holds (Hongguo's format hot boards); with a 大类 chosen, clients offer only lists whose category is null or that 大类. */
  category: RankCategory | null;
}

/** One platform of the filter bar. */
export interface RankPlatform {
  id: Platform;
  label: string;
  /** Whether a 大类 can filter this platform; false greys the 大类 chips. */
  categories: boolean;
  lists: RankList[];
  defaultList: string;
}

/** Everything the three filter bars draw: 大类, platforms in order, each platform's lists, the defaults and the longest date range. */
export interface RankOptions {
  categories: { id: RankCategory; label: string; hint: string | null }[];
  platforms: RankPlatform[];
  defaults: { platform: Platform; list: string };
  /** Longest inclusive `from`–`to` range a board accepts, in days. */
  maxRangeDays: number;
}

/** One drama of the 抖音日增榜. */
export interface DouyinGainItem {
  /** Position by summed gain; equal sums share a position. */
  position: number;
  /** The Hongguo drama the topic belongs to, as currently recorded. */
  work: Work;
  topic: { hashtagId: string; name: string | null };
  /** Sum of the daily gains in the chosen days. */
  gain: number;
  /** Chosen days whose gain is known. */
  gainDays: number;
  /** Last reading in the range, and its day. */
  views: number | null;
  viewsDay: string;
  /** Each of the last `risingDays` days gained more than nothing. */
  rising: boolean;
  /** Single day only: previous position minus this one, positive moved up; null when the drama was not on the previous day's board. */
  rankChange: number | null;
}

/**
 * The 抖音日增榜 over a day or a date range. A day's gain is that day's reading minus the reading of the day before, of
 * the same topic; a day missing either reading has no gain and nothing stands in for it.
 */
export interface DouyinGainBoard {
  from: string;
  to: string;
  /** Days in the range with readings, oldest first. */
  days: string[];
  /** Single day only: the previous day when it has a comparable ranking; `rankChange` compares against it. */
  previous: string | null;
  category: RankCategory | null;
  items: DouyinGainItem[];
}

/** One drama of the 抖音全部收录: a Hongguo drama seen on Douyin, or a Douyin series (合集) no Hongguo drama matches. */
export interface DouyinDrama {
  /** `hongguo:<id>` for a matched Hongguo drama, `douyin-mix:<mixId>` for an unmatched series. */
  id: string;
  title: string;
  category: RankCategory | null;
  /** The first time either source saw it, ISO time. */
  firstCollectedAt: string;
  /** The last Beijing day either source saw it. */
  lastSeenDate: string;
  sources: ('topic' | 'search')[];
  work: Work | null;
  topic: { hashtagId: string; name: string | null; views: number | null; day: string; gain: number | null; rising: boolean } | null;
  mixes: DouyinSeenMix[];
  /** The last day a member's search showed it. */
  search: { day: string; posts: number; likes: number | null } | null;
}

/** A Douyin series as a search showed it. */
export interface DouyinSeenMix { id: string; name: string; episodes: number | null; author: string | null; }

/** One page of the 抖音全部收录. */
export interface DouyinCollectionPage {
  items: DouyinDrama[];
  total: number;
  page: number;
  limit: number;
  /**
   * The newest Beijing day any topic was read, or null before the first reading. Topics are read by turns, so a row's
   * `topic.day` can be older; comparing the two shows how old a row's play count is.
   */
  latestReadingDay: string | null;
}

/** One Beijing day of a collected drama; a source with nothing that day leaves its fields null. */
export interface DouyinDramaDay {
  day: string;
  /** Topic play count read that day, and the gain over the day before. */
  views: number | null;
  gain: number | null;
  /** Distinct posts a search showed that day, their summed likes, and the most episodes a series stated. */
  posts: number | null;
  likes: number | null;
  episodes: number | null;
}
