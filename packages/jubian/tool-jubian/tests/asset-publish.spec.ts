/** Publishing an uploaded image makes a version storyboard cards and videos can use, the way 剧变's own asset page does. */
import { mkdir, mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { resolveMaterialChannelIds } from '@deepseek-ai/dsh-jubian-api'
import { assetMethod } from '../src/methods.ts'
import { bodyHash } from '../src/write.ts'
import { publishAssetMethod, publishImageAsset, resolveAssetPublishSettings, selectImageAssetVersion,
  type AssetPublishItem, type AssetPublishOptions, type AssetPublishRequest, type AssetVersionSelection } from '../src/asset-publish.ts'

vi.mock(import('@deepseek-ai/dsh-jubian-api'), async (importOriginal) => {
  const api = await importOriginal()
  return { ...api, resolveMaterialChannelIds: vi.fn(api.resolveMaterialChannelIds) }
})

type Row = Record<string, unknown>
const roots: string[] = []
const containing = (text: string): unknown => expect.stringContaining(text)
afterEach(async () => { await Promise.all(roots.splice(0).map(async (root) => { await rm(root, { recursive: true, force: true }) })) })

/** A small 剧变: assets, their versions, hosting review on read, and casting that moves the asset's image. */
function provider(options: {
  review?: 'active' | 'slow' | 'failed'
  castMovesAsset?: boolean
  listAsObject?: boolean
  beforeVersion?: (id: number) => Promise<void>
  afterCast?: (versions: Row[]) => void
} = {}) {
  const assets = new Map<number, Row>([[41, { id: 41, scriptId: 2708, assetType: 1, delFlag: '0', groupId: 'group-41', url: 'https://cdn.example/old.png' }]])
  const versions: Row[] = [{ id: 700, assetId: 41, scriptId: 2708, assetUrl: 'https://cdn.example/old.png', isUsed: 1, hsAssetStatus: 'Active', hsAssetId: 'hs-700' }]
  const calls: { method: string; path: string; body?: Row }[] = []
  let nextVersion = 900
  const reviewed = (row: Row): void => {
    if (row.hsAssetStatus !== 'Processing') return
    if (options.review === 'failed') row.hsAssetStatus = 'Failed'
    else if (options.review !== 'slow') { row.hsAssetStatus = 'Active'; row.hsAssetId = `hs-${String(row.id)}` }
  }
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    const path = url.pathname.replace('/prod-api', ''), method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Row : undefined
    calls.push({ method, path: `${path}${url.search}`, ...(body === undefined ? {} : { body }) })
    let data: unknown = null
    if (method === 'POST' && path === '/aigc/material') {
      const id = nextVersion++
      if (options.beforeVersion !== undefined) await options.beforeVersion(id)
      versions.push({ id, assetId: body?.assetId, scriptId: body?.scriptId, assetUrl: body?.assetUrl, isUsed: 0,
        hsAssetStatus: options.review === 'slow' ? null : 'Processing', hsAssetId: null })
    } else if (path === '/aigc/material/getGeneratedImageByAssetId') {
      const rows = versions.filter(row => row.assetId === Number(url.searchParams.get('assetId')))
      rows.forEach(reviewed)
      data = options.listAsObject === true ? { rows } : rows
    } else if (path.startsWith('/aigc/material/confirm/')) {
      const chosen = versions.find(row => row.id === Number(path.split('/').at(-1)))
      for (const row of versions) if (row.assetId === chosen?.assetId) row.isUsed = row === chosen ? 1 : 0
      const asset = assets.get(Number(chosen?.assetId))
      if (asset !== undefined && options.castMovesAsset !== false) asset.url = chosen?.assetUrl
      options.afterCast?.(versions)
    } else if (path === '/aigc/material/list') {
      data = { total: versions.length, rows: versions }
    } else if (path.startsWith('/aigc/asset/')) {
      data = assets.get(Number(path.split('/').at(-1))) ?? null
    }
    return Response.json({ code: 200, data })
  })
  return { assets, versions, calls, client: new JubianClient({ credential: async () => 'token', baseUrl: 'https://jubian.invalid/prod-api', fetch }) }
}

