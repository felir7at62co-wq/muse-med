/** Existing accepted native orders become local package facts without compile, apply, provider writes or media approval. */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { prepareVideoMethod, submitVideoMethod } from '../../../jubian/tool-jubian/src/native.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { sessionVideoShot } from './fixtures/session-video.ts'
import { actionShot, cleanup, tempDir } from './harness.ts'
import type { ExistingProductionPackage } from '../src/production-adoption.ts'
import { verifySelectedSourceReviews } from '../../tool-episode-render/src/approved-sources.ts'
import { episodePaths } from '../../tool-episode-render/src/paths.ts'

type Row = Record<string, unknown>
const disposers: Array<() => Promise<unknown>> = []
afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose()
  vi.restoreAllMocks()
})

async function fixture(options: { missingLedger?: boolean; unknownLast?: boolean } = {}) {
  const root = await tempDir(); disposers.push(() => cleanup(root))
  const ledgerRoot = join(root, 'ledger'), script = join(root, 'original-shots.txt')
  await mkdir(ledgerRoot)
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708 }))
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({ version: 1,
    projects: { '2708': { limit: '1000', unit: 'CNY', estimates: { storyboard_native_submit: '1' } } } }))
  const blocks = Array.from({ length: 5 }, (_, index) => actionShot(index + 1).replaceAll('苏晚', 'Hero'))
  await writeFile(script, blocks.join('\n\n'))
  const image = 'https://media.example/hero.png'
  const material = { assetId: 'asset-hero', materialAssetId: 81285, fileName: 'Hero', materialKey: 'hero',
    materialType: 'image', materialUrl: image, sortOrder: 1 }
  const model = { platformId: 'YU_DIAN', modelId: 'doubao-seedance-2-0-260128', standardId: 11, genType: 3,
    modelGenerationTypeId: 7, videoStandardId: 91, duration: 8, ratio: '9:16', resolution: '720p', genNum: 1,
    materialList: [], backupModelList: [] }
  const boards = blocks.map((source, index) => ({ id: 600 + index, scriptId: 2708, episodeId: 401, episodeCount: 11,
    isGenerate: 1, storyboardName: `Existing package ${index + 1}`, storyboardMaterialList: [material],
    modelConfig: JSON.stringify({ ...model, prompt: source + '\n@[Hero](hero)' }) }))
  const tasks: Row[] = [], children = new Map<number, Row[]>()
  const calls: { method: string; path: string }[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.hostname !== 'adoption.invalid') throw new Error('Unexpected provider host')
    const path = url.pathname, method = String(init?.method ?? 'GET')
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Row : undefined
    calls.push({ path, method })
    const answer = (data: unknown) => Response.json({ code: 200, data })
    if (path === '/aigc/storyboard' && method === 'PUT') {
      const id = 900 + tasks.length
      tasks.push({ id, scriptId: 2708, storyboardId: body?.id, episodeId: 401, episodeCount: 11,
        taskType: 1, taskStatus: 'succeeded' })
      children.set(id, [{ id: id + 1000, aigcVideoTaskId: id, storyboardId: body?.id, taskStatus: 'succeeded',
        imageMaterials: body?.storyboardMaterialList, modelConfig: body?.modelConfig }])
      if (options.unknownLast && tasks.length === 5) throw new Error('Connection lost after the original provider accepted the order')
      return answer(null)
    }
    if (/^\/aigc\/storyboard\/\d+$/u.test(path)) return answer(boards.find(board => board.id === Number(path.split('/').at(-1))))
    if (path.startsWith('/aigc/storyboard/byStoryboard/')) return answer([])
    if (path === '/aigc/asset/81285') return answer({ id: 81285, scriptId: 2708, assetUrl: image, name: 'Hero' })
    if (path === '/aigc/material/list') return answer({ total: 1, rows: [{ id: 1, assetId: 81285, scriptId: 2708,
      hsAssetId: 'asset-hero', assetUrl: image, assetName: 'Hero', hsAssetStatus: 'Active', isUsed: 1 }] })
    if (path === '/model/charge/getSelectList') return answer([{ ...model, id: 11, duration: 8,
      genTypes: [{ id: 7, type: 3 }], videoStandards: [{ id: 91, ratio: '9:16', resolution: '720p', genNum: 1 }] }])
    if (path === '/admin/aigc/video/task/list') return answer({ total: tasks.length, rows: tasks })
    if (path === '/admin/aigc/video/task/sub/list' && method === 'POST') {
      const rows = children.get(Number(body?.aigcVideoTaskId)) ?? []
      return answer({ total: rows.length, rows })
    }
    if (/^\/admin\/aigc\/video\/task\/\d+$/u.test(path)) return answer(tasks.find(task => task.id === Number(path.split('/').at(-1))))
    throw new Error(`Unexpected ${method} ${path}`)
  })
  const client = new JubianClient({ baseUrl: 'https://adoption.invalid', credential: async () => 'offline-token', fetch: globalThis.fetch })
  const ledger = new JubianLedger({ root: ledgerRoot })
  const packages: ExistingProductionPackage[] = []
  for (const [index, board] of boards.entries()) {
    const preview = await prepareVideoMethod(client, ledger, { project_dir: root, storyboard_id: board.id })
    const original = { preview_path: String(preview.preview_path), idempotency_key: String(preview.idempotencyKey) }
    const submitted = await submitVideoMethod(client, ledger, original)
    expect(submitted).toMatchObject(options.unknownLast && index === 4
      ? { status: 'reconcile_required', put_sent: true, put_outcome: 'unknown' }
      : { status: 'submitted', put_sent: true, put_outcome: 'accepted' })
    packages.push({ index: index + 1, shots: [index + 1], storyboard_id: board.id,
      task_id: options.unknownLast && index === 4 ? Number(tasks.at(-1)!.id) : Number(submitted.task_id), ...original })
  }
  const f = await sessionVideoShot(root, { reviewMode: 'advisory', sessionVideoSelection: true, productionPackaging: true,
    production: { baseUrl: 'https://adoption.invalid', workspaceSecrets: false,
      ledgerRoot: options.missingLedger ? join(root, 'missing-ledger') : ledgerRoot } }, false)
  disposers.push(f.dispose)
  await f.ctx.plugin(MemoryCredentials, { JUBIANAI_ADMIN_TOKEN: 'offline-token' })
  const agent = await f.create('existing-native-episode')
  const request = { method: 'adopt_existing', project_dir: root, script, episode: 11, packages }
  const adopt = (changes: Row = {}) => executeModelToolFixture(f.ctx, { agent, name: 'muse_production',
    arguments: { ...request, ...changes }, callId: ToolCallId(`adopt-${calls.length}`), signal: new AbortController().signal })
  const path = join(root, 'episode_packages', '11', 'package.json')
  calls.length = 0
  return { ...f, agent, root, path, script, boards, tasks, ledger, packages, calls, adopt }
}

