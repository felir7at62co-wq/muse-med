/** `muse_kb`: the knowledge reads under the account's rights for its own turns, and only company-wide pages for every other turn. */
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { ConsoleAsker } from '../src/console-tools.ts'
import { MuseConsoleClient, MuseConsoleError } from '../src/console.ts'
import { DesktopKnowledge } from '../src/knowledge-desktop.ts'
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

async function setup({ who, answer = narrowing, desktop = false }: { who?: ConsoleAsker; answer?: Answer; desktop?: boolean } = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const client = new MuseConsoleClient({ baseUrl: 'https://unused.invalid', sessionFile: '/unused', consolePath: '/console', requestTimeoutMs: 1000 })
  onTestFinished(() => { client.dispose() })
  const ability = vi.spyOn(client, 'ability').mockImplementation(answer)
  const bridge = desktop ? new DesktopKnowledge(client, () => ({ start: 0, active: false })) : undefined
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => {
    // DS Bot's spending service is where who asked comes from; without `who` it cannot place the turn.
    if (who !== undefined) scope.provide('museSpend', { ask: async () => ({ go: true }), whoAsked: () => who } as never)
    mountMuseKnowledgeTool(scope, client, bridge)
  } })
  await fiber.await()
  return { ctx, ability, fiber }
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
  await fiber.dispose()
  expect(ctx.tools.schemas().map(schema => schema.name)).not.toContain(KNOWLEDGE_TOOL)
})

it.each(['owner', 'own-schedule', 'account', 'room'] as const)('a %s turn reads with the account\'s rights', async (who) => {
  const { ctx, ability } = await setup({ who })
  const out = await run(ctx, { do: 'search', q: ' 转写 ', source: 'company', doc_from: 50 })
  expect(ability).toHaveBeenCalledWith('knowledge.list', { q: '转写', source: 'company', doc_from: 50 }, expect.anything(), expect.any(AbortSignal))
  expect(text(out)).toContain('"state":"done"')
  expect(text(out)).not.toContain('"audience"')
  await run(ctx, { do: 'links', node: 'drama:12', limit: 20 })
  expect(ability).toHaveBeenLastCalledWith('knowledge.links', { node: 'drama:12', limit: 20 }, expect.anything(), expect.any(AbortSignal))
})

it.each(['chat', 'elsewhere', undefined] as const)('a %s turn reads only company-wide pages and never the graph', async (who) => {
  const { ctx, ability } = await setup({ ...who === undefined ? {} : { who } })
  const read = await run(ctx, { do: 'read', page: 'doc-a', from: 12000 })
  expect(ability).toHaveBeenCalledWith('knowledge.read', { page: 'doc-a', from: 12000, audience: 'company' }, expect.anything(), expect.any(AbortSignal))
  expect(text(read)).toContain('"state":"done"')
  expect(text(read)).toContain('"audience":"company"')
  const links = await run(ctx, { do: 'links', q: '预算' })
  expect(text(links)).toContain('user_initiated_required')
  expect(ability).toHaveBeenCalledTimes(1)
})

it('refuses a company read from a console that did not narrow it, so the account\'s pages never reach that turn', async () => {
  const { ctx } = await setup({ who: 'chat', answer: async name => wrapped(name, { docs: [{ id: 'doc-owner' }] }) })
  const out = await run(ctx, { do: 'search', q: '想法' })
  expect(text(out)).toContain('console-outdated')
  expect(text(out)).not.toContain('doc-owner')
})

it('reads the narrowing from the read\'s own result, not from the wrapper around it', async () => {
  const { ctx } = await setup({ who: 'chat', answer: async name => ({ ...wrapped(name, { docs: [{ id: 'doc-owner' }] }), audience: 'company' }) })
  const out = await run(ctx, { do: 'search', q: '想法' })
  expect(text(out)).toContain('console-outdated')
  expect(text(out)).not.toContain('doc-owner')
})

it('says what was wrong with the arguments before asking the console', async () => {
  const { ctx, ability } = await setup({ who: 'owner' })
  expect(text(await run(ctx, { do: 'read' }))).toContain('read 要写 page')
  expect(text(await run(ctx, { do: 'read', page: 'doc-a', from: -1 }))).toContain('from 要写不小于 0 的整数')
  expect(text(await run(ctx, { do: 'search', q: '   ' }))).toContain('q 要写 1 到 200 个字')
  expect(ability).not.toHaveBeenCalled()
})

it('turns console failures into guidance, a hidden page answering like a missing one', async () => {
  const { ctx } = await setup({ who: 'owner', answer: async () => { throw new MuseConsoleError('not-found') } })
  const out = await run(ctx, { do: 'read', page: 'doc-gone' })
  expect(text(out)).toContain('"code":"not-found"')
  expect(text(out)).toContain('先用 search 找到页的 id')
})

it('never fetches a versioned method id as ordinary knowledge outside a task', async () => {
  const { ctx, ability } = await setup({ who: 'owner', desktop: true })
  const page = 'doc-' + Buffer.from('company-methods:methods/example/references/guide.md').toString('base64url')
  const refused = await run(ctx, { do: 'read', page })
  expect(refused.value).toMatchObject({ state: 'failed', code: 'conflict' })
  expect(refused.value).toHaveProperty('guidance', expect.stringContaining('本任务中加载'))
  expect(ability).not.toHaveBeenCalled()
  const ordinary = await run(ctx, { do: 'read', page: 'rule-platform' })
  expect(ordinary.value).toMatchObject({ state: 'done' })
  expect(ability).toHaveBeenCalledTimes(1)
})

it.each([
  ['invalid-response', 'knowledge_cursor', '第一页'],
  ['invalid-response', 'knowledge_integrity', '未通过校验'],
  ['not-found', 'knowledge_task_document', '核对原版本和权限'],
  ['unavailable', 'knowledge_protocol', '未改用旧接口'],
  ['unavailable', 'untrusted_text', '连不上公司知识服务'],
  ['timeout', 'untrusted_text', '读取公司知识超时'],
  ['conflict', 'untrusted_text', '未切换到其他版本'],
  ['forbidden', 'untrusted_text', '没有权限'],
] as const)('gives fixed guidance for %s (%s) without exposing raw failures', async (code, reason, hint) => {
  const { ctx, ability } = await setup({ who: 'owner', answer: async () => { throw new MuseConsoleError(code, reason) } })
  const out = await run(ctx, { do: 'read', page: 'doc-guide' })
  expect(out.value).toMatchObject({ state: 'failed', code })
  expect(out.value).toHaveProperty('guidance', expect.stringContaining(hint))
  expect(text(out)).not.toContain(reason)
  expect(ability).toHaveBeenCalledTimes(1)
})
