import { appendFile, mkdtemp, readFile, readdir, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import type { JubianRequest, JubianResponse } from '@deepseek-ai/dsh-jubian'
import { stableSha256 } from '@deepseek-ai/dsh-jubian-api'
import { storyboardMethod } from '../src/methods.ts'
import * as Native from '../src/native.ts'
import { storyboardEditMethod } from '../src/storyboard-edit.ts'

const modelId = 'doubao-seedance-2-0-260128'
const config = { platformId: 'YU_DIAN', modelId, standardId: 11, genType: 3,
  modelGenerationTypeId: 7, videoStandardId: 91, duration: 8, ratio: '9:16', resolution: '720p',
  genNum: 1, prompt: '@[阿舟](lead)走进房间', seed: 123 }
const catalogue = [{ id: 11, modelId, platformId: 'YU_DIAN', genTypes: [{ id: 7, type: 3 }],
  videoStandards: [{ id: 91, ratio: '9:16', resolution: '720p', genNum: 1 },
    { id: 92, ratio: '9:16', resolution: '1080p', genNum: 1 }] }]
let root: string
let ledger: JubianLedger
let boards: Record<string, unknown>[]
let materials: Record<string, unknown>[]
let materialsPayload: unknown
let calls: { method: string; path: string; body?: Record<string, unknown> }[]
let onPut: ((body: Record<string, unknown>) => Promise<void> | void) | undefined
let client: JubianClient
let episodes: ((page: number) => unknown) | undefined
let beforeRequest: ((path: string, method: string) => Promise<void>) | undefined
let boardResponse: unknown
let ambiguousAcknowledgement: boolean
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'jubian-edit-'))
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708 }))
  ledger = new JubianLedger({ root: join(root, 'ledger') })
  boards = [1, 2, 3].map(id => ({ id, scriptId: 2708, episodeId: 11, isGenerate: 1,
    storyboardName: `board ${id}`, sortOrder: id, modelConfig: JSON.stringify(config),
    storyboardMaterialList: [{ id: 42, assetId: 'official-a', materialAssetId: 77,
      materialKey: 'lead', fileName: '阿舟', sortOrder: 1 }], other: 'keep' }))
  materials = [{ id: 42, assetId: 77, scriptId: 2708, assetName: '阿舟', hsAssetId: 'official-a',
    assetType: 1, assetUrl: 'https://example.test/a.jpg', hsAssetStatus: 'Active', isUsed: 1 }]
  calls = []; onPut = undefined; materialsPayload = undefined
  episodes = undefined; beforeRequest = undefined; boardResponse = undefined
  ambiguousAcknowledgement = false
  client = new JubianClient({ credential: async () => 'token', fetch: async (url, init) => {
    const path = (url instanceof Request ? url.url : url.toString()).replace('https://web.jubianai.net/prod-api', '')
    const method = String(init?.method)
    await beforeRequest?.(path, method)
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined
    calls.push({ method, path, ...(body ? { body } : {}) })
    const answer = (data: unknown) => new Response(JSON.stringify({ code: 200, data }))
    if (path.startsWith('/model/charge/')) return answer(catalogue)
    if (path.startsWith('/aigc/material/list?')) {
      return answer(materialsPayload ?? { total: materials.length, rows: materials })
    }
    if (path.startsWith('/aigc/episode/list?')) return answer(episodes === undefined ? { rows: [
      { id: 11, scriptId: 2708, episodeCount: 1 }, { id: 12, scriptId: 2708, episodeCount: 2 },
    ], total: 2 } : episodes(Number(new URL(path, 'https://test.invalid').searchParams.get('pageNum'))))
    if (method === 'GET' && path.startsWith('/aigc/storyboard/')) {
      return answer(boardResponse ?? boards.find(board => board.id === Number(path.split('/').pop())))
    }
    if (method === 'PUT' && path === '/aigc/storyboard' && body) {
      await onPut?.(body)
      boards = boards.map(board => board.id === body.id ? { ...body, isGenerate: 1 } : board)
      if (ambiguousAcknowledgement) return new Response('[]')
      return answer(null)
    }
    throw new Error(`unexpected ${method} ${path}`)
  } })
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })
const preview = (changes: Record<string, unknown>, extra = {}) => storyboardMethod(client, ledger, {
  method: 'edit_preview', project_dir: root, script_id: 2708, storyboard_id: 1, changes, ...extra,
})
const apply = (plan: Record<string, unknown>, extra = {}) => storyboardMethod(client, ledger, {
  method: 'edit_apply', project_dir: root, script_id: 2708, preview_path: String(plan.preview_path),
  idempotency_key: String(plan.fingerprint), ...extra,
})
const writes = () => calls.filter(call => call.method !== 'GET')

it('reports prompt findings for an unnamed legacy card without inventing a card name', async () => {
  delete boards[0]!.storyboardName
  const plan = await storyboardEditMethod(client, ledger, {
    method: 'edit_preview', project_dir: root, script_id: 2708, storyboard_id: 1,
    changes: { prompt: '蓝光照着房门' },
  }, { maxItems: 3, concurrency: 1 }, { terms: ['蓝光'], contextChars: 2, maxMatches: 10 })
  expect(plan).toMatchObject({ targets: [{ after: { name: null } }],
    prompt_risk_review: { total_matches: 1, matches: [{ storyboard_id: 1, card_name: null, term: '蓝光', offset: 0, context: '蓝光照着' }] },
  })
  expect(writes()).toEqual([])
})

