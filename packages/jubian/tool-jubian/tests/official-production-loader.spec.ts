/** The shipped tool, native executor, question service, API transport, workspace and receipts with offline identities and responses. */
import { realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import Llm, { createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as Native from '@deepseek-ai/dsh-tool-executor-native'
import Tools from '@deepseek-ai/dsh-tools'
import UserQuestions, { type AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import { officialTariffs } from './fixtures/official-tariffs.ts'

const api = 'https://mcp.jubianai.net/api/open/mcp'
const tool = 'jubian_official'
const key = 'fixture-local-owner-key'
const rpc = z.object({ id: z.number().optional(), method: z.string(), params: z.unknown().optional() })
const call = z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()) })
type Scenario = 'approved' | 'advisory' | 'image' | 'create' | 'report' | 'report-changed' | 'refused' | 'revoked' | 'rebound' | 'changed'
  | 'lost' | 'wrong-id' | 'unsafe' | 'unbound' | 'tampered' | 'payer' | 'rotate' | 'withdrawn' | 'low-recovery'
  | 'stopped-during-init' | 'stopped-after-init' | 'lost-low' | 'removed' | 'swapped'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function run(mode: Scenario) {
  const { ctx, home } = await configurationFixture({ hmr: false, rows: [
    { id: 'executor', name: 'cordis:executor' }, { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    { id: 'credentials', name: 'cordis:credentials', config: {} },
  ], builtins: { executor: Native, prompt: SystemPrompt, tools: Tools, credentials: MemoryCredentials, jubian: Jubian } })
  try {
    const root = await realpath(home)
    vi.stubEnv('DSH_HOME', root)
    const bind = async (scriptId: number) => {
      await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId }))
    }
    if (mode !== 'create' && mode !== 'unbound') await bind(11)
    const tariffs = officialTariffs()
    if (mode === 'advisory') {
      const shot = tariffs.replies.list_storyboards.storyboards[0]!
      shot.modelConfig.prompt = '对白：小禾：标记词，带上雨伞。'
      Object.assign(shot, { episodeCount: 1 })
      await writeFile(join(root, 'assets_manifest.json'), JSON.stringify({ items: [{ type: 'character', name: '小禾' }] }))
    }
    const project = { name: 'create_workflow_project', args: {
      scriptName: '示例', scriptStyle: 0, episodeCount: 0, storyboardCountPerEpisode: 0,
    } }
    const change = mode === 'create' ? project : mode === 'image' ? tariffs.image
      : { name: 'generate_video', args: { scriptId: 11, storyboardIds: [22] } }
    const questions: AskUserQuestionItem[] = []
    const calls: z.infer<typeof call>[] = []
    const unexpected: string[] = []
    let stopCount = 0
    const steer = () => {
      stopCount++
      agent.steer(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '先停下来' }] }))
    }
    vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit) => {
      const headers = new Headers(init.headers)
      if (String(url) !== api || headers.get('x-api-key') !== key || headers.has('authorization') || typeof init.body !== 'string') {
        unexpected.push('unapproved channel')
        throw new Error('unapproved channel')
      }
      const message = rpc.parse(JSON.parse(init.body))
      const reply = (result: unknown) => Response.json({ jsonrpc: '2.0', id: message.id, result })
      // Balance is the last verified read after approval. Interrupt only during the next write handshake.
      if (questions.length && !stopCount && calls.at(-1)?.name === 'get_balance'
        && calls.filter(entry => entry.name === 'get_balance').length === 2
        && ((mode === 'stopped-during-init' && message.method === 'initialize')
          || (mode === 'stopped-after-init' && message.method === 'notifications/initialized'))) steer()
      if (message.method === 'initialize') return reply({
        protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'offline', version: '1' },
      })
      if (message.method === 'notifications/initialized') return new Response(null, { status: 202 })
      if (message.method !== 'tools/call') unexpected.push(message.method)
      const entry = call.parse(message.params)
      calls.push(entry)
      if (entry.name === change.name) {
        if (!questions.length) unexpected.push('before consent')
        if (mode === 'lost' || mode === 'lost-low') throw new Error('opaque body never-return-this')
        const data = mode === 'create' ? { projectId: 11, scriptName: '示例' } : mode === 'image'
          ? { taskId: 35, scriptId: 11, assetId: 37 }
          : { taskId: 33, scriptId: 11, storyboardIds: [mode === 'wrong-id' ? 23 : 22] }
        return reply({ structuredContent: { code: 200, data: { ...data, ignored: 'never-return-this' } } })
      }
      const data = await tariffs.read({ name: entry.name, args: entry.arguments })
      return reply({ structuredContent: { code: 200, data } })
    })

    let login = 'local-session-a'
    ctx.provide('museAccount', {
      verifiedLoginOwner: async () => ({ id: '1', username: 'local', origin: 'https://muse.example', login }),
      loginIdentity: async () => login,
    })
    ctx.provide('jubianOfficialWorkspace', async () => root)
    await ctx.plugin(Llm)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.plugin(UserQuestions)
    await ctx.loader.create({ name: 'cordis:jubian', config: {
      officialMcp: true, workspaceSecrets: false, ...(mode === 'advisory' ? { promptRiskReview: { terms: ['标记词'] } } : {}),
    } })
    await ctx.loader.await()
    for (const entry of ctx.loader.entries()) await entry.fiber?.await()
    const { owner } = await ctx.jubianToken.officialStatus()
    if (!owner) throw new Error('Expected a local owner')
    await expect(ctx.jubianToken.officialSet(key, owner)).resolves.toMatchObject({ state: 'configured' })
    ctx.on('user-questions/request', async (request) => {
      const question = request.questions[0]!
      questions.push(question)
      if (mode === 'revoked') login = 'local-session-b'
      if (mode === 'rebound') await bind(12)
      if (mode === 'changed' || mode === 'report-changed') tariffs.replies.list_charge_standards.models[0]!.unitPrice = '0.29'
      if (mode === 'withdrawn') Object.assign(tariffs.replies.get_script_detail, { readOnly: true })
      if (mode === 'payer') tariffs.replies.get_balance.userId = 72
      const choice = mode === 'refused' ? '不同意' : mode === 'report' || mode === 'report-changed' ? '同意费用，仅提交并汇报'
        : mode === 'create' ? '同意这一次操作' : '同意这一次费用'
      return { answers: [{ id: question.id, selected: [choice] }] }
    }, { global: true })

    const propose = (id: string) => toolCallResponse(id, tool, { method: 'prepare', params: change })
    const query = () => toolCallResponse('later', tool, { method: 'get_balance' })
    const submit = () => {
      const result = results()[0]
      const ticket = /\b[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/u
      const previewId = JSON.stringify(result?.message.content).match(ticket)?.[0]
      return toolCallResponse('submit', tool, { method: 'submit', params: {
        previewId, ...(mode === 'tampered' ? { approved: true } : {}),
      } })
    }
    const blocked = mode === 'unsafe' || mode === 'unbound'
    const again = ['approved', 'lost', 'wrong-id', 'report', 'image', 'create', 'rotate',
      'low-recovery', 'lost-low', 'removed', 'swapped'].includes(mode)
    const adapter = new MockAdapter([
      mode === 'unsafe' ? toolCallResponse('unsafe', tool, { method: 'prepare', params: { ...change, approved: true } })
        : propose('prepare'),
      ...blocked ? [] : [submit], ...(mode === 'report' || mode === 'report-changed') ? [query()] : [], textResponse('End.'),
      ...again ? [propose('fresh-request'), textResponse('Read the existing result.')] : [],
    ])
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = await ctx.agentLoop.create(SessionId('isolated-official'), { provider: 'mock', model: 'mock' }, { cwd: root })
    const events: SessionEvent[] = []
    ctx.on('session/event', (current, event) => {
      if (current === agent.session) events.push(event)
    }, { global: true })
    function results() {
      return events.flatMap(event => event.type === 'tool/result' ? [event.data] : [])
    }
    async function ask() {
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '执行当前操作' }] }))
      await agent.whenIdle()
      expect(events.at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
    }
    await ask()
    const first = results()
    const before = calls.map(item => item.name)
    if (mode === 'swapped') Object.assign(tariffs.replies.get_script_detail, { scriptId: 12 })
    if (mode === 'removed') Object.assign(tariffs.replies.get_script_detail, { canRead: false })
    if (mode === 'rotate') tariffs.replies.get_balance.userId = 78
    if (mode === 'low-recovery' || mode === 'lost-low') {
      Object.assign(tariffs.replies.get_balance, { availableAmount: '0.00' })
      Object.assign(tariffs.replies.get_script_detail, { readOnly: true })
    }
    if (again) await ask()
    const all = results()
    expect(unexpected).toEqual([])
    expect(JSON.stringify([all, questions, adapter.requests])).not.toMatch(
      /fixture-local-owner-key|never-return-this|payerId|referenceDigest|标记词|小禾|带上雨伞/u,
    )
    const writes = calls.filter(item => item.name === change.name)
    return { first, all, before, questions, writes, change, stopCount, later: calls.slice(before.length).map(entry => entry.name) }
  } finally { await ctx.fiber.dispose() }
}

