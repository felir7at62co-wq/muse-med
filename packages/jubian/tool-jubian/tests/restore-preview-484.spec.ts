import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import Llm, { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import * as nativeVideo from '../src/native.ts'

const scriptId = 484
const preview = z.object({ preview_path: z.string().min(1), idempotencyKey: z.string().min(1) })
const unavailable = { status: 'unavailable', reason: '读取本地制作授权证据失败。请保留原预览并重查。' }

async function previewHost(unsettled = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'preview-proof-')))
  vi.stubEnv('DSH_HOME', root)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })
  const ledger = new JubianLedger({ root: join(root, 'ledger') })
  const directory = join(ledger.root, 'video-intent-projects')
  await mkdir(ledger.root)
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId }))
  const budget = { limit: '10', unit: 'CNY', estimates: { storyboard_native_submit: '1' } }
  await writeFile(join(ledger.root, 'authorization.json'), JSON.stringify({ version: 1, projects: { [scriptId]: budget } }))
  const baseUrl = 'http://127.0.0.1:4840'
  const model = { modelId: 'happywan', platformId: 'YU_DIAN', standardId: 11, modelGenerationTypeId: 7, genType: 3,
    duration: 8, genNum: 1, videoStandardId: 91, resolution: '480p', ratio: '9:16', materialList: [], backupModelList: [],
    prompt: '@[Cloud](cloud) drifting slowly above an empty shore.' }
  const assetUrl = 'https://cdn.invalid/cloud.png'
  const cards = [1, 2].map(id => ({ id, scriptId, episodeCount: 9, episodeId: 9, storyboardName: 'EP09-P' + String(id),
    sortOrder: id, isGenerate: 0, modelConfig: JSON.stringify(model), storyboardMaterialList: [{ materialType: 'image',
      materialUrl: assetUrl, materialKey: 'cloud', materialAssetId: 19, assetId: 'sky', fileName: 'Cloud', sortOrder: 1 }] }))
  const reads = new Map<string, unknown>([
    ['/aigc/storyboard/1', cards[0]], ['/aigc/storyboard/2', cards[1]],
    ['/aigc/storyboard/list', { rows: cards, total: cards.length }],
    ['/model/charge/getSelectList', [{ ...model, id: model.standardId, genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: model.videoStandardId, ratio: model.ratio, resolution: model.resolution, genNum: 1 }] }]],
    ['/aigc/asset/19', { id: 19, name: 'Cloud', assetUrl, scriptId }],
    ['/aigc/material/list', { total: 1, rows: [{ id: 19, assetId: 19, hsAssetId: 'sky', scriptId, assetName: 'Cloud',
      assetUrl, hsAssetStatus: 'Active', isUsed: 1 }] }],
    ['/admin/aigc/video/task/list', { total: 0, rows: [] }],
  ])
  const writes: unknown[] = []
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== baseUrl) throw new Error('Unexpected destination')
    if (init?.method === 'GET' && reads.has(url.pathname)) return Response.json({ code: 200, data: reads.get(url.pathname) })
    if (init?.method === 'PUT' && url.pathname === '/aigc/storyboard' && typeof init.body === 'string') {
      writes.push(JSON.parse(init.body))
      if (unsettled) return new Response(null, { status: 503 })
      return Response.json({ code: 200, data: 1 })
    }
    throw new Error('Unexpected storyboard request')
  })
  onTestFinished(() => { transport.mockRestore() })
  const builtins = { tools: Tools, prompt: SystemPrompt, native: NativeExecutor, sessions: SessionStore, llm: Llm,
    agents: AgentRegistry, projections: SessionProjections, loop: AgentLoop, credentials: MemoryCredentials, jubian: Jubian }
  const { ctx } = await configurationFixture({ hmr: false, builtins, rows: [
    ...['tools', 'prompt', 'native', 'sessions', 'llm', 'agents', 'projections'].map(id => ({ id, name: 'cordis:' + id })),
    { id: 'loop', name: 'cordis:loop', config: { agents: [] } },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
    { id: 'jubian', name: 'cordis:jubian', config: { baseUrl, ledgerRoot: ledger.root, workspaceSecrets: false,
      requireVideoIntent: true, generationWatch: false } },
  ] })
  ctx.llm.registerAdapter(['mock'], new MockAdapter([textResponse('OK')]))
  const agent = await ctx.agentLoop.create(SessionId('private-preview-owner'), { provider: 'mock', model: 'mock' }, { cwd: root })
  const ask = vi.fn(async () => { throw new Error('No additional approval') })
  ctx.provide('userQuestions', { ask })
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '生成第9集' }] }))
  await agent.whenIdle()
  let calls = 0
  const invoke = (method: string, args: object, signal = new AbortController().signal) => executeToolFixture(ctx, {
    agent, signal, name: 'jubian_storyboard', callId: ToolCallId('preview-' + String(++calls)), arguments: { method, ...args },
  })
  const prepare = async (id: number) => {
    const result = await invoke('prepare_video', { storyboard_id: id, project_dir: root })
    expect(result.isError, JSON.stringify(result.content)).toBe(false)
    const saved = preview.parse(result.value)
    return { value: result.value, item: { preview_path: saved.preview_path, idempotency_key: saved.idempotencyKey } }
  }
  return { invoke, prepare, ledger, directory, root, writes, ask }
}

