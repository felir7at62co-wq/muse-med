/** Independently disposable Skill market panel, navigation and operation feedback. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { LayoutFeatureEntryId, MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { PropsLocale, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import type { SettingsSectionOwnerProps } from '@deepseek-ai/dsh-client-ui-settings/client'
import { Button, IconGlobeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type { MarketAccess } from './market-controller.ts'
import { useLayoutEffect, type ComponentProps, type ReactNode } from 'react'
import { MarketPage } from './MarketSection.tsx'
import { MarketCreatorPanel } from './MarketCreatorPanel.tsx'
import type { MarketActions, MarketInjected } from './market-actions.ts'
import type { BoundActions } from '@deepseek-ai/dsh-client-store'
import { createMarketFeedback, MarketFeedbackOverlay } from './market-feedback.tsx'
import { createMarketViewStore } from './market-view-store.ts'
import { marketZh, marketEn, marketJa, marketEs, marketFr, marketDe, marketRu, marketPt } from './market-locales.ts'

function MarketPanelIcon({ size }: PropsRuntime<'sidebar.panellist'>): ReactNode {
  return <IconGlobeOutlineRegular size={size} />
}

function MarketSettingsLink({ t, onOpen, close }: PropsLocale<'settings.museMarket'> & SettingsSectionOwnerProps
  & { readonly onOpen: () => void }): ReactNode {
  return <div><p>{t('mainAreaDescription')}</p><Button variant="outline" onClick={() => { onOpen(); close() }}>{t('openMarket')}</Button></div>
}

type MarketViewActions = BoundActions<ReturnType<typeof createMarketViewStore>>

/** Bind the shared store while the main slot displays the conversation. */
function MarketShellOverlay({ actions, bindNavigation, ...feedback }: ComponentProps<typeof MarketFeedbackOverlay>
  & PropsStore<ReturnType<typeof createMarketViewStore>>
  & { readonly bindNavigation: (actions: MarketViewActions) => () => void }): ReactNode {
  useLayoutEffect(() => bindNavigation(actions), [actions, bindNavigation])
  return <MarketFeedbackOverlay {...feedback} />
}

/**
 * Mount market panels, Settings access and conversation destinations.
 * @param ctx - Client plugin context.
 * @param operations - Local and cloud operations used by both market panels.
 * @param access - Current market access from the request controller.
 * @param isCurrentAccess - Checks whether a private request can still update the view.
 * @returns Removes the market registrations and their operation feedback.
 */
