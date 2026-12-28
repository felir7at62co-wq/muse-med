/** Verify fresh, project-scoped lookups and exact outgoing fields using synthetic read-only responses. */
import { describe, expect, it, vi } from 'vitest'
import { buildOfficialChangeRequest, prepareOfficialChange, verifyOfficialTarget } from '../src/official-change.ts'
import { OfficialMcpError } from '../src/official-transport.ts'

const settings = { standardId: 44, genType: 3, duration: 45, genNum: 1, ratio: '9:16', resolution: '480p' }
const config = {
  ...settings, platformId: 'SAMPLE', modelId: 'model-1.5', modelGenerationTypeId: 12, videoStandardId: 14,
  backupModelIds: [], prompt: '旧内容',
}
const shot = { scriptId: 3, episodeId: 7, storyboardId: 5, storyboardName: '示例分镜', sortOrder: 10,
  modelConfig: JSON.stringify(config), materials: [{ storyboardMaterialId: 301, materialType: 'image' }] }
const cards = { total: 1, storyboards: [shot] }
const url = 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/material/one.png'
const url2 = 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/material/two.jpg'
const version = { assetMaterialId: 52, assetUrl: url, hsAssetStatus: 'Active', extAssetStatus: 'Active' }
const asset = { scriptId: 3, assetId: 51, assetType: 1, materials: [version] }
const other = { ...asset, assetId: 71, materials: [{ ...version, assetMaterialId: 91, assetUrl: url2 }] }
const assets = { source: 'script', total: 2, pageNum: 1, pageSize: 50, assets: [asset, other] }
const episodes = { total: 1, scriptId: 3, episodes: [{ episodeId: 7, episodeCount: 1 }] }
const image = { scene: 'workflow', scriptId: 3, standardId: 77, assetName: '素材', assetType: 2,
  ratio: '9:16', resolution: '2K', prompt: '仅此版本' }
const reference = prepareOfficialChange('generate_image', { ...image, referenceAssetMaterialIds: [91, 52] })
const append = prepareOfficialChange('add_storyboard_materials', {
  scriptId: 3, storyboardId: 5, materials: [{ assetMaterialId: 52 }],
})
const prompt = '@[图片1 示例]  转身'
const edit = prepareOfficialChange('update_storyboard', { scriptId: 3, storyboardId: 5, modelConfig: { prompt } })
const create = prepareOfficialChange('create_storyboards', { scriptId: 3, episodeId: 7, storyboards: [{ storyboardName: '新卡' }] })
const batch = prepareOfficialChange('batch_update_storyboard_model', { ...settings, scriptId: 3, storyboardIds: [5, 6] })
const deny = { code: 'JUBIAN_MCP_TARGET_UNVERIFIED' }
const changed = { code: 'JUBIAN_MCP_TARGET_CHANGED' }
type Request = { name: string; args: Readonly<Record<string, unknown>> }

function reader(replacements: Record<string, unknown> = {}) {
  return vi.fn(async ({ name, args }: Request): Promise<unknown> => {
    if (Object.hasOwn(replacements, name)) return replacements[name]
    switch (name) {
      case 'get_script_detail': return { projectId: 3 }
      case 'list_episodes': return episodes
      case 'list_storyboards': return args.storyboardId === 6 ? { total: 1, storyboards: [{ ...shot, storyboardId: 6 }] } : cards
      case 'list_assets': return assets
      default: throw new Error('Unexpected lookup')
    }
  })
}