async function ledger(): Promise<JubianLedger> {
  const root = await mkdtemp(join(tmpdir(), 'jubian-publish-')); roots.push(root)
  return new JubianLedger({ root })
}

const options = (extra: Partial<AssetPublishOptions> = {}): AssetPublishOptions => ({ scan: { pageSize: 10, pageLimit: 1 },
  inventory: { pageSize: 100, pageLimit: 1 }, waitMs: 2_000, pollMs: 500, ...extra })
const version: AssetPublishRequest = { scriptId: 2708, assetType: 1, name: 'EP01｜角色｜陈山', url: 'https://cdn.example/face-v2.png',
  parentAssetId: 41, key: 'publish-face-v2' }

it('adds an image as a new version of an asset, waits for the review, confirms it as cast and reads it back as usable', async () => {
  const p = provider(), book = await ledger()
  expect(await publishImageAsset(p.client, book, version, options())).toEqual({ state: 'matchable', scriptId: 2708, assetId: 41,
    materialId: 900, hsAssetId: 'hs-900' })
  expect(p.calls.find(call => call.method === 'POST')?.body).toEqual({ scriptId: 2708, assetId: 41, assetName: 'EP01｜角色｜陈山',
    assetUrl: 'https://cdn.example/face-v2.png', hsGroupId: 'group-41', hsAssetType: 'Image' })
  expect(p.calls.filter(call => call.path.startsWith('/aigc/material/confirm/')).map(call => call.path)).toEqual(['/aigc/material/confirm/900'])
  expect(p.versions.find(row => row.id === 700)?.isUsed).toBe(0)
  // The same request again replays: no second version and no second confirmation.
  expect(await publishImageAsset(p.client, book, version, options())).toMatchObject({ state: 'matchable', materialId: 900 })
  expect(p.calls.filter(call => call.method === 'POST')).toHaveLength(1)
  expect(p.calls.filter(call => call.path.startsWith('/aigc/material/confirm/'))).toHaveLength(1)
})

it('selects an old version again and reads it back with the original casting key after a lost reply', async () => {
  let loseReply = false
  const p = provider({ afterCast: () => { if (loseReply) throw new Error('lost casting reply') } })
  const book = await ledger()
  expect(await publishImageAsset(p.client, book, version, options())).toMatchObject({ state: 'matchable', materialId: 900 })
  expect(p.assets.get(41)?.url).toBe(version.url)
  const select = { scriptId: 2708, assetType: 1 as const, assetId: 41, materialId: 700, url: 'https://cdn.example/old.png',
    castingKey: 'card-pick-old-700' }
  loseReply = true
  await expect(selectImageAssetVersion(p.client, book, select, options())).rejects.toThrow()
  expect((await book.find(select.castingKey))?.outcome).toBe('unknown')
  expect(p.assets.get(41)?.url).toBe(select.url)
  expect(p.versions.filter(row => row.isUsed === 1).map(row => row.id)).toEqual([700])
  loseReply = false
  const reopened = new JubianLedger({ root: book.root })
  expect(await selectImageAssetVersion(p.client, reopened, select, options())).toMatchObject({
    state: 'matchable', materialId: 700, hsAssetId: 'hs-700',
  })
  expect(p.calls.filter(call => call.method === 'POST')).toHaveLength(1)
  expect(p.calls.filter(call => call.path.startsWith('/aigc/material/confirm/')).map(call => call.path)).toEqual([
    '/aigc/material/confirm/900', '/aigc/material/confirm/700',
  ])
  await expect(selectImageAssetVersion(p.client, reopened, { ...select, url: version.url }, options()))
    .rejects.toThrow('已指向另一张图')
  expect(p.assets.get(41)?.url).toBe(select.url)
})

