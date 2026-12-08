/** Complete acquisition rejects changing, foreign or duplicate project inventory. */
import { expect, it } from 'vitest'
import { JubianClient } from '@deepseek-ai/dsh-jubian'
import { productionRows, readProductionLibrary } from '../src/production.ts'
import { encodeVoiceSlot } from '../src/voice-slot.ts'

function inventory(pages: unknown[]) {
  const paths: string[] = []
  const client = new JubianClient({ baseUrl: 'https://inventory.invalid', credential: () => Promise.resolve('offline-token'),
    fetch: (input) => {
      const address = new URL(input instanceof Request ? input.url : String(input))
      paths.push(address.pathname + address.search)
      const data = pages[Number(address.searchParams.get('pageNum')) - 1]
      if (!data) return Promise.reject(new Error('Unexpected inventory page'))
      return Promise.resolve(new Response(JSON.stringify({ code: 200, data })))
    } })
  return { client, paths }
}

it('acquires every bounded page before returning complete project evidence', async () => {
  const f = inventory([{ total: 2, rows: [{ id: 1, scriptId: 4908 }] }, { total: 2, rows: [{ id: 2, scriptId: 4908 }] }])
  expect(await productionRows(f.client, 4908, 'asset', 1, 3, new AbortController().signal)).toHaveLength(2)
  expect(f.paths).toEqual(['/aigc/asset/list?scriptId=4908&pageNum=1&pageSize=1',
    '/aigc/asset/list?scriptId=4908&pageNum=2&pageSize=1'])
})

it.each([
  { label: 'duplicate identity', pages: [{ total: 2, rows: [{ id: 1 }] }, { total: 2, rows: [{ id: 1 }] }] },
  { label: 'changing total', pages: [{ total: 2, rows: [{ id: 1 }] }, { total: 3, rows: [{ id: 2 }] }] },
  { label: 'missing total', pages: [{ rows: [{ id: 1 }] }] },
  { label: 'foreign project', pages: [{ total: 1, rows: [{ id: 1, scriptId: 9999 }] }] },
  { label: 'oversized page', pages: [{ total: 2, rows: [{ id: 1 }, { id: 2 }] }] },
  { label: 'incomplete final page', pages: [{ total: 2, rows: [{ id: 1 }] }, { total: 2, rows: [] }] },
])('does not call $label complete inventory', async ({ pages }) => {
  const f = inventory(pages)
  await expect(productionRows(f.client, 4908, 'asset', 1, 3, new AbortController().signal)).rejects.toThrow()
})

it('respects the acquisition bound and foreground cancellation', async () => {
  const f = inventory([{ total: 2, rows: [{ id: 1 }] }])
  await expect(productionRows(f.client, 4908, 'asset', 1, 1, new AbortController().signal)).rejects.toThrow('page limit')
  const controller = new AbortController(); controller.abort()
  await expect(productionRows(f.client, 4908, 'asset', 1, 3, controller.signal)).rejects.toThrow()
  expect(f.paths).toHaveLength(1)
})

it('reads episode identity and total from the shared project inventory', async () => {
  const f = inventory([{ total: 1, rows: [{ id: 1, scriptId: 4908, episodeIndex: 4, episodeName: 'EP04' }] }])
  await expect(productionRows(f.client, 4908, 'episode', 1, 1, new AbortController().signal)).resolves.toHaveLength(1)
})

it('rejects a non-object inventory envelope and invalid row identities', async () => {
  for (const data of [[], { total: 1, rows: [{ id: 0 }] }]) {
    const f = inventory([data])
    await expect(productionRows(f.client, 4908, 'asset', 1, 1, new AbortController().signal)).rejects.toThrow()
  }
})

