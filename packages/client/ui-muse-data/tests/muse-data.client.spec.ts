// @vitest-environment jsdom
/** The workspace tab and read-only connector summary mount and unmount with the plugin. */
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { SidebarRightTabRegistry } from '@deepseek-ai/dsh-client-ui-sidebar-right/src/client/tab-registry.ts'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as museData from '../src/client/index.ts'

it('opens and removes the workspace tab with the plugin', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry).await()
  ctx.provide('locale', new LocaleRuntime(ctx))
  ctx.locale.setLocale('zh')
  ctx.provide('sidebarRightTabs', new SidebarRightTabRegistry(ctx))
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({ name: 'root', children: { 'sidebar.right.pane.tab': { kind: 'keyed', scope: 'session' } } } as never, () => null)

  const active = ctx.plugin(museData)
  await active.await()

  const snapshot = { items: [] }
  const list = { getSnapshot: () => snapshot, subscribe: () => () => {} }
  const create = vi.fn().mockResolvedValue({ workspaceId: 'new-workspace' })
  const openWorkspace = vi.fn().mockResolvedValue(undefined)
  ctx.provide('workspaces', { list, create })
  ctx.provide('uiWorkspace', { openWorkspace })
  await vi.waitFor(() => {
    expect(ctx.sidebarRightTabs.guide().map(entry => [entry.kind, entry.title()])).toEqual([['muse-workspace', '管理工作区']])
  })
  expect(create).not.toHaveBeenCalled()
  expect(openWorkspace).not.toHaveBeenCalled()
  const entry = slots.entries('sidebar.right.pane.tab')[0]
  expect(entry?.options).toMatchObject({ key: ctx.sidebarRightTabs.get('muse-workspace')?.id })
  const injected = entry?.inject?.() as {
    addWorkspace(path: string): Promise<void>
    hooks: { directoryFlow: { getSnapshot(): boolean; subscribe(listener: () => void): () => void } }
  }
  const picker = injected.hooks.directoryFlow
  expect(picker.getSnapshot()).toBe(false)
  const changed = vi.fn()
  const stop = picker.subscribe(changed)
  const remove = slots.register({ name: 'workspace.environment.directoryFlow' }, () => null)
  expect(picker.getSnapshot()).toBe(true)
  // Registry subscribers receive changes together on the next microtask.
  await vi.waitFor(() => { expect(changed).toHaveBeenCalledTimes(1) })
  remove()
  expect(picker.getSnapshot()).toBe(false)
  await vi.waitFor(() => { expect(changed).toHaveBeenCalledTimes(2) })
  stop()
  await injected.addWorkspace('/workspace/story')
  expect(create).toHaveBeenCalledExactlyOnceWith({ path: '/workspace/story' })
  expect(openWorkspace).toHaveBeenCalledExactlyOnceWith('new-workspace')

  await active.dispose()
  expect(ctx.sidebarRightTabs.guide()).toHaveLength(0)
  expect(slots.entries('sidebar.right.pane.tab')).toHaveLength(0)
})

it('keeps only the private history row when an older host declares the drawer and card slots', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry).await()
  ctx.provide('locale', new LocaleRuntime(ctx))
  ctx.provide('sidebarRightTabs', new SidebarRightTabRegistry(ctx))
  const slots = ctx.get('slots') as SlotRegistry
  const register = vi.fn(() => () => {})
  const api = { dataRank: vi.fn(), connectorCardSave: vi.fn() }
  ctx.provide('resources', { register })
  ctx.provide('remote', { $on: () => () => {}, museAccount: api })
  ctx.provide('remote.museAccount', api)
  const active = ctx.plugin(museData)
  await active.await()
  const declare = () => slots.register({ name: 'root', children: {
    'bot.drawer.data': { kind: 'single', scope: 'root' }, 'bot.tool.card': { kind: 'keyed', scope: 'session' },
    'tool.call.toolview': { kind: 'keyed', scope: 'session' },
  } } as never, () => null)
  const keys = () => slots.entries('tool.call.toolview').map(entry => entry.options.key)
  const remove = declare()
  expect(keys()).toEqual(['muse_connector_token'])
  expect(slots.entries('bot.drawer.data' as never)).toHaveLength(0)
  expect(slots.entries('bot.tool.card' as never)).toHaveLength(0)
  expect(register).not.toHaveBeenCalled()
  expect(api.dataRank).not.toHaveBeenCalled()
  expect(api.connectorCardSave).not.toHaveBeenCalled()
  remove()
  expect(keys()).toEqual([])
  declare()
  expect(keys()).toEqual(['muse_connector_token'])
  await active.dispose()
  expect(keys()).toEqual([])
})
