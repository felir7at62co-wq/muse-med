import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { JubianError } from '@deepseek-ai/dsh-jubian'
import { apply, inject, name, workspacePipelineToken } from '../src/index.ts'
import type { Config } from '../src/index.ts'
import { JubianImageRoutes } from '../src/image.ts'
import { JubianToken } from '../src/token.ts'
import { JubianBudgets } from '../src/budget.ts'
import * as Methods from '../src/methods.ts'
import { JubianVideoSelection } from '../src/video-session.ts'
import * as ReferenceBridge from '../src/character-reference-qa-bridge.ts'
import * as ReferenceStore from '../src/character-reference-qa-authorization.ts'
import * as Find from '../src/find.ts'

interface Registered {
  name: string
  description: string
  parameters: Record<string, unknown>
  execute: (args: unknown, exec: unknown) => Promise<unknown>
}

/** Mount the plugin against a stub `tools` registry and a stub credential store. */
async function mount(options: {
  config?: Partial<Config>
  jobs?: { start: (spec: unknown) => string }
  defaultLedger?: boolean
  qaStore?: boolean
  services?: Readonly<Record<string, unknown>>
  videoSelection?: Pick<JubianVideoSelection, 'initialize' | 'catalogue' | 'ask' | 'reconcile' | 'assertCurrent'>
    & Partial<Pick<JubianVideoSelection, 'selectionFor'>>
} = {})
  : Promise<{ registered: Registered[]; mounted: unknown[]; root: string }> {
  const registered: Registered[] = []
  const mounted: unknown[] = []
  const disposers: Array<() => unknown> = []
  const ctx = Object.assign(new Context(), {
    plugin: (plugin: unknown) => { mounted.push(plugin) },
    effect: (callback: () => unknown) => {
      const result = callback()
      if (typeof result === 'function') {
        const dispose = (): unknown => Reflect.apply(result, undefined, [])
        disposers.push(dispose)
      }
      return result
    },
    on: () => () => {},
    get: (service: string) => service === 'jobs' ? options.jobs : service === 'jubianVideoSelection' ? options.videoSelection : options.services?.[service],
    tools: {
      register: (definition: Registered) => {
        registered.push(definition)
        return () => {}
      },
    },
    credentials: { resolve: async () => ({ value: 'eyJhbGci.payload.sig', source: 'file' }) },
  })
  const root = await mkdtemp(join(tmpdir(), 'jubian-tools-'))
  onTestFinished(async () => {
    for (const dispose of disposers.toReversed()) await dispose()
    await rm(root, { recursive: true, force: true })
  })
  if (options.defaultLedger) {
    vi.stubEnv('DSH_HOME', root)
    onTestFinished(() => { vi.unstubAllEnvs() })
  }
  await apply(ctx, { ...(options.defaultLedger ? {} : { ledgerRoot: root }), workspaceSecrets: false,
    ...(options.qaStore ? {
      characterReferenceQaAuthorizationDataRoot: root,
      characterReferenceQaAuthorizationDatabasePath: join(root, 'authorization', 'qa.sqlite'),
    } : {}),
    ...options.config })
  return { registered, mounted, root }
}

const managedInput = {
  method: 'image_generate', script_id: 1, asset_name: 'Fixture Character', asset_type: 1, prompt: 'fixture portrait',
  idempotency_key: 'routing-fixture', character_reference: {
    authorization_id: 'routing-authorization', authorization_version: 1,
    character_id: 'routing-character', catalog_asset_id: 'character:fixture:routing',
    image_sha256: 'a'.repeat(64), managed_reference_id: 'routing-managed-upload',
  },
}

it.each([null, [], true, { method: 1 }, { method: 'upload_character_reference', character_reference: null },
  { method: 'upload_character_reference', character_reference: [] }])
('refuses malformed isolated-QA argument bags before dispatch: %j', async (args) => {
  const method = vi.spyOn(Methods, 'assetMethod').mockResolvedValue({ unused: true })
  onTestFinished(() => { method.mockRestore() })
  const asset = (await mount({ qaStore: true })).registered.find(tool => tool.name === 'jubian_asset')!
  await expect(asset.execute(args, {})).rejects.toThrow('Isolated character-reference QA allows only read operations')
  expect(method).not.toHaveBeenCalled()
})

it('allows isolated-QA catalogue and project discovery without opening a write route', async () => {
  const catalogue = vi.spyOn(Methods, 'catalogMethod').mockResolvedValue({ models: [] })
  const find = vi.spyOn(Find, 'findMethod').mockResolvedValue({ matches: [] })
  onTestFinished(() => { catalogue.mockRestore(); find.mockRestore() })
  const { registered } = await mount({ qaStore: true })
  expect(await registered.find(tool => tool.name === 'jubian_catalog')!.execute({ method: 'models' }, {}))
    .toEqual({ models: [] })
  expect(await registered.find(tool => tool.name === 'jubian_find')!.execute({ scope: 'mine' }, {}))
    .toEqual({ matches: [] })
})

it.each([true, false])('forwards the private-owner question with cancellation=%s when the user declines', async (withSignal) => {
  const signal = withSignal ? new AbortController().signal : undefined
  const ask = vi.fn(async (_request: { readonly signal?: AbortSignal }) => ({ answers: [] }))
  const { registered } = await mount({ defaultLedger: true, services: {
    characterReferenceAuthority: { read: async () => ({
      projectDirectory: '/synthetic/project', scriptId: 1, characterId: 'char_fixture',
      characterName: 'Fixture Character', roleClass: 'important_support', catalogAssetId: 'character:fixture:routing',
      imageSha256: 'a'.repeat(64), metadataStatus: 'pending_review', contentType: 'image/png',
      data: Uint8Array.of(137, 80, 78, 71),
    }) },
    userQuestions: { ask }, museAccount: {
      status: async () => ({ state: 'signed-in', username: 'FixtureOwner', verified: true }),
    },
  } })
  await expect(registered.find(tool => tool.name === 'jubian_character_reference_authorize')!.execute({
    script_id: 1, character_id: 'char_fixture', catalog_asset_id: 'character:fixture:routing', image_sha256: 'a'.repeat(64),
  }, { agent: { ctx: {}, session: { id: 'declined-private-owner' } }, ...(signal === undefined ? {} : { signal }) }))
    .rejects.toThrow('did not explicitly authorize')
  expect(ask.mock.calls[0]?.[0].signal).toBe(signal)
})

