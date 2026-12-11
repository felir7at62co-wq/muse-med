/** Exact-target inspection, stale protection, retry and inventory checks of storyboard deletion. */
import { appendFile, mkdtemp, readdir, readFile, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import type { JubianRequest, JubianResponse } from '@deepseek-ai/dsh-jubian'
import { stableSha256 } from '@deepseek-ai/dsh-jubian-api'
import { storyboardMethod } from '../src/methods.ts'
import { deletionInspectionReason, storyboardDeleteMethod } from '../src/storyboard-delete.ts'
import { resolveDeletionTaskScanOptions } from '../src/storyboard-delete-tasks.ts'
import { defaultProjectInventoryLimits } from '../src/project-inventory.ts'
import { bodyHash } from '../src/write.ts'

let root: string
let client: JubianClient
let ledger: JubianLedger
let boards: Record<string, unknown>[]
let linked: Record<string, unknown>[]
let linkedEnvelope: Record<string, unknown> | undefined
let deletes: string[]
let interrupted: boolean
let emptyDeleteResponse: boolean
let beforeRequest: ((path: string, method: string) => Promise<void>) | undefined
let boardOverride: ((id: number) => unknown) | undefined
let tasksOverride: unknown
let retainDeleted: boolean
/** What a card read answers once the card is gone; unset answers `data: null`. */
let missingCard: (() => Response) | undefined
let inventoryOverride: unknown
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'jubian-delete-'))
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708 }))
  ledger = new JubianLedger({ root: join(root, 'ledger') })
  boards = [1, 2].map(id => ({ id, scriptId: 2708, episodeId: null, episodeCount: 2,
    storyboardName: `旧测试${id}`, isGenerate: 1,
    modelConfig: JSON.stringify({ prompt: '测试内容', duration: 8.7 }), storyboardMaterialList: [] }))
  linked = []; linkedEnvelope = undefined; deletes = []; interrupted = false
  emptyDeleteResponse = false
  beforeRequest = undefined; boardOverride = undefined; tasksOverride = undefined; retainDeleted = false
  missingCard = undefined; inventoryOverride = undefined
  client = new JubianClient({ credential: async () => 'mock-token', fetch: async (url, init) => {
    const path = new URL(url instanceof Request ? url.url : url.toString()).pathname.replace('/prod-api', '')
    await beforeRequest?.(path, String(init?.method))
    const answer = (data: unknown) => new Response(JSON.stringify({ code: 200, data }))
    if (path.startsWith('/aigc/storyboard/byStoryboard/')) return answer(tasksOverride ?? linkedEnvelope ?? linked)
    if (path === '/aigc/storyboard/list') return answer(inventoryOverride ?? { total: boards.length, rows: boards })
    if (init?.method === 'GET') {
      const id = Number(path.split('/').pop())
      const board = boardOverride === undefined ? boards.find(item => item.id === id) ?? null : boardOverride(id)
      return board === null && missingCard !== undefined ? missingCard() : answer(board)
    }
    if (init?.method === 'DELETE') {
      deletes.push(path)
      if (!retainDeleted) boards = boards.filter(board => board.id !== Number(path.split('/').pop()))
      if (interrupted) throw new Error('response lost after server deletion')
      if (emptyDeleteResponse) return new Response(null, { status: 200 })
      return answer(null)
    }
    throw new Error(`Unexpected request ${String(init?.method)} ${path}`)
  } })
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })
const preview = (extra = {}) => storyboardMethod(client, ledger, {
  method: 'delete_preview', script_id: 2708, project_dir: root, storyboard_ids: [1, 2],
  delete_reason: '删除这两张旧测试卡', authorization_basis: '用户要求清理这两张旧测试卡', ...extra,
})
const apply = (plan: Record<string, unknown>, extra = {}) => storyboardMethod(client, ledger, {
  method: 'delete_apply', script_id: 2708, project_dir: root, preview_path: String(plan.preview_path),
  idempotency_key: String(plan.fingerprint), checked_storyboard_ids: [1, 2], ...extra,
})

it.each([null, false, [], 'delete_apply', {}, { method: 'get' }])('leaves non-deletion inspection input untouched: %j', (value) => {
  expect(deletionInspectionReason(value)).toBeUndefined()
})

it.each([
  { method: 'delete_apply' }, { method: 'delete_apply', preview_path: 9, checked_storyboard_ids: [1] },
  { method: 'delete_apply', preview_path: 'preview', checked_storyboard_ids: 'all' },
  { method: 'delete_apply', preview_path: 'preview', checked_storyboard_ids: [] },
])('requires an explicit reviewed deletion preview: %j', async (args) => {
  expect(deletionInspectionReason(args)).toContain('删除检查')
  expect(deletes).toEqual([])
})

it('names each delete_apply argument that is missing', () => {
  expect(deletionInspectionReason({ method: 'delete_apply', checked_storyboard_ids: [1], idempotency_key: 'k' }))
    .toContain('delete_apply 缺少 preview_path。')
  expect(deletionInspectionReason({ method: 'delete_apply', preview_path: 'preview' }))
    .toContain('delete_apply 缺少 checked_storyboard_ids、idempotency_key。')
  expect(deletionInspectionReason({ method: 'delete_apply', preview_path: 'preview', checked_storyboard_ids: [1], idempotency_key: 'k' }))
    .toBeUndefined()
})

it.each([undefined, [], [0], [1, 1], [1, 2, 3]].map(value => ({ value })))('refuses invalid exact target sets before transport: %j', async ({ value }) => {
  await expect(storyboardDeleteMethod(client, ledger, {
    method: 'delete_preview', script_id: 2708, project_dir: root, ...(value === undefined ? {} : { storyboard_ids: value }),
    delete_reason: 'authorized', authorization_basis: 'user requested',
  }, { maxItems: 2, concurrency: 1 }, resolveDeletionTaskScanOptions(), defaultProjectInventoryLimits)).rejects.toThrow()
  expect(deletes).toEqual([])
})