describe('target verification and request assembly', () => {
  // The catalogue omits items. The wrapper's Array<string> display does not describe the accepted JSON.
  // Recorded successful batch configuration and video submission both carried numeric storyboardIds.
  it('serializes positive numeric storyboard IDs for both operations and no undeclared batch scriptId', async () => {
    const read = reader()
    const video = prepareOfficialChange('generate_video', { scriptId: 3, storyboardIds: [5, 6] })
    const approved = await verifyOfficialTarget(batch, read)
    const batchWire = await buildOfficialChangeRequest(batch, read, approved)
    const videoWire = await buildOfficialChangeRequest(video, read)
    expect(JSON.stringify(batchWire.args)).toContain('"storyboardIds":[5,6]')
    expect(JSON.stringify(videoWire.args)).toContain('"storyboardIds":[5,6]')
    expect(batchWire.args).not.toHaveProperty('scriptId')
    expect(videoWire.args).toHaveProperty('scriptId', 3)
  })

  it('binds creation to the exact project and request without querying a prior project', async () => {
    const args = { scriptName: '项目', scriptStyle: 0, episodeCount: 0, storyboardCountPerEpisode: 0 }
    const item = prepareOfficialChange('create_workflow_project', args)
    const read = reader()
    const digest = await verifyOfficialTarget(item, read)
    expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/u)
    expect(await buildOfficialChangeRequest(item, read, digest)).toEqual({ name: item.name, args })
    const change = prepareOfficialChange(item.name, { ...args, scriptName: '其他项目' })
    await expect(buildOfficialChangeRequest(change, read, digest)).rejects.toMatchObject(changed)
    await expect(buildOfficialChangeRequest(change, read)).rejects.toMatchObject(deny)
    expect(read).not.toHaveBeenCalled()
  })

  it('scopes each card to the episode, verifies prior sort positions and sends objects, never JSON strings', async () => {
    const read = reader()
    const digest = await verifyOfficialTarget(create, read)
    const result = await buildOfficialChangeRequest(create, read, digest)
    expect(result).toEqual({ name: create.name, args: create.args })
    expect(read.mock.calls.map(([request]) => request)).toEqual(Array.from({ length: 2 }, () => [
      { name: 'get_script_detail', args: { scriptId: 3 } },
      { name: 'list_episodes', args: { scriptId: 3, pageNum: 1, pageSize: 50 } },
      { name: 'list_storyboards', args: { scriptId: 3, episodeId: 7 } },
    ]).flat())
    const collision = prepareOfficialChange(create.name, { ...create.args, storyboards: [{ sortOrder: 10 }] })
    await expect(verifyOfficialTarget(collision, read)).rejects.toMatchObject(deny)
    const empty = reader({ list_storyboards: { total: 0, storyboards: [] } })
    await expect(buildOfficialChangeRequest(create, empty, digest)).rejects.toMatchObject(changed)
  })

  it.each([
    { get_script_detail: { scriptId: 3, projectId: 4 } }, { get_script_detail: { scriptId: 3, success: false } },
    { get_script_detail: { scriptId: 3, canWrite: false } }, { get_script_detail: { scriptId: 3, readOnly: true } },
    { list_episodes: { ...episodes, scriptId: 6 } }, { list_episodes: { ...episodes, episodes: [{ episodeId: 90 }] } },
    { list_episodes: { ...episodes, total: 2 } }, { list_episodes: { ...episodes, pageNum: 2 } },
    { list_storyboards: { ...cards, storyboards: [{ ...shot, episodeId: 8 }] } },
    { list_storyboards: { ...cards, storyboards: [{ ...shot, scriptId: 9 }] } },
  ])('rejects missing, conflicting or incomplete episode evidence %#', async (replacement) => {
    await expect(verifyOfficialTarget(create, reader(replacement))).rejects.toMatchObject(deny)
  })

  it('preserves the saved configuration during a prompt-only edit and sends no private text in the preflight reads', async () => {
    const read = reader()
    const digest = await verifyOfficialTarget(edit, read)
    const request = await buildOfficialChangeRequest(edit, read, digest)
    expect(request).toEqual({ name: edit.name, args: { scriptId: 3, storyboardId: 5, modelConfig: { ...config, prompt } } })
    expect(JSON.stringify(read.mock.calls)).not.toMatch(/旧内容|转身|https:/u)
    const changedCard = { ...shot, modelConfig: { ...config, duration: 30 } }
    const reread = reader({ list_storyboards: { total: 1, storyboards: [changedCard] } })
    await expect(buildOfficialChangeRequest(edit, reread, digest)).rejects.toMatchObject(changed)
    const rename = prepareOfficialChange(edit.name, { scriptId: 3, storyboardId: 5, storyboardName: '改名' })
    const renameDigest = await verifyOfficialTarget(rename, read)
    expect(await buildOfficialChangeRequest(rename, read, renameDigest)).toEqual({ name: rename.name, args: rename.args })
  })

  it.each([
    { modelConfig: { ...config, backupModelIds: [99] } }, { modelConfig: { ...config, unknownField: 'secret' } },
    { modelConfig: { ...config, modelId: 'https://example.invalid/secret' } }, { modelConfig: '{secret' },
    { materials: [] }, { materials: [{ materialType: 'image', scriptId: 4 }] }, { scriptId: 33 },
    { storyboardId: 55 }, { success: false }, { materials: [{ materialType: 'audio' }] },
  ])('rejects an unverifiable prompt update %#', async (fields) => {
    const read = reader({ list_storyboards: { total: 1, storyboards: [{ ...shot, ...fields }] } })
    await expect(verifyOfficialTarget(edit, read)).rejects.toMatchObject(deny)
  })

  it.each(['@[图片2 示例]', '@[图片0]', '@[图片1', '@[未知1]', '@[图片1] @[音频1]'])('requires a live material for %s', async (value) => {
    const proposal = prepareOfficialChange(edit.name, { ...edit.args, modelConfig: { prompt: value } })
    await expect(verifyOfficialTarget(proposal, reader())).rejects.toMatchObject(deny)
  })

  it('checks every batch member and removes only the local scriptId from the provider request', async () => {
    const read = reader()
    const digest = await verifyOfficialTarget(batch, read)
    const request = await buildOfficialChangeRequest(batch, read, digest)
    expect(request.args).toEqual({ ...settings, storyboardIds: [5, 6] })
    expect(read.mock.calls.map(([req]) => req.args.storyboardId)).toEqual([undefined, 5, 6, undefined, 5, 6])
    await expect(verifyOfficialTarget(batch, reader({ list_storyboards: cards }))).rejects.toMatchObject(deny)
  })

  it('resolves asset versions for the selected project but sends only version IDs when adding materials', async () => {
    const read = reader()
    const digest = await verifyOfficialTarget(append, read)
    expect(await buildOfficialChangeRequest(append, read, digest)).toEqual({
      name: 'add_storyboard_materials', args: { storyboardId: 5, materials: [{ assetMaterialId: 52 }] },
    })
    const swapped = reader({ list_assets: { ...assets, total: 1, assets: [{ ...asset, materials: [{ ...version, assetUrl: url2 }] }] } })
    await expect(buildOfficialChangeRequest(append, swapped, digest)).rejects.toMatchObject(changed)
    const existing = { ...shot, materials: [{ assetMaterialId: 52 }] }
    const occupied = reader({ list_storyboards: { total: 1, storyboards: [existing] } })
    await expect(verifyOfficialTarget(append, occupied)).rejects.toMatchObject(deny)
  })

  it('leaves paid target and tariff verification to the separate generation estimate', async () => {
    const read = reader()
    const video = prepareOfficialChange('generate_video', { scriptId: 3, storyboardIds: [6, 5] })
    await expect(verifyOfficialTarget(video, read)).rejects.toMatchObject(deny)
    expect(await buildOfficialChangeRequest(video, read)).toEqual({ name: video.name, args: video.args })
    expect(await buildOfficialChangeRequest(prepareOfficialChange('generate_image', image), read)).toEqual({ name: 'generate_image', args: image })
    expect(read).not.toHaveBeenCalled()
  })

  it('stops at a failed read and discards private diagnostics', async () => {
    const read = reader()
    read.mockRejectedValueOnce(new OfficialMcpError('JUBIAN_MCP_RATE_LIMIT'))
    await expect(verifyOfficialTarget(edit, read)).rejects.toMatchObject({ code: 'JUBIAN_MCP_RATE_LIMIT' })
    expect(read).toHaveBeenCalledTimes(1)
    read.mockRejectedValueOnce(new Error('untrusted_private_value'))
    await expect(verifyOfficialTarget(edit, read)).rejects.not.toThrow(/untrusted_private_value/u)
    expect(read).toHaveBeenCalledTimes(2)
    read.mockRejectedValueOnce(new DOMException('private', 'AbortError'))
    await expect(verifyOfficialTarget(edit, read)).rejects.toMatchObject({ name: 'AbortError', code: 'ABORTED' })
    expect(read).toHaveBeenCalledTimes(3)
  })
})