it.each([true, false])('passes managed generation through the exact routing checks with isolated QA=%s', async (qaStore) => {
  const assetMethod = vi.spyOn(Methods, 'assetMethod').mockResolvedValue({ asset: null })
  const videoMethod = vi.spyOn(Methods, 'videoMethod').mockResolvedValue({ task: null })
  const prepareGeneration = vi.fn<ReferenceBridge.CharacterReferenceQaBridge['prepareGeneration']>()
    .mockRejectedValue(new Error('fixture managed identity inspected'))
  const bridge = vi.spyOn(ReferenceBridge, 'createCharacterReferenceQaBridge').mockReturnValue({
    upload: async () => { throw new Error('unused upload') }, prepareGeneration,
  })
  onTestFinished(() => { assetMethod.mockRestore(); videoMethod.mockRestore(); bridge.mockRestore() })
  const authority = { read: async () => { throw new Error('unused authority') } }
  const { registered } = await mount({ qaStore, defaultLedger: !qaStore, services: { characterReferenceAuthority: authority } })
  const asset = registered.find(tool => tool.name === 'jubian_asset')!
  const video = registered.find(tool => tool.name === 'jubian_video')!
  await asset.execute({ method: 'get', asset_id: 1 }, {})
  await video.execute({ method: 'task', task_id: 2 }, {})
  expect(assetMethod).toHaveBeenCalledOnce()
  expect(videoMethod).toHaveBeenCalledOnce()
  const agent = { ctx: {}, session: { id: 'routing-session', header: {} } }
  await expect(video.execute(managedInput, { agent })).rejects.toThrow('fixture managed identity inspected')
  expect(prepareGeneration).toHaveBeenCalledWith(agent.session, {
    authorizationId: 'routing-authorization', authorizationVersion: 1, scriptId: 1,
    characterId: 'routing-character', catalogAssetId: 'character:fixture:routing',
    imageSha256: 'a'.repeat(64), idempotencyKey: 'routing-fixture', managedReferenceId: 'routing-managed-upload',
  }, undefined)
  expect(bridge.mock.calls[0]?.[0]).toMatchObject({ authority })
  const prepared: ReferenceBridge.CharacterReferenceQaGenerationPreparation = {
    authorizationEnvironment: qaStore ? 'isolated_qa' : 'project_private',
    authorizationId: 'routing-authorization', authorizationVersion: 1, scriptId: 1,
    characterId: 'routing-character', characterName: 'Fixture Character', roleClass: 'important_support',
    catalogAssetId: 'character:fixture:routing', imageSha256: 'a'.repeat(64),
    managedReferenceId: 'routing-managed-upload', materialUri: 'https://fixture.invalid/private-reference.png',
    beforeReserve: async () => {}, settleAccepted: () => {}, settleUnknown: () => {}, reconcileRecorded: async () => {},
  }
  prepareGeneration.mockResolvedValueOnce(prepared)
  expect(await video.execute(managedInput, { agent })).toEqual({ task: null })
  expect(videoMethod.mock.calls.at(-1)?.[3]?.characterReferenceGeneration).toBe(prepared)
  expect(typeof bridge.mock.calls.at(-1)?.[0].ownerIdentity).toBe(qaStore ? 'undefined' : 'function')
})

it('rejects managed references on a different method and absent authority before provider work', async () => {
  const videoMethod = vi.spyOn(Methods, 'videoMethod').mockResolvedValue({ unused: true })
  onTestFinished(() => { videoMethod.mockRestore() })
  const { registered } = await mount()
  const video = registered.find(tool => tool.name === 'jubian_video')!
  await expect(video.execute({ ...managedInput, method: 'task', task_id: 1 }, {}))
    .rejects.toThrow('supported only by image_generate')
  await expect(video.execute({ ...managedInput, method: 'image_generate_batch', items: [] }, {}))
    .rejects.toThrow('supported only by image_generate')
  await expect(video.execute(managedInput, { agent: { ctx: {}, session: { id: 'missing-authority', header: {} } } }))
    .rejects.toThrow('not configured in this Host')
  expect(videoMethod).not.toHaveBeenCalled()
})

const blankReference = {
  authorization_id: '', authorization_version: 1, character_id: '',
  catalog_asset_id: '', image_sha256: '', managed_reference_id: '',
}

it.each([
  { method: 'task', task_id: 2 },
  { method: 'tasks', script_id: 1, task_type: 1 },
  { method: 'subtasks', task_id: 2 },
  { method: 'sources', script_id: 1, storyboard_id: 3 },
  { method: 'unresolved', script_id: 1 },
  { method: 'image_generate', script_id: 7315, asset_category: '场景', asset_type: 2, asset_name: '宴会厅', prompt: '空置的宴会厅', idempotency_key: 'scene' },
  { method: 'image_generate', script_id: 7315, asset_category: '道具', asset_type: 3, asset_name: '餐盘', prompt: '餐盘', idempotency_key: 'prop' },
  { method: 'image_generate', script_id: 7315, asset_name: '现有道具', asset_type: 3, prompt: '替换', parent_asset_id: 17, idempotency_key: 'replace' },
  { method: 'image_generate_batch', script_id: 7315, items: [{ asset_name: '宴会厅', asset_type: 2, prompt: '空厅', idempotency_key: 'hall' }] },
])('discards fully blank image-reference fields on the ordinary $method route', async (args) => {
  const videoMethod = vi.spyOn(Methods, 'videoMethod').mockResolvedValue({ task: null })
  const bridge = vi.spyOn(ReferenceBridge, 'createCharacterReferenceQaBridge')
  onTestFinished(() => { videoMethod.mockRestore(); bridge.mockRestore() })
  const { registered } = await mount()
  const video = registered.find(tool => tool.name === 'jubian_video')!
  for (const authorization_version of [0, 1]) {
    expect(await video.execute({
      ...args, character_reference: { ...blankReference, authorization_version },
    }, {})).toEqual({ task: null })
  }
  expect(videoMethod.mock.calls.map(call => call[2])).toStrictEqual([args, args])
  expect(videoMethod.mock.calls.every(call => call[3]?.characterReferenceGeneration === undefined)).toBe(true)
  expect(bridge).not.toHaveBeenCalled()
})

it('replays the fully populated 7315 no-reference create request through transport and the ledger', async () => {
  const modelId = 'doubao-seedream-5-5-261028'
  const platformId = 'FANG_ZHOU'
  const writes: Record<string, unknown>[] = []
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString()
    let data: unknown
    if (url.includes('getSelectList')) data = [{ id: 66, modelId, platformId, unitPrice: 1, unit: '张',
      genTypes: [{ id: 97, type: 3 }],
      videoStandards: [{ id: 473, ratio: '16:9', resolution: '2K', width: 2560, height: 1440, genNum: 1 }] }]
    else if (url.endsWith('/aigc/asset') && init?.method === 'POST' && typeof init.body === 'string') {
      writes.push(JSON.parse(init.body) as Record<string, unknown>)
      data = 7001
    } else if (url.endsWith('/aigc/asset/7001')) data = { id: 7001, assetType: 1, hsAssetStatus: 'Active' }
    else if (url.endsWith('getGeneratedImageByAssetId?assetId=7001')) data = [{
      assetId: 7001, id: 7002, assetUrl: 'https://example.test/candidate.png', hsAssetStatus: 'Active', isUsed: 0 }]
    else throw new Error('Unexpected provider route in ordinary image replay')
    return Response.json({ code: 200, data })
  })
  onTestFinished(() => { fetch.mockRestore() })
  const { registered, root } = await mount()
  await writeFile(join(root, 'authorization.json'), JSON.stringify({ version: 1, projects: { '7315': { limit: '1', unit: 'CNY' } } }))
  const video = registered.find(tool => tool.name === 'jubian_video')!
  const args = { method: 'image_generate', script_id: 7315, asset_category: '角色', asset_type: 1, asset_name: '测试角色',
    prompt: '单人写实设定图', episode: '全剧', idempotency_key: '7315-original-key',
    character_reference: { ...blankReference, authorization_version: 0 }, image_aspect_ratio: '16:9',
    image_model_id: modelId, image_platform_id: platformId, image_resolution: '2K', image_spec_id: 473,
    image_style: 'live_action', items: [], model_id: '', package_number: '', page_num: 1, page_size: 100,
    parent_asset_id: 0, parent_result_id: 0, platform_id: '', references: [], resolution: '',
    storyboard_id: 0, task_id: 0, task_name: '', task_type: 2, delivery_resolution: '' }
  expect(await video.execute(args, {})).toMatchObject({ parent_asset_id: 7001, material_id: 7002 })
  expect(await video.execute(args, {})).toMatchObject({ replayed: true })
  expect(writes).toHaveLength(1)
  expect(writes[0]).toMatchObject({ scriptId: 7315, assetType: 1 })
  expect(writes[0]).not.toHaveProperty('id')
})

