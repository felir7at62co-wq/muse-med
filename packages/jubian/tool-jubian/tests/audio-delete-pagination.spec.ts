/** Read-only audio deletion scans use the production response reader with synthetic pages. */
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { JubianClient, JubianError, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { audioAssetDeleteMethod, resolveAudioReferenceScanOptions } from '../src/audio-asset-delete.ts'

const asset = { id: 9, scriptId: 51, assetType: 4, assetName: 'Sample', assetUrl: 'https://media.invalid/sample.wav' }
const material = { materialType: 'audio', materialUrl: asset.assetUrl }
const board = (id: number) => ({ id, scriptId: asset.scriptId, storyboardMaterialList: [] })
const binding = { character_id: 'sample', voice_profiles: [{ voice_period_id: 'adult', reference_audio_asset_id: asset.id }] }
const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function fixture(page: (offset: number, width: number) => unknown, options: {
  maxResponseBytes?: number
  characters?: (typeof binding)[]
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'audio-preview-pages-'))
  roots.push(root)
  const configPath = join(root, 'project_config.json')
  const config = JSON.stringify({ jubian_script_id: asset.scriptId, project_bible: { characters: options.characters ?? [] } })
  await writeFile(configPath, config)
  const ledger = new JubianLedger({ root: join(root, 'ledger') })
  const pages: number[][] = [], writes: string[] = []
  const client = new JubianClient({ credential: async () => 'fixture',
    ...(options.maxResponseBytes === undefined ? {} : { maxResponseBytes: options.maxResponseBytes }),
    fetch: async (target, init) => {
      const url = new URL(target instanceof Request ? target.url : target.toString())
      if (init?.method !== 'GET') {
        writes.push(url.pathname)
        throw new Error('Unexpected provider write')
      }
      if (url.pathname.endsWith('/asset/9')) return Response.json({ code: 200, data: asset })
      if (url.pathname.endsWith('/material/selectNoPage')) return Response.json({ code: 200, data: [] })
      if (!url.pathname.endsWith('/storyboard/list') || url.searchParams.get('scriptId') !== String(asset.scriptId)) {
        throw new Error('Unexpected lookup')
      }
      const index = Number(url.searchParams.get('pageNum')), width = Number(url.searchParams.get('pageSize'))
      pages.push([index, width])
      return Response.json({ code: 200, data: page((index - 1) * width, width) })
    } })
  const args = { project_dir: root, script_id: asset.scriptId, asset_id: asset.id }
  const preview = (limits = resolveAudioReferenceScanOptions()) => audioAssetDeleteMethod(client, ledger, {
    ...args, method: 'audio_delete_preview', authorization_basis: 'Fixture inspection', delete_reason: 'Unused sample',
  }, limits)
  const apply = (plan: Record<string, unknown>) => audioAssetDeleteMethod(client, ledger, {
    ...args, method: 'audio_delete_apply', checked_audio_asset_id: asset.id, preview_path: String(plan.preview_path),
    idempotency_key: String(plan.fingerprint),
  }, resolveAudioReferenceScanOptions())
  const unchanged = async () => {
    expect(writes).toEqual([])
    expect(await ledger.records()).toEqual([])
    expect(await readFile(configPath, 'utf8')).toBe(config)
  }
  const noPlan = async () => {
    await unchanged()
    const entries = await readdir(root, { recursive: true })
    expect(entries.some(path => path.endsWith('.prepared.json'))).toBe(false)
  }
  return { client, pages, preview, apply, unchanged, noPlan }
}

it('completes a scan above 2 MiB and still blocks a detached card with a period binding', async () => {
  const rows = Array.from({ length: 1000 }, (_, i) => ({ ...board(i + 1), prompt: 'a'.repeat(2200) }))
  const f = await fixture((offset, width) => ({ rows: rows.slice(offset, offset + width), total: rows.length }),
    { characters: [binding] })
  const plan = await f.preview()
  expect(plan).toMatchObject({ status: 'inspection_required', paid_requests: 0, references: { complete: true,
    characters: [{ character_id: binding.character_id, voice_period_id: 'adult' }], storyboards: [] } })
  const scan = [[1, 1000], [1, 500], [2, 500]]
  expect(f.pages).toEqual(scan)
  await expect(f.apply(plan)).rejects.toThrow('引用')
  expect(f.pages).toEqual([...scan, ...scan])
  await f.unchanged()
})

