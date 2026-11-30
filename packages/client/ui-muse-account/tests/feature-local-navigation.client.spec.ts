import { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { LayoutFeatureEntry, LayoutFeatureEntryId, MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { expect, it, onTestFinished, vi } from 'vitest'
import { localFeatures, type LocalFeatureId } from '../src/client/feature-local-navigation.ts'

async function bench() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry).await()
  const slots = ctx.slots
  slots.register({ name: 'root', children: {
    main: { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
    'settings.section': { kind: 'list', scope: 'root' },
  } }, ({ renderSlot }: PropsRenderSlots<'main' | 'sidebar.panellist' | 'settings.section'>) => renderSlot('main', {}))
  const featureEntries = createSnapshotStore<readonly LayoutFeatureEntry[]>([])
  const selectPanel = vi.fn()
  ctx.provide('layout', { featureEntries, selectPanel })
  const read = () => localFeatures(ctx)
  const route = (id: LocalFeatureId) => {
    const current = read().find(entry => entry.id === id)
    if (current === undefined) throw new Error('Missing feature ' + id)
    return current
  }
  return { ctx, slots, featureEntries, selectPanel, read, route }
}

it('dispatches a request through the current feature owner and ignores previously available actions after removal', async () => {
  const b = await bench()
  const open = vi.fn()
  const action = { id: 'mine' as LayoutFeatureEntryId, title: () => 'My work', aliases: /my work/u, open }
  b.featureEntries.set([action])
  const link = b.route('action:mine')
  expect(link).toMatchObject({ label: 'My work', topic: action.aliases })
  link.open()
  expect(open).toHaveBeenCalledOnce()
  b.featureEntries.set([])
  link.open()
  expect(open).toHaveBeenCalledOnce()
})

it('exposes a corresponding main panel and only usable Settings sections', async () => {
  const b = await bench()
  const library = 'character-library' as MainPanelId
  const removeMain = b.slots.register({ name: 'main', key: library }, () => null)
  b.slots.register({ name: 'sidebar.panellist', id: library, label: 'Character library' }, () => null)
  b.slots.register({ name: 'sidebar.panellist', id: 'orphan', label: 'Missing main panel' }, () => null)
  b.slots.register({ name: 'sidebar.panellist', id: 'unnamed' }, () => null)
  b.slots.register({ name: 'settings.section', id: library, label: 'Duplicate launcher' }, () => null)
  b.slots.register({ name: 'settings.section', id: 'allowed', label: 'Allowed' }, () => null)
  b.slots.register({ name: 'settings.section', id: 'denied', label: 'Denied' }, () => null)
  b.slots.register({ name: 'settings.section', id: 'unnamed' }, () => null)
  expect(b.read().map(entry => entry.id)).toEqual(['panel:character-library'])
  expect(b.route('panel:character-library').topic?.test('打开角色库')).toBe(true)
  const open = vi.fn()
  const disposeSettings = b.ctx.reflect.provide('settingsNavigation', { hasSection: (id: string) => id === 'allowed', open })
  expect(b.read().map(entry => entry.id)).toEqual(['panel:character-library', 'settings:allowed'])
  const panel = b.route('panel:character-library')
  const settings = b.route('settings:allowed')
  expect(settings.topic).toBeUndefined()
  panel.open()
  settings.open()
  expect(b.selectPanel).toHaveBeenCalledExactlyOnceWith(library)
  expect(open).toHaveBeenCalledExactlyOnceWith('allowed')
  removeMain()
  await disposeSettings()
  panel.open()
  settings.open()
  expect(b.selectPanel).toHaveBeenCalledOnce()
  expect(open).toHaveBeenCalledOnce()
})

it('opens a workspace tab only while its guide and current workspace are available', async () => {
  const b = await bench()
  let registered = true
  b.ctx.provide('sidebarRightTabs', {
    get: (kind: string) => kind === 'files' && registered ? { guide: [{ title: () => 'Workspace files' }] } : undefined,
  })
  const tab = b.route('tab:files')
  const openTab = vi.fn()
  const mounted = createSnapshotStore<SessionId | undefined>(undefined)
  tab.open()
  b.ctx.provide('sidebarRight', { mounted, openTab })
  tab.open()
  expect(openTab).not.toHaveBeenCalled()
  mounted.set('session' as SessionId)
  tab.open()
  expect(openTab).toHaveBeenCalledExactlyOnceWith('files')
  registered = false
  tab.open()
  expect(openTab).toHaveBeenCalledOnce()
})