it.each([null, {}, { ...blankReference, unexpected: '' }])
('rejects a malformed image reference at schema validation: %j', async (character_reference) => {
  const videoMethod = vi.spyOn(Methods, 'videoMethod').mockResolvedValue({ unused: true })
  onTestFinished(() => { videoMethod.mockRestore() })
  const { registered } = await mount()
  const video = registered.find(tool => tool.name === 'jubian_video')!
  await expect(video.execute({ method: 'task', task_id: 2, character_reference }, {}))
    .rejects.toThrow('invalid arguments')
  expect(videoMethod).not.toHaveBeenCalled()
})

it.each([
  { ...blankReference, authorization_version: 2 },
  { ...blankReference, authorization_id: 'authorization' },
  { ...blankReference, character_id: 'character' },
  { ...blankReference, catalog_asset_id: 'asset' },
  { ...blankReference, image_sha256: 'a'.repeat(64) },
  { ...blankReference, managed_reference_id: 'managed-upload' },
])('rejects a non-placeholder image reference on a read-only method: %j', async (character_reference) => {
  const videoMethod = vi.spyOn(Methods, 'videoMethod').mockResolvedValue({ unused: true })
  onTestFinished(() => { videoMethod.mockRestore() })
  const { registered } = await mount()
  const video = registered.find(tool => tool.name === 'jubian_video')!
  await expect(video.execute({ method: 'task', task_id: 2, character_reference }, {}))
    .rejects.toThrow('supported only by image_generate')
  expect(videoMethod).not.toHaveBeenCalled()
})

it('rejects a blank image reference on a chargeable video operation before dispatch', async () => {
  const videoMethod = vi.spyOn(Methods, 'videoMethod').mockResolvedValue({ unused: true })
  onTestFinished(() => { videoMethod.mockRestore() })
  const { registered } = await mount()
  const video = registered.find(tool => tool.name === 'jubian_video')!
  await expect(video.execute({
    method: 'upscale', task_id: 2, idempotency_key: 'test-upscale', character_reference: blankReference,
  }, {})).rejects.toThrow('supported only by image_generate')
  expect(videoMethod).not.toHaveBeenCalled()
})

it.each(['no-agent', 'no-question-ui', 'no-account', 'unverified-account'] as const)
('refuses project-private authorization with %s without contacting the provider', async (scenario) => {
  const services: Record<string, unknown> = {
    characterReferenceAuthority: { read: async () => { throw new Error('unexpected authority read') } },
    ...(scenario === 'no-question-ui' ? {} : { userQuestions: { ask: async () => ({ answers: [] }) } }),
    ...(scenario !== 'unverified-account' ? {} : { museAccount: {
      status: async () => ({ state: 'signed-in', username: 'FixtureOwner', verified: false }),
    } }),
  }
  const { registered } = await mount({ defaultLedger: true, services })
  const authorize = registered.find(tool => tool.name === 'jubian_character_reference_authorize')!
  const exec = scenario === 'no-agent' ? {} : { agent: { ctx: {}, session: { id: 'private-routing' } } }
  await expect(authorize.execute({ script_id: 1, character_id: 'char_fixture',
    catalog_asset_id: 'character:fixture:routing', image_sha256: 'a'.repeat(64) }, exec))
    .rejects.toThrow(scenario === 'no-agent' ? 'live Muse Agent' : scenario === 'no-question-ui'
      ? 'live user-question UI' : scenario === 'no-account' ? 'signed-in Muse account' : 'verified, signed-in Muse account')
})

it.each(['unavailable', 'denied'] as const)('disposes %s private-ledger initialization without hiding the error', async (failure) => {
  const open = ReferenceStore.openCharacterReferenceQaAuthorizationStore
  const initialization = vi.spyOn(ReferenceStore, 'openCharacterReferenceQaAuthorizationStore').mockImplementation(async (options) => {
    if (options.environment === ReferenceStore.CHARACTER_REFERENCE_PRIVATE_ENVIRONMENT) {
      if (failure === 'unavailable') return undefined
      throw new Error('fixture database denied')
    }
    return await open(options)
  })
  onTestFinished(() => { initialization.mockRestore() })
  const { registered } = await mount({ defaultLedger: true, services: {
    characterReferenceAuthority: { read: async () => { throw new Error('unused authority') } },
    userQuestions: { ask: async () => ({ answers: [] }) },
  } })
  const authorize = registered.find(tool => tool.name === 'jubian_character_reference_authorize')!
  await expect(authorize.execute({ script_id: 1, character_id: 'char_fixture',
    catalog_asset_id: 'character:fixture:routing', image_sha256: 'a'.repeat(64) },
  { agent: { ctx: {}, session: { id: 'private-db-failure' } } }))
    .rejects.toThrow(failure === 'unavailable' ? 'ledger is unavailable' : 'fixture database denied')
})