it('MED-484 an unreadable grant directory keeps the free preview but cannot turn a prior check into payment', async () => {
  const { prepare, invoke, directory, ledger, writes, ask } = await previewHost()
  const { item } = await prepare(1)
  const bytes = await readFile(item.preview_path)
  expect((await invoke('check_video_scope', item)).value).toMatchObject({ items: [{ status: 'covered' }], put_sent: false })
  await writeFile(directory, 'private-owner-data')
  const checked = await invoke('check_video_scope', item)
  expect(checked.value).toMatchObject({ put_sent: false, items: [{ ...unavailable, idempotency_key: item.idempotency_key }],
    scope_recovery: { reason: 'evidence_unavailable', paid_provider_decision: 'not_requested', grants_approval: false } })
  expect(checked.value).not.toHaveProperty('actions')
  expect(checked.value).not.toHaveProperty('selection')
  const another = await prepare(2)
  expect(another.value).toMatchObject({ video_submission_scope: unavailable })
  expect(another.value).not.toHaveProperty('scope_check')
  const refused = await invoke('submit_video', item)
  expect(refused.error?.info).toEqual({ name: 'HarnessError', code: 'JUBIAN_LEDGER_INTEGRITY' })
  expect(refused.error?.message).toContain('保留原预览')
  expect(JSON.stringify([checked.content, another.value, refused.content]))
    .not.toMatch(/private-owner-data|private-preview-owner|video-intent-projects|ENOTDIR|EEXIST|重发口令/u)
  expect(await readFile(directory, 'utf8')).toBe('private-owner-data')
  expect(await readFile(item.preview_path)).toEqual(bytes)
  expect(await ledger.records()).toEqual([])
  expect(writes).toEqual([])
  expect(ask).not.toHaveBeenCalled()
})

