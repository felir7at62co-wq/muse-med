/** Direct payment questions through the registered tools and Host, without a live model or provider. */
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { stableSha256 } from '@deepseek-ai/dsh-jubian-api'
import { DirectPayments } from '../src/direct-payment.ts'
import Llm, { createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import UserQuestions from '@deepseek-ai/dsh-user-questions'
import Tools from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'

it.each(['confirm', 'decline', 'switch'])('binds the registered direct image order to a Host answer on %s', async (mode) => {
  const { ctx, home } = await configurationFixture({ hmr: false, rows: [
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'fixture-token' } },
  ], builtins: { prompt: SystemPrompt, tools: Tools, credentials: MemoryCredentials, jubian: Jubian } })
  const root = join(home, 'ledger')
  await mkdir(root)
  await writeFile(join(root, 'authorization.json'), JSON.stringify({ version: 1,
    projects: { '202': { limit: '1.00', unit: 'CNY' } } }))
  const requests: string[] = []
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const address = url instanceof Request ? url.url : url.toString()
    requests.push(`${init?.method} ${address}`)
    if (address.endsWith('/getInfo')) return Response.json({ code: 200, user: { userId: 19, userName: 'fixture' } })
    if (address.includes('/quota/account/listUser')) return Response.json({ code: 200, total: 1,
      rows: [{ userId: 19, remainingAmount: 4, withholdAmount: 0 }] })
    if (address.includes('/getSelectList?taskType=2')) return Response.json({ code: 200, data: [{
      id: 42, standardId: 42, modelId: 'gpt-image-2', platformId: 'YU_DIAN', unitPrice: 0.5, unit: '张',
      genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: 91, ratio: '16:9', resolution: '1K', width: 1280, height: 720, genNum: 1 }],
    }] })
    if (init?.method === 'POST' && address.endsWith('/aigc/asset')) return Response.json({ code: 200, data: null })
    throw new Error('Unexpected provider route')
  })
  try {
    let login = 'first'
    const credit = vi.fn()
    ctx.provide('museAccount', { credit, loginIdentity: () => Promise.resolve(login),
      readLocalStatus: () => Promise.resolve({ state: 'signed-in', username: login, verified: false }) } as never)
    await ctx.plugin(Llm); await ctx.plugin(SessionStore); await ctx.plugin(SessionProjections)
    await ctx.plugin(NativeToolExecutor)
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(AgentRegistry); await ctx.plugin(AgentLoop, { agents: [] }); await ctx.plugin(UserQuestions)
    await ctx.loader.create({ name: 'cordis:jubian', config: { directOnly: true, ledgerRoot: root, workspaceSecrets: false } })
    await ctx.loader.await()
    for (const entry of ctx.loader.entries()) await entry.fiber?.await()
    const adapter = new MockAdapter([
      toolCallResponse('direct', 'jubian_video', { method: 'image_generate', script_id: 202, image_style: 'live_action',
        asset_type: 1, asset_name: 'test', prompt: 'test', idempotency_key: 'first' }),
      textResponse('done'),
    ])
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = await ctx.agentLoop.create(SessionId('payment-owner'), { provider: 'mock', model: 'mock' }, { cwd: home })
    const questions: string[] = []
    ctx.on('user-questions/request', (request) => {
      const question = request.questions[0]!
      questions.push(question.question)
      if (mode === 'switch') login = 'second'
      return Promise.resolve({ answers: [{ id: question.id, selected: [mode === 'decline' ? '不同意' : '同意本次费用'] }] })
    }, { global: true })
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '请开始' }] }))
    await agent.whenIdle()
    const responses = agent.session.snapshotEvents().filter(event => event.type === 'tool/result')
    expect(questions, JSON.stringify(responses)).toEqual([expect.stringMatching(/19.*202.*0\.50/u)])
    expect(requests.every(address => address.includes('https://web.jubianai.net/'))).toBe(true)
    expect(credit).not.toHaveBeenCalled()
    expect(requests.filter(address => address.startsWith('POST '))).toHaveLength(mode === 'confirm' ? 1 : 0)
    const records = await new JubianLedger({ root }).records()
    expect(records).toHaveLength(mode === 'confirm' ? 1 : 0)
    if (mode === 'confirm') {
      expect(records[0]?.outcome).toBe('accepted')
      const source = requests[0]!.slice('GET '.length, -'/getInfo'.length)
      const owner = stableSha256([source, null, 'first'])
      expect(records[0]?.direct_payment?.payer).toBe(stableSha256([owner, 19]))
    }
  } finally { fetch.mockRestore(); await ctx.fiber.dispose() }
})

it('binds the payer to the effective API root, including the path, while preserving older receipts', async () => {
  const { ctx } = await configurationFixture({ hmr: false, rows: [], builtins: {} })
  const reads: string[] = []
  const client = (baseUrl: string) => new JubianClient({ baseUrl, credential: async () => 'fixture-token',
    fetch: async (input) => {
      reads.push(input instanceof Request ? input.url : input.toString())
      return Response.json({ code: 200, user: { userId: 19, userName: 'fixture' } })
    } })
  try {
    ctx.provide('museAccount', { loginIdentity: () => Promise.resolve('local'),
      readLocalStatus: () => Promise.resolve({ state: 'signed-in', username: 'alice', environment: 'qa' }) } as never)
    const first = 'https://example.test/tenant-a'
    const second = 'https://example.test/tenant-b'
    const expected = stableSha256([stableSha256([first, 'qa', 'alice']), 19])
    const scoped = new DirectPayments(ctx, first)
    expect(await scoped.payer(client(first))).toBe(expected)
    await expect(scoped.payer(client(second))).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(reads).toEqual([first + '/getInfo'])
    const local = new DirectPayments(ctx)
    expect(await local.payer(client(first))).toBe(expected)
    expect(await local.payer(client(second))).not.toBe(expected)
  } finally { await ctx.fiber.dispose() }
})
