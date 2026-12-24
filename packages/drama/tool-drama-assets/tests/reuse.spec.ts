/** Read-only centralized reuse planning, preserving cards and rejecting unsafe mappings. */
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { reusePreview } from '../src/reuse.ts'
import { character, scene, voice, limits, edit, tree } from './matching-fixture.ts'
import { card, image, mapping, reuseProject, reuseProvider } from './reuse-fixture.ts'
import type { MatchRequirement } from '../src/matching.ts'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })
async function project(reqs?: MatchRequirement[], shots = [mapping()]): Promise<string> {
  const root = await reuseProject(reqs, shots)
  roots.push(root)
  return root
}

it('centralizes character, scene and recognized voice without authorizing any binding', async () => {
  const root = await project(), mock = reuseProvider(), before = await tree(root)
  const result = await reusePreview(mock.client, root, 'requirements.json', undefined, limits)
  expect(result.status).toBe('reuse_ready')
  expect(result.groups.map(group => group.kind)).toEqual(['character', 'scene', 'voice'])
  expect(result.groups.every(group => group.approval_required)).toBe(true)
  expect(result).toMatchObject({ apply_allowed: false, paid_requests: 0, remote_writes: 0, local_writes: 0 })
  expect(await tree(root)).toEqual(before)
  expect(mock.calls.every(call => call.method === 'GET')).toBe(true)
})

it('groups voice requirements by character and exact period even when both periods share current metadata', async () => {
  const root = await project([{ ...voice, id: 'child-1', voice_period_id: 'child' },
    { ...voice, id: 'child-2', voice_period_id: 'child' }, { ...voice, id: 'adult-1', voice_period_id: 'adult' }])
  await edit(root, 'project_config.json', (doc) => {
    const row = doc.project_bible.characters[0]
    if (!row) throw new Error('Missing character fixture')
    row.voice_profiles = ['child', 'adult'].map(period => ({ ...row.voice_profile, voice_period_id: period }))
  })
  await edit(root, 'audio/voice-references/manifest.json', (doc) => {
    const sample = doc.samples[0]
    if (!sample) throw new Error('Missing voice fixture')
    doc.samples = ['child', 'adult'].map(period => ({ ...sample, voice_period_id: period }))
  })
  const result = await reusePreview(reuseProvider().client, root, 'requirements.json', undefined, limits)
  expect(result.status).toBe('reuse_ready')
  expect(result.groups).toHaveLength(2)
  expect(result.groups[0]).toMatchObject({ identity: 'lu', voice_period_id: 'child', requirement_ids: ['child-1', 'child-2'] })
  expect(result.groups[1]).toMatchObject({ identity: 'lu', voice_period_id: 'adult', requirement_ids: ['adult-1'] })
  expect(result.groups[0]?.fingerprint).not.toBe(result.groups[1]?.fingerprint)
})

