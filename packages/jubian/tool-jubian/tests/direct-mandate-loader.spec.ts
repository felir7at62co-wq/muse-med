/** A direct purchase and its optional background mandate are independent Host decisions. */
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import Llm, { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import Storage from '@deepseek-ai/dsh-storage'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import * as WorkspaceOwned from '../../../../apps/desktop-host/src/workspace-owned-storage.ts'
import Tools from '@deepseek-ai/dsh-tools'
import UserQuestions from '@deepseek-ai/dsh-user-questions'
import { defineContentToolFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { Context } from '@deepseek-ai/cordis'
import { createSessionTestController } from '../../../api/session-controller/tests/test-remote.ts'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import * as JsonlSessionPersistence from '../../../session/session-persistence-jsonl/src/index.ts'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'

vi.mock('../../../../apps/desktop-host/src/workspace-handoff.ts', () => ({ assertWorkspaceMigrationHandoff: vi.fn(async () => undefined) }))

const selection = { provider: 'mock', model: 'mock' }
const model = { platformId: 'YU_DIAN', modelId: 'doubao-seedance-2-0-260128', standardId: 11, genType: 3,
  modelGenerationTypeId: 7, videoStandardId: 91, duration: 8, ratio: '9:16', resolution: '720p', genNum: 1,
  materialList: [], backupModelList: [], prompt: '@[Lead](lead) crosses a quiet street.' }
const image = 'https://cdn.invalid/lead.png'
const video = 'https://jubian-drama.tos-ap-southeast-1.volces.com/prod/media/episode-43-pack-1.mp4'
const board = { id: 1, scriptId: 2708, isGenerate: 1, storyboardName: 'EP43-P1',
  modelConfig: JSON.stringify(model), storyboardMaterialList: [{ assetId: 'asset-lead', materialAssetId: 81285,
    fileName: 'Lead', materialKey: 'lead', materialType: 'image', materialUrl: image, sortOrder: 1 }] }

async function watchHost(root: string): Promise<Context> {
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    { id: 'executor', name: 'cordis:executor' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline-token' } },
    { id: 'llm', name: 'cordis:llm' }, { id: 'sessions', name: 'cordis:sessions' },
    { id: 'projections', name: 'cordis:projections' }, { id: 'agents', name: 'cordis:agents' },
    { id: 'persistence', name: 'cordis:persistence', config: { root: join(root, 'sessions'), compression: 'none' } },
    { id: 'loop', name: 'cordis:loop', config: { agents: [], durableInboxClaims: true } },
    { id: 'controller', name: 'cordis:controller' },
    { id: 'jubian', name: 'cordis:jubian', config: { baseUrl: 'https://watch.invalid', workspaceSecrets: false,
      directOnly: true, ledgerRoot: join(root, 'ledger'), generationWatch: true, generationWatchRoot: join(root, 'watches'),
      watchPollIntervalMs: 10, watchTimeoutMs: 60_000,
      leaseWaitMs: 0, leasePollMs: 100 } },
  ], builtins: {
    prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, credentials: MemoryCredentials, llm: Llm, sessions: SessionStore,
    projections: SessionProjections, agents: AgentRegistry, loop: AgentLoop, persistence: JsonlSessionPersistence,
    controller: { inject: ['llm', 'sessions', 'sessionProjections', 'agents'], apply: async (scope: Context) => {
      await createSessionTestController(scope, { cwd: root, defaultModelSelection: () => selection })
    } },
    jubian: Jubian,
  } })
  for (const entry of ctx.loader.entries()) await entry.fiber?.await()
  await ctx.plugin(LocalFileSystem, { cwd: root })
  await ctx.plugin(WorkingDirectory)
  await ctx.plugin(Storage)
  const legacy = join(root, 'legacy')
  await mkdir(legacy, { recursive: true })
  await ctx.plugin(JsonStorage, { root: legacy })
  await ctx.plugin(WorkspaceOwned, { root: join(root, 'owned'), sourceBackend: 'json' })
  await ctx.plugin(StorageDomain, { backend: 'json', routes: { workspace: 'muse-workspace-owned' } })
  await ctx.plugin(WorkspaceRegistry)
  return ctx
}