it('keeps a second key from adding the same image while its first version is still being created', async () => {
  const sent = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
  const p = provider({ beforeVersion: async (id) => {
    if (id !== 900) return
    sent.resolve(undefined)
    await release.promise
  } })
  const book = await ledger()
  const first = publishImageAsset(p.client, book, version, options())
  try {
    await Promise.race([sent.promise, first])
    const otherBook = new JubianLedger({ root: book.root })
    await expect(publishImageAsset(p.client, otherBook, { ...version, key: 'different-key' }, options()))
      .rejects.toThrow('已有发布记录')
  } finally {
    release.resolve(undefined)
    await first
  }
  expect(await publishImageAsset(p.client, book, version, options())).toMatchObject({ state: 'matchable', materialId: 900 })
  expect(p.calls.filter(call => call.method === 'POST')).toHaveLength(1)
})

it('waits when the cast material and its parent state conflicting channel IDs', async () => {
  const p = provider({ afterCast: (versions) => {
      const current = versions.find(row => row.id === 900)
      if (current !== undefined) current.extGroupId = 'other-channel'
    } }), book = await ledger()
  const parent = p.assets.get(41) ?? {}
  parent.extGroupId = 'channel-group'
  expect(await publishImageAsset(p.client, book, version, options())).toMatchObject({
    state: 'hosting', materialId: 900, reason: containing('素材渠道编号'),
  })
  const current = p.versions.find(row => row.id === 900)
  expect(current?.isUsed).toBe(1)
  Object.assign(current ?? {}, { extAssetId: 'channel-asset', extGroupId: 'channel-group' })
  expect(await publishImageAsset(p.client, book, version, options())).toMatchObject({ state: 'matchable', materialId: 900 })
  expect(p.calls.filter(call => call.method === 'POST')).toHaveLength(1)
  expect(p.calls.filter(call => call.path.startsWith('/aigc/material/confirm/'))).toHaveLength(1)
})

it('accepts a publication when the parent supplies only one channel ID', async () => {
  const p = provider()
  const parent = p.assets.get(41) ?? {}
  parent.extGroupId = 'channel-group'
  expect(await publishImageAsset(p.client, await ledger(), version, options())).toMatchObject({ state: 'matchable', materialId: 900 })
})

it('propagates an unexpected local failure in channel validation after retaining the casting receipt', async () => {
  const p = provider(), book = await ledger()
  const failure = new TypeError('channel validation failed locally')
  vi.mocked(resolveMaterialChannelIds).mockImplementationOnce(() => { throw failure })

  await expect(publishImageAsset(p.client, book, version, options())).rejects.toBe(failure)
  expect((await book.find(`${version.key}-confirm`))?.outcome).toBe('accepted')
})

it('uses a saved confirmation without a request body when the original cast already succeeded', async () => {
  const p = provider(), book = await ledger()
  const saved = { scriptId: 2708, assetType: 1 as const, assetId: 41, materialId: 700,
    url: 'https://cdn.example/old.png', castingKey: 'original-confirm' }
  await book.begin({ idempotencyKey: saved.castingKey, method: 'confirm_casting', scriptId: saved.scriptId,
    requestSha256: bodyHash(undefined) })
  await book.settle(saved.castingKey, { outcome: 'accepted', httpStatus: 200, applicationCode: 200, responseSha256: null })
  await expect(selectImageAssetVersion(p.client, book, saved, options()))
    .resolves.toMatchObject({ state: 'matchable', materialId: 700 })
  expect(p.calls.some(call => call.path.startsWith('/aigc/material/confirm/'))).toBe(false)
})

it('refuses an image that already has a version and leaves the saved version alone', async () => {
  const p = provider(), book = await ledger()
  const url = 'https://cdn.example/old.png'
  await expect(publishImageAsset(p.client, book, { ...version, url }, options())).rejects.toThrow('已存在这张图的版本')
  expect(p.versions).toHaveLength(1)
  expect(p.calls.some(call => call.method === 'POST')).toBe(false)
})

it('refuses unrelated project rows and duplicate material IDs before confirming a saved version', async () => {
  const p = provider(), book = await ledger()
  const saved = { scriptId: 2708, assetType: 1 as const, assetId: 41, materialId: 700,
    url: 'https://cdn.example/old.png', castingKey: 'saved-version' }
  p.versions.push({ materialId: 700, assetId: 41, scriptId: 9999, materialUrl: 'https://cdn.example/unrelated.png' })
  await expect(selectImageAssetVersion(p.client, book, saved, options())).rejects.toThrow('含有其他资产或项目的记录')
  p.versions[1]!.scriptId = 2708
  await expect(selectImageAssetVersion(p.client, book, saved, options())).rejects.toThrow('多个版本是同一张图')
  expect(p.calls.some(call => call.path.startsWith('/aigc/material/confirm/'))).toBe(false)
})

