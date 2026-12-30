/** Count-only asset reminders for official storyboard prompts. */
import { describe, expect, it } from 'vitest'
import { officialAssetReview } from '../src/asset-reference-review.ts'

const items = [
  { type: 'character', character_id: 'lead', name: '小禾（常服）', aliases: ['阿禾'] },
  { type: 1, character_id: 'lead', name: '小禾（礼服）' },
  { type: 'scene', name: '大厅', episodes: ['全剧'] },
  { type: 2, name: '书房', episodes: ['02'] },
  { type: 'prop', name: '玉佩' },
]

describe('officialAssetReview', () => {
  it('recognizes a character across costumes, aliases, series scenes and padded episode numbers', () => {
    const prompt = '@[小禾（礼服）](lead) 从@[大厅](hall)离开，阿禾回到@[书房](study)。'
    expect(officialAssetReview({ items }, prompt, 2)).toStrictEqual({
      status: 'ok', unmentionedCount: 0, offEpisodeCount: 0, episodeChecked: true,
    })
  })

  it('counts each missing group once and skips plain names outside this episode', () => {
    expect(officialAssetReview({ items }, '小禾又叫阿禾。阿禾拿起玉佩，望向书房。', 1)).toStrictEqual({
      status: 'review', unmentionedCount: 2, offEpisodeCount: 0, episodeChecked: true,
    })
  })

  it('counts a repeated scene only once and accepts any applicable scene with the same name', () => {
    const prompt = '@[书房](first) 内 @[书房](second)'
    expect(officialAssetReview({ assets: items }, prompt, 1)).toStrictEqual({
      status: 'review', unmentionedCount: 0, offEpisodeCount: 1, episodeChecked: true,
    })
    const assets = [...items, { type: '场景', name: '书房', episodes: [1] }]
    expect(officialAssetReview({ assets }, prompt, 1)).toStrictEqual({
      status: 'ok', unmentionedCount: 0, offEpisodeCount: 0, episodeChecked: true,
    })
  })

  it.each([undefined, 0, -1, 2.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'keeps name checks without treating an episode ID as an ordinal when the supplied number is %s', (episode) => {
      expect(officialAssetReview({ items, episodeId: 7301 }, '@[书房](study) 中的阿禾。', episode)).toStrictEqual({
        status: 'review', unmentionedCount: 1, offEpisodeCount: 0, episodeChecked: false,
      })
    })

  it.each([undefined, null, '{', { items: {} }, { assets: null }])(
    'disables both checks for an unavailable manifest %j', (document) => {
      expect(officialAssetReview(document, '阿禾在@[书房](study)。', 1)).toStrictEqual({
        status: 'manifest_unavailable', unmentionedCount: 0, offEpisodeCount: 0, episodeChecked: false,
      })
    })

  it('cannot resolve numbered media references from the prompt alone', () => {
    expect(officialAssetReview({ items }, '@[图片1] 阿禾走进大厅。', 1)).toStrictEqual({
      status: 'review', unmentionedCount: 2, offEpisodeCount: 0, episodeChecked: true,
    })
  })

  it('returns only counts and flags when both findings contain private data', () => {
    const assets = [
      { name: '/private/local/portrait.png', type: '角色', aliases: ['画中人'] },
      { name: '秘室', type: '场景', episodes: [3], url: 'https://example.invalid/private' },
    ]
    const prompt = '私密台词 画中人 @[秘室](https://example.invalid/secret)'
    expect(officialAssetReview({ assets }, prompt, 1)).toStrictEqual({
      status: 'review', unmentionedCount: 1, offEpisodeCount: 1, episodeChecked: true,
    })
  })
})
