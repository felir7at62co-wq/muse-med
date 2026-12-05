/**
 * Mount the Muse data tab in the Bot drawer, the rank card of `data_station_rank` results, the connector fill-in card of
 * `muse_connector_token` results and the workspace tab in the right sidebar.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { IconFolderOpenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type {} from '@deepseek-ai/dsh-muse-account/remote'
import type { MuseDataPlatform, MuseDataStockRequest, MuseRankFilter } from '@deepseek-ai/dsh-muse-account/types'
import { DrawerData } from './DrawerData.tsx'
import { BotRankCard, ToolRankCard } from './rank-card-slots.tsx'
import { BotConnectorCard, ToolConnectorCard, type ConnectorCardInjected } from './ConnectorCard.tsx'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { WorkspaceTab } from './WorkspaceTab.tsx'

/**
 * One read for a resource frame. A read the resource registry stopped (its view went
 * away) ends without a frame; only a live read's failure surfaces.
 * @param signal - The registry's signal for this read.
 * @param read - The Remote call.
 * @returns The read's single frame, or none once stopped.
 */
async function* once<T>(signal: AbortSignal, read: () => Promise<T>): AsyncGenerator<T> {
  try {
    yield await read()
  } catch (error) {
    if (!signal.aborted) throw error
  }
}

/**
 * The value of a settled Remote call.
 * @param result - The call.
 * @returns Its value; a failed call throws its error.
 */
async function settled<T>(result: Promise<{ ok: true; value: T } | { ok: false; error: unknown }>): Promise<T> {
  const outcome = await result
  if (!outcome.ok) throw outcome.error
  return outcome.value
}

/**
 * One query parameter of a resource address.
 * @param address - The resource address.
 * @param name - Parameter name.
 * @returns Its value, or '' when absent.
 */
function param(address: string, name: string): string {
  return new URL(address).searchParams.get(name) ?? ''
}

/** The tool whose results draw the rank card. */
const RANK_TOOL = 'data_station_rank'
/** The tool whose results draw the connector fill-in card. */
const CONNECTOR_TOOL = 'muse_connector_token'

/**
 * Mount the workspace tab and, once the account Host serves the data station, the data tab, the rank card and the connector
 * fill-in card.
 * @param ctx - Client shell and authenticated remote namespaces.
 */
