import { mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises'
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

const scriptId = 543
const preview = z.object({ preview_path: z.string().min(1), idempotencyKey: z.string().min(1) })

async function previewHost() {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'ledger-race-'))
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

const race = vi.hoisted(() => ({ directory: '' }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, stat: async (...args: Parameters<typeof actual.stat>) => {
    if (race.directory && args[0] === race.directory) {
      const directory = race.directory
      race.directory = ''
      await actual.writeFile(directory, 'occupied', { flag: 'wx' })
    }
    return actual.stat(...args)
  } }
})

it('MED-543 refuses a file created at the missing authorization directory before its stat and recovers the same key', async () => {
  const { prepare, invoke, ledger, directory, writes, ask } = await previewHost()
  const { item } = await prepare(1)
  const bytes = await readFile(item.preview_path)
  expect((await invoke('check_video_scope', item)).value).toMatchObject({ items: [{ status: 'covered' }], put_sent: false })
  race.directory = directory
  const refused = await invoke('submit_video', item)
  expect(refused.error?.info).toEqual({ name: 'HarnessError', code: 'JUBIAN_LEDGER_INTEGRITY' })
  expect(await readFile(directory, 'utf8')).toBe('occupied')
  expect(await readFile(item.preview_path)).toEqual(bytes)
  expect(writes).toEqual([])
  expect(await ledger.records()).toEqual([])
  await unlink(directory)
  for (const replayed of [false, true]) {
    expect((await invoke('submit_video', item)).value).toMatchObject({
      idempotency_key: item.idempotency_key, outcome: 'accepted', put_sent: !replayed, replayed,
    })
    expect(writes).toMatchObject([{ id: 1, scriptId, isGenerate: 1 }])
    expect(await ledger.records()).toMatchObject([{ idempotency_key: item.idempotency_key, outcome: 'accepted', video_storyboard_id: 1 }])
  }
  expect(ask).not.toHaveBeenCalled()
})