export async function registerMuseMarket(ctx: Context, operations: MarketActions, access: HostObservable<MarketAccess>,
  isCurrentAccess: (revision: number) => boolean): Promise<() => Promise<void>> {
  const section = ctx.inject(['slots', 'locale', 'layout'], (scope) => {
    scope.effect(() => scope.locale.register('settings.museMarket', { zh: marketZh, en: marketEn, ja: marketJa, es: marketEs, fr: marketFr, de: marketDe, ru: marketRu, pt: marketPt }))
    const t = scope.locale.bind('settings.museMarket'), panelId = 'muse-market' as MainPanelId
    const creatorId = 'muse-market-creator' as MainPanelId
    const feedback = createMarketFeedback()
    scope.effect(() => () => { feedback.dispose() })
    const store = createMarketViewStore()
    const onBackMarket = (): void => { scope.layout.selectPanel(panelId) }
    const openCreator = (actions: MarketViewActions, mode: Parameters<MarketViewActions['setCreatorMode']>[0]): void => {
      actions.setCreatorMode(mode)
      scope.layout.selectPanel(creatorId)
    }
    const openMarketTab = (actions: MarketViewActions, tab: Parameters<MarketViewActions['setMarketTab']>[0]): void => {
      actions.setMarketTab(tab)
      onBackMarket()
    }
    const inject = (actions: MarketViewActions): MarketInjected => ({
      operations, isCurrentAccess, hooks: { access }, reportOutcome: feedback.report, onBackMarket,
      onOpenCreator: (mode) => { openCreator(actions, mode) },
      onOpenPublications: () => { openMarketTab(actions, 'publish') },
    })
    let navigationActions: MarketViewActions | undefined
    const bindNavigation = (actions: MarketViewActions): (() => void) => {
      navigationActions = actions
      return () => { if (navigationActions === actions) navigationActions = undefined }
    }
    scope.slots.inject('shell.overlay', () => scope.slots.register({ name: 'shell.overlay', id: 'muse-market.feedback',
      store, locale: 'settings.museMarket',
      inject: () => ({ hooks: feedback.hooks, dismiss: feedback.dismiss, bindNavigation }) }, MarketShellOverlay))
    scope.slots.inject('main', () => scope.slots.register({ name: 'main', key: panelId, store, locale: 'settings.museMarket',
      inject }, MarketPage))
    scope.slots.inject('main', () => scope.slots.register({ name: 'main', key: creatorId, store, locale: 'settings.museMarket',
      inject }, MarketCreatorPanel))
    scope.slots.inject('sidebar.panellist', () => scope.slots.register({ name: 'sidebar.panellist', id: panelId,
      order: 20, locale: 'settings.museMarket', label: () => t('nav') }, MarketPanelIcon))
    scope.slots.inject('settings.section', () => scope.slots.register({ name: 'settings.section', id: panelId,
      order: 13, locale: 'settings.museMarket', label: () => t('nav'),
      inject: () => ({ onOpen: onBackMarket }) }, MarketSettingsLink))

    const entries = [
      {
        id: 'muse-market-package', key: 'prepare',
        aliases: [
          /(?:技能|Skill)(?:打包|封装|发布包)|\bskill package preparation\b/u,
          /^(?:(?:我想要?|我要|请帮我|帮我)\s*)?(?:制作|打包|封装)(?:一[个项])?(?:现有的?|本地)?\s*(?:技能|Skill)(?:发布包)?$/u,
          /^(?:I want to |help me )?package (?:a |an )?(?:local |existing )?skill$/u,
        ],
        open: (actions: MarketViewActions) => { openCreator(actions, 'skill') },
      },
      {
        id: 'muse-market-upload', key: 'creatorUploadZip',
        aliases: [
          /(?:技能|Skill)\s*ZIP\s*(?:上传|导入)|\bskill ZIP upload\b/u,
          /^(?:(?:我想要?|我要|请帮我|帮我)\s*)?(?:上传|导入)(?:现有的?)?(?:(?:技能|Skill)\s*)?ZIP(?:包|文件)?$/u,
          /^(?:I want to |help me )?(?:upload|import) (?:a |an )?(?:existing )?skill ZIP$/u,
        ],
        open: (actions: MarketViewActions) => { openCreator(actions, 'upload') },
      },
      {
        id: 'muse-market-installed', key: 'installedSkills',
        aliases: [
          /(?:已安装|本地已装)的?(?:技能|Skill)|\binstalled skills\b/u,
          /^(?:(?:我想要?|我要)\s*)?管理(?:已安装|本地已装)的?(?:技能|Skill)$/u,
        ],
        open: (actions: MarketViewActions) => { openMarketTab(actions, 'installed') },
      },
      {
        id: 'muse-market-publications', key: 'myPublications',
        aliases: [
          /创作者中心|我的发布|(?:技能|Skill)(?:发布|审核)(?:进度|记录|管理)/u,
          /\b(?:creator center|my publications|skill publications?)\b/u,
          /^(?:(?:我想要?|我要)\s*)?管理我的发布$/u,
        ],
        open: (actions: MarketViewActions) => { openMarketTab(actions, 'publish') },
      },
    ] as const
    for (const entry of entries) {
      scope.effect(() => scope.layout.registerFeatureEntry({
        id: entry.id as LayoutFeatureEntryId,
        title: () => t(entry.key),
        aliases: new RegExp(entry.aliases.map(pattern => pattern.source).join('|'), 'iu'),
        open: () => { if (navigationActions !== undefined) entry.open(navigationActions) },
      }))
    }
  })
  try { await section }
  catch (error) { await section.dispose(); throw error }
  return async () => { await section.dispose() }
}
