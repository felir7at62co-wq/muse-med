/** Retained Main Session navigation and owner-only Remote registrations. */
import { RemoteError, remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import { fileAddressFor } from '@deepseek-ai/dsh-util-workspace-path'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { TaskToast, type TaskNotice, type TaskToastInjected } from './TaskToast.tsx'
import type { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type { CoordinationTask, CoordinationTaskId } from '@deepseek-ai/dsh-session-coordinator/types'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ResourceProvider } from '@deepseek-ai/dsh-client-resources/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import remote from '@deepseek-ai/dsh-session-coordinator/remote'
import { MainEntry } from './MainEntry.tsx'
import { ReportCardNode, type ReportCardActions } from './ReportCard.tsx'
import { reportDefinition } from './report-definition.ts'
import { openRetainedMain } from './open-main.ts'
import { followInitialMain } from './initial-main.ts'
import { NS, de, en, es, fr, ja, pt, ru, zh } from './locales.ts'

/** Actions for consumers of the task overlay types. Stop targets one execution revision. */
export interface TaskActions {
  readonly openSession: (id: SessionId) => void
  readonly stop: (owner: SessionId, taskId: CoordinationTaskId, revision: number) => Promise<void>
  readonly openFile: (path: string) => Promise<void>
}

/** Public overlay props for independent renderers. This plugin leaves the overlay empty. */
export type TaskCardsProps = PropsRuntime<'conversation.content.overlay'> & PropsLocale<typeof NS> & TaskActions

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface ResourceProtocolMap {
    /** Owner-only task records streamed by the coordinator service. */
    'muse-tasks': CoordinationTask[]
  }
}

/** Browser prerequisites before mounting the generated coordinator Remote. */
export const inject = ['slots', 'locale', 'remote', 'resources', 'uiWorkspace', 'remoteAccess', 'conversation', 'uiConversation', 'sidebarRight']

