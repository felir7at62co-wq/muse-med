/** One batch of asset images: the spending request, what a redo may spend, and the notice the conversation gets. */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { assetBatchNotifier, batchApprovalText, batchNotice, FUSION_HINT, newestImage, redoRefusal } from '../src/asset-batch.ts'
import type { AssetBatch, AssetCard, AssetItem, AssetVersion } from '../src/asset-card.ts'

const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

const version = (n: number, extra: Partial<AssetVersion> = {}): AssetVersion =>
  ({ n, state: 'done', at: '2026-12-10T00:00:00.000Z', quote_fen: 20, request_id: `k-${n}`, batch: 'k', file: `assets/v${n}.png`, ...extra })
const item = (id: string, name: string, versions: AssetVersion[], category: AssetItem['category'] = 'character', prompt = name): AssetItem =>
  ({ id, category, name, prompt, versions })
const batch = (ids: string[], extra: Partial<AssetBatch> = {}): AssetBatch =>
  ({ request_id: 'k', session_id: 's-1', carded: false, ids, limit_fen: 180, ...extra })
const card = (items: AssetItem[]): AssetCard => ({ version: 1, title: '春山', items })

it('names the most a batch can cost when images may be made again', () => {
  expect(batchApprovalText('春山', 3, 60, 2))
    .toBe('资产清单生图「春山」，共 3 张，首轮 ¥0.60。出完 Muse 自己看，不行的会重出（每张最多 2 次），算上重出最多 ¥1.80。')
  expect(batchApprovalText(undefined, 1, null, 2)).toContain('首轮 未定价')
  expect(batchApprovalText(undefined, 1, null, 2)).toContain('算上重出最多 未定价')
  expect(batchApprovalText(undefined, 1, 20, 0)).toBe('资产清单生图，共 1 张，报价 ¥0.20。')
  expect(batchApprovalText(undefined, 1, null, 0)).toBe('资产清单生图，共 1 张，报价 未定价。')
})

it('says nothing while an image of the batch is being made, or when it has nothing new', () => {
  const done = item('a1', '陈山', [version(1)])
  expect(batchNotice(card([done, item('a2', '林月', [version(1, { state: 'making' })])]), batch(['a1', 'a2']), 2)).toBeUndefined()
  expect(batchNotice(card([done]), batch(['a1'], { told: { a1: 1 } }), 2)).toBeUndefined()
  expect(batchNotice(card([item('a2', '林月', [])]), batch(['a2']), 2)).toBeUndefined()
})

it('hands over each image with what it was to show, names what was not made, and says how to make one again', () => {
  const long = `陈山，${'布衣'.repeat(40)}`
  const notice = batchNotice(card([
    item('a1', '陈山', [version(1, { cost_fen: 18 })], 'character', long),
    item('a2', '山神庙', [version(1)], 'scene', '破旧山神庙，\n夜'),
    item('a3', '玉佩', [version(1, { state: 'failed', reason: '内容被拒' })], 'prop'),
  ]), batch(['a1', 'a2', 'a3']), 2)
  expect(notice?.summary).toBe('资产图出完：2 张，1 张没出成')
  expect(notice?.told).toEqual({ a1: 1, a2: 1, a3: 1 })
  expect(notice?.text.split('\n')).toEqual([
    '资产清单「春山」这批图出完了（批次号 k）：2 张出好，1 张没出成，这批到现在花了 ¥0.38。',
    '出好的图要你自己看过再给用户：用 read_image 看保存的文件，图多时一次看十来张、记下结论再看下一组，也可以分给子代理看。看什么见 muse-asset-design；完整提示词在 assets/asset-card.json。',
    `- 陈山（a1，角色）assets/v1.png｜要的是：${long.slice(0, 60)}…`,
    '- 山神庙（a2，场景）assets/v1.png｜要的是：破旧山神庙， 夜',
    '没出成的（没扣钱）：',
    '- 玉佩（a3）：内容被拒',
    '哪张不行，先用 muse_asset_manifest 改它的提示词，再调 muse_asset_generate：ids 写要重出的、redo_of_batch 写 k、request_id 换个新的。每张最多重出 2 次，在用户同意过的 ¥1.80 内不用再问。',
    '看完、该重出的重出完，再把结果告诉用户，只说需要用户拿主意的。',
    FUSION_HINT,
  ])
})