it('shares one identity-and-state group across requirements and multiple shots', async () => {
  const root = await project([character, { ...character, id: 'char-2' }], [mapping(), mapping(902, 'char-2')])
  const mock = reuseProvider()
  const result = await reusePreview(mock.client, root, 'requirements.json', 'reuse.json', limits)
  expect(result.status, JSON.stringify(result)).toBe('reuse_ready')
  expect(result.groups).toHaveLength(1)
  expect(result.groups[0]?.requirement_ids).toEqual(['char-1', 'char-2'])
  expect(result.shots.map(shot => shot.status)).toEqual(['awaiting_confirmation', 'awaiting_confirmation'])
  expect(result.shots.every(shot => !shot.apply_allowed)).toBe(true)
  expect(result.shots[0]?.selections).toEqual([{ material_key: 'lead', asset_id: 11 }, { material_key: 'bg', asset_id: 12 }])
  expect(mock.calls.filter(call => call.method !== 'GET')).toHaveLength(0)
})
it('groups stable-only character requirements and keeps identity namespaces distinct', async () => {
  const stable = { ...character, stable_id: 'lu-office' }
  delete stable.character_id
  const root = await project([stable, { ...stable, id: 'char-2' }, { ...character, id: 'char-3' }])
  const result = await reusePreview(reuseProvider().client, root, 'requirements.json', undefined, limits)
  expect(result.groups).toHaveLength(2)
  expect(result.groups[0]).toMatchObject({ identity: 'lu-office', status: 'reuse_ready', requirement_ids: ['char-1', 'char-2'] })
  expect(result.groups[1]).toMatchObject({ identity: 'lu', status: 'reuse_ready' })
})
it('blocks an image binding aimed at an audio marker instead of declaring the card bound', async () => {
  const shot = mapping()
  const binding = shot.bindings[0]
  if (!binding) throw new Error('Missing fixture binding')
  binding.material_key = 'voice'
  const root = await project([character], [shot]), original = card()
  original.modelConfig = { prompt: '@[阿舟](lead)走进@[大厅](bg)，@[阿舟](voice)' }
  original.storyboardMaterialList = [
    image(11, 'lead', '陆沉舟（职场装）', 'https://example.invalid/lu.png', 1),
    image(12, 'bg', '大厅', 'https://example.invalid/lobby.png', 2),
    { materialKey: 'voice', materialType: 'audio', materialUrl: 'https://example.invalid/lu.wav', sortOrder: 1 },
  ]
  const before = JSON.stringify(original), mock = reuseProvider({ cards: [original] })
  const result = await reusePreview(mock.client, root, 'requirements.json', 'reuse.json', limits)
  expect(result.shots[0]).toMatchObject({ status: 'blocked', reason_codes: ['IMAGE_MAPPING_TARGETS_AUDIO'], selections: [] })
  expect(result.status).toBe('blocked')
  expect(JSON.stringify(original)).toBe(before)
  expect(mock.calls.every(call => call.method === 'GET')).toBe(true)
})

it('keeps distinct costume or identity-state requirements separate', async () => {
  const root = await project([character, { ...character, id: 'pregnant', state_or_costume: '孕期；便服' }])
  const result = await reusePreview(reuseProvider().client, root, 'requirements.json', undefined, limits)
  expect(result.groups).toHaveLength(2)
  expect(result.groups.map(group => group.status)).toEqual(['reuse_ready', 'needs_review'])
})

it('never merges unverified same-name people into one reusable identity', async () => {
  const req = { ...character }; delete req.character_id
  const root = await project([req, { ...req, id: 'same-name' }])
  const result = await reusePreview(reuseProvider().client, root, 'requirements.json', undefined, limits)
  expect(result.groups).toHaveLength(2)
  expect(result.groups.every(group => group.status === 'needs_review')).toBe(true)
})

it('presents conflicting scene conditions for review, without reading or binding cards', async () => {
  const root = await project([{ ...scene, conditions: ['室外'] }], [mapping(901, 'scene-1')])
  const mock = reuseProvider()
  const result = await reusePreview(mock.client, root, 'requirements.json', 'reuse.json', limits)
  expect(result.groups[0]?.status).toBe('needs_review')
  expect(result.shots[0]?.reason_codes).toEqual(['RELATION_NOT_REUSE_READY'])
  expect(mock.calls.some(call => call.path.includes('/storyboard/'))).toBe(false)
})

it('keeps missing candidates distinct from incomplete provider reads', async () => {
  const root = await project([{ ...scene, name: '不存在的场景', stable_id: 'unknown' }])
  const absent = await reusePreview(reuseProvider().client, root, 'requirements.json', undefined, limits)
  expect(absent.status).toBe('missing')
  const failed = await reusePreview(reuseProvider({ page: () => { throw new Error('read failed') } }).client, root, 'requirements.json', undefined, limits)
  expect(failed.status).toBe('blocked')
  expect(failed.groups.some(group => group.status === 'missing')).toBe(false)
})

it('blocks incomplete pagination instead of preparing any binding plan', async () => {
  const root = await project()
  const mock = reuseProvider({ page: (_kind, _page, data) => ({ ...data, total: 999 }) })
  const result = await reusePreview(mock.client, root, 'requirements.json', 'reuse.json', { ...limits, pageLimit: 1 })
  expect(result.status).toBe('blocked')
  expect(result.shots).toEqual([])
  expect(mock.calls.some(call => call.method !== 'GET')).toBe(false)
})

