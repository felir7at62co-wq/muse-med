/** The gateway's facts and prices join the 剧变 video catalogue by model ID, and a prepared card gets the gateway's estimate. */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { NO_PRICE, withGatewayVideoFacts, withPriceEstimate } from '../src/gateway-video.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })
const rows = [{ modelId: 'doubao-seedance-2-5-260628', modelName: 'Seedance 2.5' }, { modelId: 'doubao-seedance-2-0-260128' },
  { modelId: 'other-model' }, 'unreadable', null]
const priced = { unit: 'second', yuan_per_unit: 0.3, basis: '按剧变价目估算：480p 每秒约 ¥0.30，720p 每秒约 ¥0.62，1080p 每秒约 ¥1.40' }
const measured = { window_days: 30, jobs: 24, done: 21, failed: 3, enough: true, fail_rate: 0.125, content_rejected: 2, avg_cost_yuan: 3.6 }
const gateway = [{ id: 'doubao-seedance-2-5-260628', quality: '现在效果最好', note: '拍真人脸审核较严', stats: measured, price: priced },
  { id: 'doubao-seedance-2-0-260128', price: { unit: 'second', yuan_per_unit: null, basis: '剧变价目表里没有这个模型的价格' } },
  { id: 'gateway-only', quality: '不在剧变目录里' }]

function scope(videoModels?: () => Promise<unknown>): Context {
  const ctx = new Context(); contexts.push(ctx)
  if (videoModels !== undefined) ctx.provide('museAccount', { videoModels } as never)
  return ctx
}

it('adds the gateway\'s quality note, remark, measurements and price per second to each row, and 没有价钱 where it has none', async () => {
  expect(await withGatewayVideoFacts(scope(async () => gateway), { models: rows, total: 5 })).toEqual({ total: 5,
    price_source: '公司网关按剧变价目算的每秒价钱；剧变实际扣费以任务行 real_cost 为准', models: [
      { modelId: 'doubao-seedance-2-5-260628', modelName: 'Seedance 2.5', quality: '现在效果最好', note: '拍真人脸审核较严', stats: measured,
        price_per_second: 0.3, price_basis: priced.basis },
      { modelId: 'doubao-seedance-2-0-260128', price_per_second: NO_PRICE, price_basis: '剧变价目表里没有这个模型的价格' },
      { modelId: 'other-model', price_per_second: NO_PRICE }, 'unreadable', null] })
})

it('says once that the gateway list could not be read, and leaves a catalogue alone on a Host without a Muse account', async () => {
  const unread = await withGatewayVideoFacts(scope(vi.fn().mockRejectedValue(new Error('signed out'))), { models: rows.slice(0, 1) })
  expect(unread).toEqual({ gateway_note: expect.stringContaining('没读到公司网关的视频模型目录') as string,
    models: [{ modelId: 'doubao-seedance-2-5-260628', modelName: 'Seedance 2.5', price_per_second: NO_PRICE }] })
  const catalogue = { models: rows }
  expect(await withGatewayVideoFacts(scope(), catalogue)).toBe(catalogue)
  const odd = { models: 'none' }
  expect(await withGatewayVideoFacts(scope(async () => gateway), odd)).toBe(odd)
})

it('preserves catalogue cards without pricing fields and rejects non-second prices', async () => {
  const ctx = scope(async () => [{ id: 'unpriced' }, { id: 'per-request', price: { unit: 'request', yuan_per_unit: 2 } }])
  const catalogue = { models: [{ modelId: 'unpriced' }, { modelId: 'per-request' }, { modelName: 'No ID' }, []] }
  expect((await withGatewayVideoFacts(ctx, catalogue)).models).toEqual([
    { modelId: 'unpriced', price_per_second: NO_PRICE }, { modelId: 'per-request', price_per_second: NO_PRICE },
    { modelName: 'No ID', price_per_second: NO_PRICE }, [],
  ])
  const prepare = (modelId: string, resolution?: string) =>
    ({ payload: { modelConfig: JSON.stringify({ modelId, duration: 5, resolution }) } })
  expect((await withPriceEstimate(ctx, prepare('unpriced', '480p'))).price_estimate).toMatchObject({ yuan: NO_PRICE })
  expect((await withPriceEstimate(ctx, prepare('per-request'))).price_estimate).toEqual({
    yuan: NO_PRICE, reason: '公司网关没有 per-request 的每秒价钱。',
  })
})

it('reports an unreadable preparation with no model configuration', async () => {
  const ctx = scope(async () => gateway)
  for (const prepared of [{}, { payload: {} }, { payload: { modelConfig: 'null' } }]) {
    expect((await withPriceEstimate(ctx, prepared)).price_estimate).toEqual({
      yuan: NO_PRICE, reason: '这张卡的模型或时长读不出来。',
    })
  }
})

it('estimates a prepared card from its seconds and the gateway\'s price at its resolution, and says 没有价钱 otherwise', async () => {
  const card = (config: Record<string, unknown>) => ({ preview_path: '/p.json', payload: { modelConfig: JSON.stringify(config) } })
  const ctx = scope(async () => gateway)
  expect((await withPriceEstimate(ctx, card({ modelId: 'doubao-seedance-2-5-260628', resolution: '720p', duration: 12 }))).price_estimate)
    .toEqual({ yuan: '7.44', model: 'doubao-seedance-2-5-260628', resolution: '720p', seconds: 12, yuan_per_second: 0.62,
      basis: '公司网关按剧变价目算的每秒价钱；剧变实际扣费以任务行 real_cost 为准' })
  // Without a resolution the gateway's default resolution prices it.
  expect((await withPriceEstimate(ctx, card({ modelId: 'doubao-seedance-2-5-260628', duration: 10 }))).price_estimate)
    .toMatchObject({ yuan: '3.00', yuan_per_second: 0.3 })
  for (const [config, reason] of [
    [{ modelId: 'doubao-seedance-2-5-260628', resolution: '4K', duration: 5 }, '公司网关没有 doubao-seedance-2-5-260628 4K 的每秒价钱。'],
    [{ modelId: 'doubao-seedance-2-0-260128', resolution: '720p', duration: 5 }, '公司网关没有 doubao-seedance-2-0-260128 720p 的每秒价钱。'],
    [{ modelId: 'other-model', duration: 5 }, '公司网关没有 other-model 的每秒价钱。'],
    [{ modelId: 'doubao-seedance-2-5-260628' }, '这张卡的模型或时长读不出来。'],
  ] as const) expect((await withPriceEstimate(ctx, card(config))).price_estimate).toEqual({ yuan: NO_PRICE, reason })
  expect((await withPriceEstimate(ctx, { payload: { modelConfig: '{' } })).price_estimate).toEqual({ yuan: NO_PRICE, reason: '这张卡的模型或时长读不出来。' })
  expect((await withPriceEstimate(scope(vi.fn().mockRejectedValue(new Error('offline'))), card({ modelId: 'x', duration: 5 }))).price_estimate)
    .toMatchObject({ yuan: NO_PRICE, reason: expect.stringContaining('没读到公司网关') as string })
  const plain = card({ modelId: 'x', duration: 5 })
  expect(await withPriceEstimate(scope(), plain)).toBe(plain)
})
