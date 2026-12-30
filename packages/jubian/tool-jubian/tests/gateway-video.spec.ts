/** The gateway's facts and prices join the 剧变 video catalogue by model ID, and a prepared card gets the gateway's estimate. */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { directVideoEstimate, NO_PRICE, withGatewayVideoFacts, withPriceEstimate } from '../src/gateway-video.ts'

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

const spec = { id: 338, ratio: '9:16', resolution: '480p', width: 480, height: 854, frames: 24 }
const offer = { id: 61, modelId: 'doubao-seedance-2-5-260628', platformId: 'provider', unit: '元/百万tokens', unitPrice: 70, videoStandards: [spec] }
const selection = { modelId: offer.modelId, platformId: offer.platformId, standardId: offer.id,
  videoStandardId: spec.id, ratio: spec.ratio, resolution: spec.resolution, genNum: 1, duration: 10 }

it.each([
  { modelId: 'Seedance_2.5', duration: 30 }, { modelId: 'dreamina-seedance-2.5', duration: 30 },
  { modelId: 'Seedance_2.6', duration: 45 }, { modelId: 'doubao-seedance-2.6', duration: 45 },
  { modelId: 'dreamina-seedance-2.6', duration: 45 },
])(
  'keeps the planning ceiling for $modelId independent of Seedance token pricing', ({ modelId, duration }) => {
    const row = { ...offer, modelId, duration_seconds: { planning_maximum: duration, source: 'planning_only' } }
    expect(directVideoEstimate([row], { ...selection, modelId, duration })).toMatchObject({ yuan: NO_PRICE })
  })

it('keeps the direct catalogue and preparation even when a Muse account has different prices', async () => {
  const videoModels = vi.fn(async () => gateway)
  const ctx = scope(videoModels)
  const catalogue = { models: [offer] }
  const direct = directVideoEstimate(catalogue.models, selection)
  expect(direct).toEqual({ yuan: '6.76', model: offer.modelId, resolution: '480p', seconds: 10,
    standard_id: 61, video_standard_id: 338,
    basis: '剧变目录 70 元/百万tokens，按目录尺寸 480×854、24 帧/秒和 10 秒估算 96476 tokens，按分向上取整。仅为估算，实际扣费以任务行 real_cost 为准。' })
  const prepared = { price_estimate: direct }
  expect(await withGatewayVideoFacts(ctx, catalogue, true)).toBe(catalogue)
  expect(await withPriceEstimate(ctx, prepared, true)).toBe(prepared)
  const unanswered = { price_estimate: directVideoEstimate([], selection) }
  expect(await withPriceEstimate(ctx, unanswered, true)).toMatchObject({ price_estimate: { yuan: NO_PRICE } })
  expect(videoModels).not.toHaveBeenCalled()
})

it('uses the requested standard and rounds positive native per-clip and per-second prices up to fen', () => {
  const decoy = { ...offer, id: 62, unitPrice: 1 }
  for (const [unit, yuan] of [['元/条', '0.13'], ['元/秒', '1.21']] as const) {
    const matching = { ...offer, unit, unitPrice: 0.121 }
    expect(directVideoEstimate([decoy, matching], selection)).toMatchObject({ yuan })
  }
})

it('returns no price for ambiguous, incomplete or unsupported direct inputs', () => {
  for (const catalogue of [
    null, [null], [offer, offer], [{ ...offer, unitPrice: null }], [{ ...offer, unitPrice: 0 }],
    [{ ...offer, platformId: 'another' }], [{ ...offer, unit: '元/分钟' }], [{ ...offer, unitPrice: Number.MAX_VALUE }],
    [{ ...offer, unitPrice: Number.MAX_SAFE_INTEGER }], [{ ...offer, videoStandards: [spec, spec] }],
    [{ ...offer, videoStandards: [{ ...spec, height: null }] }], [{ ...offer, videoStandards: [{ ...spec, frames: 30 }] }],
  ]) {
    expect(directVideoEstimate(catalogue, selection)).toMatchObject({ yuan: NO_PRICE })
  }
  for (const changed of [{ ratio: '16:9' }, { resolution: '720p' }, { videoStandardId: 1 }, { duration: 0 },
    { duration: 0.5 }, { genNum: 2 }, { backupModelList: [{ modelId: 'another' }] }]) {
    expect(directVideoEstimate([offer], { ...selection, ...changed })).toMatchObject({ yuan: NO_PRICE })
  }
})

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
