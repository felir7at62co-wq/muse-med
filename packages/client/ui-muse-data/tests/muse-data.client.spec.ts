// @vitest-environment jsdom
/** The workspace tab and the Bot drawer's data tab mount and unmount with the plugin. */
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { SidebarRightTabRegistry } from '@deepseek-ai/dsh-client-ui-sidebar-right/src/client/tab-registry.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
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

  const list = createSnapshotStore({ items: [] })
  const create = vi.fn().mockResolvedValue({ workspaceId: 'new-workspace' })
  const openWorkspace = vi.fn().mockResolvedValue(undefined)
  ctx.provide('workspaces', { list, create })
  ctx.provide('uiWorkspace', { openWorkspace })
  await vi.waitFor(() => {
    expect(ctx.sidebarRightTabs.guide().map(entry => [entry.kind, entry.title()])).toEqual([['muse-workspace', '工作间']])
  })
  const entry = slots.entries('sidebar.right.pane.tab')[0]
  expect(entry?.options).toMatchObject({ key: ctx.sidebarRightTabs.get('muse-workspace')?.id })
  const injected = entry?.inject?.() as { addWorkspace(path: string): Promise<void> }
  await injected.addWorkspace('/workspace/story')
  expect(create).toHaveBeenCalledExactlyOnceWith({ path: '/workspace/story' })
  expect(openWorkspace).toHaveBeenCalledExactlyOnceWith('new-workspace')

  await active.dispose()
  expect(ctx.sidebarRightTabs.guide()).toHaveLength(0)
  expect(slots.entries('sidebar.right.pane.tab')).toHaveLength(0)
})

it('fills the Bot drawer\'s data slot once the account Remote and the resource registry arrive', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry).await()
  ctx.provide('locale', new LocaleRuntime(ctx))
  ctx.provide('sidebarRightTabs', new SidebarRightTabRegistry(ctx))
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({ name: 'root', children: { 'bot.drawer.data': { kind: 'single', scope: 'root' } } } as never, () => null)
  await ctx.plugin(museData).await()
  expect(slots.entries('bot.drawer.data')).toHaveLength(0)
  const register = vi.fn(() => () => {})
  ctx.provide('resources', { register })
  ctx.provide('remote', { $on: () => () => {}, museAccount: {} })
  ctx.provide('remote.museAccount', {})
  await vi.waitFor(() => { expect(slots.entries('bot.drawer.data')).toHaveLength(1) })
  expect(register.mock.calls.map(call => (call as unknown[])[0])).toEqual(expect.arrayContaining([
    expect.objectContaining({ protocol: 'muse-data-boards' }), expect.objectContaining({ protocol: 'muse-data-stock' }),
  ]))
})