describe('tool-jubian registration', () => {
  it.each([{ imageReferencePageSize: 0 }, { imageReferencePageSize: 1001 },
    { imageReferencePageLimit: 0 }, { imageReferencePageLimit: 101 }])
  ('rejects invalid adopted-image scan bounds at mount: %j', async (config) => {
    await expect(mount({ config })).rejects.toThrow('imageReference')
  })

  it('forwards the resolved adopted-image scan bounds to video calls', async () => {
    const videoMethod = vi.spyOn(Methods, 'videoMethod').mockResolvedValue({ task: null })
    onTestFinished(() => { videoMethod.mockRestore() })
    const { registered } = await mount({ config: { imageReferencePageSize: 2, imageReferencePageLimit: 3 } })
    await registered.find(tool => tool.name === 'jubian_video')!.execute({ method: 'task', task_id: 9 }, {})
    expect(videoMethod.mock.calls[0]?.[3]).toMatchObject({ imageReferenceScan: { pageSize: 2, pageLimit: 3 } })
  })

  it('uses the deployment home for an omitted ledger directory and renders the registered budget output', async () => {
    const { registered, root } = await mount({ defaultLedger: true })
    const budget = registered.find(tool => tool.name === 'jubian_budget')!
    expect(await budget.execute({ action: 'read', script_id: 2708 }, {})).toMatchObject({
      authorization_path: join(root, 'jubian', 'ledger', 'authorization.json'), source: 'unconfigured',
    })
  })
  it.each(['yes', 1, null])('rejects a nonboolean generated-media approval %j at the registered tool schema', async (approval) => {
    const transport = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected transport'))
    onTestFinished(() => { transport.mockRestore() })
    const { registered, root } = await mount(), storyboard = registered.find(tool => tool.name === 'jubian_storyboard')!
    await expect(storyboard.execute({ method: 'delete_preview', script_id: 2708, project_dir: root,
      storyboard_ids: [1], delete_reason: 'User approved card cleanup', authorization_basis: 'Delete card 1',
      include_generated_media: approval }, {})).rejects.toThrow('invalid arguments')
    expect(transport).not.toHaveBeenCalled()
  })

  it.each([{}, { project_dir: '/project' }, { project_dir: '/project', limit_cny: '20' }])
  ('refuses an incomplete registered budget update %j before reading the project', async (fields) => {
    const budget = (await mount()).registered.find(tool => tool.name === 'jubian_budget')!
    await expect(budget.execute({ action: 'update', script_id: 2708, ...fields },
      { agent: {}, signal: new AbortController().signal }))
      .rejects.toThrow('live agent')
  })

  it('starts an owned snatch job, exposes its window and cancels the job hook without leaving a timer', async () => {
    const jobs: { kind: string; owner: string; run: () => { cancel: () => void; done: Promise<{ status: string }> } }[] = []
    const { registered } = await mount({ config: { timeoutMs: 1000, imageActiveTimeoutMs: 1000, imageActivePollMs: 100,
      baseUrl: 'https://workbench.example/', nameSeparator: '｜', seriesLabel: '全剧', assetIndexPath: 'assets/index.json' },
    jobs: { start: (spec) => {
      jobs.push(spec as (typeof jobs)[number])
      return 'owned-snatch-job'
    } } })
    const tool = registered.find(tool => tool.name === 'jubian_snatch')!
    const start_at = new Date(Date.now() + 60000).toISOString(), end_at = new Date(Date.now() + 120000).toISOString()
    const args = { scope: 'ids', script_ids: [11], start_at, end_at,
      idempotency_prefix: 'approved-window', authorization_basis: 'User approved ID 11 within this window' }
    await expect(tool.execute(args, {})).rejects.toThrow('owning Agent')
    expect(jobs).toEqual([])
    expect(await tool.execute(args, { agent: { id: 'mock-owner' } })).toMatchObject({ job_id: 'owned-snatch-job', start_at, end_at })
    expect(jobs[0]).toMatchObject({ kind: 'jubianClaim', owner: 'mock-owner' })
    const hook = jobs[0]!.run()
    try { hook.cancel(); expect((await hook.done).status).toBe('killed') }
    finally { hook.cancel(); await hook.done }
  })

  it('refuses snatch without a jobs provider and protects registered read calls with credential resolution', async () => {
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(
      JSON.stringify({ code: 200, data: { rows: [], total: 0 } })))
    onTestFinished(() => { transport.mockRestore() })
    const { registered } = await mount()
    const start_at = new Date(Date.now() + 60000).toISOString(), end_at = new Date(Date.now() + 120000).toISOString()
    await expect(registered.find(tool => tool.name === 'jubian_snatch')!.execute({ scope: 'ids', script_ids: [11],
      start_at, end_at, idempotency_prefix: 'window', authorization_basis: 'User approved ID 11' }, {})).rejects.toThrow('jobs provider')
    expect(await registered.find(tool => tool.name === 'jubian_find')!.execute({ scope: 'mine', name: 'empty' }, {}))
      .toMatchObject({ matches: [] })
    await expect(registered.find(tool => tool.name === 'jubian_claim')!.execute({ method: 'inspect', script_id: 11 }, {}))
      .rejects.toThrow()
    await expect(registered.find(tool => tool.name === 'jubian_media')!.execute({ method: 'download',
      media_url: 'https://untrusted.example/image.png', media_kind: 'image', output_path: '/unused.png' }, {})).rejects.toThrow()
  })
  it('applies configured readback bounds and index paths before refusing incomplete work', async () => {
    const transport = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected transport'))
    onTestFinished(() => { transport.mockRestore() })
    const { registered, root } = await mount({ config: {
      imageActiveTimeoutMs: 1000, imageActivePollMs: 100, assetIndexPath: 'assets/index.json',
    } })
    await expect(registered.find(tool => tool.name === 'jubian_video')!.execute({ method: 'image_generate',
      script_id: 2708, asset_name: 'lead', asset_type: 1, prompt: 'Portrait' }, {})).rejects.toThrow('idempotency_key')
    await expect(registered.find(tool => tool.name === 'jubian_organize')!.execute({ method: 'index',
      script_id: 2708, project_dir: root }, {})).rejects.toThrow()
    expect(transport).not.toHaveBeenCalled()
  })
  it('declares its identity and the services it needs', () => {
    expect(name).toBe('tool-jubian')
    expect(inject).toEqual(['tools', 'credentials'])
  })

  it('mounts account and conversation Remote services beside the tools', async () => {
    const { mounted } = await mount()
    expect(mounted).toEqual([JubianToken, JubianBudgets, JubianImageRoutes, JubianVideoSelection])
  })

  it('registers the domain tools and background watcher', async () => {
    const tools = (await mount()).registered
    expect(tools.map(tool => tool.name).sort()).toEqual(
      ['jubian_asset', 'jubian_budget', 'jubian_catalog', 'jubian_character_reference_authorize', 'jubian_claim', 'jubian_find',
        'jubian_manuscript', 'jubian_media', 'jubian_model', 'jubian_organize', 'jubian_project', 'jubian_snatch',
        'jubian_storyboard', 'jubian_video', 'jubian_watch'])
  })

  it.each([true, false])('publishes frozen scope checks only when the Host enforces operator intent (enabled=%s)', async (enabled) => {
    const { registered } = await mount({ config: { requireVideoIntent: enabled } })
    const storyboard = registered.find(tool => tool.name === 'jubian_storyboard')
    expect(storyboard).toBeDefined()
    const methods = storyboard?.parameters.properties as { method: { enum: string[]; description: string } }
    expect(methods.method.enum.includes('check_video_scope')).toBe(enabled)
    expect(methods.method.description.includes('check_video_scope')).toBe(enabled)
    expect(storyboard?.description).toContain('同项目、已获授权且就绪的独立分镜优先用 submit_video_batch')
    expect(storyboard?.description).toContain('单镜或试做不扩范围')
    expect(storyboard?.description).not.toContain('唯一正常通道')
    expect(storyboard?.description.includes('check_video_scope')).toBe(enabled)
    expect(storyboard?.description.includes('video_submission_scope')).toBe(enabled)
    expect(storyboard?.description.includes('needs_confirmation')).toBe(enabled)
    expect(storyboard?.description.includes('勿要求固定口令')).toBe(enabled)
    expect(storyboard?.description.includes('不得用终端、脚本、浏览器或供应商 API 代交')).toBe(enabled)
  })

  it('explains the four-card batch envelope and stops before dispatch on missing fields', async () => {
    const dispatch = vi.spyOn(Methods, 'storyboardMethod').mockRejectedValue(new Error('unexpected dispatch'))
    onTestFinished(() => { dispatch.mockRestore() })
    const { registered, root } = await mount()
    const storyboard = registered.find(tool => tool.name === 'jubian_storyboard')!
    const storyboards = Array.from({ length: 4 }, (_, index) => ({
      idempotency_key: `part-${index}`, body_path: join(root, `part-${index}.json`),
    }))
    for (const [missing, fields] of [['script_id', { storyboards }], ['storyboards', { script_id: 2708 }]] as const) {
      const result = storyboard.execute({ method: 'create_batch', ...fields }, {})
      await expect(result).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
      await expect(result).rejects.toThrow(new RegExp(`requires ${missing}.*当前选定项目.*完整分集.*原卡.*原键.*路径.*暂停`))
    }
    expect(dispatch).not.toHaveBeenCalled()
    expect(storyboard.description).toContain('create_batch 顶层必填 script_id 和 storyboards')
  })

  it('keeps a video budget refusal actionable without routing to another submission', async () => {
    const method = vi.spyOn(Methods, 'storyboardMethod').mockRejectedValue(new JubianError('BUDGET_EXCEEDED', '项目额度不足。'))
    onTestFinished(() => { method.mockRestore() })
    const { registered, root } = await mount()
    const storyboard = registered.find(tool => tool.name === 'jubian_storyboard')!
    const refused = storyboard.execute({ method: 'submit_video', preview_path: join(root, 'preview.json'),
      idempotency_key: 'fixture-key' }, {})
    await expect(refused).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' })
    await expect(refused).rejects.toThrow('项目额度不足。 暂停受阻项的付费操作')
    method.mockRejectedValueOnce(new JubianError('BUDGET_EXCEEDED'))
    await expect(storyboard.execute({ method: 'submit_video', preview_path: join(root, 'preview.json'),
      idempotency_key: 'fixture-key' }, {})).rejects.toThrow('暂停受阻项的付费操作')
    expect(method).toHaveBeenCalledTimes(2)
  })

  it('states the paid and side-effecting nature in the description itself', async () => {
    const tools = (await mount()).registered
    const byName = new Map(tools.map(tool => [tool.name, tool.description]))
    expect(byName.get('jubian_storyboard')).toContain('计费')
    expect(byName.get('jubian_video')).toContain('计费')
    expect(byName.get('jubian_asset')).toContain('副作用')
    expect(byName.get('jubian_media')).toContain('不产生费用')
    // A model reads the description, not the source: the retry rule must be there.
    for (const tool of ['jubian_asset', 'jubian_storyboard', 'jubian_video']) {
      expect(byName.get(tool)).toContain('idempotency_key')
    }
    // The organization view is the one tool a model must never read as a writer.
    expect(byName.get('jubian_organize')).toContain('只读')
    expect(byName.get('jubian_organize')).toContain('不重命名、不移动')
    // Reorganizing is the user's decision, so the rule travels with the schema.
    expect(byName.get('jubian_asset')).toContain('批量改名或搬家前必须先取得用户明确同意')
    expect(byName.get('jubian_claim')).toContain('canClaim=1')
    expect(byName.get('jubian_claim')).toContain('明确授权')
    expect(byName.get('jubian_snatch')).toContain('明确授权')
    expect(byName.get('jubian_snatch')).toContain('重启不恢复')
  })

  it('describes resolution hints without authorizing paid upscale', async () => {
    const video = (await mount()).registered.find(tool => tool.name === 'jubian_video')!
    const properties = video.parameters.properties as Record<string, { description: string }>
    expect(properties.delivery_resolution!.description).toContain('仅提示实际分辨率低于交付尺寸')
    expect(properties.delivery_resolution!.description).toContain('不是内容不可用判定，也不构成付费义务')
    expect(properties.delivery_resolution!.description).not.toContain('必须先转高清才能使用')
    expect(video.description).toContain('SD2.5 默认使用原片，不自动提交或等待高清')
    expect(video.description).toContain('仿真人剧默认使用原片，不自动转高清')
    expect(video.description).toContain('任何模型都不能仅因 needs_upscale=true 自动付费')
    expect(video.description).toContain('仅在用户明确要求或授权具体高清处理时调用 upscale（包括 SD2.5）')
    expect(video.description).toContain('普通导出尺寸与真实源分辨率须分别如实报告')
    expect(video.description).toContain('1080p 是高清目标档位，不承诺精确 1080×1920')
    expect(video.description).toContain('实际宽高以输出文件探测为准')
    expect(video.description).toContain('费用报告分列提交估算、账本占账与任务行 real_cost')
    expect(video.description).toContain('ASR 等未返回费用时保持未知，不填零')
  })

  it('gives every tool a method enum and the fields that method needs', async () => {
    const tools = (await mount()).registered
    const byName = new Map(tools.map(tool => [tool.name, tool.parameters]))
    // `defineTool` compiles the authored parameter spec into raw JSON Schema, so
    // the assertions read the compiled shape rather than the authoring shorthand.
    const catalog = byName.get('jubian_catalog')!
    expect(Object.keys(catalog).sort()).toEqual(['properties', 'required', 'type'])
    expect(Object.keys(catalog.properties as Record<string, unknown>).sort()).toEqual(
      ['method', 'page_num', 'page_size', 'script_id', 'standard_id', 'task_type'])
    expect(catalog.required).toEqual(['method'])
    expect((catalog.properties as Record<string, { enum?: string[] }>).method!.enum)
      .toEqual(['auth', 'models', 'rate', 'script', 'episodes'])

    const video = byName.get('jubian_video')!
    expect((video.properties as Record<string, { enum?: string[] }>).method!.enum)
      .toEqual(['task', 'tasks', 'subtasks', 'sources', 'unresolved', 'image_generate', 'image_generate_batch', 'upscale', 'retry'])
    const videoProperties = video.properties as Record<string, Record<string, unknown>>
    expect(videoProperties.image_aspect_ratio).toMatchObject({ type: 'string', enum: ['16:9', '9:16'] })
    expect(videoProperties.image_aspect_ratio!.description).toContain('省略时保持 16:9')
    expect((video.properties as Record<string, Record<string, unknown>>).items).toMatchObject({
      type: 'array', items: { type: 'object', additionalProperties: false,
        required: ['idempotency_key', 'asset_name', 'prompt'] },
    })
    const batchItem = videoProperties.items!.items as { properties: Record<string, unknown> }
    expect(batchItem.properties.image_aspect_ratio).toMatchObject({ type: 'string', enum: ['16:9', '9:16'] })
    for (const properties of [videoProperties, batchItem.properties]) {
      const references = properties.references as { description: string }
      expect(references.description).toContain('唯一已采用图片')
      expect(references.description).toContain('显式 []')
    }

    const asset = byName.get('jubian_asset')!
    expect((asset.properties as Record<string, { enum?: string[] }>).method!.enum)
      .toEqual(['get', 'list', 'materials', 'generated_image', 'confirm_casting', 'register', 'remove', 'upload_reference', 'upload_character_reference', 'upload_audio',
        'create_folder', 'move', 'rename', 'audio_list', 'audio_get', 'audio_delete_preview', 'audio_delete_apply'])
    const assetKeys = Object.keys(asset.properties as Record<string, unknown>).sort()
    expect(assetKeys).toContain('image_path')
    expect(assetKeys).toContain('character_reference')
    expect(assetKeys).toContain('audio_path')
    // The three organization writes need their own arguments in the same schema.
    for (const key of ['folder_name', 'parent_id', 'asset_scope_type', 'root_category_type', 'material_ids',
      'target_folder_id']) {
      expect(assetKeys).toContain(key)
    }

    const organize = byName.get('jubian_organize')!
    expect((organize.properties as Record<string, { enum?: string[] }>).method!.enum).toEqual(['index'])
    expect([...(organize.required as string[])].sort()).toEqual(['method', 'project_dir', 'script_id'])
    expect(Object.keys(organize.properties as Record<string, unknown>).sort())
      .toEqual(['method', 'project_dir', 'script_id'])

    const media = byName.get('jubian_media')!
    expect(media).toMatchObject({
      required: ['method'],
      properties: {
        method: { enum: ['download', 'download_batch'] },
        media_kind: { enum: ['image', 'video'] },
        script_id: { type: 'number' },
        project_dir: { type: 'string' },
        downloads: { type: 'array',
          items: { type: 'object', additionalProperties: false, required: ['storyboard_id', 'media_url', 'output_path'] } },
      },
    })

    const storyboard = byName.get('jubian_storyboard')!
    const subtitleBox = (storyboard.properties as Record<string, Record<string, unknown>>).subtitle_box!
    expect(subtitleBox).toMatchObject({ type: 'object', additionalProperties: true })
    // The storyboard-native channel is the only normal subject-video path, so its
    // three methods and their arguments must be visible in the schema.
    expect((storyboard.properties as Record<string, { enum?: string[] }>).method!.enum)
      .toEqual(['list', 'get', 'create', 'create_batch', 'save', 'edit_preview', 'edit_batch_preview', 'edit_apply',
        'generate', 'select_assets', 'prepare_video', 'submit_video', 'submit_video_batch', 'reconcile_video', 'erase_subtitle',
        'delete_preview', 'delete_apply', 'audio_preview', 'audio_apply'])
    expect((storyboard.properties as Record<string, Record<string, unknown>>).selections!).toMatchObject(
      { type: 'array',
        items: { type: 'object', additionalProperties: false, required: ['material_key', 'asset_id'] } })
    const storyboardKeys = Object.keys(storyboard.properties as Record<string, unknown>).sort()
    expect(storyboardKeys).toContain('project_dir')
    expect(storyboardKeys).toContain('preview_path')
    expect(storyboardKeys).toContain('video_previews')
    expect(storyboardKeys).toContain('package_number')
    expect(storyboardKeys).toContain('episode')
    // The category decides the name segment and the asset library, so the schema
    // offers it wherever a name is composed.
    const videoParameters = byName.get('jubian_video')!.properties as Record<string, Record<string, unknown>>
    expect((videoParameters.asset_category as { enum?: string[] }).enum).toEqual(['角色', '场景', '道具'])
    expect(videoParameters.episode).toMatchObject({ type: 'string' })
  })

  it('keeps the original media fields required when only single download is registered', async () => {
    const { registered } = await mount({ config: { historicalVideoSourceVerification: true } })
    const media = registered.find(tool => tool.name === 'jubian_media')!.parameters
    expect(media.properties).toMatchObject({ method: { enum: ['download'] } })
    expect((media.properties as Record<string, { enum?: string[] }>).media_kind!.enum).toEqual(['image', 'video'])
    expect([...(media.required as string[])].sort()).toEqual(['media_kind', 'media_url', 'method', 'output_path'])
  })

  it('rejects incomplete and unverified ordinary media requests before fetching or writing', async () => {
    const { registered, root } = await mount()
    const media = registered.find(tool => tool.name === 'jubian_media')!
    const projectDir = await realpath(root)
    const output = join(projectDir, 'invalid-media')
    await mkdir(output)
    await writeFile(join(projectDir, 'project_config.json'), JSON.stringify({ jubian_script_id: 1 }))
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected media fetch'))
    onTestFinished(() => { fetch.mockRestore() })
    const mediaUrl = 'https://jubian-aigc.tos-cn-beijing.volces.com/offline/clip.mp4'
    const outputPath = join(output, 'clip.mp4')
    const exec = { agent: { session: { header: {} } }, signal: new AbortController().signal }
    const single = { method: 'download', media_url: mediaUrl, media_kind: 'video', output_path: outputPath }
    for (const field of ['media_url', 'media_kind', 'output_path'] as const) {
      const incomplete = Object.fromEntries(Object.entries(single).filter(([key]) => key !== field))
      await expect(media.execute(incomplete, exec))
        .rejects.toThrow(`jubian_media download requires ${field}`)
    }
    const batch = { method: 'download_batch', script_id: 1, project_dir: projectDir,
      downloads: [{ storyboard_id: 2, media_url: mediaUrl, output_path: outputPath }] }
    await expect(media.execute({ ...batch, downloads: [] }, exec))
      .rejects.toThrow('批量下载只支持当前普通会话中已核原卡的免费视频')
    await expect(media.execute({ ...batch, downloads: [{ storyboard_id: 2, media_url: mediaUrl }] }, exec))
      .rejects.toThrow('output_path')
    await expect(media.execute({ ...single, ...batch }, exec))
      .rejects.toThrow('批量下载只支持当前普通会话中已核原卡的免费视频')
    await expect(media.execute(batch, exec)).rejects.toThrow('缺少当前会话原卡来源')
    expect(fetch).not.toHaveBeenCalled()
    expect(await readdir(output)).toEqual([])
  })

  it('routes the three organization writes and the index view without touching the network', async () => {
    const tools = (await mount()).registered
    const asset = tools.find(tool => tool.name === 'jubian_asset')!
    // Each call satisfies `requireArguments` and then fails on the missing key,
    // which is what proves the method reached its own writer.
    await expect(asset.execute({ method: 'create_folder', folder_name: 'EP05', asset_scope_type: 2,
      root_category_type: 1 }, {})).rejects.toThrow(/idempotency_key/)
    await expect(asset.execute({ method: 'move', material_ids: [900], target_folder_id: 11,
      asset_scope_type: 2, root_category_type: 1 }, {})).rejects.toThrow(/idempotency_key/)
    await expect(asset.execute({ method: 'rename', material_id: 900, asset_name: 'x' }, {}))
      .rejects.toThrow(/idempotency_key/)
    // The registry validates the method against the schema's enum, so an
    // unknown method never reaches the dispatcher's own default arm.
    await expect(asset.execute({ method: 'nope' }, {})).rejects.toThrow(/invalid arguments/)

    const organize = tools.find(tool => tool.name === 'jubian_organize')!
    await expect(organize.execute({ method: 'index', script_id: 1,
      project_dir: join(tmpdir(), 'jubian-absent-project') }, {})).rejects.toThrow(/assets_manifest\.json/)

    const storyboard = tools.find(tool => tool.name === 'jubian_storyboard')!
    await expect(storyboard.execute({ method: 'select_assets', storyboard_id: 1, selections: [] }, {}))
      .rejects.toThrow(/idempotency_key/)
  })

  it('blocks every representative non-managed mutation while isolated reference QA is configured', async () => {
    const transport = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected transport'))
    onTestFinished(() => { transport.mockRestore() })
    const tools = (await mount({ qaStore: true })).registered
    expect(tools.some(tool => tool.name === 'jubian_character_reference_authorize')).toBe(false)
    const blocked: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
      ['jubian_budget', { action: 'update', script_id: 1 }],
      ['jubian_asset', { method: 'confirm_casting', material_id: 1, idempotency_key: 'qa-denied-confirm' }],
      ['jubian_asset', { method: 'register', script_id: 1, asset_name: 'fixture', asset_type: 1,
        asset_url: 'https://fixture.invalid/asset.png', idempotency_key: 'qa-denied-register' }],
      ['jubian_asset', { method: 'upload_reference', image_path: 'fixture.png', idempotency_key: 'qa-denied-upload' }],
      ['jubian_asset', { method: 'create_folder', folder_name: 'fixture', asset_scope_type: 1,
        root_category_type: 1, idempotency_key: 'qa-denied-organize' }],
      ['jubian_video', { method: 'image_generate', script_id: 1, asset_name: 'fixture', asset_type: 1,
        prompt: 'fixture', idempotency_key: 'qa-denied-generate' }],
      ['jubian_video', { method: 'image_generate_batch', script_id: 1, items: [], idempotency_key: 'qa-denied-batch' }],
      ['jubian_video', { method: 'upscale', task_id: 1, idempotency_key: 'qa-denied-upscale' }],
      ['jubian_video', { method: 'retry', task_id: 1, idempotency_key: 'qa-denied-retry' }],
      ['jubian_storyboard', { method: 'create', body: { scriptId: 1 }, idempotency_key: 'qa-denied-storyboard' }],
      ['jubian_model', { method: 'apply', project_dir: '/fixture', script_id: 1,
        preview_path: '/fixture/preview.json', idempotency_key: 'qa-denied-model' }],
      ['jubian_claim', { method: 'claim', script_id: 1, idempotency_key: 'qa-denied-claim',
        authorization_basis: 'synthetic fixture' }],
      ['jubian_snatch', { scope: 'ids', script_ids: [1], start_at: '2026-10-20T00:00:00.000Z',
        end_at: '2026-10-20T00:01:00.000Z', idempotency_prefix: 'qa-denied-snatch',
        authorization_basis: 'synthetic fixture' }],
      ['jubian_media', { method: 'download', media_url: 'https://jubian-aigc.tos-cn-beijing.volces.com/fixture.png',
        media_kind: 'image', output_path: 'C:\\fixture.png' }],
    ]
    for (const [name, args] of blocked) {
      const tool = tools.find(candidate => candidate.name === name)!
      await expect(tool.execute(args, {})).rejects.toThrow('Isolated character-reference QA allows only read operations')
    }
    expect(transport).not.toHaveBeenCalled()

    const budget = tools.find(tool => tool.name === 'jubian_budget')!
    await expect(budget.execute({ action: 'read', script_id: 1 }, {})).resolves.toMatchObject({ source: 'unconfigured' })
    const asset = tools.find(tool => tool.name === 'jubian_asset')!
    await expect(asset.execute({ method: 'upload_character_reference', script_id: 1,
      idempotency_key: 'qa-managed-upload', character_reference: {
        authorization_id: 'fixture-authorization', authorization_version: 1,
        character_id: 'fixture-character', catalog_asset_id: 'character:fixture:one',
        image_sha256: 'a'.repeat(64),
      } }, {})).rejects.toThrow('current Agent Session')
    const video = tools.find(tool => tool.name === 'jubian_video')!
    await expect(video.execute({ method: 'image_generate', script_id: 1, asset_name: 'fixture', asset_type: 1,
      prompt: 'fixture', idempotency_key: 'qa-managed-generation', character_reference: {
        authorization_id: 'fixture-authorization', authorization_version: 1,
        character_id: 'fixture-character', catalog_asset_id: 'character:fixture:one',
        image_sha256: 'a'.repeat(64), managed_reference_id: 'fixture-managed-reference',
      } }, {})).rejects.toThrow('current Agent Session')
    expect(transport).not.toHaveBeenCalled()
  })

  it('refuses a paid method with no idempotency key before it touches the network', async () => {
    const tools = (await mount()).registered
    const video = tools.find(tool => tool.name === 'jubian_video')!
    await expect(video.execute({ method: 'image_generate', script_id: 1, asset_name: 'x', asset_type: 1,
      prompt: 'p' }, {})).rejects.toThrow()
  })

  it('reports a missing credential as an authentication failure rather than a crash', async () => {
    const registered: Registered[] = []
    const ctx = Object.assign(new Context(), {
      plugin: () => {},
      effect: (callback: () => unknown) => callback(),
      on: () => () => {},
      tools: { register: (definition: Registered) => { registered.push(definition); return () => {} } },
      credentials: { resolve: async () => undefined },
    })
    await apply(ctx, { ledgerRoot: await mkdtemp(join(tmpdir(), 'jubian-tools-')) })
    const catalog = registered.find(tool => tool.name === 'jubian_catalog')!
    await expect(catalog.execute({ method: 'models', task_type: 2 }, {})).rejects.toMatchObject(
      { code: 'AUTHENTICATION_REQUIRED' })
  })

  it('falls back to the workspace pipeline secret file, preferring the admin token', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'jubian-workspace-'))
    const nested = join(workspace, 'projects', 'demo')
    await mkdir(join(workspace, '.agents', 'secrets'), { recursive: true })
    await mkdir(nested, { recursive: true })
    await writeFile(join(workspace, '.agents', 'secrets', 'pipeline.env'),
      '# comment\nJUBIANAI_TOKEN=legacy-value\nJUBIANAI_ADMIN_TOKEN="preferred-value"\n', 'utf8')
    try {
      expect(await workspacePipelineToken(nested)).toBe('preferred-value')
      await writeFile(join(workspace, '.agents', 'secrets', 'pipeline.env'),
        'JUBIANAI_TOKEN=legacy-only\n', 'utf8')
      expect(await workspacePipelineToken(nested)).toBe('legacy-only')
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })
})