export function installNative(ctx: Context): void {
  const epoch = createSnapshotStore(0)
  const locale = 'museData'
  ctx.inject(['workspaces', 'uiWorkspace'], (scope) => {
    const id = '@deepseek-ai/dsh-client-ui-muse-data/workspace'
    const t = ctx.locale.bind(locale)
    const workspaceTitle = () => t('workspaceTab')
    const pickerSlot = 'workspace.environment.directoryFlow'
    const directoryFlow = {
      getSnapshot: () => scope.slots.entries(pickerSlot).length > 0,
      subscribe: (listener: () => void) => scope.slots.subscribe(pickerSlot, listener),
    }
    scope.effect(() => ctx.sidebarRightTabs.register({
      id, kind: 'muse-workspace', priority: 'builtin', title: workspaceTitle,
      guide: [{ id: 'workspace', order: 15, title: workspaceTitle, description: () => t('workspaceTabDescription'), icon: IconFolderOpenOutlineRegular }],
    }), 'muse-data: workspace tab')
    scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
      name: 'sidebar.right.pane.tab', key: id, locale,
      inject: () => ({
        hooks: { workspaceList: scope.workspaces.list, directoryFlow },
        addWorkspace: async (path: string) => {
          const workspace = await scope.workspaces.create({ path })
          await scope.uiWorkspace.openWorkspace(workspace.workspaceId)
        },
      }),
      children: { 'workspace.environment.directoryFlow': { kind: 'single', scope: 'root' } },
    }, WorkspaceTab))
  })
  // The data tab reads the data station as the signed-in member through the account Host.
  // `remote` is named too: the callback reads the namespace through `host.remote`, and the Client's Remote service
  // is not readable in a scope that did not name it (the tab then never registers, with no error on the console).
  ctx.inject(['remote', 'remote.museAccount', 'resources'], (host) => {
    const api = host.remote.museAccount
    const reset = () => { epoch.set(epoch.getSnapshot() + 1) }
    host.effect(() => host.remote.$on('muse-account/session-changed', reset), 'data: signed-in station')
    const platformOf = (address: string): MuseDataPlatform => {
      const platform = param(address, 'platform')
      if (platform === 'hongguo' || platform === 'lvpaopao' || platform === 'douyin' || platform === 'fanqie' || platform === 'qimao') return platform
      throw new Error('Unknown data platform')
    }
    const filterOf = (address: string): MuseDataStockRequest['filter'] => {
      const filter = param(address, 'filter')
      return filter === 'script' || filter === 'active' || filter === 'queued' || filter === 'failed' || filter === 'rejected' ? filter : 'all'
    }
    host.effect(() => host.resources.register<'muse-data-boards'>({ protocol: 'muse-data-boards',
      open: (address, { signal }) => once(signal, () => api.dataBoards(platformOf(address))) }))
    host.effect(() => host.resources.register<'muse-data-period'>({ protocol: 'muse-data-period',
      open: (address, { signal }) => once(signal, () => {
        const period = param(address, 'period')
        return api.dataPeriod({ platform: platformOf(address), board: param(address, 'board'), period: period === 'day' || period === 'month' ? period : 'week' })
      }) }))
    host.effect(() => host.resources.register<'muse-data-stock'>({ protocol: 'muse-data-stock',
      open: (address, { signal }) => once(signal, () => api.dataStock({
        filter: filterOf(address), q: param(address, 'q'), page: Math.max(1, Number(param(address, 'page')) || 1), limit: Math.min(100, Math.max(1, Number(param(address, 'limit')) || 50)),
      })) }))
    host.effect(() => host.resources.register<'muse-data-collector'>({ protocol: 'muse-data-collector',
      open: (_address, { signal }) => once(signal, () => api.dataCollector()) }))
    // The whole collection (全收录) of one platform, or a search of it.
    host.effect(() => host.resources.register<'muse-data-works'>({ protocol: 'muse-data-works',
      open: (address, { signal }) => once(signal, () => api.dataWorks({
        platform: platformOf(address), q: param(address, 'q'), page: Math.max(1, Number(param(address, 'page')) || 1), limit: Math.min(100, Math.max(1, Number(param(address, 'limit')) || 20)),
      })) }))
    const rankOf = (address: string): MuseRankFilter => {
      const category = param(address, 'category')
      return {
        platform: platformOf(address), list: param(address, 'list'), category: category === 'manju' || category === 'ai' || category === 'real' ? category : null,
        from: param(address, 'from') || null, to: param(address, 'to') || null, q: param(address, 'q'),
        page: Math.max(1, Number(param(address, 'page')) || 1), limit: Math.min(50, Math.max(1, Number(param(address, 'limit')) || 20)),
      }
    }
    // The rank lists (数据榜) the rank card reads: the station's filter choices, and one list for a filter.
    host.effect(() => host.resources.register<'muse-data-rank-options'>({ protocol: 'muse-data-rank-options',
      open: (_address, { signal }) => once(signal, () => api.dataRankOptions()) }))
    host.effect(() => host.resources.register<'muse-data-rank'>({ protocol: 'muse-data-rank',
      open: (address, { signal }) => once(signal, () => api.dataRank(rankOf(address))) }))
    const rush = async (workId: string): Promise<void> => { await settled(api.dataRush(workId)) }
    host.slots.inject('bot.drawer.data', () => host.slots.register({
      name: 'bot.drawer.data', locale, inject: () => ({ hooks: { accountEpoch: epoch }, rush }),
    }, DrawerData))
    const card = () => ({ hooks: { accountEpoch: epoch } })
    host.slots.inject('bot.tool.card', () => host.slots.register({ name: 'bot.tool.card', key: RANK_TOOL, locale, inject: card }, BotRankCard))
    host.slots.inject('tool.call.toolview', () => host.slots.register({ name: 'tool.call.toolview', key: RANK_TOOL, locale, inject: card }, ToolRankCard))
    // The connector fill-in card sends the typed token to the account Host for the Session that shows the card.
    const connectorCard = (sessionId: SessionId): ConnectorCardInjected => ({
      save: async (callId, token, user) => {
        const result = await api.connectorCardSave(sessionId, callId, token, user)
        return result.ok ? result.value : undefined
      },
    })
    host.slots.inject('bot.tool.card', () => host.slots.register({ name: 'bot.tool.card', key: CONNECTOR_TOOL, locale, inject: connectorCard }, BotConnectorCard))
    host.slots.inject('tool.call.toolview', () => host.slots.register({ name: 'tool.call.toolview', key: CONNECTOR_TOOL, locale, inject: connectorCard }, ToolConnectorCard))
  })
}
