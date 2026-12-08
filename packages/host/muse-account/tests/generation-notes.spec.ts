/** Generation notes distinguish pending results, unknown costs, and current quota enforcement. */
import { expect, it } from 'vitest'
import { costNote, quotaNote, reason, switchNote } from '../src/generation-notes.ts'
import type { MuseGenerationQuota } from '../src/generation-types.ts'

it('describes absent and unknown channel errors in the same terms', () => {
  expect(reason(undefined)).toBe('渠道报错')
  expect(reason('unrecognized')).toBe('渠道报错')
})

it('reports the charging risk of an uncertain attempt with or without a channel change', () => {
  const job = { kind: 'video', state: 'uncertain', attempts: [
    { model: 'first-video', error_kind: 'timeout', possible_double_charge: true },
  ] } as const
  expect(switchNote({ ...job, model: null })).toBe('结果不确定：先试过 first-video 超时；其中 1 次超时的尝试可能已扣费')
  expect(switchNote({ ...job, model: 'second-video' }))
    .toBe('结果不确定：先试过 first-video 超时，harness 自动换到 second-video；其中 1 次超时的尝试可能已扣费')
})

it('reports unpriced jobs and computes yuan when only fen is available', () => {
  expect(costNote({ state: 'done', cost: { state: 'unpriced', fen: null } })).toBe('本次花费未定价')
  expect(costNote({ state: 'done', cost: { state: 'exact', fen: null } })).toBe('本次花费未定价')
  expect(costNote({ state: 'done', cost: { state: 'exact', fen: 20, yuan: null, basis: '' } }, 30))
    .toBe('本次花费 ¥0.20，比报价 ¥0.30 少 ¥0.10')
  expect(costNote({ state: 'done', cost: { state: 'exact', fen: 40, yuan: '0.40' } }, 30))
    .toBe('本次花费 ¥0.40，比报价 ¥0.30 多 ¥0.10')
})

it('reports stale quota amounts and a stop with no detailed reason', () => {
  const quota: MuseGenerationQuota = { month: '2026-12', limit_fen: 500, left_fen: null, used_fen: null,
    unpriced: null, enforced: true, blocked: false, stale: true, as_of: null }
  expect(quotaNote(quota)).toBe('本月生成额度还剩约 ¥0.00（共 ¥5.00，已用约 ¥0.00，最近一两分钟的花费可能还没算进去）；额度名单已过期，现在不按额度拦')
  expect(quotaNote({ ...quota, enforced: false, stale: false, blocked: true })).toBe('现在已停用')
})
