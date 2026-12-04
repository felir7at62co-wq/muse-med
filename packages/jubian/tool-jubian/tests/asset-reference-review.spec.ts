import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ASSET_REFERENCE_NOTES, assertAssetReferencesSettled, recordAssetReferenceNote,
  reviewAssetReferences } from '../src/asset-reference-review.ts'

async function project(manifest?: unknown, raw?: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'asset-reference-review-'))
  if (raw !== undefined) await writeFile(join(root, 'assets_manifest.json'), raw)
  else if (manifest !== undefined) await writeFile(join(root, 'assets_manifest.json'), `﻿${JSON.stringify(manifest)}`)
  return root
}

const manifest = { items: [
  { character_id: 'lu', type: 'character', name: '陆沉舟（职场装）', aliases: ['阿舟'], episodes: [1, 2] },
  { character_id: 'lu', type: 'character', name: '陆沉舟（睡衣）', episodes: ['all'] },
  { type: 'scene', name: '大厅', episodes: ['all'] },
  { type: 'scene', name: '天台', episodes: [5] },
  { type: 'scene', name: '书房' },
  { type: 'prop', name: '玉佩', episodes: [] },
  { type: 'character', name: '林', episodes: ['all'] },
  { type: 'character', name: '张三', aliases: [7, '三哥'], episodes: [9] },
  null, 'row', { type: 'scene' }, { name: '无类型' },
] }

describe('reviewAssetReferences', () => {
  it('lists registered assets named without a mention and scenes from other episodes', async () => {
    const root = await project(manifest)
    const review = await reviewAssetReferences(root,
      '@[大厅](hall) 阿舟推门进来，林看着玉佩。@[天台](roof) 书房里张三不在。', () => 2)
    expect(review.status).toBe('review')
    expect(review.unmentioned).toEqual([
      { name: '陆沉舟（职场装）', type: 'character', found: '阿舟' },
      { name: '书房', type: 'scene', found: '书房' },
      { name: '玉佩', type: 'prop', found: '玉佩' },
    ])
    expect(review.off_episode).toEqual([{ name: '天台', type: 'scene', episodes: [5] }])
    expect(review.message).toContain('不拦截')
  })

  it('treats any costume of a mentioned character as mentioned and accepts an unknown episode', async () => {
    const root = await project(manifest)
    const review = await reviewAssetReferences(root, '@[陆沉舟（睡衣）](lu) 陆沉舟在@[天台](roof)。三哥来了。', () => { throw Error('bad episode') })
    expect(review).toMatchObject({ status: 'review', off_episode: [] })
    expect(review.unmentioned).toEqual([{ name: '张三', type: 'character', found: '三哥' }])
  })

  it('reports ok when every named asset is mentioned', async () => {
    const root = await project(manifest)
    expect(await reviewAssetReferences(root, '@[大厅](hall) 空镜。', () => 1))
      .toMatchObject({ status: 'ok', unmentioned: [], off_episode: [] })
  })

  it('ignores a mentioned scene registered only without its name and an unregistered mention', async () => {
    const root = await project({ items: [{ type: 'scene', name: '天台', episodes: [5] }, { type: 'scene', name: '天台', episodes: [3] }] })
    expect(await reviewAssetReferences(root, '@[天台](roof) @[路人](x)', () => 3)).toMatchObject({ status: 'ok' })
    expect(await reviewAssetReferences(root, '@[天台](roof)', () => undefined)).toMatchObject({ status: 'ok' })
  })

  it.each([
    ['missing', undefined, undefined],
    ['malformed', undefined, '{'],
    ['without items', { rows: [] }, undefined],
    ['null', null, undefined],
  ])('reports an unavailable manifest when it is %s', async (_label, document, raw) => {
    const root = document === undefined && raw === undefined ? await project() : await project(document, raw)
    expect(await reviewAssetReferences(root, '阿舟', () => null)).toMatchObject({ status: 'manifest_unavailable', unmentioned: [], off_episode: [] })
  })
})

