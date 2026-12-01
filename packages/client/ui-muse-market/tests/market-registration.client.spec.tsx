// @vitest-environment jsdom
/** Registration ownership only; real data and RPC workflows are accepted by the separate browser fixture. */
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { resolveSlotLabel, type GlobalStandardProps, type PropsLocale, type PropsRenderSlots, type PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SettingsSectionOwnerProps } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { LayoutFeatureEntry } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { ComponentProps, ComponentType } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { MarketController } from '../src/client/market-controller.ts'
import type { MarketActions, MarketInjected } from '../src/client/market-actions.ts'
import type { MarketFeedback, MarketFeedbackOverlay } from '../src/client/market-feedback.tsx'
import { registerMuseMarket } from '../src/client/market-registration.tsx'
import { createMarketViewStore } from '../src/client/market-view-store.ts'
import type { BoundActions, PropsStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'

afterEach(cleanup)

const unavailable = async (): Promise<never> => { throw new Error('Data operations are outside this registration test') }
const operations: MarketActions = {
  sources: unavailable, prepare: unavailable, prepareUpload: unavailable, installed: unavailable, importPackage: unavailable,
  exportPackage: unavailable, removePackage: unavailable, defaults: unavailable, setDefault: unavailable,
  binding: unavailable, catalog: unavailable, identity: unavailable, getPublication: unavailable,
  installPublication: unavailable, installLegacy: unavailable, legacyCatalog: unavailable, publishDraft: unavailable, review: unavailable,
}

function MarketRoot({ renderSlot }: PropsRenderSlots<'main' | 'sidebar.panellist' | 'settings.section' | 'shell.overlay'>) {
  return <>
    {renderSlot('main', {})}
    {renderSlot('sidebar.panellist', { size: 20, active: false })}
    {renderSlot('settings.section', { close: () => {} })}
    {renderSlot('shell.overlay', {})}
  </>
}

it('unloads and remounts market entries while preserving the original account section', async () => {
  const ctx = new Context(), controller = new MarketController(operations)
  onTestFinished(async () => { controller.dispose(); await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx); ctx.provide('locale', locale)
  ctx.effect(() => locale.addLanguage({ id: 'ja', label: '日本語', fallback: 'en' }))
  const selectPanel = vi.fn()
  const featureEntries = new Map<string, LayoutFeatureEntry>()
  ctx.provide('layout', { selectPanel, registerFeatureEntry: (entry: LayoutFeatureEntry) => {
    featureEntries.set(entry.id, entry)
    return () => { featureEntries.delete(entry.id) }
  } })
  ctx.slots.register({ name: 'root', children: {
    main: { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
    'settings.section': { kind: 'list', scope: 'root' },
    'shell.overlay': { kind: 'list', scope: 'root' },
  } }, MarketRoot)
  ctx.slots.register({ name: 'settings.section', id: 'muse-account', label: 'MUSE' }, () => null)
  const original = ctx.slots.entries('settings.section')[0]
  const mount = () => registerMuseMarket(ctx, controller.operations, controller.access, revision => controller.isCurrentAccess(revision))
  for (let round = 0; round < 2; ++round) {
    selectPanel.mockClear()
    const dispose = await mount()
    expect(selectPanel).not.toHaveBeenCalled()
    expect([...featureEntries.keys()]).toEqual([
      'muse-market-package', 'muse-market-upload', 'muse-market-installed', 'muse-market-publications',
    ])
    expect(ctx.slots.entries('main')).toHaveLength(2)
    expect(ctx.slots.entries('sidebar.panellist')).toHaveLength(1)
    expect(ctx.slots.entries('shell.overlay')).toHaveLength(1)
    expect(ctx.slots.entries('settings.section')).toHaveLength(2)
    const entry = ctx.slots.entries('sidebar.panellist')[0]
    if (entry === undefined) throw new Error('Market navigation was not registered')
    locale.setLocale('ja')
    expect(resolveSlotLabel(entry.options.label)).toBe('Skill マーケット')
    const Icon = entry.component as ComponentType<PropsRuntime<'sidebar.panellist'>>
    const icon = render(<Icon {...({} as GlobalStandardProps)} size={20} active={false} />)
    expect(icon.container.querySelector('svg')).not.toBeNull()
    icon.unmount()
    const settings = ctx.slots.entries('settings.section').find(value => value.options.id === 'muse-market')
    if (settings === undefined) throw new Error('Market settings link was not registered')
    expect(resolveSlotLabel(settings.options.label)).toBe('Skill マーケット')
    const injected = settings.inject?.() as { onOpen: () => void }
    const Settings = settings.component as ComponentType<PropsLocale<'settings.museMarket'> & SettingsSectionOwnerProps & typeof injected>
    const close = vi.fn(), t = locale.bind('settings.museMarket')
    const page = render(<Settings {...({} as GlobalStandardProps)} {...injected} t={t} close={close} />)
    fireEvent.click(screen.getByRole('button', { name: t('openMarket') }))
    expect(selectPanel).toHaveBeenLastCalledWith('muse-market')
    expect(close).toHaveBeenCalledOnce()
    page.unmount()
    const overlaySlot = ctx.slots.entries('shell.overlay')[0]
    if (overlaySlot === undefined) throw new Error('Market feedback overlay was not registered')
    type ViewActions = BoundActions<ReturnType<typeof createMarketViewStore>>
    const overlay = overlaySlot.inject?.() as Pick<MarketFeedback, 'hooks' | 'dismiss'>
      & { bindNavigation: (actions: ViewActions) => () => void }
    const panels = ctx.slots.entries('main')
    const market = panels.find(item => item.options.key === 'muse-market')
    const creator = panels.find(item => item.options.key === 'muse-market-creator')
    if (!market?.store || typeof market.store === 'function' || !market.inject || !creator?.inject) {
      throw new Error('Market and creator need their shared store and navigation')
    }
    expect(creator.store).toBe(market.store)
    expect(overlaySlot.store).toBe(market.store)
    const instance = market.store.create()
    const inject = market.inject as (actions: ViewActions) => MarketInjected & Record<string, unknown>
    const face = inject(instance.actions)
    face.reportOutcome('installedDone', false)
    expect(overlay.hooks.outcome.getSnapshot()).toMatchObject({ key: 'installedDone', failed: false })
    overlay.dismiss()
    expect(overlay.hooks.outcome.getSnapshot()).toBeNull()
    face.onOpenCreator('upload')
    expect(instance.getSnapshot()).toMatchObject({ creatorMode: 'upload' })
    expect(selectPanel).toHaveBeenLastCalledWith('muse-market-creator')
    face.onOpenCreator('skill')
    expect(instance.getSnapshot()).toMatchObject({ creatorMode: 'skill' })
    face.onBackMarket()
    expect(selectPanel).toHaveBeenLastCalledWith('muse-market')
    face.onOpenPublications()
    expect(instance.getSnapshot()).toMatchObject({ marketTab: 'publish' })
    expect(selectPanel).toHaveBeenLastCalledWith('muse-market')
    type OverlayProps = ComponentProps<typeof MarketFeedbackOverlay> & PropsStore<ReturnType<typeof createMarketViewStore>>
      & { bindNavigation: typeof overlay.bindNavigation }
    const Overlay = overlaySlot.component as ComponentType<OverlayProps>
    const showOverlay = (current: typeof instance) => render(<Overlay {...({} as GlobalStandardProps)}
      actions={current.actions} useStore={bindSnapshotSelector(current)}
      useOutcome={bindSnapshotSelector(overlay.hooks.outcome)} t={t} dismiss={overlay.dismiss} bindNavigation={overlay.bindNavigation} />)
    const renderedOverlay = showOverlay(instance)
    const openFeature = (id: string, phrase: string, title: Parameters<typeof t>[0]): void => {
      const feature = featureEntries.get(id)
      expect(feature?.aliases.test(phrase)).toBe(true)
      expect(feature?.title()).toBe(t(title))
      feature?.open()
    }
    openFeature('muse-market-upload', '上传技能 ZIP', 'creatorUploadZip')
    expect(instance.getSnapshot()).toMatchObject({ creatorMode: 'upload' })
    expect(selectPanel).toHaveBeenLastCalledWith('muse-market-creator')
    openFeature('muse-market-package', '我想制作一个 Skill', 'prepare')
    expect(instance.getSnapshot()).toMatchObject({ creatorMode: 'skill' })
    openFeature('muse-market-installed', '查看已安装的技能', 'installedSkills')
    expect(instance.getSnapshot()).toMatchObject({ marketTab: 'installed' })
    expect(selectPanel).toHaveBeenLastCalledWith('muse-market')
    openFeature('muse-market-publications', '打开创作者中心', 'myPublications')
    expect(instance.getSnapshot()).toMatchObject({ marketTab: 'publish' })
    const replacement = market.store.create()
    const nextOverlay = showOverlay(replacement)
    renderedOverlay.unmount()
    openFeature('muse-market-installed', '查看已安装的技能', 'installedSkills')
    expect(replacement.getSnapshot()).toMatchObject({ marketTab: 'installed' })
    expect(instance.getSnapshot()).toMatchObject({ marketTab: 'publish' })
    nextOverlay.unmount()
    selectPanel.mockClear()
    featureEntries.get('muse-market-installed')?.open()
    expect(selectPanel).not.toHaveBeenCalled()
    await dispose()
    expect(featureEntries.size).toBe(0)
    expect(ctx.slots.entries('main')).toEqual([])
    expect(ctx.slots.entries('sidebar.panellist')).toEqual([])
    expect(ctx.slots.entries('shell.overlay')).toEqual([])
    expect(ctx.slots.entries('settings.section')).toEqual([original])
  }
})