it('reads a waiting saved version from the provider’s alternate material fields', async () => {
  const p = provider(), book = await ledger()
  const url = 'https://cdn.example/pending.png'
  p.versions.push({ materialId: 801, assetId: 41, scriptId: 2708, materialUrl: url, hsAssetId: 'pending' })
  const saved = { scriptId: 2708, assetType: 1 as const, assetId: 41, materialId: 801, url, castingKey: 'waiting' }
  await expect(selectImageAssetVersion(p.client, book, saved, options({ waitMs: 0 })))
    .resolves.toMatchObject({ state: 'hosting', materialId: 801, hsAssetId: 'pending' })
  p.versions[1]!.url = url
  delete p.versions[1]!.materialUrl
  await expect(selectImageAssetVersion(p.client, book, saved, options({ waitMs: 0 })))
    .resolves.toMatchObject({ state: 'hosting', materialId: 801, hsAssetId: 'pending' })
  p.versions[1]!.hsAssetStatus = 'Failed'
  await expect(selectImageAssetVersion(p.client, book, saved, options({ waitMs: 0 })))
    .resolves.toMatchObject({ state: 'refused', materialId: 801, hsAssetId: null })
  p.versions.pop()
  await expect(selectImageAssetVersion(p.client, book, saved, options({ waitMs: 0 })))
    .resolves.toMatchObject({ state: 'hosting', materialId: 801, hsAssetId: null })
})

it('keeps the prior publication reservation and refuses an unreadable marker', async () => {
  const p = provider(), book = await ledger()
  const target = bodyHash({ scriptId: version.scriptId, assetId: 41, url: version.url }).slice('sha256:'.length)
  const dir = join(book.root, 'asset-publication-targets')
  const marker = join(dir, `${target}.v1`)
  await mkdir(marker, { recursive: true })
  await expect(publishImageAsset(p.client, book, version, options())).rejects.toThrow('无法读取发布记录')
  expect(p.calls.some(call => call.method === 'POST')).toBe(false)
  await rmdir(marker)
  await writeFile(marker, `${bodyHash({ key: version.key })}\n`)
  expect(await publishImageAsset(p.client, book, version, options())).toMatchObject({ state: 'matchable', materialId: 900 })
  expect(p.calls.filter(call => call.method === 'POST')).toHaveLength(1)
})

it('makes a new asset through registration and does not confirm a version that is already cast', async () => {
  const p = provider(), book = await ledger()
  p.assets.set(601, { id: 601, scriptId: 2708, assetType: 3, delFlag: '0', url: 'https://cdn.example/clip.png' })
  p.versions.push({ id: 801, assetId: 601, scriptId: 2708, assetUrl: 'https://cdn.example/clip.png', isUsed: 1, hsAssetStatus: 'active', hsAssetId: 77 })
  const register = vi.fn(async () => ({ status: 'verified', created_asset_id: '601' }))
  const request = { scriptId: 2708, assetType: 3 as const, name: '全剧｜道具｜钢夹', url: 'https://cdn.example/clip.png', key: 'publish-clip' }
  expect(await publishImageAsset(p.client, book, request, options({ register }))).toEqual({ state: 'matchable', scriptId: 2708,
    assetId: 601, materialId: 801, hsAssetId: '77' })
  expect(register).toHaveBeenCalledWith(p.client, book, { script_id: 2708, asset_type: 3, asset_name: '全剧｜道具｜钢夹',
    asset_url: 'https://cdn.example/clip.png', idempotency_key: 'publish-clip' }, { pageSize: 10, pageLimit: 1 })
  expect(p.calls.some(call => call.path.startsWith('/aigc/material/confirm/'))).toBe(false)
  const unverified = vi.fn(async () => ({ status: 'ambiguous', created_asset_id: null }))
  expect(await publishImageAsset(p.client, book, { ...request, key: 'publish-clip-2' }, options({ register: unverified })))
    .toMatchObject({ state: 'refused', assetId: null, reason: containing('不要换 key') })
  const missingId = vi.fn(async () => ({ status: 'verified', created_asset_id: null }))
  expect(await publishImageAsset(p.client, book, { ...request, key: 'publish-clip-3' }, options({ register: missingId })))
    .toMatchObject({ state: 'refused', assetId: null, reason: containing('不要换 key') })
})

