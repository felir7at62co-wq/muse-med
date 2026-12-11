/**
 * `museHongguoTitles`: Hongguo dramas the team data station recorded, looked up by name for the Hongguo download tools.
 * The lookup reads the station with the person's Muse login and never requests the Hongguo site.
 */
import type { Context } from '@deepseek-ai/cordis'
import { museDataFailure, type MuseDataFailure, type MuseDataStationClient } from './data-station.ts'

/** One Hongguo drama the station recorded. */
export interface MuseHongguoTitle {
  /** Hongguo series ID as a decimal string. */
  readonly seriesId: string
  readonly title: string
  /** Episode count the station last recorded; absent when it recorded none. */
  readonly episodes?: number
  /** When the station last observed the drama. */
  readonly observedAt: string
}

/** One page of station matches, or the station's fixed failure. */
export type MuseHongguoTitleLookup =
  | { readonly state: 'ok'; readonly found: readonly MuseHongguoTitle[]; readonly total: number }
  | { readonly state: 'failed'; readonly reason: MuseDataFailure }

/** The service the Hongguo download plugin reads at call time; it checks the value at runtime. */
export interface MuseHongguoTitles {
  /**
   * Find recorded Hongguo dramas whose title, author, ID, description or tags match the words.
   * @param words - Drama name or other words, already trimmed and non-empty.
   * @returns The first page of matches, newest observation first, with how many match in all; or the failure.
   */
  find(words: string): Promise<MuseHongguoTitleLookup>
}

const SERIES_ID = /^[0-9]{1,64}$/u

/**
 * Provide `museHongguoTitles` for as long as `ctx` lives.
 * @param ctx - Host context of the account plugin.
 * @param station - Account-token station transport owned by the account plugin.
 * @param pageSize - Matches read per lookup, the same page size as `data_station_search`.
 */
export function provideMuseHongguoTitles(ctx: Context, station: Pick<MuseDataStationClient, 'works'>, pageSize: number): void {
  const titles: MuseHongguoTitles = {
    async find(words) {
      try {
        const page = await station.works({ platform: 'hongguo', q: words, page: 1, limit: pageSize })
        return { state: 'ok', total: page.total, found: page.items.filter(work => SERIES_ID.test(work.sourceId)).map(work => ({
          seriesId: work.sourceId, title: work.title ?? work.sourceId, observedAt: work.observedAt,
          ...(work.episodeCount === null ? {} : { episodes: work.episodeCount }),
        })) }
      } catch (error) { return { state: 'failed', reason: museDataFailure(error).code } }
    },
  }
  ctx.effect(() => ctx.provide('museHongguoTitles', titles), 'muse-account: Hongguo title lookup')
}