it.each(['approved', 'image', 'create', 'report'] as const)('confirms and sends the reviewed %s change once, then recovers the same receipt', async (mode) => {
  const { first, all, before, questions, writes, change } = await run(mode)
  expect(first.map(item => item.error?.code).slice(0, 2), JSON.stringify(first)).toEqual([undefined, undefined])
  expect(questions).toHaveLength(1)
  expect(writes).toEqual([{ name: change.name, arguments: change.args }])
  expect(JSON.stringify(first[1])).toContain('acknowledged')
  expect(JSON.stringify(all.at(-1))).toContain('acknowledged')
  expect(JSON.stringify(all.at(-1))).toContain('unverified')
  if (mode !== 'create') {
    expect(questions[0]?.question).toContain(mode === 'image' ? '0.18' : '0.23')
    expect(questions[0]?.detail).toContain('肖像')
    expect(before.filter(item => item === 'get_balance')).toHaveLength(2)
  }
  if (mode === 'report') {
    expect(first).toHaveLength(3)
    expect(JSON.stringify(first[1])).toContain('submit_only')
    expect(first[2]?.error).toBeDefined()
    expect(before.at(-1)).toBe('generate_video')
  }
})

it('does not display the first payer’s receipt or submit again under a new payer', async () => {
  const { first, all, questions, writes } = await run('rotate')
  expect(JSON.stringify(first[1])).toContain('acknowledged')
  expect(JSON.stringify(all.at(-1))).toContain('unknown')
  expect(JSON.stringify(all.at(-1))).not.toContain('taskId')
  expect(questions).toHaveLength(1)
  expect(writes).toHaveLength(1)
})