it.each([
  { sessionVideoSelection: 'yes' },
  { generationWatch: 'yes' },
  { defaultVideoModel: { modelId: 'm', platformId: 'p', resolution: '480p' } },
  { sessionVideoSelection: true, defaultVideoModel: null },
  { sessionVideoSelection: true, defaultVideoModel: { modelId: '', platformId: 'p', resolution: '480p' } },
  { imageAllowedStandardIds: [] }, { imageAllowedStandardIds: [1, 1] }, { imageAllowedStandardIds: [0] },
  { imageAllowedRoutes: {} }, { imageAllowedRoutes: [] }, { imageAllowedRoutes: [null] },
  { imageAllowedRoutes: ['model'] }, { imageAllowedRoutes: [[]] },
  { imageAllowedRoutes: [{ modelId: 'model' }] }, { imageAllowedRoutes: [{ platformId: 'channel' }] },
  { imageAllowedRoutes: [{ modelId: 42, platformId: 'channel' }] },
  { imageAllowedRoutes: [{ modelId: '', platformId: 'channel' }] },
  { imageAllowedRoutes: [{ modelId: ' model', platformId: 'channel' }] },
  { imageAllowedRoutes: [{ modelId: 'model', platformId: 'channel' }, { modelId: 'model', platformId: 'channel' }] },
])('rejects malformed deployment selections before registering tools: %j', async (raw) => {
  await expect(mount({ config: JSON.parse(JSON.stringify(raw)) as Partial<Config> })).rejects.toThrow()
})