it('adopts five real native receipts under Loader with zero compile or apply and preserves current cards and billing', async () => {
  const f = await fixture(), original = await f.ledger.records()
  f.boards[0]!.modelConfig = JSON.stringify({ prompt: 'A later mutable card revision must remain untouched' })
  const cards = JSON.stringify(f.boards)
  const adopted = await f.adopt()
  expect(adopted, JSON.stringify(adopted.content)).toMatchObject({ isError: false, value: { paid_requests: 0, media_acceptance: false,
    source_manifest: { status: 'published', path: f.path } } })
  const bytes = await readFile(f.path, 'utf8'), manifest: unknown = JSON.parse(bytes)
  expect(manifest).toMatchObject({ operation: 'muse_production', method: 'adopt_existing', episode: '11',
    script_id: 2708, episode_id: 401, media_acceptance: false, video_tasks: [
      { index: 1, shots: [1], storyboard_id: 600, task_id: 900, prompt: expect.stringContaining('【镜头1】') },
      { index: 2, shots: [2], storyboard_id: 601, task_id: 901 },
      { index: 3, shots: [3], storyboard_id: 602, task_id: 902 },
      { index: 4, shots: [4], storyboard_id: 603, task_id: 903 },
      { index: 5, shots: [5], storyboard_id: 604, task_id: 904 },
    ] })
  expect(bytes).not.toContain('A later mutable card revision')
  expect(manifest).not.toHaveProperty('content_review')
  expect(await f.adopt()).toMatchObject({ isError: false, value: { source_manifest: { status: 'unchanged' } } })
  expect(await readFile(f.path, 'utf8')).toBe(bytes)
  expect(JSON.stringify(f.boards)).toBe(cards)
  expect(await f.ledger.records()).toEqual(original)
  expect(f.calls.every(call => call.method === 'GET' || call.method === 'POST' && call.path === '/admin/aigc/video/task/sub/list')).toBe(true)
  expect(f.calls.some(call => call.path === '/aigc/storyboard')).toBe(false)
  expect(f.service.current(f.agent)).toBeNull()
  await mkdir(join(f.root, 'reviews'))
  await writeFile(join(f.root, 'reviews', 'ep11-p01.json'), JSON.stringify({ episode: '11', package: 1, status: 'pending' }))
  await expect(verifySelectedSourceReviews(episodePaths(f.root, '11'), f.packages.map(pack => ({
    shot: pack.index, package: pack.index, video: `original-${pack.index}.mp4`, audio: `original-${pack.index}.mp4`,
  })), true, true)).rejects.toThrow('缺少本集选源审核')
})