it.each([
  { kind: 'project', fault: 'directory', expected: unavailable },
  { kind: 'pack', fault: 'directory', expected: unavailable },
  { kind: 'project', fault: 'empty', expected: { status: 'not_covered', reason: '项目绑定已改变，原制作指令仅适用于原项目。' } },
  { kind: 'pack', fault: 'empty', expected: { status: 'not_covered',
    reason: '同一集包已有其他分镜卡或预览指纹占用，请先查原单。不会自动提交同名替代卡或换键重发。' } },
])('MED-484 damage to the original $kind receipt keeps a recorded key read-only: $fault', async ({ kind, fault, expected }) => {
  const { prepare, invoke, directory, ledger, writes, ask } = await previewHost()
  const { item } = await prepare(1)
  const next = await prepare(2)
  const paid = await invoke('submit_video', item)
  expect(paid.value, JSON.stringify(paid.content)).toMatchObject({ put_sent: true })
  const records = await ledger.records()
  expect(records).toMatchObject([{ idempotency_key: item.idempotency_key, outcome: 'accepted', video_storyboard_id: 1 }])
  const receipt = (await readdir(directory)).find(name => name.endsWith(kind === 'project' ? '.json' : '.9.1'))
  if (!receipt) throw new Error('Original receipt missing')
  const path = join(directory, receipt)
  await rename(path, path + '.saved')
  if (fault === 'directory') await mkdir(path)
  else await writeFile(path, '')
  const check = await invoke('check_video_scope', { video_previews: [item, next.item] })
  expect(check.value).toMatchObject({ put_sent: false, items: [
    { ...expected, idempotency_key: item.idempotency_key },
    { ...(kind === 'project' ? expected : { status: 'covered' }), idempotency_key: next.item.idempotency_key },
  ] })
  expect(JSON.stringify(check.content)).not.toContain(receipt)
  if (kind === 'project') {
    const blocked = await invoke('submit_video', next.item)
    expect(blocked.isError).toBe(true)
    if (fault === 'directory') expect(blocked.error?.info?.code).toBe('JUBIAN_LEDGER_INTEGRITY')
    else expect(blocked.error?.message).toContain('项目绑定已改变')
    expect(JSON.stringify(blocked.content)).not.toContain(receipt)
  }
  expect((await invoke('submit_video', item)).value).toMatchObject({
    idempotency_key: item.idempotency_key, outcome: 'accepted', put_sent: false, replayed: true,
  })
  expect(writes).toMatchObject([{ id: 1, isGenerate: 1 }])
  expect(await ledger.records()).toEqual(records)
  if (fault === 'empty') expect(await readFile(path, 'utf8')).toBe('')
  expect(ask).not.toHaveBeenCalled()
})

it('MED-484 after a lost response a broken directory still permits the original key lookup but no fresh spend', async () => {
  const { prepare, invoke, directory, ledger, writes, ask } = await previewHost(true)
  const { item } = await prepare(1)
  const next = await prepare(2)
  await invoke('submit_video', item)
  const records = await ledger.records()
  expect(records).toMatchObject([{ idempotency_key: item.idempotency_key, outcome: 'unknown', video_storyboard_id: 1 }])
  await rename(directory, directory + '.saved')
  await writeFile(directory, 'unreadable')
  const blocked = await invoke('submit_video', next.item)
  expect((await invoke('submit_video', item)).value).toMatchObject({
    idempotency_key: item.idempotency_key, outcome: 'unknown', replayed: true, put_sent: false,
  })
  expect(writes).toMatchObject([{ id: 1, isGenerate: 1 }])
  expect(await ledger.records()).toEqual(records)
  expect(ask).not.toHaveBeenCalled()
  expect(blocked.isError).toBe(true)
  expect(JSON.stringify(blocked.content)).not.toContain('video-intent-projects')
  expect(blocked.error?.info?.code).toBe('JUBIAN_LEDGER_INTEGRITY')
})

it.each(['prepare_video', 'check_video_scope'])('MED-484 cancellation during the original preview read stays an abort: %s', async (method) => {
  const { prepare, invoke, ledger, writes, ask, root } = await previewHost()
  const { item } = await prepare(1)
  const controller = new AbortController()
  const read = nativeVideo.readVideoBatchPreviews
  const inspection = vi.spyOn(nativeVideo, 'readVideoBatchPreviews').mockImplementationOnce(async (...args) => {
    const frozen = await read(...args)
    controller.abort()
    return frozen
  })
  try {
    const args = method === 'prepare_video' ? { storyboard_id: 1, project_dir: root } : item
    const stopped = await invoke(method, args, controller.signal)
    expect(inspection).toHaveBeenCalledOnce()
    expect(stopped.error?.info).toEqual({ name: 'AbortError', code: 'ABORTED' })
    expect(stopped.value).toBeUndefined()
    expect(await ledger.records()).toEqual([])
    expect(writes).toEqual([])
    expect(ask).not.toHaveBeenCalled()
  } finally { inspection.mockRestore() }
})