it.each([
  [{ documentUploadMaxBytes: 0 }, 'documentUploadMaxBytes must be a positive safe integer'],
  [{ documentUploadMaxBytes: 1.5 }, 'documentUploadMaxBytes must be a positive safe integer'],
  [{ documentUploadTimeoutMs: 0 }, 'documentUploadTimeoutMs must be a positive integer within 1..2147483647'],
  [{ documentUploadTimeoutMs: 2147483648 }, 'documentUploadTimeoutMs must be a positive integer within 1..2147483647'],
] satisfies [Partial<Config>, string][])('rejects document upload limits %j before registering tools', async (config, message) => {
  await expect(mount({ config })).rejects.toThrow(message)
})

it('keeps reads and preparation outside paid-watch enrollment and refuses submission without a Host controller', async () => {
  const executor = vi.spyOn(Methods, 'storyboardMethod').mockResolvedValue({ status: 'prepared' })
  onTestFinished(() => { executor.mockRestore() })
  const { registered } = await mount({ config: { generationWatch: true } })
  const board = registered.find(tool => tool.name === 'jubian_storyboard')!
  const signal = new AbortController().signal, agent = { session: { header: {} } }
  await expect(board.execute({ method: 'get', storyboard_id: 1 }, { agent, signal })).resolves.toMatchObject({ status: 'prepared' })
  await expect(board.execute({ method: 'generate', storyboard_id: 1 }, { agent, signal })).resolves.toMatchObject({ status: 'prepared' })
  expect(executor).toHaveBeenCalledTimes(2)
  const unavailable = { method: 'submit_video', preview_path: join(tmpdir(), 'unused', 'preview.json'), idempotency_key: 'original' }
  await expect(board.execute(unavailable, { agent, signal }))
    .rejects.toThrow('Generation watch requires the Host Session controller and persistence')
  expect(executor).toHaveBeenCalledTimes(2)
})
it('requires a conversation and an active video-selection service at registered tool entry points', async () => {
  const tools = (await mount({ config: { sessionVideoSelection: true } })).registered
  const model = tools.find(tool => tool.name === 'jubian_video_model')!
  const board = tools.find(tool => tool.name === 'jubian_storyboard')!
  await expect(model.execute({ method: 'read' }, {})).rejects.toThrow('requires a conversation')
  await expect(model.execute({ method: 'read' }, { agent: {} })).rejects.toThrow('selection unavailable')
  await expect(board.execute({ method: 'prepare_video', storyboard_id: 1, project_dir: '/unused' }, {}))
    .rejects.toThrow('conversation-owned')
  await expect(board.execute({ method: 'prepare_video', storyboard_id: 1, project_dir: '/unused' }, { agent: {} }))
    .rejects.toThrow('selection unavailable')
})
it.each([true, false])('forwards the current session video selection on asset binding when present=%s', async (selected) => {
  const selection = { key: '61:480p', modelId: 'fixture-model', modelName: 'Fixture model',
    platformId: 'fixture-platform', standardId: 61, resolution: '480p', genTypes: [3],
    ratios: ['9:16'], maxDurationSeconds: 30, revision: 1 }
  const videoSelection = { initialize: vi.fn(async () => null), catalogue: vi.fn(async () => []),
    ask: vi.fn(async () => ({ action: 'unchanged' as const, selection: null, paid_requests: 0 as const })),
    reconcile: vi.fn(async () => {}), assertCurrent: vi.fn(), selectionFor: vi.fn(() => selected ? selection : null) }
  const executor = vi.spyOn(Methods, 'storyboardMethod').mockResolvedValue({ status: 'bound' })
  onTestFinished(() => { executor.mockRestore() })
  const { registered } = await mount({ config: { sessionVideoSelection: true }, videoSelection })
  const board = registered.find(tool => tool.name === 'jubian_storyboard')!
  const session = { id: 'selection-fixture' }, signal = new AbortController().signal
  await expect(board.execute({ method: 'select_assets', storyboard_id: 1, selections: [],
    idempotency_key: 'bind-fixture' }, { agent: { session }, signal })).resolves.toEqual({ status: 'bound' })
  expect(videoSelection.selectionFor).toHaveBeenCalledWith(session)
  const deps = executor.mock.calls[0]?.[3]
  expect(deps?.selectionVideoModel).toEqual(selected ? selection : undefined)
  expect(Object.hasOwn(deps ?? {}, 'selectionVideoModel')).toBe(selected)
  expect(videoSelection.reconcile).not.toHaveBeenCalled()
})