it.each(['partial', 'task', 'project', 'episode'] as const)('refuses the whole adoption for a wrong %s without creating a manifest or provider write', async (kind) => {
  const f = await fixture()
  let changes: Row = {}
  if (kind === 'partial') changes = { packages: f.packages.slice(0, 4) }
  if (kind === 'task') changes = { packages: f.packages.map((pack, index) =>
    index === 3 ? { ...pack, task_id: 904 } : index === 4 ? { ...pack, task_id: 903 } : pack) }
  if (kind === 'project') await writeFile(join(f.root, 'project_config.json'), JSON.stringify({ jubian_script_id: 999 }))
  if (kind === 'episode') f.tasks[4]!.episodeId = 999
  expect((await f.adopt(changes)).isError).toBe(true)
  await expect(readFile(f.path)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(f.calls.every(call => call.method === 'GET' || call.method === 'POST' && call.path === '/admin/aigc/video/task/sub/list')).toBe(true)
})

it.each(['missingLedger', 'unknownLast'] as const)('retains unknown provenance for %s even when the actual tasks exist', async (kind) => {
  const f = await fixture({ [kind]: true }), original = await f.ledger.records()
  expect((await f.adopt()).isError).toBe(true)
  await expect(readFile(f.path)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await f.ledger.records()).toEqual(original)
  expect(f.calls.every(call => call.method === 'GET' || call.method === 'POST' && call.path === '/admin/aigc/video/task/sub/list')).toBe(true)
})

it('preserves a different existing manifest and all its review bindings', async () => {
  const f = await fixture(), previous = '{"version":1,"episode":"11","video_tasks":[{"shots":[8]}]}\n'
  await mkdir(join(f.root, 'episode_packages', '11'), { recursive: true })
  await writeFile(f.path, previous)
  const adopted = await f.adopt()
  expect(adopted, JSON.stringify(adopted.content)).toMatchObject({ isError: false, value: { source_manifest: {
    status: 'not_published', reason: 'existing_manifest_differs' } } })
  expect(await readFile(f.path, 'utf8')).toBe(previous)
})