it('changes fingerprints when asset version evidence changes', async () => {
  const root = await project()
  const first = await reusePreview(reuseProvider().client, root, 'requirements.json', 'reuse.json', limits)
  const changed = await reusePreview(reuseProvider({ parent: (_id, row) => ({ ...row, updateTime: 'version-2' }) }).client, root, 'requirements.json', 'reuse.json', limits)
  expect(changed.fingerprint).not.toBe(first.fingerprint)
  expect(changed.groups[0]?.fingerprint).not.toBe(first.groups[0]?.fingerprint)
  expect(changed.apply_allowed).toBe(false)
})

it('changes fingerprints when the applicable source-backed identity state changes', async () => {
  const root = await project()
  const first = await reusePreview(reuseProvider().client, root, 'requirements.json', undefined, limits)
  await edit(root, 'assets_manifest.json', (document) => { const row = document.items[0]; if (!row) throw new Error('missing fixture'); row.state_or_costume = '孕期；便服' })
  const changed = await reusePreview(reuseProvider().client, root, 'requirements.json', undefined, limits)
  expect(changed.fingerprint).not.toBe(first.fingerprint)
  expect(changed.groups[0]?.status).toBe('needs_review')
})

it('blocks a stale original-source SHA before any card query', async () => {
  const root = await project(), mock = reuseProvider()
  await writeFile(join(root, 'episode.txt'), 'changed source')
  const result = await reusePreview(mock.client, root, 'requirements.json', 'reuse.json', limits)
  expect(result.status).toBe('blocked')
  expect(mock.calls).toHaveLength(0)
})

it('blocks source changes while reading cards and clears proposed selections', async () => {
  const root = await project()
  const mock = reuseProvider({ onCard: async (_id, row) => { await writeFile(join(root, 'episode.txt'), 'changed during card query'); return row } })
  const result = await reusePreview(mock.client, root, 'requirements.json', 'reuse.json', limits)
  expect(result.status).toBe('blocked')
  expect(result.shots[0]?.selections).toEqual([])
})

it.each(['approved', 'approval_id', 'confirmation'])('rejects Agent-supplied %s authority in the mapping file', async (key) => {
  const root = await project()
  await writeFile(join(root, 'reuse.json'), JSON.stringify({ version: 1, shots: [mapping()], [key]: true }))
  const result = await reusePreview(reuseProvider().client, root, 'requirements.json', 'reuse.json', limits)
  expect(result.status).toBe('blocked')
  expect(result.issues[0]?.code).toBe('INVALID_REUSE_PLAN')
})

it('preserves unrelated images, reference audio, prompt, model and provider fields', async () => {
  const root = await project(), original = card(), before = JSON.stringify(original)
  const result = await reusePreview(reuseProvider({ cards: [original] }).client, root, 'requirements.json', 'reuse.json', limits)
  expect(result.shots[0]?.status).toBe('awaiting_confirmation')
  expect(result.shots[0]?.before_sha256).toMatch(/^[a-f0-9]{64}$/)
  expect(result.shots[0]?.after_sha256).toMatch(/^[a-f0-9]{64}$/)
  expect(JSON.stringify(original)).toBe(before)
})

it.each([
  { order: ['lead', 'voice', 'bg'] },
  { order: ['bg', 'lead', 'voice'] },
  { order: ['voice', 'bg', 'lead'] },
])('preserves unselected material identities when physical order is $order', async ({ order }) => {
  const root = await project(), original = card()
  const materials = original.storyboardMaterialList
  if (!Array.isArray(materials)) throw new Error('Missing fixture materials')
  original.storyboardMaterialList = order.map(key => (materials as Record<string, unknown>[]).find(row => row.materialKey === key))
  const before = JSON.stringify(original), filesBefore = await tree(root)
  const mock = reuseProvider({ cards: [original] })
  const result = await reusePreview(mock.client, root, 'requirements.json', 'reuse.json', limits)
  expect(result.status).toBe('reuse_ready')
  expect(result.shots[0]).toMatchObject({ status: 'awaiting_confirmation', selections: [
    { material_key: 'lead', asset_id: 11 }, { material_key: 'bg', asset_id: 12 },
  ] })
  expect(result).toMatchObject({ apply_allowed: false, local_writes: 0, remote_writes: 0, paid_requests: 0 })
  expect(JSON.stringify(original)).toBe(before)
  expect(await tree(root)).toEqual(filesBefore)
  expect(mock.calls.every(call => call.method === 'GET')).toBe(true)
})

