import { expect, it } from 'vitest'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkedVideoActions, videoOrderContext } from '../src/video-actions.ts'
import type { FrozenBatchItem } from '../src/native.ts'

const card: FrozenBatchItem = {
  preview_path: 'current.json', idempotency_key: 'current-key', beforeTaskIds: [],
  estimated_cost_cny: '1.00', estimate_basis: 'fixture',
  preview: {
    version: 1, operation: 'prepare_storyboard_native_video', status: 'prepared', createdAt: '2026-01-01',
    scriptId: 71, storyboardId: 32, idempotencyKey: 'current-key', estimatedSubmissions: 1,
    assetSummary: { count: 0, orderedAssets: [] }, payload: { storyboardName: 'EP04-P1', episodeCount: 4, episodeId: 72 },
    nextAction: '',
  },
}
const scope = { source: 'turn', missing: false,
  slices: [3, 4].map(episode => ({ episode, unit: 'pack' as const, include: [1], exclude: [] })) }
const evidence = { source: 'turn', missing: [], clauses: [3, 4].map((episode, index) => ({
  index: index + 1, roles: ['action', 'object'], objects: [{ unit: 'episode' as const, values: [episode], negative: false }],
})) }
const fresh = { operation: 'generate', script_id: 71, include: [32], exclude: [33], max_cents: 100 }
const copied = { ...fresh, target_refs: [1], evidence_refs: ['turn#1:1'] }
const check = (input: unknown, submitting = false, item = card) =>
  checkedVideoActions(input, [item], ['owner', 'turn'], submitting, async () => new Set(), scope, evidence)

it('rejects a copied target and retains only the original proposal for a separate read-only check', async () => {
  await expect(check(copied)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', recheck: fresh })
  const plan = await check(fresh)
  expect(plan.actions).toMatchObject({ ...fresh, target_refs: [2], evidence_refs: ['turn#2:2'] })
  expect(copied.target_refs).toEqual([1])
  await expect(check({ ...copied, checked_ref: plan.actions.checked_ref }, true)).rejects.not.toHaveProperty('recheck')
})

it.each([
  { target_refs: [9] }, { evidence_refs: ['other#1:1'] }, { evidence_refs: ['turn#2:2'] },
  { checked_ref: '1'.repeat(64) }, { script_id: 72 }, { include: [31] }, { max_cents: 99 },
])('does not propose a replacement for mixed or invalid input %j', async (overrides) => {
  await expect(check({ ...copied, ...overrides })).rejects.not.toHaveProperty('recheck')
})

it('does not turn a missing quote or a submission into a preflight proposal', async () => {
  await expect(check(copied, true)).rejects.not.toHaveProperty('recheck')
  await expect(check(copied, false, { ...card, estimated_cost_cny: undefined, estimate_basis: undefined }))
    .rejects.not.toHaveProperty('recheck')
})

it('preserves legacy references until the first known order-context change and retires prior references across reopen', async () => {
  const root = await mkdtemp(join(tmpdir(), 'video-order-context-'))
  try {
    const path = join(root, 'context')
    const context = videoOrderContext(path)
    const legacy = await check(fresh)
    const verified = (input: unknown, submitting: boolean, current?: string) =>
      checkedVideoActions(input, [card], ['owner', 'turn'], submitting, async () => new Set(), scope, evidence, undefined, current)
    expect(await context.read()).toBeUndefined()
    expect(await verified(legacy.actions, true, await context.read())).toEqual(legacy)
    await context.invalidate()
    const first = await context.read()
    expect(first).toMatch(/^[a-f0-9-]{36}$/u)
    expect(await readFile(path, 'utf8')).toBe(first)
    await expect(context.assertCurrent(undefined)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    const reopened = videoOrderContext(path)
    expect(await reopened.read()).toBe(first)
    await expect(verified(legacy.actions, true, first)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    const checked = await verified(fresh, false, first)
    expect(checked.actions.checked_ref).not.toBe(legacy.actions.checked_ref)
    expect(checked.selected).toEqual(legacy.selected)
    expect(await verified(checked.actions, true, await reopened.read())).toEqual(checked)
    await Promise.all([context.invalidate(), context.invalidate()])
    const latest = await reopened.read()
    expect(latest).not.toBe(first)
    await expect(reopened.assertCurrent(first)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    await expect(verified(checked.actions, true, latest)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('does not let a malformed or lost known context revert to a legacy checked reference', async () => {
  const root = await mkdtemp(join(tmpdir(), 'video-order-invalid-'))
  try {
    const path = join(root, 'context')
    const context = videoOrderContext(path)
    await writeFile(path, 'invalid fixture marker')
    await expect(context.read()).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    await context.invalidate()
    await rm(path)
    await expect(context.read()).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  } finally { await rm(root, { recursive: true, force: true }) }
})