it.each(['lost', 'wrong-id'] as const)('retains a single unresolved claim after %s and does not dispatch again', async (mode) => {
  const { first, all, questions, writes } = await run(mode)
  expect(first[1]?.error, JSON.stringify(first)).toBeUndefined()
  expect(JSON.stringify(first[1])).toContain('unknown')
  expect(JSON.stringify(all.at(-1))).toContain('unknown')
  expect(questions).toHaveLength(1)
  expect(writes).toHaveLength(1)
})

it.each(['refused', 'revoked', 'changed', 'payer', 'rebound', 'unsafe', 'unbound', 'tampered', 'withdrawn'] as const)(
  'sends no write for a %s approval or target', async (mode) => {
    const { first, before, questions, writes } = await run(mode)
    expect(first.at(-1)?.error, JSON.stringify(first)).toBeDefined()
    expect(writes).toEqual([])
    expect(questions.length).toBe(['unsafe', 'unbound', 'tampered'].includes(mode) ? 0 : 1)
    if (mode === 'unsafe' || mode === 'unbound') expect(before).toEqual([])
    if (mode === 'withdrawn') expect(first.at(-1)?.error?.code).toBe('JUBIAN_MCP_QUOTE_PERMISSION')
    if (mode === 'changed' || mode === 'payer') expect(first.at(-1)?.error?.code).toBe('JUBIAN_MCP_TARGET_CHANGED')
  },
)

it.each(['stopped-during-init', 'stopped-after-init'] as const)('blocks the final write for %s', async (mode) => {
  const { stopCount, questions, writes, first, before } = await run(mode)
  expect(questions).toHaveLength(1)
  expect(stopCount).toBe(1)
  expect(before.filter(id => id === 'get_balance')).toHaveLength(2)
  expect(writes).toEqual([])
  expect(JSON.stringify(first)).not.toContain('acknowledged')
})

it.each(['low-recovery', 'lost-low'] as const)('recovers %s without requiring funds or write access for a second purchase', async (mode) => {
  const { questions, all, writes, later } = await run(mode)
  expect(questions).toHaveLength(1)
  expect(writes).toHaveLength(1)
  expect(JSON.stringify(all.at(-1))).toContain(mode === 'lost-low' ? 'unknown' : 'acknowledged')
  expect(later).toEqual(['get_script_detail', 'get_balance'])
})

it('keeps a submit-only decision closed even if a price changed during approval', async () => {
  const { before, first, questions, writes } = await run('report-changed')
  expect(questions).toHaveLength(1)
  expect(first[1]?.error?.code).toBe('JUBIAN_MCP_TARGET_CHANGED')
  expect(first[2]?.error?.code).toBe('JUBIAN_MCP_SCOPE')
  expect(before.filter(name => name === 'get_balance')).toHaveLength(2)
  expect(writes).toEqual([])
})

it.each(['removed', 'swapped'] as const)('hides an earlier receipt after project access was %s', async (mode) => {
  const { first, all, questions, writes, later } = await run(mode)
  expect(JSON.stringify(first[1])).toContain('acknowledged')
  expect(all.at(-1)?.error?.code).toBe(mode === 'removed' ? 'JUBIAN_MCP_QUOTE_PERMISSION' : 'JUBIAN_MCP_QUOTE_SCOPE')
  expect(JSON.stringify(all.at(-1))).not.toContain('taskId')
  expect(questions).toHaveLength(1)
  expect(writes).toHaveLength(1)
  expect(later).toEqual(['get_script_detail'])
})

it('reviews the quoted saved card once, without sending findings, charging extra or overriding confirmation', async () => {
  const { first, all, questions, writes, change, before } = await run('advisory')
  const preview = JSON.stringify(first[0])
  for (const field of ['prompt_risk_review', 'dialogue_without_voice_reference', 'unmentionedCount', 'episodeChecked']) {
    expect(preview).toContain(field)
  }
  expect(questions).toHaveLength(1)
  expect(questions[0]?.question).toContain('0.23')
  expect(before.filter(name => name === 'list_storyboards')).toHaveLength(2)
  expect(writes).toEqual([{ name: change.name, arguments: change.args }])
  expect(JSON.stringify(all[1])).toContain('acknowledged')
  expect(JSON.stringify(all[1])).not.toContain('storyboard_review')
})
