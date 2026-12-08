// @vitest-environment jsdom
/** The workspace tab, the Bot drawer's data tab and the rank card mount and unmount with the plugin. */
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { SidebarRightTabRegistry } from '@deepseek-ai/dsh-client-ui-sidebar-right/src/client/tab-registry.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as museData from '../src/client/index.ts'
import * as museDataHost from '../src/index.ts'

it('loads the host half without requiring browser services', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const active = ctx.plugin(museDataHost)
  await active.await()
  expect(ctx.get('sidebarRightTabs')).toBeUndefined()
  await active.dispose()
})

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
  expect(ctx.sidebarRightTabs.guide()[0]?.description?.()).toBe('查看当前工作间或添加文件夹。')
  const entry = slots.entries('sidebar.right.pane.tab')[0]
  expect(entry?.options).toMatchObject({ key: ctx.sidebarRightTabs.get('muse-workspace')?.id })
  const injected = entry?.inject?.() as {
    hooks: { directoryFlow: { getSnapshot(): boolean; subscribe(listener: () => void): () => void } }
    addWorkspace(path: string): Promise<void>
  }
  const available = injected.hooks.directoryFlow
  const changed = vi.fn()
  onTestFinished(available.subscribe(changed))
  expect(available.getSnapshot()).toBe(false)
  const picker = ctx.plugin({ inject: ['slots'], apply(scope: Context) {
    scope.slots.inject('workspace.environment.directoryFlow', () => scope.slots.register({ name: 'workspace.environment.directoryFlow' }, () => null))
  } })
  await picker.await()
  await vi.waitFor(() => { expect(available.getSnapshot()).toBe(true) })
  expect(changed).toHaveBeenCalled()
  await injected.addWorkspace('/workspace/story')
  expect(create).toHaveBeenCalledExactlyOnceWith({ path: '/workspace/story' })
  expect(openWorkspace).toHaveBeenCalledExactlyOnceWith('new-workspace')
  await picker.dispose()
  expect(available.getSnapshot()).toBe(false)

  await active.dispose()
  expect(ctx.sidebarRightTabs.guide()).toHaveLength(0)
  expect(slots.entries('sidebar.right.pane.tab')).toHaveLength(0)
})

