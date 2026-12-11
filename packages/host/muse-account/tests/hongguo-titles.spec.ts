import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseDataError, type MuseDataStationClient } from '../src/data-station.ts'
import { provideMuseHongguoTitles, type MuseHongguoTitles } from '../src/hongguo-titles.ts'
import type { MuseDataWorks } from '../src/types.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

type Listed = MuseDataWorks['items'][number]
const listed = (patch: Partial<Listed>): Listed => ({
  id: 'hongguo:7600000000000000001', sourceId: '7600000000000000001', platform: 'hongguo', title: '好一个乖乖女', tags: [],
  episodeCount: 88, wordCount: null, metrics: [], board: '综合热播榜', rank: 3, author: null, observedAt: '2026-11-20T08:00:00.000Z',
  description: '', ...patch,
})

async function fixture() {
  const ctx = new Context(); contexts.push(ctx)
  const works = vi.fn<MuseDataStationClient['works']>()
  const fiber = ctx.plugin({ apply: (scope: Context) => { provideMuseHongguoTitles(scope, { works }, 7) } })
  await fiber.await()
  return { ctx, fiber, works, titles: () => ctx.get('museHongguoTitles') as MuseHongguoTitles | undefined }
}

it('looks a drama name up among the station\'s Hongguo works with one page and withdraws the service on unload', async () => {
  const f = await fixture()
  f.works.mockResolvedValue({ total: 3, page: 1, limit: 7, items: [
    listed({}),
    listed({ id: 'hongguo:7600000000000000002', sourceId: '7600000000000000002', title: null, episodeCount: null }),
    listed({ id: 'hongguo:abc', sourceId: 'abc' }),
  ] })
  await expect(f.titles()?.find('乖乖女')).resolves.toEqual({ state: 'ok', total: 3, found: [
    { seriesId: '7600000000000000001', title: '好一个乖乖女', episodes: 88, observedAt: '2026-11-20T08:00:00.000Z' },
    { seriesId: '7600000000000000002', title: '7600000000000000002', observedAt: '2026-11-20T08:00:00.000Z' },
  ] })
  expect(f.works).toHaveBeenCalledWith({ platform: 'hongguo', q: '乖乖女', page: 1, limit: 7 })
  await f.fiber.dispose()
  expect(f.titles()).toBeUndefined()
})

it('returns the station\'s fixed failure instead of throwing', async () => {
  const f = await fixture()
  f.works.mockRejectedValueOnce(new MuseDataError('sign-in-required')).mockRejectedValueOnce(new Error('socket hang up'))
  await expect(f.titles()?.find('乖乖女')).resolves.toEqual({ state: 'failed', reason: 'sign-in-required' })
  await expect(f.titles()?.find('乖乖女')).resolves.toEqual({ state: 'failed', reason: 'unavailable' })
})