it('answers hosting while 剧变 has not listed or reviewed the version, and refused when the review fails', async () => {
  const slow = provider({ review: 'slow' }), book = await ledger()
  const listedLate = vi.fn(async () => ({ status: 'verified', created_asset_id: 41 }))
  const unlisted = await publishImageAsset(slow.client, book, { ...version, parentAssetId: undefined, key: 'late' },
    options({ waitMs: 0, register: listedLate }))
  expect(unlisted).toEqual({ state: 'hosting', scriptId: 2708, assetId: 41, materialId: null, hsAssetId: null,
    reason: '剧变还没有列出这个版本；稍后用同一个 key 再发一次' })
  expect(await publishImageAsset(slow.client, book, version, options({ waitMs: 600 }))).toEqual({ state: 'hosting', scriptId: 2708,
    assetId: 41, materialId: 900, hsAssetId: null, reason: '剧变素材库还在审核这张图；稍后用同一个 key 再发一次' })
  const failed = provider({ review: 'failed' })
  expect(await publishImageAsset(failed.client, await ledger(), version, options())).toEqual({ state: 'refused', scriptId: 2708,
    assetId: 41, materialId: 900, hsAssetId: null, reason: '剧变素材库的审核没有通过这张图；换一张图再传' })
})

it('uses the saved material identity while a legacy version is under review or refused', async () => {
  const p = provider(), book = await ledger()
  const row: Row = { materialId: '900', assetId: 41, scriptId: 2708, url: version.url, hsAssetStatus: 'Pending' }
  p.versions.push(row)
  const selection: AssetVersionSelection = { scriptId: 2708, assetType: 1, assetId: 41, materialId: 900,
    url: version.url, castingKey: 'legacy-selection' }

  await expect(selectImageAssetVersion(p.client, book, selection, options({ waitMs: 0 })))
    .resolves.toMatchObject({ state: 'hosting', materialId: 900 })
  Object.assign(row, { url: null, materialUrl: version.url, hsAssetStatus: 'Failed' })
  await expect(selectImageAssetVersion(p.client, book, selection, options({ waitMs: 0 })))
    .resolves.toMatchObject({ state: 'refused', materialId: 900 })
  expect(p.calls.some(call => call.path.startsWith('/aigc/material/confirm/'))).toBe(false)
})

it('protects an existing published version from duplicate writes and rejects inconsistent provider ownership', async () => {
  const p = provider(), book = await ledger()
  await expect(publishImageAsset(p.client, book, { ...version, url: 'https://cdn.example/old.png' }, options()))
    .rejects.toThrow('已存在这张图的版本')

  p.versions.push({ id: 73, assetId: 41, scriptId: 2709, assetUrl: version.url })
  await expect(publishImageAsset(p.client, book, version, options())).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(p.calls.filter(call => call.method === 'POST')).toEqual([])
})

it('resumes an interrupted target claim under its original key and reports unreadable history', async () => {
  const p = provider(), book = await ledger()
  const directory = join(book.root, 'asset-publication-targets')
  const fingerprint = bodyHash({ scriptId: version.scriptId, assetId: version.parentAssetId, url: version.url }).slice('sha256:'.length)
  const receipt = join(directory, `${fingerprint}.v1`)
  await mkdir(receipt, { recursive: true })

  await expect(publishImageAsset(p.client, book, version, options())).rejects.toThrow('无法读取发布记录')
  expect(p.calls.filter(call => call.method === 'POST')).toEqual([])

  await rmdir(receipt)
  await writeFile(receipt, `${bodyHash({ key: version.key })}\n`)
  await expect(publishImageAsset(p.client, book, version, options())).resolves.toMatchObject({ state: 'matchable', materialId: 900 })
  expect(p.calls.filter(call => call.method === 'POST')).toHaveLength(1)
})