it('edits a saved decimal duration and accepts equivalent provider readback without resending', async () => {
  boards[0]!.modelConfig = JSON.stringify({ ...config, duration: '10' })
  onPut = (body) => {
    const saved = JSON.parse(String(body.modelConfig)) as Record<string, unknown>
    body.modelConfig = JSON.stringify({ ...saved, duration: String(saved.duration) })
  }
  const plan = await preview({ resolution: '1080p' })
  expect(plan).toMatchObject({ targets: [{ after: { duration: 10 } }] })
  expect(await apply(plan)).toMatchObject({ status: 'applied', paid_requests: 0 })
  expect(await apply(plan)).toMatchObject({ replayed: true })
  expect(writes()).toHaveLength(1)
})

/** Rewrite the actual frozen preview to exercise validation of persisted JSON. */
async function rewrite(
  plan: Record<string, unknown>, transform: (value: Record<string, unknown>) => Record<string, unknown>,
): Promise<void> {
  const path = String(plan.preview_path)
  const stored = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
  await writeFile(path, JSON.stringify(transform(stored)))
}

it.each([
  { sort_order: 'first' }, { sort_order: 0.5 }, { sort_order: -1 }, { duration: 'long' },
  { genNum: 0 }, { name: 3 }, { name: ' ' }, {},
])('refuses unsupported field values before provider reads: %j', async (changes) => {
  await expect(preview(changes)).rejects.toThrow()
  expect(calls).toEqual([])
})

it('edits ordering without requesting an episode or model catalogue and refuses unsupported methods', async () => {
  const plan = await preview({ sort_order: 0 })
  const result = await apply(plan)
  expect(result).toMatchObject({ status: 'applied' })

  expect(writes()[0]?.body?.sortOrder).toBe(0)
  expect(calls.some(call => call.path.includes('/episode/') || call.path.includes('/model/'))).toBe(false)
  await expect(storyboardEditMethod(client, ledger, { method: 'get' }, { maxItems: 3, concurrency: 1 })).rejects.toThrow('Unknown')
})

it('saves the first model configuration on a null card as a JSON string without generating', async () => {
  boards[0] = { id: 1, scriptId: 2708, modelConfig: null, storyboardMaterialList: [] }
  const changes = { prompt: config.prompt, modelId, platformId: 'YU_DIAN', genType: 3,
    ratio: '9:16', resolution: '720p', duration: 8, genNum: 1 }
  const result = await apply(await preview(changes))
  expect(writes()).toMatchObject([{ method: 'PUT', body: { isGenerate: 0 } }])
  const saved = writes()[0]?.body?.modelConfig
  expect(typeof saved).toBe('string')
  expect(JSON.parse(String(saved))).toMatchObject(changes)
  expect(result).toMatchObject({ status: 'needs_reselect', paid_requests: 0, items: [{ verified_readback: true }] })
})

it.each([null, '', undefined, { prompt: '' }].map(value => ({ value })))('edits legacy cards with empty configuration: %j', async ({ value }) => {
  boards[0] = { id: 1, scriptId: 2708, modelConfig: value, storyboardMaterialList: [] }
  const plan = await preview({ name: 'legacy edited' })
  expect(plan).toMatchObject({ targets: [{ before: { episode_id: null, name: null } }] })
  const result = await apply(plan)
  expect(result).toMatchObject({ status: 'applied' })
  expect(writes()[0]?.body?.modelConfig).toEqual(value || '{}')
  if (value === undefined) expect(result).toMatchInlineSnapshot(`
    {
      "items": [
        {
          "status": "applied",
          "storyboard_id": 1,
          "verified_readback": true,
        },
      ],
      "next": "卡片原地保存，不生成。只要求修改、要求先检查或叫停时，回读后报告并停下。整集或整剧制作按原范围继续核对，提交前另核本次付费授权和总费用。needs_reselect 表示保留的素材与新提示词标记不匹配，先 select_assets 再 prepare_video。unknown 先 get 对账，保留原 key。1 张卡的提示词没有图片主体标记；prepare_video/select_assets 会拒绝，保存本身不受影响。仅提示，不阻断本次保存。",
      "paid_requests": 0,
      "replayed": false,
      "status": "applied",
      "subject_marker_review": {
        "cards": [
          {
            "audio_markers": 0,
            "image_markers": 0,
            "omitted_unreadable_references": 0,
            "status": "image_marker_missing",
            "storyboard_id": 1,
            "unreadable_references": [],
          },
        ],
        "next": "1 张卡的提示词没有图片主体标记；prepare_video/select_assets 会拒绝，保存本身不受影响。仅提示，不阻断本次保存。",
        "status": "needs_attention",
      },
    }
  `)
})

it.each([null, '', undefined, JSON.stringify([])].map(value => ({ value })))('edits cards with an empty materials source: %j', async ({ value }) => {
  boards[0]!.storyboardMaterialList = value
  const plan = await preview({ prompt: 'plain prompt' })
  expect(await apply(plan)).toMatchObject({ status: 'applied' })
})

it.each([
  { modelConfig: '{bad' }, { modelConfig: '[]' }, { modelConfig: [] },
  { storyboardMaterialList: '{bad' }, { storyboardMaterialList: '{}' }, { storyboardMaterialList: false },
  { storyboardMaterialList: [false] },
])('refuses unreadable live card fields without a write: %j', async (change) => {
  boards[0] = { ...boards[0], ...change }
  await expect(preview({ name: 'edited' })).rejects.toThrow()
  expect(writes()).toEqual([])
})