it('lists usable images and phased voices alongside assets lacking approved references', async () => {
  const image = 'https://inventory.test/portrait.webp'
  const audio = 'https://inventory.test/voice.wav'
  const rows = [
    { id: 1, assetType: 0, assetName: 'unsupported', delFlag: '0' },
    { id: 2, assetType: 1, assetName: 'absent subject', delFlag: '0' },
    { id: 3, assetType: 2, assetName: 'invalid URL', delFlag: '0' },
    { id: 4, assetType: 3, assetName: 'credentials in URL', delFlag: '0' },
    { id: 5, assetType: 4, assetName: 'voice', assetUrl: 'http://insecure.test/a.wav', delFlag: '0' },
    { id: 6, assetType: 1, assetName: 'missing address', delFlag: '1' },
    { id: 7, assetType: 1, assetName: '可用角色图', delFlag: '0' },
    { id: 8, assetType: 1, assetName: '尚未登记主体', delFlag: '0' },
    { id: 9, assetType: 4, assetName: '角色音色 ' + encodeVoiceSlot(4908, 'su-wan', 'adult'), assetUrl: audio, delFlag: '0' },
  ]
  const materials = [{ id: 13, assetId: 3, isUsed: 1, hsAssetStatus: 'Active', assetUrl: 'bad-url', hsAssetId: 'scene' },
    { id: 14, assetId: 4, isUsed: 1, hsAssetStatus: 'Active', assetUrl: 'https://user:pass@example.test/a.png', hsAssetId: 'prop' },
    { id: 16, assetId: 6, isUsed: 1, hsAssetStatus: 'Active', hsAssetId: 'missing' },
    { id: 17, assetId: 7, isUsed: 1, hsAssetStatus: 'Active', hsAssetId: 301, assetUrl: image },
    { id: 18, assetId: 8, isUsed: 1, hsAssetStatus: 'Active', assetUrl: image }]
  const client = new JubianClient({ baseUrl: 'https://inventory.invalid', credential: async () => 'offline', fetch: async (input) => {
    const path = new URL(input instanceof Request ? input.url : input.toString()).pathname
    const selected = path.includes('/asset/') ? rows : materials
    return new Response(JSON.stringify({ code: 200, data: { total: selected.length, rows: selected } }))
  } })
  const result = await readProductionLibrary(client, 4908, 100, 2, new AbortController().signal)
  expect(result).toHaveLength(8)
  expect(result.slice(0, 5).every(row => !row.usable && row.url === null)).toBe(true)
  expect(result.slice(5)).toMatchObject([
    { asset_id: 7, kind: 'character', usable: true, material_id: '301', url: image },
    { asset_id: 8, kind: 'character', usable: false, material_id: null, url: image },
    { asset_id: 9, kind: 'voice', usable: true, material_id: null, url: audio, character_id: 'su-wan', voice_period_id: 'adult' },
  ])
})

it('lists active voice slots and accepts images only with a trusted material identity', async () => {
  const image = 'https://cdn.example.test/picture.png', voice = 'https://cdn.example.test/voice.wav'
  const tag = encodeVoiceSlot(4908, 'lead', 'adult')
  const assets = [
    { id: 1, assetType: 1, assetName: 'lead', delFlag: 0 },
    { id: 2, assetType: 4, assetName: `lead voice ${tag}`, assetUrl: voice, delFlag: 0 },
    { id: 3, assetType: 2, assetName: 'room', delFlag: 0 },
    { id: 4, assetType: 4, assetName: 'unsafe voice', assetUrl: 'https://user:password@example.test/voice.wav', delFlag: 0 },
  ]
  const materials = [
    { id: 11, assetId: 1, isUsed: 1, hsAssetStatus: 'Active', hsAssetId: 'lead-subject', assetUrl: image },
    { id: 13, assetId: 3, isUsed: 1, hsAssetStatus: 'Active', hsAssetId: '', assetUrl: image },
  ]
  const client = new JubianClient({ baseUrl: 'https://inventory.invalid', credential: async () => 'offline', fetch: async (input) => {
    const path = new URL(input instanceof Request ? input.url : input.toString()).pathname
    const rows = path.includes('/asset/') ? assets : materials
    return new Response(JSON.stringify({ code: 200, data: { total: rows.length, rows } }))
  } })

  expect(await readProductionLibrary(client, 4908, 100, 2, new AbortController().signal)).toMatchObject([
    { asset_id: 1, usable: true, url: image, material_id: 'lead-subject' },
    { asset_id: 2, usable: true, url: voice, material_id: null, character_id: 'lead', voice_period_id: 'adult' },
    { asset_id: 3, usable: false, url: image, material_id: null },
    { asset_id: 4, usable: false, url: null },
  ])
})