it('preserves unselected images and audio in an interleaved prompt and repeat preview', async () => {
  const root = await project(), original = card()
  original.modelConfig = { prompt: '@[阿舟](lead)说话，@[声线](voice)响起，进入@[大厅](bg)，@[阿舟](lead)停下。' }
  const materials = original.storyboardMaterialList
  if (!Array.isArray(materials)) throw new Error('Missing fixture materials')
  original.storyboardMaterialList = [materials[1], materials[0], materials[2]]
  const before = JSON.stringify(original), filesBefore = await tree(root)
  const mock = reuseProvider({ cards: [original] })
  const first = await reusePreview(mock.client, root, 'requirements.json', 'reuse.json', limits)
  const second = await reusePreview(mock.client, root, 'requirements.json', 'reuse.json', limits)
  expect(first.status).toBe('reuse_ready')
  expect(first.shots[0]).toMatchObject({ status: 'awaiting_confirmation', selections: [
    { material_key: 'lead', asset_id: 11 }, { material_key: 'bg', asset_id: 12 },
  ] })
  expect(second).toEqual(first)
  expect(JSON.stringify(original)).toBe(before)
  expect(await tree(root)).toEqual(filesBefore)
  expect(mock.calls.every(call => call.method === 'GET')).toBe(true)
})

it.each([
  { field: 'assetId', value: 'different-subject' },
  { field: 'materialAssetId', value: 99 },
  { field: 'materialUrl', value: 'https://example.invalid/different.png' },
  { field: 'materialType', value: 'audio' },
  { field: 'sortOrder', value: 7 },
])('refuses a real unselected material $field change instead of treating it as reorder', async ({ field, value }) => {
  const root = await project(), original = card()
  const background: Record<string, unknown> = image(12, 'bg', '大厅', 'https://example.invalid/lobby.png', 2)
  background[field] = value
  const materials = original.storyboardMaterialList
  if (!Array.isArray(materials)) throw new Error('Missing fixture materials')
  materials[1] = background
  const before = JSON.stringify(original), filesBefore = await tree(root)
  const mock = reuseProvider({ cards: [original] })
  const result = await reusePreview(mock.client, root, 'requirements.json', 'reuse.json', limits)
  expect(result.status).toBe('blocked')
  expect(result.shots[0]).toMatchObject({ status: 'blocked', selections: [], apply_allowed: false })
  expect(result).toMatchObject({ local_writes: 0, remote_writes: 0, paid_requests: 0 })
  expect(JSON.stringify(original)).toBe(before)
  expect(await tree(root)).toEqual(filesBefore)
  expect(mock.calls.every(call => call.method === 'GET')).toBe(true)
})

it.each(['no-key', 'unknown-key', 'duplicate-key'] as const)('rejects a %s request without selecting another key', async (kind) => {
  const root = await project(), shot = mapping()
  if (kind === 'no-key') shot.bindings = []
  else if (kind === 'unknown-key') shot.bindings[0]!.material_key = 'missing'
  else shot.bindings.push({ ...shot.bindings[0]! })
  await writeFile(join(root, 'reuse.json'), JSON.stringify({ version: 1, shots: [shot] }))
  const filesBefore = await tree(root), original = card(), before = JSON.stringify(original)
  const mock = reuseProvider({ cards: [original] })
  const result = await reusePreview(mock.client, root, 'requirements.json', 'reuse.json', limits)
  expect(result.status).toBe('blocked')
  expect(result.shots.every(row => row.selections.length === 0)).toBe(true)
  expect(result).toMatchObject({ apply_allowed: false, local_writes: 0, remote_writes: 0, paid_requests: 0 })
  expect(JSON.stringify(original)).toBe(before)
  expect(await tree(root)).toEqual(filesBefore)
  expect(mock.calls.every(call => call.method === 'GET')).toBe(true)
})