it('deduplicates repeated prompt markers and retains an unkeyed material as a reselection requirement', async () => {
  boards[0]!.storyboardMaterialList = [{ assetId: 7 }]
  const plan = await preview({ prompt: '@[阿舟](lead) @[阿舟](lead)' })
  expect(plan).toMatchObject({ targets: [{ selected_keys: [null], prompt_keys: ['lead'], selection_status: 'needs_reselect' }] })
  expect(await apply(plan)).toMatchObject({ status: 'needs_reselect' })
})

it.each([false, [], { id: 99, scriptId: 2708 }, { id: 1, scriptId: 999 }])('refuses unreadable or foreign card identity: %j', async (value) => {
  boardResponse = value
  await expect(preview({ name: 'edited' })).rejects.toThrow()
  expect(writes()).toEqual([])
})

it.each([
  {}, { rows: false }, { rows: [], total: '0' }, { rows: [], total: -1 }, { rows: [], total: 0.5 },
  { rows: [{ id: 11 }, { id: 11 }], total: 2 }, { rows: [{ id: 11, scriptId: 999 }], total: 1 },
  { rows: [{ id: 11 }], total: 0 }, { rows: [{ id: 11 }], total: 2 },
])('refuses incomplete or foreign episode pages before saving: %j', async (value) => {
  episodes = () => value
  await expect(preview({ episode_id: 11 })).rejects.toThrow()
  expect(writes()).toEqual([])
})

it('accepts a complete uncounted episode array and refuses a requested episode absent from it', async () => {
  episodes = () => [{ id: 11 }]
  expect(await preview({ episode_id: 11 })).toMatchObject({ status: 'ready' })
  await expect(preview({ episode_id: 12 })).rejects.toThrow('absent')
  expect(writes()).toEqual([])
})

it('checks total consistency across pages and stops at the fixed forty-page limit', async () => {
  const pageRows = (page: number) => Array.from({ length: 100 }, (_item, offset) => ({ id: (page - 1) * 100 + offset + 1 }))
  episodes = page => ({ list: pageRows(page), total: page === 1 ? 200 : 201 })
  await expect(preview({ episode_id: 11 })).rejects.toThrow('total drift')
  episodes = page => ({ rows: pageRows(page) })
  await expect(preview({ episode_id: 11 })).rejects.toThrow('40 pages')
  episodes = page => pageRows(page)
  await expect(preview({ episode_id: 11 })).rejects.toThrow('40 pages')
  episodes = page => ({ rows: pageRows(page), total: 200 })
  expect(await preview({ episode_id: 199 })).toMatchObject({ status: 'ready' })
})

it('reselects the model platform when a changed model leaves the prior platform unspecified', async () => {
  boards[0]!.modelConfig = JSON.stringify({ ...config, modelId: 'old-model', platformId: 'old-platform' })
  expect(await preview({ modelId })).toMatchObject({ targets: [{ after: { modelId, platformId: 'YU_DIAN' } }] })
})

it('applies a free batch with refreshed model selectors and disables generation on every request', async () => {
  boards[0]!.modelConfig = JSON.stringify({ ...config, modelId: 'old-model', platformId: 'old-platform' })
  const plan = await storyboardMethod(client, ledger, {
    method: 'edit_batch_preview', project_dir: root, script_id: 2708, edits: [
      { storyboard_id: 1, changes: { modelId } },
      { storyboard_id: 2, changes: { prompt: '@[阿舟](lead)停在门口' } },
    ],
  })
  expect(plan).toMatchObject({ targets: [{ after: { modelId, platformId: 'YU_DIAN' } }, { storyboard_id: 2 }] })
  expect(writes()).toEqual([])
  expect(await apply(plan)).toMatchObject({ status: 'applied', paid_requests: 0,
    items: [{ verified_readback: true }, { verified_readback: true }] })
  expect(writes().map(call => call.body)).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 1, isGenerate: 0 }), expect.objectContaining({ id: 2, isGenerate: 0 }),
  ]))
  expect(writes()).toHaveLength(2)
  expect(await apply(plan)).toMatchObject({ replayed: true, paid_requests: 0 })
  expect(writes()).toHaveLength(2)
})

it('checks six mixed-media cards by type without changing the saved asset order', async () => {
  const prompt = '@[甲](lead) @[甲声](voice) @[乙](guest) @[乙声](other)'
  const image = { materialKey: 'lead', materialType: 'image' }
  const guest = { materialKey: 'guest', materialType: 'image' }
  const voice = { materialKey: 'voice', materialType: 'audio' }
  const other = { materialKey: 'other', materialType: 'audio' }
  const selections = [[image, guest, voice, other], [voice, image, other, guest], [guest, image, voice, other],
    [image, guest, other, voice], [image, guest, voice], [image, guest, voice, other, { ...other, materialKey: 'extra' }]]
  boards = selections.map((storyboardMaterialList, index) => ({ ...boards[0], id: index + 1, storyboardMaterialList,
    modelConfig: JSON.stringify({ ...config, prompt }) }))
  const plan = await storyboardMethod(client, ledger, { method: 'edit_batch_preview', project_dir: root, script_id: 2708,
    edits: selections.map((_, index) => ({ storyboard_id: index + 1, changes: { name: 'edited' } })) })
  expect(plan).toMatchObject({ targets: ['unchanged', 'unchanged', 'needs_reselect', 'needs_reselect',
    'needs_reselect', 'needs_reselect'].map(selection_status => ({ selection_status })) })
  expect(writes()).toHaveLength(0)
})

it.each(['edit_preview', 'edit_batch_preview'])('rejects mixed scopes before reading cards: %s', async (method) => {
  await expect(storyboardMethod(client, ledger, { method, project_dir: root, script_id: 2708, storyboard_id: 1,
    changes: { name: 'first' }, edits: [{ storyboard_id: 2, changes: { name: 'second' } }] }))
    .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(calls).toHaveLength(0)
})

