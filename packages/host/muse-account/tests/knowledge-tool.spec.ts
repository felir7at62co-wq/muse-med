/** `muse_kb`: the knowledge reads under the account's rights for its own turns, and only company-wide pages for every other turn. */
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import type { ConsoleAsker } from '../src/console-tools.ts'
import { MuseConsoleError } from '../src/console.ts'
import { KNOWLEDGE_TOOL, mountMuseKnowledgeTool } from '../src/knowledge-tool.ts'

const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
})

type Answer = (name: string, args: Record<string, unknown>) => Promise<unknown>
/** A console read's answer, wrapped as `/console/api/muse/abilities/<name>` wraps it. */
const wrapped = (name: string, result: Record<string, unknown>) => ({ version: 2, at: 1, do: name, result })
/** A console that narrows a company read and says so, as the current console does. */
const narrowing: Answer = async (name, args) => wrapped(name, { docs: [], ...args.audience === 'company' ? { audience: 'company' } : {} })

async function setup({ who, answer = narrowing, unknownAsker = false }: {
  who?: ConsoleAsker
  answer?: Answer
  unknownAsker?: boolean
} = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const client = { ability: vi.fn(answer), dispose: () => {} }
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => {
    // DS Bot's spending service is where who asked comes from; without `who` it cannot place the turn.
    if (who !== undefined || unknownAsker) scope.provide('museSpend', { ask: async () => ({ go: true }), whoAsked: () => who } as never)
    mountMuseKnowledgeTool(scope, client as never)
  } })
  await fiber.await()
  return { ctx, client, fiber }
}

const run = async (ctx: Context, args: Record<string, unknown>) =>
  await executeToolFixture(ctx, { name: KNOWLEDGE_TOOL, callId: ToolCallId(KNOWLEDGE_TOOL), signal: new AbortController().signal,
    arguments: args })
const text = (value: unknown) => JSON.stringify(value)

it('is offered without loading and goes away with its scope', async () => {
  const { ctx, fiber } = await setup({ who: 'owner' })
  const row = ctx.tools.schemas().find(schema => schema.name === KNOWLEDGE_TOOL)
  expect(row).toBeDefined()
  expect(text(row)).not.toContain('"deferLoading":true')
  expect(ctx.tools.get(KNOWLEDGE_TOOL)?.presentCall?.({ do: 'read', page: 'doc-a' }))
    .toEqual({ card: 'generic', title: '知识库 · read', kind: 'read' })
  await fiber.dispose()
  expect(ctx.tools.schemas().map(schema => schema.name)).not.toContain(KNOWLEDGE_TOOL)
})

it.each(['owner', 'own-schedule', 'account', 'room'] as const)('a %s turn reads with the account\'s rights', async (who) => {
  const { ctx, client } = await setup({ who })
  const out = await run(ctx, { do: 'search', q: ' 转写 ', source: 'company', doc_from: 50 })
  expect(client.ability).toHaveBeenCalledWith('knowledge.list', { q: '转写', source: 'company', doc_from: 50 }, expect.anything())
  expect(text(out)).toContain('"state":"done"')
  expect(text(out)).not.toContain('"audience"')
  await run(ctx, { do: 'links', node: 'drama:12', limit: 20 })
  expect(client.ability).toHaveBeenLastCalledWith('knowledge.links', { node: 'drama:12', limit: 20 }, expect.anything())
})

it.each(['chat', 'elsewhere', undefined] as const)('a %s turn reads only company-wide pages and never the graph', async (who) => {
  const { ctx, client } = await setup({ ...who === undefined ? {} : { who } })
  const read = await run(ctx, { do: 'read', page: 'doc-a', from: 12000 })
  expect(client.ability).toHaveBeenCalledWith('knowledge.read', { page: 'doc-a', from: 12000, audience: 'company' }, expect.anything())
  expect(text(read)).toContain('"state":"done"')
  expect(text(read)).toContain('"audience":"company"')
  const links = await run(ctx, { do: 'links', q: '预算' })
  expect(text(links)).toContain('user_initiated_required')
  expect(client.ability).toHaveBeenCalledTimes(1)
})

it('refuses a company read from a console that did not narrow it, so the account\'s pages never reach that turn', async () => {
  const { ctx } = await setup({ who: 'chat', answer: async name => wrapped(name, { docs: [{ id: 'doc-owner' }] }) })
  const out = await run(ctx, { do: 'search', q: '想法' })
  expect(text(out)).toContain('console-outdated')
  expect(text(out)).not.toContain('doc-owner')
})

it('keeps an unplaced DS Bot turn restricted when the console omits the result', async () => {
  const { ctx, client } = await setup({ unknownAsker: true, answer: async () => null })
  const out = await run(ctx, { do: 'read', page: 'doc-a' })
  expect(client.ability).toHaveBeenCalledWith('knowledge.read', { page: 'doc-a', audience: 'company' }, expect.anything())
  expect(text(out)).toContain('console-outdated')
})

it('reads the narrowing from the read\'s own result, not from the wrapper around it', async () => {
  const { ctx } = await setup({ who: 'chat', answer: async name => ({ ...wrapped(name, { docs: [{ id: 'doc-owner' }] }), audience: 'company' }) })
  const out = await run(ctx, { do: 'search', q: '想法' })
  expect(text(out)).toContain('console-outdated')
  expect(text(out)).not.toContain('doc-owner')
})

it('refuses an empty reply to a company catalog read', async () => {
  const { ctx } = await setup({ who: 'chat', answer: async () => null })
  expect(text(await run(ctx, { do: 'search' }))).toContain('console-outdated')
})

it('says what was wrong with the arguments before asking the console', async () => {
  const { ctx, client } = await setup({ who: 'owner' })
  expect(text(await run(ctx, { do: 'read' }))).toContain('read 要写 page')
  expect(text(await run(ctx, { do: 'read', page: 'doc-a', from: -1 }))).toContain('from 要写不小于 0 的整数')
  expect(text(await run(ctx, { do: 'search', q: '   ' }))).toContain('q 要写 1 到 200 个字')
  expect((await run(ctx, { do: 'export' })).isError).toBe(true)
  expect(client.ability).not.toHaveBeenCalled()
})

it.each([
  { label: 'cannot place this turn', spend: { whoAsked: () => undefined } },
  { label: 'has no turn lookup', spend: {} },
])('reads the company catalog when the spending service $label', async ({ spend }) => {
  const { ctx, client } = await setup()
  ctx.provide('museSpend', spend)
  const result = await run(ctx, { do: 'search' })
  expect(text(result)).toContain('"audience":"company"')
  expect(client.ability).toHaveBeenCalledExactlyOnceWith('knowledge.list', { audience: 'company' }, expect.anything())
})

it('turns console failures into guidance, a hidden page answering like a missing one', async () => {
  const { ctx } = await setup({ who: 'owner', answer: async () => { throw new MuseConsoleError('not-found') } })
  const out = await run(ctx, { do: 'read', page: 'doc-gone' })
  expect(text(out)).toContain('"code":"not-found"')
  expect(text(out)).toContain('先用 search 找到页的 id')
})

it('describes upstream errors without including the response message', async () => {
  const { ctx, client } = await setup({ who: 'owner' })
  client.ability.mockRejectedValueOnce(new MuseConsoleError('sign-in-required'))
  expect(text(await run(ctx, { do: 'search' }))).toContain('"code":"sign-in-required"')
  client.ability.mockRejectedValueOnce(new Error('example upstream response'))
  const out = text(await run(ctx, { do: 'search' }))
  expect(out).toContain('"code":"unavailable"')
  expect(out).not.toContain('example upstream response')
})
