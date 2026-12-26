/** Native workspace navigation and credential-safe history. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import { IconWorkspaceTreeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { ConnectorHistoryRow } from './ConnectorHistoryRow.tsx'
import { WorkspaceTab } from './WorkspaceTab.tsx'

/**
 * Install the workspace tab and a non-interactive summary of saved connector calls.
 * @param ctx - Client registries for tool views, workspaces and the right sidebar.
 */
export function installNative(ctx: Context): void {
  const locale = 'museData'
  // A generic fallback would show raw arguments for historical credential saves.
  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
    name: 'tool.call.toolview', key: 'muse_connector_token', locale,
  }, ConnectorHistoryRow))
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
      guide: [{ id: 'workspace', order: 15, title: workspaceTitle, description: () => t('workspaceTabDescription'), icon: IconWorkspaceTreeOutlineRegular }],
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
}