it.each([undefined, 'asset-12', '12'] as const)(
  'safely rejects an unchanged legacy image with non-numeric materialAssetId %s', async (parentId) => {
    const root = await project(), original = card()
    const background: Record<string, unknown> = image(12, 'bg', '大厅', 'https://example.invalid/lobby.png', 2)
    delete background.materialAssetId
    if (parentId !== undefined) background.materialAssetId = parentId
    const materials = original.storyboardMaterialList
    if (!Array.isArray(materials)) throw new Error('Missing fixture materials')
    materials[1] = background
    const before = JSON.stringify(original), filesBefore = await tree(root)
    const mock = reuseProvider({ cards: [original] })
    const result = await reusePreview(mock.client, root, 'requirements.json', 'reuse.json', limits)
    expect(result.status).toBe('blocked')
    expect(result.shots[0]).toMatchObject({
      status: 'blocked', reason_codes: ['UNMAPPED_MATERIAL'], selections: [], apply_allowed: false,
    })
    expect(result).toMatchObject({ apply_allowed: false, local_writes: 0, remote_writes: 0, paid_requests: 0 })
    expect(mock.calls.some(call => call.path.includes('/storyboard/'))).toBe(true)
    expect(mock.calls.every(call => call.method === 'GET')).toBe(true)
    expect(JSON.stringify(original)).toBe(before)
    expect(await tree(root)).toEqual(filesBefore)
  },
)

it('blocks plans that would reorder unrelated materials', async () => {
  const root = await project(), original = card()
  original.modelConfig = { prompt: '@[大厅](bg)中@[阿舟](lead)停下。@[声线](voice)' }
  const result = await reusePreview(reuseProvider({ cards: [original] }).client, root, 'requirements.json', 'reuse.json', limits)
  expect(result.shots[0]?.reason_codes).toEqual(['PRESERVATION_CONFLICT'])
})

it('blocks removing an unrelated material no longer present in the prompt', async () => {
  const root = await project(), original = card()
  original.modelConfig = { prompt: '@[阿舟](lead)停下。@[声线](voice)' }
  const result = await reusePreview(reuseProvider({ cards: [original] }).client, root, 'requirements.json', 'reuse.json', limits)
  expect(result.shots[0]?.reason_codes).toEqual(['PRESERVATION_CONFLICT'])
})

it('rejects cross-project and wrong-episode cards', async () => {
  const root = await project()
  for (const [change, code] of [[{ scriptId: 999 }, 'STORYBOARD_PROJECT_MISMATCH'], [{ episodeId: 99 }, 'STORYBOARD_EPISODE_MISMATCH']] as const) {
    const result = await reusePreview(reuseProvider({ cards: [{ ...card(), ...change }] }).client, root, 'requirements.json', 'reuse.json', limits)
    expect(result.shots[0]?.reason_codes).toEqual([code])
  }
})

it('rejects misleading prompt identities even when the material key is correct', async () => {
  const root = await project(), original = card()
  original.modelConfig = { prompt: '@[另一人](lead)走进@[大厅](bg)' }
  const result = await reusePreview(reuseProvider({ cards: [original] }).client, root, 'requirements.json', 'reuse.json', limits)
  expect(result.shots[0]?.reason_codes).toEqual(['PROMPT_IDENTITY_MISMATCH'])
})

it('stops on the first failed card, leaving later cards unqueried and all writes at zero', async () => {
  const root = await project(undefined, [mapping(), mapping(902), mapping(903)])
  const mock = reuseProvider({ onCard: (id, row) => { if (id === 902) throw new Error('partial read failure'); return row } })
  const result = await reusePreview(mock.client, root, 'requirements.json', 'reuse.json', limits)
  expect(result.shots.map(shot => shot.status)).toEqual(['awaiting_confirmation', 'blocked'])
  expect(result.issues[0]?.code).toBe('PLANNING_STOPPED')
  expect(mock.calls.some(call => call.path.endsWith('/903'))).toBe(false)
  expect(mock.calls.filter(call => call.method !== 'GET')).toHaveLength(0)
  expect(result.apply_allowed).toBe(false)
})

it('returns deterministic fingerprints on repeated previews without applying anything', async () => {
  const root = await project(), mock = reuseProvider(), before = await tree(root)
  const first = await reusePreview(mock.client, root, 'requirements.json', 'reuse.json', limits)
  const second = await reusePreview(mock.client, root, 'requirements.json', 'reuse.json', limits)
  expect(second).toEqual(first)
  expect(await tree(root)).toEqual(before)
  expect(mock.calls.every(call => call.method === 'GET')).toBe(true)
})

