/** The asset sync service puts one project image into the project's 剧变 asset library through the loaded plugin. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import { ASSET_SYNC_SERVICE, jubianAssetSync, type AssetSyncDeps, type JubianAssetSync } from '../src/asset-sync.ts'
import * as Jubian from '../src/index.ts'
import * as projectBinding from '../src/video-recovery-project.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, readFile: vi.fn(fs.readFile) }
})

async function project(root: string, config?: object): Promise<string> {
  const dir = join(root, 'drama')
  await mkdir(join(dir, 'assets', '道具'), { recursive: true })
  if (config !== undefined) await writeFile(join(dir, 'project_config.json'), JSON.stringify(config))
  await writeFile(join(dir, 'assets', '道具', '钢夹-v1.png'), Buffer.from('png'))
  return dir
}

it('is provided by the loaded plugin and registers a project image once under its key', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-asset-sync-'))
  let ctx: Context | undefined
  const rows: Record<string, unknown>[] = [], posts: Record<string, unknown>[] = []
  const imageUrl = 'https://media.example/trap.png'
  const casts: string[] = []
  const material = { id: 802, assetId: 601, scriptId: 2708, assetUrl: imageUrl, isUsed: 0, hsAssetStatus: 'Active', hsAssetId: 'hs-802' }
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    const path = url.pathname.replace('/prod-api', '')
    if (init?.method === 'POST' && path === '/aigc/asset') {
      if (typeof init.body !== 'string') throw new Error('Expected a JSON registration')
      const body = JSON.parse(init.body) as Record<string, unknown>
      posts.push(body)
      rows.push({ id: 601, scriptId: 2708, assetType: body.assetType, assetName: body.assetName, assetUrl: body.url, delFlag: '0' })
      return Response.json({ code: 200, data: null })
    }
    if (path === '/aigc/material/getGeneratedImageByAssetId') return Response.json({ code: 200, data: [material] })
    if (path === '/aigc/material/confirm/802') {
      casts.push(path)
      material.isUsed = 1
      return Response.json({ code: 200, data: null })
    }
    if (path === '/aigc/material/list') return Response.json({ code: 200, data: { total: 1, rows: [material] } })
    if (path === '/aigc/asset/list') return Response.json({ code: 200, data: { total: rows.length, rows } })
    if (path === '/model/charge/getSelectList' && url.searchParams.get('taskType') === '1') return Response.json({ code: 200, data: [] })
    return Response.json({ code: 200, data: rows.find(row => path === `/aigc/asset/${String(row.id)}`) ?? null })
  })
  try {
    const dir = await project(root, { jubian_script_id: '2708' })
    const configured = await configurationFixture({ hmr: false, rows: [
      { id: 'executor', name: 'cordis:native-executor' }, { id: 'prompt', name: 'cordis:prompt' },
      { id: 'tools', name: 'cordis:tools' }, { id: 'credentials', name: 'cordis:credentials',
        config: { JUBIANAI_ADMIN_TOKEN: 'offline-asset-sync' } },
      { id: 'jubian', name: 'cordis:jubian', config: { baseUrl: 'https://asset-sync.invalid/prod-api',
        ledgerRoot: join(root, 'ledger'), workspaceSecrets: false, assetNameMaxChars: 8,
        imageAllowedRoutes: [{ modelId: 'gemini-image-fixture', platformId: 'fixture' }] } },
    ], builtins: { 'native-executor': NativeToolExecutor, prompt: SystemPrompt, tools: Tools,
      credentials: MemoryCredentials, jubian: Jubian } })
    ctx = configured.ctx
    const sync = ctx.get(ASSET_SYNC_SERVICE) as JubianAssetSync | undefined
    expect(sync).toBeDefined()
    const request = { projectDir: dir, kind: 'prop' as const, name: '钢夹-v1', url: imageUrl, key: 'muse-asset-trap-1' }
    expect(await sync?.register(request)).toEqual({ status: 'verified', scriptId: 2708, assetId: '601' })
    expect(await sync?.register(request)).toEqual({ status: 'verified', scriptId: 2708, assetId: '601' })
    const oversizedName = '一件超出字数限制的道具'
    await expect(sync?.register({ ...request, name: oversizedName, key: 'too-long' }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    const rejected = await executeToolFixture(ctx, { name: 'jubian_asset', callId: ToolCallId('long-asset-name'),
      arguments: { method: 'register', script_id: 2708, asset_type: 3, asset_name: oversizedName,
        asset_url: imageUrl, idempotency_key: 'too-long' }, signal: new AbortController().signal })
    expect(rejected.isError).toBe(true)
    const catalogue = await executeToolFixture(ctx, { name: 'jubian_catalog', callId: ToolCallId('video-models'),
      arguments: { method: 'models', task_type: 1 }, signal: new AbortController().signal })
    expect(catalogue.isError).toBe(false)
    expect(catalogue.value).toEqual({ models: [] })
    expect(posts).toEqual([{ scriptId: 2708, assetName: '钢夹-v1', assetType: 3, isLocal: 1, url: imageUrl }])
    await expect(sync?.register({ ...request, url: 'https://media.example/other.png' })).rejects.toThrow()
    await expect(sync?.publish(request)).resolves.toMatchObject({ state: 'matchable', assetId: 601, materialId: 802 })
    const picked = { projectDir: dir, kind: 'prop' as const, scriptId: 2708, assetId: 601, materialId: 802,
      url: imageUrl, castingKey: 'card-choice-trap' }
    expect(await sync?.selectVersion(picked)).toMatchObject({ state: 'matchable', assetId: 601, materialId: 802 })
    expect(await sync?.selectVersion(picked)).toMatchObject({ state: 'matchable', materialId: 802 })
    await expect(sync?.selectVersion({ ...picked, scriptId: 2709 })).rejects.toThrow('剧变项目已改变')
    await expect(sync?.upload({ projectDir: dir, file: 'assets/道具/钢夹-v1.png' })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(await sync?.publish(request)).toMatchObject({ state: 'matchable', assetId: 601, materialId: 802 })
    expect(casts).toEqual(['/aigc/material/confirm/802'])
    expect(posts).toHaveLength(1)
  } finally {
    await ctx?.fiber.dispose()
    transport.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})

it('rejects an invalid configured card-history limit before registering asset tools', async () => {
  const ctx = new Context()
  try {
    await expect(Jubian.apply(ctx, { cardReadLimit: 0 })).rejects.toThrow('cardReadLimit must be an integer 1..100000')
  } finally {
    await ctx.fiber.dispose()
  }
})

it('uploads only images inside a project that names a 剧变 project, and passes a refusal on', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-asset-upload-'))
  try {
    type SyncSteps = NonNullable<AssetSyncDeps['steps']>
    const upload = vi.fn<SyncSteps['upload']>().mockResolvedValue({ materialUrl: 'https://media.example/up.png', materialType: 'image', sortOrder: 1 })
    const register = vi.fn<SyncSteps['register']>()
    const sync = jubianAssetSync({ client: new JubianClient({ credential: async () => 'token' }), ledger: new JubianLedger({ root: join(root, 'ledger') }),
      scan: { pageSize: 10, pageLimit: 1 }, publish: { inventory: { pageSize: 10, pageLimit: 1 }, waitMs: 0, pollMs: 500 },
      steps: { upload, register, publish: vi.fn() } })
    const bare = await project(join(root, 'bare'))
    expect(await sync.upload({ projectDir: bare, file: 'assets/道具/钢夹-v1.png' })).toEqual({ state: 'no-project' })
    await expect(sync.register({ projectDir: bare, kind: 'prop', name: 'x', url: 'https://media.example/up.png', key: 'k' })).rejects.toThrow(/jubian_script_id/)
    const dir = await project(join(root, 'bound'), { jubian_script_id: 2708 })
    expect(await sync.upload({ projectDir: dir, file: 'assets/道具/钢夹-v1.png' })).toEqual({ state: 'uploaded', url: 'https://media.example/up.png' })
    expect(upload).toHaveBeenCalledWith(expect.anything(), Buffer.from('png'), {})
    const signal = new AbortController().signal
    upload.mockResolvedValueOnce({ uploaded: false })
    expect(await sync.upload({ projectDir: dir, file: 'assets/道具/钢夹-v1.png', signal })).toEqual({ state: 'refused', reason: '图片没有上传' })
    await writeFile(join(root, 'outside.png'), Buffer.from('png'))
    expect(await sync.upload({ projectDir: dir, file: '../../outside.png' })).toEqual({ state: 'refused', reason: '图片不在项目文件夹里' })
    expect(await sync.upload({ projectDir: dir, file: 'missing.png' })).toEqual({ state: 'refused', reason: '图片不在项目文件夹里' })
    upload.mockResolvedValueOnce({ uploaded: false, status: 'alignment_required', guidance: '两条边必须是 16 的倍数' })
    expect(await sync.upload({ projectDir: dir, file: 'assets/道具/钢夹-v1.png' })).toEqual({ state: 'refused', reason: '两条边必须是 16 的倍数' })
    expect(register).not.toHaveBeenCalled()
    register.mockResolvedValueOnce({})
    expect(await sync.register({ projectDir: dir, kind: 'prop', name: '钢夹', url: 'https://media.example/up.png', key: 'pending' }))
      .toEqual({ status: 'unconfirmed', scriptId: 2708, assetId: null })

    const invalid = await project(join(root, 'invalid'), { jubian_script_id: 'unknown' })
    await expect(sync.upload({ projectDir: invalid, file: 'assets/道具/钢夹-v1.png' })).rejects.toThrow('project_config.json 读不出 jubian_script_id')
    vi.mocked(readFile).mockImplementationOnce(async () => { throw 'configuration unavailable' })
    await expect(sync.upload({ projectDir: dir, file: 'assets/道具/钢夹-v1.png' })).rejects.toThrow('configuration unavailable')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('publishes an uploaded image of a bound project, as a new asset or as a version of an existing one', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-asset-publish-sync-'))
  try {
    const publication = { state: 'matchable' as const, scriptId: 2708, assetId: 41, materialId: 900, hsAssetId: 'hs-900' }
    const publish = vi.fn(async () => publication), register = vi.fn()
    const ledger = new JubianLedger({ root: join(root, 'ledger') }), client = new JubianClient({ credential: async () => 'token' })
    const timing = { inventory: { pageSize: 10, pageLimit: 1 }, waitMs: 0, pollMs: 500 }
    const sync = jubianAssetSync({ client, ledger, scan: { pageSize: 10, pageLimit: 1 }, publish: timing, nameLimit: { maxChars: 12 },
      steps: { upload: vi.fn(), register, publish } })
    const dir = await project(join(root, 'bound'), { jubian_script_id: 2708 })
    const request = { projectDir: dir, kind: 'character' as const, name: '全剧｜角色｜陈山', url: 'https://media.example/up.png', key: 'k' }
    expect(await sync.publish({ ...request, parentAssetId: 41 })).toBe(publication)
    expect(publish).toHaveBeenLastCalledWith(client, ledger, { scriptId: 2708, assetType: 1, name: '全剧｜角色｜陈山',
      url: 'https://media.example/up.png', key: 'k', parentAssetId: 41 }, { ...timing, scan: { pageSize: 10, pageLimit: 1 }, register })
    const controller = new AbortController()
    await sync.publish({ ...request, signal: controller.signal })
    expect(publish).toHaveBeenLastCalledWith(client, ledger, { scriptId: 2708, assetType: 1, name: '全剧｜角色｜陈山',
      url: 'https://media.example/up.png', key: 'k' }, { ...timing, scan: { pageSize: 10, pageLimit: 1 }, signal: controller.signal, register })
    await expect(sync.publish({ ...request, name: '全剧｜角色｜一个非常非常长的名字' })).rejects.toThrow()
    const bare = await project(join(root, 'bare'))
    await expect(sync.publish({ ...request, projectDir: bare })).rejects.toThrow(/jubian_script_id/)
    await expect(sync.publish({ ...request, scriptId: 2709 })).rejects.toThrow('剧变项目已改变')
    expect(publish).toHaveBeenCalledTimes(2)
    const plain = jubianAssetSync({ client, ledger, scan: { pageSize: 10, pageLimit: 1 }, publish: { ...timing, waitMs: 0 } })
    await expect(plain.publish({ ...request, projectDir: bare })).rejects.toThrow(/jubian_script_id/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('reports invalid project metadata and preserves incomplete registration readback', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-sync-readback-'))
  const client = new JubianClient({ credential: async () => 'token' })
  const ledger = new JubianLedger({ root: join(root, 'ledger') })
  const scan = { pageSize: 10, pageLimit: 1 }
  const publish = { inventory: scan, waitMs: 0, pollMs: 500 }
  const register = vi.fn<NonNullable<AssetSyncDeps['steps']>['register']>().mockResolvedValue({ status: null, created_asset_id: null })
  const sync = jubianAssetSync({ client, ledger, scan, publish, steps: { upload: vi.fn(), register, publish: vi.fn() } })
  const plain = jubianAssetSync({ client, ledger, scan, publish })
  try {
    const dir = await project(root, { jubian_script_id: 2708 })
    const request = { projectDir: dir, kind: 'prop' as const, name: '钢夹-v1', url: 'https://media.example/up.png', key: 'k' }
    const image = { projectDir: dir, file: 'assets/道具/钢夹-v1.png' }
    expect(await sync.register(request)).toEqual({ status: 'unconfirmed', scriptId: 2708, assetId: null })
    expect(await plain.upload({ ...image, file: 'assets/道具/missing.png' })).toEqual({ state: 'refused', reason: '图片不在项目文件夹里' })
    await expect(plain.upload(image)).rejects.toHaveProperty('code', 'CONTRACT_CHANGED')
    await writeFile(join(dir, 'project_config.json'), 'invalid JSON')
    await expect(sync.upload(image)).rejects.toThrow('project_config.json 读不出 jubian_script_id')
    const capture = vi.spyOn(projectBinding, 'recoveryProject').mockRejectedValueOnce('project metadata unavailable')
    try {
      await expect(sync.upload(image)).rejects.toThrow('project metadata unavailable')
    } finally { capture.mockRestore() }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