it('reuses the older casting receipt written before the request identity included a body', async () => {
  const p = provider(), book = await ledger()
  const castingKey = 'old-casting-receipt'
  await book.begin({ idempotencyKey: castingKey, method: 'confirm_casting', scriptId: 2708, requestSha256: bodyHash(undefined) })
  await book.settle(castingKey, { outcome: 'accepted', httpStatus: 200, applicationCode: 200, responseSha256: null })

  await expect(selectImageAssetVersion(p.client, book, { scriptId: 2708, assetType: 1, assetId: 41, materialId: 700,
    url: 'https://cdn.example/old.png', castingKey }, options())).resolves.toMatchObject({ state: 'matchable', materialId: 700 })
  expect(p.calls.some(call => call.path.startsWith('/aigc/material/confirm/'))).toBe(false)
})

it('waits on the version list until the review passes', async () => {
  const p = provider({ review: 'slow' }), book = await ledger()
  const result = publishImageAsset(p.client, book, version, options({ waitMs: 5_000 }))
  await vi.waitFor(() => { expect(p.versions.some(row => row.id === 900)).toBe(true) })
  const row = p.versions.find(each => each.id === 900)
  if (row !== undefined) { row.hsAssetStatus = 'Active'; row.hsAssetId = 'hs-late' }
  expect(await result).toMatchObject({ state: 'matchable', hsAssetId: 'hs-late' })
})

it('keeps waiting when 剧变 has not yet moved the asset to the cast version', async () => {
  const p = provider({ castMovesAsset: false })
  expect(await publishImageAsset(p.client, await ledger(), version, options())).toMatchObject({ state: 'hosting', materialId: 900,
    hsAssetId: 'hs-900', reason: containing('确认出演后') })
})

it('refuses an asset of another project, type or a deleted one, and reports answers it cannot read', async () => {
  const p = provider(), book = await ledger()
  p.assets.set(42, { id: 42, scriptId: 9999, assetType: 1, delFlag: '0' })
  p.assets.set(43, { id: 43, scriptId: 2708, assetType: 2, delFlag: '0' })
  p.assets.set(44, { id: 44, scriptId: 2708, assetType: 1, delFlag: '1' })
  await expect(publishImageAsset(p.client, book, { ...version, parentAssetId: 42, key: 'k42' }, options())).rejects.toThrow('不属于项目')
  await expect(publishImageAsset(p.client, book, { ...version, parentAssetId: 43, key: 'k43' }, options())).rejects.toThrow('类别')
  await expect(publishImageAsset(p.client, book, { ...version, parentAssetId: 44, key: 'k44' }, options())).rejects.toThrow('已在剧变删除')
  await expect(publishImageAsset(p.client, book, { ...version, parentAssetId: 45, key: 'k45' }, options())).rejects.toThrow('没有读回资产 45')
  p.versions.push({ id: 950, assetId: 41, assetUrl: version.url, isUsed: 0, hsAssetStatus: 'Active', hsAssetId: 'x' },
    { id: 951, assetId: 41, assetUrl: version.url, isUsed: 0, hsAssetStatus: 'Active', hsAssetId: 'y' })
  await expect(publishImageAsset(p.client, book, version, options())).rejects.toThrow('多个版本是同一张图')
  const unnumbered = provider()
  unnumbered.versions.push({ assetId: 41, assetUrl: 'https://cdn.example/n.png', isUsed: 0, hsAssetStatus: 'Active', hsAssetId: 'z' })
  const register = vi.fn(async () => ({ status: 'verified', created_asset_id: 41 }))
  await expect(publishImageAsset(unnumbered.client, await ledger(), { ...version, parentAssetId: undefined, url: 'https://cdn.example/n.png',
    key: 'n' }, options({ register }))).rejects.toThrow('版本没有编号')
})