describe('assertAssetReferencesSettled', () => {
  async function notes(root: string, value: unknown, raw?: string): Promise<void> {
    await mkdir(join(root, 'video_tasks'), { recursive: true })
    await writeFile(join(root, ASSET_REFERENCE_NOTES), raw ?? `\uFEFF${JSON.stringify(value)}`)
  }

  const selected = (id: number, scriptId = 7241) => ({ scriptId,
    assetSummary: { orderedAssets: [{ materialKey: 'hall', materialAssetId: id }] } })
  const scene = (id: number, episodes: string[], extra: Record<string, unknown> = {}) => ({
    type: 'scene', name: '门厅', official: true, asset_confirmation: 'verified', review: 'approved',
    jubian_asset_id: id, episodes, ...extra,
  })
  const mention = '@[门厅](hall)'

  it('uses the selected parent for same-name scenes and only resumes the repaired card', async () => {
    const root = await project({ script_id: 7241, jubian_script_id: 7241, items: [
      scene(11, ['1-3']), scene(12, ['4-50']), scene(13, ['4-50']), scene(14, ['4-50'], { official: false })] })
    await notes(root, { 7: { 门厅: '旧版分镜说明已核对' } })
    expect(await reviewAssetReferences(root, mention, () => 4, selected(11))).toMatchObject({ status: 'review',
      off_episode: [{ bound_asset_id: 11, candidate_asset_ids: [12, 13] }] })
    const detail: unknown = expect.stringContaining('ASSET_REFERENCE_ID_CONFLICT')
    await expect(assertAssetReferencesSettled(root, 7, mention, () => 4, selected(11))).rejects.toMatchObject({ detail })
    await expect(assertAssetReferencesSettled(root, 8, mention, () => 50, selected(13))).resolves.toBeUndefined()
    await expect(assertAssetReferencesSettled(root, 7, mention, () => 4, selected(12))).resolves.toBeUndefined()
  })

  it('reconciles conflicting project identities before accepting IDs and preserves legacy name reminders', async () => {
    const rows = [scene(11, ['1-3']), scene(12, ['4-50'])]
    const other = await project({ script_id: 7241, jubian_script_id: 7315, items: rows })
    expect(await reviewAssetReferences(other, mention, () => 4, selected(11))).toMatchObject({ status: 'project_mismatch' })
    await expect(assertAssetReferencesSettled(other, 7, mention, () => 4, selected(11))).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    const legacy = await project({ items: rows })
    expect(await reviewAssetReferences(legacy, mention, () => 4, selected(11))).toMatchObject({ status: 'ok' })
    const root = await project({ script_id: 7241, items: [scene(11, ['1-3']), scene(11, ['4-50']),
      scene(12, ['4-50'], { review: 'pending' }), scene(13, ['4-50'], { asset_confirmation: 'pending' }),
      scene(0, ['4-50']), scene(14, ['4-50'], { jubian_asset_id: '14' }), scene(0.5, ['4-50'])] })
    expect(await reviewAssetReferences(root, mention, () => 4, selected(11))).toMatchObject({ status: 'ok' })
    expect(await reviewAssetReferences(root, '@[门厅](different-key)', () => 4, selected(11))).toMatchObject({ status: 'ok' })
  })

  it('passes a card without findings', async () => {
    const root = await project(manifest)
    await expect(assertAssetReferencesSettled(root, 7, '@[大厅](hall) 空镜。', () => 1)).resolves.toBeUndefined()
  })

  it.each([
    ['no notes file', undefined, undefined],
    ['malformed notes', undefined, '{'],
    ['an array', [], undefined],
    ['null', null, undefined],
    ['no entry for the card', { 8: { 玉佩: '仅为台词提及' } }, undefined],
    ['a non-object card entry', { 7: '理由' }, undefined],
    ['a placeholder reason', { 7: { 玉佩: 'ok', 天台: '' } }, undefined],
  ])('refuses before any paid request with %s', async (_label, value, raw) => {
    const root = await project(manifest)
    if (value !== undefined || raw !== undefined) await notes(root, value, raw)
    const detail: unknown = expect.stringMatching(/^ASSET_REFERENCE_UNSETTLED: 分镜 7 有未处理的资产提醒：玉佩、天台。没有发送 PUT/u)
    await expect(assertAssetReferencesSettled(root, 7, '林看着玉佩。@[天台](roof)', () => 2))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT', detail })
  })

  it('accepts a written reason for every finding', async () => {
    const root = await project(manifest)
    await notes(root, { 7: { 林: '只在台词里提到，不出镜', 玉佩: '道具已在画面描述里，无需参考图', 天台: '剧本第2集确实回到天台' } })
    await expect(assertAssetReferencesSettled(root, 7, '林看着玉佩。@[天台](roof)', () => 2)).resolves.toBeUndefined()
  })

  it('preserves historical P4/P6 and concurrent P1/P6 notes, including other assets on the same card', async () => {
    const root = await project({ items: [
      { type: 'character', name: '全剧｜角色｜蒋驰', aliases: ['蒋驰'] },
      { type: 'prop', name: '合同附件' },
    ] })
    const legacy = { 3083301: { '庄园客厅（日）': '第2集 P4 绑定的全剧日景与剧本核对一致' },
      3083303: { '庄园客厅（日）': '第2集 P6 绑定的全剧日景与剧本核对一致' } }
    await notes(root, legacy)
    const p1 = '下午裴砚辞让蒋驰备车。'
    const p6 = '裴砚辞独自翻看蒋驰送来的合同附件。'
    const review1 = await reviewAssetReferences(root, p1, () => 10)
    const review6 = await reviewAssetReferences(root, p6, () => 10)
    const character = '全剧｜角色｜蒋驰'
    const reason1 = '旁白只提到备车，蒋驰不出镜'
    const reason6 = '旁白提到合同经蒋驰送来，镜头只有裴砚辞'
    const propReason = '镜头强调裴砚辞的动作，附件无特写要求'
    expect(await Promise.all([
      recordAssetReferenceNote(root, 3083690, character, reason1, review1),
      recordAssetReferenceNote(root, 3202114, character, reason6, review6),
      recordAssetReferenceNote(root, 3202114, '合同附件', propReason, review6),
    ])).toEqual([true, true, true])
    const file = join(root, ASSET_REFERENCE_NOTES)
    const current = await readFile(file, 'utf8')
    expect(JSON.parse(current)).toEqual({ ...legacy,
      3083690: { [character]: reason1 }, 3202114: { [character]: reason6, 合同附件: propReason } })
    await expect(recordAssetReferenceNote(root, 3202114, character, reason6, review6, new AbortController().signal)).resolves.toBe(false)
    await expect(readFile(file, 'utf8')).resolves.toBe(current)
    await expect(assertAssetReferencesSettled(root, 3083690, p1, () => 10)).resolves.toBeUndefined()
    await expect(assertAssetReferencesSettled(root, 3202114, p6, () => 10)).resolves.toBeUndefined()
  })

  it('preserves an unreadable file and refuses to waive a confirmed wrong scene', async () => {
    const root = await project({ script_id: 7241, items: [scene(11, ['1-3']), scene(12, ['4-50']),
      { type: 'prop', name: '玉佩' }] })
    const review = await reviewAssetReferences(root, `${mention} 玉佩。`, () => 4, selected(11))
    const reason = '剧本并未要求该场景使用参考图'
    await expect(recordAssetReferenceNote(root, 7, '玉佩', '好', review)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    await expect(recordAssetReferenceNote(root, 7, '门厅', reason, review)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    await expect(readFile(join(root, ASSET_REFERENCE_NOTES), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    await notes(root, undefined, '{\u0000')
    await expect(recordAssetReferenceNote(root, 7, '玉佩', reason, review)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    await expect(readFile(join(root, ASSET_REFERENCE_NOTES), 'utf8')).resolves.toBe('{\u0000')
  })

  it('records a legacy off-episode reminder without treating a clear or hard-conflict review as evidence', async () => {
    const root = await project(manifest)
    await mkdir(join(root, 'video_tasks'))
    const clear = await reviewAssetReferences(root, '空镜。', () => 2)
    const reason = '本镜剧本明确回到天台，沿用已核对构图'
    await expect(recordAssetReferenceNote(root, 7, '天台', reason, clear)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    const legacy = await reviewAssetReferences(root, '@[天台](roof)', () => 2)
    const duplicate = { ...legacy, off_episode: [...legacy.off_episode,
      { name: '天台', type: 'scene', episodes: [5], bound_asset_id: 12 }] }
    await expect(recordAssetReferenceNote(root, 7, '天台', reason, duplicate)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    await expect(recordAssetReferenceNote(root, 7, '天台', reason, legacy)).resolves.toBe(true)
  })
})