it('fills the Bot drawer\'s data slot and the rank card slots once the account Remote and the resource registry arrive', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SlotRegistry).await()
  ctx.provide('locale', new LocaleRuntime(ctx))
  ctx.provide('sidebarRightTabs', new SidebarRightTabRegistry(ctx))
  const slots = ctx.get('slots') as SlotRegistry
  slots.register({ name: 'root', children: {
    'bot.drawer.data': { kind: 'single', scope: 'root' }, 'bot.tool.card': { kind: 'keyed', scope: 'session' },
    'tool.call.toolview': { kind: 'keyed', scope: 'session' },
  } } as never, () => null)
  const active = ctx.plugin(museData)
  await active.await()
  expect(slots.entries('bot.drawer.data')).toHaveLength(0)
  type Entry = { protocol: string; open: (address: string, options: { signal: AbortSignal }) => AsyncIterable<string> }
  const register = vi.fn((_entry: Entry) => () => {})
  const api = {
    dataRankOptions: vi.fn(async () => 'options'), dataRank: vi.fn(async () => 'view'), dataBoards: vi.fn(async () => 'boards'),
    dataPeriod: vi.fn(async () => 'period'), dataWorks: vi.fn(async () => 'works'), dataStock: vi.fn(async () => 'stock'),
    dataCollector: vi.fn(async () => { throw new Error('collector offline') }),
    dataRush: vi.fn(async (workId: string) => (workId === 'hongguo:1' ? { ok: true as const, value: {} } : { ok: false as const, error: new Error('refused') })),
  }
  ctx.provide('resources', { register })
  const disconnect = vi.fn()
  const subscribe = vi.fn((_event: string, _listener: () => void) => disconnect)
  ctx.provide('remote', { $on: subscribe, museAccount: api })
  ctx.provide('remote.museAccount', api)
  await vi.waitFor(() => { expect(slots.entries('bot.drawer.data')).toHaveLength(1) })
  const entries = register.mock.calls.map(([entry]) => entry)
  expect(entries.map(entry => entry.protocol)).toEqual(['muse-data-boards', 'muse-data-period', 'muse-data-stock', 'muse-data-collector', 'muse-data-works',
    'muse-data-rank-options', 'muse-data-rank'])
  const read = async (protocol: string, address: string, signal = new AbortController().signal) => {
    const frames: string[] = []
    const entry = entries.find(registered => registered.protocol === protocol)!
    for await (const frame of entry.open(address, { signal })) frames.push(frame)
    return frames
  }
  const at = (kind: string, query: string) => `dsh-resource://${kind}/current?epoch=0&revision=0&${query}`
  expect(await read('muse-data-rank-options', at('muse-data-rank-options', ''))).toEqual(['options'])
  expect(await read('muse-data-rank', at('muse-data-rank', 'platform=douyin&list=douyin-gain&category=ai&from=2026-12-01&to=2026-12-04&q=gain&page=0&limit=99'))).toEqual(['view'])
  expect(api.dataRank).toHaveBeenLastCalledWith({ platform: 'douyin', list: 'douyin-gain', category: 'ai', from: '2026-12-01', to: '2026-12-04', q: 'gain', page: 1, limit: 50 })
  await read('muse-data-rank', at('muse-data-rank', 'platform=fanqie&list=all&category=other&page=3'))
  expect(api.dataRank).toHaveBeenLastCalledWith({ platform: 'fanqie', list: 'all', category: null, from: null, to: null, q: '', page: 3, limit: 20 })
  await expect(read('muse-data-rank', at('muse-data-rank', 'platform=nowhere&list=all'))).rejects.toThrow('Unknown data platform')
  expect(await read('muse-data-boards', at('muse-data-boards', 'platform=qimao'))).toEqual(['boards'])
  expect(api.dataBoards).toHaveBeenLastCalledWith('qimao')
  for (const [period, expected] of [['day', 'day'], ['month', 'month'], ['year', 'week']] as const) {
    await read('muse-data-period', at('muse-data-period', `platform=lvpaopao&board=hot&period=${period}`))
    expect(api.dataPeriod).toHaveBeenLastCalledWith({ platform: 'lvpaopao', board: 'hot', period: expected })
  }
  expect(await read('muse-data-stock', at('muse-data-stock', 'filter=script&q=Good&page=2&limit=500'))).toEqual(['stock'])
  expect(api.dataStock).toHaveBeenLastCalledWith({ filter: 'script', q: 'Good', page: 2, limit: 100 })
  await read('muse-data-stock', at('muse-data-stock', 'filter=other'))
  expect(api.dataStock).toHaveBeenLastCalledWith({ filter: 'all', q: '', page: 1, limit: 50 })
  expect(await read('muse-data-works', at('muse-data-works', 'platform=hongguo&q=Home&page=0&limit=500'))).toEqual(['works'])
  expect(api.dataWorks).toHaveBeenLastCalledWith({ platform: 'hongguo', q: 'Home', page: 1, limit: 100 })
  await read('muse-data-works', at('muse-data-works', 'platform=hongguo'))
  expect(api.dataWorks).toHaveBeenLastCalledWith({ platform: 'hongguo', q: '', page: 1, limit: 20 })
  await expect(read('muse-data-collector', at('muse-data-collector', ''))).rejects.toThrow('collector offline')
  const stopped = new AbortController()
  stopped.abort()
  expect(await read('muse-data-collector', at('muse-data-collector', ''), stopped.signal)).toEqual([])
  const rush = slots.entries('bot.drawer.data')[0]!.inject!().rush as (workId: string) => Promise<void>
  await rush('hongguo:1')
  expect(api.dataRush).toHaveBeenCalledWith('hongguo:1')
  await expect(rush('hongguo:2')).rejects.toThrow('refused')
  const cards = (['bot.tool.card', 'tool.call.toolview'] as const).map(name => slots.entries(name)[0])
  expect(cards.map(card => card?.options.key)).toEqual(['data_station_rank', 'data_station_rank'])
  expect(cards.map(card => Object.keys(card!.inject!().hooks as object))).toEqual([['accountEpoch'], ['accountEpoch']])
  const hooks = cards[0]?.inject?.().hooks as { accountEpoch: { getSnapshot(): number } }
  expect(hooks.accountEpoch.getSnapshot()).toBe(0)
  expect(subscribe).toHaveBeenCalledExactlyOnceWith('muse-account/session-changed', expect.any(Function))
  subscribe.mock.calls[0]?.[1]()
  expect(hooks.accountEpoch.getSnapshot()).toBe(1)
  await active.dispose()
  expect(disconnect).toHaveBeenCalledTimes(1)
  expect((['bot.drawer.data', 'bot.tool.card', 'tool.call.toolview'] as const).map(name => slots.entries(name).length)).toEqual([0, 0, 0])
})