it('publishes one image or a batch through the tool method, reporting each image separately', async () => {
  const p = provider(), book = await ledger()
  const method = { ...options(), checkName: (name: string) => { if (name.length > 20) throw new Error('名字太长') }, maxItems: 3, concurrency: 2 }
  expect(await publishAssetMethod(p.client, book, { method: 'publish', script_id: 2708, asset_type: 1, asset_name: 'EP01｜角色｜陈山',
    asset_url: version.url, parent_asset_id: 41, idempotency_key: 'one' }, method)).toMatchObject({
    publication: { index: 0, idempotency_key: 'one', state: 'matchable', assetId: 41 }, next: containing('select_assets') })
  const batch = await publishAssetMethod(p.client, book, { method: 'publish_batch', script_id: 2708, publications: [
    { asset_type: 1, asset_name: 'EP01｜角色｜陈山', asset_url: 'https://cdn.example/face-v3.png', parent_asset_id: 41, idempotency_key: 'b1' },
    { asset_type: 1, asset_name: 'EP01｜角色｜外人', asset_url: 'https://cdn.example/x.png', parent_asset_id: 99, idempotency_key: 'b2' },
  ] }, method)
  expect(batch).toMatchObject({ matchable: 1, hosting: 0, refused: 0, errors: 1, publications: [
    { index: 0, idempotency_key: 'b1', state: 'matchable' }, { index: 1, idempotency_key: 'b2', state: 'error', error: containing('99') }] })
  const bad = (publications: AssetPublishItem[], scriptId = 2708) => publishAssetMethod(p.client, book,
    { method: 'publish_batch', script_id: scriptId, publications }, method)
  const item: AssetPublishItem = { asset_type: 1, asset_name: '陈山', asset_url: 'https://cdn.example/a.png', idempotency_key: 'x' }
  await expect(bad([item], 0)).rejects.toThrow('script_id')
  await expect(bad([])).rejects.toThrow('1–3')
  await expect(bad([item, item, item, item])).rejects.toThrow('1–3')
  await expect(bad([{ ...item, asset_type: 4 }])).rejects.toThrow('asset_type')
  await expect(bad([{ ...item, asset_url: 'not a url' }])).rejects.toThrow('upload_reference')
  await expect(bad([{ ...item, asset_url: 'http://cdn.example/a.png' }])).rejects.toThrow('HTTPS')
  await expect(bad([{ ...item, asset_name: ' ' }])).rejects.toThrow('asset_name')
  await expect(bad([{ ...item, parent_asset_id: -1 }])).rejects.toThrow('parent_asset_id')
  await expect(bad([{ ...item, asset_name: '很长很长很长很长很长很长很长很长很长很长很长' }])).rejects.toThrow('名字太长')
  await expect(bad([item, { ...item, asset_url: 'https://cdn.example/b.png' }])).rejects.toThrow('idempotency_key 必须不同')
  await expect(publishAssetMethod(p.client, book, { method: 'publish', script_id: 2708 }, method)).rejects.toThrow('asset_type')
  const controller = new AbortController()
  controller.abort()
  await expect(publishAssetMethod(p.client, book, { method: 'publish_batch', script_id: 2708, publications: [{ ...item, idempotency_key: 'stop' }] },
    { ...method, signal: controller.signal })).rejects.toThrow()
  const broken = provider()
  broken.assets.set(41, { id: 41, scriptId: 2708, assetType: 1, delFlag: '0' })
  vi.spyOn(broken.client, 'request').mockRejectedValueOnce(new TypeError('socket closed'))
  expect(await publishAssetMethod(broken.client, book, { method: 'publish', script_id: 2708, asset_type: 1, asset_name: '陈山',
    asset_url: 'https://cdn.example/z.png', parent_asset_id: 41, idempotency_key: 'z' }, method))
    .toMatchObject({ publication: { state: 'error', error: '发布失败；用同一个 key 再发一次核对' } })
})