it('tells of only the images made again, with the times left, and hints at blending just once', () => {
  const items = [item('a1', '陈山', [version(1), version(2, { redo_of: 1 })]), item('a2', '林月', [version(1)]),
    item('a3', '老道', [version(1), version(2, { redo_of: 1 }), version(3, { redo_of: 2 })])]
  const notice = batchNotice(card(items), batch(['a1', 'a2', 'a3'], { told: { a1: 1, a2: 1, a3: 2 } }), 2)
  expect(notice?.text).toContain('陈山（a1，角色）assets/v2.png｜要的是：陈山（还能重出 1 次）')
  expect(notice?.text).toContain('老道（a3，角色）assets/v3.png｜要的是：老道（重出次数用完了）')
  expect(notice?.text).not.toContain('林月')
  expect(notice?.text).not.toContain(FUSION_HINT)
  expect(notice?.told).toEqual({ a1: 2, a2: 1, a3: 3 })
})

it('offers no redo when there is no price or no redo allowed, and no blending without a character', () => {
  const scene = card([item('a1', '山神庙', [version(1)], 'scene')])
  for (const notice of [batchNotice(scene, batch(['a1'], { limit_fen: null }), 2), batchNotice(scene, batch(['a1']), 0)]) {
    expect(notice?.text).not.toContain('redo_of_batch')
    expect(notice?.text).not.toContain(FUSION_HINT)
  }
  const lost = batchNotice(card([item('a1', '陈山', [version(1, { state: 'failed' })])]), batch(['a1']), 2)
  expect(lost?.text).toContain('0 张出好，1 张没出成')
  expect(lost?.text).not.toContain('read_image')
})

it('covers a redo only for an asset of the batch, within its times and the agreed amount', () => {
  const once = item('a1', '陈山', [version(1)]), spent = item('a2', '林月', [version(1), version(2), version(3)])
  const lost = item('a3', '老道', [version(1), version(2, { state: 'failed' })])
  const all = card([once, spent, lost])
  const within = (rows: { item: AssetItem; fen: number | null }[], limit: number | null = 180) =>
    redoRefusal(all, batch(['a1', 'a2', 'a3'], { limit_fen: limit }), rows, 2, 'again')
  expect(within([{ item: once, fen: 20 }, { item: lost, fen: 20 }])).toBeUndefined()
  expect(within([{ item: item('a9', '外人', []), fen: 20 }])).toBe('外人 不在那一批里')
  expect(within([{ item: spent, fen: 20 }])).toBe('林月 在那一批里已经重出过 2 次')
  expect(within([{ item: once, fen: null }])).toBe('没有报价')
  expect(within([{ item: once, fen: 20 }], null)).toBe('没有报价')
  // Five images of the batch were made at 20 each; the lost one cost nothing.
  expect(within([{ item: once, fen: 80 }])).toBeUndefined()
  expect(within([{ item: once, fen: 81 }])).toBe('超过了那一批同意的 ¥1.80')
  // A call repeated after an uncertain result does not count against itself.
  const repeated = item('a2', '林月', [version(1), version(2), version(3, { request_id: 'again-1' })])
  expect(redoRefusal(card([repeated]), batch(['a2']), [{ item: repeated, fen: 20 }], 2, 'again')).toBeUndefined()
})

it('takes the newest made image of an asset', () => {
  expect(newestImage(item('a1', '陈山', [version(2), version(1), version(3, { state: 'failed' })]))?.n).toBe(2)
  expect(newestImage(item('a1', '陈山', [version(1, { state: 'making' })]))).toBeUndefined()
})

it('steers the conversation that asked for the batch, opening it when it is closed', async () => {
  const ctx = new Context(); contexts.push(ctx)
  const steer = vi.fn()
  ctx.provide('agents', { get: (id: string) => (id === 'open' ? { steer } : undefined) } as never)
  ctx.provide('sessionController', { resolveAgent: async (id: string) => (id === 'closed' ? { agent: { steer } } : { error: 'gone' }) } as never)
  const notify = assetBatchNotifier(ctx)
  expect(await notify('open', '出完了', '摘要')).toBe(true)
  expect(await notify('closed', '出完了', '摘要')).toBe(true)
  expect(await notify('gone', '出完了', '摘要')).toBe(false)
  expect(steer).toHaveBeenCalledTimes(2)
  expect(steer.mock.calls[0]?.[0]).toMatchObject({ role: 'user', content: [{ type: 'text', text: '出完了' }],
    source: { kind: 'muse-asset-batch', form: 'notice', summary: '摘要' } })
})
