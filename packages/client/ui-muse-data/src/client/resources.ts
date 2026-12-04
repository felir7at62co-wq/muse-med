/** Drawer slot, resource protocols and shared reading helpers of the Muse data tab and the rank card. */
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-resources/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  MuseDataBoards, MuseDataCollector, MuseDataPeriod, MuseDataStock, MuseDataWorks, MuseRankFilter, MuseRankOptions, MuseRankView,
} from '@deepseek-ai/dsh-muse-account/types'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    /**
     * The Bot team's details drawer: the data tab of the Bot or group whose conversation is `sessionId`.
     * `platform` is the open data platform, or null on the tab that lists them; `openPlatform`
     * opens one in a panel tab of its own, named `title`.
     */
    'bot.drawer.data': {
      kind: 'single'
      scope: 'root'
      owner: {
        sessionId: SessionId
        platform: string | null
        openPlatform(platform: { id: string; title: string }): void
        quote(text: string): void
        compose(text: string): void
      }
    }
  }
  interface ResourceProtocolMap {
    'muse-data-boards': MuseDataBoards
    'muse-data-period': MuseDataPeriod
    'muse-data-stock': MuseDataStock
    'muse-data-collector': MuseDataCollector
    'muse-data-works': MuseDataWorks
    'muse-data-rank-options': MuseRankOptions
    'muse-data-rank': MuseRankView
  }
}

type Props = PropsLocale<'museData'> & PropsRuntime<'main'>
/** Localized text of the data namespace. */
export type Text = Props['t']
/** The resource reader every data view receives. */
export type Read = Props['useResource']

/**
 * Address of a data resource for the current login.
 * @param kind - Resource protocol.
 * @param epoch - Account generation; a new login reads again.
 * @param revision - Manual refresh count.
 * @param params - Query parameters of the read.
 * @returns The resource address.
 */
export function address(kind: string, epoch: number, revision: number, params: Record<string, string> = {}): string {
  return 'dsh-resource://' + kind + '/current?' + new URLSearchParams({ epoch: String(epoch), revision: String(revision), ...params }).toString()
}

/**
 * Address of one rank read for the current login.
 * @param epoch - Account generation.
 * @param revision - Manual refresh count.
 * @param filter - The read.
 * @returns The resource address.
 */
export function rankAddress(epoch: number, revision: number, filter: MuseRankFilter): string {
  return address('muse-data-rank', epoch, revision, {
    platform: filter.platform, list: filter.list, category: filter.category ?? '', from: filter.from ?? '', to: filter.to ?? '', q: filter.q,
    page: String(filter.page), limit: String(filter.limit),
  })
}