it('resolves the deployment timing and batch limits', () => {
  expect(resolveAssetPublishSettings()).toEqual({ waitMs: 120_000, pollMs: 3_000, maxItems: 20, concurrency: 3 })
  expect(resolveAssetPublishSettings({ assetPublishWaitMs: 0, assetPublishPollMs: 500, assetPublishBatchMaxItems: 100,
    assetPublishBatchConcurrency: 8 })).toEqual({ waitMs: 0, pollMs: 500, maxItems: 100, concurrency: 8 })
  for (const bad of [{ assetPublishWaitMs: -1 }, { assetPublishPollMs: 100 }, { assetPublishBatchMaxItems: 0 },
    { assetPublishBatchConcurrency: 9 }]) {
    expect(() => resolveAssetPublishSettings(bad)).toThrow('assetPublishWaitMs')
  }
})

it.each([
  ['no cast version', (versions: Row[]) => { for (const row of versions) row.isUsed = 0 }],
  ['two cast versions', (versions: Row[]) => { for (const row of versions) row.isUsed = 1 }],
  ['an inactive cast version', (versions: Row[]) => { const row = versions.find(each => each.id === 900); if (row) row.hsAssetStatus = 'Processing' }],
  ['a cast version without hosting ID', (versions: Row[]) => { const row = versions.find(each => each.id === 900); if (row) row.hsAssetId = null }],
  ['a cast version of another image', (versions: Row[]) => { const row = versions.find(each => each.id === 900); if (row) row.assetUrl = 'https://cdn.example/other.png' }],
])('keeps waiting when the readback after casting finds %s', async (_label, afterCast) => {
  const p = provider({ afterCast })
  expect(await publishImageAsset(p.client, await ledger(), version, options())).toMatchObject({ state: 'hosting', materialId: 900 })
})

it('passes cancellation to every read, sends no hosting group the asset lacks, and accepts a version list envelope', async () => {
  const p = provider(), controller = new AbortController()
  p.assets.set(46, { id: 46, scriptId: 2708, assetType: 1, delFlag: '0', url: 'https://cdn.example/x.png' })
  expect(await publishImageAsset(p.client, await ledger(), { ...version, parentAssetId: 46, key: 'k46' }, options({ signal: controller.signal })))
    .toMatchObject({ state: 'matchable', assetId: 46 })
  expect(p.calls.find(call => call.method === 'POST')?.body).toMatchObject({ assetId: 46, hsGroupId: null })
  const odd = provider({ listAsObject: true })
  expect(await publishImageAsset(odd.client, await ledger(), version, options({ waitMs: 0 }))).toMatchObject({ state: 'matchable',
    materialId: 900 })
  const waiting = provider({ review: 'slow' }), slowSignal = new AbortController()
  const pending = publishImageAsset(waiting.client, await ledger(), version, options({ waitMs: 5_000, signal: slowSignal.signal }))
  await vi.waitFor(() => { expect(waiting.versions.some(row => row.id === 900)).toBe(true) })
  slowSignal.abort()
  await expect(pending).rejects.toThrow()
  await expect(publishAssetMethod(p.client, await ledger(), { method: 'publish_batch', script_id: 2708 },
    { ...options(), checkName: () => undefined, maxItems: 3, concurrency: 1 })).rejects.toThrow('1–3')
})

it('is reached through jubian_asset publish only where the deployment configured publication', async () => {
  const p = provider(), book = await ledger()
  const args = { method: 'publish', script_id: 2708, asset_type: 1, asset_name: 'EP01｜角色｜陈山', asset_url: version.url,
    parent_asset_id: 41, idempotency_key: 'via-tool' }
  await expect(assetMethod(p.client, book, args)).rejects.toThrow('publish 没有配置')
  const publish = { inventory: { pageSize: 100, pageLimit: 1 }, waitMs: 2_000, pollMs: 500, maxItems: 3, concurrency: 1 }
  expect(await assetMethod(p.client, book, args, { publish, assetNameLimit: { maxChars: 40 } }))
    .toMatchObject({ publication: { state: 'matchable', materialId: 900 } })
  await expect(assetMethod(p.client, book, { ...args, method: 'publish_batch', publications: [{ asset_type: 1, asset_name: '很长的名字很长的名字',
    asset_url: version.url, idempotency_key: 'long' }] }, { publish, assetNameLimit: { maxChars: 4 } })).rejects.toThrow()
})