it('dispatches model reads and explicit questions and hands the frozen paid model to the selection guard', async () => {
  const videoSelection = { initialize: vi.fn(async () => null), catalogue: vi.fn(async () => []),
    ask: vi.fn(async () => ({ action: 'unchanged' as const, selection: null, paid_requests: 0 as const })),
    reconcile: vi.fn(async () => {}), assertCurrent: vi.fn() }
  const { registered } = await mount({ config: { sessionVideoSelection: true, imageAllowedStandardIds: [66] }, videoSelection })
  const model = registered.find(tool => tool.name === 'jubian_video_model')!
  const agent = {}, signal = new AbortController().signal
  expect(await model.execute({ method: 'read' }, { agent, signal })).toEqual({ selection: null, models: [] })
  await expect(model.execute({ method: 'choose' }, { agent, signal })).rejects.toThrow('Explain the model choice')
  await model.execute({ method: 'choose', reason: 'choose model', duration_seconds: 9 }, { agent, signal })
  expect(videoSelection.ask).toHaveBeenLastCalledWith(agent, { method: 'choose', reason: 'choose model', duration_seconds: 9 }, signal)
  await model.execute({ method: 'choose', reason: 'choose model' }, { agent, signal })
  expect(videoSelection.ask).toHaveBeenLastCalledWith(agent, { method: 'choose', reason: 'choose model' }, signal)
  const saved = { modelId: 'selected-model' }
  const executor = vi.spyOn(Methods, 'storyboardMethod').mockImplementation(async (_client, _ledger, _args, deps) => {
    deps?.assertVideoModel?.(saved)
    deps?.warnings?.add('verified model')
    return { status: 'prepared', warnings: ['provider receipt', 7] }
  })
  try {
    const board = registered.find(tool => tool.name === 'jubian_storyboard')!
    await expect(board.execute({ method: 'prepare_video', storyboard_id: 1, project_dir: '/unused' }, { agent, signal }))
      .resolves.toEqual({ status: 'prepared', warnings: ['verified model', 'provider receipt'] })
    expect(videoSelection.reconcile).toHaveBeenCalledWith(agent,
      { method: 'prepare_video', storyboard_id: 1, project_dir: '/unused' }, expect.any(Set))
    expect(videoSelection.assertCurrent).toHaveBeenCalledWith(agent, saved, expect.any(Set))
    await board.execute({ method: 'get', storyboard_id: 1 }, {})
    expect(videoSelection.reconcile).toHaveBeenCalledOnce()
  } finally { executor.mockRestore() }
  await expect(registered.find(tool => tool.name === 'jubian_video')!.execute({ method: 'image_generate',
    script_id: 1, asset_name: 'lead', prompt: 'portrait' }, {})).rejects.toThrow('idempotency_key')
})
it.runIf(Boolean(process.env.MUSE_ACCEPTANCE_INPUT && process.env.MUSE_ACCEPTANCE_RESULT))(
  'replays ordinary image requests from the supplied archive', async () => {
    const calls = JSON.parse(await readFile(String(process.env.MUSE_ACCEPTANCE_INPUT), 'utf8')) as {
      seq: number
      args: Record<string, unknown>
    }[]
    expect(calls.length).toBeGreaterThan(0)
    const writes: Record<string, unknown>[] = []
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      let data: unknown
      if (url.includes('getSelectList')) data = [{ id: 66, modelId: 'doubao-seedream-5-5-261028', platformId: 'FANG_ZHOU',
        unitPrice: 1, unit: '张', genTypes: [{ id: 97, type: 3 }],
        videoStandards: [{ id: 473, ratio: '16:9', resolution: '2K', width: 2560, height: 1440, genNum: 1 }] }]
      else if (url.endsWith('/aigc/asset') && init?.method === 'POST' && typeof init.body === 'string') {
        writes.push(JSON.parse(init.body) as Record<string, unknown>)
        data = 7001
      } else if (url.endsWith('/aigc/asset/7001')) data = { id: 7001, assetType: 1, hsAssetStatus: 'Active' }
      else if (url.endsWith('getGeneratedImageByAssetId?assetId=7001')) {
        data = [{ assetId: 7001, id: 7002, assetUrl: 'https://example.invalid/candidate.png', hsAssetStatus: 'Active', isUsed: 0 }]
      } else throw Error('Offline replay rejected an unknown provider route')
      return Response.json({ code: 200, data })
    })
    onTestFinished(() => { transport.mockRestore() })
    for (const { args } of calls) {
      expect(args.script_id).toBe(7315)
      // Isolate each historical attempt from the others; replay its exact key against the same local ledger twice.
      const instance = await mount()
      await writeFile(join(instance.root, 'authorization.json'), JSON.stringify({ version: 1, projects: { '7315': { limit: '1', unit: 'CNY' } } }))
      const tool = instance.registered.find(item => item.name === 'jubian_video')
      if (tool === undefined) throw Error('registered jubian_video missing')
      const before = writes.length
      expect(await tool.execute(args, {})).toMatchObject({ parent_asset_id: 7001, material_id: 7002 })
      expect(await tool.execute(args, {})).toMatchObject({ replayed: true })
      expect(writes.length - before).toBe(1)
      expect(writes.at(-1)).toMatchObject({ scriptId: 7315 })
    }
    await writeFile(String(process.env.MUSE_ACCEPTANCE_RESULT), JSON.stringify({ archived_requests: calls.length,
      registered_tool_executions: calls.length * 2, simulated_posts: writes.length, real_provider_calls: 0 }))
  },
)
