import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { reviewAssetReferences } from '../src/asset-reference-review.ts'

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
    const unknown = await reviewAssetReferences(root, '@[天台](roof)', () => undefined)
    expect(unknown).toMatchObject({ status: 'ok', off_episode: [] })
    expect(unknown.message).toContain('缺少卡片集号')
  })

  it('accepts zero-padded episode numbers and series scopes from the project manifest', async () => {
    const root = await project({ items: [
      { type: 'scene', name: '天台', episodes: ['02'] },
      { type: 'scene', name: '大厅', episodes: ['全剧'] },
    ] })
    const review = await reviewAssetReferences(root, '@[天台](roof) @[大厅](hall)', () => 2)
    expect(review).toMatchObject({ status: 'ok', off_episode: [] })
  })

  it('checks scene applicability in a legacy assets array', async () => {
    const root = await project({ assets: [{ type: '场景', name: '天台', episodes: ['05'] }] })
    const review = await reviewAssetReferences(root, '@[天台](roof)', () => 2)
    expect(review).toMatchObject({ status: 'review', off_episode: [{ name: '天台', type: '场景', episodes: ['05'] }] })
  })

  it('keeps an older custom asset kind available for mention review', async () => {
    const root = await project({ assets: [{ character_id: '', type: 'costume', name: '远山礼服', aliases: ['礼服'], episodes: [4] }] })
    const review = await reviewAssetReferences(root, '远山穿着礼服走进门。', () => 4)
    expect(review).toMatchObject({ status: 'review', unmentioned: [{ name: '远山礼服', type: 'costume', found: '礼服' }] })
    expect(await reviewAssetReferences(root, '@[远山礼服](dress)出现。', () => 4)).toMatchObject({ status: 'ok' })
  })

  it('groups a legacy actor’s costumes and checks a prop with the same name separately', async () => {
    const root = await project({ assets: [
      { type: 'virtual_actor', name: '小羽（夏装）' },
      { type: 'virtual_actor', name: '小羽（冬装）' },
      { type: 'prop', name: '小羽', aliases: ['手偶'] },
    ] })
    const review = await reviewAssetReferences(root, '@[小羽（冬装）](actor) 手偶在桌上。', () => 2)

    expect(review.unmentioned).toEqual([{ name: '小羽', type: 'prop', found: '手偶' }])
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