/**
 * Mount retained Main Session navigation and transient action feedback.
 * @param ctx - Browser feature context.
 * @returns disposer for Remote bindings and all child registrations.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const disposeRemote = await ctx.remote.$mount(remote)
  const fiber = ctx.inject(['remote.sessionCoordinator', 'remote.session'], (scope) => {
    scope.effect(() => scope.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'coordination: dictionaries')
    const lifetime = new AbortController()
    scope.effect(() => () => { lifetime.abort() })
    let mainId: SessionId | null = null
    let mainIdKnown = false
    let identityEpoch = 0
    let unhide: (() => void) | undefined
    scope.effect(() => () => { unhide?.(); unhide = undefined })
    const rememberMain = (id: SessionId): void => {
      if (mainId === id) return
      unhide?.()
      mainId = id
      unhide = scope.uiWorkspace.hideSession(id)
    }
    const provider: ResourceProvider<'muse-tasks'> = {
      protocol: 'muse-tasks',
      async *open(address, { signal }) {
        try {
          const id = SessionId(decodeURIComponent(new URL(address).pathname.slice(1)))
          for await (const value of scope.remote.sessionCoordinator.watch(id, signal)) yield { ok: true, value }
        } catch (error) {
          if (!signal.aborted) yield { ok: false, error: remoteErrorOf(error) ?? new RemoteError('gateway/internal', 'Task status is unavailable', {}) }
        }
      },
    }
    scope.effect(() => scope.resources.register(provider), 'coordination: task resources')
    scope.effect(() => scope.uiConversation.events.register(reportDefinition), 'coordination: inline report definition')
    scope.slots.inject('conversation.chat.node', () => scope.slots.register({
      name: 'conversation.chat.node', key: 'muse-coordination-report', locale: NS,
      inject: (): ReportCardActions => ({
        openExecution: (id) => { scope.uiWorkspace.openSession(id) },
        openDelivery: (id, cwd, path) => { scope.sidebarRight.openResource(fileAddressFor(id, cwd, path)) },
      }),
    }, ReportCardNode))
    const notice = createSnapshotStore<TaskNotice | null>(null)
    let noticeSeq = 0
    const showMainFailure = (): void => { notice.set({ seq: ++noticeSeq, key: 'failedMain' }) }
    scope.remoteAccess.whenAccess('sessionCoordinator/openMain', () => followInitialMain(
      lifetime.signal,
      follow => scope.on('connection/reset', follow),
      signal => scope.uiWorkspace.openInitialSession(async (navigation) => {
        const result = await scope.remote.sessionCoordinator.openMain()
        if (navigation.aborted) return undefined
        if (!result.ok) { showMainFailure(); return undefined }
        identityEpoch++
        rememberMain(result.value)
        mainIdKnown = true
        return result.value
      }, signal),
      (error) => { console.warn('Initial Main Session unavailable:', error); showMainFailure() },
    ))
    const followSignedIn = async (): Promise<void> => {
      const current = mainId
      if (!current || !scope.get('sessions')?.list.getSnapshot().byId[current]?.retainedBy.mainView) return
      const epoch = ++identityEpoch
      const result = await scope.remote.sessionCoordinator.openMain()
      if (lifetime.signal.aborted || epoch !== identityEpoch || !scope.get('sessions')?.list.getSnapshot().byId[current]?.retainedBy.mainView) return
      if (!result.ok) { showMainFailure(); return }
      rememberMain(result.value)
      mainIdKnown = true
      if (current !== result.value) scope.uiWorkspace.openSession(result.value)
    }
    scope.effect(() => scope.remote.$on('muse-account/session-changed', () => { void followSignedIn() }), 'coordination: follow the signed-in Router')
    scope.remoteAccess.whenAccess('sessionCoordinator/watchMain', () => {
      let reader: AbortController | undefined
      const removeFilter = scope.uiWorkspace.registerBlankSessionFilter(id => mainIdKnown && id !== mainId)
      const follow = (): void => {
        reader?.abort()
        reader = new AbortController()
        const signal = AbortSignal.any([reader.signal, lifetime.signal])
        const startingEpoch = identityEpoch
        mainIdKnown = false
        void (async () => {
          try {
            for await (const id of scope.remote.sessionCoordinator.watchMain(signal)) {
              if (signal.aborted) break
              if (id !== null) rememberMain(id)
              else if (startingEpoch === identityEpoch) { unhide?.(); unhide = undefined; mainId = null }
              mainIdKnown = true
            }
          } catch (error) {
            if (!signal.aborted) {
              console.warn('Main Session identity unavailable:', error)
              showMainFailure()
            }
          }
        })()
      }
      follow()
      const stopReset = scope.on('connection/reset', follow)
      return () => {
        stopReset(); reader?.abort(); removeFilter(); unhide?.(); unhide = undefined
        mainId = null; mainIdKnown = false
      }
    })
    scope.slots.inject('shell.overlay', () => scope.slots.register({
      name: 'shell.overlay', id: 'muse-coordination-toast', locale: NS,
      inject: (): TaskToastInjected => ({ hooks: { taskNotice: notice }, dismiss: () => { notice.set(null) } }),
    }, TaskToast))
    scope.slots.inject('sidebar.workspaces.entry', () => scope.slots.register({
      name: 'sidebar.workspaces.entry', id: 'muse-main-session', locale: NS,
      inject: () => ({ openMain: (): Promise<void> => openRetainedMain(
        lifetime.signal,
        () => scope.remote.sessionCoordinator.openMain(),
        (id) => {
          identityEpoch++
          rememberMain(id)
          mainIdKnown = true
          scope.uiWorkspace.openSession(id)
        },
        showMainFailure,
      ) }),
    }, MainEntry))
  })
  try { await fiber.await() } catch (error) { await fiber.dispose(); await disposeRemote(); throw error }
  return async () => { await fiber.dispose(); await disposeRemote() }
}