it('rejects a generation flag in a batch edit before reading or writing any card', async () => {
  await expect(storyboardMethod(client, ledger, {
    method: 'edit_batch_preview', project_dir: root, script_id: 2708,
    edits: [{ storyboard_id: 1, changes: { prompt: 'Updated' } }, { storyboard_id: 2, changes: { isGenerate: 1 } }],
  })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(calls).toEqual([])
})

it.each([
  { version: 3 }, { version: 1 }, { operation: 'delete' }, { targets: {} }, { edits: {} }, { edits: [] },
  { edits: [{ storyboard_id: 1, changes: { name: 'edited' }, extra: true }] },
  { edits: [{ storyboard_id: 1, changes: { name: 'edited' } }, { storyboard_id: 1, changes: { name: 'edited' } }] },
])('refuses tampered preview metadata before a write: %j', async (change) => {
  const plan = await preview({ name: 'edited' })
  await rewrite(plan, stored => ({ ...stored, ...change }))
  await expect(apply(plan)).rejects.toThrow()
  expect(writes()).toEqual([])
})

it.each([
  { before_hash: 9 }, { before_hash: 'invalid' }, { expected_hash: 9 }, { expected_hash: 'invalid' },
  { request_hash: 9 }, { request_hash: 'invalid' }, { prompt_keys: false }, { selected_keys: false },
  { selection_status: 'auto' }, { prompt_keys: [3] }, { before: false }, { after: [] },
])('refuses corrupted inspected edit targets: %j', async (change) => {
  const plan = await preview({ name: 'edited' })
  await rewrite(plan, (stored) => {
    const targets = stored.targets as Record<string, unknown>[]
    return { ...stored, targets: [{ ...targets[0], ...change }] }
  })
  await expect(apply(plan)).rejects.toThrow()
  expect(writes()).toEqual([])
})

it('refuses oversized persisted edit sets under the resolved deployment bound', async () => {
  const plan = await preview({ name: 'edited' })
  await rewrite(plan, stored => ({ ...stored, edits: [1, 2].map(storyboard_id => ({ storyboard_id, changes: { name: 'edited' } })) }))
  await expect(storyboardEditMethod(client, ledger, { method: 'edit_apply', script_id: 2708, project_dir: root,
    preview_path: String(plan.preview_path), idempotency_key: String(plan.fingerprint),
  }, { maxItems: 1, concurrency: 1 })).rejects.toThrow('1..1')
})

it.each(['target-id', 'extra-field', 'fingerprint'] as const)('refuses a %s mismatch in an otherwise readable prepared plan', async (change) => {
  const plan = await preview({ name: 'edited' })
  await rewrite(plan, (stored) => {
    if (change === 'fingerprint') return { ...stored, fingerprint: 'bad' }
    const { fingerprint: _fingerprint, ...unsigned } = stored
    if (change === 'extra-field') return { ...stored, unknown: 'field' }
    const targets = unsigned.targets as Record<string, unknown>[]
    const modified = { ...unsigned, targets: [{ ...targets[0], storyboard_id: 2 }] }
    return { ...modified, fingerprint: stableSha256(modified) }
  })
  await expect(apply(plan)).rejects.toThrow('fingerprint')
  expect(writes()).toEqual([])
})

/** A replacement transport provider that rejects only the requested readback phase. */
class ReadbackFailureClient extends JubianClient {
  private enabled: boolean
  constructor(private readonly delegate: JubianClient, afterPut: boolean) {
    super({ credential: async () => 'unused-delegate-token' })
    this.enabled = !afterPut
  }
  override async request(request: JubianRequest): Promise<JubianResponse> {
    if (this.enabled && request.method === 'GET' && request.path === '/aigc/storyboard/1') throw new Error('replacement dependency stopped')
    const response = await this.delegate.request(request)
    if (request.method === 'PUT') this.enabled = true
    return response
  }
}

it.each(['method', 'project', 'hash'] as const)('refuses a foreign %s plan claim', async (field) => {
  const plan = await preview({ name: 'edited' })
  const key = String(plan.fingerprint)
  await ledger.begin({ idempotencyKey: key, method: field === 'method' ? 'storyboard_remove' : 'storyboard_save',
    scriptId: field === 'project' ? 999 : 2708, requestSha256: field === 'hash' ? 'sha256:foreign' : `sha256:${key}` })
  await expect(apply(plan)).rejects.toThrow('different write')
  expect(writes()).toEqual([])
})

it.each(['project', 'key'] as const)('refuses a readable plan with a different invocation %s', async (field) => {
  const plan = await preview({ name: 'edited' })
  const original = JSON.parse(await readFile(String(plan.preview_path), 'utf8')) as Record<string, unknown>
  const { fingerprint: _fingerprint, ...unsigned } = original
  const changed = { ...unsigned, script_id: 999 }
  const fingerprint = stableSha256(changed)
  const path = field === 'project' ? join(root, 'video_tasks', `${fingerprint}.storyboard-edit.prepared.json`) : String(plan.preview_path)
  await writeFile(path, JSON.stringify({ ...changed, fingerprint }))
  await expect(apply(plan, { preview_path: path, ...(field === 'project' ? { idempotency_key: fingerprint } : {}) }))
    .rejects.toThrow('project/path/key')
  expect(writes()).toEqual([])
})

it.each(['unchanged', 'needs_reselect'] as const)('replays a verified %s save without another write', async (selection) => {
  const plan = await preview(selection === 'unchanged' ? { name: 'edited' } : { prompt: '@[青衣](other)入场' })
  await apply(plan)
  expect(await apply(plan)).toMatchObject({ status: 'replayed', items: [{
    status: selection === 'unchanged' ? 'applied' : 'needs_reselect', verified_readback: true,
  }] })
  expect(writes()).toHaveLength(1)
})

it.each(['transport', 'replacement-dependency'] as const)('retains the original edit key when %s prevents replay readback', async (fault) => {
  const plan = await preview({ name: 'edited' })
  await apply(plan)
  if (fault === 'transport') beforeRequest = async () => { throw new Error('offline') }
  else client = new ReadbackFailureClient(client, false)
  expect(await apply(plan)).toMatchObject({ status: 'replayed', items: [{
    status: 'unknown', verified_readback: false, error: fault === 'transport' ? 'NETWORK_ERROR' : 'READBACK_FAILED',
  }] })
  expect(writes()).toHaveLength(1)
})

it('reconciles a second ledger instance claiming the plan while live preflight is pending', async () => {
  const plan = await preview({ name: 'edited' })
  const other = new JubianLedger({ root: join(root, 'ledger') })
  beforeRequest = async (path) => {
    if (path !== '/aigc/storyboard/1') return
    const key = String(plan.fingerprint)
    await other.begin({ idempotencyKey: key, method: 'storyboard_save', scriptId: 2708, requestSha256: `sha256:${key}` })
  }
  expect(await apply(plan)).toMatchObject({ status: 'replayed', items: [{ status: 'not_attempted', verified_readback: false }] })
  expect(writes()).toEqual([])
})

it('retains the target identity if another writer already recorded its intent', async () => {
  const plan = await preview({ name: 'edited' })
  let reads = 0
  beforeRequest = async (path) => {
    if (path !== '/aigc/storyboard/1' || ++reads !== 2) return
    const target = (plan.targets as Record<string, unknown>[])[0]!
    await ledger.begin({ idempotencyKey: `${String(plan.fingerprint)}:1`, method: 'storyboard_save', scriptId: 2708,
      requestSha256: String(target.request_hash) })
  }
  expect(await apply(plan)).toMatchObject({ status: 'partial', items: [{ status: 'unknown', verified_readback: false }] })
  expect(writes()).toEqual([])
})

it('treats a bare response without a provider success code as an unknown save', async () => {
  const plan = await preview({ name: 'edited' })
  ambiguousAcknowledgement = true
  expect(await apply(plan)).toMatchObject({ status: 'partial', items: [{ status: 'unknown', verified_readback: false }] })
  ambiguousAcknowledgement = false
  expect(await apply(plan)).toMatchObject({ status: 'replayed', items: [{ status: 'applied', verified_readback: true }] })
  expect(writes()).toHaveLength(1)
})

it.each(['content', 'member-order', 'ledger-io'] as const)('stops before PUT when %s changes after plan preflight', async (change) => {
  const plan = await preview({ name: 'edited' })
  let reads = 0
  beforeRequest = async (path) => {
    if (path !== '/aigc/storyboard/1' || ++reads !== 2) return
    if (change === 'content') boards[0]!.storyboardName = 'new content'
    else if (change === 'member-order') boards[0] = Object.fromEntries(Object.entries(boards[0]!).reverse())
    else {
      const files = await readdir(join(root, 'ledger'))
      await appendFile(join(root, 'ledger', files.find(file => file.endsWith('.ndjson'))!), 'invalid ledger JSON\n')
    }
  }
  expect(await apply(plan)).toMatchObject({ status: 'partial', items: [{ status: 'stale', verified_readback: false,
    ...(change === 'content' ? {} : { error: change === 'member-order' ? 'CONTRACT_CHANGED' : 'REQUEST_OR_READBACK_FAILED' }),
  }] })
  expect(writes()).toEqual([])
})

it('keeps an accepted write unknown when its replacement provider fails during readback', async () => {
  const plan = await preview({ name: 'edited' })
  const original = client
  client = new ReadbackFailureClient(client, true)
  expect(await apply(plan)).toMatchObject({ status: 'partial', items: [{ status: 'unknown', error: 'REQUEST_OR_READBACK_FAILED' }] })
  client = original
  expect(await apply(plan)).toMatchObject({ status: 'replayed', items: [{ status: 'applied', verified_readback: true }] })
  expect(writes()).toHaveLength(1)
})

describe('storyboard editing in place', () => {
  it('rejects an outside preview path before reading or parsing it', async () => {
    const plan = await preview({ name: 'edited' })
    const outside = join(root, 'outside-preview.json')
    await writeFile(outside, 'private-data-is-not-an-edit-preview')
    await expect(apply(plan, { preview_path: outside })).rejects.toThrow(/path\/key mismatch/)
    expect(writes()).toEqual([])
  })

  it('refuses an edit preview reached through a directory junction', async () => {
    const plan = await preview({ name: 'edited' })
    const directory = join(root, 'video_tasks')
    const archive = join(root, 'preview-archive')
    await rename(directory, archive)
    await symlink(archive, directory, 'junction')
    try {
      await expect(apply(plan)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
      expect(writes()).toEqual([])
    } finally { await unlink(directory) }
  })

  it('previews changed content and saves the existing identity without generating', async () => {
    const original = structuredClone(boards[0])
    const plan = await preview({ prompt: '@[阿舟](lead)停在门口', name: 'EP01-P1', duration: 9 })
    expect(writes()).toEqual([])
    expect(plan.next).toContain('写入前请按系统提示词中的固定自检清单')
    expect(plan.next).not.toContain('角色/场景/道具/音频是否都已@引用')
    expect(plan).toMatchObject({ operation: 'storyboard_edit', targets: [
      { storyboard_id: 1, before: { name: 'board 1', duration: 8 }, after: { name: 'EP01-P1', duration: 9 } },
    ] })
    expect(await apply(plan)).toMatchObject({ status: 'applied', paid_requests: 0,
      items: [{ storyboard_id: 1, status: 'applied', verified_readback: true }] })
    expect(writes()).toHaveLength(1)
    expect(writes()[0]?.body).toEqual({ ...original, storyboardName: 'EP01-P1', isGenerate: 0,
      modelConfig: JSON.stringify({ ...config, prompt: '@[阿舟](lead)停在门口', duration: 9 }) })
    expect(JSON.parse(String(writes()[0]?.body?.modelConfig))).toEqual({ ...config,
      prompt: '@[阿舟](lead)停在门口', duration: 9 })
  })

  it('repairs the explicit episode binding and malformed duration without inferring from episodeCount', async () => {
    boards[0] = { ...boards[0], episodeId: null, episodeCount: 2,
      modelConfig: JSON.stringify({ ...config, duration: 8.7 }) }
    const plan = await preview({ episode_id: 12, duration: 9 })
    expect(await apply(plan)).toMatchObject({ status: 'applied' })
    expect(writes()[0]?.body).toMatchObject({ id: 1, scriptId: 2708, episodeId: 12, episodeCount: 2, isGenerate: 0 })
    expect(JSON.parse(String(writes()[0]?.body?.modelConfig))).toMatchObject({ duration: 9 })
  })

  it('requires reselection when content changes named marker identity', async () => {
    const plan = await preview({ prompt: '@[青衣](other)走进房间' })
    expect(plan).toMatchObject({ targets: [{ selection_status: 'needs_reselect' }] })
    const result = await apply(plan)
    expect(result).toMatchObject({ status: 'needs_reselect', items: [
      { storyboard_id: 1, status: 'needs_reselect', verified_readback: true },
    ] })
    expect(writes()[0]?.body?.storyboardMaterialList).toEqual(boards[0]?.storyboardMaterialList)
  })

  it('requires reselection when a marker keeps its key but names another subject', async () => {
    const plan = await preview({ prompt: '@[青衣](lead)走进房间' })
    expect(plan).toMatchObject({ targets: [{ selection_status: 'needs_reselect', prompt_keys: ['lead'], selected_keys: ['lead'] }] })
    expect(await apply(plan)).toMatchObject({ status: 'needs_reselect', items: [{ verified_readback: true }] })
  })

  it('rejects stale card data before any PUT', async () => {
    const plan = await preview({ name: 'edited' })
    boards[0] = { ...boards[0], other: 'concurrent edit' }
    await expect(apply(plan)).rejects.toThrow(/Stale/)
    expect(writes()).toEqual([])
  })

  it('never sends a claimed edit again after unknown transport result', async () => {
    const plan = await preview({ name: 'edited' })
    onPut = () => { throw new Error('timeout') }
    const failed = await apply(plan)
    expect(failed).toMatchObject({ status: 'partial', items: [{ status: 'unknown', error: 'NETWORK_ERROR' }] })
    expect(JSON.stringify(failed)).toContain('Jubian request failed')
    expect(await apply(plan)).toMatchObject({ replayed: true })
    expect(writes()).toHaveLength(1)
  })

  it('reports a readback mismatch when the provider drops selected materials', async () => {
    const plan = await preview({ name: 'edited' })
    onPut = (body) => { body.storyboardMaterialList = [] }
    expect(await apply(plan)).toMatchObject({ status: 'partial', items: [
      { status: 'readback_mismatch', verified_readback: false },
    ] })
  })

  it('names the requested field a provider did not save, also on replay', async () => {
    const plan = await preview({ name: 'edited' })
    onPut = (body) => { body.storyboardName = 'something else' }
    const mismatch = { status: 'readback_mismatch', verified_readback: false, mismatched_fields: ['name'] }
    expect(await apply(plan)).toMatchObject({ status: 'partial', items: [mismatch] })
    expect(await apply(plan)).toMatchObject({ status: 'replayed', items: [mismatch] })
  })

  it('accepts audit churn while verifying selected material identity and order', async () => {
    const plan = await preview({ name: 'edited' })
    onPut = (body) => {
      body.updateTime = 'today'
      const materials = body.storyboardMaterialList as Record<string, unknown>[]
      body.storyboardMaterialList = materials.map(row => ({ ...row, id: 999, updateTime: 'today' }))
    }
    expect(await apply(plan)).toMatchObject({ status: 'applied', items: [{ verified_readback: true }] })
  })

  it('accepts a rebuilt material relation attributed to the saving operator and still requires reselection', async () => {
    const originalMaterials = (boards[0]!.storyboardMaterialList as Record<string, unknown>[])
      .map(row => ({ ...row, userId: 11 }))
    boards[0]!.storyboardMaterialList = originalMaterials
    boards[0]!.userId = 11
    const plan = await preview({ prompt: `${config.prompt}。声线参考 @[阿舟声线](voice-lead)` })
    expect(plan).toMatchObject({ version: 2, status: 'needs_reselect' })
    onPut = (body) => {
      expect(body.storyboardMaterialList).toEqual(originalMaterials)
      body.storyboardMaterialList = originalMaterials.map(row => ({ ...row, id: 999, userId: 12 }))
    }

    expect(await apply(plan)).toMatchObject({ status: 'needs_reselect', paid_requests: 0,
      items: [{ status: 'needs_reselect', verified_readback: true }] })
    expect(await apply(plan)).toMatchObject({ replayed: true, items: [{ status: 'needs_reselect', verified_readback: true }] })
    expect(writes()).toHaveLength(1)
  })

  it.each(['card owner', 'material identity', 'generation duration'])('still reports %s drift during readback', async (changed) => {
    boards[0]!.userId = 11
    const plan = await preview({ duration: 9 })
    onPut = (body) => {
      if (changed === 'card owner') body.userId = 12
      if (changed === 'material identity') {
        const materials = body.storyboardMaterialList as Record<string, unknown>[]
        body.storyboardMaterialList = materials.map(row => ({ ...row, materialAssetId: 78 }))
      }
      if (changed === 'generation duration') {
        const saved = JSON.parse(String(body.modelConfig)) as Record<string, unknown>
        body.modelConfig = JSON.stringify({ ...saved, duration: 10 })
      }
    }

    expect(await apply(plan)).toMatchObject({ status: 'partial', items: [
      { status: 'readback_mismatch', verified_readback: false },
    ] })
  })

  it('applies and replays a version 1 preview using its original frozen verification hash', async () => {
    const materials: Record<string, unknown>[] = (boards[0]!.storyboardMaterialList as Record<string, unknown>[])
      .map(row => ({ ...row, userId: 11 }))
    boards[0]!.storyboardMaterialList = materials
    const { isGenerate: _generate, ...before } = boards[0]!
    const previousReadback = {
      ...before, storyboardName: 'edited', modelConfig: config,
      storyboardMaterialList: materials.map(({ id: _id, ...row }) => row),
    }
    const plan = await preview({ name: 'edited' })
    const stored = JSON.parse(await readFile(String(plan.preview_path), 'utf8')) as
      { fingerprint: string; targets: Record<string, unknown>[] }
    const { fingerprint: _newFingerprint, targets, ...rest } = stored
    const legacy = { ...rest, version: 1,
      targets: [{ ...targets[0], expected_hash: stableSha256(previousReadback) }] }
    const fingerprint = stableSha256(legacy)
    const preview_path = join(root, 'video_tasks', `${fingerprint}.storyboard-edit.prepared.json`)
    await writeFile(preview_path, JSON.stringify({ ...legacy, fingerprint }))

    expect(await apply({ preview_path, fingerprint })).toMatchObject({ status: 'applied', replayed: false })
    expect(await apply({ preview_path, fingerprint })).toMatchObject({ replayed: true, items: [{ verified_readback: true }] })
    expect(writes()).toHaveLength(1)
  })

  it('validates a whole batch and uses configured bounded PUT concurrency', async ({ task }) => {
    const startedAt = performance.now()
    const plan = await storyboardMethod(client, ledger, { method: 'edit_batch_preview', project_dir: root,
      script_id: 2708, edits: [1, 2, 3].map(storyboard_id => ({ storyboard_id, changes: { name: `edited ${storyboard_id}` } })),
    }, { storyboardBatch: { concurrency: 2, maxItems: 3 } })
    expect(plan.next).toContain('写入前请按系统提示词中的固定自检清单')
    expect(writes()).toEqual([])
    const bothEntered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>()
    let active = 0; let maximum = 0; let entrants = 0
    onPut = async () => {
      const entrant = ++entrants
      active++; maximum = Math.max(maximum, active)
      try {
        if (entrant <= 2) {
          if (entrant === 2) bothEntered.resolve(undefined)
          await release.promise
        }
      } finally { active-- }
    }
    const deadline = Promise.withResolvers<never>()
    const timeout = setTimeout(() => {
      deadline.reject(new Error('Two PUTs did not enter concurrently within the test budget'))
    }, Math.max(1, (task.timeout - (performance.now() - startedAt)) / 2))
    const operation = storyboardMethod(client, ledger, { method: 'edit_apply', project_dir: root, script_id: 2708,
      preview_path: String(plan.preview_path), idempotency_key: String(plan.fingerprint),
    }, { storyboardBatch: { concurrency: 2, maxItems: 3 } })
    try {
      await Promise.race([bothEntered.promise, deadline.promise,
        operation.then(() => { throw new Error('Batch finished before two PUTs entered concurrently') })])
      expect(active).toBe(2)
      expect(writes()).toHaveLength(2)
      release.resolve(undefined)
      expect(await operation).toMatchObject({ status: 'applied' })
      expect(maximum).toBe(2)
      expect(active).toBe(0)
      expect(writes()).toHaveLength(3)
    } finally {
      clearTimeout(timeout)
      release.resolve(undefined)
      await Promise.allSettled([operation])
    }
  })

  it.each([{ id: 2 }, { isGenerate: 1 }, { storyboardMaterialList: [] }, { prompt: '' }, { duration: 8.5 }])(
    'rejects unsupported or malformed edits before network reads: %j', async (changes) => {
      await expect(preview(changes)).rejects.toThrow()
      expect(calls).toEqual([])
    },
  )
})


it('preserves malformed provider duration during a prompt-only repair and verifies its readback', async () => {
  boards[0]!.modelConfig = JSON.stringify({ ...config, duration: 'unreadable-duration' })
  const plan = await preview({ prompt: '@[阿舟](lead)停在门边' })
  expect(await apply(plan)).toMatchObject({ status: 'applied', paid_requests: 0 })
  const saved = JSON.parse(String(boards[0]!.modelConfig)) as Record<string, unknown>
  expect(saved.duration).toBe('unreadable-duration')
  expect(writes()).toHaveLength(1)
})
it('does not swallow an unexpected decoder failure during a prompt-only repair', async () => {
  boards[0]!.modelConfig = JSON.stringify({ ...config, duration: '8' })
  const original = Native.positiveInteger
  const failure = new Error('duration decoder unavailable')
  const decoder = vi.spyOn(Native, 'positiveInteger').mockImplementation((value) => {
    if (value === '8') throw failure
    return original(value)
  })
  try { await expect(preview({ prompt: '@[阿舟](lead)停在门边' })).rejects.toBe(failure); expect(writes()).toEqual([]) }
  finally { decoder.mockRestore() }
})

describe('advisory subject marker review', () => {
  const withSecondImage = (): void => {
    boards[0]!.storyboardMaterialList = [
      ...boards[0]!.storyboardMaterialList as Record<string, unknown>[],
      { id: 43, assetId: 'official-b', materialAssetId: 78, materialKey: 'guest', fileName: '苏晚', sortOrder: 2 },
    ]
    materials.push({ id: 43, assetId: 78, scriptId: 2708, assetName: '苏晚', hsAssetId: 'official-b',
      assetType: 1, assetUrl: 'https://example.test/b.jpg', hsAssetStatus: 'Active', isUsed: 1 })
  }

  it('confirms a prompt whose saved image key resolves to this project', async () => {
    const plan = await preview({ name: 'board 1' })
    expect(plan.subject_marker_review).toEqual({ status: 'ok', next: '', cards: [{ storyboard_id: 1, status: 'ok',
      image_markers: 1, audio_markers: 0, unreadable_references: [], omitted_unreadable_references: 0 }] })
    expect(writes()).toEqual([])
  })

  it('reports an unknown key without blocking the save', async () => {
    const plan = await preview({ prompt: '@[阿舟](lead) @[未知角色](ghost)' })
    expect(plan).toMatchObject({ status: 'needs_reselect', subject_marker_review: { status: 'needs_attention',
      cards: [{ storyboard_id: 1, status: 'unreadable_references', image_markers: 2, audio_markers: 0,
        unreadable_references: [{ key: 'ghost', name: '未知角色', slot: 'image', reason: 'unresolved' }] }] } })
    expect(plan.next).toContain('unresolved')
    expect(JSON.stringify(plan.subject_marker_review)).not.toContain('https://')
    expect(await apply(plan)).toMatchObject({ status: 'needs_reselect',
      subject_marker_review: { status: 'needs_attention', cards: [{ status: 'unreadable_references' }] } })
    expect(writes()).toHaveLength(1)
  })

  it('reports an audio marker that points at an image material as a type mismatch', async () => {
    withSecondImage()
    const plan = await preview({ prompt: '@[苏晚](guest) @[音频1](lead)' })
    expect(plan.subject_marker_review).toMatchObject({ status: 'needs_attention', cards: [{ storyboard_id: 1,
      status: 'unreadable_references', image_markers: 1, audio_markers: 1,
      unreadable_references: [{ key: 'lead', name: '音频1', slot: 'audio', reason: 'type_mismatch' }] }] })
    expect(await apply(plan)).toMatchObject({ status: 'needs_reselect' })
    expect(writes()).toHaveLength(1)
  })

  it('reports a key whose only project material belongs to another project', async () => {
    materials = materials.map(material => ({ ...material, scriptId: 9999 }))
    const plan = await preview({ name: 'board 1' })
    expect(plan.subject_marker_review).toMatchObject({ status: 'needs_attention', cards: [{ storyboard_id: 1,
      status: 'unreadable_references', image_markers: 1,
      unreadable_references: [{ key: 'lead', name: '阿舟', slot: 'image', reason: 'other_project' }] }] })
  })

  it('reports a prompt with no image marker and keeps an uploaded audio reference bound', async () => {
    boards[0]!.storyboardMaterialList = [{ materialType: 'audio', materialKey: 'voice',
      materialUrl: 'https://example.test/voice.wav', fileName: '周海生声线', sortOrder: 1 }]
    const plan = await preview({ prompt: '@[周海生声线](voice)' })
    expect(plan.subject_marker_review).toMatchObject({ status: 'needs_attention', cards: [{ storyboard_id: 1,
      status: 'image_marker_missing', image_markers: 0, audio_markers: 1, unreadable_references: [] }] })
    expect(String((plan.subject_marker_review as Record<string, unknown>).next)).toContain('没有图片主体标记')
  })

  it('bounds the listed references and keeps the omitted count', async () => {
    const prompt = Array.from({ length: 25 }, (_, index) => `@[未知${index}](ghost-${index})`).join(' ')
    const plan = await preview({ prompt })
    const review = plan.subject_marker_review as { cards: { unreadable_references: unknown[]; omitted_unreadable_references: number }[] }
    expect(review.cards[0]!.unreadable_references).toHaveLength(20)
    expect(review.cards[0]!.omitted_unreadable_references).toBe(5)
  })

  it('keeps previewing when the project material read is unusable', async () => {
    materialsPayload = { rows: 'unreadable' }
    const plan = await preview({ name: 'board 1' })
    expect(plan.status).toBe('ready')
    expect(plan.subject_marker_review).toEqual({ status: 'unavailable', cards: [],
      next: '项目素材核对读取失败；本次保存不受影响，但提示词引用未核对。' })
  })

  it('keeps previewing when a project material row carries no usable identity', async () => {
    materials = [{ broken: true }]
    const plan = await preview({ name: 'board 1' })
    expect(plan.status).toBe('ready')
    expect(plan.subject_marker_review).toMatchObject({ status: 'needs_attention',
      cards: [{ image_markers: 1,
        unreadable_references: [{ key: 'lead', name: '阿舟', slot: 'image', reason: 'unresolved' }] }] })
  })
})
