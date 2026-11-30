import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { describe, expect, it, vi } from 'vitest'
import { LayoutController } from '../src/client/service.ts'
import type { LayoutFeatureEntry, LayoutFeatureEntryId, MainPanelId, PanelActions } from '../src/client/service.ts'

function fakePanels(): PanelActions {
  return {
    selectPanel: vi.fn(),
    retainMainPanels: vi.fn(),
    setSidebar: vi.fn(),
    toggleSidebar: vi.fn(),
    setSidebarRailRetained: vi.fn(),
    setViewportWidth: vi.fn(),
    setRightbar: vi.fn(),
    openRightbar: vi.fn(),
    closeRightbar: vi.fn(),
  }
}

describe('LayoutController', () => {
  it('forwards right column transitions to the constructor-supplied actions', () => {
    const panels = fakePanels()
    const service = new LayoutController(panels, () => true, createSnapshotStore({ activePanelId: null }))

    service.openRightbar(true, false)
    service.openRightbar(true, true)
    service.openRightbar(false, true)
    service.closeRightbar()

    expect(panels.openRightbar).toHaveBeenNthCalledWith(1, true, false)
    expect(panels.openRightbar).toHaveBeenNthCalledWith(2, true, true)
    expect(panels.openRightbar).toHaveBeenNthCalledWith(3, false, true)
    expect(panels.closeRightbar).toHaveBeenCalledTimes(1)
    // The drag width stays the frame's own business, never the caller's.
    expect(panels.setRightbar).not.toHaveBeenCalled()
  })

  it('can toggle the sidebar immediately after construction', () => {
    const panels = fakePanels()
    const service = new LayoutController(panels, () => true, createSnapshotStore({ activePanelId: null }))

    service.toggleSidebar()

    expect(panels.toggleSidebar).toHaveBeenCalledTimes(1)
    expect(panels.setSidebar).not.toHaveBeenCalled()
  })

  it('retains the compact rail for multiple owners and releases each owner only once', () => {
    const panels = fakePanels()
    const service = new LayoutController(panels, () => true, createSnapshotStore({ activePanelId: null }))
    const first = service.retainSidebarRail()
    const second = service.retainSidebarRail()
    expect(panels.setSidebarRailRetained).toHaveBeenCalledExactlyOnceWith(true)
    first(); first()
    expect(panels.setSidebarRailRetained).toHaveBeenCalledTimes(1)
    second(); second()
    expect(panels.setSidebarRailRetained).toHaveBeenNthCalledWith(2, false)
    expect(panels.setSidebarRailRetained).toHaveBeenCalledTimes(2)
    expect(panels.setSidebar).not.toHaveBeenCalled()
    expect(panels.toggleSidebar).not.toHaveBeenCalled()
  })

  it('releases retained rails on layout disposal without later owner writes', () => {
    const panels = fakePanels()
    const service = new LayoutController(panels, () => true, createSnapshotStore({ activePanelId: null }))
    const release = service.retainSidebarRail()
    service.dispose()
    service.dispose()
    release()
    expect(panels.setSidebarRailRetained).toHaveBeenCalledTimes(2)
    expect(panels.setSidebarRailRetained).toHaveBeenLastCalledWith(false)
  })

  it('forwards panel selection and returning to the Conversation without changing geometry', () => {
    const panels = fakePanels()
    const service = new LayoutController(panels, () => true, createSnapshotStore({ activePanelId: null }))
    const panelId = 'panel-a' as MainPanelId
    service.selectPanel(panelId)
    service.selectPanel(panelId)
    service.selectPanel(null)
    expect(panels.selectPanel).toHaveBeenNthCalledWith(1, panelId)
    expect(panels.selectPanel).toHaveBeenNthCalledWith(2, panelId)
    expect(panels.selectPanel).toHaveBeenNthCalledWith(3, null)
    expect(panels.toggleSidebar).not.toHaveBeenCalled()
    expect(panels.openRightbar).not.toHaveBeenCalled()
    expect(panels.closeRightbar).not.toHaveBeenCalled()
  })

  it('keeps separately constructed controllers bound to their own instances', () => {
    const first = fakePanels()
    const second = fakePanels()
    const firstService = new LayoutController(first, () => true, createSnapshotStore({ activePanelId: null }))
    const secondService = new LayoutController(second, () => true, createSnapshotStore({ activePanelId: null }))
    firstService.toggleSidebar()
    expect(first.toggleSidebar).toHaveBeenCalledTimes(1)
    expect(second.toggleSidebar).not.toHaveBeenCalled()
    secondService.closeRightbar()
    expect(first.closeRightbar).not.toHaveBeenCalled()
    expect(second.closeRightbar).toHaveBeenCalledTimes(1)
  })

  it('publishes feature entries in registration order and disables stale actions', () => {
    const service = new LayoutController(fakePanels(), () => true, createSnapshotStore({ activePanelId: null }))
    const entries = service.featureEntries
    const changes = vi.fn(() => entries.getSnapshot().map(entry => entry.id))
    const unsubscribe = entries.subscribe(changes)
    const first: LayoutFeatureEntry = {
      id: 'first' as LayoutFeatureEntryId, title: () => 'First', aliases: /first/iu, open: vi.fn(),
    }
    const second: LayoutFeatureEntry = {
      id: 'second' as LayoutFeatureEntryId, title: () => 'Second', aliases: /second/iu, open: vi.fn(),
    }
    const removeFirst = service.registerFeatureEntry(first)
    const removeSecond = service.registerFeatureEntry(second)
    const snapshot = entries.getSnapshot()
    expect(entries.getSnapshot()).toBe(snapshot)
    expect(changes.mock.results.map(result => result.value)).toEqual([['first'], ['first', 'second']])
    expect(first.open).not.toHaveBeenCalled()
    expect(second.open).not.toHaveBeenCalled()
    snapshot[0]?.open()
    expect(first.open).toHaveBeenCalledOnce()

    removeFirst()
    service.registerFeatureEntry(first)
    removeFirst()
    snapshot[0]?.open()
    expect(first.open).toHaveBeenCalledOnce()
    expect(entries.getSnapshot().map(entry => entry.id)).toEqual(['second', 'first'])

    service.dispose()
    removeSecond()
    snapshot[1]?.open()
    expect(second.open).not.toHaveBeenCalled()
    expect(entries.getSnapshot()).toEqual([])
    expect(changes).toHaveBeenCalledTimes(5)
    unsubscribe()
  })

  it('rejects duplicate ids and stateful aliases without changing feature entries', () => {
    const service = new LayoutController(fakePanels(), () => true, createSnapshotStore({ activePanelId: null }))
    const entry: LayoutFeatureEntry = {
      id: 'feature' as LayoutFeatureEntryId, title: () => 'Feature', aliases: /feature/iu, open: vi.fn(),
    }
    const remove = service.registerFeatureEntry(entry)
    const snapshot = service.featureEntries.getSnapshot()
    expect(() => service.registerFeatureEntry(entry)).toThrow('entry "feature" is already registered')
    expect(() => service.registerFeatureEntry({ ...entry, id: 'other' as LayoutFeatureEntryId, aliases: /other/gu }))
      .toThrow('entry "other" has stateful aliases')
    expect(service.featureEntries.getSnapshot()).toBe(snapshot)
    remove()
  })

  it('rejects an absent main entry without changing selection or cancelling pending navigation', () => {
    const panels = fakePanels()
    const present = new Set(['panel-a'])
    const service = new LayoutController(panels, id => present.has(id), createSnapshotStore({ activePanelId: null }))
    service.selectPanel('panel-a' as MainPanelId)
    const navigation = service.beginNavigation()
    present.delete('panel-a')
    expect(() => { service.selectPanel('panel-a' as MainPanelId) }).toThrow('main panel "panel-a" is not registered')
    expect(panels.selectPanel).toHaveBeenCalledOnce()
    expect(navigation.aborted).toBe(false)
    service.selectPanel(null)
    expect(navigation.aborted).toBe(true)
  })

  it('supersedes asynchronous navigation on another request, any valid selection, and disposal', () => {
    const service = new LayoutController(fakePanels(), () => true, createSnapshotStore({ activePanelId: null }))
    const first = service.beginNavigation()
    const second = service.beginNavigation()
    expect(first.aborted).toBe(true)
    expect(second.aborted).toBe(false)
    service.selectPanel('panel-a' as MainPanelId)
    expect(second.aborted).toBe(true)
    const repeated = service.beginNavigation()
    service.selectPanel('panel-a' as MainPanelId)
    expect(repeated.aborted).toBe(true)
    const pending = service.beginNavigation()
    service.dispose()
    expect(pending.aborted).toBe(true)
    service.dispose()
  })
})
