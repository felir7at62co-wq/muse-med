/** Register the account Settings page over the generated Remote namespace. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-resources/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-muse-account/remote'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { FeedbackDelivery } from '@deepseek-ai/dsh-client-ui-message-feedback/client'
import { RemoteError, type RemoteResult, type TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import { MuseAccountSection, type MuseAccountInjected, type MuseAccountOutcome } from './MuseAccountSection.tsx'
import { MuseAccountLauncher } from './MuseAccountLauncher.tsx'
import { MuseAccountOnboarding } from './MuseAccountOnboarding.tsx'
import { FeaturePageCard } from './FeaturePageCard.tsx'
import { featurePageDefinition } from './feature-page-request.ts'
import { localFeatures, type LocalFeature } from './feature-local-navigation.ts'
import { dataBoardChoice } from './data-board-resource.ts'
import { en, zh, ja, es, fr, de, ru, pt, type MuseAccountLocaleKey } from './locales.ts'
import { FeedbackConfig, FEEDBACK_CONFIG_GLOBAL } from '../feedback-config.ts'

export type { MuseAccountInjected, MuseAccountOutcome, MuseAccountSectionProps } from './MuseAccountSection.tsx'
export type { MuseAccountLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** MUSE account Settings copy. */
    'settings.museAccount': MuseAccountLocaleKey
  }
  interface ResourceProtocolMap {
    /** Whether the current Muse account is verified as an administrator. */
    'muse-feature-admin': boolean
  }
}

/** Dictionary namespace owned by this page. */
export const NS = 'settings.museAccount'

/** Browser services required before this page mounts its own Remote namespace. */
export const inject = ['slots', 'locale', 'remote']

/**
 * Keep Remote failure messages out of the page because they can contain upstream data.
 * @param result - Host Remote result.
 * @returns a value or its bounded error code.
 */
function outcomeOf<T>(result: RemoteResult<T>): MuseAccountOutcome<T> {
  return result.ok ? { ok: true, value: result.value } : { ok: false, code: result.error.code }
}

