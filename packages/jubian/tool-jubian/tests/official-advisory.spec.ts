/** Private official previews must preserve the request and keep all local text inside the host. */
import { link, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { proposedPromptReview, savedShotReview } from '../src/official-advisory.ts'
import { previewOfficialDraft } from '../src/official-draft.ts'
import { resolvePromptRiskReview } from '../src/prompt-risk.ts'

const settings = resolvePromptRiskReview({ terms: ['甲甲', '标记词'], maxMatches: 2 })
const card = { prompt: '对白：小禾：标记词。@[书房](hidden-id)', storyboardId: 81, hasAudio: true }
const manifest = JSON.stringify({ items: [
  { name: '小禾', type: 'character' }, { name: '书房', type: 'scene', episodes: [2] },
] })

it('counts overlapping matches in quoted or negative text with original offsets and a single batch cap', () => {
  const args = { scriptId: 11, episodeId: 5, storyboards: [
    { modelConfig: { prompt: '🎬“甲甲甲”' } }, { modelConfig: { prompt: '不要标记词' } },
  ] }
  const base = previewOfficialDraft('create_storyboards', args)
  const reviewed = previewOfficialDraft('create_storyboards', args, settings)
  expect(base).not.toHaveProperty('prompt_risk_review')
  expect(reviewed).toMatchObject({ ...base, prompt_risk_review: {
    mode: 'advisory', source: 'proposed', checked: 2, unchecked: 0, total_matches: 3, truncated: true,
    matches: [{ item: 1, term_index: 0, offset: 3 }, { item: 1, term_index: 0, offset: 4 }],
  } })
  expect(JSON.stringify(reviewed)).not.toMatch(/甲甲|标记词|🎬/u)
})

it('distinguishes missing prompts from zero matches and uses a card ID only when known', () => {
  expect(previewOfficialDraft('create_storyboards', { scriptId: 1, episodeId: 2,
    storyboards: [{ sortOrder: 0 }, { modelConfig: { prompt: '海边' } }],
  }, settings)).toMatchObject({ prompt_risk_review: { checked: 1, unchecked: 1, total_matches: null } })
  expect(previewOfficialDraft('update_storyboard', { storyboardId: 81, modelConfig: { prompt: '海边' } }, settings))
    .toMatchObject({ prompt_risk_review: { checked: 1, total_matches: 0, truncated: false } })
  expect(previewOfficialDraft('generate_video', { storyboardIds: [81] }, settings)).not.toHaveProperty('prompt_risk_review')
  expect(proposedPromptReview(card, settings)).toMatchObject({
    prompt_risk_review: { matches: [{ item: 1, storyboard_id: 81, term_index: 1 }] },
  })
})

it('never assumes a matching voice, treats a missing display number as unknown and omits manifest content', async () => {
  const root = await mkdtemp(join(tmpdir(), 'review-'))
  try {
    await writeFile(join(root, 'assets_manifest.json'), manifest)
    const result = await savedShotReview([card, { ...card, storyboardId: 82, episodeNumber: 1 },
      { ...card, storyboardId: 83, prompt: '甲'.repeat(16_385) }], root, new AbortController().signal, settings)
    expect(result).toMatchObject({
      prompt_risk_review: { source: 'saved', checked: 2, unchecked: 1, total_matches: null },
      storyboard_review: { mode: 'advisory', cards: [
        { storyboard_id: 81, voice_continuity_review: { status: 'voice_reference_present_unverified' },
          asset_reference_review: { unmentionedCount: 1, episodeChecked: false, offEpisodeCount: 0 } },
        { storyboard_id: 82, asset_reference_review: { episodeChecked: true, offEpisodeCount: 1 } },
        { storyboard_id: 83, status: 'not_checked' },
      ] },
    })
    expect(JSON.stringify(result)).not.toMatch(/小禾|书房|标记词|hidden-id|甲甲|assets_manifest/u)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it.each(['missing', 'invalid', 'oversize', 'hardlink', 'symlink'])('keeps a %s local manifest unavailable without interrupting other hints', async (mode) => {
  const root = await mkdtemp(join(tmpdir(), 'review-'))
  try {
    const path = join(root, 'assets_manifest.json')
    const other = join(root, 'another.json')
    await writeFile(other, manifest)
    if (mode === 'invalid') await writeFile(path, '{')
    if (mode === 'oversize') await writeFile(path, manifest + ' '.repeat(1_048_576))
    if (mode === 'symlink') await symlink(root, path, 'junction')
    if (mode === 'hardlink') await link(other, path)
    const result = await savedShotReview([card], root, new AbortController().signal, settings)
    expect(result).toMatchObject({
      prompt_risk_review: { total_matches: 1 },
      storyboard_review: { cards: [{ asset_reference_review: { status: 'manifest_unavailable', episodeChecked: false } }] },
    })
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('honours revocation during optional advice', async () => {
  const controller = new AbortController()
  controller.abort()
  await expect(savedShotReview([card], '', controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
})
