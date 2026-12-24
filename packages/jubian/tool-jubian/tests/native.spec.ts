import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { execFileSync, spawnSync } from 'node:child_process'
import { transport } from './fixtures/reference-transport.ts'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { storyboardEditMethod } from '../src/storyboard-edit.ts'
import { JubianClient, JubianError, JubianLedger, readProjectBudget, updateEpisodeVideoBudget } from '@deepseek-ai/dsh-jubian'
import { storyboardMethod } from '../src/methods.ts'
import { encodeVoiceSlot, stableSha256, submissionSemantics } from '@deepseek-ai/dsh-jubian-api'
import type { NativeVideoPreview } from '@deepseek-ai/dsh-jubian-api'
import { createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions/types'
import { assertPaidVideoIntent, captureEpisodeContext, paidVideoIntent, recordActionTurn, type VideoPaymentTarget } from '../src/video-intent.ts'
import { bodyHash } from '../src/write.ts'
import { increasedVideoEstimate, noteVideoEstimate, videoEstimate } from '../src/video-quote.ts'
import { generatedVoice } from '../src/generated-voice.ts'
import * as uploads from '../src/reference.ts'
import * as episodeReads from '../src/episode-delivery.ts'
import { assertNewNativeDispatchAllowed, paymentTarget, positiveInteger, prepareVideoMethod, reconcileRecordedVideo, recoverVideoSubmission,
  planFreshVideoVoices, readVideoBatchPreviews, recordedBudgetEpisode, resolveVideoBatchOptions, selectAssetsMethod,
  submitVideoBatchMethod, submitVideoMethod, unusedCanvasPlaceholders, validateProjectBinding } from '../src/native.ts'

const previewReadErrors = vi.hoisted(() => new Map<string, Error>())
vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  return { ...actual, async readFile(...args: Parameters<typeof actual.readFile>) {
    const failure = typeof args[0] === 'string' ? previewReadErrors.get(args[0]) : undefined
    if (failure !== undefined) throw failure
    return await actual.readFile(...args)
  } }
})

it('checks provider episode identity against named packs before matching operator scope', () => {
  const path = join(tmpdir(), 'demo', 'video_tasks', 'pack', 'preview.json')
  const target = (payload: Record<string, unknown>) => paymentTarget(path,
    { scriptId: 12, storyboardId: 34, idempotencyKey: 'sample', payload } as NativeVideoPreview)
  for (const storyboardName of ['EP08-P02', '第8集-分镜2', '第8集第2镜', 'EP08-P02-v4', 'EP08-r2-P2',
    'ep8_V3_p02', 'EP08_P2_R2']) {
    expect(target({ storyboardName, episodeCount: 8 })).toMatchObject({ episode: 8, pack: 2 })
  }
  for (const storyboardName of ['EP08-PV1', 'EP08-v2-P1-r3', 'EP08-P2-v0', 'EP08-P02-v2-EP09', 'EP08-P02-去字幕',
    'EP08-P00-v2', 'EP08-P9999999999999999999-r3', 'EP0-v2-P1', '备注 EP08-P02-v2']) {
    expect(target({ storyboardName, episodeCount: 8 })).toMatchObject({ episode: null })
  }
  expect(target({ modelConfig: JSON.stringify({ modelId: 'demo', resolution: '480p' }) }).model)
    .toEqual({ modelId: 'demo', resolution: '480p' })
  expect(target({ storyboardName: 'EP08-P02', episodeCount: 7 })).toMatchObject({ episode: 8, pack: 2 })
  expect(target({ storyboardName: '院子', episodeCount: 8 })).toMatchObject({ episode: null })
  const plain = { storyboardName: '分镜1', episodeId: 8888, episodeCount: 17, scriptName: '样例' }
  expect(target(plain)).toMatchObject({ episode: 17, scriptName: '样例' })
  expect(target(plain).pack).toBeUndefined()
  expect(target({ ...plain, episodeId: null }).episode).toBeNull()
  expect(target({ ...plain, episodeCount: null }).episode).toBeNull()
  expect(target({})).toMatchObject({ episode: null })
})

const URL_LEAD = 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/lead.jpg'
const URL_GUEST = 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/guest.jpg'
const PROMPT = '雨夜街头 @[陆沉舟](lead) 与 @[苏晚](guest)'

const MODEL_CONFIG = { platformId: 'YU_DIAN', modelId: 'doubao-seedance-2-0-260128', standardId: 11, genType: 3,
  modelGenerationTypeId: 7, videoStandardId: 91, duration: 8, ratio: '9:16', resolution: '720p', genNum: 1,
  materialList: [], backupModelList: [], prompt: PROMPT }

const MATERIALS = [
  { assetId: 'asset-lead', materialAssetId: 81285, fileName: '陆沉舟｜西装', materialKey: 'lead',
    materialType: 'image', materialUrl: URL_LEAD, sortOrder: 1 },
  { assetId: 'asset-guest', materialAssetId: 83670, fileName: '苏晚｜风衣', materialKey: 'guest',
    materialType: 'image', materialUrl: URL_GUEST, sortOrder: 2 },
]

const STORYBOARD = { id: 916953, scriptId: 2708, isGenerate: 1, storyboardName: '第1集-分镜1',
  modelConfig: JSON.stringify(MODEL_CONFIG), storyboardMaterialList: MATERIALS }

const ASSETS: Record<string, Record<string, unknown>> = {
  81285: { id: 81285, scriptId: 2708, assetUrl: URL_LEAD, name: '陆沉舟｜西装' },
  83670: { id: 83670, scriptId: 2708, assetUrl: URL_GUEST, name: '苏晚｜风衣' },
}

const SUBJECT_ROWS = [
  { id: 1, assetId: 81285, scriptId: 2708, hsAssetId: 'asset-lead', assetUrl: URL_LEAD,
    assetName: '陆沉舟｜西装', hsAssetStatus: 'Active', isUsed: 1 },
  { id: 2, assetId: 83670, scriptId: 2708, hsAssetId: 'asset-guest', assetUrl: URL_GUEST,
    assetName: '苏晚｜风衣', hsAssetStatus: 'Active', isUsed: 1 },
]

const CATALOGUE = [{ id: 11, standardId: 11, modelId: 'doubao-seedance-2-0-260128', platformId: 'YU_DIAN',
  duration: 8, genNum: 1, genTypes: [{ id: 7, type: 3 }],
  videoStandards: [{ id: 91, ratio: '9:16', resolution: '720p', genNum: 1 }] }]

/** The child a real storyboard PUT produces: the payload's own materials, translated by the server. */
function childOf(payload: Record<string, unknown>, overrides: Record<string, unknown> = {}):
Record<string, unknown> {
  return { id: 972949, aigcVideoTaskId: 335343, storyboardId: 916953, taskStatus: 'submit',
    imageMaterials: payload.storyboardMaterialList, modelConfig: payload.modelConfig, ...overrides }
}

/** The child the provider would hold for the last saved storyboard, as a replay finds it. */
function savedChild(provider: { storyboard: Record<string, unknown> }): Record<string, unknown> {
  return childOf({ storyboardMaterialList: provider.storyboard.storyboardMaterialList,
    modelConfig: provider.storyboard.modelConfig })
}

interface FakeProvider {
  calls: { method: string; path: string; body?: Record<string, unknown> }[]
  storyboard: Record<string, unknown>
  storyboards?: Record<string, Record<string, unknown>>
  tasks: Record<string, unknown>[]
  subtasks: Record<string, Record<string, unknown>[]>
  /** What the single PUT does besides answering: create a task, fail, or nothing. */
  onPut?: (payload: Record<string, unknown>) => void | Promise<void>
  putResponse?: (payload: Record<string, unknown>) => Response
  onTaskList?: () => void | Promise<void>
  onTaskRead?: (path: string) => void | Promise<void>
  taskPage?: (page: number) => unknown
  subtaskPage?: (taskId: string, page: number) => unknown
  subjectPage?: (page: number) => unknown
  rawSubjectPage?: (page: number) => unknown
  rawTaskPage?: (page: number) => unknown
  rawCatalogue?: unknown
  assets?: Record<string, unknown>
  parentFailureCode?: number
  modelFailureCode?: number
}

/** A client whose transport serves one in-memory project and records every call. */
function transportFor(provider: FakeProvider): typeof fetch {
  return async (url: string | URL | Request, init?: RequestInit) => {
    const path = (url as URL).toString().replace('https://web.jubianai.net/prod-api', '')
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined
    const method = String(init?.method)
    provider.calls.push({ method, path, ...(body === undefined ? {} : { body }) })
    const answer = (data: unknown): Response => new Response(JSON.stringify({ code: 200, data }), { status: 200 })
    if (path.startsWith('/aigc/storyboard/') && method === 'GET') {
      return answer(provider.storyboards?.[path.split('/').pop() ?? ''] ?? provider.storyboard)
    }
    if (path === '/aigc/storyboard' && method === 'PUT') {
      const payload = body ?? {}
      // The provider stores 1 on every storyboard it holds, whatever the PUT body carried.
      const saved = { ...(provider.storyboards?.[String(payload.id)] ?? provider.storyboard),
        ...payload, isGenerate: 1 }
      provider.storyboard = saved
      if (provider.storyboards) provider.storyboards[String(payload.id)] = saved
      await provider.onPut?.(payload)
      return provider.putResponse?.(payload) ?? answer(null)
    }
    if (path.startsWith('/aigc/asset/') && method === 'GET') {
      if (provider.parentFailureCode !== undefined) {
        return new Response(JSON.stringify({ code: provider.parentFailureCode, msg: 'private provider detail' }),
          { status: 200 })
      }
      return answer((provider.assets ?? ASSETS)[path.split('/').pop() ?? ''] ?? null)
    }
    if (path.startsWith('/aigc/material/list')) {
      if (provider.rawSubjectPage) return new Response(JSON.stringify(provider.rawSubjectPage(Number(new URL(`https://example.test${path}`).searchParams.get('pageNum')))), { status: 200 })
      if (provider.subjectPage) return answer(provider.subjectPage(Number(new URL(`https://example.test${path}`).searchParams.get('pageNum'))))
      return answer({ total: SUBJECT_ROWS.length, rows: SUBJECT_ROWS })
    }
    if (path.startsWith('/model/charge/getSelectList')) {
      if (provider.rawCatalogue !== undefined) return new Response(JSON.stringify(provider.rawCatalogue), { status: 200 })
      if (provider.modelFailureCode !== undefined) {
        return new Response(JSON.stringify({ code: provider.modelFailureCode, msg: 'private provider detail' }),
          { status: 200 })
      }
      return answer(CATALOGUE)
    }
    if (path.startsWith('/admin/aigc/video/task/list')) {
      await provider.onTaskList?.()
      await provider.onTaskRead?.(path)
      const query = new URL(`https://example.test${path}`).searchParams
      const page = Number(query.get('pageNum') ?? 1)
      const size = Number(query.get('pageSize') ?? 100)
      if (provider.rawTaskPage) return new Response(JSON.stringify(provider.rawTaskPage(page)), { status: 200 })
      if (provider.taskPage) return answer(provider.taskPage(page))
      return answer({ total: provider.tasks.length, rows: provider.tasks.slice((page - 1) * size, page * size) })
    }
    if (path.startsWith('/admin/aigc/video/task/sub/list')) {
      await provider.onTaskRead?.(path)
      const taskId = String(body?.aigcVideoTaskId)
      const query = new URL(`https://example.test${path}`).searchParams
      const page = Number(query.get('pageNum') ?? 1)
      const size = Number(query.get('pageSize') ?? 100)
      if (provider.subtaskPage) return answer(provider.subtaskPage(taskId, page))
      const rows = provider.subtasks[taskId] ?? []
      return answer({ total: rows.length, rows: rows.slice((page - 1) * size, page * size) })
    }
    if (path.startsWith('/admin/aigc/video/task/') && method === 'GET') {
      await provider.onTaskRead?.(path)
      const id = path.split('/').pop()
      return answer(provider.tasks.find(task => String(task.id) === id) ?? null)
    }
    return new Response(JSON.stringify({ code: 404, msg: 'unknown' }), { status: 404 })
  }
}

function clientFor(provider: FakeProvider): JubianClient {
  return new JubianClient({ credential: async () => 'token', fetch: transportFor(provider) })
}

async function localClientFor(provider: FakeProvider): Promise<{ client: JubianClient; baseUrl: string; close: () => Promise<void> }> {
  const transport = transportFor(provider)
  const errors: unknown[] = []
  const serve = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    try {
      request.setEncoding('utf8')
      let body = ''
      for await (const chunk of request) {
        if (typeof chunk !== 'string') throw new TypeError('Invalid request body')
        body += chunk
      }
      if (request.method === undefined) throw new TypeError('Missing request method')
      const result = await transport('https://web.jubianai.net/prod-api' + (request.url ?? ''),
        { method: request.method, ...(body ? { body } : {}) })
      response.writeHead(result.status, { 'Content-Type': 'application/json' })
      response.end(await result.text())
    } catch (error) {
      errors.push(error)
      response.writeHead(500)
      response.end()
    }
  }
  const server = createServer((request, response) => { void serve(request, response) })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() })
  })
  const port = (server.address() as AddressInfo).port
  const baseUrl = `http://127.0.0.1:${port}`
  return { client: new JubianClient({ credential: async () => 'test-token', baseUrl }), baseUrl,
    close: async () => {
      await new Promise<void>((resolve, reject) => server.close((error) => {
        if (error) reject(error)
        else resolve()
      }))
      if (errors.length) throw new AggregateError(errors, 'Local provider fixture failed')
    } }
}

let root: string
let ledger: JubianLedger
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'jubian-native-'))
  const ledgerRoot = join(root, 'ledger')
  await mkdir(ledgerRoot)
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({ version: 1, projects: {
    '2708': { limit: '1000', unit: 'CNY', estimates: { storyboard_native_submit: '1' } },
  } }))
  ledger = new JubianLedger({ root: ledgerRoot })
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** Create one project directory the flows accept as a bound project. */
async function project(scriptId = 2708, name = 'project'): Promise<string> {
  const directory = join(root, name)
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId }), 'utf8')
  return directory
}

const putCalls = (provider: FakeProvider): typeof provider.calls =>
  provider.calls.filter(call => call.method === 'PUT')

it.each(['formal', 'candidate'] as const)('sends only the current %s serial episode and reconciles an already paid later episode by its original key', async (mode) => {
  const canonicalDirectory = await realpath(await project()), ctx = new Context()
  const directory = join(root, 'serial-project-alias')
  await symlink(canonicalDirectory, directory, 'junction')
  const id = SessionId('serial-video-owner')
  const header = { ...Session.create(id).header, cwd: directory }
  let session = Session.create(id, [], header)
  let intent: ReturnType<typeof paidVideoIntent.stateSchema.parse> = paidVideoIntent.init(header, SessionLogOffset(0))
  const operator: Agent = { id, ctx, get session() { return session }, options: {}, status: 'idle',
    get model(): never { throw new Error('unused model') },
    inbox: { nextStep: [], nextTurn: [], clear: vi.fn(), append: vi.fn(), prepend: vi.fn(), replace: vi.fn(),
      remove: vi.fn(), splice: vi.fn() },
    send: vi.fn(), followup: vi.fn(), steer: vi.fn(), inject: vi.fn(), cancel: vi.fn(), whenIdle: async () => {},
    runMaintenance: task => task(new AbortController().signal) }
  const projection = { stateOf: () => intent }
  const assertIntent = (target: VideoPaymentTarget) => assertPaidVideoIntent(ctx, projection, operator, target, ledger.root)
  const instruct = (text: string) => {
    const event = session.append('user/message', createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text }],
    }), { surfaceOp: 'append' })
    intent = paidVideoIntent.apply(intent, event)
    captureEpisodeContext(ledger.root, operator.id, intent)
    recordActionTurn(ledger.root, operator.id, intent)
  }
  const cards = [[11, 1], [12, 1], [12, 2], [13, 1]].map(([episode, pack], index) => ({
    ...STORYBOARD, id: 916953 + index, storyboardName: `第${episode}集-分镜${pack}`,
  }))
  const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {},
    storyboards: Object.fromEntries(cards.map(card => [String(card.id), card])) }
  const client = clientFor(provider)
  const previews = await Promise.all(cards.map(async (card) => {
    const preview = await prepareVideoMethod(client, ledger, { storyboard_id: card.id, project_dir: directory })
    return { preview_path: String(preview.preview_path), idempotency_key: String(preview.idempotencyKey) }
  }))
  const [first, oldLater, next, later] = previews
  if (!first || !oldLater || !next || !later) throw new Error('Missing episode test previews')
  const submit = (args: typeof first) => submitVideoMethod(client, ledger, args,
    undefined, false, undefined, undefined, undefined, assertIntent)
  const submitBatch = (items: typeof previews) => submitVideoBatchMethod(client, ledger, { items },
    undefined, undefined, undefined, undefined, assertIntent)

  instruct('生成第11至15集')
  await expect(submit(oldLater)).resolves.toMatchObject({ put_sent: true })

  const handoff = mode === 'candidate' ? '每集候选完成归档后做下一集' : '按11、12、13、14、15逐集交付'
  await writeFile(join(directory, 'project_config.json'), JSON.stringify({
    jubian_script_id: 2708, project_bible: { title: '裴总，你女儿长了乌鸦嘴' },
  }))
  instruct('给《裴总，你女儿长了乌鸦嘴》第11至15集生成视频，剧变项目2708。' + handoff + '。')
  await expect(submit(next)).rejects.toThrow('第11集')
  await expect(submitBatch([first, later])).rejects.toThrow('第11集')
  expect(await ledger.find(first.idempotency_key)).toBeUndefined()
  expect(await ledger.find(later.idempotency_key)).toBeUndefined()
  await expect(submit(oldLater)).resolves.toMatchObject({ replayed: true, put_sent: false })
  expect(putCalls(provider)).toHaveLength(1)
  await expect(submit(first)).resolves.toMatchObject({ put_sent: true })

  const file = join(directory, '视频', '第11集', '01_可交付视频', '第11集.mp4')
  const presentation = session.append('deliverables/presented', { turn: 1, callId: ToolCallId('present-11'), files: [{ path: file }] })
  intent = paidVideoIntent.apply(intent, presentation)
  const draft = join(directory, '视频', '第11集', '02_剪映草稿', '同版草稿')
  const receipt = join(directory, '视频', '第11集', '成片与草稿回执.json')
  const sha256 = 'a'.repeat(64)
  if (mode === 'candidate') {
    const callId = ToolCallId('stage-11')
    const args = { method: 'stage_delivery', project: directory, episode: 11 }
    const call = session.append('tool/call', { callId, name: 'drama_render', arguments: JSON.stringify(args), turn: 1, step: 1 })
    intent = paidVideoIntent.apply(intent, call)
    const content = [{ type: 'text' as const, text: JSON.stringify({ ...args, episode: '11', ok: true,
      delivery_package: { status: 'candidate', video: file, draft, receipt, sha256 } }) }]
    const result = session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({ callId, isError: false, content }) },
      { surfaceOp: 'append' })
    intent = paidVideoIntent.apply(intent, result)
  }
  await expect(submit(next)).rejects.toThrow('第11集')
  expect(await ledger.find(next.idempotency_key)).toBeUndefined()
  expect(putCalls(provider)).toHaveLength(2)

  session = Session.create(id, session.snapshotEvents(), header)
  intent = session.snapshotEvents().reduce<typeof intent>((current, event) => paidVideoIntent.apply(current, event),
    paidVideoIntent.init(header, SessionLogOffset(0)))
  ctx.on('jubian/verify-serial-video-delivery', async (request) => {
    const accepted = mode === 'candidate' ? request.archive?.project === directory && request.archive?.sha256 === sha256
      && request.archive.draft === draft && request.archive.receipt === receipt : request.archive === undefined
    return accepted && request.session === session && request.projectDir === canonicalDirectory && request.scriptId === 2708
      && request.episode === 11 && request.file === file ? true : undefined
  })
  await expect(submit(next)).resolves.toMatchObject({ put_sent: true })
  await expect(submit(later)).rejects.toThrow('第12集')
  expect(putCalls(provider).map(call => call.body?.id)).toEqual([916954, 916953, 916955])
})

describe('selection-only save', () => {
  const selections = [{ material_key: 'lead', asset_id: 81285 }, { material_key: 'guest', asset_id: 83670 }]
  it('keeps a renamed look blocked until both saved image lists bind its registered parent', async () => {
    const rows = SUBJECT_ROWS.map((row, index) => ({ ...row, assetType: 1,
      assetName: index ? '角色甲-居家西装-浅色' : '角色甲-居家西装-深色' }))
    const original = [{ ...MATERIALS[0]!, fileName: rows[0]!.assetName }]
    const prompt = '@[角色甲-居家西装-浅色](lead) 坐在窗前。'
    const saved = { ...MODEL_CONFIG, prompt: prompt.replace('浅色', '深色'), materialList: original }
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {},
      storyboard: { ...STORYBOARD, storyboardMaterialList: original,
        modelConfig: JSON.stringify(saved) },
      subjectPage: () => ({ total: rows.length, rows }) }
    const client = clientFor(provider)
    const args = { storyboard_id: 916953, project_dir: await project() }
    const limits = { concurrency: 1, maxItems: 1 }
    const edit = await storyboardEditMethod(client, ledger, { method: 'edit_preview',
      ...args, script_id: 2708, changes: { prompt } }, limits)
    expect(edit.status).toBe('needs_reselect')
    expect(putCalls(provider)).toHaveLength(0)
    expect(await storyboardEditMethod(client, ledger, { method: 'edit_apply', project_dir: args.project_dir,
      script_id: 2708, preview_path: String(edit.preview_path), idempotency_key: String(edit.fingerprint) }, limits))
      .toMatchObject({ status: 'needs_reselect', items: [{ verified_readback: true }] })
    const select = (asset_id: number) => selectAssetsMethod(client, ledger, {
      storyboard_id: args.storyboard_id, selections: [{ material_key: 'lead', asset_id }],
    })
    await expect(prepareVideoMethod(client, ledger, args)).rejects.toThrow('服装标记')
    await expect(select(81285)).rejects.toThrow('服装标记')
    expect(putCalls(provider)).toHaveLength(1)
    provider.subjectPage = () => ({ total: 1, rows: [rows[0]] })
    await expect(prepareVideoMethod(client, ledger, args)).rejects.toThrow('素材标记已修改')
    provider.subjectPage = () => ({ total: rows.length, rows })
    expect(await select(83670)).toMatchObject({ status: 'applied', paid_requests: 0,
      verification: { source_matches: { storyboardMaterialList: true, 'modelConfig.materialList': true } },
      verified_readback: [{ materialKey: 'lead', materialAssetId: '83670' }] })
    expect(await select(83670)).toMatchObject({ status: 'already_applied' })
    expect(await prepareVideoMethod(client, ledger, args)).toMatchObject({
      assetSummary: { orderedAssets: [{ materialKey: 'lead', materialAssetId: 83670 }] },
    })
    expect(putCalls(provider).map(call => call.body?.isGenerate)).toEqual([0, 0])
  })

  it('keeps a first-match choice off the card until its look is corroborated and preserves the saved choice on retry', async () => {
    const rows = SUBJECT_ROWS.map((row, index) => ({ ...row, assetName: index ? '全剧｜角色｜角色甲·家居版' : '全剧｜角色｜角色甲·晚装版' }))
    const card = { ...STORYBOARD, storyboardMaterialList: [], modelConfig: { ...MODEL_CONFIG, prompt: '@[角色甲](lead)' } }
    const previous = { ...card, id: 916952, storyboardMaterialList: [MATERIALS[0]] }
    const provider: FakeProvider = { calls: [], storyboard: card, tasks: [], subtasks: {},
      storyboards: { '916952': previous, '916953': card }, subjectPage: () => ({ total: rows.length, rows }) }
    const args = { storyboard_id: 916953, idempotency_key: 'costume', selections: [{ material_key: 'lead', asset_id: 83670 }] }
    await expect(selectAssetsMethod(clientFor(provider), ledger, { ...args, continuity_storyboard_id: 916952 })).rejects.toThrow('81285')
    expect(putCalls(provider)).toHaveLength(0)
    const pending = await selectAssetsMethod(clientFor(provider), ledger, args)
    expect(pending).toMatchObject({ applied: false, status: 'costume_review_required',
      costume_review: { status: 'needs_review' }, paid_requests: 0 })
    expect(putCalls(provider)).toHaveLength(0)
    await expect(prepareVideoMethod(clientFor(provider), ledger,
      { storyboard_id: args.storyboard_id, project_dir: await project() })).rejects.toThrow()
    const corrected = { ...args, selections: [{ material_key: 'lead', asset_id: 81285 }] }
    const saved = await selectAssetsMethod(clientFor(provider), ledger, { ...corrected, continuity_storyboard_id: 916952 })
    expect(saved).toMatchObject({ status: 'applied', paid_requests: 0 })
    expect(await selectAssetsMethod(clientFor(provider), ledger, corrected)).toMatchObject({ status: 'already_applied' })
    expect(putCalls(provider)).toHaveLength(1)
    expect(putCalls(provider)[0]?.body?.isGenerate).toBe(0)
  })
  it('derives a repeatable free selection key without authorizing generation', async () => {
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {},
      storyboard: { ...STORYBOARD, storyboardMaterialList: [MATERIALS[1]!, MATERIALS[0]!] } }
    const input = { storyboard_id: 916953, selections }
    expect(await selectAssetsMethod(clientFor(provider), ledger, input)).toMatchObject({ status: 'applied', paid_requests: 0 })
    expect(await selectAssetsMethod(clientFor(provider), ledger, input)).toMatchObject({ status: 'already_applied' })
    expect(putCalls(provider)).toHaveLength(1)
    expect(putCalls(provider)[0]?.body?.isGenerate).toBe(0)
  })

  it('refuses an empty serialized selection before any PUT', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    await expect(selectAssetsMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, selections: [] })).rejects.toThrow(/idempotency_key/)
    expect(provider.calls).toHaveLength(0)
    await expect(selectAssetsMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, idempotency_key: 'empty', selections: [] })).rejects.toThrow()
    expect(putCalls(provider)).toEqual([])
  })

  it('leaves an existing audio-only card in its saved mode when no image is selected', async () => {
    const audio = { materialType: 'audio', materialKey: 'old-voice', sortOrder: 1,
      materialUrl: 'https://assets.example.test/original.wav' }
    const config = { ...MODEL_CONFIG, platformId: 'FZ_HUAN_CHANG', modelId: 'doubao-seedance-2.5',
      genType: 4, materialList: [audio], prompt: '声音参考：@[旧声线](old-voice)' }
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {},
      storyboard: { ...STORYBOARD, modelConfig: JSON.stringify(config), storyboardMaterialList: [audio] } }
    expect(await selectAssetsMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, idempotency_key: 'retain-voice', selections: [] }))
      .toMatchObject({ status: 'already_applied', applied: false })
    expect(putCalls(provider)).toEqual([])
  })

  it('audits preexisting related tasks and reports a newly created task as a billing violation', async () => {
    const provider: FakeProvider = { calls: [], tasks: [{ id: 1, scriptId: 2708, storyboardId: 999999 },
      { id: 2, scriptId: 2708, storyboardId: 916953 }], subtasks: {},
    storyboard: { ...STORYBOARD, storyboardMaterialList: [MATERIALS[1]!,
      { ...MATERIALS[0]!, assetId: 'stale-lead' }] } }
    provider.onPut = () => { provider.tasks.push({ id: 3, scriptId: 2708, storyboardId: 916953 }) }
    expect(await selectAssetsMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, idempotency_key: 'free-selection', selections }))
      .toMatchObject({ status: 'billing_safety_violation', applied: true, paid_requests: 0 })
    expect(putCalls(provider)).toHaveLength(1)
    expect(putCalls(provider)[0]!.body).toMatchObject({ isGenerate: 0 })
  })

  it('checks saved keyed fields and reads inline model config after selection', async () => {
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {},
      storyboard: { ...STORYBOARD, modelConfig: MODEL_CONFIG, storyboardMaterialList: [MATERIALS[1]!,
        { ...MATERIALS[0]!, assetId: 'stale-lead' }] } }
    provider.onPut = () => {
      if (typeof provider.storyboard.modelConfig === 'string') {
        provider.storyboard.modelConfig = JSON.parse(provider.storyboard.modelConfig)
      }
    }
    expect(await selectAssetsMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, idempotency_key: 'inline-selection', selections })).toMatchObject({ status: 'applied' })
    expect(await selectAssetsMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, idempotency_key: 'already-selection', selections }))
      .toMatchObject({ status: 'already_applied', applied: false })
    expect(putCalls(provider)).toHaveLength(1)
    provider.storyboard = { ...STORYBOARD, storyboardMaterialList: [{ ...MATERIALS[0]!, assetId: 'stale-lead' }, MATERIALS[1]!] }
    provider.onPut = () => {
      provider.storyboard.storyboardMaterialList = [{ ...MATERIALS[0]!, materialUrl: 'https://example.test/wrong.jpg' }, MATERIALS[1]!]
    }
    await expect(selectAssetsMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, idempotency_key: 'broken-selection-readback', selections })).rejects.toThrow('POST_PUT_VERIFY_MISMATCH')
  })
})

describe('HappyWan subject routing', () => {
  const option = { modelId: 'happywan', platformId: 'JI_MENG', resolution: '480p', standardId: 17 }
  const route = { ...option, ratio: '9:16', genNum: 1, duration: 12 }
  const catalogue = { ...option, id: 17, genTypes: [{ type: 1, id: 52 }, { type: 3, id: 53 }],
    videoStandards: [{ resolution: '480p', ratio: '16:9', id: 77 }, { resolution: '480p', ratio: '9:16', id: 78 }] }
  const reference = { ...route, genType: 3, modelGenerationTypeId: 53, videoStandardId: 78 }
  const legacy = { ...route, genType: 1, videoStandardId: 17 }
  const args = { storyboard_id: STORYBOARD.id, selections: [{ material_key: 'lead', asset_id: 81285 },
    { material_key: 'guest', asset_id: 83670 }], idempotency_key: 'select-happywan' }
  function providerFor(config: Record<string, unknown>, bound = true): FakeProvider {
    const materials = bound ? MATERIALS : []
    return { calls: [], tasks: [], subtasks: {}, rawCatalogue: { code: 200, data: [catalogue] },
      storyboard: { ...STORYBOARD, storyboardMaterialList: materials,
        modelConfig: JSON.stringify({ ...config, prompt: PROMPT, materialList: materials }) } }
  }
  it.each([legacy, { ...reference, videoStandardId: 17 }, { ...reference, modelGenerationTypeId: 52 }])(
    'repairs multi-image selectors without losing a binding or sending another write on replay: %j', async (saved) => {
      const provider = providerFor(saved)
      const client = clientFor(provider)
      expect(await selectAssetsMethod(client, ledger, args, option)).toMatchObject({
        status: 'applied', paid_requests: 0, verification: { matches: true },
        video_model_readback: { status: 'matches_session', actual: { genType: '3', modelGenerationTypeId: '53', videoStandardId: '78' } },
      })
      expect(await selectAssetsMethod(client, ledger, args, option)).toMatchObject({ status: 'already_applied' })
      const savedBody = putCalls(provider)[0]?.body
      expect(putCalls(provider)).toHaveLength(1)
      expect(savedBody).toMatchObject({ isGenerate: 0, storyboardMaterialList: MATERIALS })
      expect(JSON.parse(String(savedBody?.modelConfig))).toEqual({ ...reference, prompt: PROMPT, materialList: MATERIALS })
      expect(await prepareVideoMethod(client, ledger, { storyboard_id: STORYBOARD.id, project_dir: await project() }))
        .toMatchObject({ assetSummary: { count: 2 } })
    })

  it.each([legacy, { ...reference, videoStandardId: 17 }])('does not let a preview conceal stale card selectors: %j', async (saved) => {
    const provider = providerFor(saved)
    await expect(prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: STORYBOARD.id, project_dir: await project() }))
      .rejects.toThrow('select_assets')
    expect(putCalls(provider)).toHaveLength(0)
  })

  it('rejects a preview with a missing model list even when the top-level images and selectors are valid', async () => {
    const provider = providerFor(reference)
    provider.storyboard.modelConfig = { ...reference, prompt: PROMPT }
    await expect(prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: STORYBOARD.id, project_dir: await project() }))
      .rejects.toThrow('REFERENCE_BINDINGS_UNVERIFIED')
    expect(putCalls(provider)).toHaveLength(0)
  })

  it.each([{ ...legacy, modelGenerationTypeId: 52, videoStandardId: 78 },
    { ...legacy, ratio: '16:9', modelGenerationTypeId: 52, videoStandardId: 77 }])(
    'does not switch a complete existing multi-image card on re-selection: %j', async (saved) => {
      const provider = providerFor(saved)
      expect(await selectAssetsMethod(clientFor(provider), ledger, args, option)).toMatchObject({ status: 'already_applied' })
      expect(putCalls(provider)).toHaveLength(0)
      expect(await ledger.records()).toEqual([])
    })

  it('resolves both selector rows from one exact channel and does not reuse another channel’s IDs', async () => {
    const provider = providerFor(legacy)
    provider.rawCatalogue = { code: 200, data: [
      { ...catalogue, platformId: 'HH', id: 19 },
      { ...catalogue, id: undefined, genTypes: [{ type: 1, id: 71 }, { type: 3, id: 75 }],
        videoStandards: [{ resolution: '480p', ratio: '9:16', id: 79 }] },
    ] }
    await selectAssetsMethod(clientFor(provider), ledger, args, option)
    expect(provider.calls.filter(call => call.path === '/model/charge/getSelectList?taskType=1')).toHaveLength(1)
    expect(putCalls(provider)).toHaveLength(1)
    expect(JSON.parse(String(putCalls(provider)[0]?.body?.modelConfig))).toMatchObject({
      ...reference, modelGenerationTypeId: 75, videoStandardId: 79, materialList: MATERIALS,
    })
  })

  it.each([
    [{ ...catalogue, genTypes: [{ type: 1, id: 52 }] }],
    [{ ...catalogue, genTypes: [{ type: 3, id: 53 }] }],
    [{ ...catalogue, genTypes: [{ type: 1, id: 52 }, { type: 3, id: 52 }] }],
    [{ ...catalogue, genTypes: [{ type: 1, id: 52 }] }, { ...catalogue, id: 18, genTypes: [{ type: 3, id: 53 }] }],
    [{ ...catalogue, genTypes: [{ type: 1, id: 52 }] }, { ...catalogue, genTypes: [{ type: 3, id: 53 }] }],
  ].map(data => ({ data })))('stops before binding on incomplete or conflicting generation rows: %j', async ({ data }) => {
    const provider = providerFor(legacy)
    provider.rawCatalogue = { code: 200, data }
    await expect(selectAssetsMethod(clientFor(provider), ledger, args)).rejects.toThrow('reference_mode_catalogue')
    expect(putCalls(provider)).toHaveLength(0)
    expect(await ledger.records()).toEqual([])
  })

  it.each(['pending', 'accepted', 'unknown'] as const)('keeps a %s local order unchanged before it appears remotely', async (outcome) => {
    const provider = providerFor(legacy)
    const idempotencyKey = 'existing-video'
    await ledger.begin({ method: 'storyboard_native_submit', scriptId: STORYBOARD.scriptId, idempotencyKey,
      requestSha256: 'sha256:existing', videoStoryboardId: STORYBOARD.id, quotedAmount: '1.00', quoteUnit: 'CNY' })
    if (outcome !== 'pending') await ledger.settle(idempotencyKey, { httpStatus: 200, applicationCode: 200, responseSha256: null, outcome })
    const before = await ledger.records()
    await expect(selectAssetsMethod(clientFor(provider), ledger, args, option)).rejects.toThrow('已有生成记录')
    expect(putCalls(provider)).toHaveLength(0)
    expect(await ledger.records()).toEqual(before)
  })

  it('keeps metadata from the unique matching saved audio row in the preview without claiming measurement', async () => {
    const provider = providerFor(reference)
    const voice = { materialKey: 'speech', materialType: 'audio', sortOrder: 1, materialUrl: 'https://example.test/speech.wav',
      fileName: 'speech.wav' }
    const saved = { ...voice, audioDuration: 1.85, materialName: 'speech' }
    provider.storyboard.storyboardMaterialList = [...MATERIALS, voice]
    provider.storyboard.modelConfig = { ...reference, prompt: `${PROMPT} @[speech](speech)`, materialList: [...MATERIALS, saved] }
    const result = await prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: STORYBOARD.id, project_dir: await project() })
    expect(result).toMatchObject({ audio_references: [{ duration_seconds: 1.85, duration_basis: 'saved_metadata',
      duration_verified: false }], payload: { storyboardMaterialList: [...MATERIALS, saved] } })
    expect(putCalls(provider)).toHaveLength(0)
  })

  it('preserves a complete single-image selection in mode 1', async () => {
    const provider = providerFor(legacy, false)
    const original = { ...legacy, modelGenerationTypeId: 52, videoStandardId: 78, prompt: '@[陆沉舟](lead)' }
    provider.storyboard.modelConfig = original
    await selectAssetsMethod(clientFor(provider), ledger, { ...args, selections: args.selections.slice(0, 1) })
    expect(putCalls(provider)).toHaveLength(1)
    expect(putCalls(provider)[0]?.body).toMatchObject({ modelConfig: { ...original, materialList: MATERIALS.slice(0, 1) } })
  })

  it('does not claim a replay fixed a silently discarded selector or send a second PUT', async () => {
    const provider = providerFor(legacy, false)
    provider.onPut = () => { provider.storyboard = providerFor(legacy).storyboard }
    const client = clientFor(provider)
    await expect(selectAssetsMethod(client, ledger, args, option)).rejects.toThrow('POST_PUT_REFERENCE_MODE_MISMATCH')
    await expect(selectAssetsMethod(client, ledger, args, option)).rejects.toThrow('原键')
    expect(putCalls(provider)).toHaveLength(1)
  })

  it.each(['standardId', 'videoStandardId', 'modelGenerationTypeId', 'genType', 'platformId', 'ratio'])(
    'stops on wrong %s after binding despite matching material IDs', async (field) => {
      const provider = providerFor(legacy, false)
      provider.onPut = (body) => {
        const config = JSON.parse(String(body.modelConfig)) as Record<string, unknown>
        provider.storyboard.modelConfig = JSON.stringify({ ...config, [field]: 999 })
      }
      await expect(selectAssetsMethod(clientFor(provider), ledger, args, option)).rejects.toThrow('POST_PUT_REFERENCE_MODE_MISMATCH')
      expect(putCalls(provider)).toHaveLength(1)
      expect(putCalls(provider)[0]?.body?.isGenerate).toBe(0)
    })

  it('refuses to rewrite a card with previous tasks, or an ambiguous catalogue', async () => {
    const provider = providerFor(legacy)
    provider.tasks.push({ id: 77, scriptId: STORYBOARD.scriptId, storyboardId: STORYBOARD.id, taskType: 1, taskStatus: 'succeeded' })
    await expect(selectAssetsMethod(clientFor(provider), ledger, args, option)).rejects.toThrow('已有任务')
    provider.tasks = []
    provider.rawCatalogue = { code: 200, data: [catalogue, catalogue] }
    await expect(selectAssetsMethod(clientFor(provider), ledger, args, option)).rejects.toThrow('reference_mode_catalogue')
    expect(putCalls(provider)).toHaveLength(0)
    expect(await ledger.records()).toEqual([])
  })

  it('does not change mode against a different session channel', async () => {
    const provider = providerFor(legacy)
    await expect(selectAssetsMethod(clientFor(provider), ledger, args, { ...option, platformId: 'HH' }))
      .rejects.toThrow('REFERENCE_MODEL_MISMATCH')
    expect(putCalls(provider)).toHaveLength(0)
  })

  it.each([{ ...legacy, platformId: 'HH' }, { ...legacy, resolution: '720p' }, { ...legacy, modelId: 'other' }])(
    'does not switch unrelated routes: %j', async (config) => {
      const provider = providerFor(config)
      expect(await selectAssetsMethod(clientFor(provider), ledger, args)).toMatchObject({ status: 'already_applied' })
      expect(putCalls(provider)).toHaveLength(0)
      expect(provider.calls.some(call => call.path.includes('getSelectList'))).toBe(false)
    })
})

describe('Huan Chang reference video mode', () => {
  const selectors = { modelId: 'doubao-seedance-2.5', platformId: 'FZ_HUAN_CHANG', standardId: 93,
    videoStandardId: 437, ratio: '9:16', resolution: '480p', duration: 8, genNum: 1 }
  const savedPromptMode = { ...selectors, genType: 4, modelGenerationTypeId: 113 }
  const liveReferenceMode = { ...selectors, genType: 3, modelGenerationTypeId: 8114 }
  const catalogue = [{ id: 93, modelId: selectors.modelId, platformId: selectors.platformId,
    genTypes: [{ id: 113, type: 4 }, { id: 8114, type: 3 }],
    videoStandards: [{ id: 437, ratio: selectors.ratio, resolution: selectors.resolution, genNum: 1 }] }]
  const selections = [{ material_key: 'lead', asset_id: 81285 }, { material_key: 'guest', asset_id: 83670 }]

  function providerFor(mode = savedPromptMode, bound = true): FakeProvider {
    const materials = bound ? MATERIALS : []
    return { calls: [], tasks: [], subtasks: {}, rawCatalogue: { code: 200, data: catalogue },
      storyboard: { ...STORYBOARD, storyboardMaterialList: materials,
        modelConfig: JSON.stringify({ ...MODEL_CONFIG, ...mode, materialList: materials }) } }
  }

  it.each([false, true])('saves selected images and the live reference selector for existing binding=%s without generating', async (bound) => {
    const provider = providerFor(savedPromptMode, bound)
    const client = clientFor(provider)
    const args = { storyboard_id: 916953, selections, idempotency_key: 'select-reference-mode' }
    expect(await selectAssetsMethod(client, ledger, args)).toMatchObject({
      status: 'applied', paid_requests: 0, verification: { matches: true },
      verified_readback: [{ materialKey: 'lead', materialAssetId: '81285' }, { materialKey: 'guest', materialAssetId: '83670' }],
    })
    expect(await selectAssetsMethod(client, ledger, args)).toMatchObject({ status: 'already_applied', applied: false })
    const prepared = await prepareVideoMethod(client, ledger, { storyboard_id: 916953, project_dir: await project() })
    const preview = JSON.parse(await readFile(String(prepared.preview_path), 'utf8')) as NativeVideoPreview
    expect(JSON.parse(String(preview.payload.modelConfig))).toMatchObject({ ...liveReferenceMode, prompt: PROMPT })
    expect(preview.assetSummary.orderedAssets.map(asset => asset.materialKey)).toEqual(['lead', 'guest'])
    const [saved] = putCalls(provider)
    expect(putCalls(provider)).toHaveLength(1)
    expect(saved?.body).toMatchObject({ isGenerate: 0 })
    expect(JSON.parse(String(saved?.body?.modelConfig))).toMatchObject({ ...liveReferenceMode, prompt: PROMPT })
    expect(provider.tasks).toEqual([])
    expect(await ledger.records()).toMatchObject([{ method: 'storyboard_select_assets', quoted_amount: null }])
  })

  it('leaves the mode unchanged when the card already has a provider task', async () => {
    const provider = providerFor()
    provider.tasks = [{ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1, taskStatus: 'succeeded' }]
    const result = await selectAssetsMethod(clientFor(provider), ledger, {
      storyboard_id: 916953, selections, idempotency_key: 'select-reference-mode-existing-task',
    })
    expect(result).toMatchObject({ status: 'already_applied', applied: false })
    expect(result.next).toContain('先核对已有任务和原键')
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('preserves the object wire format while correcting an inline prompt-mode card', async () => {
    const provider = providerFor(savedPromptMode, false)
    provider.storyboard.modelConfig = { ...MODEL_CONFIG, ...savedPromptMode, materialList: [] }
    const result = await selectAssetsMethod(clientFor(provider), ledger, {
      storyboard_id: 916953, selections, idempotency_key: 'select-reference-inline',
    })
    expect(result).toMatchObject({ status: 'applied', paid_requests: 0 })
    expect(putCalls(provider)).toHaveLength(1)
    expect(putCalls(provider)[0]?.body?.modelConfig).toMatchObject(liveReferenceMode)
  })

  it('saves missing bindings on a card with a prior task and directs the user to reconcile it', async () => {
    const provider = providerFor(savedPromptMode, false)
    provider.tasks = [{ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1, taskStatus: 'succeeded' }]
    const result = await selectAssetsMethod(clientFor(provider), ledger, {
      storyboard_id: 916953, selections, idempotency_key: 'bind-with-existing-task',
    })
    expect(result).toMatchObject({ status: 'applied', paid_requests: 0 })
    expect(result.next).toContain('先核对已有任务和原键')
    expect(putCalls(provider)).toHaveLength(1)
    expect(JSON.parse(String(putCalls(provider)[0]?.body?.modelConfig))).toMatchObject(savedPromptMode)
    expect(provider.tasks).toHaveLength(1)
  })

  it.each(['genType', 'modelGenerationTypeId'] as const)('stops when the provider does not save %s', async (field) => {
    const provider = providerFor()
    provider.onPut = (payload) => {
      const config = JSON.parse(String(payload.modelConfig)) as Record<string, unknown>
      provider.storyboard.modelConfig = JSON.stringify({ ...config, [field]: savedPromptMode[field] })
    }
    await expect(selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953,
      selections, idempotency_key: 'select-mode-readback-mismatch' })).rejects.toThrow('POST_PUT_REFERENCE_MODE_MISMATCH')
    expect(putCalls(provider)).toHaveLength(1)
    expect(putCalls(provider)[0]?.body).toMatchObject({ isGenerate: 0 })
    expect(provider.tasks).toEqual([])
  })

  it('stops fresh preparation and both submit paths for an old prompt-mode preview without reserving spend', async () => {
    const provider = providerFor(liveReferenceMode)
    const directory = await project()
    const client = clientFor(provider)
    const args = { storyboard_id: 916953, project_dir: directory }
    const prepared = await prepareVideoMethod(client, ledger, args)
    const previewPath = String(prepared.preview_path)
    const preparedPreview = JSON.parse(await readFile(previewPath, 'utf8')) as NativeVideoPreview
    const config = JSON.parse(String(preparedPreview.payload.modelConfig)) as Record<string, unknown>
    const payload = { ...preparedPreview.payload, modelConfig: JSON.stringify({ ...config, ...savedPromptMode }) }
    const key = stableSha256(submissionSemantics(payload))
    await writeFile(previewPath, JSON.stringify({ ...preparedPreview, idempotencyKey: key, payload }))
    provider.storyboard = providerFor().storyboard
    const item = { preview_path: previewPath, idempotency_key: key }
    await expect(prepareVideoMethod(client, ledger, args)).rejects.toThrow('VIDEO_REFERENCE_MODE_REQUIRED')
    await expect(submitVideoMethod(client, ledger, item)).rejects.toThrow('VIDEO_REFERENCE_MODE_REQUIRED')
    await expect(submitVideoBatchMethod(client, ledger, { items: [item] })).rejects.toThrow('VIDEO_REFERENCE_MODE_REQUIRED')
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])

    await ledger.begin({ idempotencyKey: key, method: 'storyboard_native_submit', scriptId: 2708,
      requestSha256: bodyHash(payload), beforeTaskIds: [], videoPreviewPath: previewPath })
    expect(await submitVideoMethod(client, ledger, item))
      .toMatchObject({ status: 'reconcile_required', replayed: true })
    expect(putCalls(provider)).toEqual([])
  })
})

it.each([0, -1, 1.5, NaN, Infinity, '', 'x', null, false, {}, [], '9007199254740992'])
('refuses an invalid serialized project or storyboard identity %j', (value) => {
  expect(() => positiveInteger(value)).toThrow(expect.objectContaining({ code: 'CONTRACT_CHANGED' }))
})

it('accepts trimmed decimal identities and a BOM-prefixed project binding', async () => {
  expect(positiveInteger(' 2708 ')).toBe(2708)
  const directory = await project()
  await writeFile(join(directory, 'project_config.json'), '\uFEFF{"jubian_script_id":"2708"}')
  expect(await validateProjectBinding(directory, ' 2708 ')).toEqual({ project_root: directory, script_id: 2708 })
})

it.each([
  ['malformed JSON', '{private-json-sentinel', '不是有效的 JSON'],
  ['non-object JSON', '["private-json-sentinel"]', '必须是 JSON 对象'],
  ['null JSON', 'null', '必须是 JSON 对象'],
  ['scalar JSON', '"private-json-sentinel"', '必须是 JSON 对象'],
  ['missing project ID', '{"note":"private-json-sentinel"}', '缺少 jubian_script_id'],
  ['invalid project ID', '{"jubian_script_id":"private-json-sentinel"}', 'jubian_script_id 必须是正整数'],
])('explains a local binding with %s without exposing its contents or path', async (_label, contents, detail) => {
  const directory = await project()
  await writeFile(join(directory, 'project_config.json'), contents)
  const validation = validateProjectBinding(directory, 2708)
  await expect(validation).rejects.toMatchObject({ name: 'JubianProjectBindingError', code: 'PROJECT_BINDING_INVALID' })
  await expect(validation).rejects.toThrow(detail)
  await expect(validation).rejects.not.toThrow(/private-json-sentinel|expected envelope/)
  await expect(validation).rejects.not.toThrow(directory)
})

it.each([
  { label: 'wrong storyboard', board: { ...STORYBOARD, id: 1 }, rows: SUBJECT_ROWS, assets: ASSETS },
  { label: 'wrong parent identity', board: STORYBOARD, rows: SUBJECT_ROWS, assets: { ...ASSETS, '81285': { ...ASSETS['81285'], id: 1 } } },
  { label: 'foreign parent project', board: STORYBOARD, rows: SUBJECT_ROWS, assets: { ...ASSETS, '81285': { ...ASSETS['81285'], scriptId: 1 } } },
  { label: 'missing subject row', board: STORYBOARD, rows: SUBJECT_ROWS.slice(1), assets: ASSETS },
  { label: 'duplicate subject row', board: STORYBOARD, rows: [...SUBJECT_ROWS, SUBJECT_ROWS[0]], assets: ASSETS },
  { label: 'foreign subject project', board: STORYBOARD, rows: [{ ...SUBJECT_ROWS[0], scriptId: 1 }, SUBJECT_ROWS[1]], assets: ASSETS },
  { label: 'unused subject', board: STORYBOARD, rows: [{ ...SUBJECT_ROWS[0], isUsed: 0 }, SUBJECT_ROWS[1]], assets: ASSETS },
  { label: 'inactive subject', board: STORYBOARD, rows: [{ ...SUBJECT_ROWS[0], hsAssetStatus: 'pending' }, SUBJECT_ROWS[1]], assets: ASSETS },
  { label: 'absent subject status', board: STORYBOARD, rows: [{ ...SUBJECT_ROWS[0], hsAssetStatus: null }, SUBJECT_ROWS[1]], assets: ASSETS },
  { label: 'missing official identity', board: STORYBOARD, rows: [{ ...SUBJECT_ROWS[0], hsAssetId: null }, SUBJECT_ROWS[1]], assets: ASSETS },
  { label: 'mismatched official URL', board: STORYBOARD, rows: [{ ...SUBJECT_ROWS[0], assetUrl: URL_GUEST }, SUBJECT_ROWS[1]], assets: ASSETS },
  { label: 'missing parent URL', board: STORYBOARD, rows: SUBJECT_ROWS, assets: { ...ASSETS, '81285': { id: 81285, scriptId: 2708 } } },
  { label: 'missing material parent', board: { ...STORYBOARD,
    storyboardMaterialList: [{ ...MATERIALS[0], assetId: null, materialAssetId: null }, MATERIALS[1]] },
  rows: SUBJECT_ROWS, assets: ASSETS },
  { label: 'empty official identity', board: STORYBOARD,
    rows: [{ ...SUBJECT_ROWS[0], hsAssetId: ' ' }, SUBJECT_ROWS[1]], assets: ASSETS },
  { label: 'missing official URL', board: STORYBOARD,
    rows: [{ ...SUBJECT_ROWS[0], assetUrl: null }, SUBJECT_ROWS[1]], assets: ASSETS },
  { label: 'reused official identity', board: STORYBOARD, rows: [SUBJECT_ROWS[0], { ...SUBJECT_ROWS[1], hsAssetId: 'asset-lead' }], assets: ASSETS },
])('refuses $label while preparation is still free', async ({ board, rows, assets }) => {
  const provider: FakeProvider = { calls: [], storyboard: board, tasks: [], subtasks: {}, assets,
    subjectPage: () => ({ total: rows.length, rows }) }
  await expect(prepareVideoMethod(clientFor(provider), ledger,
    { storyboard_id: 916953, project_dir: await project() })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(putCalls(provider)).toEqual([])
  expect(await ledger.records()).toEqual([])
})

it('preserves numeric official identity and a string use flag while ignoring unrelated subject rows', async () => {
  const storyboard = { ...STORYBOARD, storyboardMaterialList: [{ ...MATERIALS[0], assetId: 11 }, MATERIALS[1]] }
  const provider: FakeProvider = { calls: [], storyboard, tasks: [], subtasks: {},
    assets: { ...ASSETS, '81285': { ...ASSETS['81285'], url: URL_LEAD } },
    subjectPage: page => ({ rows: page === 1 ? [{ id: 40 }, { id: 41, assetId: '' }, { id: 42, assetId: 999999 },
      { ...SUBJECT_ROWS[0], hsAssetId: 11, isUsed: ' 1 ' }, SUBJECT_ROWS[1]] : [] }) }
  expect(await prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: await project() }))
    .toMatchObject({ status: 'prepared' })
  expect(putCalls(provider)).toEqual([])
})

it.each([null, 'asset-20261009'])
('resolves a missing or invalid numeric material parent %s only from one matching active subject row', async (materialAssetId) => {
  const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
    storyboardMaterialList: [{ ...MATERIALS[0], materialAssetId }, MATERIALS[1]] } }
  const result = await prepareVideoMethod(clientFor(provider), ledger,
    { storyboard_id: 916953, project_dir: await project() })
  expect(result).toMatchObject({ status: 'prepared', assetSummary: { orderedAssets: [
    { assetId: 'asset-lead', materialAssetId: 81285 }, { assetId: 'asset-guest', materialAssetId: 83670 },
  ] } })
  expect(provider.calls.filter(call => call.path.startsWith('/aigc/asset/')).map(call => call.path))
    .toEqual(['/aigc/asset/81285', '/aigc/asset/83670'])
  expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
  expect(await ledger.records()).toEqual([])
})

it('rejects a local asset when only another project has its matching official subject', async () => {
  const foreign = { ...SUBJECT_ROWS[0], id: 900, assetId: 99501, scriptId: 9999 }
  const rows = [foreign, SUBJECT_ROWS[1]]
  const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
    storyboardMaterialList: [{ ...MATERIALS[0], materialAssetId: 'asset-20261009' }, MATERIALS[1]] },
  subjectPage: () => ({ total: rows.length, rows }) }
  const preparation = prepareVideoMethod(clientFor(provider), ledger,
    { storyboard_id: 916953, project_dir: await project() })
  await expect(preparation).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  await expect(preparation).rejects.toHaveProperty('detail', expect.stringContaining('stage=subject_identity'))
  expect(provider.calls.filter(call => call.path.startsWith('/aigc/asset/'))).toEqual([])
  expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
  expect(await ledger.records()).toEqual([])
})

it('ignores a foreign project subject when one valid current-project mapping exists', async () => {
  const foreign = { ...SUBJECT_ROWS[0], id: 900, assetId: 99501, scriptId: 9999 }
  const rows = [foreign, ...SUBJECT_ROWS]
  const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
    storyboardMaterialList: [{ ...MATERIALS[0], materialAssetId: 'asset-20261009' }, MATERIALS[1]] },
  subjectPage: () => ({ total: rows.length, rows }) }
  const result = await prepareVideoMethod(clientFor(provider), ledger,
    { storyboard_id: 916953, project_dir: await project() })
  expect(result).toMatchObject({ status: 'prepared', assetSummary: { orderedAssets: [
    { assetId: 'asset-lead', materialAssetId: 81285 }, { assetId: 'asset-guest', materialAssetId: 83670 },
  ] } })
  expect(provider.calls.filter(call => call.path.startsWith('/aigc/asset/')).map(call => call.path))
    .toEqual(['/aigc/asset/81285', '/aigc/asset/83670'])
  expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
  expect(await ledger.records()).toEqual([])
})

it.each(['asset-parent', '1e3', '0x10', '9007199254740993'])
('rejects a non-decimal or unsafe official parent ID %s before any parent read or paid request', async (assetId) => {
  const rows = [{ ...SUBJECT_ROWS[0], assetId }, SUBJECT_ROWS[1]]
  const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
    storyboardMaterialList: [{ ...MATERIALS[0], materialAssetId: 'asset-20261009' }, MATERIALS[1]] },
  subjectPage: () => ({ total: rows.length, rows }) }
  const preparation = prepareVideoMethod(clientFor(provider), ledger,
    { storyboard_id: 916953, project_dir: await project() })
  await expect(preparation).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  await expect(preparation).rejects.toHaveProperty('detail', expect.stringContaining('stage=subject_identity'))
  expect(provider.calls.filter(call => call.path.startsWith('/aigc/asset/'))).toEqual([])
  expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
  expect(await ledger.records()).toEqual([])
})

it.each([
  { label: 'no official match', rows: SUBJECT_ROWS.slice(1) },
  { label: 'duplicate official match', rows: [SUBJECT_ROWS[0], { ...SUBJECT_ROWS[0], id: 99 }, SUBJECT_ROWS[1]] },
  { label: 'wrong URL', rows: [{ ...SUBJECT_ROWS[0], assetUrl: URL_GUEST }, SUBJECT_ROWS[1]] },
  { label: 'inactive official match', rows: [{ ...SUBJECT_ROWS[0], hsAssetStatus: 'Pending' }, SUBJECT_ROWS[1]] },
  { label: 'missing official status', rows: [{ ...SUBJECT_ROWS[0], hsAssetStatus: null }, SUBJECT_ROWS[1]] },
  { label: 'unused string official flag', rows: [{ ...SUBJECT_ROWS[0], isUsed: '0' }, SUBJECT_ROWS[1]] },
  { label: 'missing official flag', rows: [{ ...SUBJECT_ROWS[0], isUsed: undefined }, SUBJECT_ROWS[1]] },
])('blocks a local asset ID with $label before numeric parent reads', async ({ rows }) => {
  const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
    storyboardMaterialList: [{ ...MATERIALS[0], materialAssetId: 'asset-20261009' }, MATERIALS[1]] },
  subjectPage: () => ({ total: rows.length, rows }) }
  const preparation = prepareVideoMethod(clientFor(provider), ledger,
    { storyboard_id: 916953, project_dir: await project() })
  await expect(preparation).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  await expect(preparation).rejects.toHaveProperty('detail', expect.stringContaining('stage=subject_identity'))
  expect(provider.calls.filter(call => call.path.startsWith('/aigc/asset/'))).toEqual([])
  expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
  expect(await ledger.records()).toEqual([])
})

it('resolves a local parent with a string official-use flag without a paid request', async () => {
  const rows = [{ ...SUBJECT_ROWS[0], isUsed: ' 1 ' }, SUBJECT_ROWS[1]]
  const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
    storyboardMaterialList: [{ ...MATERIALS[0], materialAssetId: null }, MATERIALS[1]] },
  subjectPage: () => ({ total: rows.length, rows }) }
  expect(await prepareVideoMethod(clientFor(provider), ledger,
    { storyboard_id: 916953, project_dir: await project() })).toMatchObject({ status: 'prepared' })
  expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
  expect(await ledger.records()).toEqual([])
})

it.each([
  { error: new Error('unexpected read failure'), expected: 'unchanged' },
  { error: new JubianError('NETWORK_ERROR', 'HTTP 503'), expected: 'http_status=503' },
])('reports a preflight $expected error without sending a paid request', async ({ error, expected }) => {
  const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: STORYBOARD }
  const client = clientFor(provider)
  vi.spyOn(client, 'request').mockRejectedValueOnce(error)
  const failure = await prepareVideoMethod(client, ledger,
    { storyboard_id: 916953, project_dir: await project() }).catch((caught: unknown) => caught)
  if (expected === 'unchanged') expect(failure).toBe(error)
  else {
    expect(failure).toMatchObject({ code: 'NETWORK_ERROR' })
    expect(failure).toHaveProperty('detail', expect.stringContaining(expected))
    expect(failure).toHaveProperty('detail', expect.stringContaining('paid_request_sent=false'))
  }
  expect(putCalls(provider)).toEqual([])
  expect(await ledger.records()).toEqual([])
})

it.each([
  { name: 'connection loss', cause: { code: 'ECONNRESET' }, code: 'NETWORK_ERROR',
    guidance: 'recheck only the failed read-only step', networkRead: true },
  { name: 'transport failure without details', code: 'NETWORK_ERROR',
    guidance: 'recheck only the failed read-only step', networkRead: true },
  { name: 'cancellation', cause: { name: 'AbortError' }, code: 'NETWORK_ERROR', guidance: 'free read cancelled' },
  { name: 'certificate rejection', cause: { code: 'CERT_HAS_EXPIRED' }, code: 'NETWORK_ERROR',
    guidance: 'free read failed certificate verification' },
  { name: 'HTTP failure', status: 503, code: 'NETWORK_ERROR', guidance: 'address the reported read error' },
  { name: 'expired login', status: 401, code: 'AUTHENTICATION_REQUIRED', guidance: 'address the reported read error' },
  { name: 'denied access', status: 403, code: 'PERMISSION_DENIED', guidance: 'address the reported read error' },
  { name: 'rate limit', status: 429, code: 'RATE_LIMITED', guidance: 'address the reported read error' },
  { name: 'invalid response', status: 200, code: 'CONTRACT_CHANGED', guidance: 'address the reported read error' },
])('reports a failed free video read safely: $name', async (scenario) => {
  const privateText = 'private provider data at /private/local/path'
  const transport = vi.fn<typeof fetch>(async () => {
    if (scenario.status !== undefined) return new Response(privateText, { status: scenario.status })
    throw new TypeError(privateText, { cause: scenario.cause })
  })
  const client = new JubianClient({ credential: async () => 'token', fetch: transport })
  const failure = await prepareVideoMethod(client, ledger,
    { storyboard_id: 916953, project_dir: await project() }).catch((caught: unknown) => caught)
  expect(failure).toMatchObject({ code: scenario.code })
  expect(failure).toHaveProperty('detail', expect.stringContaining('stage=storyboard_read'))
  expect(failure).toHaveProperty('detail', expect.stringContaining('paid_request_sent=false'))
  expect(failure).toHaveProperty('detail', expect.stringContaining(scenario.guidance))
  if (scenario.status !== undefined) {
    expect(failure).toHaveProperty('detail', expect.stringContaining(`http_status=${scenario.status}`))
  }
  if (!scenario.networkRead) expect(String(failure)).not.toContain('recheck only the failed read-only step')
  expect(String(failure)).not.toContain(privateText)
  expect(String(failure)).not.toContain('inspect the live storyboard and official assets')
  expect(String(failure)).toContain('keep any existing preview and original key')
  expect(String(failure)).toContain('reconcile the original order')
  expect(String(failure)).toContain('do not resubmit, change assets, or request new paid authorization')
  expect(transport).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('/aigc/storyboard/916953'),
    expect.objectContaining({ method: 'GET' }))
  expect(await ledger.records()).toEqual([])
})

it('reports the failed video read stage and numeric remote code without provider text', async () => {
  const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: STORYBOARD,
    parentFailureCode: 500 }
  const error = await prepareVideoMethod(clientFor(provider), ledger,
    { storyboard_id: 916953, project_dir: await project() }).catch((failure: unknown) => failure)
  expect(error).toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(error).toHaveProperty('detail', expect.stringContaining('stage=parent_asset_read; remote_code=500'))
  expect(String(error)).not.toContain('private provider detail')
  expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
  expect(await ledger.records()).toEqual([])
})

it('keeps a non-default storyboard model preflight error safe and sends no paid request', async () => {
  const provider: FakeProvider = { calls: [], tasks: [], subtasks: {},
    storyboard: { ...STORYBOARD, id: 1855865 }, modelFailureCode: 500 }
  const error = await prepareVideoMethod(clientFor(provider), ledger,
    { storyboard_id: 1855865, project_dir: await project() }).catch((failure: unknown) => failure)
  expect(error).toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(error).toHaveProperty('detail', expect.stringContaining('stage=model_catalogue_read; remote_code=500'))
  expect(String(error)).not.toContain('private provider detail')
  expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
  expect(putCalls(provider)).toEqual([])
  expect(await ledger.records()).toEqual([])
})

it('names a local subject verification failure without exposing asset URLs', async () => {
  const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: STORYBOARD,
    subjectPage: () => ({ total: 2, rows: [{ ...SUBJECT_ROWS[0], assetUrl: URL_GUEST }, SUBJECT_ROWS[1]] }) }
  const error = await prepareVideoMethod(clientFor(provider), ledger,
    { storyboard_id: 916953, project_dir: await project() }).catch((failure: unknown) => failure)
  expect(error).toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(error).toHaveProperty('detail', expect.stringContaining('stage=subject_validation'))
  expect(String(error)).not.toContain(URL_GUEST)
  expect(putCalls(provider)).toEqual([])
})

describe('uploaded voice references', () => {
  it.each([
    '台词 ：陆沉舟：今晚别走。',
    '旁白：雨停了。',
    '画外音：陆沉舟：我回来了。',
    'VO: I am back.',
    '陆沉舟：今晚别走。',
    '张三：“今晚别走。”',
    '说话人：张三\n张三：今晚别走。',
    '说话人：Mary Jane\nMary Jane：Hello.',
    '人物：张三、李四\n李四：今晚别走。',
    '角色：张三，李四\n张三：今晚别走。',
    '出镜人物：张三（工人）/ Mary Jane\nMary Jane：Hello.',
    '人物：无双；李四\n无双：今晚别走。',
    '镜头11：近景，陆沉舟背对另一人开口，声音不高：陆沉舟：小乔。\n镜头13：近景，语速平缓地说完这句长句：陆沉舟：你还记得入职那天写下的目标吗？',
    '镜头16：特写，陆沉舟微微侧过半边脸。\n镜头17：近景，他保持侧脸，问出最后一句：陆沉舟：还想走吗？',
    '镜头17：近景，陆沉舟：还想走吗？',
    '人物：张三、李四\n分镜2：近景，李四：今晚别走。',
    '说话人：Mary Jane\nShot 2: Close-up, Mary Jane: Hello.',
    '镜头十七：近景，陆沉舟（OS）：还想走吗？',
    '镜头17：陆沉舟：屏幕显示：稍后再试。',
    '镜头17：旁白：雨停了。',
    '镜头17：台词：陆沉舟：今晚别走。',
    '场景：院子；台词：陆沉舟：今晚别走。',
    '镜头17：动作：转身。陆沉舟：今晚别走。',
    '镜头17：动作：转身；台词：陆沉舟：今晚别走。',
    '人物：张三\n镜头1：场景：客厅 台词：张三：快走！',
    '镜头1：核心场景：客厅 旁白：雨停了。',
    '镜头1：场景名称：客厅 dialogue: Run!',
    '人物：张三\n镜头1：画面文字：禁止通行 台词：张三：快走！',
    '人物：张三\n镜头1：字幕：禁止通行 台词：张三：快走！',
    '镜头1：屏幕显示：禁止通行 旁白：雨停了。',
    '镜头1：场景：客厅 画面文字：禁止通行 旁白：雨停了。',
    '镜头17：画面文字：陆沉舟：无声；近景，陆沉舟：还想走吗？',
    '镜头17：画面文字：台词：无声；台词：陆沉舟：还想走吗？',
    '镜头2（3.5-7.9s｜近景·平视｜陆知宁）：陆知宁抬眼，口型连贯——台词（继续鉴定）：更是用化学药水强行刷上去的。',
    '镜头3（中景，相机固定）：周顺来眉心皱起，画内开口说：要不是要交救命钱，我绝不拿出来卖！',
    '镜头5（中景，相机固定）：口部闭合不开口。铜蛤蟆画外音在画外说完这一句：快把我买回家洗个澡啊！',
    '镜头6（近景，相机缓慢前推）：他全程闭嘴。他的内心独白以画外音响起：我翻身的机会就彻底来了！',
    '【配音指令】\n- 陆知宁（继续鉴定）：更是用化学药水强行刷上去的。\n- 沈砚（质疑）：是吗？',
    '## 配音指令：\n1. 陆知宁（继续鉴定）：更是用化学药水强行刷上去的。',
    '配音指令：\n- 陆知宁：更是用化学药水强行刷上去的。',
  ])('flags this spoken prompt without a voice reference: %s', async (speech) => {
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt: `${PROMPT}\n${speech}` }) } }
    const result = await prepareVideoMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, project_dir: await project() })
    expect(result.voice_continuity_review).toMatchObject({ status: 'dialogue_without_voice_reference' })
    expect(putCalls(provider)).toHaveLength(0)
  })

  it.each([
    '核心场景：工地\n动作：陆沉舟转身。\n人物：陆沉舟',
    '负面提示：不要台词：大声喊叫',
    '负面提示：陆沉舟：“今晚别走。”',
    '不要 台词：大声喊叫',
    '不要 台词：“大声喊叫”',
    '无对白：“大声喊叫”',
    '台词：无',
    '台词：陆沉舟：无',
    '旁白：无',
    '字幕：“今晚别走。”',
    '角色：“陆沉舟”',
    '人物：张三、李四\n场景：晚上。',
    '人物：无\n无：今晚别走。',
    '人物：不出现张三\n张三：今晚别走。',
    '人物：张三（不出现）\n张三：今晚别走。',
    '人物：张三（无台词）\n张三：今晚别走。',
    '人物：张三\n李四：今晚别走。',
    '人物：张三\n张三：无',
    '人物：张三\n张三：无对白',
    '对白：暂无台词',
    '场景：张三\n张三：今晚别走。',
    '镜头17：场景名称：陆沉舟：雨夜街头',
    '镜头17：负面提示： 台词：陆沉舟：还想走吗？',
    '镜头17：负向提示： 陆沉舟：还想走吗？',
    '镜头17：负面提示：动作自然；台词：陆沉舟：还想走吗？',
    'Shot 2: negative prompt: dialogue: Hello.',
    '镜头17：画面文字：“陆沉舟：还想走吗？”；人物不发声',
    '镜头17：画面文字：陆沉舟：还想走吗？',
    '镜头17：屏幕显示： 陆沉舟：还想走吗？',
    '镜头17：字幕： 台词：陆沉舟：还想走吗？',
    '镜头17：画面文字：禁止通行',
    '镜头17：画面文字：“禁止通行 台词：陆沉舟：还想走吗？”',
    '镜头17：字幕：禁止通行 负面提示：台词：陆沉舟：还想走吗？',
    '镜头17：字幕：禁止通行 台词：无',
    '镜头17：场景：客厅 字幕：台词：陆沉舟：还想走吗？',
    '镜头17：场景：客厅 负面提示：台词：陆沉舟：还想走吗？',
    '镜头17：场景：客厅 台词：无',
    '镜头17：近景，陆沉舟：无对白',
    '镜头17：近景，陆沉舟：无；另一人点头',
    '镜头17：近景，不要 陆沉舟：还想走吗？',
    '镜头17：拿起印着“请联系 陆沉舟：还想走吗？”的纸条，人物不发声',
    '镜头17：拿起印着“ 台词：还想走吗？”的纸条，人物不发声',
    '人物：张三\n镜头17：近景，李四：今晚别走。',
    '@[ ](lead)\n镜头17：近景，人物转身',
    '@[场景](lead)\n镜头17：场景：雨夜街头',
    '镜头2（3.5-7.9s｜近景）：墙上写着“——台词（继续鉴定）：请稍候。”，无人发声。',
    '镜头3（中景，相机固定）：画面文字：宣传页上印有“他们开口说：欢迎参观”，人物不发声。',
    '镜头5（中景，相机固定）：负面提示：禁止通过画外音在画外说完这一句：快把我买回家！',
    '镜头6（近景，相机缓慢前推）：台词（不发声）：我回来了。',
    '【配音指令】\n- 音色：偏低沉\n- 说明：保留环境音。\n- 陆知宁（不说话）：无对白。\n【画面文字】\n- 张三：请扫码登记。',
    '【配音指令】\n负面提示：不许说话。\n- 张三：请扫码登记。',
  ])('does not treat a non-speech prompt as dialogue: %s', async (description) => {
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt: `${PROMPT}\n${description}` }) } }
    const result = await prepareVideoMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, project_dir: await project() })
    expect(result.voice_continuity_review).toMatchObject({ status: 'no_dialogue_detected' })
    expect(putCalls(provider)).toHaveLength(0)
  })

  it('reminds about a registered asset named without a mention and stays free', async () => {
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt: `${PROMPT} 镜头7：玉佩落地。` }) } }
    const root = await project()
    await writeFile(join(root, 'assets_manifest.json'), JSON.stringify({ items: [{ type: 'prop', name: '玉佩' }] }))
    const result = await prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: root })
    expect(result.asset_reference_review).toMatchObject({ status: 'review', unmentioned: [{ name: '玉佩', type: 'prop', found: '玉佩' }] })
    expect(String(result.next)).toContain('asset_reference_review')
    expect(putCalls(provider)).toHaveLength(0)
  })

  it('flags dialogue without a voice reference before any paid request', async () => {
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt: `${PROMPT} 台词：大辣：这名字还挺好。` }) } }
    const result = await prepareVideoMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, project_dir: await project() })
    expect(result.voice_continuity_review).toMatchObject({ status: 'dialogue_without_voice_reference' })
    expect(putCalls(provider)).toHaveLength(0)
  })

  it.each([undefined, null])('reports unavailable saved audio duration %s without inventing measurement', async (audioDuration) => {
    const audio = { materialType: 'audio', materialUrl: 'https://media.example/voice.wav',
      materialKey: 'voice-lead', fileName: '陆沉舟声线', sortOrder: 1, audioDuration }
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      storyboardMaterialList: [...MATERIALS, audio], modelConfig: JSON.stringify({ ...MODEL_CONFIG,
        prompt: `${PROMPT} 台词：陆沉舟：收到。声音 @[陆沉舟声线](voice-lead)` }) } }
    expect(await prepareVideoMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, project_dir: await project() }))
      .toMatchObject({ audio_references: [{ duration_seconds: null, duration_basis: 'unavailable', duration_verified: false }] })
  })
  it('prepares existing audio without a numeric parent lookup or a remote write', async () => {
    const audio = { materialType: 'audio', materialUrl: 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/voice.wav',
      materialKey: 'voice-lead', fileName: '陆沉舟声线', sortOrder: 1, audioDuration: 2 }
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      storyboardMaterialList: [...MATERIALS, audio], modelConfig: JSON.stringify({ ...MODEL_CONFIG,
        prompt: `${PROMPT} 台词：陆沉舟：收到。声音 @[陆沉舟声线](voice-lead)` }) } }
    const result = await prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953,
      project_dir: await project() })
    expect(result.status).toBe('prepared')
    expect(result.voice_continuity_review).toMatchObject({ status: 'voice_reference_present_unverified' })
    expect(putCalls(provider)).toHaveLength(0)
    expect(provider.calls.filter(call => call.path.startsWith('/aigc/asset/'))).toHaveLength(2)
  })

  it.each([437397, '437397', 437398, null])('MED-336 checks both saved audio identities before normalizing the preview: %s', async (modelAssetId) => {
    const audio = { materialType: 'audio', materialAssetId: 437397, materialKey: 'voice-lead',
      materialUrl: 'https://media.example/voice.wav', fileName: '原声线', sortOrder: 1, audioDuration: 2 }
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      storyboardMaterialList: [...MATERIALS, audio], modelConfig: JSON.stringify({ ...MODEL_CONFIG,
        materialList: [...MATERIALS, { ...audio, materialAssetId: modelAssetId }],
        prompt: PROMPT + '\n陆沉舟@[本人](voice-lead)：「收到。」' }) } }
    const request = prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: await project() })
    if (modelAssetId === 437398) await expect(request).rejects.toThrow('AUDIO_REFERENCE_CONFLICT')
    else {
      const prepared = await request
      expect(prepared).toMatchObject({ status: 'prepared' })
      if (modelAssetId === 437397) {
        if (typeof prepared.idempotencyKey !== 'string') throw new Error('Missing original preview key')
        provider.storyboard = { ...provider.storyboard, modelConfig: JSON.stringify({ ...MODEL_CONFIG,
          materialList: [...MATERIALS, { ...audio, materialAssetId: 437398 }],
          prompt: PROMPT + '\n陆沉舟@[本人](voice-lead)：「收到。」' }) }
        await expect(submitVideoMethod(clientFor(provider), ledger, {
          preview_path: String(prepared.preview_path), idempotency_key: prepared.idempotencyKey,
        })).rejects.toThrow('AUDIO_REFERENCE_CONFLICT')
      }
    }
    expect(putCalls(provider)).toHaveLength(0)
    expect(await ledger.records()).toEqual([])
  })
})

/** A manually released barrier for provider requests in concurrency tests. */
function barrier(): { promise: Promise<void>; release: () => void } {
  let release = () => {}
  const promise = new Promise<void>((resolve) => { release = resolve })
  return { promise, release }
}

/** Fail a missing readiness signal while leaving the test enough time to release its barriers. */
async function ready(promise: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([promise, new Promise<void>((_, reject) => {
      timer = setTimeout(() => { reject(new Error('provider barrier did not become ready')) }, 2000)
    })])
  } finally { if (timer !== undefined) clearTimeout(timer) }
}

describe('prepare_video', () => {
  const happyWan = { ...MODEL_CONFIG, platformId: 'HH', modelId: 'happywan', standardId: 121,
    modelGenerationTypeId: 182, videoStandardId: 630, resolution: '480p', duration: 21 }

  function audioProvider(model: typeof MODEL_CONFIG, durations: number[], channelGap = false): FakeProvider {
    const audio = durations.map((audioDuration, index) => ({ materialType: 'audio', materialKey: `voice-${index}`,
      materialUrl: `https://media.example/voice-${index}.wav`, sortOrder: index + 1, audioDuration }))
    const prompt = [PROMPT, ...audio.map(row => `@[声线](${row.materialKey})`)].join(' ')
    const materialList = channelGap ? MATERIALS.map(row => ({ ...row, extAssetId: row.assetId })) : []
    const storyboard = { ...STORYBOARD, storyboardMaterialList: [...MATERIALS, ...audio],
      modelConfig: JSON.stringify({ ...model, prompt, materialList }) }
    return { calls: [], tasks: [], subtasks: {}, storyboard,
      rawCatalogue: { code: 200, data: [...CATALOGUE, { id: 121, standardId: 121, modelId: 'happywan', platformId: 'HH',
        genTypes: [{ id: 182, type: 3 }], videoStandards: [{ id: 630, ratio: '9:16', resolution: '480p' }] }] } }
  }

  it('adds the HH 480p short audio warning without replacing channel warnings or changing the frozen preview', async () => {
    const provider = audioProvider(happyWan, [1.85], true)
    const result = await prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: await project() })
    expect(result).toMatchObject({ status: 'prepared', storyboard_duration_seconds: 21,
      audio_references: [{ duration_seconds: 1.85, duration_basis: 'saved_metadata', duration_verified: false }] })
    const saved = JSON.parse(await readFile(String(result.preview_path), 'utf8')) as NativeVideoPreview
    expect(saved.warnings).toEqual([expect.stringContaining('通道 ID 不齐')])
    expect(result.warnings).toEqual([...(saved.warnings ?? []),
      expect.stringContaining('REFERENCE_AUDIO_DURATION_RISK：HappyWan 480p 参考音频第1条标注1.85秒')])
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it.each([
    { model: MODEL_CONFIG, durations: [1.85] },
    { model: happyWan, durations: [2] },
    { model: happyWan, durations: [15] },
    { model: happyWan, durations: [7.5, 7.5] },
  ])('prepares $model.modelId audio $durations without a duration warning', async ({ model, durations }) => {
    const provider = audioProvider(model, durations)
    const result = await prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: await project() })
    expect(result.status).toBe('prepared')
    expect(result).not.toHaveProperty('warnings')
    expect(putCalls(provider)).toEqual([])
  })

  it.each([
    { durations: [15.001], code: 'CONTRACT_CHANGED', detail: 'prepare_video stage=preview_validation; paid_request_sent=false; '
      + 'Reference audio duration must be greater than 0 and at most 15 seconds' },
    { durations: [7.5, 7.501], code: 'INVALID_ARGUMENT',
      detail: 'Total reference audio duration exceeds 15 seconds; use short speech samples (normally 2 seconds per character)' },
  ])('keeps the 15-second audio limit for HH 480p at $durations', async ({ durations, code, detail }) => {
    const provider = audioProvider(happyWan, durations)
    const directory = await project()
    await expect(prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: directory }))
      .rejects.toMatchObject({ code, detail })
    expect(await readdir(directory)).toEqual(['project_config.json'])
    expect(await ledger.records()).toEqual([])
    expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
  })

  it('returns an older successful video as extraction evidence without changing the frozen preview', async () => {
    const taskId = 335343
    const provider: FakeProvider = { calls: [], storyboard: structuredClone(STORYBOARD),
      tasks: [{ id: taskId, scriptId: 2708, storyboardId: 916953, taskStatus: 'succeeded' }],
      subtasks: { [taskId]: [{ ...savedChild({ storyboard: STORYBOARD }), scriptId: 2708,
        taskStatus: 'succeeded', modelId: 'older-model', resolution: '480p',
        resultList: [{ firstResultId: 12, tosVideoUrl: 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/old.mp4' }] }] } }
    const directory = await project()
    const result = await prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: directory })
    expect(result).toMatchObject({ status: 'prepared', existing_video_sources: { status: 'available', complete: true,
      sources: [{ task_id: taskId, subtask_id: 972949, model_id: 'older-model', resolution: '480p' }] } })
    const saved = JSON.parse(await readFile(String(result.preview_path), 'utf8')) as NativeVideoPreview
    expect(saved.idempotencyKey).toBe(stableSha256(submissionSemantics(saved.payload)))
    expect(saved).not.toHaveProperty('existing_video_sources')
    expect(provider.calls.filter(call => call.path === '/aigc/storyboard/916953')).toHaveLength(1)
    expect(putCalls(provider)).toEqual([])
    expect(provider.calls.every(call => call.method === 'GET' || call.path.startsWith('/admin/aigc/video/task/sub/list')))
      .toBe(true)
    expect(await ledger.records()).toEqual([])
  })

  it('reads the board and history anew on the next preparation', async () => {
    const provider: FakeProvider = { calls: [], storyboard: structuredClone(STORYBOARD), tasks: [], subtasks: {} }
    const args = { storyboard_id: 916953, project_dir: await project() }
    const client = clientFor(provider)
    await prepareVideoMethod(client, ledger, args)
    await prepareVideoMethod(client, ledger, args)
    expect(provider.calls.filter(call => call.path === '/aigc/storyboard/916953')).toHaveLength(2)
    expect(provider.calls.filter(call => call.path === '/aigc/storyboard/byStoryboard/916953')).toHaveLength(2)
    expect(putCalls(provider)).toEqual([])
  })

  it('keeps preparation available when source-history reads fail', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {},
      onTaskList: async () => { throw new Error('History unavailable') } }
    const result = await prepareVideoMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, project_dir: await project() })
    expect(result).toMatchObject({ status: 'prepared', existing_video_sources: { status: 'unknown', complete: false } })
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('keeps an unnamed legacy card compatible with the reference preflight', async () => {
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {},
      storyboard: { ...STORYBOARD, storyboardName: null } }
    expect(await prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: await project() }))
      .toMatchObject({ status: 'prepared' })
    expect(putCalls(provider)).toEqual([])
  })

  it('refuses a saved reference-source conflict before preview creation or any paid write', async () => {
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG,
        materialList: [{ ...MATERIALS[0], assetId: 'different' }, MATERIALS[1]] }) } }
    const directory = await project()
    const detail: unknown = expect.stringContaining('IMAGE_REFERENCE_CONFLICT')
    await expect(prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: directory }))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED', detail })
    expect(await readdir(directory)).toEqual(['project_config.json'])
    expect(await ledger.records()).toEqual([])
    expect(putCalls(provider)).toEqual([])
  })

  it.each(['single', 'batch'])('refuses a %s submission whose asset reminder is neither fixed nor explained', async (mode) => {
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt: `${PROMPT} 镜头7：玉佩落地。` }) } }
    const directory = await project()
    await writeFile(join(directory, 'assets_manifest.json'), JSON.stringify({ items: [{ type: 'prop', name: '玉佩' }] }))
    const preview = await prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: directory })
    const item = { preview_path: String(preview.preview_path), idempotency_key: String(preview.idempotencyKey) }
    const submit = mode === 'single'
      ? submitVideoMethod(clientFor(provider), ledger, { ...item, project_dir: directory })
      : submitVideoBatchMethod(clientFor(provider), ledger, { items: [item] }, { concurrency: 2, maxItems: 10 })
    const detail: unknown = expect.stringContaining('ASSET_REFERENCE_UNSETTLED: 分镜 916953 有未处理的资产提醒：玉佩')
    await expect(submit).rejects.toMatchObject({ code: 'INVALID_ARGUMENT', detail })
    await expect(assertNewNativeDispatchAllowed(ledger, [{ previewPath: item.preview_path, key: item.idempotency_key }]))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT', detail })
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it.each(['single', 'batch'])('rechecks both live reference sources before a %s submission', async (mode) => {
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: structuredClone(STORYBOARD) }
    const directory = await project()
    const preview = await prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: directory })
    provider.storyboard.modelConfig = JSON.stringify({ ...MODEL_CONFIG,
      materialList: [{ ...MATERIALS[0], assetId: 'different' }, MATERIALS[1]] })
    const item = { preview_path: String(preview.preview_path), idempotency_key: String(preview.idempotencyKey) }
    const submit = mode === 'single'
      ? submitVideoMethod(clientFor(provider), ledger, { ...item, project_dir: directory })
      : submitVideoBatchMethod(clientFor(provider), ledger, { items: [item] },
        { concurrency: 2, maxItems: 10 })
    const detail: unknown = expect.stringContaining('IMAGE_REFERENCE_CONFLICT')
    await expect(submit).rejects.toMatchObject({ code: 'CONTRACT_CHANGED', detail })
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('returns the generation check reminder without any provider write', async () => {
    const provider: FakeProvider = { calls: [], storyboard: structuredClone(STORYBOARD), tasks: [], subtasks: {} }
    const result = await prepareVideoMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, project_dir: await project() })
    expect(result.next).toContain('仅当本次请求包含已授权生成时，按系统提示词中的固定自检清单')
    expect(result.next).not.toContain('角色/场景/道具/音频是否都已@引用')
    expect(result.next).toContain('submit_video 或 submit_video_batch')
    expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
  })

  it('refuses empty subjects without creating a preview or reserving a write', async () => {
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      storyboardMaterialList: [], modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt: 'A quiet street' }) } }
    const directory = await project()
    await expect(prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: directory }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT',
        detail: '缺少视频主体素材：当前主体视频模式至少需要一张已绑定的图片主体。本次调用尚未进入账本，尚未发出远端付费请求。' })
    expect(await readdir(directory)).toEqual(['project_config.json'])
    expect(await ledger.records()).toEqual([])
    expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
  })

  it('reads a repeated parent once and refuses conflicting material identity before writing a preview', async () => {
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      storyboardMaterialList: [MATERIALS[0], { ...MATERIALS[1], materialAssetId: 81285 }] } }
    await expect(prepareVideoMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, project_dir: await project() })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(provider.calls.filter(call => call.path.startsWith('/aigc/asset/'))).toHaveLength(1)
    expect(putCalls(provider)).toEqual([])
  })
  it.each([
    { label: 'unreadable page', page: () => ({ total: 1, rows: null }) },
    { label: 'nonnumeric total', page: () => ({ total: '2', rows: SUBJECT_ROWS }) },
    { label: 'nonobject row', page: () => [null] },
    { label: 'negative total', page: () => ({ total: -1, rows: [] }) },
    { label: 'overflowing total', page: () => ({ total: 1, rows: SUBJECT_ROWS }) },
    { label: 'noninteger subject ID', page: () => ({ total: 2, rows: [{ ...SUBJECT_ROWS[0], id: 1.5 }, SUBJECT_ROWS[1]] }) },
    { label: 'zero subject ID', page: () => ({ total: 2, rows: [{ ...SUBJECT_ROWS[0], id: 0 }, SUBJECT_ROWS[1]] }) },
    { label: 'blank subject ID', page: () => ({ total: 2, rows: [{ ...SUBJECT_ROWS[0], id: ' ' }, SUBJECT_ROWS[1]] }) },
    { label: 'empty incomplete page', page: () => ({ total: 3, rows: [] }) },
    { label: 'changing total', page: (page: number) => ({ total: page === 1 ? 3 : 4, rows: SUBJECT_ROWS }) },
    { label: 'page limit', page: () => Array.from({ length: 100 }, (_, id) => ({ id, assetId: 999999 })) },
  ])('refuses a subject inventory with $label before writing a preview', async ({ page }) => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {}, subjectPage: page }
    const directory = await project()
    await expect(prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: directory }))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    await expect(readFile(join(directory, 'video_tasks', 'preview'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(putCalls(provider)).toEqual([])
  })

  it('accepts a list alias containing a complete subject inventory', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {},
      subjectPage: () => ({ total: 2, list: SUBJECT_ROWS }) }
    expect(await prepareVideoMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, project_dir: await project() })).toMatchObject({ status: 'prepared' })
  })

  it('accepts string material identities without changing their parent bindings', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {},
      subjectPage: () => ({ total: SUBJECT_ROWS.length, rows: SUBJECT_ROWS.map(row => ({ ...row, id: String(row.id) })) }) }
    expect(await prepareVideoMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, project_dir: await project() })).toMatchObject({ status: 'prepared' })
  })

  it('rejects an invalid subject total before preparing a generation', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {},
      subjectPage: () => ({ total: 'invalid', rows: SUBJECT_ROWS }) }
    await expect(prepareVideoMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, project_dir: await project() })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
  })
  it('requires explicit reselection after marker labels change even when their keys stay the same', async () => {
    const provider: FakeProvider = { calls: [], storyboard: structuredClone(STORYBOARD), tasks: [], subtasks: {} }
    const directory = await project()
    const oldConfig = JSON.parse(String(provider.storyboard.modelConfig)) as Record<string, unknown>
    const prompt = String(oldConfig.prompt).replace(/@\[([^\]]+)\]\(lead\)/, '@[另一称呼](lead)')
    const plan = await storyboardEditMethod(clientFor(provider), ledger, { method: 'edit_preview',
      project_dir: directory, script_id: 2708, storyboard_id: 916953, changes: { prompt } }, { concurrency: 2, maxItems: 10 })
    expect(await storyboardEditMethod(clientFor(provider), ledger, { method: 'edit_apply',
      project_dir: directory, script_id: 2708, preview_path: String(plan.preview_path),
      idempotency_key: String(plan.fingerprint) }, { concurrency: 2, maxItems: 10 })).toMatchObject({ status: 'needs_reselect' })
    await expect(prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: directory }))
      .rejects.toThrow('select_assets')
    provider.storyboard = { ...provider.storyboard, modelConfig: JSON.stringify({ ...oldConfig,
      prompt: `${prompt}；改动动作但保留标记` }) }
    await expect(prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: directory }))
      .rejects.toThrow('select_assets')
    await selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953, idempotency_key: 'reselect-label',
      selections: [{ material_key: 'lead', asset_id: 81285 }, { material_key: 'guest', asset_id: 83670 }] })
    expect(typeof (await prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: directory })).preview_path)
      .toBe('string')
  })
  it('writes one atomic preview under video_tasks and sends no PUT', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const directory = await realpath(await project())
    const result = await prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953,
      project_dir: directory })
    expect(putCalls(provider)).toHaveLength(0)
    expect(result.preview_path).toBe(join(directory, 'video_tasks',
      `storyboard-916953-${String(result.idempotencyKey).slice(0, 12)}.storyboard-native.prepared.json`))
    expect(result.content_duration_ms).toBe(7000)
    const written = JSON.parse(await readFile(String(result.preview_path), 'utf8')) as Record<string, unknown>
    expect(written.operation).toBe('prepare_storyboard_native_video')
    expect((written.payload as Record<string, unknown>).isGenerate).toBe(1)
    expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
  })

  it('prepares repeated Prompt references without adding duplicate bound assets or sending PUT', async () => {
    const prompt = `${PROMPT}；再次出现 @[陆沉舟](lead) 和 @[苏晚](guest)`
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt }) }, tasks: [], subtasks: {} }
    const result = await prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953,
      project_dir: await project() })
    const preview = JSON.parse(await readFile(String(result.preview_path), 'utf8')) as NativeVideoPreview
    expect(result.status).toBe('prepared')
    expect(preview.assetSummary.orderedAssets.map(asset => asset.materialKey)).toEqual(['lead', 'guest'])
    expect((JSON.parse(String(preview.payload.modelConfig)) as { prompt: string }).prompt).toBe(prompt)
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('preserves a supplied prompt exactly and does not bind people mentioned outside the visible cast', async () => {
    const prompt = '  出镜人物：陆沉舟、苏晚\r\n'
      + `${PROMPT}。\r\n陆沉舟穿旧西装，说：“明天徐耀会来。”\r\n`
      + '沈川的画外心声：“我记得母亲。”\r\n动作保持过去时描述，停留2秒。  '
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt }) }, tasks: [], subtasks: {} }
    const result = await prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953,
      project_dir: await project() })
    const preview = JSON.parse(await readFile(String(result.preview_path), 'utf8')) as NativeVideoPreview
    expect(JSON.parse(String(preview.payload.modelConfig))).toMatchObject({ prompt })
    expect(preview.assetSummary.orderedAssets.map(asset => asset.materialKey)).toEqual(['lead', 'guest'])
    expect(provider.calls.filter(call => call.path.startsWith('/aigc/asset/')).map(call => call.path))
      .toEqual(['/aigc/asset/81285', '/aigc/asset/83670'])
    expect(result.next).toContain('用户最新请求若为只预览或先看，到此展示结果')
    expect(result.next).toContain('不沿用此前制作授权进入付费提交')
    expect(preview.nextAction).toContain('不沿用此前制作授权提交')
    expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
    expect(await ledger.records()).toEqual([])
  })

  it('keeps the saved prompt unchanged through a free asset-selection write and preparation', async () => {
    const prompt = `  ${PROMPT}\r\n原文动作和台词保持不变。  `
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt }), storyboardMaterialList: [] } }
    const client = clientFor(provider)
    expect(await selectAssetsMethod(client, ledger, { storyboard_id: 916953,
      idempotency_key: 'exact-prompt-selection', selections: [
        { material_key: 'lead', asset_id: 81285 }, { material_key: 'guest', asset_id: 83670 },
      ] })).toMatchObject({ status: 'applied', paid_requests: 0 })
    const result = await prepareVideoMethod(client, ledger, { storyboard_id: 916953, project_dir: await project() })
    const preview = JSON.parse(await readFile(String(result.preview_path), 'utf8')) as NativeVideoPreview
    expect(JSON.parse(String(putCalls(provider)[0]!.body!.modelConfig))).toMatchObject({ prompt })
    expect(JSON.parse(String(provider.storyboard.modelConfig))).toMatchObject({ prompt })
    expect(JSON.parse(String(preview.payload.modelConfig))).toMatchObject({ prompt })
    expect(putCalls(provider)).toHaveLength(1)
    expect(putCalls(provider)[0]!.body!.isGenerate).toBe(0)
  })


  it.each([
    { label: 'conflicting image group order', prompt: '@[苏晚](guest) @[陆沉舟](lead) @[苏晚](guest)' },
    { label: 'unknown marker', prompt: '@[陆沉舟](lead) @[未知](unknown) @[苏晚](guest)' },
  ])('rejects $label locally before writing a preview or sending PUT', async ({ label, prompt }) => {
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt }) }, tasks: [], subtasks: {} }
    const directory = await project()
    const preparation = prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953,
      project_dir: directory })
    await expect(preparation).rejects.toMatchObject({ code: label === 'conflicting image group order'
      ? 'CONTRACT_CHANGED' : 'INVALID_ARGUMENT' })
    await expect(preparation).rejects.toThrow(label === 'conflicting image group order'
      ? 'prepare_video stage=preview_validation; paid_request_sent=false' : 'PREPARE_VIDEO_IMAGE_MARKER_MISMATCH')
    expect(await readdir(directory)).toEqual(['project_config.json'])
    expect(await ledger.records()).toEqual([])
    expect(putCalls(provider)).toEqual([])
  })

  it.each([
    { field: 'sortOrder', value: 0, diagnostic: 'Audio reference is missing sortOrder' },
    { field: 'sortOrder', value: 2, diagnostic: 'Audio reference sortOrder must match its consecutive group position and prompt key order' },
    { field: 'materialUrl', value: 'not-a-url', diagnostic: 'Audio reference materialUrl is invalid' },
    { field: 'materialUrl', value: 'https://secret:private-token@example.test/voice.wav',
      diagnostic: 'Audio reference must use a credential-free HTTPS materialUrl' },
    { field: 'audioDuration', value: 16, diagnostic: 'Reference audio duration must be greater than 0 and at most 15 seconds' },
  ])('reports the local audio $field constraint without a preview or paid request', async ({ field, value, diagnostic }) => {
    const audio = { materialType: 'audio', materialKey: 'voice', sortOrder: 1,
      materialUrl: 'https://media.example/voice.wav', [field]: value }
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt: `${PROMPT} 声线@[陆沉舟](voice)` }),
      storyboardMaterialList: [...MATERIALS, audio] } }
    const directory = await project()
    await expect(prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: directory }))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED',
        detail: `prepare_video stage=preview_validation; paid_request_sent=false; ${diagnostic}` })
    expect(await readdir(directory)).toEqual(['project_config.json'])
    expect(await ledger.records()).toEqual([])
    expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
  })

  it('reports the selected model duration constraint before creating a preview or paid intent', async () => {
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, duration: 16 }) } }
    const directory = await project()
    await expect(prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: directory }))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED',
        detail: 'prepare_video stage=preview_validation; paid_request_sent=false; Duration must be an integer from 4 to 15 seconds' })
    expect(await readdir(directory)).toEqual(['project_config.json'])
    expect(await ledger.records()).toEqual([])
    expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
  })

  it('refuses a project bound to another scriptId and writes nothing', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const directory = await project(1, 'foreign')
    const preparation = prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: directory })
    await expect(preparation).rejects.toMatchObject({ code: 'PROJECT_BINDING_INVALID' })
    await expect(preparation).rejects.toThrow('与目标剧变项目不符')
    expect(await readdir(directory)).toEqual(['project_config.json'])
    expect(await ledger.records()).toEqual([])
    expect(putCalls(provider)).toEqual([])
  })

  it.each([
    { label: 'missing', configIsDirectory: false, detail: '未找到 project_config.json' },
    { label: 'unreadable', configIsDirectory: true, detail: '无法读取 project_config.json' },
  ])('reports a $label local project configuration without writing', async ({ configIsDirectory, detail }) => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const directory = join(root, 'bare')
    await mkdir(directory, { recursive: true })
    if (configIsDirectory) await mkdir(join(directory, 'project_config.json'))
    const preparation = prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: directory })
    await expect(preparation).rejects.toMatchObject({ code: 'PROJECT_BINDING_INVALID' })
    await expect(preparation).rejects.toThrow(detail)
    expect(await readdir(directory)).toEqual(configIsDirectory ? ['project_config.json'] : [])
    expect(await ledger.records()).toEqual([])
    expect(putCalls(provider)).toEqual([])
  })

  it('refuses a caller-supplied duration that disagrees with the live snapshot', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const directory = await project()
    await expect(prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: directory,
      content_duration_ms: 12000 })).rejects.toThrow()
  })
})

it.each(['no total', 'foreign project', 'unrelated reservation'] as const)('proves placeholder history before reuse: %s', async (scenario) => {
  const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, subtasks: {}, tasks: [],
    taskPage: () => scenario === 'no total' ? { rows: [] } : scenario === 'foreign project'
      ? { total: 1, rows: [{ id: 42, scriptId: 2709, taskType: 1 }] } : { total: 0, rows: [] } }
  await ledger.begin({ idempotencyKey: 'other-project', method: 'storyboard_native_submit', scriptId: 2709,
    videoStoryboardId: 916953, requestSha256: 'a'.repeat(64), beforeTaskIds: [] })
  const records = await ledger.records()
  const result = unusedCanvasPlaceholders(clientFor(provider), ledger, 2708,
    [{ id: 916953, episodeId: 441, episodeCount: 1 }], new AbortController().signal, 1)
  if (scenario === 'no total') await expect(result).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  else await expect(result).resolves.toBe(scenario === 'unrelated reservation')
  expect(await ledger.records()).toEqual(records)
  expect(putCalls(provider)).toEqual([])
})

describe('submit_video', () => {
  it.each(['linked', 'limit', 'conflict'] as const)('checks unresolved card evidence before reserving: %s', async (scenario) => {
    const identity = { scriptId: 2708, episodeId: 441, episodeCount: 1 }
    const task = { ...identity, id: 335343, taskType: 1, taskStatus: 'submit' }
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD, ...identity }, tasks: [], subtasks: {} }
    const file = await prepared(provider)
    if (scenario === 'limit') {
      provider.tasks = Array.from({ length: 101 }, (_, index) => ({ ...task, id: task.id + index, storyboardId: 10000 + index }))
    } else if (scenario === 'linked') {
      provider.tasks = [task]
    } else {
      const preview = JSON.parse(await readFile(file.previewPath, 'utf8')) as NativeVideoPreview
      provider.tasks = [{ ...task, storyboardId: 916953, subTaskList: [{ storyboardId: 916953 }] }]
      provider.subtasks['335343'] = [childOf(preview.payload, { ...identity, aigcVideoTaskId: 335344 })]
    }
    const signal = new AbortController().signal
    const client = clientFor(provider)
    const transport = transportFor(provider)
    const linked = new JubianClient({ credential: async () => 'fixture', fetch: async (url, init) => {
      const href = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
      if (href.endsWith('/aigc/storyboard/byStoryboard/916953')) {
        expect(init?.signal?.aborted).toBe(false)
        return Response.json({ code: 200, data: { list: [{ ...task, storyboardId: 916953 }] } })
      }
      return transport(url, init)
    } })
    const result = submitVideoMethod(scenario === 'linked' ? linked : client, ledger, {
      preview_path: file.previewPath, idempotency_key: file.idempotencyKey }, undefined, false, signal)
    if (scenario === 'conflict') await expect(result).resolves.toMatchObject({ status: 'reconcile_conflict', task_id: null })
    else await expect(result).rejects.toThrow(scenario === 'linked' ? '原卡关联' : 'VIDEO_TASK_SCAN_LIMIT')
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.find(file.idempotencyKey)).toBeUndefined()
  })

  it('forwards the recovery lifetime through every original-key provider read', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD,
      tasks: [{ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1, taskStatus: 'submit' }],
      subtasks: { '335343': [savedChild({ storyboard: STORYBOARD })] } }
    const file = await prepared(provider)
    const preview = JSON.parse(await readFile(file.previewPath, 'utf8')) as NativeVideoPreview
    await ledger.begin({ idempotencyKey: file.idempotencyKey, method: 'storyboard_native_submit',
      requestSha256: bodyHash(preview.payload), scriptId: 2708,
      beforeTaskIds: [], videoPreviewPath: await realpath(file.previewPath) })
    const original = await ledger.records()
    const client = clientFor(provider), request = vi.spyOn(client, 'request')
    const signal = new AbortController().signal
    try {
      expect(await recoverVideoSubmission(client, ledger, file.directory, file.idempotencyKey, signal))
        .toMatchObject({ replayed: true, outcome: 'unknown', status: 'submitted', task_id: '335343' })
      const requests = request.mock.calls.map(([value]) => value)
      expect(requests).toHaveLength(3)
      expect(requests.every(value => value.signal === signal)).toBe(true)
      expect(requests[0]?.method).toBe('GET')
      expect(requests[0]?.path).toContain('/admin/aigc/video/task/list?')
      expect(requests[1]).toMatchObject({ method: 'GET', path: '/admin/aigc/video/task/335343' })
      expect(requests[2]).toMatchObject({ method: 'POST', body: { aigcVideoTaskId: '335343' } })
      expect(putCalls(provider)).toEqual([])
      expect(await ledger.records()).toEqual(original)
    } finally { request.mockRestore() }
  })

  it('refuses a linked single preview before creating an intent or sending a PUT', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    const link = join(dirname(previewPath), 'linked.storyboard-native.prepared.json')
    await symlink(previewPath, link, 'file')
    await expect(submitVideoMethod(clientFor(provider), ledger, { preview_path: link, idempotency_key: idempotencyKey }))
      .rejects.toThrow()
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('does not invent a recovery key or query a provider for an unrecorded submission', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    expect(await recoverVideoSubmission(clientFor(provider), ledger, root, 'unrecorded')).toBeUndefined()
    expect(provider.calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('excludes an exact historical task present before the original dispatch', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey, directory } = await prepared(provider)
    const preview = JSON.parse(await readFile(previewPath, 'utf8')) as NativeVideoPreview
    provider.tasks.push({ id: 335343, scriptId: 2708, taskType: 1 })
    provider.subtasks['335343'] = [childOf(preview.payload)]
    await ledger.begin({ idempotencyKey, method: 'storyboard_native_submit', scriptId: 2708,
      requestSha256: bodyHash(preview.payload), beforeTaskIds: ['335343'], videoPreviewPath: previewPath })
    const original = await ledger.records()
    expect(await recoverVideoSubmission(clientFor(provider), ledger, directory, idempotencyKey))
      .toMatchObject({ status: 'reconcile_required', task_id: null, replayed: true })
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual(original)
  })

  it.each(['single', 'batch'] as const)('persists complete recovery metadata before the %s provider PUT', async (mode) => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    const preview = JSON.parse(await readFile(previewPath, 'utf8')) as NativeVideoPreview
    const observed: unknown[] = []
    provider.onPut = async (payload) => {
      const record = await new JubianLedger({ root: join(root, 'ledger') }).find(idempotencyKey)
      observed.push(record)
      expect(record).toMatchObject({ before_task_ids: [], video_preview_path: await realpath(previewPath),
        script_id: 2708, request_sha256: bodyHash(preview.payload), outcome: null })
      provider.tasks.push({ id: 335343, scriptId: 2708, taskType: 1 })
      provider.subtasks['335343'] = [childOf(payload)]
    }
    const args = { preview_path: previewPath, idempotency_key: idempotencyKey }
    if (mode === 'single') await submitVideoMethod(clientFor(provider), ledger, args)
    else await submitVideoBatchMethod(clientFor(provider), ledger, { items: [args] })
    expect(observed).toHaveLength(1)
    expect(putCalls(provider)).toHaveLength(1)
  })

  it.each(['single', 'batch'] as const)('awaits the watch fence before the %s paid transport', async (mode) => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    const beforeSend = vi.fn(async (key: string) => {
      expect(key).toBe(idempotencyKey)
      expect(putCalls(provider)).toHaveLength(0)
      throw new Error('WATCH_FENCE_UNAVAILABLE')
    })
    const args = { preview_path: previewPath, idempotency_key: idempotencyKey }
    if (mode === 'single') await expect(submitVideoMethod(clientFor(provider), ledger, args, undefined, false, undefined, beforeSend))
      .rejects.toThrow('WATCH_FENCE_UNAVAILABLE')
    else await expect(submitVideoBatchMethod(clientFor(provider), ledger, { items: [args] },
      resolveVideoBatchOptions(), undefined, beforeSend))
      .resolves.toMatchObject({ results: [{ put_sent: false, put_ambiguous: false, outcome: 'unknown' }] })
    expect(beforeSend).toHaveBeenCalledOnce()
    expect(putCalls(provider)).toHaveLength(0)
    expect((await ledger.find(idempotencyKey))?.outcome).toBe('unknown')
    await submitVideoMethod(clientFor(provider), ledger, args)
    expect(putCalls(provider)).toHaveLength(0)
  })

  it('does not rebuild or charge when an original recovery intent disappears between ledger reads', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    const preview = JSON.parse(await readFile(previewPath, 'utf8')) as NativeVideoPreview
    const { record } = await ledger.begin({ idempotencyKey, method: 'storyboard_native_submit', scriptId: 2708,
      requestSha256: bodyHash(preview.payload), beforeTaskIds: [], videoPreviewPath: previewPath })
    provider.calls.length = 0
    const find = vi.spyOn(ledger, 'find').mockResolvedValueOnce(record).mockResolvedValueOnce(undefined)
    try {
      await expect(recoverVideoSubmission(clientFor(provider), ledger, dirname(dirname(previewPath)), idempotencyKey))
        .rejects.toThrow('No recorded video submission')
    } finally { find.mockRestore() }
    expect(provider.calls).toEqual([])
    expect(await ledger.records()).toHaveLength(1)
  })

  it.each([false, true])('preserves payload formatting and reconciles one synthetic submission, multiline=%s', async (multiline) => {
    const prompt = multiline ? `  ${PROMPT}\r\n\r\n【镜头1】\r\n先放下水桶，再说话。  ` : PROMPT
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, duration: '10', prompt }) }, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    const frozen = await readFile(previewPath, 'utf8')
    const preview = JSON.parse(frozen) as NativeVideoPreview
    expect(JSON.parse(String(preview.payload.modelConfig))).toMatchObject({ duration: 10, prompt })
    expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
    expect(await ledger.records()).toEqual([])
    provider.onPut = (payload) => {
      expect(JSON.parse(String(payload.modelConfig))).toMatchObject({ duration: 10, prompt })
      provider.tasks.push({ id: 335343, scriptId: 2708, taskType: 1 })
      provider.subtasks['335343'] = [childOf(payload, { modelConfig: JSON.stringify({
        ...JSON.parse(String(payload.modelConfig)), prompt: prompt.replace(/\s+/g, ' '),
      }) })]
    }
    const args = { preview_path: previewPath, idempotency_key: idempotencyKey }
    expect(await submitVideoMethod(clientFor(provider), ledger, args)).toMatchObject({ status: 'submitted', put_sent: true })
    provider.storyboard.modelConfig = JSON.stringify({ ...MODEL_CONFIG, duration: '10' })
    expect(await submitVideoMethod(clientFor(provider), ledger, args)).toMatchObject({ status: 'submitted', replayed: true })
    expect(putCalls(provider)).toHaveLength(1)
    expect(await ledger.records()).toHaveLength(1)
    expect(await readFile(previewPath, 'utf8')).toBe(frozen)
  })
  it.each([false, true])('keeps channel fallback evidence on a matched provider receipt, upstream=%s', async (upstream) => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {},
      subjectPage: () => ({ total: SUBJECT_ROWS.length, rows: SUBJECT_ROWS.map(row => row.assetId === 81285
        ? { ...row, extAssetId: 'known-lead', extGroupId: 'known-group' } : row) }) }
    const { previewPath, idempotencyKey } = await prepared(provider)
    const preview = JSON.parse(await readFile(previewPath, 'utf8')) as NativeVideoPreview
    const recordTask = (payload: Record<string, unknown>) => {
      provider.tasks.push({ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1 })
      const rows = payload.storyboardMaterialList as Record<string, unknown>[]
      provider.subtasks['335343'] = [childOf(payload, { imageMaterials: rows.map(({ extAssetId: _asset, ...row }) => row) })]
    }
    if (upstream) recordTask(preview.payload)
    else provider.onPut = recordTask
    const result = await submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath, idempotency_key: idempotencyKey })
    expect(result).toMatchObject({ status: upstream ? 'already_submitted' : 'submitted',
      task_id: '335343', warnings: [expect.stringContaining('通道')] })
    expect(putCalls(provider)).toHaveLength(upstream ? 0 : 1)
  })

  it.each([100, 101, 266])('submits and replays with a null episode id and %i foreign-episode tasks', async (count) => {
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD, episodeId: null, episodeCount: 76 },
      tasks: Array.from({ length: count }, (_, index) => ({ id: 100000 + index, scriptId: 2708,
        taskType: 1, episode_id: 93837, episode_count: 85 })), subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    const frozen = await readFile(previewPath, 'utf8')
    provider.onPut = (payload) => {
      expect(payload.episodeId).toBeNull()
      provider.tasks.push({ id: 335343, scriptId: 2708, taskType: 1, episode_id: 93828, episode_count: 76 })
      provider.subtasks['335343'] = [childOf(payload)]
    }
    const args = { preview_path: previewPath, idempotency_key: idempotencyKey }
    expect(await submitVideoMethod(clientFor(provider), ledger, args)).toMatchObject({
      status: 'submitted', task_id: '335343', put_sent: true })
    expect(await submitVideoMethod(clientFor(provider), ledger, args)).toMatchObject({
      status: 'submitted', replayed: true, task_id: '335343' })
    expect(putCalls(provider)).toHaveLength(1)
    expect(await ledger.records()).toHaveLength(1)
    expect(provider.calls.filter(call => /\/task\/\d+$/.test(call.path))
      .every(call => call.path.endsWith('/335343'))).toBe(true)
    expect(await readFile(previewPath, 'utf8')).toBe(frozen)
  })

  it('allows the same 266 foreign-episode tasks when the preview carries its episode id', async () => {
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD, episodeId: 93828, episodeCount: 76 },
      tasks: Array.from({ length: 266 }, (_, index) => ({ id: 100000 + index, scriptId: 2708,
        taskType: 1, episodeId: 93837, episodeCount: 85 })), subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    await expect(submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey })).resolves.toMatchObject({ put_sent: true })
    expect(putCalls(provider)).toHaveLength(1)
    expect(provider.calls.filter(call => /\/task\/\d+$/.test(call.path))).toHaveLength(0)
  })

  it('submits a batch with null episode ids and 266 historical tasks, then replays without a second PUT', async () => {
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD, episodeId: null, episodeCount: 76 },
      tasks: Array.from({ length: 266 }, (_, index) => ({ id: 100000 + index, scriptId: 2708,
        taskType: 1, episodeId: 93837, episodeCount: 85 })), subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    provider.onPut = (payload) => {
      provider.tasks.push({ id: 335343, scriptId: 2708, taskType: 1, episodeId: 93828, episodeCount: 76 })
      provider.subtasks['335343'] = [childOf(payload)]
    }
    const args = { items: [{ preview_path: previewPath, idempotency_key: idempotencyKey }] }
    expect(await submitVideoBatchMethod(clientFor(provider), ledger, args)).toMatchObject({ submitted: 1,
      reconcile_required: 0, results: [{ status: 'submitted', task_id: '335343' }] })
    expect(await submitVideoBatchMethod(clientFor(provider), ledger, args)).toMatchObject({ submitted: 1,
      results: [{ replayed: true, status: 'submitted', task_id: '335343' }] })
    expect(putCalls(provider)).toHaveLength(1)
    expect(await ledger.records()).toHaveLength(1)
  })

  it.each(['missing', 'same'])('refuses more than 100 %s-episode tasks with a scan diagnostic and zero writes', async (kind) => {
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD, episodeId: null, episodeCount: 76 },
      tasks: Array.from({ length: 101 }, (_, index) => ({ id: 100000 + index, scriptId: 2708,
        taskType: 1, ...(kind === 'same' ? { episodeCount: 76 } : {}) })), subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    for (const run of [() => submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey }), () => submitVideoBatchMethod(clientFor(provider), ledger,
      { items: [{ preview_path: previewPath, idempotency_key: idempotencyKey }] })]) {
      const submission = run()
      await expect(submission).rejects.toHaveProperty('code', 'VIDEO_TASK_EVIDENCE_INVALID')
      await expect(submission).rejects.toThrow('VIDEO_TASK_SCAN_LIMIT: storyboard 916953 has 101 candidate tasks')
    }
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('refuses contradictory episode axes before single or batch charges', async () => {
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD, episodeId: 93828, episodeCount: 76 },
      tasks: [{ id: 100000, scriptId: 2708, taskType: 1, episodeId: 93828, episodeCount: 85 }], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    for (const run of [() => submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey }), () => submitVideoBatchMethod(clientFor(provider), ledger,
      { items: [{ preview_path: previewPath, idempotency_key: idempotencyKey }] })]) {
      const submission = run()
      await expect(submission).rejects.toHaveProperty('code', 'VIDEO_TASK_EVIDENCE_INVALID')
      await expect(submission).rejects.toThrow('VIDEO_EPISODE_CONFLICT')
    }
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('reconciles a lost PUT response with a null episode id without sending again', async () => {
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD, episodeId: null, episodeCount: 76 },
      tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    const accepted = Promise.withResolvers<undefined>()
    const loseReply = Promise.withResolvers<undefined>()
    provider.onPut = async (payload) => {
      provider.tasks.push({ id: 335343, scriptId: 2708, taskType: 1, episode_id: 93828, episode_count: 76 })
      provider.subtasks['335343'] = [childOf(payload)]
      accepted.resolve(undefined)
      await loseReply.promise
      throw new Error('Lost response after accepted write')
    }
    const args = { preview_path: previewPath, idempotency_key: idempotencyKey }
    const first = submitVideoMethod(clientFor(provider), ledger, args)
    await accepted.promise
    try {
      const follower = new JubianLedger({ root: ledger.root })
      expect(await submitVideoMethod(clientFor(provider), follower, args)).toMatchObject({
        status: 'submitted', replayed: true, put_sent: false, task_id: '335343' })
    } finally { loseReply.resolve(undefined) }
    expect(await first).toMatchObject({
      status: 'reconcile_required', put_ambiguous: true, outcome: 'unknown' })
    const restarted = new JubianLedger({ root: ledger.root })
    expect(await submitVideoMethod(clientFor(provider), restarted, args)).toMatchObject({
      status: 'submitted', replayed: true, task_id: '335343', outcome: 'unknown' })
    expect(putCalls(provider)).toHaveLength(1)
    expect(await ledger.records()).toHaveLength(1)
  })

  it('rejects a historical empty preview without ledger writes or any HTTP request', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath } = await prepared(provider)
    const preview = JSON.parse(await readFile(previewPath, 'utf8')) as NativeVideoPreview
    preview.payload.storyboardMaterialList = []
    preview.payload.modelConfig = JSON.stringify({ ...MODEL_CONFIG, prompt: 'A quiet street', materialList: [] })
    preview.assetSummary = { count: 0, orderedAssets: [] }
    preview.idempotencyKey = stableSha256(submissionSemantics(preview.payload))
    const serialized = JSON.stringify(preview)
    await writeFile(previewPath, serialized)
    await expect(submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath,
      idempotency_key: preview.idempotencyKey })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT',
      detail: '缺少视频主体素材：当前主体视频模式至少需要一张已绑定的图片主体。本次调用尚未进入账本，尚未发出远端付费请求。' })
    expect(provider.calls).toEqual([])
    expect(await ledger.records()).toEqual([])
    expect(await readFile(previewPath, 'utf8')).toBe(serialized)
  })

  /** One prepared project, ready to be submitted against. */
  interface Prepared {
    directory: string
    previewPath: string
    idempotencyKey: string
  }

  /** Prepare a project and then submit against it, recording what the provider saw. */
  async function prepared(provider: FakeProvider): Promise<Prepared> {
    const directory = await project()
    const preview = await prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953,
      project_dir: directory })
    provider.calls.length = 0
    return { directory, previewPath: String(preview.preview_path),
      idempotencyKey: String(preview.idempotencyKey) }
  }

  it.each(['2.00', '2.01'])('keeps the same key through a price rise and one covered charge at %s', async (amount) => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const transport = transportFor(provider)
    let price = 1
    const catalogue = () => [
      { id: 11, standardId: 11, modelId: MODEL_CONFIG.modelId, platformId: MODEL_CONFIG.platformId,
        genTypes: [{ id: 7, type: 3 }], unit: '元/条',
        videoStandards: [{ id: 91, modelId: MODEL_CONFIG.modelId, ratio: '9:16', resolution: '720p', price }] },
    ]
    const client = new JubianClient({ credential: async () => 'fixture', fetch: async (url, init) => {
      const address = url instanceof Request ? url.url : url instanceof URL ? url.href : url
      if (!address.includes('/model/charge/getSelectList')) return transport(url, init)
      return Response.json({ code: 200, data: catalogue() })
    } })
    const preview = await prepareVideoMethod(client, ledger, { storyboard_id: 916953, project_dir: await project() })
    const key = String(preview.idempotencyKey)
    const submit = (offer: string) => submitVideoMethod(client, ledger, { preview_path: String(preview.preview_path),
      idempotency_key: key, estimated_cost_cny: offer, estimate_basis: 'Current per-video rate' })
    price = 2
    await expect(submit('1.99')).rejects.toThrow('原卡目录估算已升至 2.00 元')
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])
    let reads = 0
    const read = async () => {
      reads++
      return await ledger.find(key) ? null : undefined
    }
    expect(await increasedVideoEstimate(ledger.root, key, 'invalid', read)).toBeUndefined()
    expect(reads).toBe(0)
    const [pack] = await readVideoBatchPreviews([{ preview_path: String(preview.preview_path), idempotency_key: key }], 1)
    if (!pack) throw new Error('missing prepared card')
    price = 1
    const lower = videoEstimate(pack.preview, catalogue(), 1)
    expect(lower?.cents).toBe(100)
    expect(await increasedVideoEstimate(ledger.root, key, amount, lower)).toBeUndefined()
    const reason: unknown = expect.stringContaining('当前价格无法核实')
    expect(await increasedVideoEstimate(ledger.root, key, '1.99', read)).toMatchObject({ video_estimate: null, reason })
    expect(reads).toBe(1)
    expect(await increasedVideoEstimate(ledger.root, key, amount, () => lower)).toBeUndefined()
    expect(await increasedVideoEstimate(ledger.root, key, '1.99', read)).toBeUndefined()
    expect(reads).toBe(2)
    price = 2
    await expect(submit('1.99')).rejects.toThrow('原卡目录估算已升至 2.00 元')
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])
    provider.onPut = (payload) => {
      provider.tasks = [{ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1 }]
      provider.subtasks['335343'] = [childOf(payload)]
    }
    expect(await submit(amount)).toMatchObject({ status: 'submitted', task_id: '335343' })
    expect(await submit(amount)).toMatchObject({ status: 'submitted', task_id: '335343', replayed: true })
    expect(await increasedVideoEstimate(ledger.root, key, '1.99', read)).toBeUndefined()
    expect(reads).toBe(3)
    expect(putCalls(provider)).toHaveLength(1)
    expect(await ledger.records()).toMatchObject([{ idempotency_key: key, quoted_amount: amount }])
  })

  it('checks an unlinked canonical preview without dispatching and then honors its manual hold', async () => {
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD, episodeId: 130221, episodeCount: 1 },
      tasks: [], subtasks: {} }
    const file = await prepared(provider)
    const packs = [{ previewPath: await realpath(file.previewPath), key: file.idempotencyKey }]
    await expect(assertNewNativeDispatchAllowed(ledger, packs)).resolves.toEqual(new Map())
    await writeFile(join(file.directory, 'pipeline_state.json'), JSON.stringify({ episodes: { '1': {
      video_tasks: { status: 'blocked', status_source: 'manual', metadata: { script_id: 2708, provider_episode_id: 130221 } },
    } } }))
    await expect(assertNewNativeDispatchAllowed(ledger, packs)).rejects.toThrow('EPISODE_PAID_HOLD')
    expect(provider.calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it.each(['single', 'batch'] as const)('honors a matching manual hold on a new %s submission', async (kind) => {
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD, episodeId: 130221, episodeCount: 1 }, tasks: [], subtasks: {} }
    const file = await prepared(provider)
    const args = { preview_path: file.previewPath, idempotency_key: file.idempotencyKey }
    const setStage = (episode: string, providerEpisodeId: number = 130221) => writeFile(join(file.directory, 'pipeline_state.json'),
      JSON.stringify({ episodes: { [episode]: { video_tasks: { status: 'blocked', status_source: 'manual',
        metadata: { script_id: 2708, provider_episode_id: providerEpisodeId } } } } }))
    const submit = () => kind === 'single' ? submitVideoMethod(clientFor(provider), ledger, args)
      : submitVideoBatchMethod(clientFor(provider), ledger, { items: [args] })

    await setStage('01')
    await expect(submit()).rejects.toThrow('EPISODE_PAID_HOLD')
    await setStage('02')
    await expect(submit()).rejects.toThrow('EPISODE_PAID_HOLD')
    expect(provider.calls).toEqual([])
    expect(await ledger.records()).toEqual([])

    await setStage('02', 130222)
    provider.onTaskList = () => setStage('01')
    await expect(submit()).rejects.toThrow('EPISODE_PAID_HOLD')
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])
    delete provider.onTaskList

    await setStage('02', 130222)
    await submit()
    expect(putCalls(provider)).toHaveLength(1)
    await setStage('01')
    await expect(submit()).resolves.toBeDefined()
    expect(putCalls(provider)).toHaveLength(1)
    expect(await ledger.records()).toHaveLength(1)
  })

  it.each([true, false])('refuses unverifiable manual hold state before a new submission, malformed=%s', async (malformed) => {
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD, episodeCount: 1 }, tasks: [], subtasks: {} }
    const file = await prepared(provider)
    const state = { episodes: { '01': { video_tasks: { status: 'blocked', status_source: 'manual',
      metadata: { script_id: 2708, provider_episode_id: 130221 } } } } }
    await writeFile(join(file.directory, 'pipeline_state.json'), malformed ? '{' : JSON.stringify(state))
    await expect(submitVideoMethod(clientFor(provider), ledger, { preview_path: file.previewPath,
      idempotency_key: file.idempotencyKey })).rejects.toThrow(malformed ? 'EPISODE_STATE_UNREADABLE' : 'EPISODE_PAID_HOLD')
    expect(provider.calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('re-reads a transiently truncated operator state before reserving one video', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const file = await prepared(provider)
    const statePath = join(file.directory, 'pipeline_state.json')
    await writeFile(statePath, '{')
    const warnings = new Set<string>()
    const pending = submitVideoMethod(clientFor(provider), ledger, { preview_path: file.previewPath,
      idempotency_key: file.idempotencyKey }, undefined, false, undefined, undefined, warnings)
    await vi.waitFor(() => { expect(warnings.size).toBe(1) }, { interval: 1 })
    await writeFile(statePath, '{"episodes":{}}')
    await pending
    expect(putCalls(provider)).toHaveLength(1)
    expect(await ledger.records()).toHaveLength(1)
  })

  it.each([null, [], { episodes: null }, { episodes: [] }])
  ('refuses malformed persisted hold records %j before a new dispatch', async (state) => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const file = await prepared(provider)
    const path = join(file.directory, 'pipeline_state.json')
    const packs = [{ previewPath: file.previewPath, key: file.idempotencyKey }]
    await writeFile(path, JSON.stringify(state))
    await expect(assertNewNativeDispatchAllowed(ledger, packs)).rejects.toThrow('EPISODE_STATE_UNREADABLE')
    await writeFile(path, JSON.stringify({ episodes: {} }))
    await expect(assertNewNativeDispatchAllowed(ledger, packs)).resolves.toEqual(new Map())
    expect(provider.calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('refuses a hold path that is a directory without admitting a paid intent', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const file = await prepared(provider)
    await mkdir(join(file.directory, 'pipeline_state.json'))
    await expect(assertNewNativeDispatchAllowed(ledger,
      [{ previewPath: file.previewPath, key: file.idempotencyKey }])).rejects.toThrow('EPISODE_STATE_UNREADABLE')
    expect(provider.calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('keeps an already-recorded watch read-only while a manual hold blocks fresh dispatch', async () => {
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD, episodeId: 130221, episodeCount: 1 },
      tasks: [], subtasks: {} }
    const file = await prepared(provider)
    const { payload } = JSON.parse(await readFile(file.previewPath, 'utf8')) as NativeVideoPreview
    await ledger.begin({ idempotencyKey: file.idempotencyKey, scriptId: 2708, method: 'storyboard_native_submit',
      requestSha256: bodyHash(payload) })
    const records = await ledger.records()
    await writeFile(join(file.directory, 'pipeline_state.json'), JSON.stringify({ episodes: { '1': {
      video_tasks: { status: 'blocked', status_source: 'manual', metadata: { script_id: 2708, provider_episode_id: 130221 } },
    } } }))
    await expect(assertNewNativeDispatchAllowed(ledger,
      [{ previewPath: file.previewPath, key: file.idempotencyKey }])).resolves.toEqual(new Map())
    expect(provider.calls).toEqual([])
    await expect(reconcileRecordedVideo(clientFor(provider), ledger,
      { preview_path: file.previewPath, idempotency_key: file.idempotencyKey }))
      .resolves.toMatchObject({ replayed: true, status: 'reconcile_required' })
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual(records)
  })

  it.each([
    null,
    { video_tasks: { status: 'completed' } },
    { video_tasks: { status: 'blocked', status_source: 'auto', metadata: { script_id: 2708 } } },
    { video_tasks: { status: 'blocked', status_source: 'manual', metadata: { script_id: 2709 } } },
  ])('does not interpret an unrelated stage %j as an operator hold', async (stage) => {
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD, episodeId: 130221, episodeCount: 1 },
      tasks: [], subtasks: {} }
    const file = await prepared(provider)
    await writeFile(join(file.directory, 'pipeline_state.json'), JSON.stringify({ episodes: { '1': stage } }))
    await expect(assertNewNativeDispatchAllowed(ledger,
      [{ previewPath: file.previewPath, key: file.idempotencyKey }])).resolves.toEqual(new Map())
    expect(provider.calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it.each(['130221', Number.MAX_SAFE_INTEGER + 1, 0, 1.5])
  ('refuses a matching episode-count hold with unverifiable provider ID %j', async (providerEpisodeId) => {
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD, episodeId: 130221, episodeCount: 1 },
      tasks: [], subtasks: {} }
    const file = await prepared(provider)
    const path = join(file.directory, 'pipeline_state.json')
    const state = (id: string | number) => ({ episodes: { '1': { video_tasks: { status: 'blocked', status_source: 'manual',
      metadata: { script_id: 2708, provider_episode_id: id } } } } })
    const packs = [{ previewPath: file.previewPath, key: file.idempotencyKey }]
    await writeFile(path, JSON.stringify(state(providerEpisodeId)))
    await expect(assertNewNativeDispatchAllowed(ledger, packs)).rejects.toThrow('EPISODE_PAID_HOLD')
    await writeFile(path, JSON.stringify(state(130222)))
    await expect(assertNewNativeDispatchAllowed(ledger, packs)).resolves.toEqual(new Map())
    expect(provider.calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it.each(['single', 'batch'] as const)('checks the physical project hold through a linked video_tasks directory for %s', async (kind) => {
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD, episodeId: 130221, episodeCount: 50 },
      tasks: [], subtasks: {} }
    const file = await prepared(provider)
    const hold = JSON.stringify({ episodes: {
      '50': { video_tasks: { status: 'blocked', status_source: 'manual',
        metadata: { script_id: 2708, provider_episode_id: 130221 } } },
    } })
    const state = join(file.directory, 'pipeline_state.json')
    await writeFile(state, hold)
    const alias = await project(2708, 'alias')
    const linkedTasks = join(alias, 'video_tasks')
    await symlink(join(file.directory, 'video_tasks'), linkedTasks, process.platform === 'win32' ? 'junction' : 'dir')
    const args = { preview_path: join(linkedTasks, basename(file.previewPath)), idempotency_key: file.idempotencyKey }

    const submit = () => kind === 'single' ? submitVideoMethod(clientFor(provider), ledger, args)
      : submitVideoBatchMethod(clientFor(provider), ledger, { items: [args] })
    const watch = () => assertNewNativeDispatchAllowed(ledger, [{ previewPath: args.preview_path, key: file.idempotencyKey }])
    await expect(submit()).rejects.toThrow('EPISODE_PAID_HOLD')
    await expect(watch()).rejects.toThrow('EPISODE_PAID_HOLD')
    expect(provider.calls).toEqual([])
    expect(await ledger.records()).toEqual([])

    await writeFile(state, '{}')
    await expect(watch()).resolves.toEqual(new Map())
    await expect(submit()).resolves.toBeDefined()
    expect(putCalls(provider)).toHaveLength(1)
    await writeFile(state, hold)
    await expect(submit()).resolves.toBeDefined()
    expect(putCalls(provider)).toHaveLength(1)
    expect(await ledger.records()).toHaveLength(1)
  })

  it.each(['single', 'batch'])('refuses a changed conversation model before a new %s reservation', async (kind) => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const file = await prepared(provider)
    const args = { preview_path: file.previewPath, idempotency_key: file.idempotencyKey,
      estimated_cost_cny: '1.00', estimate_basis: 'fixture' }
    const check = vi.fn(() => { throw new Error('SESSION_VIDEO_SELECTION_CHANGED') })
    const operation = kind === 'single' ? submitVideoMethod(clientFor(provider), ledger, args, check)
      : submitVideoBatchMethod(clientFor(provider), ledger, { items: [args] }, resolveVideoBatchOptions(), check)
    await expect(operation).rejects.toThrow('SESSION_VIDEO_SELECTION_CHANGED')
    expect(check).toHaveBeenCalledOnce()
    expect(provider.calls.filter(call => call.method === 'PUT')).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it.each(['inline', 'empty-prompt', 'nontext-prompt'])('refuses malformed stored replay evidence %s without sending', async (kind) => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const preparedFile = await prepared(provider)
    const preview = JSON.parse(await readFile(preparedFile.previewPath, 'utf8')) as {
      payload: Record<string, unknown>
      idempotencyKey: string
    }
    const config = JSON.parse(String(preview.payload.modelConfig)) as Record<string, unknown>
    if (kind !== 'inline') config.prompt = kind === 'empty-prompt' ? '' : 12
    preview.payload.modelConfig = kind === 'inline' ? config : JSON.stringify(config)
    preview.idempotencyKey = stableSha256(submissionSemantics(preview.payload))
    await writeFile(preparedFile.previewPath, JSON.stringify(preview))
    await ledger.begin({ idempotencyKey: preview.idempotencyKey, method: 'storyboard_native_submit',
      scriptId: 2708, requestSha256: bodyHash(preview.payload), quotedAmount: '1.00', quoteUnit: 'CNY' })
    await expect(submitVideoMethod(clientFor(provider), ledger,
      { preview_path: preparedFile.previewPath, idempotency_key: preview.idempotencyKey }))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(putCalls(provider)).toEqual([])
  })

  it('claims matching child identity even when the provider has not supplied a task status', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const preview = await prepared(provider)
    provider.onPut = (payload) => {
      provider.tasks = [{ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1 }]
      provider.subtasks['335343'] = [childOf(payload, { taskStatus: '' })]
    }
    expect(await submitVideoMethod(clientFor(provider), ledger,
      { preview_path: preview.previewPath, idempotency_key: preview.idempotencyKey }))
      .toMatchObject({ status: 'submitted', task_status: null })
  })

  it.each([
    { label: 'negative total', page: () => ({ total: -1, rows: [] }) },
    { label: 'duplicate IDs', page: () => ({ total: 2, rows: [{ id: 1 }, { id: 1 }] }) },
    { label: 'duplicate type-3 history', page: () => ({ total: 2, rows:
      Array.from({ length: 2 }, () => ({ id: 1, scriptId: 2708, taskType: 3 })) }) },
    { label: 'more rows than total', page: () => ({ total: 1, rows: [{ id: 1 }, { id: 2 }] }) },
    { label: 'short incomplete page', page: () => ({ total: 2, rows: [{ id: 1 }] }) },
    { label: 'changing total', page: (page: number) => ({ total: page === 1 ? 200 : 201,
      rows: Array.from({ length: 100 }, (_, index) => ({ id: page * 100 + index, storyboardId: 999999 })) }) },
    { label: 'page limit', page: (page: number) => Array.from({ length: 100 }, (_, index) =>
      ({ id: page * 100 + index, storyboardId: 999999 })) },
  ])('refuses a task inventory with $label before reserving or sending', async ({ page }) => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const preview = await prepared(provider)
    provider.taskPage = page
    await expect(submitVideoMethod(clientFor(provider), ledger,
      { preview_path: preview.previewPath, idempotency_key: preview.idempotencyKey })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('accepts a short bare task page and rejects excess hydration of possibly related tasks', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const preview = await prepared(provider)
    provider.taskPage = () => []
    expect(await submitVideoMethod(clientFor(provider), ledger,
      { preview_path: preview.previewPath, idempotency_key: preview.idempotencyKey }))
      .toMatchObject({ outcome: 'accepted', status: 'reconcile_required' })
    expect(putCalls(provider)).toHaveLength(1)
    provider.taskPage = page => ({ total: 101, rows: Array.from({ length: page === 1 ? 100 : 1 },
      (_, index) => ({ id: page * 100 + index, scriptId: 2708, taskType: 1 })) })
    await expect(submitVideoMethod(clientFor(provider), ledger,
      { preview_path: preview.previewPath, idempotency_key: preview.idempotencyKey })).rejects.toMatchObject({ code: 'VIDEO_TASK_EVIDENCE_INVALID' })
    expect(putCalls(provider)).toHaveLength(1)
  })

  it('refuses missing, corrupt, ambiguous and misplaced preview files before provider requests', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const preview = await prepared(provider)
    await expect(submitVideoMethod(clientFor(provider), ledger, { project_dir: root,
      storyboard_id: 916953, idempotency_key: preview.idempotencyKey })).rejects.toThrow()
    await writeFile(join(preview.directory, 'video_tasks', 'storyboard-916953-second.storyboard-native.prepared.json'), '{}')
    await expect(submitVideoMethod(clientFor(provider), ledger, { project_dir: preview.directory,
      storyboard_id: 916953, idempotency_key: preview.idempotencyKey })).rejects.toThrow()
    const outside = join(root, 'outside.prepared.json')
    await writeFile(outside, await readFile(preview.previewPath))
    await expect(submitVideoMethod(clientFor(provider), ledger,
      { preview_path: outside, idempotency_key: preview.idempotencyKey })).rejects.toThrow()
    await writeFile(preview.previewPath, '{broken')
    await expect(submitVideoMethod(clientFor(provider), ledger,
      { preview_path: preview.previewPath, idempotency_key: preview.idempotencyKey })).rejects.toThrow()
    await expect(submitVideoMethod(clientFor(provider), ledger,
      { preview_path: preview.previewPath, idempotency_key: ' ' })).rejects.toThrow()
    expect(provider.calls).toEqual([])
  })

  it('reports reconciliation when an accepted PUT loses its post-submit snapshot', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const preview = await prepared(provider)
    provider.onPut = () => { provider.onTaskRead = async () => { throw new Error('readback disconnected') } }
    expect(await submitVideoMethod(clientFor(provider), ledger,
      { preview_path: preview.previewPath, idempotency_key: preview.idempotencyKey }))
      .toMatchObject({ put_sent: true, outcome: 'accepted', status: 'reconcile_required', result_urls: [] })
    expect(putCalls(provider)).toHaveLength(1)
    expect(await ledger.find(preview.idempotencyKey)).toMatchObject({ outcome: 'accepted' })
  })

  it.each([
    { episodeId: 93828 },
    { episode_id: ' 93828 ' },
    { episodeId: '93828', episode_id: 93828 },
    {},
  ])('reports validated episode identity %j when the preflight conflicts', async (episode) => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    // Two shapes of historical task whose only child lost its model evidence. The second
    // is the production one: the task row itself states no storyboard id, so the classifier
    // reads it as null and cannot exclude the task from this submission's candidates.
    provider.tasks = [
      { id: 400003, scriptId: 2708, storyboardId: 916953, taskType: 1, taskStatus: 'submit', ...episode },
      { id: 400004, scriptId: 2708, taskType: 1, taskStatus: 'submit' },
    ]
    const childWithoutModel = (taskId: number, childId: number) => ({ id: childId, aigcVideoTaskId: taskId,
      storyboardId: 916953, taskStatus: 'submit', imageMaterials: MATERIALS })
    provider.subtasks['400003'] = [childWithoutModel(400003, 1)]
    provider.subtasks['400004'] = [childWithoutModel(400004, 2)]
    const result = await submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey })
    expect(putCalls(provider)).toHaveLength(0)
    expect(result).toMatchObject({ status: 'reconcile_conflict' })
    const candidates = result.candidates as Record<string, unknown>[]
    expect(candidates.find(candidate => candidate.task_id === '400003'))
      .toMatchObject({ storyboard_id_read: '916953', episode_id: Object.keys(episode).length === 0 ? null : 93828,
        children: 1 })
    expect(candidates.find(candidate => candidate.task_id === '400004'))
      .toMatchObject({ storyboard_id_read: null, episode_id: null, children: 1 })
  })

  it('names only the tasks the project did not have before the PUT', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    // Another storyboard's task already exists under this project. It appears in both
    // snapshots, so it was not created by this request and must not be named as new.
    const unrelated = { id: 400009, scriptId: 2708, storyboardId: 999999, taskType: 1, taskStatus: 'submit' }
    provider.tasks = [unrelated]
    provider.onPut = (payload) => {
      provider.tasks = [unrelated,
        { id: 335500, scriptId: 2708, storyboardId: 916953, taskType: 1, taskStatus: 'submit' }]
      provider.subtasks['335500'] = [childOf(payload, { aigcVideoTaskId: 335500,
        imageMaterials: MATERIALS.map(material => ({ ...material, materialName: 'other' })) })]
    }
    const result = await submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey })
    expect(putCalls(provider)).toHaveLength(1)
    expect(result.new_task_ids).toEqual(['335500'])
    expect(result.before_task_ids).toEqual([])
  })

  it('reports an accepted PUT it could not claim as reconcile_required, naming the task it created', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    provider.onPut = (payload) => {
      provider.tasks = [{ id: 335500, scriptId: 2708, storyboardId: 916953, taskType: 1, taskStatus: 'submit' }]
      // The task exists and may already be billed, but its settled child repeats a
      // different identity: the claim conflicts even though the PUT was accepted.
      provider.subtasks['335500'] = [childOf(payload, { aigcVideoTaskId: 335500,
        imageMaterials: MATERIALS.map(material => ({ ...material, materialName: 'other' })) })]
    }
    const result = await submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey })
    expect(putCalls(provider)).toHaveLength(1)
    expect(result).toMatchObject({ replayed: false, outcome: 'accepted', put_sent: true, put_outcome: 'accepted',
      status: 'reconcile_required', task_id: null, claim_status: 'reconcile_conflict', new_task_ids: ['335500'] })
    expect(String(result.next)).toContain('已被提供方受理')
    expect(String(result.next)).toMatch(/^待对账.+任务号和分镜归属尚未核实/u)
  })

  it('submits exactly one PUT and claims the task it created', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    provider.onPut = (payload) => {
      provider.tasks = [{ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1, taskStatus: 'submit' }]
      provider.subtasks['335343'] = [childOf(payload)]
    }
    const result = await submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey })
    expect(putCalls(provider)).toHaveLength(1)
    expect(putCalls(provider)[0]?.body?.isGenerate).toBe(1)
    expect(result).toMatchObject({ replayed: false, outcome: 'accepted', status: 'submitted', task_id: '335343' })
    expect((await ledger.find(idempotencyKey))?.method).toBe('storyboard_native_submit')
  })


  it('refuses a quarantined voice on old single and batch previews before reserving', async () => {
    const audio = { materialType: 'audio', materialKey: 'voice-lead', materialUrl: 'https://media.example/voice.wav',
      fileName: '陆沉舟声线', sortOrder: 1, audioDuration: 2 }
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      storyboardMaterialList: [MATERIALS[1]!, audio, MATERIALS[0]!],
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt: '@[陆沉舟](lead) @[陆沉舟声线](voice-lead) @[苏晚](guest)' }) } }
    const { previewPath, idempotencyKey } = await prepared(provider)
    const item = { preview_path: previewPath, idempotency_key: idempotencyKey }
    vi.stubEnv('MUSE_HELD_AUDIO_URL_SHA256', createHash('sha256').update(audio.materialUrl).digest('hex'))
    try {
      await expect(submitVideoMethod(clientFor(provider), ledger, item)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
      await expect(submitVideoBatchMethod(clientFor(provider), ledger, { items: [item] })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
      expect(putCalls(provider)).toHaveLength(0)
      expect(await ledger.records()).toHaveLength(0)
    } finally { vi.unstubAllEnvs() }
  })

  it('refuses a generated derivative of a held voice before sampling even if its output URL is new', async () => {
    const audio = { materialType: 'audio', materialAssetId: 437397, materialKey: 'prior',
      materialUrl: 'https://media.example/held.wav', fileName: '旧声线', sortOrder: 1, audioDuration: 2 }
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      storyboardMaterialList: [...MATERIALS, audio],
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt: PROMPT + '\n陆沉舟：「欢迎。」\n苏晚（平静）@[声音](prior)：「你好。」' }) } }
    const { directory, previewPath, idempotencyKey } = await prepared(provider)
    await writeFile(join(directory, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708, project_bible: {
      characters: [{ name: '陆沉舟', character_id: 'lead', asset_id: 81285, voice_profiles: [{ voice_period_id: 'adult' }] }],
    } }))
    const preview = JSON.parse(await readFile(previewPath, 'utf8')) as NativeVideoPreview
    await ledger.begin({ idempotencyKey, scriptId: 2708, method: 'storyboard_native_submit', requestSha256: bodyHash(preview.payload),
      videoPreviewPath: previewPath, beforeTaskIds: [], voiceSampleSlots: ['asset:81285/adult'] })
    await ledger.settle(idempotencyKey, { outcome: 'accepted', httpStatus: 200, applicationCode: 200, responseSha256: null })
    const verify = vi.fn()
    vi.stubEnv('MUSE_GENERATED_VOICE_PROJECT_ID', '2708')
    vi.stubEnv('MUSE_HELD_AUDIO_URL_SHA256', createHash('sha256').update(audio.materialUrl).digest('hex'))
    try {
      await expect(generatedVoice({ method: 'register_generated_voice', project_dir: directory, script_id: 2708,
        task_id: 335343, character_id: 'lead', voice_period_id: 'adult',
        generated_voice: { episode_id: 123, storyboard_id: 916953, subtask_id: 972949, first_result_id: 1234,
          source_path: join(directory, 'derivative.mp4'), original_key: idempotencyKey, start_ms: 0 } },
      { client: clientFor(provider), ledger, signal: new AbortController().signal, session: Session.create(SessionId('held')), verify }))
        .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
      expect(verify).not.toHaveBeenCalled()
      expect(provider.calls).toHaveLength(0)
    } finally { vi.unstubAllEnvs() }
  })

  it('submits interleaved materials once and reconciles the original key after physical reorder', async () => {
    const audio = { materialType: 'audio', materialKey: 'voice-lead', materialUrl: 'https://media.example/voice.wav',
      fileName: '陆沉舟声线', sortOrder: 1, audioDuration: 2 }
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      storyboardMaterialList: [MATERIALS[1]!, audio, MATERIALS[0]!],
      modelConfig: JSON.stringify({ ...MODEL_CONFIG,
        prompt: '@[陆沉舟](lead) @[陆沉舟声线](voice-lead) @[苏晚](guest)' }) } }
    const { previewPath, idempotencyKey } = await prepared(provider)
    provider.onPut = (payload) => {
      provider.tasks = [{ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1, taskStatus: 'submit' }]
      provider.subtasks['335343'] = [childOf(payload, {
        imageMaterials: (payload.storyboardMaterialList as Record<string, unknown>[]).filter(row => row.materialType === 'image'),
        audioMaterials: [{ audioUrl: audio.materialUrl }],
      })]
    }
    const client = clientFor(provider), args = { preview_path: previewPath, idempotency_key: idempotencyKey }
    expect(await submitVideoMethod(client, ledger, args)).toMatchObject({ replayed: false, status: 'submitted' })
    provider.storyboard.storyboardMaterialList = [...provider.storyboard.storyboardMaterialList as Record<string, unknown>[]].reverse()
    expect(await submitVideoMethod(client, ledger, args)).toMatchObject({ replayed: true, status: 'submitted' })
    expect(putCalls(provider)).toHaveLength(1)
    expect(putCalls(provider)[0]!.body!.isGenerate).toBe(1)
    expect((putCalls(provider)[0]!.body!.storyboardMaterialList as Record<string, unknown>[])
      .map(row => row.materialKey)).toEqual(['lead', 'voice-lead', 'guest'])
    expect(await ledger.records()).toHaveLength(1)
  })

  it('submits preserved audio once and reconciles when the child loses its voice reference', async () => {
    const audio = { materialType: 'audio', materialUrl: 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/voice.wav',
      materialKey: 'voice-lead', fileName: '陆沉舟声线', sortOrder: 1, audioDuration: 2 }
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      storyboardMaterialList: [...MATERIALS, audio], modelConfig: JSON.stringify({ ...MODEL_CONFIG,
        prompt: `${PROMPT} 陆沉舟声音 @[陆沉舟声线](voice-lead)` }) } }
    const { previewPath, idempotencyKey } = await prepared(provider)
    provider.onPut = (payload) => {
      provider.tasks = [{ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1, taskStatus: 'submit' }]
      provider.subtasks['335343'] = [childOf(payload, { imageMaterials: MATERIALS,
        audioMaterials: [{ audioUrl: audio.materialUrl }] })]
    }
    const args = { preview_path: previewPath, idempotency_key: idempotencyKey }
    expect(await submitVideoMethod(clientFor(provider), ledger, args)).toMatchObject({ status: 'submitted' })
    expect(putCalls(provider)[0]?.body?.storyboardMaterialList).toEqual(expect.arrayContaining([audio]))
    const child = provider.subtasks['335343']?.[0]
    if (!child) throw new Error('Missing generated child')
    child.audioMaterials = []
    expect(await submitVideoMethod(clientFor(provider), ledger, args)).toMatchObject({
      replayed: true, status: 'reconcile_conflict',
    })
    expect(putCalls(provider)).toHaveLength(1)
  })

  it('never sends a second PUT for a key it already recorded, and reconciles instead', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    provider.onPut = (payload) => {
      provider.tasks = [{ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1, taskStatus: 'submit' }]
      provider.subtasks['335343'] = [childOf(payload)]
    }
    await submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey })
    const second: FakeProvider = { ...provider, calls: [],
      tasks: [{ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1 }],
      subtasks: { 335343: [savedChild(provider)] } }
    const replayed = await submitVideoMethod(clientFor(second), ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey })
    expect(putCalls(second)).toHaveLength(0)
    expect(replayed).toMatchObject({ replayed: true, status: 'submitted', task_id: '335343' })
    expect(String(replayed.next)).toContain('不会再发送任何 PUT')
  })

  it('rejects a replay key recorded for a different method before any provider request', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    await ledger.begin({ idempotencyKey, method: 'image_generate', scriptId: 2708,
      requestSha256: 'sha256:unrelated' })
    await expect(submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey })).rejects.toThrow('different video submission')
    expect(provider.calls).toEqual([])
  })

  it('does not resend when another caller records the key during free preflight reads', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    const preview = JSON.parse(await readFile(previewPath, 'utf8')) as NativeVideoPreview
    let reads = 0
    provider.onTaskList = async () => {
      if (++reads !== 2) return
      await ledger.begin({ idempotencyKey, method: 'storyboard_native_submit', scriptId: 2708,
        requestSha256: bodyHash(preview.payload) })
    }
    expect(await submitVideoMethod(clientFor(provider), ledger,
      { preview_path: previewPath, idempotency_key: idempotencyKey }))
      .toMatchObject({ replayed: true, outcome: 'unknown', status: 'reconcile_required', put_sent: false })
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toHaveLength(1)
  })

  it('treats a failed PUT as ambiguous, records unknown and still never resends', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    provider.onPut = () => { throw new Error('connection reset') }
    const result = await submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey })
    expect(result).toMatchObject({ replayed: false, outcome: 'unknown', put_sent: true, put_ambiguous: true,
      put_error: { code: 'NETWORK_ERROR' } })
    expect((await ledger.find(idempotencyKey))?.outcome).toBe('unknown')
    // The replay reads the storyboard the failed PUT already stored, and has no
    // PUT hook at all: an optional member is absent, never an explicit `undefined`.
    const second: FakeProvider = { calls: [], storyboard: provider.storyboard,
      tasks: [{ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1 }],
      subtasks: { 335343: [savedChild(provider)] } }
    const replayed = await submitVideoMethod(clientFor(second), ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey })
    expect(putCalls(second)).toHaveLength(0)
    expect(replayed).toMatchObject({ replayed: true, status: 'submitted', task_id: '335343' })
  })

  it('recovers an original intent after restart without writing or admitting a fresh intent', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    const item = { preview_path: previewPath, idempotency_key: idempotencyKey }
    provider.calls.length = 0
    await expect(reconcileRecordedVideo(clientFor(provider), ledger, item)).resolves.toBeUndefined()
    expect(provider.calls).toEqual([])
    expect(await ledger.records()).toEqual([])

    provider.onPut = () => { throw new Error('connection reset') }
    await submitVideoMethod(clientFor(provider), ledger, item)
    const reopened = new JubianLedger({ root: join(root, 'ledger') })
    provider.calls.length = 0
    await expect(reconcileRecordedVideo(clientFor(provider), reopened, item)).resolves.toMatchObject({
      replayed: true, outcome: 'unknown', status: 'reconcile_required', task_id: null,
    })
    provider.tasks.push({ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1 })
    provider.subtasks['335343'] = [savedChild(provider)]
    await expect(reconcileRecordedVideo(clientFor(provider), reopened, item)).resolves.toMatchObject({
      replayed: true, outcome: 'unknown', status: 'submitted', task_id: '335343',
    })
    expect(putCalls(provider)).toEqual([])
    expect(await reopened.records()).toHaveLength(1)
  })

  it('reads remaining child pages before claiming the original video task', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    const item = { preview_path: previewPath, idempotency_key: idempotencyKey }
    const { payload } = JSON.parse(await readFile(previewPath, 'utf8')) as NativeVideoPreview
    await ledger.begin({ idempotencyKey, scriptId: 2708, method: 'storyboard_native_submit',
      requestSha256: bodyHash(payload) })
    provider.tasks.push({ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1 })
    const matching = childOf(payload)
    const additional = childOf(payload, { id: 972950 })
    const replay = () => submitVideoMethod(clientFor(provider), ledger, item)
    provider.subtaskPage = (_, page) => ({ total: 2, rows: [page === 1 ? matching : additional] })
    await expect(replay()).resolves.toMatchObject({
      replayed: true, status: 'reconcile_conflict', task_id: null,
    })
    expect(provider.calls.some(call => call.path.includes('/task/sub/list?pageNum=2'))).toBe(true)

    provider.subtaskPage = () => ({ total: 2, rows: [matching] })
    await expect(replay()).rejects.toThrow('unique child IDs')
    provider.subtaskPage = (_, page) => page === 1 ? { total: 2, rows: [matching] } : { total: 3, rows: [additional] }
    await expect(replay()).rejects.toThrow('total changed')

    provider.subtaskPage = () => [matching]
    await expect(replay()).resolves.toMatchObject({
      replayed: true, status: 'submitted', task_id: '335343',
    })
    expect(putCalls(provider)).toEqual([])
  })

  it('forwards cancellation to every reconciliation read and rejects an already-aborted read', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    const item = { preview_path: previewPath, idempotency_key: idempotencyKey }
    const { payload } = JSON.parse(await readFile(previewPath, 'utf8')) as NativeVideoPreview
    await ledger.begin({ idempotencyKey, scriptId: 2708, method: 'storyboard_native_submit',
      requestSha256: bodyHash(payload) })
    provider.tasks = [{ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1 }]
    provider.subtasks['335343'] = [childOf(payload)]
    const transport = vi.fn(transportFor(provider))
    const client = new JubianClient({ credential: async () => 'token', fetch: transport })
    const controller = new AbortController()
    await expect(reconcileRecordedVideo(client, ledger, item, controller.signal))
      .resolves.toMatchObject({ replayed: true, status: 'submitted', task_id: '335343' })
    expect(transport.mock.calls).toHaveLength(3)
    expect(transport.mock.calls.every(([, init]) => init?.signal instanceof AbortSignal)).toBe(true)
    controller.abort()
    await expect(reconcileRecordedVideo(client, ledger, item, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(transport.mock.calls).toHaveLength(3)
    expect(putCalls(provider)).toEqual([])
  })

  it.each(['singleton', 'null', 'list', 'id-alias'] as const)
  ('reconciles a %s child envelope without another submission', async (shape) => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    const { payload } = JSON.parse(await readFile(previewPath, 'utf8')) as NativeVideoPreview
    await ledger.begin({ idempotencyKey, scriptId: 2708, method: 'storyboard_native_submit', requestSha256: bodyHash(payload) })
    provider.tasks = [{ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1 }]
    const child = childOf(payload)
    provider.subtaskPage = () => shape === 'singleton' ? child : shape === 'null' ? null
      : shape === 'list' ? { list: [child], hasMore: false }
        : { rows: [{ ...child, id: null, subTaskId: '972949' }], hasMore: false }
    const result = await reconcileRecordedVideo(clientFor(provider), ledger,
      { preview_path: previewPath, idempotency_key: idempotencyKey })
    expect(result?.status).toBe(shape === 'null' ? 'reconcile_conflict' : 'submitted')
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toHaveLength(1)
  })

  it.each([
    { label: 'total-only', page: { total: 1 }, error: 'expected envelope' },
    { label: 'hasMore-only', page: { hasMore: false }, error: 'expected envelope' },
    { label: 'non-scalar child ID', page: { rows: [{ id: {} }], hasMore: false }, error: 'unique child IDs' },
    { label: 'blank child ID', page: { rows: [{ id: '  ' }], hasMore: false }, error: 'unique child IDs' },
    { label: 'premature end', page: { total: 2, rows: [{ id: 1 }], hasMore: false }, error: 'do not match their total' },
    { label: 'empty total page', page: { total: 2, rows: [], hasMore: true }, error: 'do not match their total' },
    { label: 'empty continuing page', page: { rows: [], hasMore: true }, error: 'empty before the last page' },
  ])('refuses $label subtask evidence without writing another intent', async ({ page, error }) => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    const { payload } = JSON.parse(await readFile(previewPath, 'utf8')) as NativeVideoPreview
    await ledger.begin({ idempotencyKey, scriptId: 2708, method: 'storyboard_native_submit', requestSha256: bodyHash(payload) })
    provider.tasks = [{ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1 }]
    provider.subtaskPage = () => page
    await expect(reconcileRecordedVideo(clientFor(provider), ledger,
      { preview_path: previewPath, idempotency_key: idempotencyKey })).rejects.toThrow(error)
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toHaveLength(1)
  })

  it('stops subtask reconciliation after the provider keeps promising more pages', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    const { payload } = JSON.parse(await readFile(previewPath, 'utf8')) as NativeVideoPreview
    await ledger.begin({ idempotencyKey, scriptId: 2708, method: 'storyboard_native_submit', requestSha256: bodyHash(payload) })
    provider.tasks = [{ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1 }]
    provider.subtaskPage = (_, page) => ({ rows: [{ id: page }], hasMore: true })
    await expect(reconcileRecordedVideo(clientFor(provider), ledger,
      { preview_path: previewPath, idempotency_key: idempotencyKey })).rejects.toThrow('page limit')
    expect(provider.calls.filter(call => call.path.includes('/task/sub/list?'))).toHaveLength(20)
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toHaveLength(1)
  })

  it('does not expose an unexpected local exception in the submission result', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    const client = clientFor(provider)
    const original = client.request.bind(client)
    const spy = vi.spyOn(client, 'request').mockImplementation(async (request) => {
      if (request.method === 'PUT') throw new Error('private local token detail')
      return original(request)
    })
    try {
      const result = await submitVideoMethod(client, ledger, { preview_path: previewPath, idempotency_key: idempotencyKey })
      expect(result).toMatchObject({ outcome: 'unknown', put_ambiguous: true,
        put_error: { code: 'UNEXPECTED_ERROR', message: 'Video submission failed' } })
      expect(JSON.stringify(result)).not.toContain('private local token detail')
    } finally { spy.mockRestore() }
  })

  it('reports a lost child identity as terminal instead of retrying', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    provider.onPut = (payload) => {
      provider.tasks = [{ id: 335470, scriptId: 2708, storyboardId: 916953, taskType: 1, taskStatus: 'failed' }]
      // Task 335470's failure mode: the child kept the URLs but lost the identity.
      provider.subtasks['335470'] = [childOf(payload, { imageMaterials: MATERIALS.map(material =>
        ({ materialUrl: material.materialUrl, materialType: 'image', sortOrder: material.sortOrder })) })]
    }
    const result = await submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey })
    expect(putCalls(provider)).toHaveLength(1)
    expect(result.status).toBe('subject_identity_lost')
    expect(String(result.next)).toContain('终态')
  })

  it('reconciles a recorded key even after the storyboard has moved on', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    provider.onPut = (payload) => {
      provider.tasks = [{ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1, taskStatus: 'submit' }]
      provider.subtasks['335343'] = [childOf(payload)]
    }
    await submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey })
    // The operator edits the storyboard after the submission: reconciliation must
    // still answer, because it sends nothing.
    provider.storyboard = { ...provider.storyboard,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt: '被改过的提示词' }) }
    const callsBefore = provider.calls.length
    const replayed = await submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey })
    expect(putCalls(provider).length).toBe(1)
    expect(provider.calls.length).toBeGreaterThan(callsBefore)
    expect(replayed).toMatchObject({ replayed: true, status: 'submitted', task_id: '335343' })
  })

  it('refuses a stale preview whose live submission semantics changed', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    provider.storyboard = { ...provider.storyboard,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt: `${PROMPT} 另外一位` }) }
    await expect(submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey })).rejects.toThrow()
    expect(putCalls(provider)).toHaveLength(0)
    expect(await ledger.find(idempotencyKey)).toBeUndefined()
  })

  it('refuses an unrecorded trimmed preview after the live card retains outer whitespace', async () => {
    const prompt = `  ${PROMPT}\r\n【镜头1】\r\n动作保持原文。  `
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt: prompt.trim() }) } }
    const { previewPath, idempotencyKey } = await prepared(provider)
    provider.storyboard.modelConfig = JSON.stringify({ ...MODEL_CONFIG, prompt })
    await expect(submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey })).rejects.toThrow()
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('refuses a key that is not the preview fingerprint and sends nothing', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath } = await prepared(provider)
    await expect(submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath,
      idempotency_key: 'f'.repeat(64) })).rejects.toThrow()
    expect(provider.calls).toHaveLength(0)
  })

  it('refuses a submission with no idempotency key at all', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath } = await prepared(provider)
    await expect(submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath })).rejects.toThrow()
    expect(provider.calls).toHaveLength(0)
  })

  it('refuses to PUT when the pre-submit snapshot drifts between the two reads', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { previewPath, idempotencyKey } = await prepared(provider)
    let listCalls = 0
    const inner = clientFor(provider)
    const drifting = new JubianClient({ credential: async () => 'token',
      fetch: async (url: string | URL | Request, init?: RequestInit) => {
        const path = (url as URL).toString().replace('https://web.jubianai.net/prod-api', '')
        if (path.startsWith('/admin/aigc/video/task/list')) {
          listCalls += 1
          if (listCalls === 2) {
            provider.calls.push({ method: 'GET', path })
            return new Response(JSON.stringify({ code: 200, data: { total: 1,
              rows: [{ id: 999999, scriptId: 2708, storyboardId: 916953 }] } }), { status: 200 })
          }
        }
        const response = await inner.request({ method: (init?.method ?? 'GET') as 'GET', path,
          ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) as Record<string, unknown> } : {}) })
        return new Response(JSON.stringify({ code: 200, data: response.data }), { status: 200 })
      } })
    const result = await submitVideoMethod(drifting, ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey })
    expect(result).toMatchObject({ status: 'reconcile_required', outcome: 'unknown' })
    expect(putCalls(provider)).toHaveLength(0)
  })

  it('finds the only prepared preview when the caller names the project instead of the file', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const { directory, idempotencyKey } = await prepared(provider)
    provider.onPut = (payload) => {
      provider.tasks = [{ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1 }]
      provider.subtasks['335343'] = [childOf(payload)]
    }
    const result = await submitVideoMethod(clientFor(provider), ledger, { project_dir: directory,
      storyboard_id: 916953, idempotency_key: idempotencyKey })
    expect(result.status).toBe('submitted')
  })

  /**
   * Project 2708's real preflight shape: 50 video tasks that state no `storyboardId`,
   * each owning one child result that names another storyboard.
   */
  function otherStoryboards(count = 50): Pick<FakeProvider, 'tasks' | 'subtasks'> {
    const tasks = Array.from({ length: count }, (_, index) => ({ id: 324493 + index, scriptId: 2708,
      taskType: 1, taskStatus: 'succeeded' }))
    const subtasks = Object.fromEntries(tasks.map((task, index) => [String(task.id),
      [{ id: 900000 + index, aigcVideoTaskId: task.id, storyboardId: 1033895 + index,
        taskStatus: 'succeeded' }]]))
    return { tasks, subtasks }
  }

  /** The submitted child one task holds when it is this storyboard's own task. */
  async function ownChild(previewPath: string): Promise<Record<string, unknown>> {
    const preview = JSON.parse(await readFile(previewPath, 'utf8')) as { payload: Record<string, unknown> }
    return childOf(preview.payload)
  }

  it('excludes explicitly different episodes before the hydration cap on submit and replay', async () => {
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD, episodeId: 46744 },
      ...otherStoryboards(101) }
    provider.tasks = provider.tasks.map(task => ({ ...task, episodeId: '46734' }))
    const { previewPath, idempotencyKey } = await prepared(provider)
    provider.onPut = (payload) => {
      provider.tasks.push({ id: 335343, scriptId: 2708, episodeId: 46744, taskType: 1 })
      provider.subtasks['335343'] = [childOf(payload)]
    }
    const args = { preview_path: previewPath, idempotency_key: idempotencyKey }
    expect(await submitVideoMethod(clientFor(provider), ledger, args)).toMatchObject({ status: 'submitted' })
    expect(await submitVideoMethod(clientFor(provider), ledger, args)).toMatchObject({ replayed: true, status: 'submitted' })
    expect(putCalls(provider)).toHaveLength(1)
    expect(provider.calls.filter(call => call.path.startsWith('/admin/aigc/video/task/sub/list'))
      .every(call => String(call.body?.aigcVideoTaskId) === '335343')).toBe(true)
  })

  it('checks the child identities of legacy tasks with malformed episode IDs instead of blocking the project', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, ...otherStoryboards(1) }
    provider.tasks = provider.tasks.map(task => ({ ...task, episodeId: 0 }))
    const file = await prepared(provider)
    const warnings = new Set<string>()
    const result = await submitVideoMethod(clientFor(provider), ledger,
      { preview_path: file.previewPath, idempotency_key: file.idempotencyKey }, undefined, false, undefined, undefined, warnings)
    expect(result.put_sent).toBe(true)
    expect([...warnings]).toHaveLength(1)
    expect(putCalls(provider)).toHaveLength(1)
  })

  it.each([undefined, null, '', 'unknown', false, {}, 0, -1, 1.5, '0', '9007199254740992', 46744, '46744'])
  ('retains the hydration cap for an unresolved or matching episode %j', async (episodeId) => {
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD, episodeId: 46744 },
      ...otherStoryboards(101) }
    provider.tasks = provider.tasks.map(task => ({ ...task, episodeId }))
    const { previewPath, idempotencyKey } = await prepared(provider)
    await expect(submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey })).rejects.toThrow()
    expect(putCalls(provider)).toHaveLength(0)
    expect(await ledger.find(idempotencyKey)).toBeUndefined()
  })

  it('never calls another storyboard\'s tasks unsafe candidates', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, ...otherStoryboards() }
    const { previewPath, idempotencyKey } = await prepared(provider)
    const result = await submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey })
    // Every related row is still judged from its own detail and child results...
    const inspected = new Set(provider.calls.filter(call => call.path.startsWith('/admin/aigc/video/task/sub/list'))
      .map(call => String(call.body?.aigcVideoTaskId)))
    expect(inspected.size).toBe(50)
    // ...and none of them proves this storyboard, so the preflight is not a conflict.
    expect(result).toMatchObject({ replayed: false, outcome: 'accepted', status: 'reconcile_required' })
    expect(putCalls(provider)).toHaveLength(1)
  })

  it('reconciles to the one task whose child result names this storyboard', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, ...otherStoryboards() }
    const { previewPath, idempotencyKey } = await prepared(provider)
    provider.subtasks['324493'] = [await ownChild(previewPath)]
    const result = await submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey })
    expect(putCalls(provider)).toHaveLength(0)
    expect(result).toMatchObject({ status: 'already_submitted', task_id: '324493' })
  })

  it('still calls two tasks of this storyboard a conflict', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, ...otherStoryboards() }
    const { previewPath, idempotencyKey } = await prepared(provider)
    const child = await ownChild(previewPath)
    provider.subtasks['324493'] = [child]
    provider.subtasks['324494'] = [child]
    const result = await submitVideoMethod(clientFor(provider), ledger, { preview_path: previewPath,
      idempotency_key: idempotencyKey })
    expect(putCalls(provider)).toHaveLength(0)
    expect(result).toMatchObject({ status: 'reconcile_conflict', task_id: null })
  })
})

describe('submit_video_batch', () => {
  const second = { ...STORYBOARD, id: 916954, storyboardName: '第1集-分镜2' }

  it('accepts up to 100 listed previews by default and bounds provider PUT concurrency', () => {
    expect(resolveVideoBatchOptions()).toEqual({ concurrency: 3, maxItems: 100 })
  })

  async function batch(count = 2, speeches: string[] = [], episodeIds: number[] = []): Promise<{ provider: FakeProvider
    directory: string
    items: { preview_path: string
      idempotency_key: string }[] }> {
    const ids = Array.from({ length: count }, (_, index) => 916953 + index)
    const storyboards = Object.fromEntries(ids.map(id => [String(id),
      { ...STORYBOARD, id, ...(episodeIds[id - 916953] === undefined ? {} : {
        episodeId: episodeIds[id - 916953], episodeCount: episodeIds.indexOf(episodeIds[id - 916953]!) + 1,
      }), storyboardName: `第1集-分镜${id - 916952}`, modelConfig: JSON.stringify({ ...MODEL_CONFIG,
        prompt: [PROMPT, speeches[id - 916953]].filter(Boolean).join('\n') }) }]))
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD,
      storyboards, tasks: [], subtasks: {} }
    const directory = await project()
    const previews = await Promise.all(ids.map(storyboard_id =>
      prepareVideoMethod(clientFor(provider), ledger, { storyboard_id, project_dir: directory })))
    provider.calls.length = 0
    return { provider, directory, items: previews.map(preview => ({ preview_path: String(preview.preview_path),
      idempotency_key: String(preview.idempotencyKey) })) }
  }

  it.each(['unavailable', 'rechecked'] as const)('refreshes inconsistent rates for a batch before reservation: %s', async (scenario) => {
    const { provider, items } = await batch(3)
    const transport = transportFor(provider)
    const rates = [undefined, 1, 2, scenario === 'unavailable' ? undefined : 3]
    const catalogue = (price: number | undefined) => price === undefined ? CATALOGUE : [
      { id: 11, standardId: 11, modelId: MODEL_CONFIG.modelId, platformId: MODEL_CONFIG.platformId,
        genTypes: [{ id: 7, type: 3 }], unit: '元/条',
        videoStandards: [{ id: 91, modelId: MODEL_CONFIG.modelId, ratio: '9:16', resolution: '720p', price }] }]
    const frozen = await readVideoBatchPreviews(items, 3)
    const prior = videoEstimate(frozen[1]!.preview, catalogue(1), 1)
    if (!prior) throw new Error('missing original catalogue estimate')
    await noteVideoEstimate(ledger.root, items[1]!.idempotency_key, prior)
    const client = new JubianClient({ credential: async () => 'fixture', fetch: async (url, init) => {
      const href = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
      if (href.includes('/model/charge/getSelectList')) {
        return Response.json({ code: 200, data: catalogue(rates.shift()) })
      }
      return transport(url, init)
    } })
    const observed: [string, number | undefined][] = []
    const checkQuote = (key: string, estimate: { cents: number } | undefined) => {
      observed.push([key, estimate?.cents])
    }
    const result = submitVideoBatchMethod(client, ledger, { items }, { concurrency: 1, maxItems: 3 },
      undefined, undefined, undefined, Object.assign(async () => {}, { checkQuote }))
    await expect(result).rejects.toThrow(scenario === 'unavailable' ? '同批同规格目录价格不一致' : '原卡目录估算已升至 3.00 元')
    expect(rates).toEqual([])
    expect(observed).toEqual([[items[0]!.idempotency_key, undefined], [items[1]!.idempotency_key, 100],
      [items[2]!.idempotency_key, 200], ...(scenario === 'rechecked' ? [[items[1]!.idempotency_key, 300],
        [items[2]!.idempotency_key, 300]] : [])])
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('returns the exact preview path and original key as a copyable batch item', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const directory = await project()
    const preview = await prepareVideoMethod(clientFor(provider), ledger,
      { storyboard_id: STORYBOARD.id, project_dir: directory })
    expect(preview.submission_ref).toEqual({
      preview_path: preview.preview_path, idempotency_key: preview.idempotencyKey,
    })
    expect(putCalls(provider)).toHaveLength(0)
    expect(await ledger.records()).toEqual([])
  })

  it('rejects a guessed preview filename in single and batch submission without sending either', async () => {
    const { provider, directory, items } = await batch()
    const [original, other] = items
    const incorrect = { ...original!, preview_path: join(directory, 'video_tasks',
      original!.idempotency_key + '.storyboard-native.prepared.json') }
    const client = clientFor(provider)
    await expect(submitVideoMethod(client, ledger, incorrect)).rejects.toThrow('submission_ref')
    await expect(submitVideoBatchMethod(client, ledger, { items: [incorrect, other!] }))
      .rejects.toThrow('submission_ref')
    expect(provider.calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('keeps accepted writes without task IDs pending across a ledger reopen', async () => {
    const { provider, items } = await batch(3)
    provider.onPut = () => {}
    const result = await submitVideoBatchMethod(clientFor(provider), ledger, { items })
    expect(result).toMatchObject({ status: 'reconcile_required', submitted: 0, reconcile_required: 3 })
    expect(result.next).toContain('不要重发 PUT')
    expect(result.results).toMatchObject(items.map(item => ({
      idempotency_key: item.idempotency_key, put_sent: true, status: 'reconcile_required',
      task_id: null, outcome: 'accepted',
    })))
    const restarted = new JubianLedger({ root: ledger.root })
    const replay = await submitVideoBatchMethod(clientFor(provider), restarted, { items })
    expect(replay).toMatchObject({ status: 'reconcile_required', submitted: 0, reconcile_required: 3 })
    expect(replay.results.every(item => item.replayed === true && item.put_sent === false)).toBe(true)
    provider.tasks.push({ id: 335343, scriptId: 2708, taskType: 1, storyboardId: 916953 })
    const frozen = JSON.parse(await readFile(items[0]!.preview_path, 'utf8')) as NativeVideoPreview
    provider.subtasks['335343'] = [childOf(frozen.payload)]
    const partiallyVerified = await submitVideoBatchMethod(clientFor(provider), restarted, { items })
    expect(partiallyVerified).toMatchObject({ status: 'reconcile_required', submitted: 1, reconcile_required: 2,
      results: [{ status: 'submitted', task_id: '335343' }, { task_id: null }, { task_id: null }] })
    expect(putCalls(provider)).toHaveLength(3)
  })

  async function changedCard() {
    const prior = (await batch(1)).items[0]!
    const original = JSON.parse(await readFile(prior.preview_path, 'utf8')) as NativeVideoPreview
    const { provider, items } = await batch(2, ['镜头推近。'])
    const task = { id: 335343, scriptId: 2708, taskType: 1, taskStatus: 'succeeded', storyboardId: 916953 }
    const child = childOf(original.payload, { taskStatus: 'succeeded', scriptId: 2708, resultVideoUrl: 'https://example.invalid/old.mp4' })
    provider.tasks = [task]
    provider.subtasks['335343'] = [child]
    const ask = vi.fn(async () => true)
    const review = Object.assign(async () => {}, { reviewRetake: ask })
    const send = () => submitVideoMethod(clientFor(provider), ledger, { ...items[0]!, estimated_cost_cny: '1.00',
      estimate_basis: 'fixture' }, undefined, false, undefined, undefined, undefined, review)
    return { prior, original, task, child, provider, items, ask, send }
  }

  it.each(['succeeded', 'running', 'failed', 'wrong-parent', 'wrong-project', 'no-media', 'no-child-id'])(
    'does not silently reissue a changed same-card order: %s', async (mode) => {
      const { task, child, provider, items, ask, send } = await changedCard()
      if (mode === 'wrong-parent') child.aigcVideoTaskId = 1
      else if (mode === 'wrong-project') child.scriptId = 1
      else if (mode === 'no-media') delete child.resultVideoUrl
      else if (mode === 'no-child-id') delete child.id
      else task.taskStatus = mode
      const client = clientFor(provider)
      const reason = mode === 'no-child-id' ? 'lacks unique child IDs' : '已有生成记录'
      await expect(submitVideoMethod(client, ledger, items[0]!)).rejects.toThrow(reason)
      await expect(submitVideoBatchMethod(client, ledger, { items })).rejects.toThrow(reason)
      if (mode !== 'succeeded') await expect(send()).rejects.toThrow(reason)
      expect(ask).not.toHaveBeenCalled()
      expect(await ledger.records()).toEqual([])
      expect(putCalls(provider)).toEqual([])
    })

  it.each(['verified', 'pending', 'unknown', 'unrelated', 'corrupt', 'missing', 'hash', 'drift'])(
    'only reviews an evidenced changed same-card order: %s', async (mode) => {
      const { prior, original, provider, ask, send } = await changedCard()
      const idempotencyKey = prior.idempotency_key
      await ledger.begin({ method: 'storyboard_native_submit', scriptId: 2709, idempotencyKey: 'other-project',
        requestSha256: 'sha256:other', videoStoryboardId: 916953, quotedAmount: '1.00', quoteUnit: 'CNY' })
      await ledger.begin({ method: 'storyboard_native_submit', scriptId: 2708, idempotencyKey,
        requestSha256: mode === 'hash' ? 'a'.repeat(64) : bodyHash(original.payload), quotedAmount: '1.00', quoteUnit: 'CNY',
        beforeTaskIds: mode === 'unrelated' ? ['335343'] : [], videoPreviewPath: await realpath(prior.preview_path) })
      if (mode !== 'pending') await ledger.settle(idempotencyKey, { httpStatus: 200, applicationCode: 200,
        responseSha256: null, outcome: mode === 'unknown' ? 'unknown' : 'accepted' })
      if (mode === 'corrupt') await writeFile(prior.preview_path, '{')
      if (mode === 'missing') await rm(prior.preview_path)
      if (mode === 'drift') ask.mockImplementation(async () => {
        provider.storyboards!['916953'] = STORYBOARD
        return true
      })
      if (mode === 'verified') {
        expect(await send()).toMatchObject({ put_sent: true })
        expect(ask).toHaveBeenCalledWith(expect.objectContaining({ storyboardId: 916953 }), ['335343/972949'], '1.00')
        expect(putCalls(provider)).toHaveLength(1)
      } else {
        await expect(send()).rejects.toThrow('已有生成记录')
        expect(ask).toHaveBeenCalledTimes(mode === 'drift' ? 1 : 0)
        expect(putCalls(provider)).toEqual([])
      }
    })

  it('keeps changed same-card single and batch claims exclusive before history becomes visible', async () => {
    const single = await batch(1)
    const many = await batch(2, ['镜头推近。'])
    expect(single.items[0]!.idempotency_key).not.toBe(many.items[0]!.idempotency_key)
    const second = new JubianLedger({ root: join(root, 'ledger') })
    const results = await Promise.allSettled([submitVideoMethod(clientFor(single.provider), ledger, single.items[0]!),
      submitVideoBatchMethod(clientFor(many.provider), second, { items: many.items })])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find(result => result.status === 'rejected')?.reason).toMatchObject({ code: 'VIDEO_PRIOR_TASK' })
    expect((await ledger.records()).filter(record => record.video_storyboard_id === 916953)).toHaveLength(1)
    expect([single, many].filter(worker => putCalls(worker.provider).length)).toHaveLength(1)
  })

  it('rejects two versions of the same episode slot before proposing a paid batch', async () => {
    const { provider, items, directory } = await batch()
    const client = clientFor(provider)
    const copy = { ...STORYBOARD, id: 916955, storyboardName: 'EP01-P01' }
    provider.storyboards!['916955'] = copy
    const plan = await prepareVideoMethod(client, ledger, { storyboard_id: copy.id, project_dir: directory })
    const review = { client, filter: { voice: false, sceneAndCast: true }, signal: new AbortController().signal, concurrency: 1 }
    await expect(readVideoBatchPreviews([items[0]!, { preview_path: String(plan.preview_path),
      idempotency_key: String(plan.idempotencyKey) }], 3, review)).rejects.toThrow('多版候选')
    const grouped = []
    for (const [id, storyboardName] of [[916956, 'EP9-G1'], [916957, 'EP09_G01']] as const) {
      provider.storyboards![String(id)] = { ...STORYBOARD, id, storyboardName }
      const preview = await prepareVideoMethod(client, ledger, { storyboard_id: id, project_dir: directory })
      grouped.push({ preview_path: String(preview.preview_path), idempotency_key: String(preview.idempotencyKey) })
    }
    await expect(readVideoBatchPreviews(grouped, 3, review)).rejects.toThrow('多版候选')
    expect(provider.calls.some(call => call.method === 'PUT')).toBe(false)
  })

  it.runIf(spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0)(
    'reviews only the chosen two seconds of an approved multi-speaker order before transfer', async () => {
      const { provider, items, directory } = await batch(1, ['陆沉舟（平静）：「欢迎回家。」\n苏晚：「我回来了。」'], [123])
      const client = clientFor(provider)
      const item = items[0]!
      const config = join(directory, 'project_config.json')
      const characters = [{ name: '陆沉舟', character_id: 'lead', asset_id: 81285 },
        { name: '苏晚', character_id: 'guest', asset_id: 83670 }].map(row => ({ ...row, voice_profiles: [{ voice_period_id: 'adult' }] }))
      await writeFile(config, JSON.stringify({ jubian_script_id: 2708, project_bible: { characters } }))
      const url = 'https://example.invalid/original.mp4'
      provider.onPut = (payload) => {
        provider.tasks = [{ id: 335343, scriptId: 2708, taskType: 1, taskStatus: 'succeeded', storyboardId: 916953, episodeId: 123 }]
        provider.subtasks['335343'] = [childOf(payload, { taskStatus: 'succeeded', scriptId: 2708, resultVideoUrl: url })]
      }
      expect(await submitVideoMethod(client, ledger, item)).toMatchObject({
        status: 'submitted', voice_sample_slots: ['asset:81285/adult', 'asset:83670/adult'],
      })
      const file = join(directory, 'original.mp4')
      // Two tones stand in for the speakers, with simultaneous audio at 2.15–2.2s.
      const ffmpeg = (...args: string[]) => execFileSync('ffmpeg', ['-v', 'error', ...args], { windowsHide: true })
      ffmpeg('-f', 'lavfi', '-i', 'color=s=64x64:d=13', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2.2',
        '-f', 'lavfi', '-i', 'sine=frequency=880:duration=10.5', '-filter_complex', '[2:a]adelay=2150[b];[1:a][b]amix',
        '-map', '0:v', file)
      const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex')
      const sha256 = hash(await readFile(file))
      const review = join(directory, 'video_tasks', 'review')
      await mkdir(review, { recursive: true })
      const report = join(review, hash(item.idempotency_key) + '.json')
      const evidence = JSON.stringify({ idempotency_key: item.idempotency_key, task_id: 335343, status: 'awaiting_review',
        media_checks: [{ sha256: 'sha256:' + sha256, video: true, audio: true }] })
      await writeFile(report, evidence)
      const decide = async (action: string) => writeFile(report + '.decision.json', JSON.stringify({ action, digest: hash(evidence) }))
      await decide('approve')
      const clip = async (ms: number) => {
        const output = join(directory, String(ms) + '.wav')
        ffmpeg('-i', file, '-map', '0:a:0', '-map_metadata', '-1', '-ss', String(ms / 1000), '-t', '2',
          '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le', output)
        return await readFile(output)
      }
      const clean = await clip(120), crossing = await clip(1300), overlap = await clip(180), late = await clip(10270)
      const stub = transport()
      const verify = vi.fn(async () => ({ path: file, sha256, receiptPath: 'fixture', urlSha256: hash(url) }))
      const id = SessionId('voice-review')
      const alias = join(root, 'voice-session')
      await symlink(await realpath(directory), alias, 'junction')
      const session = Session.create(id, [], { ...Session.create(id).header, cwd: alias })
      const ask = vi.fn(async (_questions: AskUserQuestionItem[]) => ({ answers: [
        { id: 'speaker', selected: ['陆沉舟'] }, { id: 'interval', selected: [], custom: '从0秒到2.15秒，欢迎回家' },
      ] }))
      const owner = vi.fn(async () => 'owner')
      const run = (start_ms = 120, character_id = 'lead', voice_period_id = 'adult', interactive = true, active = session) =>
        generatedVoice({ method: 'register_generated_voice', project_dir: directory, script_id: 2708,
          task_id: 335343, character_id, voice_period_id, generated_voice: { episode_id: 123, storyboard_id: 916953,
            subtask_id: 972949, first_result_id: 1234, source_path: file, original_key: item.idempotency_key, start_ms } },
        { client, ledger, session: active, verify, signal: new AbortController().signal, deps: { fetch: stub.fetch },
          review: interactive ? { ask, owner } : undefined })
      vi.stubEnv('MUSE_GENERATED_VOICE_PROJECT_ID', '2708')
      vi.stubEnv('MUSE_APPROVED_VOICE_SHA256', [clean, crossing, overlap, late].map(hash).join(','))
      try {
        for (const invalid of [[{ ...characters[0], asset_id: {} }, characters[1]],
          [characters[0], { ...characters[1], asset_id: '81285' }]]) {
          await writeFile(config, JSON.stringify({ jubian_script_id: 2708, project_bible: { characters: invalid } }))
          await expect(run()).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
          expect(ask).not.toHaveBeenCalled()
        }
        await writeFile(config, JSON.stringify({ jubian_script_id: 2708, project_bible: { characters } }))
        const original = await ledger.find(item.idempotency_key)
        const lookup = vi.spyOn(ledger, 'find').mockResolvedValueOnce({ ...original!, video_episode_id: 124 })
        try { await expect(run()).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' }) } finally { lookup.mockRestore() }
        const other = Session.create(id, [], { ...session.header, cwd: root })
        await expect(run(120, 'lead', 'adult', true, other)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
        await expect(run(120, 'lead', 'adult', false)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
        vi.stubEnv('MUSE_HELD_MEDIA_SHA256', hash(clean))
        await expect(run()).rejects.toThrow('未上传')
        vi.stubEnv('MUSE_HELD_MEDIA_SHA256', undefined)
        const wrongResult = evidence.replace(sha256, hash('different generation'))
        await writeFile(report, wrongResult)
        await writeFile(report + '.decision.json', JSON.stringify({ action: 'approve', digest: hash(wrongResult) }))
        await expect(run()).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
        await writeFile(report, evidence)
        await decide('approve')
        const originalConfig = await readFile(config)
        const swapped = characters.map((row, index) => ({ ...row, asset_id: characters[1 - index]!.asset_id }))
        await writeFile(config, JSON.stringify({ jubian_script_id: 2708, project_bible: { characters: swapped } }))
        await expect(run()).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
        await writeFile(config, originalConfig)
        expect(ask).not.toHaveBeenCalled()
        verify.mockResolvedValueOnce({ path: file, receiptPath: 'fixture', sha256, urlSha256: hash(url) })
          .mockResolvedValueOnce({ path: file, receiptPath: 'fixture', sha256: hash('changed'), urlSha256: hash(url) })
        await expect(run()).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
        expect(stub.bundleLoads).toBe(0)
        ask.mockResolvedValueOnce({ answers: [{ id: 'speaker', selected: ['陆沉舟'] }] })
        await expect(run()).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
        for (const custom of ['0.121–2.15 秒，欢迎回家', '0–2.119 秒，欢迎回家', '0–2.1199 秒，欢迎回家',
          '0–2.15 秒，我回来了', '0–2.15 秒，']) {
          ask.mockResolvedValueOnce({ answers: [
            { id: 'speaker', selected: ['陆沉舟'] }, { id: 'interval', selected: [], custom },
          ] })
          await expect(run()).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
        }
        expect(stub.uploads).toHaveLength(0)
        expect(stub.bundleLoads).toBe(0)
        ask.mockClear()
        const result = await run()
        expect(result.asset_name).toBe('陆沉舟')
        expect(hash(Buffer.from(stub.uploads[0]!.body))).toBe(hash(clean))
        expect(ask).toHaveBeenCalledTimes(1)
        const reviewQuestions = ask.mock.calls[0]?.[0]
        expect(reviewQuestions?.map(question => question.id)).toEqual(['speaker', 'interval'])
        expect(reviewQuestions?.[0]?.detail).toContain('取样范围 120–2120 毫秒')
        expect(reviewQuestions?.[1]?.question).toContain('逗号或换行')
        expect(JSON.stringify(reviewQuestions)).not.toMatch(/欢迎回家|我回来了/u)
        await ledger.begin({ idempotencyKey: result.idempotency_key, method: 'asset_register', scriptId: 2708,
          requestSha256: bodyHash({ scriptId: 2708, assetName: '陆沉舟 ' + encodeVoiceSlot(2708, 'lead', 'adult'),
            assetType: 4, isLocal: 1, url: result.asset_url }) })
        for (const custom of ['0 2150 欢迎回家', '0.12–2.12 秒\r\n欢迎回家。']) {
          ask.mockResolvedValueOnce({ answers: [
            { id: 'speaker', selected: ['陆沉舟'] }, { id: 'interval', selected: [], custom },
          ] })
          expect(await run()).toEqual(result)
        }
        ask.mockClear()
        await expect(run(1300)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
        await expect(run(180)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
        expect(ask).toHaveBeenCalledTimes(2)
        await expect(run(120, 'guest')).rejects.toThrow()
        await expect(run(120, 'lead', 'child')).rejects.toThrow()
        ask.mockResolvedValueOnce({ answers: [
          { id: 'speaker', selected: ['陆沉舟'] }, { id: 'interval', selected: [], custom: '0 2150 我回来了' },
        ] })
        await expect(run()).rejects.toThrow()
        ask.mockResolvedValueOnce({ answers: [
          { id: 'speaker', selected: ['拒绝'] }, { id: 'interval', selected: [], custom: '拒绝' },
        ] })
        await expect(run()).rejects.toThrow()
        owner.mockResolvedValueOnce('changed')
        await expect(run()).rejects.toThrow()
        await decide('reject')
        await expect(run()).rejects.toThrow()
        await decide('approve')
        vi.stubEnv('MUSE_APPROVED_VOICE_SHA256', undefined)
        await expect(run()).rejects.toThrow()
        expect(stub.uploads).toHaveLength(1)
        const guest = { ...characters[1], name: '苏晚成年', aliases: ['苏晚'] }
        const leadProfile = { voice_period_id: 'adult', reference_audio_asset_id: 802, reference_audio: result.asset_url }
        const bindLead = async (profile = leadProfile) => writeFile(config, JSON.stringify({ jubian_script_id: 2708,
          project_bible: { characters: [{ ...characters[0], voice_profiles: [profile] }, guest] } }))
        await bindLead()
        vi.stubEnv('MUSE_APPROVED_VOICE_SHA256', [clean, crossing, late].map(hash).join(','))
        ask.mockClear()
        verify.mockClear()
        await expect(run(10270, 'guest')).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
        const leadAsset = { id: 802, scriptId: 2708, assetType: 4, delFlag: 0, assetUrl: result.asset_url,
          assetName: '陆沉舟 ' + encodeVoiceSlot(2708, 'lead', 'adult') }
        const shortLead = { ...leadAsset, assetName: '陆沉舟' }
        provider.assets = { 802: shortLead }
        await expect(run(10270, 'guest')).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
        await ledger.settle(result.idempotency_key, { outcome: 'accepted', httpStatus: 200, applicationCode: 200, responseSha256: null })
        for (const invalid of [{ delFlag: 1 }, { assetUrl: 'https://example.invalid/other.wav' },
          { assetName: '陆沉舟 ' + encodeVoiceSlot(2708, 'guest', 'adult') },
          { assetName: '陆沉舟 ' + encodeVoiceSlot(2708, 'lead', 'child') }]) {
          provider.assets = { 802: { ...leadAsset, ...invalid } }
          await expect(run(10270, 'guest')).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
        }
        provider.assets = { 802: leadAsset }
        await bindLead({ ...leadProfile, voice_period_id: 'child' })
        await expect(run(10270, 'guest')).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
        const aliasLead = { ...characters[0], name: '陆沉舟成年', aliases: ['陆沉舟'], voice_profiles: [leadProfile] }
        const callsBeforeConflict = provider.calls.length
        for (const peers of [
          [{ ...aliasLead, character_id: '' }],
          [{ ...aliasLead, voice_profiles: [{ ...leadProfile, reference_audio_asset_id: undefined }] }],
          // The frozen face still identifies the speaker, but the current role must own that asset.
          [{ ...aliasLead, asset_id: null }],
          [aliasLead, { name: '临时角色', character_id: 'lead', asset_id: 999 }],
          [aliasLead, { name: '临时角色', character_id: 'other', asset_id: '81285' }],
        ]) {
          await writeFile(config, JSON.stringify({ jubian_script_id: 2708, project_bible: { characters: [...peers, guest] } }))
          await expect(run(10270, 'guest')).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
        }
        expect(provider.calls).toHaveLength(callsBeforeConflict)
        await bindLead()
        const held = new URL(result.asset_url)
        vi.stubEnv('MUSE_HELD_AUDIO_URL_SHA256', hash(held.origin + held.pathname))
        await expect(run(10270, 'guest')).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
        vi.stubEnv('MUSE_HELD_AUDIO_URL_SHA256', undefined)
        await expect(run()).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
        expect(verify).not.toHaveBeenCalled()
        expect(ask).not.toHaveBeenCalled()
        const guestReview = { answers: [
          { id: 'speaker', selected: ['苏晚'] }, { id: 'interval', selected: [], custom: '2.2 至 12.5 秒, 我回来了' },
        ] }
        ask.mockResolvedValueOnce(guestReview)
        await expect(run(1300, 'guest')).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
        expect(stub.uploads).toHaveLength(1)
        // Coordinated batchAdd stores the short name remotely and the identity tag in the ledger.
        provider.assets = { 802: shortLead }
        ask.mockResolvedValueOnce(guestReview)
        expect((await run(10270, 'guest')).asset_name).toBe('苏晚')
        expect(ask).toHaveBeenCalledTimes(2)
        expect(hash(Buffer.from(stub.uploads[1]!.body))).toBe(hash(late))
        expect(stub.uploads).toHaveLength(2)
        expect(putCalls(provider)).toHaveLength(1)
      } finally { vi.unstubAllEnvs() }
    }, 15_000)

  it.each(['valid', 'project', 'no-order', 'role', 'missing', 'vanished', 'stale', 'task', 'url', 'held', 'changed', 'mixed'])(
    'new voice proof: %s', async (mode) => {
      const { provider, items, directory } = await batch(1, ['陆沉舟（平静）：「欢迎。」'])
      const client = clientFor(provider)
      const item = items[0]!
      await writeFile(join(directory, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708, project_bible: {
        characters: [{ name: '陆沉舟', character_id: 'lead', asset_id: 81285, voice_profiles: [{ voice_period_id: 'adult' }] }],
      } }))
      const url = 'https://example.invalid/new.mp4'
      provider.onPut = (payload) => {
        provider.tasks = [{ id: 335343, scriptId: 2708, taskType: 1, taskStatus: 'succeeded', storyboardId: 916953 }]
        provider.subtasks['335343'] = [childOf(payload, { taskStatus: 'succeeded', scriptId: 2708, resultVideoUrl: url })]
      }
      const submitted = await submitVideoMethod(client, ledger, item)
      expect(submitted).toMatchObject({ status: 'submitted', voice_sample_slots: ['asset:81285/adult'] })
      const hash = (value: string) => createHash('sha256').update(value).digest('hex')
      const file = join(directory, 'new.mp4')
      await writeFile(file, mode === 'changed' ? 'unverified' : 'fixture')
      const verify = vi.fn(async () => ({ path: file, sha256: hash('fixture'), receiptPath: 'fixture',
        urlSha256: hash(mode === 'url' ? 'other' : url) }))
      const upload = vi.spyOn(uploads, 'uploadGeneratedSample').mockResolvedValue({ audioDuration: 2,
        materialUrl: 'https://example.invalid/result.wav', materialType: 'audio', paidRequests: 0, next: '', sha256: hash('sample'),
        duration_verified: true, bytes: 96044, sortOrder: 1 })
      vi.stubEnv('MUSE_GENERATED_VOICE_PROJECT_ID', mode === 'project' ? '2709' : '2708')
      if (mode === 'held') vi.stubEnv('MUSE_HELD_MEDIA_SHA256', hash('fixture'))
      const reads = vi.spyOn(episodeReads, 'readEpisodeBytes')
      try {
        if (mode === 'vanished') reads.mockResolvedValueOnce(undefined)
        if (mode === 'missing') await rm(item.preview_path)
        if (mode === 'stale') await writeFile(item.preview_path, '')
        const operation = generatedVoice({ method: 'register_generated_voice', project_dir: directory, script_id: 2708,
          task_id: mode === 'task' ? 335344 : 335343, character_id: mode === 'role' ? 'other' : 'lead', voice_period_id: 'adult',
          ...mode === 'mixed' ? { audio_path: file } : {},
          generated_voice: { episode_id: 123, storyboard_id: 916953, subtask_id: 972949, first_result_id: 1234,
            source_path: file, original_key: mode === 'no-order' ? 'missing' : item.idempotency_key, start_ms: 0 } },
        { client, ledger, signal: new AbortController().signal, session: Session.create(SessionId('sample')), verify })
        if (mode === 'valid') await expect(operation).resolves.toMatchObject({ script_id: 2708, character_id: 'lead',
          asset_url: 'https://example.invalid/result.wav', voice_period_id: 'adult' })
        else await expect(operation).rejects.toThrow()
        expect(upload).toHaveBeenCalledTimes(mode === 'valid' ? 1 : 0)
        expect(putCalls(provider)).toHaveLength(1)
      } finally {
        upload.mockRestore()
        reads.mockRestore()
        vi.unstubAllEnvs()
      }
    })

  it.each(['single', 'generate', 'batch', 'watch', 'pending', 'missing', 'ambiguous', 'disabled', 'valid', 'unphased',
    'single-off', 'generate-off', 'batch-off', 'watch-off', 'default', 'foreign-project',
    'failed', 'contradiction', 'repeat', 'corrupt', 'unknown', 'multi-target', 'no-archive',
    'wrong-period', 'wrong-episode', 'wrong-speaker', 'mismatched-status'])(
    'recovers only a proven unusable sample for a clean dedicated card: %s', async (mode) => {
      const dialogue = '陆沉舟：「欢迎回家。」'
      const pair = dialogue + '\n苏晚：「我回来了。」'
      const { provider, directory, items } = await batch(3, [mode === 'failed' ? dialogue : pair,
        mode === 'multi-target' ? pair : dialogue, dialogue], [123, 123, 123])
      const [prior, next, later] = [items[0]!, items[1]!, items[2]!]
      const periods = async () => writeFile(join(directory, 'project_config.json'), JSON.stringify({
        jubian_script_id: 2708, project_bible: { characters: [
          { name: '陆沉舟', character_id: 'lead', asset_id: 81285 }, { name: '苏晚', character_id: 'guest', asset_id: 83670 },
        ].map(row => ({ ...row, voice_profiles: [{ voice_period_id: 'adult' }] })) },
      }))
      if (mode === 'valid' || mode === 'failed') await periods()
      const status = mode === 'pending' ? 'running' : ['failed', 'contradiction'].includes(mode) ? 'failed' : 'succeeded'
      const wire = await localClientFor(provider)
      const { client } = wire
      vi.stubEnv('MUSE_GENERATED_VOICE_PROJECT_ID', mode === 'disabled' ? undefined : mode === 'foreign-project' ? '2709' : '2708')
      try {
        provider.onPut = (payload) => {
          provider.tasks = [{ id: 335343, scriptId: 2708, taskType: 1, taskStatus: status, storyboardId: 916953, episodeId: 123 }]
          provider.subtasks['335343'] = [childOf(payload, { taskStatus: mode === 'mismatched-status' ? 'running' : status, scriptId: 2708,
            ...mode === 'failed' ? {} : { resultVideoUrl: 'https://example.invalid/original.mp4' } })]
        }
        if (mode.startsWith('wrong-') || mode === 'unknown') {
          const [old] = await readVideoBatchPreviews([prior], 1)
          await ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: prior.idempotency_key, scriptId: 2708,
            videoPreviewPath: prior.preview_path, requestSha256: bodyHash(old!.preview.payload), beforeTaskIds: [],
            videoEpisodeId: mode === 'wrong-episode' ? 124 : 123, quotedAmount: '1', quoteUnit: 'CNY',
            voiceSampleSlots: [mode === 'wrong-period' ? 'asset:81285/child' : 'asset:81285/',
              mode === 'wrong-speaker' ? 'asset:777/' : 'asset:83670/'] })
          if (mode !== 'unknown') await ledger.settle(prior.idempotency_key,
            { outcome: 'accepted', httpStatus: 200, applicationCode: 200, responseSha256: null })
        } else {
          expect(await submitVideoMethod(client, ledger, prior)).toMatchObject({ status: 'submitted' })
        }
        provider.onPut = () => {}
        if (mode === 'missing') provider.tasks = []
        if (mode === 'ambiguous') {
          provider.tasks.push({ ...provider.tasks[0], id: 335344 })
          provider.subtasks['335344'] = provider.subtasks['335343']!
        }
        if (mode === 'corrupt') await writeFile(prior.preview_path, '{')
        if (mode === 'no-archive') await rm(prior.preview_path)
        if (mode !== 'unphased') await periods()
        const count = putCalls(provider).length
        const verification = mode === 'default' ? {} : { historicalVideoSourceVerification: !mode.endsWith('-off') }
        if (mode === 'watch' || mode === 'watch-off') {
          const waits = await assertNewNativeDispatchAllowed(ledger,
            [{ previewPath: next.preview_path, key: next.idempotency_key }], undefined, undefined, { client, ...verification })
          if (mode === 'watch') expect(waits.size).toBe(0)
          else expect(waits.get(next.idempotency_key)).toMatchObject({ put_sent: false,
            waiting_speakers: [{ original_idempotency_key: prior.idempotency_key }] })
          expect(putCalls(provider)).toHaveLength(count)
          return
        }
        const dispatch = (store: JubianLedger, item: typeof next) => storyboardMethod(client, store,
          { method: mode.startsWith('generate') ? 'generate' : 'submit_video', ...item }, verification)
        const result = mode.startsWith('batch')
          ? (await storyboardMethod(client, ledger, { method: 'submit_video_batch', video_previews: [next, later] },
            verification)).results
          : await dispatch(ledger, next)
        if (mode.startsWith('batch')) {
          expect(result).toMatchObject([{}, { put_sent: false, status: 'waiting_for_voice_reference',
            waiting_speakers: [{ original_idempotency_key: mode === 'batch' ? next.idempotency_key : prior.idempotency_key }] }])
          expect(await ledger.find(later.idempotency_key)).toBeUndefined()
        }
        const receipt: unknown = Array.isArray(result) ? result[0] : result
        if (['single', 'generate', 'batch', 'failed', 'repeat', 'wrong-period'].includes(mode)) {
          expect(receipt).toMatchObject({ put_sent: true, voice_sample_slots: ['asset:81285/adult'] })
          if (mode === 'repeat') {
            const restored = new JubianLedger({ root: join(root, 'ledger') })
            expect(await dispatch(restored, next)).toMatchObject({ replayed: true })
            expect(await dispatch(restored, later)).toMatchObject({ put_sent: false,
              waiting_speakers: [{ original_idempotency_key: next.idempotency_key }] })
          }
          expect(putCalls(provider)).toHaveLength(count + 1)
        } else {
          expect(receipt).toMatchObject({ put_sent: false, status: 'waiting_for_voice_reference' })
          expect(await ledger.find(next.idempotency_key)).toBeUndefined()
          expect(putCalls(provider)).toHaveLength(count)
        }
      } finally {
        vi.unstubAllEnvs()
        await wire.close()
      }
    })

  it('reserves only the first sample per role, including two workers using different original cards', async () => {
    const { provider, items } = await batch(2, ['陆沉舟（平静）：「欢迎。」', '陆沉舟：「请坐。」'])
    const workers = [ledger, new JubianLedger({ root: join(root, 'ledger') })]
    const results = await Promise.all(items.map((item, index) =>
      submitVideoMethod(clientFor(provider), workers[index]!, item)))
    const winner = results.findIndex(result => result.put_sent === true)
    expect(winner).toBeGreaterThanOrEqual(0)
    expect(results[winner]).toMatchObject({ voice_sample_slots: ['asset:81285/'] })
    const loser = results[1 - winner]!
    expect(loser).toMatchObject({ status: 'waiting_for_voice_reference', put_sent: false,
      waiting_speakers: [{ original_idempotency_key: items[winner]!.idempotency_key }] })
    expect(await ledger.find(items[1 - winner]!.idempotency_key)).toBeUndefined()
    expect(await ledger.find(items[winner]!.idempotency_key)).toMatchObject({ voice_sample_slots: ['asset:81285/'] })
    expect(await submitVideoMethod(clientFor(provider), ledger, items[winner]!)).toMatchObject({
      replayed: true, voice_sample_slots: ['asset:81285/'],
    })
    expect(putCalls(provider)).toHaveLength(1)
  })

  it('does not reserve a scene as a voice sample or block its next shot in a batch', async () => {
    const scene = '场景与站位锁定：@[会堂](guest)：大门在左侧。'
    const { provider, items } = await batch(3, [
      scene + '\n陆沉舟：「到了。」',
      scene,
      scene + '\n陆沉舟：「进来吧。」',
    ])
    const result = await submitVideoBatchMethod(clientFor(provider), ledger, { items })
    expect(result.results[0]).toMatchObject({ put_sent: true, voice_sample_slots: ['asset:81285/'] })
    expect(result.results[1]).toMatchObject({ put_sent: true })
    expect(result.results[1]).not.toHaveProperty('voice_sample_slots')
    expect(result.results[2]).toMatchObject({ put_sent: false, status: 'waiting_for_voice_reference',
      waiting_speakers: [{ speaker: '陆沉舟', original_idempotency_key: items[0]?.idempotency_key }] })
    expect(putCalls(provider)).toHaveLength(2)
  })

  it('defers the real repeat speaker after a wardrobe note and sends the independent silent shot', async () => {
    const { provider, items } = await batch(4, [
      '陆沉舟：「等我。」',
      '【造型锁定】 陆沉舟：深色外套。\n陆沉舟（沉默）：看向窗外。',
      '【服装锁定】 苏晚：白裙。陆沉舟：「别走。」',
      '【发型】\n苏晚：长发。\n陆沉舟：「我到了。」',
    ])
    const result = await submitVideoBatchMethod(clientFor(provider), ledger, { items })
    expect(result).toMatchObject({ total: 4, waiting_for_voice_reference: 2 })
    expect(result.results[0]).toMatchObject({ voice_sample_slots: ['asset:81285/'] })
    expect(result.results[1]).not.toHaveProperty('voice_sample_slots')
    for (const deferred of result.results.slice(2)) {
      expect(deferred).toMatchObject({ status: 'waiting_for_voice_reference', put_sent: false,
        waiting_speakers: [{ speaker: '陆沉舟', original_idempotency_key: items[0]?.idempotency_key }] })
    }
    expect(putCalls(provider).map(call => call.body?.id).sort()).toEqual([916953, 916954])
  })

  it('separates default card names across episodes while retaining same-episode duplicate checks', async () => {
    const { provider, directory } = await batch()
    const client = clientFor(provider)
    const review = { client, filter: { voice: false, sceneAndCast: false }, signal: new AbortController().signal, concurrency: 1 }
    const cards = []
    if (!provider.storyboards) throw new Error('Expected fixture inventory')
    for (const [id, episodeCount] of [[916956, 17], [916957, 18], [916958, 17]] as const) {
      provider.storyboards[String(id)] = { ...STORYBOARD, id, storyboardName: '分镜1', episodeId: episodeCount + 10000, episodeCount }
      const preview = await prepareVideoMethod(client, ledger, { storyboard_id: id, project_dir: directory })
      cards.push({ preview_path: String(preview.preview_path), idempotency_key: String(preview.idempotencyKey) })
    }
    const ready = await readVideoBatchPreviews(cards.slice(0, 2), 3, review)
    expect(ready.map(item => paymentTarget(item.preview_path, item.preview).episode)).toEqual([17, 18])
    await expect(readVideoBatchPreviews(cards, 3, review)).rejects.toThrow('多版候选')
    expect(putCalls(provider)).toHaveLength(0)
  })

  it('defers a repeated role while independently submitting a different speaker and a silent shot', async () => {
    const { provider, items } = await batch(4, ['陆沉舟：「来了。」', '陆沉舟：「回家。」', '苏晚：「到了。」', '两人无声点头。'])
    const result = await submitVideoBatchMethod(clientFor(provider), ledger, { items })
    expect(result).toMatchObject({ total: 4, waiting_for_voice_reference: 1 })
    expect(result.results[0]).toMatchObject({ voice_sample_slots: ['asset:81285/'] })
    expect(result.results[3]).not.toHaveProperty('voice_sample_slots')
    expect(result.results[1]).toMatchObject({ status: 'waiting_for_voice_reference', put_sent: false,
      waiting_speakers: [{ speaker: '陆沉舟', original_idempotency_key: items[0]!.idempotency_key }] })
    expect(putCalls(provider).map(call => Number(call.body?.id)).sort()).toEqual([916953, 916955, 916956])
    expect(await ledger.find(items[1]!.idempotency_key)).toBeUndefined()
  })

  it('MED-336 defers only a pack containing a conflicting dialogue reference and retains other speakers', async () => {
    const { provider, directory } = await batch(3)
    if (!provider.storyboards) throw new Error('Expected original card inventory')
    const leadVoice = { materialType: 'audio', materialAssetId: 437397, materialKey: 'voice-lead',
      materialUrl: 'https://media.example/lead.wav', fileName: '甲声线', sortOrder: 1, audioDuration: 2 }
    const guestVoice = { ...leadVoice, materialAssetId: 437398, materialKey: 'voice-guest',
      materialUrl: 'https://media.example/guest.wav', fileName: '乙声线', sortOrder: 2 }
    await writeFile(join(directory, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708,
      project_bible: { characters: [
        { name: '陆沉舟', character_id: 'lead', asset_id: 81285, voice_profiles: [{ voice_period_id: 'adult',
          reference_audio_asset_id: leadVoice.materialAssetId, reference_audio: leadVoice.materialUrl }] },
        { name: '苏晚', character_id: 'guest', asset_id: 83670, voice_profiles: [{ voice_period_id: 'adult',
          reference_audio_asset_id: guestVoice.materialAssetId, reference_audio: guestVoice.materialUrl }] },
      ] } }))
    const correct = '陆沉舟@[本人](voice-lead)：「签字。」\n苏晚@[本人](voice-guest)：「收到。」'
    const prompts = [correct + '\n陆沉舟@[错引](voice-guest)：「再确认。」', correct,
      '【镜头24】\n人物：陆沉舟、苏晚\n发声类型：action\n动作：两人在办公室交接文件。\n台词：无']
    for (const [index, prompt] of prompts.entries()) {
      const id = 916953 + index
      const materials = index === 2 ? MATERIALS : [...MATERIALS, leadVoice, guestVoice]
      provider.storyboards[String(id)] = { ...STORYBOARD, id, storyboardName: '第1集-分镜' + String(index + 1),
        storyboardMaterialList: materials, modelConfig: JSON.stringify({ ...MODEL_CONFIG,
          prompt: PROMPT + '\n' + prompt, materialList: materials }) }
    }
    const client = clientFor(provider)
    const prepared = await Promise.all([916953, 916954, 916955].map(storyboard_id =>
      prepareVideoMethod(client, ledger, { storyboard_id, project_dir: directory })))
    const [conflict, valid, action] = prepared
    expect(conflict?.voice_continuity_review).toMatchObject({ speakers: [
      { name: '陆沉舟', status: 'bind_existing', unverified_material_keys: ['voice-guest'] },
      { name: '苏晚', status: 'bound' },
    ] })
    expect(valid?.voice_continuity_review).toMatchObject({ speakers: [{ status: 'bound' }, { status: 'bound' }] })
    expect(action?.voice_continuity_review).toMatchObject({ status: 'no_dialogue_detected' })
    const items = prepared.map(preview => ({ preview_path: String(preview.preview_path), idempotency_key: String(preview.idempotencyKey) }))
    expect(putCalls(provider)).toHaveLength(0)
    const result = await submitVideoBatchMethod(client, ledger, { items })
    expect(result.results[0]).toMatchObject({ status: 'waiting_for_voice_reference', put_sent: false, waiting_speakers: [
      { speaker: '陆沉舟', reason: 'bind_existing', unverified_material_keys: ['voice-guest'] },
    ] })
    expect(result.results[1]).toMatchObject({ put_sent: true })
    expect(result.results[2]).toMatchObject({ put_sent: true })
    expect(result.results[2]).not.toHaveProperty('voice_sample_slots')
    expect(putCalls(provider).map(call => call.body?.id).sort()).toEqual([916954, 916955])
    const conflictKey = conflict?.idempotencyKey
    if (typeof conflictKey !== 'string') throw new Error('Missing conflicting preview key')
    expect(await ledger.find(conflictKey)).toBeUndefined()
    await submitVideoBatchMethod(client, new JubianLedger({ root: ledger.root }), { items })
    expect(putCalls(provider).map(call => call.body?.id).sort()).toEqual([916954, 916955])
    expect(await ledger.find(conflictKey)).toBeUndefined()
  })

  it('withholds a named phone role on the frozen pack while permitting the silent pack', async () => {
    const { provider, items } = await batch(2, ['镜头一：车里点开免提。顾经理（画外电话里的声音）：「请到大厅。」', '无对白。'])
    const preview = await prepareVideoMethod(clientFor(provider), ledger, {
      storyboard_id: 916953, project_dir: join(root, 'project'),
    })
    expect(preview.voice_continuity_review).toMatchObject({ speakers: [{ name: '顾经理', status: 'identify_speaker' }] })
    expect(preview.next).toContain('先按剧本登记角色及声线时期')
    const result = await submitVideoBatchMethod(clientFor(provider), ledger, { items })
    expect(result.results[0]).toMatchObject({ status: 'waiting_for_voice_reference', put_sent: false,
      waiting_speakers: [{ speaker: '顾经理', reason: 'identify_speaker' }] })
    expect(result.results[1]).not.toHaveProperty('voice_sample_slots')
    expect(putCalls(provider).map(call => call.body?.id)).toEqual([916954])
    expect(await ledger.find(items[0]!.idempotency_key)).toBeUndefined()
  })

  it('reuses a historical paid sample from a verified legacy preview before permitting further dialogue', async () => {
    const { provider, items } = await batch(2, ['陆沉舟：「来了。」', '陆沉舟：「回家。」'])
    const prior = items[0]!
    const frozen = JSON.parse(await readFile(prior.preview_path, 'utf8')) as NativeVideoPreview
    await ledger.begin({ idempotencyKey: prior.idempotency_key, method: 'storyboard_native_submit', scriptId: 2708,
      beforeTaskIds: [], videoPreviewPath: prior.preview_path, requestSha256: bodyHash(frozen.payload) })
    const result = await submitVideoBatchMethod(clientFor(provider), ledger, { items: [items[1]!] })
    expect(result.results[0]).toMatchObject({ status: 'waiting_for_voice_reference', put_sent: false,
      waiting_speakers: [{ original_idempotency_key: prior.idempotency_key }] })
    expect(putCalls(provider)).toHaveLength(0)
  })


  it('keeps existing original keys read-only and scopes historical voice evidence to verified payloads', async () => {
    const { provider, items } = await batch(3, ['陆沉舟：「谢谢。」', '陆沉舟：「再见。」', '苏晚（OS）：「他来过了。」'])
    const frozen = await readVideoBatchPreviews(items, 3)
    const prior = frozen[0]!, next = frozen[1]!, thought = frozen[2]!
    const original = { method: 'storyboard_native_submit' as const, scriptId: 2708, beforeTaskIds: [],
      requestSha256: bodyHash(prior.preview.payload), videoPreviewPath: prior.preview_path }
    await ledger.begin({ ...original, idempotencyKey: 'old-without-evidence', videoPreviewPath: join(root, 'gone.json') })
    const damaged = join(dirname(prior.preview_path), 'legacy-damaged.json')
    await writeFile(damaged, '{')
    await ledger.begin({ ...original, idempotencyKey: 'unreadable-archive', videoPreviewPath: damaged })
    await ledger.begin({ ...original, idempotencyKey: 'unrelated-fingerprint' })
    await ledger.begin({ ...original, idempotencyKey: prior.idempotency_key, requestSha256: 'different-payload' })
    const result = await planFreshVideoVoices(ledger, [prior, next, thought])
    expect([...result.keys()]).toEqual([thought.idempotency_key])
    expect(result.get(thought.idempotency_key)).toMatchObject({ waiting_speakers: [{ reason: 'need_clear_dialogue' }] })
    await writeFile(join(root, 'project', 'project_config.json'), JSON.stringify({ jubian_script_id: 2708, project_bible: {
      characters: [{ name: '陆沉舟', character_id: 'lead', asset_id: 81285, voice_profiles: [{ voice_period_id: 'adult',
        reference_audio_asset_id: 802, reference_audio: 'https://assets.example.test/lead.wav' }] }],
    } }))
    const missing = await planFreshVideoVoices(ledger, [prior, next])
    expect(missing.get(next.idempotency_key)).toMatchObject({ waiting_speakers: [{ reason: 'bind_existing' }] })
    const preview = await prepareVideoMethod(clientFor(provider), ledger, {
      storyboard_id: next.preview.storyboardId, project_dir: join(root, 'project'),
    })
    expect(preview.voice_continuity_review).toMatchObject({ speakers: [{ status: 'bind_existing' }] })
    expect(preview.next).toContain('重新绑定')
    await ledger.begin({ ...original, idempotencyKey: 'older-role-sample', voiceSampleSlots: ['asset:81285/'] })
    await ledger.begin({ ...original, idempotencyKey: 'duplicate-role-sample', voiceSampleSlots: ['asset:81285/'] })
    const source = { materialType: 'audio', materialKey: 'existing-voice', materialUrl: 'https://assets.example.test/old.wav' }
    const card = { ...next.preview.payload, storyboardMaterialList: [...MATERIALS, source], modelConfig: JSON.stringify({
      ...MODEL_CONFIG, materialList: [...MATERIALS, source], prompt: PROMPT + '\n陆沉舟（平静）@[旧录音](existing-voice)：「再见。」',
    }) }
    const oldBinding = await planFreshVideoVoices(ledger, [{ ...next, preview: { ...next.preview, payload: card } }])
    expect(oldBinding.get(next.idempotency_key)).toMatchObject({ waiting_speakers: [{
      reason: 'bind_existing', existing_material_keys: ['existing-voice'], original_idempotency_key: 'older-role-sample',
    }] })
  })


  it.each(['missing', 'replaced'] as const)('refuses an initially recorded batch key after its record is %s', async (change) => {
    const { provider, items } = await batch()
    for (const item of items) {
      const preview = JSON.parse(await readFile(item.preview_path, 'utf8')) as NativeVideoPreview
      await ledger.begin({ idempotencyKey: item.idempotency_key, method: 'storyboard_native_submit', scriptId: 2708,
        requestSha256: bodyHash(preview.payload), beforeTaskIds: [], videoPreviewPath: item.preview_path })
    }
    const originalFind = ledger.find.bind(ledger)
    let reads = 0
    const find = vi.spyOn(ledger, 'find').mockImplementation(async (key) => {
      const initial = ++reads <= items.length
      const record = await originalFind(key)
      if (initial || record === undefined) return record
      return change === 'missing' ? undefined : { ...record, record_id: 'replacement-' + record.record_id }
    })
    try {
      await expect(submitVideoBatchMethod(clientFor(provider), ledger, { items }))
        .rejects.toThrow(change === 'missing' ? 'No recorded video submission' : 'Recorded video submission identity changed')
    } finally { find.mockRestore() }
    expect(provider.calls).toEqual([])
    expect(await ledger.records()).toHaveLength(items.length)
  })

  it('refuses a linked batch preview before creating a reservation', async () => {
    const { provider, items } = await batch(1)
    const link = join(root, 'linked-preview.json')
    await symlink(items[0]!.preview_path, link, 'file')
    await expect(submitVideoBatchMethod(clientFor(provider), ledger, { items: [{ ...items[0]!, preview_path: link }] }))
      .rejects.toThrow('Unreadable video preview')
    expect(provider.calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it.each([{ videoBatchConcurrency: 0 }, { videoBatchConcurrency: 9 }, { videoBatchConcurrency: 1.5 },
    { videoBatchMaxItems: 0 }, { videoBatchMaxItems: 101 }, { videoBatchMaxItems: 1.5 }])
  ('rejects invalid configured batch bounds %j', (config) => {
    expect(() => resolveVideoBatchOptions(config)).toThrow('videoBatchConcurrency')
  })

  it('rejects missing, empty and oversized batches before reading previews', async () => {
    const { provider, items } = await batch()
    for (const args of [{}, { items: [] }, { items }]) {
      await expect(submitVideoBatchMethod(clientFor(provider), ledger, args, { concurrency: 1, maxItems: 1 }))
        .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    }
    await expect(submitVideoBatchMethod(clientFor(provider), ledger,
      { items: [{ ...items[0]!, preview_path: join(root, 'missing-preview') }] })).rejects.toThrow('Unreadable video preview')
    expect(provider.calls).toEqual([])
  })

  it('rejects a batch spanning different project directories', async () => {
    const { provider, items } = await batch()
    const other = await project(2708, 'other-project'), directory = join(other, 'video_tasks')
    await mkdir(directory)
    const copied = join(directory, 'copied.storyboard-native.prepared.json')
    await writeFile(copied, await readFile(items[1]!.preview_path))
    await expect(submitVideoBatchMethod(clientFor(provider), ledger,
      { items: [items[0]!, { ...items[1]!, preview_path: copied }] })).rejects.toThrow('one project')
    expect(provider.calls).toEqual([])
  })

  it.each(['method', 'project', 'request'] as const)('refuses a recorded %s conflict before live reads', async (conflict) => {
    const { provider, items } = await batch()
    const preview = JSON.parse(await readFile(items[0]!.preview_path, 'utf8')) as { payload: Record<string, unknown> }
    const { bodyHash } = await import('../src/write.ts')
    await ledger.begin({ idempotencyKey: items[0]!.idempotency_key,
      method: conflict === 'method' ? 'asset_register' : 'storyboard_native_submit',
      scriptId: conflict === 'project' ? 1 : 2708,
      requestSha256: conflict === 'request' ? 'sha256:different' : bodyHash(preview.payload) })
    await expect(submitVideoBatchMethod(clientFor(provider), ledger, { items })).rejects.toThrow('different video submission')
    expect(provider.calls).toEqual([])
  })

  it('leaves a mixed batch with a lost primary receipt for the Host to recover from the retained reservation', async () => {
    const { provider, items } = await batch()
    const first = items[0]!
    const original = await ledger.begin({ idempotencyKey: first.idempotency_key, method: 'storyboard_native_submit',
      scriptId: 2708, requestSha256: 'original-video-intent', quotedAmount: '1.00', quoteUnit: 'CNY' })
    const lookup = vi.spyOn(ledger, 'find').mockResolvedValueOnce({ ...original.record, retained_video_reservation: true })
      .mockResolvedValueOnce(undefined)
    try {
      const { reconcileMixedVideoBatch } = await import('../src/native.ts')
      expect(await reconcileMixedVideoBatch(clientFor(provider), ledger, items, resolveVideoBatchOptions())).toBeUndefined()
      expect(provider.calls).toEqual([])
      expect(await ledger.records()).toHaveLength(1)
    } finally { lookup.mockRestore() }
  })

  it('reconciles the recorded part of a batch without sending or reserving its other keys', async () => {
    const { provider, items } = await batch()
    const { bodyHash } = await import('../src/write.ts')
    for (const [index, item] of items.entries()) {
      const preview = JSON.parse(await readFile(item.preview_path, 'utf8')) as { payload: Record<string, unknown> }
      await ledger.begin({ idempotencyKey: item.idempotency_key, method: 'storyboard_native_submit',
        scriptId: 2708, requestSha256: bodyHash(preview.payload), quotedAmount: '1.00', quoteUnit: 'CNY' })
      if (index === 0) {
        const mixed = await submitVideoBatchMethod(clientFor(provider), ledger, { items })
        expect(mixed.results).toMatchObject([
          { replayed: true, idempotency_key: item.idempotency_key, put_sent: false },
          { status: 'reconcile_required', idempotency_key: items[1]?.idempotency_key, recorded: false, put_sent: false },
        ])
        expect(await ledger.records()).toHaveLength(1)
      }
    }
    const result = await submitVideoBatchMethod(clientFor(provider), ledger, { items })
    expect(result).toMatchObject({ submitted: 0, reconcile_required: 2 })
    expect(result.results.map(row => row.outcome)).toEqual(['unknown', 'unknown'])
    expect(putCalls(provider)).toEqual([])
  })

  it('reconciles a concurrent reservation made after the batch preflight began', async () => {
    const { provider, items } = await batch()
    const [first] = items
    if (!first) throw new Error('Missing first test pack')
    const preview = JSON.parse(await readFile(first.preview_path, 'utf8')) as NativeVideoPreview
    const otherWorker = new JubianLedger({ root: ledger.root })
    let reads = 0
    provider.onTaskList = async () => {
      if (++reads === 2) await otherWorker.begin({ idempotencyKey: first.idempotency_key, scriptId: 2708,
        method: 'storyboard_native_submit', requestSha256: bodyHash(preview.payload) })
    }
    const result = await submitVideoBatchMethod(clientFor(provider), ledger, { items })
    expect(result.results).toMatchObject([{ replayed: true, put_sent: false }, { recorded: false, put_sent: false }])
    expect(await ledger.records()).toHaveLength(1)
    expect(putCalls(provider)).toHaveLength(0)
  })

  it('refuses a prior remote task and a missing per-item price without reserving', async () => {
    const { provider, items } = await batch()
    provider.tasks = [{ id: 123, scriptId: 2708, storyboardId: 916953, taskType: 1 }]
    await expect(submitVideoBatchMethod(clientFor(provider), ledger, { items })).rejects.toThrow('本批未提交')
    provider.tasks = []
    await writeFile(join(ledger.root, 'authorization.json'), JSON.stringify({ version: 1,
      projects: { '2708': { limit: '1000', unit: 'CNY' } } }))
    await expect(submitVideoBatchMethod(clientFor(provider), ledger, { items })).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' })
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('keeps accepted writes unresolved when early and final task reads disconnect', async () => {
    const { provider, items } = await batch()
    provider.onPut = () => { provider.onTaskRead = async () => { throw new Error('task reads disconnected') } }
    expect(await submitVideoBatchMethod(clientFor(provider), ledger, { items }))
      .toMatchObject({ submitted: 0, reconcile_required: 2 })
    expect(putCalls(provider)).toHaveLength(2)
    expect((await ledger.records()).map(row => row.outcome)).toEqual(['accepted', 'accepted'])
  })

  it('preserves intents when settlement storage fails after an accepted batch PUT', async () => {
    const { provider, items } = await batch()
    class FailingSettlement extends JubianLedger {
      override async settle(): Promise<void> { throw new Error('storage unavailable') }
    }
    const broken = new FailingSettlement({ root: ledger.root })
    expect(await submitVideoBatchMethod(clientFor(provider), broken, { items }))
      .toMatchObject({ submitted: 0, reconcile_required: 2 })
    expect((await ledger.records()).map(row => row.outcome)).toEqual([null, null])
    await submitVideoBatchMethod(clientFor(provider), broken, { items })
    expect(putCalls(provider)).toHaveLength(2)
  })

  it('does not claim an unrelated historical task with no storyboard identity', async () => {
    const { provider, items } = await batch()
    provider.tasks = [{ id: 123, scriptId: 2708, taskType: 1 }]
    expect(await submitVideoBatchMethod(clientFor(provider), ledger, { items }))
      .toMatchObject({ submitted: 0, reconcile_required: 2 })
    expect(putCalls(provider)).toHaveLength(2)
  })

  it('retains reconciliation when the final list works but related task details fail', async () => {
    const { provider, items } = await batch()
    provider.onPut = (payload) => {
      provider.tasks.push({ id: Number(payload.id) + 100000, scriptId: 2708, taskType: 1 })
      provider.onTaskRead = async (path) => {
        if (!path.includes('/task/list')) throw new Error('task detail disconnected')
      }
    }
    expect(await submitVideoBatchMethod(clientFor(provider), ledger, { items }))
      .toMatchObject({ submitted: 0, reconcile_required: 2 })
    expect(putCalls(provider)).toHaveLength(2)
  })

  it('refuses a batch total outside safe numeric range even if each reservation is individually valid', async () => {
    const { provider, items } = await batch()
    await writeFile(join(ledger.root, 'authorization.json'), JSON.stringify({ version: 1,
      projects: { '2708': { limit: '90071992547409.90', unit: 'CNY', estimates: { storyboard_native_submit: '60000000000000' } } } }))
    await expect(submitVideoBatchMethod(clientFor(provider), ledger, { items })).rejects.toThrow('numeric range')
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('rejects a stale preview and duplicate storyboard before any PUT or reservation', async () => {
    const { provider, items } = await batch()
    provider.storyboards!['916954'] = { ...second, modelConfig: JSON.stringify({ ...MODEL_CONFIG,
      prompt: `${PROMPT} changed` }) }
    await expect(submitVideoBatchMethod(clientFor(provider), ledger, { items })).rejects.toThrow()
    expect(putCalls(provider)).toHaveLength(0)
    expect(await ledger.records()).toEqual([])
    provider.storyboards!['916954'] = second
    await expect(submitVideoBatchMethod(clientFor(provider), ledger, { items: [items[0]!, items[0]!] }))
      .rejects.toThrow()
    expect(putCalls(provider)).toHaveLength(0)
    await expect(submitVideoBatchMethod(clientFor(provider), ledger, { items: [items[0]!,
      { ...items[1]!, idempotency_key: items[0]!.idempotency_key }] })).rejects.toThrow()
    expect(await ledger.records()).toEqual([])
  })

  it('refuses the entire batch when its combined estimate exceeds the budget', async () => {
    const { provider, items } = await batch()
    await writeFile(join(ledger.root, 'authorization.json'), JSON.stringify({ version: 1, projects: {
      '2708': { limit: '1', unit: 'CNY', estimates: { storyboard_native_submit: '1' } },
    } }))
    await expect(submitVideoBatchMethod(clientFor(provider), ledger, { items }))
      .rejects.toThrow()
    expect(putCalls(provider)).toHaveLength(0)
    expect(await ledger.records()).toEqual([])
  })

  function episodeLimits(limits: Record<string, number>) {
    return writeFile(join(ledger.root, 'authorization.json'), JSON.stringify({ version: 1,
      projects: { '2708': { limit: '1000', unit: 'CNY' } }, episode_video_limits: { '2708': limits } }))
  }

  it('rejects all new reservations when a batch exceeds one episode ceiling', async () => {
    const { provider, items } = await batch(3, [], [401, 401, 402])
    await episodeLimits({ '401': 10000, '402': 10000 })
    const quoted = items.map((item, index) => ({ ...item,
      estimated_cost_cny: index === 1 ? '40.01' : '60.00', estimate_basis: 'Current fixture rate' }))
    await expect(submitVideoBatchMethod(clientFor(provider), ledger, { items: quoted }))
      .rejects.toThrow('超出基础视频额度')
    expect(putCalls(provider)).toHaveLength(0)
    expect(await ledger.records()).toEqual([])
    quoted[1]!.estimated_cost_cny = '40.00'
    await submitVideoBatchMethod(clientFor(provider), ledger, { items: quoted })
    expect(putCalls(provider)).toHaveLength(3)
    expect((await ledger.records()).map(record => [record.video_episode_id, record.quoted_amount])).toEqual([
      [401, '60.00'], [401, '40.00'], [402, '60.00'],
    ])
  })

  it('enforces a turn-specific ceiling across separate and batched video reservations', async () => {
    const { provider, items } = await batch(2, [], [401, 401])
    const quoted = items.map(item => ({ ...item, estimated_cost_cny: '16.00', estimate_basis: 'Current fixture rate' }))
    const approve = async () => 3000
    await expect(submitVideoBatchMethod(clientFor(provider), ledger, { items: quoted },
      undefined, undefined, undefined, undefined, approve)).rejects.toThrow('超出基础视频额度 30.00')
    expect(putCalls(provider)).toHaveLength(0)
    expect(await ledger.records()).toEqual([])
    await submitVideoMethod(clientFor(provider), ledger, quoted[0]!, undefined, false, undefined, undefined, undefined, approve)
    await expect(submitVideoMethod(clientFor(provider), ledger, quoted[1]!,
      undefined, false, undefined, undefined, undefined, approve)).rejects.toThrow('超出基础视频额度 30.00')
    expect(putCalls(provider)).toHaveLength(1)
    expect((await ledger.records()).map(record => [record.video_episode_id, record.quoted_amount])).toEqual([[401, '16.00']])
  })

  it('stops a single paid send after the host fence without requiring a new user message', async () => {
    const { provider, items } = await batch(1)
    const controller = new AbortController()
    await expect(submitVideoMethod(clientFor(provider), ledger, items[0]!, undefined, false, controller.signal,
      async () => { controller.abort(new Error('paused')) })).rejects.toThrow('paused')
    expect(putCalls(provider)).toHaveLength(0)
  })

  it('stops queued packs without resending an accepted pack on restart', async () => {
    const { provider, items } = await batch(3)
    const controller = new AbortController()
    const fence = vi.fn(async (key: string) => {
      if (key === items[1]!.idempotency_key) controller.abort()
    })
    const result = await submitVideoBatchMethod(clientFor(provider), ledger, { items, signal: controller.signal },
      { concurrency: 1, maxItems: 3 }, undefined, fence)
    expect(result.results.map(item => item.put_sent)).toEqual([true, false, false])
    expect(fence).toHaveBeenCalledTimes(2)
    await submitVideoBatchMethod(clientFor(provider), new JubianLedger({ root: join(root, 'ledger') }), { items })
    expect(putCalls(provider)).toHaveLength(1)
  })

  it('does not reserve a batch cancelled during the last scope check', async () => {
    const { provider, items } = await batch(1)
    const controller = new AbortController()
    const check = vi.fn(async () => { controller.abort(new Error('paused')) }).mockResolvedValueOnce(undefined)
    await expect(submitVideoBatchMethod(clientFor(provider), ledger, { items, signal: controller.signal },
      undefined, undefined, undefined, undefined, check)).rejects.toThrow('paused')
    expect(await ledger.records()).toHaveLength(0)
    expect(putCalls(provider)).toHaveLength(0)
  })

  it.each(['single', 'batch'])('honors a stop while persisting the %s send fence', async (mode) => {
    const { provider, items } = await batch(1, [], [401])
    let stopped = false
    const beforeSend = vi.fn(async () => { stopped = true })
    const check = async () => {
      if (stopped) throw new Error('operator stopped')
    }
    if (mode === 'single') {
      await expect(submitVideoMethod(clientFor(provider), ledger, items[0]!, undefined, false, undefined,
        beforeSend, undefined, check)).rejects.toThrow('operator stopped')
    } else {
      await expect(submitVideoBatchMethod(clientFor(provider), ledger, { items },
        resolveVideoBatchOptions(), undefined, beforeSend, undefined, check))
        .resolves.toMatchObject({ results: [{ put_sent: false, put_ambiguous: false }] })
    }
    expect(beforeSend).toHaveBeenCalledOnce()
    expect(putCalls(provider)).toHaveLength(0)
  })

  it('withholds the provider PUT if the operator lowers the episode ceiling after reservation', async () => {
    const { provider, items } = await batch(1, [], [401])
    const approved = vi.fn(async () => 1500).mockResolvedValueOnce(3000).mockResolvedValueOnce(3000)
    const quoted = { ...items[0]!, estimated_cost_cny: '16.00', estimate_basis: 'Current fixture rate' }
    await expect(submitVideoMethod(clientFor(provider), ledger, quoted, undefined, false, undefined,
      undefined, undefined, approved)).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' })
    expect(putCalls(provider)).toHaveLength(0)
  })

  it('keeps positively identified unlisted episodes on the ordinary project budget in the same batch', async () => {
    const { provider, items } = await batch(2, [], [401, 402])
    await episodeLimits({ '401': 10000 })
    await submitVideoBatchMethod(clientFor(provider), ledger, { items: items.map((item, index) => ({
      ...item, estimated_cost_cny: index === 0 ? '100.00' : '120.00', estimate_basis: 'Current fixture rate',
    })) })
    expect(putCalls(provider)).toHaveLength(2)
    expect((await ledger.records()).map(record => [record.video_episode_id, record.quoted_amount])).toEqual([
      [401, '100.00'], [undefined, '120.00'],
    ])
  })

  it('keeps an unlisted episode on the ordinary project allowance even when all other configured scopes differ', async () => {
    const { provider, items } = await batch(1, [], [402])
    await episodeLimits({ '401': 0 })
    await submitVideoMethod(clientFor(provider), ledger, { ...items[0]!,
      estimated_cost_cny: '5.00', estimate_basis: 'Current fixture rate' })
    expect(putCalls(provider)).toHaveLength(1)
    const records = await ledger.records()
    expect(records).toHaveLength(1)
    expect(records[0]?.video_episode_id).toBeUndefined()
  })

  it('requires a CNY reservation for the enrolled episode even if the project uses another currency', async () => {
    const { provider, items } = await batch(1, [], [401])
    await writeFile(join(ledger.root, 'authorization.json'), JSON.stringify({ version: 1,
      projects: { '2708': { limit: '1000', unit: 'USD', estimates: { storyboard_native_submit: '5.00' } } },
      episode_video_limits: { '2708': { '401': 10000 } } }))
    await expect(submitVideoMethod(clientFor(provider), ledger, items[0]!)).rejects.toThrow('缺少本集的有效人民币报价')
    expect(putCalls(provider)).toHaveLength(0)
    expect(await ledger.records()).toEqual([])
  })

  it('requires live episode identity and applies the episode ceiling to legacy generate with a frozen preview', async () => {
    const missing = await batch(1)
    await episodeLimits({ '401': 0 })
    const priced = { estimated_cost_cny: '5.00', estimate_basis: 'Current fixture rate' }
    await expect(submitVideoBatchMethod(clientFor(missing.provider), ledger,
      { items: [{ ...missing.items[0]!, ...priced }] })).rejects.toThrow('剧变分集归属未核实')
    expect(putCalls(missing.provider)).toHaveLength(0)
    const { provider, items } = await batch(1, [], [401])
    await expect(storyboardMethod(clientFor(provider), ledger, { method: 'generate', ...items[0]!, ...priced }))
      .rejects.toThrow('超出基础视频额度')
    provider.storyboards!['916953'] = { ...provider.storyboards!['916953'], episodeId: 402 }
    await expect(submitVideoBatchMethod(clientFor(provider), ledger,
      { items: [{ ...items[0]!, ...priced }] })).rejects.toThrow('preview is stale')
    expect(putCalls(provider)).toHaveLength(0)
    expect(await ledger.records()).toEqual([])
  })

  it('permits only one competing reservation, refuses a late reduction and replays the original key', async () => {
    const { provider, items } = await batch(2, [], [401, 401])
    await episodeLimits({ '401': 10000 })
    const reviewed = await readProjectBudget(ledger, 2708)
    const clients = [ledger, new JubianLedger({ root: ledger.root })]
    const quoted = items.map(item => ({ ...item, estimated_cost_cny: '60.00', estimate_basis: 'Current fixture rate' }))
    const results = await Promise.allSettled(quoted.map((item, index) => submitVideoMethod(clientFor(provider), clients[index]!, item)))
    const winner = results.findIndex(result => result.status === 'fulfilled')
    expect(winner).toBeGreaterThanOrEqual(0)
    const rejected = results.find(result => result.status === 'rejected')
    const error: unknown = rejected?.reason
    expect(error).toBeInstanceOf(JubianError)
    expect(error).toMatchObject({ code: 'BUDGET_EXCEEDED' })
    expect(putCalls(provider)).toHaveLength(1)
    const records = await ledger.records()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ video_episode_id: 401, quoted_amount: '60.00' })
    const afterRestart = new JubianLedger({ root: ledger.root })
    const change = { script_id: 2708, episode_ids: [401], expected_revision: reviewed.revision,
      authorization: { kind: 'user-answer' as const, reference: 'scope/session/call', text: 'Approve this fixture budget.' } }
    await expect(updateEpisodeVideoBudget(afterRestart, { ...change, limit_cents: 5999 }))
      .rejects.toThrow('不能低于当前已受理和未结')
    await expect(updateEpisodeVideoBudget(afterRestart, { ...change, limit_cents: 6000 }))
      .resolves.toMatchObject({ episode_video_limits_cents: { '401': 6000 }, limit_cents: 100000 })
    const replayed = await submitVideoMethod(clientFor(provider), afterRestart, quoted[winner]!)
    expect(replayed).toMatchObject({ replayed: true })
    expect(putCalls(provider)).toHaveLength(1)
  })

  it('counts the original untagged preview reservation and refuses to guess when its identity is unavailable', async () => {
    const { provider, items } = await batch(2, [], [401, 401])
    const original = items[0]!
    const preview = JSON.parse(await readFile(original.preview_path, 'utf8')) as { payload: Record<string, unknown> }
    await ledger.begin({ idempotencyKey: original.idempotency_key, method: 'storyboard_native_submit', scriptId: 2708,
      requestSha256: bodyHash(preview.payload), quotedAmount: '70.00', quoteUnit: 'CNY',
      beforeTaskIds: [], videoPreviewPath: original.preview_path })
    await episodeLimits({ '401': 10000 })
    const fresh = { ...items[1]!, estimated_cost_cny: '30.01', estimate_basis: 'Current fixture rate' }
    await expect(submitVideoMethod(clientFor(provider), ledger, fresh)).rejects.toThrow('超出基础视频额度')
    expect(putCalls(provider)).toHaveLength(0)
    expect((await ledger.records()).map(row => row.idempotency_key)).toEqual([original.idempotency_key])
    await writeFile(original.preview_path, '{}')
    await expect(submitVideoMethod(clientFor(provider), ledger, fresh)).rejects.toThrow('未核实分集归属')
    expect(putCalls(provider)).toHaveLength(0)
  })

  it('distinguishes unavailable historical preview evidence from real filesystem errors', async () => {
    const { items } = await batch(1)
    const item = items[0]!, path = await realpath(item.preview_path)
    const bytes = await readFile(path)
    const preview = JSON.parse(bytes.toString('utf8')) as NativeVideoPreview
    const { record } = await ledger.begin({ idempotencyKey: item.idempotency_key, method: 'storyboard_native_submit',
      scriptId: preview.scriptId, requestSha256: bodyHash(preview.payload), quotedAmount: '5.00', quoteUnit: 'CNY',
      beforeTaskIds: [], videoPreviewPath: path })
    const episodeOf = recordedBudgetEpisode(dirname(dirname(path)))
    await expect(episodeOf(record)).resolves.toBeUndefined()
    await expect(episodeOf({ ...record, method: 'storyboard_generate' })).resolves.toBeUndefined()
    await writeFile(path, '{')
    await expect(episodeOf(record)).resolves.toBeUndefined()
    await writeFile(path, bytes)
    try {
      previewReadErrors.set(path, Object.assign(new Error('preview disappeared during read'), { code: 'ENOENT' }))
      await expect(episodeOf(record)).resolves.toBeUndefined()
      const denied = Object.assign(new Error('preview read denied'), { code: 'EACCES' })
      previewReadErrors.set(path, denied)
      await expect(episodeOf(record)).rejects.toBe(denied)
    } finally {
      previewReadErrors.delete(path)
    }
  })

  it('reserves different agent estimates and rejects an over-budget batch before any PUT', async () => {
    const { provider, items } = await batch()
    const auto = new JubianLedger({ root: join(root, 'automatic-batch'), defaultLimitCents: () => 400000 })
    const estimates = items.map((item, index) => ({ ...item,
      estimated_cost_cny: index === 0 ? '2000.00' : '2000.01', estimate_basis: 'Catalogue rate and package usage' }))
    await expect(submitVideoBatchMethod(clientFor(provider), auto, { items: estimates })).rejects.toThrow()
    expect(putCalls(provider)).toHaveLength(0)
    expect(await auto.records()).toEqual([])
    await auto.begin({ idempotencyKey: 'earlier-project-reservation', method: 'video_upscale', scriptId: 2708,
      requestSha256: 'sha256:earlier', quotedAmount: '97.69', quoteUnit: 'CNY' })
    await auto.settle('earlier-project-reservation', { httpStatus: 200, applicationCode: 200,
      responseSha256: null, outcome: 'accepted' })
    estimates[0]!.estimated_cost_cny = '8.00'
    estimates[1]!.estimated_cost_cny = '9.00'
    provider.onPut = (payload) => {
      const id = Number(payload.id)
      const taskId = id + 100000
      provider.tasks.push({ id: taskId, scriptId: 2708, taskType: 1 })
      provider.subtasks[String(taskId)] = [childOf(payload, { aigcVideoTaskId: taskId, storyboardId: id })]
    }
    const submitted = await submitVideoBatchMethod(clientFor(provider), auto, { items: estimates })
    expect(submitted.results.map(result => result.budget)).toEqual(['8.00', '9.00'].map(amount => ({
      status: 'authorized', reason: '',
      this_submission: { reservation: { status: 'recorded', amount, unit: 'CNY', basis: 'quote_or_estimate' },
        provider_billing: 'not_observed' },
      project_accounting: { scope: 'project_before_submission', basis: 'local_reservations', unit: 'CNY',
        accepted_reservations_cents: 9769, pending_reservations_cents: 0 },
    })))
    expect(putCalls(provider)).toHaveLength(2)
    expect((await auto.find(items[0]!.idempotency_key))?.quoted_amount).toBe('8.00')
    expect((await auto.find(items[1]!.idempotency_key))?.quoted_amount).toBe('9.00')
  })

  it('refuses a drifting full task snapshot before the first PUT', async () => {
    const { provider, items } = await batch()
    let lists = 0
    provider.onTaskList = () => {
      lists += 1
      if (lists === 2) provider.tasks.push({ id: 123456, scriptId: 2708, storyboardId: 999999 })
    }
    await expect(submitVideoBatchMethod(clientFor(provider), ledger, { items })).rejects.toThrow()
    expect(putCalls(provider)).toHaveLength(0)
    expect(await ledger.records()).toEqual([])
  })

  it('refuses a task row without a stable ID before the first PUT', async () => {
    const { provider, items } = await batch()
    provider.tasks.push({ scriptId: 2708, storyboardId: 999999 })
    await expect(submitVideoBatchMethod(clientFor(provider), ledger, { items })).rejects.toThrow()
    expect(putCalls(provider)).toHaveLength(0)
    expect(await ledger.records()).toEqual([])
  })

  it('overlaps independent PUTs, returns input order and replays both keys read-only', async () => {
    const { provider, items } = await batch()
    let active = 0
    let peak = 0
    const twoPutCalls = barrier()
    const releasePuts = barrier()
    provider.onPut = async (payload) => {
      active += 1
      peak = Math.max(peak, active)
      if (active === 2) twoPutCalls.release()
      await releasePuts.promise
      const id = Number(payload.id)
      const taskId = id + 100000
      provider.tasks.push({ id: taskId, scriptId: 2708, taskType: 1 })
      provider.subtasks[String(taskId)] = [childOf(payload, { id: taskId + 200000,
        aigcVideoTaskId: taskId, storyboardId: id })]
      active -= 1
    }
    const pending = submitVideoBatchMethod(clientFor(provider), ledger, { items })
    try {
      await ready(twoPutCalls.promise)
      expect(active).toBe(2)
    } finally {
      releasePuts.release()
      await pending.catch(() => undefined)
    }
    const result = await pending
    expect(peak).toBe(2)
    expect(putCalls(provider)).toHaveLength(2)
    expect(result.results.map(item => item.idempotency_key)).toEqual(items.map(item => item.idempotency_key))
    expect(result.results.map(item => item.status)).toEqual(['submitted', 'submitted'])
    expect((await ledger.records()).map(record => record.outcome)).toEqual(['accepted', 'accepted'])
    provider.calls.length = 0
    const replay = await submitVideoBatchMethod(clientFor(provider), ledger, { items })
    expect(putCalls(provider)).toHaveLength(0)
    expect(replay.results.map(item => item.replayed)).toEqual([true, true])
  })

  it('keeps distinct storyboards with a shared parent task unresolved on submission and replay', async () => {
    const { provider, items } = await batch(3)
    const sharedId = 335343
    const independentId = 335345
    provider.onPut = (payload) => {
      const storyboardId = Number(payload.id)
      const taskId = storyboardId === 916955 ? independentId : sharedId
      if (!provider.tasks.some(task => task.id === taskId)) {
        provider.tasks.push({ id: taskId, scriptId: 2708, taskType: 1 })
      }
      const children = provider.subtasks[String(taskId)] ??= []
      children.push(childOf(payload, { id: storyboardId + 200000, aigcVideoTaskId: taskId, storyboardId }))
    }
    const verdicts = [
      { status: 'reconcile_required', task_id: null, ambiguous_task_id: String(sharedId), outcome: 'accepted' },
      { status: 'reconcile_required', task_id: null, ambiguous_task_id: String(sharedId), outcome: 'accepted' },
      { status: 'submitted', task_id: String(independentId), outcome: 'accepted' },
    ]
    const first = await submitVideoBatchMethod(clientFor(provider), ledger, { items })
    expect(first).toMatchObject({ submitted: 1, reconcile_required: 2, results: verdicts })
    expect(first.status).toBe('reconcile_required')
    expect(first.next).toContain('已核实 1 项')
    expect(putCalls(provider)).toHaveLength(3)

    const replay = await submitVideoBatchMethod(clientFor(provider), ledger, { items })
    expect(replay).toMatchObject({ submitted: 1, reconcile_required: 2, results: verdicts })
    expect(putCalls(provider)).toHaveLength(3)
  })

  it('keeps one unknown result on its original key and never resends the batch', async () => {
    const { provider, items } = await batch()
    provider.onPut = (payload) => {
      if (payload.id === 916954) throw new Error('lost connection')
      provider.tasks.push({ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1 })
      provider.subtasks['335343'] = [childOf(payload)]
    }
    const result = await submitVideoBatchMethod(clientFor(provider), ledger, { items })
    expect(putCalls(provider)).toHaveLength(2)
    expect(result.results.map(item => item.status)).toEqual(['submitted', 'reconcile_required'])
    expect(result.results[1]).toMatchObject({ put_error: { code: 'NETWORK_ERROR' } })
    expect((await ledger.find(items[1]!.idempotency_key))?.outcome).toBe('unknown')
    provider.calls.length = 0
    await submitVideoBatchMethod(clientFor(provider), ledger, { items })
    expect(putCalls(provider)).toHaveLength(0)
  })

  it('records a parsed response without a success application code as unknown', async () => {
    const { provider, items } = await batch()
    provider.onPut = (payload) => {
      const id = Number(payload.id)
      const taskId = id + 100000
      provider.tasks.push({ id: taskId, scriptId: 2708, storyboardId: id, taskType: 1 })
      provider.subtasks[String(taskId)] = [childOf(payload, { aigcVideoTaskId: taskId, storyboardId: id })]
    }
    provider.putResponse = payload => payload.id === 916954
      ? new Response(JSON.stringify([{ receipt: 1 }, { receipt: 2 }]), { status: 200 })
      : new Response(JSON.stringify({ code: 200, data: null }), { status: 200 })
    const result = await submitVideoBatchMethod(clientFor(provider), ledger, { items })
    expect(result.results.map(item => item.status)).toEqual(['submitted', 'reconcile_required'])
    expect(result.results[1]).toMatchObject({ outcome: 'unknown', put_ambiguous: true })
    expect((await ledger.find(items[1]!.idempotency_key))?.outcome).toBe('unknown')
  })

  it('bounds task readback without holding the paid PUT submission slots', async () => {
    const { provider, items } = await batch(4)
    const twoEarlyReads = barrier()
    const releaseEarly = barrier()
    const fourPuts = barrier()
    const twoFinalDetails = barrier()
    const releaseFinal = barrier()
    let lists = 0
    let activeEarly = 0
    let peakEarly = 0
    let finalDetails = 0
    let peakFinal = 0
    let activeFinal = 0
    let puts = 0
    provider.onTaskList = async () => {
      lists += 1
      if (lists <= 2) return
      activeEarly += 1
      peakEarly = Math.max(peakEarly, activeEarly)
      if (activeEarly === 2) twoEarlyReads.release()
      if (lists <= 4) await releaseEarly.promise
      activeEarly -= 1
    }
    provider.onTaskRead = async (path) => {
      if (lists < 7 || !path.startsWith('/admin/aigc/video/task/')
        || path.startsWith('/admin/aigc/video/task/list')
        || path.startsWith('/admin/aigc/video/task/sub/list')) return
      finalDetails += 1
      activeFinal += 1
      peakFinal = Math.max(peakFinal, activeFinal)
      if (activeFinal === 2) twoFinalDetails.release()
      if (finalDetails <= 2) await releaseFinal.promise
      activeFinal -= 1
    }
    provider.onPut = (payload) => {
      puts += 1
      if (puts === 4) fourPuts.release()
      const id = Number(payload.id)
      const taskId = id + 100000
      provider.tasks.push({ id: taskId, scriptId: 2708, storyboardId: id, taskType: 1 })
      provider.subtasks[String(taskId)] = [childOf(payload, { aigcVideoTaskId: taskId, storyboardId: id })]
    }
    const pending = submitVideoBatchMethod(clientFor(provider), ledger, { items },
      { concurrency: 2, maxItems: 4 })
    try {
      await ready(twoEarlyReads.promise)
      await ready(fourPuts.promise)
      expect(lists).toBe(4)
      expect(activeEarly).toBe(2)
      releaseEarly.release()
      await ready(twoFinalDetails.promise)
      expect(finalDetails).toBe(2)
    } finally {
      releaseEarly.release()
      releaseFinal.release()
      await pending.catch(() => undefined)
    }
    const result = await pending
    expect(putCalls(provider)).toHaveLength(4)
    expect(peakEarly).toBe(2)
    expect(peakFinal).toBe(2)
    expect(result.results.map(item => item.status)).toEqual(['submitted', 'submitted', 'submitted', 'submitted'])
  })

  it('leaves a batch task unresolved when later provider readback has stripped its identity', async () => {
    const { provider, items } = await batch()
    let lists = 0
    provider.onTaskList = () => {
      lists += 1
      if (lists === 5) provider.subtasks['1016953'] = [{ id: 1216953,
        aigcVideoTaskId: 1016953, storyboardId: 916953, taskStatus: 'submit' }]
    }
    provider.onPut = (payload) => {
      const id = Number(payload.id)
      const taskId = id + 100000
      provider.tasks.push({ id: taskId, scriptId: 2708, taskType: 1 })
      provider.subtasks[String(taskId)] = [childOf(payload, { aigcVideoTaskId: taskId, storyboardId: id })]
    }
    const result = await submitVideoBatchMethod(clientFor(provider), ledger, { items })
    expect(putCalls(provider)).toHaveLength(2)
    expect(result.results[0]).toMatchObject({ status: 'reconcile_required' })
    expect(result.results[0]?.status).not.toBe('subject_identity_lost')
  })
})

describe('select_assets', () => {
  const selections = [{ material_key: 'lead', asset_id: 81285 }, { material_key: 'guest', asset_id: 83670 }]
  const emptyStoryboard = { ...STORYBOARD, storyboardMaterialList: [] }

  it.each(['storyboard_read', 'subject_list_read', 'parent_asset_read', 'selection_validation', 'storyboard_readback'])
  ('locates an unreadable %s without assuming a selection was saved', async (stage) => {
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...emptyStoryboard } }
    if (stage === 'storyboard_read') provider.storyboard.scriptId = null
    if (stage === 'subject_list_read') provider.subjectPage = () => ({ rows: 'private-rows' })
    if (stage === 'parent_asset_read') provider.assets = {}
    if (stage === 'selection_validation') provider.storyboard.modelConfig = 'private-model\0'
    if (stage === 'storyboard_readback') provider.onPut = () => { provider.storyboard.id = null }
    const failure = await selectAssetsMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, selections, idempotency_key: 'check' }).catch((error: unknown) => error)
    expect(failure).toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(String(failure)).toContain('select_assets stage=' + stage)
    expect(String(failure)).not.toMatch(/private-|ledger|Unexpected token/)
    const saved = stage === 'storyboard_readback'
    expect(String(failure)).toContain(saved ? 'Keep the original key' : 'No selection PUT')
    expect(putCalls(provider)).toHaveLength(saved ? 1 : 0)
    expect(await ledger.records()).toHaveLength(saved ? 1 : 0)
  })

  it.each(['object', 'JSON string'])('reports a %s saved model when a free selection differs from the session choice', async (encoding) => {
    const expected = { modelId: 'doubao-seedance-2.5-flash', platformId: 'YU_DIAN', standardId: 101, resolution: '720p' }
    const legacyConfig = { ...MODEL_CONFIG, modelId: 'doubao-seedance-2.5', standardId: 93 }
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {},
      storyboard: { ...emptyStoryboard, modelConfig: JSON.stringify({ ...legacyConfig, ...expected }) },
      onPut: (payload) => {
        const config = JSON.parse(String(payload.modelConfig)) as Record<string, unknown>
        const saved = { ...config, modelId: legacyConfig.modelId, standardId: '93' }
        provider.storyboard.modelConfig = encoding === 'JSON string' ? JSON.stringify(saved) : saved
      } }
    const args = { storyboard_id: 916953, selections, idempotency_key: 'select-model-readback' }
    const client = clientFor(provider)
    const difference = { status: 'differs_from_session',
      expected: { ...expected, standardId: '101' },
      actual: { modelId: legacyConfig.modelId, platformId: 'YU_DIAN', standardId: '93', resolution: '720p', videoStandardId: '91' },
      differing_fields: ['modelId', 'standardId'] }
    const first = await selectAssetsMethod(client, ledger, args, expected)
    expect(first).toMatchObject({ status: 'applied', paid_requests: 0, video_model_readback: difference })
    expect(first.next).toContain('会话选择不一致')
    expect(await selectAssetsMethod(client, ledger, args, expected)).toMatchObject({
      status: 'already_applied', video_model_readback: difference,
    })
    expect(putCalls(provider)).toHaveLength(1)
    expect(putCalls(provider)[0]?.body?.isGenerate).toBe(0)
  })

  it('matches the same saved model with a numeric-string ID and a sub-specification alias', async () => {
    const { platformId, modelId, standardId, resolution, videoStandardId, ...rest } = MODEL_CONFIG
    const savedConfig = { ...rest, platformId, modelId, standardId: String(standardId), resolution,
      modelVideoStandardId: videoStandardId, materialList: MATERIALS }
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {},
      storyboard: { ...STORYBOARD, modelConfig: savedConfig } }
    const client = clientFor(provider)
    const actual = { platformId, modelId, standardId: String(standardId), resolution,
      videoStandardId: String(videoStandardId) }
    const args = { storyboard_id: 916953, selections, idempotency_key: 'select-model-match' }
    expect(await selectAssetsMethod(client, ledger, args, MODEL_CONFIG)).toMatchObject({
      status: 'already_applied',
      video_model_readback: { status: 'matches_session', actual, differing_fields: [] },
    })
    expect(await selectAssetsMethod(client, ledger, args)).not.toHaveProperty('video_model_readback')
    expect(putCalls(provider)).toEqual([])
  })

  it('saves with isGenerate=0, reads the order back and proves no task appeared', async () => {
    const provider: FakeProvider = { calls: [], storyboard: emptyStoryboard, tasks: [], subtasks: {} }
    const result = await selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953,
      selections, idempotency_key: 'select-1' })
    expect(putCalls(provider)).toHaveLength(1)
    expect(putCalls(provider)[0]?.body?.isGenerate).toBe(0)
    expect(result).toMatchObject({ status: 'applied', applied: true, paid_requests: 0,
      verified_readback: [{ materialKey: 'lead', materialAssetId: '81285' }, { materialKey: 'guest', materialAssetId: '83670' }] })
    expect((await ledger.find('select-1'))?.method).toBe('storyboard_select_assets')
  })

  it('selects assets over HTTP with repeated type-3 history rows on one page', async () => {
    const history = { id: 197, scriptId: 2708, taskType: 3, taskStatus: 'succeeded' }
    const tasks = Array.from({ length: 200 }, (_, index) => index >= 196
      ? { ...history } : { id: index + 1, scriptId: 2708, storyboardId: 999999, taskType: 1 })
    const pages: number[] = []
    const provider: FakeProvider = { calls: [], storyboard: emptyStoryboard, tasks, subtasks: {},
      taskPage: (page) => {
        pages.push(page)
        return { total: tasks.length, rows: tasks.slice((page - 1) * 100, page * 100) }
      },
    }
    const local = await localClientFor(provider)
    try {
      const result = await selectAssetsMethod(local.client, ledger, { storyboard_id: 916953,
        selections, idempotency_key: 'select-repeated-history' })
      expect(result).toMatchObject({ status: 'applied', paid_requests: 0, outcome: 'accepted',
        verification: { matches: true },
        verified_readback: [{ materialKey: 'lead', materialAssetId: '81285' },
          { materialKey: 'guest', materialAssetId: '83670' }] })
      expect(pages).toEqual([1, 2, 1, 2])
      expect(putCalls(provider)).toHaveLength(1)
      expect(putCalls(provider)[0]?.body).toMatchObject({ isGenerate: 0 })
      const records = await ledger.records()
      expect(records).toHaveLength(1)
      expect(records[0]).toMatchObject({ method: 'storyboard_select_assets', outcome: 'accepted', quoted_amount: null })
    } finally { await local.close() }
  })

  it.each([false, true])('audits the last page of a large project before binding (duplicate: %s)', async (duplicate) => {
    const tasks = Array.from({ length: 2014 }, (_, index) => ({ id: duplicate && index === 2013 ? 1 : index + 1,
      scriptId: 2708, storyboardId: 999999, taskType: 1 }))
    const pages: number[] = []
    const provider: FakeProvider = { calls: [], storyboard: emptyStoryboard, tasks, subtasks: {},
      taskPage: (page) => {
        pages.push(page)
        return { total: tasks.length, rows: tasks.slice((page - 1) * 100, page * 100) }
      } }
    const local = await localClientFor(provider)
    try {
      const attempt = selectAssetsMethod(local.client, ledger, { storyboard_id: 916953, selections, idempotency_key: 'long-audit' })
      if (duplicate) await expect(attempt).rejects.toThrow(/Duplicate video task ID/u)
      else await expect(attempt).resolves.toMatchObject({ status: 'applied', paid_requests: 0, verification: { matches: true } })
      expect(putCalls(provider)).toHaveLength(duplicate ? 0 : 1)
      expect(pages.filter(page => page === 21)).toHaveLength(duplicate ? 1 : 2)
    } finally { await local.close() }
  })

  it.each([
    { label: 'generation rows', types: [1, 1] },
    { label: 'unknown task types', types: [undefined, undefined] },
    { label: 'generation and history sharing an ID', types: [3, 1] },
    { label: 'a history row from another project', types: [3, 3], secondProject: 2709 },
    { label: 'history without a declared total', types: [3, 3], noTotal: true },
    { label: 'history duplicated across page boundaries', types: [3, 3], crossPage: true },
  ])('rejects a repeated task ID for $label before writing', async ({ types, secondProject, noTotal, crossPage }) => {
    const first = { id: 1, scriptId: 2708, taskType: types[0] }
    const repeat = { id: 1, scriptId: secondProject ?? 2708, taskType: types[1] }
    const tasks = crossPage
      ? [first, ...Array.from({ length: 99 }, (_, index) => ({ id: index + 2, scriptId: 2708, taskType: 1 })), repeat]
      : [first, repeat]
    const provider: FakeProvider = { calls: [], storyboard: emptyStoryboard, tasks, subtasks: {},
      taskPage: page => ({ ...(noTotal ? {} : { total: tasks.length }), rows: tasks.slice((page - 1) * 100, page * 100) }),
    }
    const detail: unknown = expect.stringContaining(
      `stage=before_save_task_audit. No selection PUT was sent by this call. Duplicate video task ID on inventory page ${crossPage ? '2' : '1'}.`)
    await expect(selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953,
      selections, idempotency_key: 'select-reject-duplicate' })).rejects.toMatchObject({
      code: 'CONTRACT_CHANGED', detail,
    })
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('reports an empty selection save response as unresolved and keeps the original write identity', async () => {
    const provider: FakeProvider = { calls: [], storyboard: emptyStoryboard, tasks: [], subtasks: {},
      putResponse: () => new Response(null, { status: 200 }) }
    const client = clientFor(provider)
    const args = { storyboard_id: 916953, selections, idempotency_key: 'select-empty-write-response' }
    const detail: unknown = expect.stringMatching(/stage=save_response.*Read back the storyboard.*HTTP 200.*0 bytes/)
    await expect(selectAssetsMethod(client, ledger, args)).rejects.toMatchObject({
      code: 'CONTRACT_CHANGED', detail,
      responseEvidence: { httpStatus: 200, applicationCode: null },
    })
    expect(putCalls(provider)).toHaveLength(1)
    expect(putCalls(provider)[0]?.body).toMatchObject({ isGenerate: 0 })
    expect(await ledger.find(args.idempotency_key)).toMatchObject({ outcome: 'unknown', http_status: 200 })
    expect(await selectAssetsMethod(client, ledger, args)).toMatchObject({ status: 'already_applied', applied: false })
    expect(putCalls(provider)).toHaveLength(1)
  })

  it('reports an incomplete task audit after a recorded selection save', async () => {
    const duplicate = { id: 1, scriptId: 2708, taskType: 1 }
    const provider: FakeProvider = { calls: [], storyboard: emptyStoryboard, tasks: [], subtasks: {},
      onPut: () => { provider.tasks = [duplicate, duplicate] } }
    const args = { storyboard_id: 916953, selections, idempotency_key: 'select-after-save-task-audit' }
    const detail: unknown = expect.stringMatching(/stage=after_save_task_audit.*Keep the original key.*Duplicate video task ID/)
    await expect(selectAssetsMethod(clientFor(provider), ledger, args)).rejects.toMatchObject({
      code: 'CONTRACT_CHANGED', detail,
    })
    expect(putCalls(provider)).toHaveLength(1)
    expect(putCalls(provider)[0]?.body).toMatchObject({ isGenerate: 0 })
    expect(await ledger.find(args.idempotency_key)).toMatchObject({ outcome: 'accepted' })
  })

  it('preserves an unexpected local task audit error before a selection write', async () => {
    const provider: FakeProvider = { calls: [], storyboard: emptyStoryboard, tasks: [], subtasks: {} }
    const client = clientFor(provider)
    const request = client.request.bind(client)
    const failure = new Error('Unexpected task audit failure')
    vi.spyOn(client, 'request').mockImplementation(args => args.path.startsWith('/admin/aigc/video/task/list')
      ? Promise.reject(failure) : request(args))
    await expect(selectAssetsMethod(client, ledger, {
      storyboard_id: 916953, selections, idempotency_key: 'select-unexpected-task-audit-error',
    })).rejects.toBe(failure)
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('shouts when a selection-only save created a task', async () => {
    const provider: FakeProvider = { calls: [], storyboard: emptyStoryboard, tasks: [], subtasks: {} }
    provider.onPut = () => {
      provider.tasks = [{ id: 1, scriptId: 2708, storyboardId: 916953, taskType: 1 }]
    }
    const result = await selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953,
      selections, idempotency_key: 'select-2' })
    expect(result.status).toBe('billing_safety_violation')
    expect(String(result.next)).toContain('立即停机')
  })

  it('does not PUT at all when the storyboard already holds the selection', async () => {
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, materialList: MATERIALS }) }, tasks: [], subtasks: {} }
    const result = await selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953,
      selections, idempotency_key: 'select-3' })
    expect(putCalls(provider)).toHaveLength(0)
    expect(result).toMatchObject({ status: 'already_applied', applied: false })
    expect(await ledger.find('select-3')).toBeUndefined()
  })

  it('refuses a selection with an explicitly blank key before it reads anything', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    await expect(selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953,
      selections, idempotency_key: ' ' })).rejects.toThrow()
    expect(provider.calls).toHaveLength(0)
  })

  it('rejects a decoded non-array selection without changing the card or creating a receipt', async () => {
    const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
    const args = JSON.parse('{"storyboard_id":916953,"idempotency_key":"malformed-selection","selections":{}}') as Parameters<typeof selectAssetsMethod>[2]
    await expect(selectAssetsMethod(clientFor(provider), ledger, args)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(putCalls(provider)).toHaveLength(0)
    expect(provider.storyboard).toEqual(STORYBOARD)
    expect(await ledger.find('malformed-selection')).toBeUndefined()
  })

  it('accepts a storyboard whose physical array order changed without changing keyed fields', async () => {
    const provider: FakeProvider = { calls: [], storyboard: emptyStoryboard, tasks: [], subtasks: {} }
    provider.onPut = (payload) => {
      // Provider physical row order does not change the saved identities.
      const materials = payload.storyboardMaterialList as Record<string, unknown>[]
      provider.storyboard = { ...provider.storyboard, storyboardMaterialList: [...materials].reverse() }
    }
    expect(await selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953,
      selections, idempotency_key: 'select-4' })).toMatchObject({ status: 'applied', verification: { matches: true } })
    expect((await ledger.find('select-4'))?.outcome).toBe('accepted')
  })
})


it('submits with an agent estimate under the default project budget without an authorization file', async () => {
  const auto = new JubianLedger({ root: join(root, 'automatic-ledger'), defaultLimitCents: () => 400000 })
  const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
  const preview = await prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: await project() })
  const previewPath = String(preview.preview_path)
  const idempotencyKey = String(preview.idempotencyKey)
  provider.onPut = (payload) => {
    provider.tasks = [{ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1 }]
    provider.subtasks['335343'] = [childOf(payload)]
  }
  const args = { preview_path: previewPath, idempotency_key: idempotencyKey,
    estimated_cost_cny: '8.00', estimate_basis: 'Current catalogue rate and this package duration' }
  expect(await submitVideoMethod(clientFor(provider), auto, args)).toMatchObject({ status: 'submitted' })
  expect((await auto.find(idempotencyKey))?.quoted_amount).toBe('8.00')
  expect(provider.calls.filter(call => call.method === 'PUT')).toHaveLength(1)
})


it.each([
  { estimated_cost_cny: '0', estimate_basis: 'rate' },
  { estimated_cost_cny: '-1', estimate_basis: 'rate' },
  { estimated_cost_cny: '8.00' },
  { estimate_basis: 'rate' },
])('rejects an unusable agent estimate before a paid PUT: %j', async (estimate) => {
  const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
  const preview = await prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: await project() })
  await expect(submitVideoMethod(clientFor(provider), ledger, { ...estimate,
    preview_path: String(preview.preview_path), idempotency_key: String(preview.idempotencyKey),
  })).rejects.toThrow('estimated_cost_cny')
  expect(putCalls(provider)).toHaveLength(0)
  expect(await ledger.records()).toEqual([])
})

describe('keyed binding executor regressions', () => {
  const selections = [{ material_key: 'lead', asset_id: 81285 }, { material_key: 'guest', asset_id: 83670 }]
  it('repairs conflicting saved references through explicit selection, then prepares without another selection PUT', async () => {
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG,
        materialList: [{ ...MATERIALS[0], assetId: 'different' }, MATERIALS[1]] }) } }
    const client = clientFor(provider)
    const result = await selectAssetsMethod(client, ledger,
      { storyboard_id: 916953, idempotency_key: 'repair-reference-sources', selections })
    expect(result).toMatchObject({ status: 'applied', verification: { matches: true,
      source_matches: { storyboardMaterialList: true, 'modelConfig.materialList': true } } })
    expect((JSON.parse(String(provider.storyboard.modelConfig)) as Record<string, unknown>).materialList)
      .toEqual(provider.storyboard.storyboardMaterialList)
    expect(await selectAssetsMethod(client, ledger,
      { storyboard_id: 916953, idempotency_key: 'repair-reference-sources', selections }))
      .toMatchObject({ status: 'already_applied', applied: false })
    expect(await prepareVideoMethod(client, ledger, { storyboard_id: 916953, project_dir: await project() }))
      .toMatchObject({ status: 'prepared' })
    expect(putCalls(provider)).toHaveLength(1)
    expect(putCalls(provider)[0]!.body!.isGenerate).toBe(0)
  })

  it('does not claim a verified selection when only the storyboard reference list survived the PUT', async () => {
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {},
      storyboard: { ...STORYBOARD, storyboardMaterialList: [] } }
    provider.onPut = () => { provider.storyboard.modelConfig = JSON.stringify(MODEL_CONFIG) }
    await expect(selectAssetsMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, idempotency_key: 'partial-reference-save', selections }))
      .rejects.toThrow(/POST_PUT_VERIFY_MISMATCH.*modelConfig\.materialList.*false/)
    expect(putCalls(provider)).toHaveLength(1)
    expect(putCalls(provider)[0]!.body!.isGenerate).toBe(0)
    expect((await ledger.find('partial-reference-save'))?.outcome).toBe('accepted')
  })

  it.each([
    { prompt: '@[陆沉舟](lead) @[音频1](lead) @[苏晚](guest)', preservedAudio: false },
    { prompt: '@[音频1](lead) @[陆沉舟](lead) @[苏晚](guest)', preservedAudio: false },
    { prompt: PROMPT, preservedAudio: true },
  ])('refuses an image/audio key collision before a selection write: %j', async ({ prompt, preservedAudio }) => {
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {},
      storyboard: { ...STORYBOARD, modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt }),
        storyboardMaterialList: preservedAudio
          ? [{ materialKey: 'lead', materialType: 'audio', materialUrl: 'https://media.example/lead.wav', sortOrder: 1 }]
          : [] } }
    await expect(selectAssetsMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, idempotency_key: 'mixed-key-selection', selections })).rejects.toThrow()
    expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('saves a repeated image reference as one bound asset for its key', async () => {
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {},
      storyboard: { ...STORYBOARD, storyboardMaterialList: [],
        modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt: `${PROMPT}；再次看向@[陆沉舟](lead)` }) } }
    expect(await selectAssetsMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, idempotency_key: 'repeated-image-selection', selections }))
      .toMatchObject({ status: 'applied', paid_requests: 0, verification: { matches: true } })
    expect(putCalls(provider)).toHaveLength(1)
    expect(putCalls(provider)[0]!.body!.isGenerate).toBe(0)
    expect((putCalls(provider)[0]!.body!.storyboardMaterialList as Record<string, unknown>[])
      .map(material => material.materialKey)).toEqual(['lead', 'guest'])
  })

  it('accepts reordered selection readback and makes a repeated call without a second PUT', async () => {
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {},
      storyboard: { ...STORYBOARD, storyboardMaterialList: [] } }
    provider.onPut = (payload) => {
      provider.storyboard.storyboardMaterialList = [...payload.storyboardMaterialList as Record<string, unknown>[]].reverse()
    }
    const client = clientFor(provider)
    const first = await selectAssetsMethod(client, ledger,
      { storyboard_id: 916953, idempotency_key: 'keyed-selection', selections })
    expect(first).toMatchObject({ status: 'applied', verification: { matches: true }, paid_requests: 0 })
    const second = await selectAssetsMethod(client, ledger,
      { storyboard_id: 916953, idempotency_key: 'keyed-selection', selections })
    expect(second).toMatchObject({ status: 'already_applied', applied: false })
    expect(putCalls(provider)).toHaveLength(1)
    expect(putCalls(provider)[0]!.body!.isGenerate).toBe(0)
  })

  it('prepares interleaved audio and reordered images with restored numeric parent IDs without a PUT', async () => {
    const audio = { materialType: 'audio', materialKey: 'voice-lead', materialUrl: 'https://media.example/lead.wav',
      fileName: '陆沉舟声线', sortOrder: 1, audioDuration: 2 }
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {},
      storyboard: { ...STORYBOARD, storyboardMaterialList: [MATERIALS[1]!, audio,
        { ...MATERIALS[0]!, materialAssetId: null }],
      modelConfig: JSON.stringify({ ...MODEL_CONFIG,
        prompt: '@[陆沉舟](lead) @[陆沉舟声线](voice-lead) @[苏晚](guest)' }) } }
    const directory = await project()
    const result = await prepareVideoMethod(clientFor(provider), ledger, {
      storyboard_id: 916953, project_dir: directory })
    expect(result).toMatchObject({ status: 'prepared' })
    const preview = JSON.parse(await readFile(String(result.preview_path), 'utf8')) as NativeVideoPreview
    expect((preview.payload.storyboardMaterialList as Record<string, unknown>[]).map(material => material.materialKey))
      .toEqual(['lead', 'voice-lead', 'guest'])
    expect(preview.assetSummary.orderedAssets.map(asset => asset.materialAssetId)).toEqual([81285, 83670])
    expect(provider.calls.some(call => call.path.includes('asset-'))).toBe(false)
    expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
    expect(await ledger.records()).toEqual([])
    expect(putCalls(provider)).toEqual([])
  })
})

/** One current preview and the equivalent images-then-audio frozen request. */
async function normalizedLegacyFixture(options: { multiline?: boolean; grouped?: boolean; trimmed?: boolean } = {}) {
  const audio = { materialType: 'audio', materialKey: 'voice-lead', materialUrl: 'https://media.example/lead.wav',
    fileName: 'lead voice', sortOrder: 1, audioDuration: 2 }
  const provider: FakeProvider = { calls: [], tasks: [], subtasks: {},
    storyboard: { ...STORYBOARD, storyboardMaterialList: [...MATERIALS, audio],
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt: options.trimmed
        ? '  @[陆沉舟](lead)\r\n@[声线](voice-lead)\r\n@[苏晚](guest)\r\n\r\n【镜头1】\r\n先放下水桶，再说话。  '
        : options.multiline
          ? '@[陆沉舟](lead)\n@[声线](voice-lead)\n@[苏晚](guest)\n\n【镜头1】\n先放下水桶，再说话。'
          : '@[陆沉舟](lead) @[声线](voice-lead) @[苏晚](guest)' }) } }
  const directory = await project()
  const client = clientFor(provider)
  const prepared = await prepareVideoMethod(client, ledger, { storyboard_id: 916953, project_dir: directory })
  const previewPath = String(prepared.preview_path)
  const preview = JSON.parse(await readFile(previewPath, 'utf8')) as NativeVideoPreview
  const rows = preview.payload.storyboardMaterialList as Record<string, unknown>[]
  const grouped = options.grouped === false ? rows
    : [...rows.filter(row => row.materialType === 'image'), ...rows.filter(row => row.materialType === 'audio')]
  const config = JSON.parse(String(preview.payload.modelConfig)) as Record<string, unknown>
  const oldPayload = { ...preview.payload, storyboardMaterialList: grouped,
    modelConfig: JSON.stringify({ ...config, materialList: grouped,
      ...(options.trimmed ? { prompt: String(config.prompt).trim() }
        : options.multiline ? { prompt: String(config.prompt).replace(/\s+/g, ' ').trim() } : {}) }) }
  const originalKey = stableSha256(submissionSemantics(oldPayload))
  expect(originalKey).not.toBe(preview.idempotencyKey)
  const originalPreviewPath = join(directory, 'video_tasks', `storyboard-916953-${originalKey.slice(0, 12)}.storyboard-native.prepared.json`)
  await writeFile(originalPreviewPath, JSON.stringify({ ...preview, payload: oldPayload, idempotencyKey: originalKey }))
  provider.onPut = (payload) => {
    provider.tasks.push({ id: 335344, scriptId: 2708, storyboardId: 916953, taskType: 1, taskStatus: 'submit' })
    provider.subtasks['335344'] = [childOf(payload, { id: 972950, aigcVideoTaskId: 335344,
      imageMaterials: (payload.storyboardMaterialList as Record<string, unknown>[]).filter(row => row.materialType === 'image'),
      audioMaterials: [{ audioUrl: audio.materialUrl }] })]
  }
  provider.calls.length = 0
  return { provider, client, directory, preview, previewPath, originalKey, originalPreviewPath, oldPayload, audio }
}

it.each([false, true])('does not charge a formatted prompt again after a compacted legacy intent, grouped=%s', async (grouped) => {
  const { provider, client, preview, previewPath, originalKey, oldPayload, originalPreviewPath } =
    await normalizedLegacyFixture({ multiline: true, grouped })
  await ledger.begin({ idempotencyKey: originalKey, method: 'storyboard_native_submit', scriptId: 2708,
    requestSha256: bodyHash(oldPayload), quotedAmount: '1.00', quoteUnit: 'CNY' })
  await rm(originalPreviewPath)
  expect((JSON.parse(String(preview.payload.modelConfig)) as Record<string, unknown>).prompt).toContain('\n\n【镜头1】\n')
  const result = await submitVideoMethod(client, ledger, { preview_path: previewPath, idempotency_key: preview.idempotencyKey })
  expect(result).toMatchObject({ status: 'reconcile_conflict', put_sent: false, original_idempotency_key: originalKey })
  await expect(submitVideoBatchMethod(client, ledger, { items: [{ preview_path: previewPath,
    idempotency_key: preview.idempotencyKey }] })).rejects.toThrow(originalKey)
  expect(putCalls(provider)).toHaveLength(0)
  expect(await ledger.records()).toHaveLength(1)
})

it('blocks a channel-aware submission when the same pre-channel payload already reserved a charge', async () => {
  const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [], subtasks: {} }
  const client = clientFor(provider)
  const directory = await project()
  const preparation = { storyboard_id: 916953, project_dir: directory }
  const original = await prepareVideoMethod(client, ledger, preparation)
  const originalPreviewPath = String(original.preview_path)
  const originalPreview = JSON.parse(await readFile(originalPreviewPath, 'utf8')) as NativeVideoPreview
  await ledger.begin({ idempotencyKey: originalPreview.idempotencyKey, method: 'storyboard_native_submit', scriptId: 2708,
    requestSha256: bodyHash(originalPreview.payload), beforeTaskIds: [], videoPreviewPath: originalPreviewPath,
    quotedAmount: '1.00', quoteUnit: 'CNY' })
  const recorded = await ledger.records()

  const channel = { extAssetId: 'asset-lead-channel', extGroupId: 'group-lead-channel' }
  provider.subjectPage = () => ({ total: SUBJECT_ROWS.length,
    rows: SUBJECT_ROWS.map(row => row.assetId === 81285 ? { ...row, ...channel } : row) })
  const fresh = await prepareVideoMethod(client, ledger, preparation)
  const previewPath = String(fresh.preview_path)
  const preview = JSON.parse(await readFile(previewPath, 'utf8')) as NativeVideoPreview
  expect(preview.idempotencyKey).not.toBe(originalPreview.idempotencyKey)
  expect(preview.payload.storyboardMaterialList).toMatchObject([
    { materialKey: 'lead', ...channel }, { materialKey: 'guest' },
  ])

  const item = { preview_path: previewPath, idempotency_key: preview.idempotencyKey }
  expect(await submitVideoMethod(client, ledger, item)).toMatchObject({
    status: 'reconcile_conflict', outcome: 'unknown', put_sent: false, task_id: null,
    original_idempotency_key: originalPreview.idempotencyKey,
  })
  await expect(submitVideoBatchMethod(client, ledger, { items: [item] })).rejects.toThrow(originalPreview.idempotencyKey)
  expect(putCalls(provider)).toEqual([])
  expect(await ledger.records()).toEqual(recorded)
})

it.each((['intent', 'unknown', 'accepted'] as const).flatMap(outcome =>
  [false, true].map(grouped => ({ outcome, grouped }))))
('blocks both submit paths for a trimmed legacy $outcome, grouped=$grouped, with a missing original preview', async ({ outcome, grouped }) => {
  const fixture = await normalizedLegacyFixture({ trimmed: true, grouped })
  const { provider, client, preview, previewPath, originalKey, oldPayload, originalPreviewPath } = fixture
  await ledger.begin({ idempotencyKey: originalKey, method: 'storyboard_native_submit', scriptId: 2708,
    requestSha256: bodyHash(oldPayload), quotedAmount: '1.00', quoteUnit: 'CNY' })
  if (outcome !== 'intent') await ledger.settle(originalKey, { httpStatus: null, applicationCode: null,
    responseSha256: null, outcome })
  await rm(originalPreviewPath)
  const recorded = await ledger.records()
  const result = await submitVideoMethod(client, ledger, { preview_path: previewPath,
    idempotency_key: preview.idempotencyKey })
  expect(result).toMatchObject({
    status: 'reconcile_conflict', put_sent: false, task_id: null, original_idempotency_key: originalKey,
    outcome: outcome === 'intent' ? 'unknown' : outcome,
  })
  expect(result.next).toContain('outcome 属于旧 key')
  await expect(submitVideoBatchMethod(client, ledger, { items: [{ preview_path: previewPath,
    idempotency_key: preview.idempotencyKey }] })).rejects.toThrow(originalKey)
  expect(putCalls(provider)).toEqual([])
  expect(await ledger.records()).toEqual(recorded)
})

it('quarantines multiple known old-format keys without claiming a new exact-format task', async () => {
  const fixture = await normalizedLegacyFixture({ trimmed: true, grouped: false })
  const { provider, client, preview, previewPath, originalKey, oldPayload, audio } = fixture
  const grouped = [...MATERIALS, audio]
  const config = JSON.parse(String(preview.payload.modelConfig)) as Record<string, unknown>
  const groupedPayload = { ...preview.payload, storyboardMaterialList: grouped,
    modelConfig: JSON.stringify({ ...config, materialList: grouped,
      prompt: String(config.prompt).replace(/\s+/g, ' ').trim() }) }
  const groupedKey = stableSha256(submissionSemantics(groupedPayload))
  expect(new Set([preview.idempotencyKey, originalKey, groupedKey]).size).toBe(3)
  for (const [key, payload, outcome] of [[originalKey, oldPayload, 'accepted'],
    [groupedKey, groupedPayload, 'unknown']] as const) {
    await ledger.begin({ idempotencyKey: key, method: 'storyboard_native_submit', scriptId: 2708,
      requestSha256: bodyHash(payload), quotedAmount: '1.00', quoteUnit: 'CNY' })
    await ledger.settle(key, { httpStatus: null, applicationCode: null, responseSha256: null, outcome })
  }
  const recorded = await ledger.records()
  const result = await submitVideoMethod(client, ledger, { preview_path: previewPath,
    idempotency_key: preview.idempotencyKey })
  expect(result).toMatchObject({ status: 'reconcile_conflict', put_sent: false, task_id: null })
  expect(result.next).toContain('本次精确格式请求未发送')
  expect([originalKey, groupedKey]).toContain(result.original_idempotency_key)
  expect(result.outcome).toBe(result.original_idempotency_key === originalKey ? 'accepted' : 'unknown')
  await expect(submitVideoBatchMethod(client, ledger, { items: [{ preview_path: previewPath,
    idempotency_key: preview.idempotencyKey }] })).rejects.toThrow('recorded original key')
  expect(putCalls(provider)).toEqual([])
  expect(await ledger.records()).toEqual(recorded)
})

it('reconciles a previously trimmed multiline prompt without submitting its preserved-whitespace version again', async () => {
  const prompt = `  ${PROMPT}\r\n【镜头1】\r\n陆沉舟说：“明天徐耀会来。”  `
  const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
    modelConfig: JSON.stringify({ ...MODEL_CONFIG, prompt }) } }
  const client = clientFor(provider)
  const preview = await prepareVideoMethod(client, ledger, { storyboard_id: 916953, project_dir: await project() })
  const payload = preview.payload as Record<string, unknown>
  const config = JSON.parse(String(payload.modelConfig)) as Record<string, unknown>
  const originalPayload = { ...payload, modelConfig: JSON.stringify({ ...config, prompt: prompt.trim() }) }
  const originalKey = stableSha256(submissionSemantics(originalPayload))
  expect(originalKey).not.toBe(preview.idempotencyKey)
  await ledger.begin({ idempotencyKey: originalKey, method: 'storyboard_native_submit', scriptId: 2708,
    requestSha256: bodyHash(originalPayload), quotedAmount: '1.00', quoteUnit: 'CNY' })
  expect(await submitVideoMethod(client, ledger, { preview_path: String(preview.preview_path),
    idempotency_key: String(preview.idempotencyKey) })).toMatchObject({
    status: 'reconcile_conflict', put_sent: false, original_idempotency_key: originalKey,
  })
  expect(putCalls(provider)).toEqual([])
  expect(await ledger.records()).toHaveLength(1)

})

it.each([false, true])('retains old-key reconciliation when a normalized preview reads reordered child=%s', async (reordered) => {
  const fixture = await normalizedLegacyFixture()
  const { provider, client, preview, previewPath, originalKey, oldPayload, audio } = fixture
  await ledger.begin({ idempotencyKey: originalKey, method: 'storyboard_native_submit', scriptId: 2708,
    requestSha256: bodyHash(oldPayload), quotedAmount: '1.00', quoteUnit: 'CNY' })
  await ledger.settle(originalKey, { httpStatus: null, applicationCode: null, responseSha256: null, outcome: 'unknown' })
  provider.tasks = [{ id: 335343, scriptId: 2708, storyboardId: 916953, taskType: 1, taskStatus: 'submit' }]
  provider.subtasks['335343'] = [childOf(oldPayload, { imageMaterials: reordered ? [...MATERIALS].reverse() : MATERIALS,
    audioMaterials: [{ audioUrl: audio.materialUrl }] })]
  const result = await submitVideoMethod(client, ledger, { preview_path: previewPath, idempotency_key: preview.idempotencyKey })
  expect(putCalls(provider)).toHaveLength(0)
  expect(result.status).toBe(reordered ? 'reconcile_conflict' : 'already_submitted')
  expect(await ledger.records()).toHaveLength(1)
})

it.each(['intent', 'unknown', 'accepted', 'missing-preview', 'changed-audit', 'unverified-body'] as const)
('preserves a recorded grouped intent without a remote task: %s', async (kind) => {
  const fixture = await normalizedLegacyFixture()
  const { provider, client, preview, previewPath, originalKey, oldPayload, originalPreviewPath } = fixture
  await ledger.begin({ idempotencyKey: originalKey, method: 'storyboard_native_submit', scriptId: 2708,
    requestSha256: kind === 'unverified-body' ? 'sha256:unverified' : bodyHash(oldPayload), quotedAmount: '1.00', quoteUnit: 'CNY' })
  if (kind !== 'intent') await ledger.settle(originalKey, { httpStatus: null, applicationCode: null,
    responseSha256: null, outcome: kind === 'accepted' ? 'accepted' : 'unknown' })
  if (kind === 'missing-preview') await rm(originalPreviewPath)
  if (kind === 'changed-audit') {
    provider.storyboard.updateTime = '2026-10-14 23:00:00'
    const updated = await prepareVideoMethod(client, ledger, { storyboard_id: 916953, project_dir: fixture.directory })
    expect(updated.idempotencyKey).toBe(preview.idempotencyKey)
  }
  const result = await submitVideoMethod(client, ledger, { preview_path: previewPath, idempotency_key: preview.idempotencyKey })
  expect(result).toMatchObject({ status: 'reconcile_conflict', put_sent: false, original_idempotency_key: originalKey })
  expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
  expect(putCalls(provider)).toHaveLength(0)
  expect(await ledger.records()).toHaveLength(1)
  await expect(submitVideoBatchMethod(client, ledger, { items: [{ preview_path: previewPath,
    idempotency_key: preview.idempotencyKey }] })).rejects.toThrow(originalKey)
  expect(putCalls(provider)).toHaveLength(0)
  expect(await ledger.records()).toHaveLength(1)
})

it.each(['project', 'method', 'key', 'body'] as const)
('does not associate an unrelated grouped ledger record: %s', async (kind) => {
  const fixture = await normalizedLegacyFixture()
  const payload = kind === 'body' ? { ...fixture.oldPayload, storyboardName: 'Different intent' } : fixture.oldPayload
  const key = kind === 'key' ? 'unrelated-key' : stableSha256(submissionSemantics(payload))
  await ledger.begin({ idempotencyKey: key, method: kind === 'method' ? 'storyboard_select_assets' : 'storyboard_native_submit',
    scriptId: kind === 'project' ? 999 : 2708, requestSha256: bodyHash(payload), quotedAmount: '1.00', quoteUnit: 'CNY' })
  const result = await submitVideoBatchMethod(fixture.client, ledger, { items: [{ preview_path: fixture.previewPath,
    idempotency_key: fixture.preview.idempotencyKey }] })
  expect(result).toMatchObject({ submitted: 1 })
  expect(putCalls(fixture.provider)).toHaveLength(1)
  expect(await ledger.records()).toHaveLength(2)
})


describe('bare singleton list responses through the client', () => {
  const onePrompt = '雨夜街头 @[陆沉舟](lead)'
  const config = { ...MODEL_CONFIG, prompt: onePrompt, materialList: [] }
  const board = { ...STORYBOARD, modelConfig: JSON.stringify(config), storyboardMaterialList: [] }
  const selections = [{ material_key: 'lead', asset_id: 81285 }]

  it.each([{ tasks: [] }, { tasks: [{ id: 9, scriptId: 2708, storyboardId: 999999 }] },
    { tasks: [{ id: 9, scriptId: 2708, storyboardId: 999999 }, { id: 10, scriptId: 2708, storyboardId: 999999 }] }])
  ('selects a subject with a bare singleton subject page and task list $tasks', async ({ tasks }) => {
    const provider: FakeProvider = { calls: [], storyboard: board, tasks, subtasks: {},
      rawSubjectPage: page => page === 1 ? [SUBJECT_ROWS[0]] : [], rawTaskPage: page => page === 1 ? tasks : [] }
    expect(await selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953, selections,
      idempotency_key: 'single-list' })).toMatchObject({ status: 'applied', paid_requests: 0 })
    expect(putCalls(provider)).toHaveLength(1)
    expect(putCalls(provider)[0]!.body).toMatchObject({ isGenerate: 0 })
  })

  it('prepares one selected subject from a bare singleton subject page', async () => {
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, rawSubjectPage: page => page === 1 ? [SUBJECT_ROWS[0]] : [],
      storyboard: { ...board, modelConfig: JSON.stringify({ ...config, materialList: [MATERIALS[0]] }),
        storyboardMaterialList: [MATERIALS[0]] } }
    expect(await prepareVideoMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, project_dir: await project() })).toMatchObject({ status: 'prepared' })
    expect(putCalls(provider)).toEqual([])
  })



  it('selects then prepares through a real loopback HTTP server with singleton lists', async () => {
    const provider: FakeProvider = { calls: [], storyboard: board, tasks: [], subtasks: {},
      rawSubjectPage: page => page === 1 ? [SUBJECT_ROWS[0]] : [],
      rawTaskPage: page => page === 1 ? [{ id: 9, scriptId: 2708, storyboardId: 999999 }] : [], rawCatalogue: CATALOGUE }
    const local = await localClientFor(provider)
    try {
      expect(await selectAssetsMethod(local.client, ledger, { storyboard_id: 916953, selections,
        idempotency_key: 'loopback-single' })).toMatchObject({ status: 'applied', paid_requests: 0 })
      expect(await prepareVideoMethod(local.client, ledger,
        { storyboard_id: 916953, project_dir: await project() })).toMatchObject({ status: 'prepared' })
      expect(putCalls(provider)).toHaveLength(1)
      expect(putCalls(provider)[0]!.body).toMatchObject({ isGenerate: 0 })
    } finally { await local.close() }
    await expect(fetch(local.baseUrl)).rejects.toThrow()
  })


  it('does not mistake a singleton catalogue page object for a model row', async () => {
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {},
      rawSubjectPage: page => page === 1 ? [SUBJECT_ROWS[0]] : [], rawCatalogue: [{ rows: CATALOGUE }],
      storyboard: { ...board, modelConfig: JSON.stringify({ ...config, materialList: [MATERIALS[0]] }),
        storyboardMaterialList: [MATERIALS[0]] } }
    await expect(prepareVideoMethod(clientFor(provider), ledger,
      { storyboard_id: 916953, project_dir: await project() })).rejects.toThrow()
    expect(putCalls(provider)).toEqual([])
  })

  it('continues full bare pages and reads their singleton final page', async () => {
    const extras = Array.from({ length: 99 }, (_, i) => ({ id: i + 2, assetId: i + 90000 }))
    const firstTaskPage = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, scriptId: 2708, storyboardId: 999999 }))
    const provider: FakeProvider = { calls: [], storyboard: board, tasks: [], subtasks: {},
      rawSubjectPage: page => page === 1 ? [SUBJECT_ROWS[0], ...extras] : page === 2 ? [{ id: 500, assetId: 500 }] : [],
      rawTaskPage: page => page === 1 ? firstTaskPage : page === 2 ? [{ id: 101, scriptId: 2708, storyboardId: 999999 }] : [] }
    expect(await selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953, selections,
      idempotency_key: 'paged-single' })).toMatchObject({ status: 'applied', paid_requests: 0 })
    expect(provider.calls.filter(call => call.path.includes('pageNum=2'))).toHaveLength(3)
  })

  it('reads singleton task and subject pages until the empty page', async () => {
    const provider: FakeProvider = { calls: [], storyboard: board, tasks: [], subtasks: {},
      rawSubjectPage: page => page === 1 ? [SUBJECT_ROWS[0]] : page === 2 ? [{ id: 99, assetId: 999 }] : [],
      rawTaskPage: page => page <= 2 ? [{ id: page, scriptId: 2708, storyboardId: 999999 }] : [] }
    expect(await selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953, selections,
      idempotency_key: 'short-pages' })).toMatchObject({ status: 'applied', paid_requests: 0 })
    expect(provider.calls.filter(call => call.path.includes('/aigc/material/list') && call.path.includes('pageNum=3'))).toHaveLength(1)
    expect(provider.calls.filter(call => call.path.includes('/admin/aigc/video/task/list') && call.path.includes('pageNum=3')).length).toBeGreaterThan(0)
  })

  it('allows different material IDs for the same parent across pages', async () => {
    const old = { ...SUBJECT_ROWS[0], id: 99, isUsed: 0 }
    const provider: FakeProvider = { calls: [], storyboard: board, tasks: [], subtasks: {},
      rawSubjectPage: page => page === 1 ? [SUBJECT_ROWS[0]] : page === 2 ? [old] : [] }
    expect(await selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953, selections,
      idempotency_key: 'same-parent' })).toMatchObject({ status: 'applied', paid_requests: 0 })
  })

  it('refuses a repeated material when total first appears on a later page', async () => {
    const provider: FakeProvider = { calls: [], storyboard: board, tasks: [], subtasks: {},
      subjectPage: page => page === 1 ? { rows: [SUBJECT_ROWS[0]] } : { total: 2, rows: [SUBJECT_ROWS[0]] } }
    await expect(selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953, selections,
      idempotency_key: 'duplicate-later-total' })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(putCalls(provider)).toEqual([])
  })

  it.each(['subject', 'task'])('refuses missing stable IDs in the %s inventory', async (kind) => {
    const provider: FakeProvider = { calls: [], storyboard: board, tasks: [], subtasks: {},
      rawSubjectPage: page => page === 1 ? kind === 'subject' ? [{ ...SUBJECT_ROWS[0], id: null },
        { ...SUBJECT_ROWS[0], id: null, assetId: 111 }] : [SUBJECT_ROWS[0]] : [],
      rawTaskPage: page => page === 1 && kind === 'task' ? [{ id: null }, { id: null }] : [] }
    await expect(selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953, selections,
      idempotency_key: `missing-${kind}` })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(putCalls(provider)).toEqual([])
  })

  it.each(['subject', 'task'])('rejects contradictory hasMore on %s inventory pages', async (kind) => {
    const subject = SUBJECT_ROWS[0], task = { id: 9, scriptId: 2708, storyboardId: 999999 }
    for (const contradict of [{ total: 'invalid', rows: [] }, { total: 1, hasMore: true, rows: [kind === 'subject' ? subject : task] },
      { hasMore: true, rows: [] }, { total: 2, hasMore: false, rows: [kind === 'subject' ? subject : task] }]) {
      const provider: FakeProvider = { calls: [], storyboard: board, tasks: [], subtasks: {},
        subjectPage: () => kind === 'subject' ? contradict : { total: 1, rows: [subject] },
        taskPage: () => kind === 'task' ? contradict : { total: 0, rows: [] } }
      await expect(selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953, selections,
        idempotency_key: `has-more-${kind}` })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
      expect(putCalls(provider)).toEqual([])
    }
  })

  it('checks later short pages before accepting the subject inventory', async () => {
    const conflicting = { ...SUBJECT_ROWS[0], id: 99, hsAssetId: 'another', assetUrl: 'https://example.test/other.jpg' }
    const provider: FakeProvider = { calls: [], storyboard: board, tasks: [], subtasks: {},
      rawSubjectPage: page => page === 1 ? [SUBJECT_ROWS[0]] : page === 2 ? [conflicting] : [] }
    await expect(selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953, selections,
      idempotency_key: 'short-conflict' })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(provider.calls.some(call => call.path.includes('pageNum=2'))).toBe(true)
    expect(putCalls(provider)).toEqual([])
  })

  it.each(['subject', 'task'])('refuses repeated $0 pages when the provider does not honor pagination', async (kind) => {
    const task = { id: 9, scriptId: 2708, storyboardId: 999999 }
    const provider: FakeProvider = { calls: [], storyboard: board, tasks: [], subtasks: {},
      rawSubjectPage: page => kind === 'subject' || page === 1 ? [SUBJECT_ROWS[0]] : [],
      rawTaskPage: page => kind === 'task' || page === 1 ? [task] : [] }
    await expect(selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953, selections,
      idempotency_key: `repeat-${kind}` })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(putCalls(provider)).toEqual([])
  })

  it.each(['subject', 'task'])('refuses an unterminated $0 inventory at the page limit', async (kind) => {
    const provider: FakeProvider = { calls: [], storyboard: board, tasks: [], subtasks: {},
      rawSubjectPage: page => kind === 'subject' ? [{ ...SUBJECT_ROWS[0], id: page }] : page === 1 ? [SUBJECT_ROWS[0]] : [],
      rawTaskPage: page => kind === 'task' ? [{ id: page, scriptId: 2708, storyboardId: 999999 }] : [] }
    await expect(selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953, selections,
      idempotency_key: `unterminated-${kind}` })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(putCalls(provider)).toEqual([])
  })

  it('retains a nonnumeric business code on a singleton subject row', async () => {
    const provider: FakeProvider = { calls: [], storyboard: board, tasks: [], subtasks: {},
      rawSubjectPage: page => page === 1 ? [{ ...SUBJECT_ROWS[0], code: 'subject-code' }] : [] }
    expect(await selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953, selections,
      idempotency_key: 'business-code' })).toMatchObject({ status: 'applied', paid_requests: 0 })
  })

  it('accepts an unwrapped singleton page object rather than treating it as a row', async () => {
    const provider: FakeProvider = { calls: [], storyboard: board, tasks: [], subtasks: {},
      rawSubjectPage: () => [{ total: 1, rows: [SUBJECT_ROWS[0]] }] }
    expect(await selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953, selections,
      idempotency_key: 'page-object' })).toMatchObject({ status: 'applied', paid_requests: 0 })
  })

  it('refuses an empty subject page without sending a PUT', async () => {
    const provider: FakeProvider = { calls: [], storyboard: board, tasks: [], subtasks: {}, rawSubjectPage: () => [] }
    await expect(selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953, selections,
      idempotency_key: 'missing-list' })).rejects.toThrow()
    expect(putCalls(provider)).toEqual([])
  })

  it('does not turn an error envelope code into a row', async () => {
    const provider: FakeProvider = { calls: [], storyboard: board, tasks: [], subtasks: {},
      rawSubjectPage: () => [{ ...SUBJECT_ROWS[0], code: 500 }] }
    await expect(selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953, selections,
      idempotency_key: 'error-list' })).rejects.toThrow()
    expect(putCalls(provider)).toEqual([])
  })
})

describe('unused subject history in actual preparation and selection', () => {
  it.each([null, 81285, '81285'])('prepares numeric parent %s from current subject with unused history', async (parentId) => {
    for (const flag of [0, ' 0 ']) {
      for (const oldFirst of [true, false]) {
        const old = { ...SUBJECT_ROWS[0], id: 99, isUsed: flag, hsAssetId: 'asset-old', assetUrl: 'https://example.test/old.jpg' }
        const rows = oldFirst ? [old, ...SUBJECT_ROWS] : [...SUBJECT_ROWS, old]
        const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
          storyboardMaterialList: [{ ...MATERIALS[0], materialAssetId: parentId }, MATERIALS[1]] },
        subjectPage: () => ({ total: rows.length, rows: typeof parentId === 'string'
          ? rows.map(row => ({ ...row, id: String(row.id) })) : rows }) }
        const result = await prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: await project(2708, `project-${String(flag)}-${String(oldFirst)}`) })
        expect(result).toMatchObject({ status: 'prepared', assetSummary: { orderedAssets: [{ assetId: 'asset-lead', materialAssetId: 81285, imageUrl: URL_LEAD }, { assetId: 'asset-guest', materialAssetId: 83670 }] } })
        expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
        expect(await ledger.records()).toEqual([])
      }
    }
  })
  it.each([
    { isUsed: 1, hsAssetStatus: 'Pending' }, { isUsed: 1, hsAssetStatus: 'Active' },
    { isUsed: null, hsAssetStatus: 'Active' }, { isUsed: false, hsAssetStatus: 'Active' },
    { isUsed: 'unknown', hsAssetStatus: 'Active' }, { isUsed: 1, hsAssetStatus: null },
  ])('refuses unresolved history in free preparation %j', async (fields) => {
    const other = { ...SUBJECT_ROWS[0], id: 99, ...fields, hsAssetId: 'asset-old', assetUrl: 'https://example.test/old.jpg' }
    const rows = [other, ...SUBJECT_ROWS]
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      storyboardMaterialList: [{ ...MATERIALS[0], materialAssetId: null }, MATERIALS[1]] },
    subjectPage: () => ({ total: rows.length, rows }) }
    await expect(prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: await project() })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
    expect(await ledger.records()).toEqual([])
  })
  it('selects already applied current material without any PUT when an unused old row is returned', async () => {
    const old = { ...SUBJECT_ROWS[0], id: 99, isUsed: 0, hsAssetId: 'asset-old', assetUrl: 'https://example.test/old.jpg' }
    const rows = [old, ...SUBJECT_ROWS]
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      modelConfig: JSON.stringify({ ...MODEL_CONFIG, materialList: MATERIALS }) },
    subjectPage: () => ({ total: rows.length, rows }) }
    const result = await selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953, idempotency_key: 'qa-existing',
      selections: [{ material_key: 'lead', asset_id: 81285 }, { material_key: 'guest', asset_id: 83670 }] })
    expect(result).toMatchObject({ status: 'already_applied' })
    expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
    expect(await ledger.records()).toEqual([])
  })
})

describe('history preserves identity checks', () => {
  it.each([
    { label: 'foreign project', row: { ...SUBJECT_ROWS[0], scriptId: 999 }, asset: ASSETS['81285'] },
    { label: 'mismatched official URL', row: { ...SUBJECT_ROWS[0], assetUrl: URL_GUEST }, asset: ASSETS['81285'] },
    { label: 'deleted parent', row: SUBJECT_ROWS[0], asset: { ...ASSETS['81285'], delFlag: 1 } },
    { label: 'mismatched parent URL', row: SUBJECT_ROWS[0], asset: { ...ASSETS['81285'], assetUrl: URL_GUEST } },
    { label: 'conflicting identity', row: { ...SUBJECT_ROWS[0], hsAssetId: 'other' }, asset: ASSETS['81285'] },
  ])('blocks $label with unused history before any paid request', async ({ row, asset }) => {
    const old = { ...SUBJECT_ROWS[0], id: 99, isUsed: 0, hsAssetId: 'asset-old', assetUrl: 'https://example.test/old.jpg' }
    const rows = [old, row, SUBJECT_ROWS[1]]
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: { ...STORYBOARD,
      storyboardMaterialList: [{ ...MATERIALS[0], materialAssetId: null }, MATERIALS[1]] },
    assets: { ...ASSETS, '81285': asset }, subjectPage: () => ({ total: rows.length, rows }) }
    await expect(prepareVideoMethod(clientFor(provider), ledger, { storyboard_id: 916953, project_dir: await project() })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
    expect(await ledger.records()).toEqual([])
  })
  it.each([{ isUsed: 1, hsAssetStatus: 'Pending' }, { isUsed: null, hsAssetStatus: 'Active' }])
  ('selection rejects potentially current or unknown history %j before PUT', async (fields) => {
    const other = { ...SUBJECT_ROWS[0], id: 99, ...fields, hsAssetId: 'asset-old', assetUrl: 'https://example.test/old.jpg' }
    const rows = [other, ...SUBJECT_ROWS]
    const provider: FakeProvider = { calls: [], tasks: [], subtasks: {}, storyboard: STORYBOARD,
      subjectPage: () => ({ total: rows.length, rows }) }
    await expect(selectAssetsMethod(clientFor(provider), ledger, { storyboard_id: 916953, idempotency_key: 'qa-block',
      selections: [{ material_key: 'lead', asset_id: 81285 }, { material_key: 'guest', asset_id: 83670 }] })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(provider.calls.every(call => call.method === 'GET')).toBe(true)
    expect(await ledger.records()).toEqual([])
  })
})

it('rechecks a card link before charging for children without their own card ID', async () => {
  const task = { id: 77, scriptId: 2708, taskType: 1, taskStatus: 'running' }
  const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [task],
    subtasks: { 77: [{ id: 88, scriptId: 2708, aigcVideoTaskId: 77, taskStatus: 'running' }] } }
  const transport = transportFor(provider)
  const client = new JubianClient({ credential: async () => 'fixture', fetch: async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.pathname.endsWith('/byStoryboard/916953')) return Response.json({ code: 200,
      data: { total: 1, rows: [{ ...task, storyboardId: 916953 }] } })
    return transport(input, init)
  } })
  const prepared = await prepareVideoMethod(client, ledger, { storyboard_id: 916953, project_dir: await project() })
  expect(prepared.existing_video_sources).toMatchObject({ status: 'pending' })
  await expect(submitVideoMethod(client, ledger, { preview_path: String(prepared.preview_path),
    idempotency_key: String(prepared.idempotencyKey) })).rejects.toThrow('已有生成记录')
  expect(putCalls(provider)).toEqual([])
  expect(await ledger.records()).toEqual([])
})

it.each([{ scriptId: 2709 }, { aigcVideoTaskId: 335344 }])('rejects an identical result with conflicting ownership %j', async (mismatch) => {
  const task = { id: 335343, scriptId: 2708, taskType: 1, taskStatus: 'succeeded' }
  const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [task], subtasks: {} }
  const client = clientFor(provider)
  const prepared = await prepareVideoMethod(client, ledger, { storyboard_id: 916953, project_dir: await project() })
  const preview = JSON.parse(await readFile(String(prepared.preview_path), 'utf8')) as NativeVideoPreview
  provider.subtasks['335343'] = [childOf(preview.payload, { scriptId: 2708, taskStatus: 'succeeded',
    resultList: [{ tosVideoUrl: 'https://example.invalid/finished.mp4' }], ...mismatch })]
  const result = await submitVideoMethod(client, ledger, { preview_path: String(prepared.preview_path),
    idempotency_key: String(prepared.idempotencyKey) })
  expect(result).toMatchObject({ status: 'reconcile_conflict', task_id: null })
  expect(putCalls(provider)).toEqual([])
  expect(await ledger.records()).toEqual([])
})

it.each(['lead', 'missing', 'unassigned-sibling', 'other', 'wrong-parent', 'no-parent'] as const)('checks secondary same-episode children before reserving: %s', async (kind) => {
  const identity = { scriptId: 2708, episodeId: 441, episodeCount: 1 }
  const task = { ...identity, id: 335343, taskType: 1, taskStatus: 'submit',
    ...(kind === 'missing' ? {} : { storyboardId: 100000 }) }
  const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD, ...identity }, tasks: [task], subtasks: {} }
  const client = clientFor(provider)
  const prepared = await prepareVideoMethod(client, ledger, { storyboard_id: 916953, project_dir: await project() })
  const preview = JSON.parse(await readFile(String(prepared.preview_path), 'utf8')) as NativeVideoPreview
  provider.subtasks['335343'] = [childOf(preview.payload, { ...identity, id: 700000, storyboardId: 100000 }),
    childOf(preview.payload, { ...identity,
      storyboardId: kind === 'missing' || kind === 'unassigned-sibling' ? undefined : kind === 'other' ? 100001 : 916953,
      aigcVideoTaskId: kind === 'wrong-parent' ? 335344 : kind === 'no-parent' ? undefined : task.id })]
  const item = { preview_path: String(prepared.preview_path), idempotency_key: String(prepared.idempotencyKey) }
  const pending = submitVideoBatchMethod(client, ledger, { items: [item] })
  if (kind === 'other') {
    await pending
    expect(putCalls(provider)).toHaveLength(1)
  } else {
    await expect(pending).rejects.toThrow('jubian_video subtasks')
    expect(putCalls(provider)).toEqual([])
    expect(await ledger.records()).toEqual([])
  }
})

it.each(['submit_video', 'generate'] as const)('does not publish a disputed pending parent via %s', async (method) => {
  const task = { id: 324493, scriptId: 2708, taskType: 1, taskStatus: 'submit' }
  const provider: FakeProvider = { calls: [], storyboard: STORYBOARD, tasks: [task], subtasks: {} }
  const client = clientFor(provider)
  const prepared = await prepareVideoMethod(client, ledger, { storyboard_id: 916953, project_dir: await project() })
  const preview = JSON.parse(await readFile(String(prepared.preview_path), 'utf8')) as NativeVideoPreview
  provider.subtasks['324493'] = [childOf(preview.payload)]
  const result = await storyboardMethod(client, ledger, { method, preview_path: String(prepared.preview_path),
    idempotency_key: String(prepared.idempotencyKey) })
  expect(result).toMatchObject({ status: 'reconcile_conflict', task_id: null, outcome: 'unknown', put_sent: false })
  expect(putCalls(provider)).toEqual([])
  expect(await ledger.records()).toEqual([])
})

it.each(['exact-batch', 'exact-single', 'different-input', 'different-version', 'shared-material', 'different-episode',
  'foreign-child', 'different-card'] as const)(
  'MED-291 distinguishes an unlocated identical input from unrelated history: %s', async (kind) => {
    const identity = { scriptId: 2708, episodeId: 441, episodeCount: 1 }
    const previousEpisode = kind === 'different-episode' ? { episodeId: 442, episodeCount: 2 } : {}
    const task = { scriptId: 2708, id: 335343, taskType: 1, taskStatus: 'submit', ...previousEpisode }
    const provider: FakeProvider = { calls: [], storyboard: { ...STORYBOARD, ...identity }, tasks: [task], subtasks: {} }
    const client = clientFor(provider)
    const prepared = await prepareVideoMethod(client, ledger, { storyboard_id: 916953, project_dir: await project() })
    const preview = JSON.parse(await readFile(String(prepared.preview_path), 'utf8')) as NativeVideoPreview
    const child = childOf(preview.payload, { ...previousEpisode, scriptId: kind === 'foreign-child' ? 2709 : 2708,
      storyboardId: kind === 'different-card' ? 100001 : undefined, aigcVideoTaskId: task.id })
    if (kind === 'different-input' || kind === 'different-version' || kind === 'shared-material') {
      const config = JSON.parse(String(preview.payload.modelConfig)) as Record<string, unknown>
      if (kind === 'shared-material') {
        const materials = [MATERIALS[0], { ...MATERIALS[1], assetId: 'asset-other', materialAssetId: 83671,
          materialUrl: 'https://example.test/another-guest.jpg', fileName: 'another guest' }]
        child.imageMaterials = materials
        child.modelConfig = JSON.stringify({ ...config, materialList: materials })
      } else child.modelConfig = JSON.stringify({ ...config, ...(kind === 'different-input' ? { prompt: 'different scene' } : { duration: 10 }) })
    }
    provider.subtasks['335343'] = [child]
    const item = { preview_path: String(prepared.preview_path), idempotency_key: String(prepared.idempotencyKey) }
    const pending = kind === 'exact-single' ? submitVideoMethod(client, ledger, item)
      : submitVideoBatchMethod(client, ledger, { items: [item] })
    if (kind === 'exact-batch' || kind === 'exact-single') {
      await expect(pending).rejects.toThrow('jubian_video subtasks')
      expect(putCalls(provider)).toEqual([])
      expect(await ledger.records()).toEqual([])
    } else {
      await pending
      expect(putCalls(provider)).toHaveLength(1)
    }
  })