it('cannot use voice requirements to silently replace visual subjects', async () => {
  const root = await project([voice], [mapping(901, 'voice-1')])
  const result = await reusePreview(reuseProvider().client, root, 'requirements.json', 'reuse.json', limits)
  expect(result.groups[0]?.status).toBe('reuse_ready')
  expect(result.shots[0]?.reason_codes).toEqual(['REQUIREMENT_SCOPE_MISMATCH'])
})

it('rejects missing mapping files without inventing empty plans', async () => {
  const root = await project()
  const before = await readFile(join(root, 'assets_manifest.json'), 'utf8')
  const result = await reusePreview(reuseProvider().client, root, 'requirements.json', 'absent.json', limits)
  expect(result.status).toBe('blocked')
  expect(result.issues).not.toHaveLength(0)
  expect(await readFile(join(root, 'assets_manifest.json'), 'utf8')).toBe(before)
})

it.each(['missing', 'conflicting', 'matching'] as const)('recognizes an already bound card only when both reference sources match: %s', async (configState) => {
  const root = await project(), original = card()
  const materials = original.storyboardMaterialList
  if (!Array.isArray(materials)) throw new Error('Missing fixture materials')
  materials[0] = { materialKey: 'lead', materialAssetId: 11, assetId: 'asset-11', fileName: '陆沉舟（职场装）',
    materialType: 'image', materialUrl: 'https://example.invalid/lu.png', sortOrder: 1 }
  if (configState !== 'missing') {
    const config = original.modelConfig
    if (config === null || typeof config !== 'object' || Array.isArray(config)) throw new Error('Missing fixture model config')
    original.modelConfig = { ...config, materialList: materials.map((row: Record<string, unknown>) => {
      if (configState === 'conflicting' && row.materialKey === 'lead') return { ...row, materialAssetId: 99 }
      return { ...row }
    }) }
  }
  const before = JSON.stringify(original)
  const mock = reuseProvider({ cards: [original] })
  const result = await reusePreview(mock.client, root, 'requirements.json', 'reuse.json', limits)
  expect(result.shots[0]?.status).toBe(configState === 'matching' ? 'already_bound' : 'awaiting_confirmation')
  expect(JSON.stringify(original)).toBe(before)
  expect(result.shots[0]?.apply_allowed).toBe(false)
  expect(mock.calls.every(call => call.method === 'GET')).toBe(true)
})

it('blocks changing asset evidence between reads of one reusable identity', async () => {
  const root = await project([character, { ...character, id: 'repeat' }])
  let version = 0
  const mock = reuseProvider({ parent: (_id, row) => ({ ...row, version: ++version }) })
  const result = await reusePreview(mock.client, root, 'requirements.json', undefined, limits)
  expect(result.status).toBe('blocked')
  expect(result.issues[0]?.code).toBe('ASSET_VERSION_CHANGED')
})

it('blocks a foreign-project candidate before any storyboard plan is inspected', async () => {
  const root = await project()
  const mock = reuseProvider({ parent: (_id, row) => ({ ...row, scriptId: 999 }) })
  const result = await reusePreview(mock.client, root, 'requirements.json', 'reuse.json', limits)
  expect(result.status).toBe('blocked')
  expect(result.shots).toEqual([])
  expect(mock.calls.some(call => call.path.includes('/storyboard/'))).toBe(false)
})

function isMaterialList(value: unknown): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === 'object' && item !== null && !Array.isArray(item))
}

function adoptedCard(id: number) {
  const board = card(id)
  const materials = board.storyboardMaterialList
  const config = board.modelConfig
  if (!isMaterialList(materials) || !config || typeof config !== 'object') throw new Error('Missing fixture references')
  materials[0] = image(11, 'lead', '陆沉舟（职场装）', 'https://example.invalid/lu.png', 1)
  const saved = structuredClone(materials)
  board.modelConfig = { ...config, materialList: saved }
  return { board, saved }
}

