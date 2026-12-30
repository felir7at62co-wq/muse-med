/** Desktop direct production with a local Jubian credential and an available Muse account. */
import { join } from 'node:path'
import * as DramaSettings from '@deepseek-ai/dsh-drama-settings'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import { afterEach, expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'

const models = [
  { id: 41, modelId: 'fixture-video', platformId: 'fixture', unitPrice: 1, unit: '元/秒' },
  { id: 42, modelId: 'doubao-seedance-2.5', platformId: 'fixture' },
  { id: 43, modelId: 'happywan', platformId: 'fixture' },
  { id: 44, modelId: 'doubao-seedance-2.6', platformId: 'fixture' },
  { id: 45, modelId: 'doubao-seedance-2.6-flash', platformId: 'fixture' },
  { id: 46, modelId: 'Seedance_2.5', platformId: 'fixture' },
  { id: 47, modelId: 'dreamina-seedance-2.5', platformId: 'fixture' },
  { id: 48, modelId: 'doubao-seedance-2.5-flash', platformId: 'fixture' },
]
const origin = 'https://web.jubianai.net/prod-api'
const reads = new Map<string, object>([
  [origin + '/getInfo', { code: 200, user: { userId: 91, userName: 'editor-a' } }],
  [origin + '/quota/account/listUser?userId=91&pageNum=1&pageSize=10',
    { code: 200, total: 1, rows: [{ userId: 91, totalAmount: 900, remainingAmount: 80, withholdAmount: 20 }] }],
  [origin + '/model/charge/getSelectList?taskType=1', { code: 200, data: models }],
])

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs() })

async function fixture(connected: boolean) {
  const sent: { url: string; method: string | undefined; authorization: string | null }[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : input.toString()
    sent.push({ url, method: init?.method, authorization: new Headers(init?.headers).get('authorization') })
    const reply = reads.get(url)
    if (!reply) throw new Error('Unexpected production request')
    return Response.json(reply)
  })
  const { ctx, home } = await configurationFixture({ hmr: false, rows: [
    { id: 'executor', name: 'cordis:executor' }, { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    { id: 'credentials', name: 'cordis:credentials', config: connected ? { JUBIANAI_ADMIN_TOKEN: 'fixture-jubian' } : {} },
    { id: 'config-editor', name: 'cordis:editor' }, { id: 'settings', name: 'cordis:settings' },
    { id: 'drama-settings', name: 'cordis:drama' },
  ], builtins: { executor: NativeToolExecutor, prompt: SystemPrompt, tools: Tools, credentials: MemoryCredentials,
    drama: DramaSettings, jubian: Jubian } })
  vi.stubEnv('DSH_HOME', home)
  const credit = vi.fn(async () => ({ mode: 'enforce', left_fen: 1000 }))
  const videoModels = vi.fn(async () => [{ id: 'fixture-video', price: { unit: 'second', yuan_per_unit: 99 } }])
  ctx.provide('museAccount', { credit, videoModels } as never)
  const mount = async (directOnly: boolean | string) => {
    const entry = await ctx.loader.create({ name: 'cordis:jubian', config: { directOnly, workspaceSecrets: false,
      ledgerRoot: join(home, 'ledger') } })
    const fiber = ctx.loader.resolve(entry).fiber
    if (!fiber) throw new Error('Jubian did not mount')
    await fiber.await()
    return fiber
  }
  const call = async (name: string, args: Record<string, unknown>) => await executeModelToolFixture(ctx, {
    callId: ToolCallId(name), name, arguments: args, signal: new AbortController().signal,
  })
  return { ctx, sent, credit, videoModels, mount, call }
}

it.each([true, false])('keeps production on the direct route with local sign-in set to %s', async (connected) => {
  const f = await fixture(connected)
  const fiber = await f.mount(true)
  expect(f.ctx.tools.get('jubian_character_reference_authorize')).toBeUndefined()
  const funds = await f.call('jubian_budget', { action: 'funds' })
  const catalog = await f.call('jubian_catalog', { method: 'models', task_type: 1 })
  expect(f.credit).not.toHaveBeenCalled()
  expect(f.videoModels).not.toHaveBeenCalled()
  expect(funds.value).not.toHaveProperty('muse')
  expect(JSON.stringify([funds, catalog])).not.toContain('fixture-jubian')
  if (connected) {
    expect(funds.value).toMatchObject({ jubian_account: { user_id: 91 }, jubian: { status: 'read', available_cny: 60 } })
    const expected = { models: [
      models[0],
      { ...models[1], duration_seconds: { minimum: 4, maximum: 30, source: 'client_validation' } },
      { ...models[2], duration_seconds: { minimum: 2, maximum: 45, source: 'client_validation' } },
      { ...models[3], duration_seconds: { minimum: null, maximum: null, planning_maximum: 45, source: 'planning_only' } },
      models[4],
      { ...models[5], duration_seconds: { minimum: null, maximum: null, planning_maximum: 30, source: 'planning_only' } },
      { ...models[6], duration_seconds: { minimum: null, maximum: null, planning_maximum: 30, source: 'planning_only' } },
      models[7],
    ] }
    expect(catalog.value).toEqual(expected)
    expect(catalog.content).toEqual([{ type: 'text', text: JSON.stringify(expected, null, 2) }])
    expect(f.sent).toEqual([...reads.keys()].map(url => ({ url, method: 'GET', authorization: 'Bearer fixture-jubian' })))
  } else {
    expect(funds.value).toMatchObject({ jubian: { status: 'unavailable', code: 'AUTHENTICATION_REQUIRED' } })
    expect(catalog.isError).toBe(true)
    expect(JSON.stringify(catalog.content)).toContain('还没保存剧变 token')
    expect(f.sent).toEqual([])
  }
  await fiber.dispose()
  expect(f.ctx.tools.get('jubian_budget')).toBeUndefined()
  expect(f.ctx.tools.get('jubian_catalog')).toBeUndefined()
})

it('rejects a string directOnly before registering production tools', async () => {
  const f = await fixture(false)
  await expect(f.mount('true')).rejects.toThrow('directOnly must be a boolean')
  expect(f.ctx.tools.get('jubian_catalog')).toBeUndefined()
  expect(f.sent).toEqual([])
})