/** Register the page after its Remote namespace exists. */
function registerSection(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'muse-account: dictionaries')
  const t = ctx.locale.bind(NS)
  const accountRevision = createSnapshotStore(0)
  const accountChanged = <T>(result: RemoteResult<T>): MuseAccountOutcome<T> => {
    if (result.ok) accountRevision.set(accountRevision.getSnapshot() + 1)
    return outcomeOf(result)
  }
  const account: MuseAccountInjected = {
    status: async request => outcomeOf(await ctx.remote.museAccount.status(request)),
    details: async request => outcomeOf(await ctx.remote.museAccount.details(request)),
    login: async request => accountChanged(await ctx.remote.museAccount.login(request)),
    logout: async () => accountChanged(await ctx.remote.museAccount.logout()),
    startBrowserLogin: async () => outcomeOf(await ctx.remote.museAccount.startBrowserLogin()),
    checkBrowserLogin: async (id) => {
      const result = await ctx.remote.museAccount.checkBrowserLogin(id)
      return result.ok && result.value.state === 'signed-in' ? accountChanged(result) : outcomeOf(result)
    },
    cancelBrowserLogin: async id => accountChanged(await ctx.remote.museAccount.cancelBrowserLogin(id)),
  }
  const injected = (): MuseAccountInjected => account
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'muse-account',
    order: 12,
    label: () => t('nav'),
    locale: NS,
    inject: injected,
  }, MuseAccountSection))
  const page = globalThis as Partial<Record<typeof FEEDBACK_CONFIG_GLOBAL, Partial<FeedbackConfig>>>
  const config = page[FEEDBACK_CONFIG_GLOBAL]
  const pages = config === undefined ? undefined : FeedbackConfig(config)
  if (pages !== undefined) {
    ctx.inject(['slots', 'layout', 'uiConversation', 'resources', 'remote.museAccount'], (child) => {
      child.effect(() => child.resources.register<'muse-data-board'>({
        protocol: 'muse-data-board',
        async *open(address, { signal }) {
          const board = dataBoardChoice(new URL(address).pathname.split('/')[1])
          if (board === undefined) return
          try { yield await child.remote.museAccount.dataBoardRanking({ board }, signal) }
          catch (_error) {
            if (!signal.aborted) yield { ok: false, error: new RemoteError('muse-data-board/unavailable', 'Muse Data Board preview unavailable', {}) }
          }
        },
      }), 'muse-account: Data Board preview resource')
      child.effect(() => child.resources.register<'muse-feature-admin'>({
        protocol: 'muse-feature-admin',
        async *open(_address, { signal }) {
          try {
            const result = await child.remote.museAccount.status({ verify: true })
            if (!signal.aborted) yield { ok: true, value: result.ok && result.value.state === 'signed-in'
              && result.value.verified && result.value.admin === true }
          } catch (_error) {
            if (!signal.aborted) yield { ok: true, value: false }
          }
        },
      }), 'muse-account: Console administrator access')
      const destinations = createSnapshotStore<readonly LocalFeature[]>(localFeatures(child))
      const readDestinations = () => destinations.getSnapshot()
      let refreshQueued = false
      let disposed = false
      let disposeDefinition = child.uiConversation.events.register(featurePageDefinition(pages, readDestinations))
      const refresh = (): void => {
        if (disposed || refreshQueued) return
        refreshQueued = true
        queueMicrotask(() => {
          refreshQueued = false
          if (disposed) return
          const previous = destinations.getSnapshot()
          const next = localFeatures(child)
          if (previous.length === next.length && next.every((feature, index) => {
            const old = previous[index]
            return feature.id === old?.id && feature.label === old.label && feature.topic === old.topic
          })) return
          destinations.set(next)
          disposeDefinition()
          disposeDefinition = child.uiConversation.events.register(featurePageDefinition(pages, readDestinations))
        })
      }
      child.inject(['settingsNavigation'], () => { refresh(); return refresh })
      child.inject(['sidebarRightTabs'], (scope) => {
        refresh()
        scope.effect(() => {
          const unsubscribe = scope.sidebarRightTabs.subscribe(refresh)
          return () => { unsubscribe(); refresh() }
        }, 'muse-account: Workspace navigation')
      })
      child.effect(() => {
        const keys = ['main', 'sidebar.panellist', 'settings.section'] as const
        const subscriptions = keys.map(key => child.slots.subscribe(key, refresh))
        subscriptions.push(child.layout.featureEntries.subscribe(refresh), child.locale.subscribe(refresh))
        return () => {
          disposed = true
          disposeDefinition()
          for (const unsubscribe of subscriptions) unsubscribe()
        }
      }, 'muse-account: Feature navigation catalog')
      child.slots.inject('conversation.chat.node', () => child.slots.register({
        name: 'conversation.chat.node', key: 'muse-feature-page', locale: NS,
        inject: () => ({ pages, hooks: { localFeatures: destinations, accountRevision } }),
      }, FeaturePageCard))
    })
  }
  if ((globalThis as typeof globalThis & { dshDesktop?: { productName?: string } }).dshDesktop?.productName === 'muse-med') {
    const feedbackDelivery: FeedbackDelivery = {
      submit: async (sessionId, target, entry, includeDiagnostics) => {
        const result = await ctx.remote.museAccount.feedback({ sessionId, target, ...entry, includeDiagnostics })
        return result.ok ? { ok: true, receiptId: result.value.id }
          : { ok: false, error: { code: result.error.code, message: 'MUSE feedback was not confirmed' } }
      },
    }
    ctx.provide('feedbackDelivery', feedbackDelivery)
    const { feedbackUrl } = pages ?? FeedbackConfig(config)
    ctx.slots.inject('settings.launcher', () => ctx.slots.register({
      name: 'settings.launcher', locale: NS,
      inject: () => ({ feedbackUrl }),
    }, MuseAccountLauncher))
    ctx.slots.inject('settings.onboarding', () => ctx.slots.register({
      name: 'settings.onboarding', id: 'muse-account', order: -50, locale: NS, inject: injected,
    }, MuseAccountOnboarding))
  }
}

/**
 * Mount the generated account Remote contribution and the Settings page.
 * @param ctx - Client context with the slot registry, locale, and Remote service.
 * @param contribution - generated account Remote descriptors.
 * @returns a disposer that removes both registrations.
 */
export async function mountMuseAccountSettings(
  ctx: ClientContext,
  contribution: TypertRemoteContribution,
): Promise<() => Promise<void>> {
  const disposeRemote = await ctx.remote.$mount(contribution)
  const section = ctx.inject(['slots', 'locale', 'remote.museAccount'], registerSection)
  try {
    await section
  } catch (error) {
    await section.dispose()
    await disposeRemote()
    throw error
  }
  return async () => {
    await section.dispose()
    await disposeRemote()
  }
}