async function inspectGuidance(root: string, cards: Record<string, unknown>[], withPlan = true) {
  const before = await tree(root), originals = structuredClone(cards)
  const mock = reuseProvider({ cards })
  const result = await reusePreview(mock.client, root, 'requirements.json', withPlan ? 'reuse.json' : undefined, limits)
  expect(result).toMatchObject({ read_only: true, apply_allowed: false, paid_requests: 0, local_writes: 0, remote_writes: 0 })
  expect(result.groups.every(group => group.approval_required)).toBe(true)
  expect(result.shots.every(shot => !shot.apply_allowed)).toBe(true)
  expect(result.next).toContain('apply_allowed=false')
  expect(mock.calls.every(call => call.method === 'GET')).toBe(true)
  expect(await tree(root)).toEqual(before)
  expect(cards).toEqual(originals)
  return result
}

it('keeps a current selection without another question or write, even on a repeated preview', async () => {
  const root = await project([character], [mapping(901), mapping(902)])
  const cards = [adoptedCard(901).board, adoptedCard(902).board]
  const result = await inspectGuidance(root, cards)
  expect(result.shots.map(shot => shot.status)).toEqual(['already_bound', 'already_bound'])
  expect(result.next).toContain('不重复确认或写入')
  expect(result.next).not.toMatch(/用户确认|select_assets|awaiting_confirmation|未映射/u)
  expect(await inspectGuidance(root, cards)).toEqual(result)
})

it.each(['identity', 'version', 'order', 'count'] as const)(
  'isolates a changed %s in a shared group instead of extending the first choice', async (change) => {
    const root = await project([character], [mapping(901), mapping(902)])
    const { board, saved } = adoptedCard(902)
    const lead = saved[0]
    if (!lead) throw new Error('Missing lead')
    if (change === 'identity') lead.materialAssetId = 99
    if (change === 'version') lead.assetId = 'asset-old'
    if (change === 'order') lead.sortOrder = 3
    if (change === 'count') saved.splice(0, 1)
    const result = await inspectGuidance(root, [adoptedCard(901).board, board])
    expect(result.groups).toHaveLength(1)
    expect(result.shots.map(shot => shot.status)).toEqual(['already_bound', 'awaiting_confirmation'])
    expect(result.next).toContain('不重复确认或写入')
    expect(result.next).toContain('仅核对分镜 902')
    expect(result.next).toContain('仅请本人决定未覆盖的差异')
    expect(result.next).not.toContain('901')
  },
)

it('does not transfer a decision to an unmapped requirement or a group-only preview', async () => {
  const root = await project([character, { ...character, id: 'another' }])
  const cards = [adoptedCard(901).board]
  const partial = await inspectGuidance(root, cards)
  expect(partial.groups).toHaveLength(1)
  expect(partial.next).toContain('未映射')
  const unplanned = await inspectGuidance(root, cards, false)
  expect(unplanned.shots).toEqual([])
  expect(unplanned.next).toContain('未映射')
  expect(unplanned.next).not.toMatch(/already_bound|不重复确认或写入|select_assets/u)
})

it('does not turn a different costume into consent to change a matching card', async () => {
  const root = await project([{ ...character, state_or_costume: '孕期；便服' }])
  const cards = [adoptedCard(901).board]
  const group = await inspectGuidance(root, cards, false)
  expect(group.status).toBe('needs_review')
  expect(group.next).toContain('先补证据')
  const blocked = await inspectGuidance(root, cards)
  expect(blocked.shots[0]?.reason_codes).toEqual(['RELATION_NOT_REUSE_READY'])
  expect(blocked.next).toContain('停止')
  expect(blocked.next).not.toMatch(/already_bound|select_assets|用户确认/u)
})

it.each([901, 902])('stops at the foreign card %i without assuming anything about later shots', async (foreign) => {
  const root = await project([character], [mapping(901), mapping(902), mapping(903)])
  const cards = [901, 902, 903].map(id => adoptedCard(id).board)
  for (const board of cards) if (board.id === foreign) board.scriptId = 999
  const result = await inspectGuidance(root, cards)
  expect(result.status).toBe('blocked')
  expect(result.shots.at(-1)).toMatchObject({ storyboard_id: foreign, reason_codes: ['STORYBOARD_PROJECT_MISMATCH'] })
  expect(result.shots.some(shot => shot.storyboard_id === 903)).toBe(false)
  expect(result.next).toContain('停止')
  expect(result.next).toContain('未检查')
  expect(result.next).not.toMatch(/用户确认|select_assets|仅核对分镜/u)
  expect(result.next.includes('不重复确认或写入')).toBe(foreign === 902)
})