describe('project-only reference image resolution', () => {
  it('uses ordered version links across bounded pages without forwarding model URLs or the parent preview', async () => {
    const read = reader()
    read.mockResolvedValueOnce({ ...assets, pageSize: 1, assets: [{ ...asset, url: 'https://example.invalid/parent' }] })
      .mockResolvedValueOnce({ ...assets, pageSize: 1, pageNum: 2, assets: [other] })
    const result = await buildOfficialChangeRequest(reference, read)
    const { referenceDigest, ...wire } = result
    expect(wire).toEqual({ name: 'generate_image', args: { ...image, imageUrls: [url2, url] } })
    expect(referenceDigest).toMatch(/^sha256:[0-9a-f]{64}$/u)
    expect(read.mock.calls.map(([request]) => request)).toEqual([1, 2].map(pageNum => ({
      name: 'list_assets', args: { scriptId: 3, source: 'script', pageNum, pageSize: 50 },
    })))
  })

  it('binds the version to the same parent and purpose even if the provider reuses the file', async () => {
    const original = await buildOfficialChangeRequest(reference, reader())
    for (const replacement of [{ ...asset, assetType: 2 }, { ...asset, assetId: 88 }]) {
      const changed = await buildOfficialChangeRequest(reference, reader({ list_assets: { ...assets, assets: [replacement, other] } }))
      expect(changed.args).toEqual(original.args)
      expect(changed.referenceDigest).not.toBe(original.referenceDigest)
    }
  })

  it.each([
    { source: 'library' }, { total: 3 }, { pageNum: 5 }, { assets: [asset, { ...other, scriptId: 4 }] },
    { assets: [{ ...asset, materials: [{ ...version, assetMaterialId: 42 }] }, other] },
    { assets: [{ ...asset, materials: [version, version] }, other] },
    { assets: [{ ...asset, assetType: 4 }, other] }, { assets: [{ ...asset, authorized: false }, other] },
    { assets: [asset, { ...other, portraitAuthorized: false }] }, { assets: [asset, { ...other, assetStatus: 'failed' }] },
  ])('rejects unrelated, ambiguous or denied parent assets %#', async (patch) => {
    await expect(buildOfficialChangeRequest(reference, reader({ list_assets: { ...assets, ...patch } }))).rejects.toThrow()
  })

  it.each([
    { authorizationStatus: 'pending' }, { voiceAuthorized: false }, { portraitAuthorized: false }, { assetStatus: 'failed' },
    { extAssetStatus: 'Inactive' }, { hsAssetStatus: 'Rejected' }, { assetId: 91 }, { success: false },
    { materialType: 'audio' }, { scriptId: 6 }, { assetUrl: undefined }, { assetUrl: 'https://example.invalid/one.png' },
    { assetUrl: url + '?token=secret' }, { assetUrl: url + '#fragment' }, { assetUrl: url.replace('https:', 'http:') },
    { assetUrl: url.replace('https://', 'https://user:secret@') }, { assetUrl: url.replace('one.png', '../one.png') },
    { assetUrl: url.replace('one.png', 'one.mp4') }, { assetUrl: url.replace('one.png', 'one%2Ftwo.png') },
    { assetUrl: url2 },
  ])('rejects invalid version identity, access or URL %#', async (patch) => {
    const result = { ...assets, assets: [{ ...asset, materials: [{ ...version, ...patch }] }, other] }
    await expect(buildOfficialChangeRequest(reference, reader({ list_assets: result }))).rejects.toThrow()
  })
})