it.each(['submit_only', 'download', 'report', 'refuse', 'switch', 'stop', 'guard', 'decline_only'] as const)(
  'keeps direct payment and background mandate independent for %s', async (scenario) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'muse-direct-mandate-')))
    const writes: string[] = []
    let payer = 19
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = new URL(input instanceof Request ? input.url : input)
      if (request.hostname !== 'watch.invalid') throw new Error('Unexpected provider host')
      const path = request.pathname
      const answer = (data: unknown) => Response.json({ code: 200, data })
      if (init?.method === 'PUT') { writes.push(path); return answer(null) }
      if (path === '/getInfo') return Response.json({ code: 200, user: { userId: payer, userName: 'test' } })
      if (path === '/quota/account/listUser') return Response.json({ code: 200, total: 1,
        rows: [{ userId: payer, remainingAmount: 10, withholdAmount: 0 }] })
      if (path === '/aigc/storyboard/1') return answer(board)
      if (path === '/aigc/asset/81285') return answer({ id: 81285, scriptId: 2708, assetUrl: image, name: 'Lead' })
      if (path === '/aigc/material/list') return answer({ total: 1, rows: [{ id: 1, scriptId: 2708,
        assetId: 81285, hsAssetId: 'asset-lead', assetUrl: image, assetName: 'Lead', hsAssetStatus: 'Active', isUsed: 1 }] })
      if (path === '/model/charge/getSelectList') return answer([{ id: 11, standardId: 11, modelId: model.modelId,
        platformId: model.platformId, duration: 8, genNum: 1, genTypes: [{ id: 7, type: 3 }], unitPrice: 0.15, unit: '元/秒',
        videoStandards: [{ id: 91, ratio: '9:16', resolution: '720p', genNum: 1 }] }])
      if (path === '/admin/aigc/video/task/list') return answer({ total: 0, rows: [] })
      throw new Error('Unexpected provider path')
    })
    await mkdir(join(root, 'ledger'))
    await writeFile(join(root, 'ledger', 'authorization.json'), JSON.stringify({ version: 1,
      projects: { '2708': { limit: '1.20', unit: 'CNY' } } }))
    await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708 }))
    const host = await watchHost(root)
    try {
      host.provide('museAccount', { loginIdentity: () => Promise.resolve('active'),
        readLocalStatus: () => Promise.resolve({ state: 'signed-in', username: 'fixture' }) } as never)
      await host.plugin(UserQuestions)
      if (scenario === 'guard') host.effect(() => host.tools.guard(exec =>
        exec.name === 'ask_user_question' ? 'Independent Host guard' : undefined))
      const ordinary = vi.fn()
      host.effect(() => host.tools.register(defineContentToolFixture({ name: 'ask_user_question',
        description: 'Ordinary model question probe.', parameters: {}, execute: () => {
          ordinary()
          return Promise.resolve([{ type: 'text' as const, text: 'This must be unreachable in submit-only mode.' }])
        } })))
      const questions: string[] = []
      host.on('user-questions/request', (request) => {
        const item = request.questions[0]!
        questions.push(item.header ?? '')
        const scope = scenario === 'stop' ? '停止' : scenario === 'report' ? '只提交并汇报' : '只取回本批结果'
        const decision = scenario === 'refuse' || scenario === 'decline_only' ? '不同意' : '同意本次费用'
        if (item.header === '剧变费用' && scenario === 'switch') payer++
        return Promise.resolve({ answers: [{ id: item.id, selected: [item.header === '生成后续' ? scope : decision] }] })
      }, { global: true })
      const adapter = new MockAdapter([textResponse('Ready.')])
      host.llm.registerAdapter(['mock'], adapter)
      const agent = await host.agentLoop.create(SessionId('direct-mandate'), selection, { cwd: root })
      await (await host.workspaceRegistry.create(root)).attachSession(agent.id)
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '请提交' }] }))
      await agent.whenIdle()
      const execute = (name: string, args: Record<string, unknown>) => executeToolFixture(host, { name: 'jubian_storyboard',
        callId: ToolCallId(name), agent, arguments: args, signal: new AbortController().signal })
      const preview = await execute('preview', { method: 'prepare_video', storyboard_id: 1, project_dir: root })
      const block = preview.content.find(part => part.type === 'text')
      if (block?.type !== 'text' || preview.isError) throw new Error(JSON.stringify(preview.content))
      const { preview_path, idempotencyKey, price_estimate } = JSON.parse(block.text) as {
        preview_path: string
        idempotencyKey: string
        price_estimate: { yuan: string; basis: string }
      }
      const only = scenario === 'submit_only' || scenario === 'decline_only' || scenario === 'guard'
      const result = await execute('submit', { method: 'submit_video', preview_path, idempotency_key: idempotencyKey,
        estimated_cost_cny: price_estimate.yuan, estimate_basis: price_estimate.basis,
        after_submission: only ? 'submit_only' : 'download' })
      const approved = !['refuse', 'stop', 'switch', 'guard', 'decline_only'].includes(scenario)
      const expected = scenario === 'stop' ? ['生成后续'] : scenario === 'guard' ? []
        : only ? ['剧变费用'] : ['生成后续', '剧变费用']
      expect(questions, JSON.stringify(result.content)).toEqual(expected)
      expect(writes).toEqual(approved ? ['/aigc/storyboard'] : [])
      expect(await new JubianLedger({ root: join(root, 'ledger') }).records()).toHaveLength(approved ? 1 : 0)
      if (only || scenario === 'report') {
        // The model can reuse the call ID, but cannot choose the executor's private invocation token.
        const separate = await executeToolFixture(host, { callId: ToolCallId('submit'), name: 'ask_user_question',
          arguments: {}, signal: new AbortController().signal, agent })
        expect(JSON.stringify(separate.content)).toContain('GENERATION_WATCH_SCOPE')
        expect(ordinary).not.toHaveBeenCalled()
        const denied = await executeToolFixture(host, { callId: ToolCallId('foreign-download'), name: 'jubian_media',
          arguments: { method: 'download', media_url: video, media_kind: 'video', output_path: join(root, 'out.mp4'), resume: true },
          signal: new AbortController().signal, agent })
        expect(JSON.stringify(denied.content)).toContain('GENERATION_WATCH_SCOPE')
      }
    } finally { await host.fiber.dispose(); fetch.mockRestore(); await rm(root, { recursive: true, force: true }) }
  }, 15_000)