it('keeps earlier hits and scans the final model configuration after a later page overflows', async () => {
  const rows = Array.from({ length: 11 }, (_, i) => ({
    ...board(i + 1), prompt: i >= 5 ? 'x'.repeat(250) : '',
    modelConfig: JSON.stringify({ materialList: i === 0 || i === 10 ? [material] : [] }),
  }))
  const f = await fixture((offset, width) => ({ rows: rows.slice(offset, offset + width), total: rows.length }),
    { maxResponseBytes: 900 })
  const plan = await f.preview({ pageSize: 5, pageLimit: 8 })
  expect(plan).toMatchObject({ references: { complete: true, storyboards: [{ storyboard_id: 1 }, { storyboard_id: 11 }] } })
  expect(f.pages).toEqual([[1, 5], [2, 5], [6, 1], [7, 1], [8, 1], [9, 1], [10, 1], [11, 1]])
  await f.unchanged()
})

it('stops when even one card exceeds the cap', async () => {
  const f = await fixture(() => ({ rows: [{ ...board(1), prompt: 'x'.repeat(1000) }], total: 1 }), { maxResponseBytes: 500 })
  await expect(f.preview({ pageSize: 4, pageLimit: 5 })).rejects.toThrow('500-byte cap')
  expect(f.pages).toEqual([[1, 4], [1, 2], [1, 1]])
  await f.noPlan()
})

it('preserves the complete inspection fingerprint across different page sizes', async () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({ ...board(i + 1), prompt: 'x'.repeat(120) }))
  const f = await fixture((offset, width) => ({ rows: rows.slice(offset, offset + width), total: rows.length }),
    { maxResponseBytes: 500 })
  const resized = await f.preview({ pageSize: 8, pageLimit: 6 })
  expect(f.pages).toEqual([[1, 8], [1, 4], [1, 2], [2, 2], [3, 2], [4, 2]])
  const single = await f.preview({ pageSize: 1, pageLimit: 7 })
  expect(resized).toMatchObject({ fingerprint: single.fingerprint, status: 'inspection_required',
    references: { complete: true, characters: [], storyboards: [] } })
  await f.unchanged()
})

it('charges oversized responses to the original request limit', async () => {
  const f = await fixture(() => ({ rows: [{ ...board(1), prompt: 'x'.repeat(1000) }], total: 1 }), { maxResponseBytes: 500 })
  await expect(f.preview({ pageSize: 8, pageLimit: 2 })).rejects.toThrow('Incomplete')
  expect(f.pages).toEqual([[1, 8], [1, 4]])
  await f.noPlan()
})

it.each(['total', 'duplicate', 'foreign', 'short', 'malformed'])('refuses %s evidence after reducing the page size', async (kind) => {
  const f = await fixture((offset, width) => {
    if (!offset) return { total: 8, rows: [board(1), board(2), board(3), board(4)] }
    if (width === 4) return { total: 8, rows: [{ ...board(5), prompt: 'x'.repeat(1000) }] }
    const next = kind === 'duplicate' ? board(1) : kind === 'foreign' ? { ...board(5), scriptId: 52 }
      : kind === 'malformed' ? { ...board(5), modelConfig: '{' } : board(5)
    return { total: kind === 'total' ? 6 : 8, rows: kind === 'short' ? [next] : [next, board(6)] }
  }, { maxResponseBytes: 500 })
  await expect(f.preview({ pageSize: 4, pageLimit: 6 })).rejects.toThrow(/Incomplete|Unreadable/)
  expect(f.pages).toEqual([[1, 4], [2, 4], [3, 2]])
  await f.noPlan()
})

it('does not retry a transport failure', async () => {
  const f = await fixture(() => { throw new Error('Offline') })
  await expect(f.preview()).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
  expect(f.pages).toEqual([[1, 1000]])
  await f.noPlan()
})

it.each([undefined, 'unreadable envelope'])('does not retry unrelated contract failures with detail %s', async (detail) => {
  const f = await fixture(() => ({ rows: [], total: 0 }))
  const failure = new JubianError('CONTRACT_CHANGED', detail)
  const request = f.client.request.bind(f.client)
  const calls = vi.spyOn(f.client, 'request').mockImplementation(async (args) => {
    if (args.path.startsWith('/aigc/storyboard/list?')) throw failure
    return await request(args)
  })
  await expect(f.preview()).rejects.toBe(failure)
  expect(calls).toHaveBeenCalledTimes(3)
  await f.noPlan()
})