it('refuses malformed authorization and unsupported deletion methods before mutation', async () => {
  await expect(preview({ delete_reason: ' ' })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  await expect(storyboardMethod(client, ledger, { method: 'delete_apply', script_id: 2708, project_dir: root }))
    .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  await expect(storyboardDeleteMethod(client, ledger, { method: 'get', script_id: 2708, project_dir: root },
    { maxItems: 2, concurrency: 1 }, resolveDeletionTaskScanOptions(), defaultProjectInventoryLimits)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(deletes).toEqual([])
})

it.each([false, [], 'unreadable'])('refuses non-record provider cards: %j', async (value) => {
  boardOverride = () => value
  await expect(preview()).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(deletes).toEqual([])
})

it('refuses an absent card and a mismatched returned card identity', async () => {
  boards = []
  await expect(preview()).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  boardOverride = () => ({ id: 99, scriptId: 2708 })
  await expect(preview()).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
})

it.each([
  {}, { rows: 'unreadable', total: 0 }, { rows: [null], total: 1 },
  { rows: [], total: '0' }, { rows: [], total: 0.5 }, { rows: [], total: 1 },
])('refuses incomplete or unreadable linked task envelopes: %j', async (value) => {
  tasksOverride = value
  await expect(preview()).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(deletes).toEqual([])
})

it.each([
  { modelConfig: '{bad json', storyboardMaterialList: '{bad json', material_count: null },
  { modelConfig: null, storyboardMaterialList: null, material_count: 0 },
  { modelConfig: [], storyboardMaterialList: undefined, material_count: 0 },
  { modelConfig: true, storyboardMaterialList: [1, 2], material_count: 2 },
])('inspects old card data without discarding its unreadable fields: %j', async ({ modelConfig, storyboardMaterialList, material_count }) => {
  boards = [1, 2].map(id => ({ id, scriptId: 2708, modelConfig, storyboardMaterialList }))
  const plan = await preview()
  expect(plan).toMatchObject({ targets: [
    { name: null, episode_id: null, duration: null, prompt: null, material_count },
    { name: null, episode_id: null, duration: null, prompt: null, material_count },
  ] })
  expect(await apply(plan)).toMatchObject({ status: 'deleted' })
})

it.each(['resultVideoUrl', 'videoUrl', 'tosVideoUrl'])('requires media authorization when an inspected card has %s', async (field) => {
  boards[0]![field] = 'https://media.example/result.mp4'
  const plan = await preview()
  expect(plan.requires_generated_authorization).toBe(true)
  await expect(apply(plan)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
})

it.each(['running', 'queued', 'submit', 'waiting'])('refuses a terminal parent whose child state is %j', async (taskStatus) => {
  linked = [{ id: 77, taskStatus: 'succeeded', subTaskList: [{ id: 78, taskStatus }] }]
  const plan = await preview({ include_generated_media: true })
  expect(plan).toMatchObject({ targets: [{ active_generation: true }, { active_generation: true }] })
  await expect(apply(plan)).rejects.toThrow('active generation')
  expect(deletes).toEqual([])
})

it.each(['', 'new-provider-state'])('reports an unreadable child state %j as unverified', async (taskStatus) => {
  linked = [{ id: 77, taskStatus: 'succeeded', subTaskList: [{ id: 78, taskStatus }] }]
  const plan = await preview({ include_generated_media: true })
  expect(plan).toMatchObject({ targets: [
    { active_generation: false, unverified_generation: [{ id: 78, status: taskStatus }] },
    { active_generation: false, unverified_generation: [{ id: 78, status: taskStatus }] },
  ] })
  await expect(apply(plan)).rejects.toThrow('unverified')
  expect(deletes).toEqual([])
})

it.each([
  { label: 'resultStatus', resultList: [{ resultStatus: 'running' }] },
  { label: 'lastResultStatus', resultList: [{ taskType: 20, lastResultStatus: 'queued' }] },
])('reads a silent child status from its newest result entry ($label)', async ({ resultList }) => {
  linked = [{ id: 77, taskStatus: 'succeeded', subTaskList: [{ id: 78, resultList }] }]
  const plan = await preview({ include_generated_media: true })
  expect(plan).toMatchObject({ targets: [{ active_generation: true }, { active_generation: true }] })
  await expect(apply(plan)).rejects.toThrow('active generation')
  expect(deletes).toEqual([])
})

it('reads a silent parent status from its own current result entry', async () => {
  linked = [{ id: 77, resultList: [{ resultStatus: 'running' }] }]
  const plan = await preview({ include_generated_media: true })
  expect(plan).toMatchObject({ targets: [{ active_generation: true }, { active_generation: true }] })
  await expect(apply(plan)).rejects.toThrow('active generation')
  expect(deletes).toEqual([])
})

it('deletes a card whose silent child status is a successful result', async () => {
  linked = [{ id: 77, taskStatus: 'succeeded', subTaskList: [{ id: 78, resultList: [{ resultStatus: 'succeeded' }] }] }]
  const plan = await preview({ include_generated_media: true })
  expect(plan).toMatchObject({ targets: [{ active_generation: false,
    unverified_generation: [] }, { active_generation: false }] })
  expect(await apply(plan)).toMatchObject({ status: 'deleted' })
})

it('names a task without a provider identity as unknown when its generation status is unverified', async () => {
  linked = [{ resultList: [{ resultStatus: 'new-provider-state' }] }]
  const plan = await preview({ include_generated_media: true })
  await expect(apply(plan)).rejects.toThrow('task unknown (provider status "new-provider-state")')
  expect(deletes).toEqual([])
})

it('names the task and provider status when a generation status is unverified', async () => {
  linked = [{ id: 77, resultList: [{ resultStatus: 'new-provider-state', lastTosVideoUrl: 'https://private.example/leak.mp4' }] }]
  const plan = await preview({ include_generated_media: true })
  expect(plan).toMatchObject({ targets: [
    { active_generation: false, unverified_generation: [{ id: 77, status: 'new-provider-state' }] },
    { active_generation: false, unverified_generation: [{ id: 77, status: 'new-provider-state' }] },
  ] })
  const failure = await apply(plan).then(() => undefined, (error: unknown) => error instanceof Error ? error.message : '')
  expect(failure).toContain('unverified')
  expect(failure).toContain('task 77')
  expect(failure).toContain('new-provider-state')
  expect(failure).not.toContain('private.example')
  expect(deletes).toEqual([])
})

it.each([null, undefined, [], [{ id: 78, taskStatus: 'failed' }]].map(subTaskList => ({ subTaskList })))
('accepts terminal task children: $subTaskList', async ({ subTaskList }) => {
  linked = [{ id: 77, taskStatus: 'succeeded', subTaskList }]
  const plan = await preview({ include_generated_media: true })
  expect(plan).toMatchObject({ targets: [{ active_generation: false }, { active_generation: false }] })
  expect(await apply(plan)).toMatchObject({ status: 'deleted' })
})

it.each(['unreadable', [null]].map(subTaskList => ({ subTaskList })))
('refuses unreadable task children before preparing deletion: $subTaskList', async ({ subTaskList }) => {
  linked = [{ id: 77, taskStatus: 'succeeded', subTaskList }]
  await expect(preview()).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(deletes).toEqual([])
})

it.each([
  { version: 2 }, { operation: 'storyboard_edit' }, { include_generated_media: 'all' }, { targets: {} },
  { targets: [null] }, { targets: [] }, { delete_reason: 8 }, { authorization_basis: false },
])('refuses corrupted persisted deletion preview fields: %j', async (change) => {
  const plan = await preview()
  await writeFile(String(plan.preview_path), JSON.stringify({ ...plan, ...change }))
  await expect(apply(plan)).rejects.toThrow()
  expect(deletes).toEqual([])
})

it.each([
  { snapshot_hash: 7 }, { tasks: 'unreadable' }, { active_generation: null }, { has_generated_media: null },
  { tasks: [false] }, { storyboard_id: 0 }, { unverified_generation: 'unknown' }, { unverified_generation: [false] },
  { tasks: [{ id: 1, status: 5 }] }, { unverified_generation: [{ id: 1, status: 5 }] },
])('refuses corrupted persisted inspected targets: %j', async (change) => {
  const plan = await preview()
  const targets = plan.targets as Record<string, unknown>[]
  await writeFile(String(plan.preview_path), JSON.stringify({ ...plan, targets: [{ ...targets[0], ...change }, targets[1]] }))
  await expect(apply(plan)).rejects.toThrow()
  expect(deletes).toEqual([])
})

it('refuses reordered or fingerprint-tampered deletion previews', async () => {
  const plan = await preview()
  const targets = plan.targets as Record<string, unknown>[]
  await writeFile(String(plan.preview_path), JSON.stringify({ ...plan, targets: [...targets].reverse() }))
  await expect(apply(plan)).rejects.toThrow('ordered')
  await writeFile(String(plan.preview_path), JSON.stringify({ ...plan, fingerprint: 'tampered' }))
  await expect(apply(plan)).rejects.toThrow('fingerprint')
})

/** The reviewed identity and card content a deletion preview fingerprints; its reason stays outside. */
const reviewed = (plan: Record<string, unknown>): Record<string, unknown> => ({
  version: plan.version, operation: plan.operation, script_id: plan.script_id,
  include_generated_media: plan.include_generated_media, targets: plan.targets,
})

it('refuses a valid preview whose project differs from the invocation', async () => {
  const plan = await preview()
  const { fingerprint: _fingerprint, preview_path: _path, paid_requests: _paid, status: _status,
    requires_generated_authorization: _generated, next: _next, ...unsigned } = plan
  const changed = { ...unsigned, script_id: 999 }
  const fingerprint = stableSha256(reviewed(changed))
  const path = join(root, 'video_tasks', `${fingerprint}.storyboard-delete.prepared.json`)
  await writeFile(path, JSON.stringify({ ...changed, fingerprint }))
  await expect(apply(plan, { preview_path: path, idempotency_key: fingerprint }))
    .rejects.toThrow('mismatch')
  expect(deletes).toEqual([])
})

it('keeps the preview fingerprint stable when the provider rewrites card audit fields', async () => {
  const first = await preview()
  boards = boards.map(board => ({ ...board, updateTime: '2026-11-28 09:00:00', updateBy: 'console',
    createTime: '2026-11-27 08:00:00', createBy: 'console', isGenerate: 0 }))
  const second = await preview()
  expect(second.fingerprint).toBe(first.fingerprint)
  expect(await apply(second)).toMatchObject({ status: 'deleted' })
})

it('keeps the preview fingerprint stable when linked task rows arrive in another order', async () => {
  linked = [{ id: 77, taskStatus: 'succeeded', resultList: [{ firstResultId: 900 }] }, { id: 78, taskStatus: 'failed' }]
  const first = await preview()
  linked = [linked[1]!, linked[0]!]
  expect((await preview()).fingerprint).toBe(first.fingerprint)
})

it.each([
  { label: 'status', change: { taskStatus: 'failed' } },
  { label: 'result identity', change: { resultList: [{ firstResultId: 901 }] } },
])('changes the preview fingerprint when the current task $label changes', async ({ change }) => {
  linked = [{ id: 77, taskStatus: 'succeeded', resultList: [{ firstResultId: 900 }] }]
  const first = await preview()
  linked = [{ ...linked[0], ...change }]
  expect((await preview()).fingerprint).not.toBe(first.fingerprint)
})

it('records a reworded delete reason without changing the reviewed fingerprint', async () => {
  const first = await preview()
  const second = await preview({ delete_reason: '改用新的删除原因', authorization_basis: '用户再次确认同一范围' })
  expect(second.fingerprint).toBe(first.fingerprint)
  const persisted: unknown = JSON.parse(await readFile(String(second.preview_path), 'utf8'))
  expect(persisted).toMatchObject({ delete_reason: '改用新的删除原因', authorization_basis: '用户再次确认同一范围',
    fingerprint: first.fingerprint })
  expect(await apply(second)).toMatchObject({ status: 'deleted' })
})

/** Record a reviewed deletion intent without claiming that a provider response was received. */
async function recordPlan(plan: Record<string, unknown>): Promise<void> {
  const key = String(plan.fingerprint)
  const target = (plan.targets as Record<string, unknown>[])[0]!
  await ledger.begin({ idempotencyKey: key, method: 'storyboard_remove', scriptId: 2708, requestSha256: `sha256:${key}` })
  await ledger.begin({ idempotencyKey: `${key}:1`, method: 'storyboard_remove', scriptId: 2708,
    requestSha256: bodyHash({ storyboard_id: 1, script_id: 2708, snapshot_hash: target.snapshot_hash }) })
}

/** A replaceable client implementation that delegates transport until its readback fault is enabled. */
class ReadbackFailureClient extends JubianClient {
  private enabled: boolean
  constructor(private readonly delegate: JubianClient, afterDelete: boolean) {
    super({ credential: async () => 'unused-delegate-token' })
    this.enabled = !afterDelete
  }
  override async request(request: JubianRequest): Promise<JubianResponse> {
    if (this.enabled && request.method === 'GET' && (request.path === '/aigc/storyboard/1' || request.path.startsWith('/aigc/storyboard/list?'))) {
      throw new Error('replacement dependency stopped')
    }
    const response = await this.delegate.request(request)
    if (request.method === 'DELETE') this.enabled = true
    return response
  }
}

it('reads back an unsettled earlier attempt without resending it and stops at a card that is still present', async () => {
  const plan = await preview()
  await recordPlan(plan)
  expect(await apply(plan)).toMatchObject({ status: 'partial', replayed: true, items: [
    { storyboard_id: 1, status: 'still_present', response_status: 'unknown', verified_readback: false, earlier_attempt: true },
    { storyboard_id: 2, status: 'not_attempted', verified_readback: false },
  ] })
  expect(deletes).toEqual([])
})

it.each(['transport', 'replacement-dependency'] as const)('preserves replay identity when %s prevents readback', async (failure) => {
  const plan = await preview()
  await recordPlan(plan)
  if (failure === 'transport') {
    beforeRequest = async () => { throw new Error('offline') }
  } else {
    client = new ReadbackFailureClient(client, false)
  }
  expect(await apply(plan)).toMatchObject({ status: 'partial', replayed: true, items: [
    { storyboard_id: 1, status: 'unknown', response_status: 'unknown', verified_readback: false,
      error: failure === 'transport' ? 'NETWORK_ERROR' : 'READBACK_FAILED' },
    { storyboard_id: 2, status: 'not_attempted' },
  ] })
  expect(deletes).toEqual([])
})

it('continues the batch as a retry when another ledger instance wins the plan claim during preflight', async () => {
  const plan = await preview()
  const other = new JubianLedger({ root: join(root, 'ledger') })
  let reads = 0
  beforeRequest = async (path) => {
    if (!path.includes('/byStoryboard/') || ++reads !== 2) return
    const key = String(plan.fingerprint)
    await other.begin({ idempotencyKey: key, method: 'storyboard_remove', scriptId: 2708, requestSha256: `sha256:${key}` })
  }
  expect(await apply(plan)).toMatchObject({ status: 'deleted', replayed: true, items: [
    { storyboard_id: 1, status: 'deleted', verified_readback: true }, { storyboard_id: 2, status: 'deleted', verified_readback: true },
  ] })
  expect(deletes).toEqual(['/aigc/storyboard/1', '/aigc/storyboard/2'])
})

it.each(['accepted', 'unsettled'] as const)('stops the batch when another writer has an %s target claim', async (outcome) => {
  const plan = await preview()
  let reads = 0
  beforeRequest = async (path) => {
    if (!path.includes('/byStoryboard/') || ++reads !== 3) return
    const key = String(plan.fingerprint)
    const target = (plan.targets as Record<string, unknown>[])[0]!
    await ledger.begin({ idempotencyKey: `${key}:1`, method: 'storyboard_remove', scriptId: 2708,
      requestSha256: bodyHash({ storyboard_id: 1, script_id: 2708, snapshot_hash: target.snapshot_hash }) })
    if (outcome === 'accepted') await ledger.settle(`${key}:1`, {
      httpStatus: 200, applicationCode: 200, responseSha256: 'sha256:other-response', outcome: 'accepted',
    })
  }
  expect(await apply(plan)).toMatchObject({ status: 'partial', items: [
    { storyboard_id: 1, status: 'still_present', response_status: outcome === 'accepted' ? 'accepted' : 'unknown' },
    { storyboard_id: 2, status: 'not_attempted' },
  ] })
  expect(deletes).toEqual([])
})

it('skips a card that changes after batch preflight and still deletes the rest of the batch', async () => {
  const plan = await preview()
  let reads = 0
  beforeRequest = async (path, method) => {
    if (method === 'GET' && path === '/aigc/storyboard/1' && ++reads === 2) boards[0]!.storyboardName = 'new accepted content'
  }
  expect(await apply(plan)).toMatchObject({ status: 'partial', items: [
    { storyboard_id: 1, status: 'stale', verified_readback: false }, { storyboard_id: 2, status: 'deleted', verified_readback: true },
  ] })
  expect(deletes).toEqual(['/aigc/storyboard/2'])
})

it('deletes the whole reviewed batch when removing one card rewrites a field of the others', async () => {
  const plan = await preview()
  beforeRequest = async (_path, method) => {
    if (method === 'DELETE') boards = boards.map(board => ({ ...board, episodeCount: Number(board.episodeCount) - 1 }))
  }
  expect(await apply(plan)).toMatchObject({ status: 'deleted', items: [
    { storyboard_id: 1, status: 'deleted', verified_readback: true }, { storyboard_id: 2, status: 'deleted', verified_readback: true },
  ] })
  expect(deletes).toEqual(['/aigc/storyboard/1', '/aigc/storyboard/2'])
})

it('reports an accepted deletion separately when its card remains visible on readback', async () => {
  const plan = await preview()
  retainDeleted = true
  expect(await apply(plan)).toMatchObject({ status: 'partial', items: [
    { storyboard_id: 1, status: 'still_present', response_status: 'accepted', verified_readback: false },
    { storyboard_id: 2, status: 'not_attempted' },
  ] })
  expect(deletes).toEqual(['/aigc/storyboard/1'])
})

it.each(['transport', 'ledger-io'] as const)('skips a card whose final check fails through %s before sending, and goes on with the batch', async (failure) => {
  const plan = await preview()
  let reads = 0
  beforeRequest = async (path, method) => {
    if (failure === 'transport' && method === 'GET' && path === '/aigc/storyboard/1' && ++reads === 2) throw new Error('offline during final inspection')
    if (failure !== 'ledger-io' || !path.includes('/byStoryboard/') || ++reads !== 3) return
    const files = await readdir(join(root, 'ledger'))
    await appendFile(join(root, 'ledger', files.find(file => file.endsWith('.ndjson'))!), 'invalid ledger JSON\n')
  }
  const result = await apply(plan)
  expect(result).toMatchObject({ status: 'partial', items: [
    { storyboard_id: 1, status: 'not_deleted', verified_readback: false,
      error: failure === 'transport' ? 'NETWORK_ERROR' : 'REQUEST_OR_READBACK_FAILED' },
    failure === 'transport' ? { storyboard_id: 2, status: 'deleted', verified_readback: true }
      : { storyboard_id: 2, status: 'not_deleted', error: 'REQUEST_OR_READBACK_FAILED' },
  ] })
  const [first] = result.items as Record<string, unknown>[]
  expect(String(first!.error_detail)).not.toBe('')
  expect(deletes).toEqual(failure === 'transport' ? ['/aigc/storyboard/2'] : [])
})

it('keeps the words of a failure that is not an Error when it skips a card', async () => {
  ledger = new class extends JubianLedger {
    override async find(key: string) {
      if (key.endsWith(':1')) throw 'ledger refused the claim'
      return await super.find(key)
    }
  }({ root: join(root, 'ledger') })
  const plan = await preview()
  expect(await apply(plan)).toMatchObject({ status: 'partial', items: [
    { storyboard_id: 1, status: 'not_deleted', error: 'REQUEST_OR_READBACK_FAILED', error_detail: 'ledger refused the claim' },
    { storyboard_id: 2, status: 'deleted' },
  ] })
  expect(deletes).toEqual(['/aigc/storyboard/2'])
})

it.each(['transport', 'replacement-dependency'] as const)('never repeats deletion when %s prevents its readback, and a retry finishes the batch', async (failure) => {
  const plan = await preview()
  const original = client
  if (failure !== 'transport') client = new ReadbackFailureClient(client, true)
  let removed = false
  beforeRequest = async (path, method) => {
    if (method === 'DELETE') {
      removed = true
    } else if (removed && failure === 'transport' && ['/aigc/storyboard/1', '/aigc/storyboard/list'].includes(path)) {
      throw new Error('offline during readback')
    }
  }
  expect(await apply(plan)).toMatchObject({ status: 'partial', items: [
    { storyboard_id: 1, status: 'unknown', verified_readback: false,
      error: failure === 'transport' ? 'NETWORK_ERROR' : 'READBACK_FAILED' },
    { storyboard_id: 2, status: 'not_attempted' },
  ] })
  beforeRequest = undefined
  client = original
  expect(await apply(plan)).toMatchObject({ status: 'deleted', replayed: true, items: [
    { storyboard_id: 1, status: 'deleted', verified_readback: true, earlier_attempt: true },
    { storyboard_id: 2, status: 'deleted', verified_readback: true },
  ], inventory_check: { status: 'consistent', listed_before: 1, listed_after: 0, deleted: 1 } })
  expect(deletes).toEqual(['/aigc/storyboard/1', '/aigc/storyboard/2'])
})

it('inspects malformed old cards then removes only the reviewed identities', async () => {
  const plan = await preview()
  expect(plan).toMatchObject({ operation: 'storyboard_delete', targets: [
    { storyboard_id: 1, episode_id: null, duration: 8.7, prompt: '测试内容' },
    { storyboard_id: 2, episode_id: null },
  ] })
  expect(deletes).toEqual([])
  expect(await apply(plan)).toMatchObject({ status: 'deleted', paid_requests: 0,
    items: [{ storyboard_id: 1, status: 'deleted' }, { storyboard_id: 2, status: 'deleted' }] })
  expect(deletes).toEqual(['/aigc/storyboard/1', '/aigc/storyboard/2'])
  expect(await apply(plan)).toMatchObject({ replayed: true })
  expect(deletes).toHaveLength(2)
})
it('requires the inspection result to name every target before deletion', async () => {
  const plan = await preview()
  await expect(apply(plan, { checked_storyboard_ids: [1] })).rejects.toThrow(/检查|inspect/)
  expect(deletes).toEqual([])
})
it('preflights the whole batch and sends nothing when any target changed', async () => {
  const plan = await preview()
  boards[1] = { ...boards[1], modelConfig: JSON.stringify({ prompt: '正式镜头', duration: 12 }) }
  await expect(apply(plan)).rejects.toThrow(/Stale|变更/)
  expect(deletes).toEqual([])
})
it('refuses a different project, duplicate targets and missing authorization', async () => {
  await expect(preview({ storyboard_ids: [1, 1] })).rejects.toThrow()
  boards[1] = { ...boards[1], scriptId: 999 }
  await expect(preview()).rejects.toThrow()
  await expect(preview({ authorization_basis: '' })).rejects.toThrow()
  expect(deletes).toEqual([])
})
it('reports linked outputs and requires explicit authorization for their removal', async () => {
  linked = [{ id: 77, status: 'completed', videoUrl: 'https://media.example/77.mp4' }]
  const plan = await preview()
  expect(plan).toMatchObject({ requires_generated_authorization: true })
  await expect(apply(plan)).rejects.toThrow(/生成|generated/)
  const authorized = await preview({ include_generated_media: true })
  expect(await apply(authorized)).toMatchObject({ status: 'deleted' })
})
it('names the cards that already have a finished video before deletion', async () => {
  linked = [{ id: 77, status: 'failed' }]
  const failed = await preview()
  expect(failed).toMatchObject({ finished_video_storyboard_ids: [], requires_generated_authorization: true })
  expect(failed.next).toMatch(/^这些卡都没有成功出片的记录。检查身份/)
  linked = [{ id: 78, status: 'completed', videoUrl: 'https://media.example/78.mp4' }]
  const finished = await preview()
  expect(finished.finished_video_storyboard_ids).toEqual([1, 2])
  expect(finished.next).toMatch(/^卡 1、2 已经出过成片（finished_video_storyboard_ids）；删除前向用户点名这些卡，确认成片也不要了。/)
  linked = []
  boards[1]!.resultVideoUrl = 'https://media.example/2.mp4'
  expect(await preview()).toMatchObject({ finished_video_storyboard_ids: [2], requires_generated_authorization: true })
  expect(deletes).toEqual([])
})
it('refuses active generation even when completed media removal is authorized', async () => {
  linked = [{ id: 77, status: 'running' }]
  const plan = await preview({ include_generated_media: true })
  await expect(apply(plan)).rejects.toThrow(/运行|active/)
  expect(deletes).toEqual([])
})
it.each(['network', 'empty-response'])('continues reviewed targets after verified %s deletion and never resends', async (failure) => {
  const plan = await preview()
  interrupted = failure === 'network'; emptyDeleteResponse = failure === 'empty-response'
  expect(await apply(plan)).toMatchObject({ status: 'deleted', items: [
    { storyboard_id: 1, status: 'deleted', response_status: 'unknown' },
    { storyboard_id: 2, status: 'deleted', response_status: 'unknown' },
  ] })
  interrupted = false
  expect(await apply(plan)).toMatchObject({ replayed: true, items: [
    { storyboard_id: 1, status: 'deleted' }, { storyboard_id: 2, status: 'deleted' },
  ] })
  expect(deletes).toEqual(['/aigc/storyboard/1', '/aigc/storyboard/2'])
})

it('refuses a partial linked-task page before authorizing any deletion', async () => {
  linkedEnvelope = { rows: [{ id: 77, status: 'completed' }], total: 2 }
  await expect(preview({ include_generated_media: true })).rejects.toThrow(/complete|incomplete/i)
  expect(deletes).toEqual([])
})

it('accepts a linked-task envelope only when its count establishes a complete list', async () => {
  linkedEnvelope = { list: [{ id: 77, status: 'completed' }], total: 1 }
  expect(await preview({ include_generated_media: true })).toMatchObject({ targets: [
    { storyboard_id: 1, tasks: [{ id: 77 }], active_generation: false },
    { storyboard_id: 2, tasks: [{ id: 77 }], active_generation: false },
  ] })
  linkedEnvelope = { list: [{ id: 77, status: 'completed' }] }
  await expect(preview({ include_generated_media: true })).rejects.toThrow(/complete|incomplete/i)
})

it('rejects an outside preview path before parsing its contents', async () => {
  const plan = await preview()
  const outside = join(root, 'outside-preview.json')
  await writeFile(outside, 'private-data-is-not-a-deletion-preview')
  await expect(apply(plan, { preview_path: outside })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(deletes).toEqual([])
})

it('refuses a preview source reached through a directory junction', async () => {
  const plan = await preview()
  const directory = join(root, 'video_tasks')
  const archive = join(root, 'preview-archive')
  await rename(directory, archive)
  await symlink(archive, directory, 'junction')
  try {
    await expect(apply(plan)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(deletes).toEqual([])
  } finally { await unlink(directory) }
})

it.each([
  { method: 'storyboard_save' as const, scriptId: 2708 },
  { method: 'storyboard_remove' as const, scriptId: 999 },
  { method: 'storyboard_remove' as const, scriptId: 2708 },
])('rejects a foreign target claim during deletion replay: %j', async (claim) => {
  const plan = await preview()
  const key = String(plan.fingerprint)
  await ledger.begin({ idempotencyKey: key, method: 'storyboard_remove', scriptId: 2708, requestSha256: `sha256:${key}` })
  await ledger.begin({ idempotencyKey: `${key}:1`, ...claim, requestSha256: 'sha256:foreign' })
  await expect(apply(plan)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(deletes).toEqual([])
})

it('reports readback separately from the lost response during replay', async () => {
  const plan = await preview()
  interrupted = true
  await apply(plan)
  interrupted = false
  expect(await apply(plan)).toMatchObject({ replayed: true, items: [
    { storyboard_id: 1, status: 'deleted', response_status: 'unknown', verified_readback: true },
    { storyboard_id: 2, status: 'deleted', response_status: 'unknown', verified_readback: true },
  ] })
  expect(deletes).toHaveLength(2)
})

it('stops after a lost response when readback still finds the target', async () => {
  const plan = await preview()
  interrupted = true; retainDeleted = true
  expect(await apply(plan)).toMatchObject({ status: 'partial', items: [
    { storyboard_id: 1, status: 'still_present', response_status: 'unknown', verified_readback: false },
    { storyboard_id: 2, status: 'not_attempted', verified_readback: false },
  ] })
  expect(deletes).toEqual(['/aigc/storyboard/1'])
})

it.each(['missing', 'pending', 'unreadable', 'foreign'] as const)(
  'keeps later targets untouched when the post-send claim becomes %s despite absent readback', async (fault) => {
    ledger = new class extends JubianLedger {
      override async find(key: string) {
        const record = await super.find(key)
        if (deletes.length === 0 || !key.endsWith(':1')) return record
        if (fault === 'missing') return undefined
        if (fault === 'unreadable') throw new Error('Original claim cannot be read')
        if (record === undefined) throw new Error('Expected the actual original claim')
        return fault === 'pending' ? { ...record, outcome: null }
          : { ...record, script_id: 999 }
      }
    }({ root: join(root, 'ledger') })
    const plan = await preview()
    interrupted = true
    expect(await apply(plan)).toMatchObject({ status: 'partial', items: [
      { storyboard_id: 1, status: 'deleted', response_status: 'unknown', verified_readback: true },
      { storyboard_id: 2, status: 'not_attempted', verified_readback: false },
    ] })
    expect(deletes).toEqual(['/aigc/storyboard/1'])
  },
)

it('rechecks the next target after reconciling a lost response and rejects changed contents', async () => {
  const plan = await preview()
  interrupted = true
  beforeRequest = async (path, method) => {
    if (method === 'GET' && path === '/aigc/storyboard/1' && deletes.length === 1) {
      boards.find(board => board.id === 2)!.storyboardName = 'new user content'
    }
  }
  expect(await apply(plan)).toMatchObject({ status: 'partial', items: [
    { storyboard_id: 1, status: 'deleted', verified_readback: true },
    { storyboard_id: 2, status: 'stale', verified_readback: false },
  ] })
  expect(deletes).toEqual(['/aigc/storyboard/1'])
})

it.each([
  { name: 'an envelope without data', response: () => new Response(JSON.stringify({ code: 200, msg: '操作成功' })), readback: {} },
  { name: 'HTTP 404', response: () => new Response('Not Found', { status: 404 }), readback: { readback: 'project_inventory' } },
  { name: 'a refusal code', response: () => new Response(JSON.stringify({ code: 500, msg: '分镜不存在' })),
    readback: { readback: 'project_inventory', card_read_error: { code: 'CONTRACT_CHANGED' } } },
])('confirms each sent deletion whose card read returns $name and goes on with the batch', async ({ response, readback }) => {
  missingCard = response
  const plan = await preview()
  expect(await apply(plan)).toMatchObject({ status: 'deleted', items: [
    { storyboard_id: 1, status: 'deleted', verified_readback: true, ...readback },
    { storyboard_id: 2, status: 'deleted', verified_readback: true, ...readback },
  ] })
  expect(deletes).toEqual(['/aigc/storyboard/1', '/aigc/storyboard/2'])
  expect(await apply(plan)).toMatchObject({ status: 'deleted', replayed: true, items: [
    { storyboard_id: 1, status: 'deleted', verified_readback: true, earlier_attempt: true, ...readback },
    { storyboard_id: 2, status: 'deleted', verified_readback: true, earlier_attempt: true, ...readback },
  ] })
  expect(deletes).toHaveLength(2)
})

it.each([
  { card: { storyboardName: '旧测试1' }, present: 'storyboardName' },
  { card: {}, present: 'none' },
])('names the unreadable card fields (present: $present) and stops at a card the project inventory still lists', async ({ card, present }) => {
  retainDeleted = true
  const plan = await preview()
  boardOverride = id => deletes.length > 0 ? card : boards.find(board => board.id === id) ?? null
  const result = await apply(plan)
  expect(deletes).toEqual(['/aigc/storyboard/1'])
  expect(result).toMatchObject({ status: 'partial', items: [
    { storyboard_id: 1, status: 'still_present', verified_readback: false, readback: 'project_inventory',
      card_read_error: { code: 'CONTRACT_CHANGED',
        detail: `Storyboard 1 readback: id, scriptId missing or not matching; fields present: ${present}` } },
    { storyboard_id: 2, status: 'not_attempted' },
  ] })
})

it('leaves a sent deletion unknown when neither the card nor the project inventory can be read', async () => {
  missingCard = () => new Response('Not Found', { status: 404 })
  inventoryOverride = { rows: [] }
  const plan = await preview()
  const result = await apply(plan)
  expect(deletes).toEqual(['/aigc/storyboard/1'])
  expect(result).toMatchObject({ status: 'partial', items: [
    { storyboard_id: 1, status: 'unknown', verified_readback: false, error_detail: 'HTTP 404',
      inventory_error_detail: 'Project inventory pagination is incomplete or changed; read the inventory again' },
    { storyboard_id: 2, status: 'not_attempted' },
  ] })
})

/** Record a reviewed plan's claim as a first apply that was lost before it sent any card's deletion. */
async function recordLostPlan(plan: Record<string, unknown>): Promise<void> {
  const key = String(plan.fingerprint)
  await ledger.begin({ idempotencyKey: key, method: 'storyboard_remove', scriptId: 2708, requestSha256: `sha256:${key}` })
}
/** The cards the project inventory lists now. */
const listedIds = async (): Promise<number[]> => {
  const response = await client.request({ method: 'GET', path: '/aigc/storyboard/list?scriptId=2708&pageNum=1&pageSize=100' })
  return ((response.data as { rows: Record<string, unknown>[] }).rows).map(card => Number(card.id))
}

it('deletes every card of a batch whose first call was lost before sending, when it is retried with the same key', async () => {
  boards.push({ ...boards[0]!, id: 3, storyboardName: '保留的卡' })
  const plan = await preview()
  await recordLostPlan(plan)
  expect(await listedIds()).toEqual([1, 2, 3])
  const result = await apply(plan)
  expect(result).toMatchObject({ status: 'deleted', replayed: true, items: [
    { storyboard_id: 1, status: 'deleted', response_status: 'accepted', verified_readback: true },
    { storyboard_id: 2, status: 'deleted', response_status: 'accepted', verified_readback: true },
  ], inventory_check: { status: 'consistent', listed_before: 3, listed_after: 1, deleted: 2 } })
  expect((result.items as Record<string, unknown>[]).some(item => 'earlier_attempt' in item)).toBe(false)
  expect(deletes).toEqual(['/aigc/storyboard/1', '/aigc/storyboard/2'])
  expect(await listedIds()).toEqual([3])
})

it('finishes the same batch when an unchanged preview gives the lost plan its key again', async () => {
  const first = await preview()
  await recordLostPlan(first)
  const second = await preview()
  expect(second.fingerprint).toBe(first.fingerprint)
  expect(await apply(second)).toMatchObject({ status: 'deleted', replayed: true })
  expect(deletes).toEqual(['/aigc/storyboard/1', '/aigc/storyboard/2'])
})

it('reports the targets\' episodes exactly as many cards shorter as it deleted', async () => {
  boards = [1, 2, 3, 4].map(id => ({ ...boards[0]!, id, episodeId: id === 4 ? 12 : 11 }))
  const plan = await preview()
  expect(await apply(plan)).toMatchObject({ status: 'deleted', replayed: false,
    inventory_check: { status: 'consistent', listed_before: 3, listed_after: 1, deleted: 2 } })
  expect(await listedIds()).toEqual([3, 4])
})

it('names a card that appears in the same episode during the deletion with its creation time and creator', async () => {
  const plan = await preview()
  beforeRequest = async (path, method) => {
    if (method === 'DELETE' && path === '/aigc/storyboard/2') {
      boards.push({ id: 9, scriptId: 2708, episodeId: null, storyboardName: '', createTime: '2026-12-08 10:35:12', createBy: 'jubian-user' })
    }
  }
  const result = await apply(plan)
  expect(result).toMatchObject({ status: 'deleted', inventory_check: { status: 'consistent', listed_before: 2, listed_after: 1, deleted: 2,
    created_after_delete: [{ storyboard_id: 9, episode_id: null, created_at: '2026-12-08 10:35:12', created_by: 'jubian-user' }] } })
  expect(result.next).toContain('created_after_delete 里的卡是这次删除开始之后才出现的新卡')
})

it('flags a deleted card that the project inventory still lists', async () => {
  const plan = await preview()
  retainDeleted = true
  boardOverride = id => deletes.includes(`/aigc/storyboard/${id}`) ? null : boards.find(board => board.id === id) ?? null
  expect(await apply(plan)).toMatchObject({ status: 'deleted',
    inventory_check: { status: 'inconsistent', listed_before: 2, listed_after: 2, deleted: 2, still_listed: [1, 2] } })
})

it('reports the inventory check as unavailable when the project inventory cannot be read', async () => {
  inventoryOverride = { rows: [] }
  const plan = await preview()
  expect(await apply(plan)).toMatchObject({ status: 'deleted', inventory_check: { status: 'unavailable',
    error_detail: 'Project inventory pagination is incomplete or changed; read the inventory again' } })
})

it('names each unfinished task with its kind, status and creation time when active generation blocks deletion', async () => {
  linked = [
    { id: 77, taskType: 1, status: 'completed', createTime: '2026-12-08 09:00:00',
      subTaskList: [{ id: 78, status: 'running', createTime: '2026-12-08 09:00:05' }, { id: 79, status: 'completed' }] },
    { id: 80, taskType: 20, status: 'processing', createTime: '2026-12-08 09:10:00' },
    { id: 81, taskType: 10, status: 'completed' },
  ]
  const plan = await preview({ include_generated_media: true })
  const blocking = [
    { id: 78, kind: 'video generation', status: 'running', created_at: '2026-12-08 09:00:05', parent_id: 77 },
    { id: 80, kind: 'upscale', status: 'processing', created_at: '2026-12-08 09:10:00' },
  ]
  expect(plan).toMatchObject({ active_tasks: [{ storyboard_id: 1, tasks: blocking }, { storyboard_id: 2, tasks: blocking }] })
  expect(plan.next).toContain('active_tasks 列出每张卡还没结束的任务')
  await expect(apply(plan)).rejects.toThrow('Card 1 has active generation: child 78 of task 77 (video generation, provider status "running", '
    + 'created 2026-12-08 09:00:05), task 80 (upscale, provider status "processing", created 2026-12-08 09:10:00). '
    + 'Its isGenerate flag is not the reason: 剧变 stores 1 on every card.')
  expect(deletes).toEqual([])
})

it('names a task of an unlisted type by its number and an unknown creation time', async () => {
  linked = [{ id: 82, taskType: 30, status: 'queued' }, { id: 83, status: 'waiting' }]
  const plan = await preview({ include_generated_media: true })
  const tasks = [
    { id: 82, kind: 'type 30', status: 'queued', created_at: null }, { id: 83, kind: 'unknown type', status: 'waiting', created_at: null },
  ]
  expect(plan.active_tasks).toEqual([{ storyboard_id: 1, tasks }, { storyboard_id: 2, tasks }])
  await expect(apply(plan)).rejects.toThrow('task 82 (type 30, provider status "queued", created unknown)')
})

it('reads back every card an earlier call sent a request for, even after a card that stops the batch', async () => {
  const plan = await preview()
  await recordPlan(plan)
  const key = String(plan.fingerprint)
  const second = (plan.targets as Record<string, unknown>[])[1]!
  await ledger.begin({ idempotencyKey: `${key}:2`, method: 'storyboard_remove', scriptId: 2708,
    requestSha256: bodyHash({ storyboard_id: 2, script_id: 2708, snapshot_hash: second.snapshot_hash }) })
  boards = boards.filter(board => board.id !== 2)
  expect(await apply(plan)).toMatchObject({ status: 'partial', replayed: true, items: [
    { storyboard_id: 1, status: 'still_present', earlier_attempt: true },
    { storyboard_id: 2, status: 'deleted', verified_readback: true, earlier_attempt: true },
  ] })
  expect(deletes).toEqual([])
})
