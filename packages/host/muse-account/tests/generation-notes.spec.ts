/** Notices describe the actual channel, uncertainty and cost reported for a generation. */
import { expect, it } from 'vitest'
import { costNote, jobNotes, modelNotes, quotaNote, reason, switchNote } from '../src/generation-notes.ts'
import type { MuseGenerationJob, MuseGenerationModels, MuseGenerationQuota } from '../src/generation-types.ts'

const failedChannel = { model: 'image-a', error_kind: 'timeout', possible_double_charge: true }

it('names a running fallback and distinguishes a completed result from a possible charge', () => {
  expect(reason(undefined)).toBe('渠道报错')
  expect(reason('unrecognized')).toBe('渠道报错')
  expect(switchNote({ kind: 'image', state: 'running', model: 'image-b' })).toBeUndefined()
  expect(switchNote({ kind: 'image', state: 'queued', model: 'image-b', attempts: [failedChannel] }))
    .toBe('正在用 image-b（原 image-a 超时，harness 自动更换）')
  expect(switchNote({ kind: 'image', state: 'done', model: 'image-b', attempts: [failedChannel] }))
    .toBe('实际用 image-b（原 image-a 超时，harness 自动更换，可能重复扣费）')
  expect(switchNote({ kind: 'video', state: 'uncertain', model: 'video-b', attempts: [failedChannel] }))
    .toBe('结果不确定：先试过 image-a 超时，harness 自动换到 video-b；其中 1 次超时的尝试可能已扣费')
  expect(switchNote({ kind: 'video', state: 'uncertain', model: 'image-a', attempts: [failedChannel] }))
    .toBe('结果不确定：先试过 image-a 超时；其中 1 次超时的尝试可能已扣费')
  expect(switchNote({ kind: 'image', state: 'failed', model: 'image-b', attempts: [failedChannel] }))
    .toBe('没有出图：试过 image-a 超时，harness 自动换到 image-b 后也没有出结果；其中 1 次超时的尝试可能已扣费')
  expect(switchNote({ kind: 'video', state: 'failed', model: null,
    attempts: [{ model: 'video-a', error_kind: 'supplier_refused' }] })).toBe('没有出结果：试过 video-a 渠道拒绝，都没有出结果')
})

it('reports reservations, settled quotes and unpriced requests distinctly', () => {
  expect(costNote({ state: 'done' })).toBeUndefined()
  expect(costNote({ state: 'running', cost: { state: 'estimated', fen: 250, basis: '' } }))
    .toBe('本次冻结中 ¥2.50，还没结算')
  expect(costNote({ state: 'done', cost: { state: 'estimated', fen: 180, yuan: '1.80', basis: '按秒' } }, 200))
    .toBe('本次按估算结算 ¥1.80（按秒），比报价 ¥2.00 少 ¥0.20')
  expect(costNote({ state: 'done', cost: { state: 'exact', fen: 230 } }, 200)).toBe('本次花费 ¥2.30，比报价 ¥2.00 多 ¥0.30')
  expect(costNote({ state: 'done', cost: { state: 'unpriced', fen: null } }, 200)).toBe('本次花费未定价')
  expect(costNote({ state: 'done', cost: { state: 'exact', fen: null } }, 200)).toBe('本次花费未定价')
  expect(costNote({ state: 'done', cost: { state: 'exact', fen: null, yuan: '1.00' } }, 200)).toBe('本次花费 ¥1.00')
  expect(costNote({ state: 'done', cost: { state: 'exact', fen: 200 } }, null)).toBe('本次花费 ¥2.00')
  expect(costNote({ state: 'done', cost: { state: 'exact', fen: 200 } }, 200)).toBe('本次花费 ¥2.00')
})

it('names the original request on cancellation and gives channel advice only for unavailable image models', () => {
  const error: MuseGenerationJob['error'] = { kind: 'upstream_unavailable', text: 'Channel unavailable' }
  const failed = { kind: 'image', state: 'failed', error } as const
  expect(jobNotes(failed, 'image')).toEqual([expect.stringContaining('第一个能用的 image 模型'), expect.stringContaining('只会读回这条记录')])
  expect(jobNotes({ ...failed, error: { ...error, hint: 'legacy-image' } }, 'image')[0]).toContain('不要改用 legacy-image')
  expect(jobNotes({ ...failed, kind: 'video', state: 'canceled' }, 'image')).toEqual([expect.stringContaining('同一个 request_id')])
  expect(jobNotes({ kind: 'video', state: 'done', model: 'image-b', attempts: [failedChannel] }, 'image')).toHaveLength(1)
  expect(jobNotes({ kind: 'image', state: 'done', model: 'image-b', attempts: [{ model: 'image-a', error_kind: 'supplier_refused' }] }, 'image'))
    .toEqual(['实际用 image-b（原 image-a 渠道拒绝，harness 自动更换）', expect.stringContaining('同一组图可能出自不同模型')])
  expect(jobNotes({ ...failed, attempts: [failedChannel] }, 'image')).toHaveLength(3)
})

it('reports ordered usable models and names why another model cannot be selected', () => {
  const models: MuseGenerationModels = {
    image: { models: [{ id: 'image-a', status: 'failing', last_error_kind: 'rate_limited' }, { id: 'image-b' },
      { id: 'image-c', unavailable: { reason: 'Channel disabled' } }] },
    video: { models: [] }, upscale: null, erase: null,
  }
  expect(modelNotes(models, 'image')).toEqual([expect.stringContaining('现在是 image-a，顺序 image-a → image-b'),
    'image-a 最近出错（请求太多）', 'image-c 暂不可用：Channel disabled'])
  expect(modelNotes(models, 'different')[0]).toContain('现在没有能用的 different 模型')
})

it('shows enforced limits and independently reports a stop with or without a reason', () => {
  const quota: MuseGenerationQuota = { month: '2026-12', limit_fen: null, used_fen: null, left_fen: null, unpriced: null,
    enforced: false, blocked: false, as_of: null, stale: false }
  expect(quotaNote(quota)).toBeUndefined()
  expect(quotaNote({ ...quota, limit_fen: 100, blocked: true })).toBe('现在已停用')
  expect(quotaNote({ ...quota, limit_fen: 100, enforced: true, unpriced: 0 })).toContain('还剩约 ¥0.00（共 ¥1.00，已用约 ¥0.00，')
  expect(quotaNote({ ...quota, limit_fen: 100, used_fen: 30, left_fen: 70, unpriced: 2, enforced: true,
    stale: true, blocked: true, reason: 'Manual stop' })).toContain('另有 2 次未定价；额度名单已过期，现在不按额度拦；现在已停用：Manual stop')
})
