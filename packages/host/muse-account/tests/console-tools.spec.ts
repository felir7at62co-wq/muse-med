/** The console tools: who may read and change, the card before a change, and nothing changed without a yes. */
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import { mountMuseConsoleTools, type ConsoleAsker } from '../src/console-tools.ts'
import { MuseConsoleError } from '../src/console.ts'
import type { MuseConsoleAbility, MuseConsoleAbilities } from '../src/console.ts'

const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
  vi.restoreAllMocks()
})

const ability = (over: Partial<MuseConsoleAbility> & Pick<MuseConsoleAbility, 'name' | 'kind'>): MuseConsoleAbility => ({
  title: over.name, summary: over.name, available: true, asker: 'account', ...over,
})
const list: MuseConsoleAbilities = {
  version: 2, at: 1, me: { id: 'u1', name: '甲', role: 'admin' },
  abilities: [
    ability({ name: 'tasks.list', kind: 'read' }),
    ability({ name: 'usage.overview', kind: 'read', asker: 'owner' }),
    ability({ name: 'feedback.handle', kind: 'change', asker: 'owner', confirm: 'card' }),
    ability({ name: 'feedback.submit', kind: 'read', available: false, reason: '由桌面现有的 muse_feedback_* 工具提供。' }),
    ability({ name: 'quota.set_person', kind: 'change', asker: 'owner', confirm: 'card' }),
  ],
}

type Role = MuseConsoleAbilities['me']['role']
interface Setup {
  who?: ConsoleAsker
  role?: Role
  answer?: { go: true } | { go: false; reason: string }
}
async function setup({ who, role = 'admin', answer = { go: true } }: Setup = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const client = {
    abilities: vi.fn(async () => ({ ...list, me: { ...list.me, role } })),
    ability: vi.fn(async (name: string) => ({ name, rows: [] })),
    prepare: vi.fn(async (name: string) => ({ state: 'prepared' as const, token: 'plan-1', ability: name,
      card: '处理意见：导出太慢\n状态：new → resolved', expiresInMs: 600_000 })),
    commit: vi.fn(async () => ({ state: 'done' as const, at: 2, ability: 'feedback.handle', result: { id: 'a'.repeat(32) } })),
    dispose: () => {},
  }
  type AskRequest = { exec: unknown; tool: string; reason: string; nothing: string }
  const ask = vi.fn<(request: AskRequest) => Promise<typeof answer>>(async () => answer)
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => {
    // A stand-in for DS Bot's spending service, which is where the card and the asker come from.
    scope.provide('museSpend', { ask, ...(who === undefined ? {} : { whoAsked: () => who }) } as never)
    mountMuseConsoleTools(scope, client as never)
  } })
  await fiber.await()
  return { ctx, client, ask, fiber }
}

const run = (ctx: Context, name: string, args: Record<string, unknown>) =>
  executeToolFixture(ctx, { name, callId: ToolCallId(name), signal: new AbortController().signal, arguments: args })
const text = (value: unknown) => JSON.stringify(value)

it('registers both tools and removes them on unload', async () => {
  const { ctx, fiber } = await setup()
  expect(ctx.tools.schemas().map(tool => tool.name).sort()).toEqual(['muse_console_change', 'muse_console_read'])
  await fiber.dispose()
  expect(ctx.tools.schemas()).toEqual([])
})

it('lists what the account may do and says what to do next', async () => {
  const { ctx, client } = await setup()
  const outcome = text(await run(ctx, 'muse_console_read', { do: 'abilities' }))
  expect(outcome).toContain('能看：tasks.list')
  expect(outcome).toContain('tasks.list')
  expect(outcome).toContain('feedback.handle')
  expect(client.ability).not.toHaveBeenCalled()
})

it('reads a shared ability from a chat app turn', async () => {
  const { ctx, client } = await setup({ who: 'chat' })
  const outcome = text(await run(ctx, 'muse_console_read', { do: 'tasks.list', args: { view: 'table' } }))
  expect(outcome).toContain('done')
  expect(client.ability).toHaveBeenCalledWith('tasks.list', { view: 'table' })
})

it('lets the person, this account and a chat app read; only someone else gets nothing', async () => {
  for (const who of ['owner', 'account', 'chat'] as const) {
    const { ctx } = await setup({ who })
    expect(text(await run(ctx, 'muse_console_read', { do: 'usage.overview' }))).toContain('done')
  }
  const other = await setup({ who: 'elsewhere' })
  const refused = text(await run(other.ctx, 'muse_console_read', { do: 'usage.overview' }))
  expect(refused).toContain('refused')
  expect(other.client.ability).not.toHaveBeenCalled()
})

it('says why an ability is not offered, and refuses a read that should change things', async () => {
  const { ctx } = await setup()
  expect(text(await run(ctx, 'muse_console_read', { do: 'feedback.submit' }))).toContain('muse_feedback_')
  const changing = text(await run(ctx, 'muse_console_read', { do: 'feedback.handle' }))
  expect(changing).toContain('muse_console_change')
  expect(text(await run(ctx, 'muse_console_read', { do: 'nope' }))).toContain('没有 nope')
})

it('prepares, asks on the card with the console\'s own words, then commits', async () => {
  const { ctx, client, ask } = await setup({ who: 'owner' })
  const outcome = text(await run(ctx, 'muse_console_change',
    { do: 'feedback.handle', args: { id: 'a'.repeat(32), status: 'resolved', reply: '修好了' } }))
  expect(outcome).toContain('done')
  expect(ask).toHaveBeenCalledTimes(1)
  const asked = ask.mock.calls[0]![0]
  expect(asked.reason).toContain('导出太慢')
  expect(asked.tool).toBe('muse_console_change')
  expect(client.commit).toHaveBeenCalledWith('plan-1')
})

it('changes nothing when the card is declined, and commits nothing', async () => {
  const { ctx, client } = await setup({ who: 'owner', answer: { go: false, reason: '没有得到确认，什么都没改。' } })
  const outcome = text(await run(ctx, 'muse_console_change', { do: 'feedback.handle' }))
  expect(outcome).toContain('not-confirmed')
  expect(client.commit).not.toHaveBeenCalled()
})

it('refuses a change from a chat app turn or someone else, before preparing anything', async () => {
  for (const who of ['chat', 'elsewhere'] as const) {
    const { ctx, client, ask } = await setup({ who })
    const outcome = text(await run(ctx, 'muse_console_change', { do: 'feedback.handle' }))
    expect(outcome).toContain('refused')
    expect(ask).not.toHaveBeenCalled()
    expect(client.prepare).not.toHaveBeenCalled()
  }
})

it('does what a card would ask when the owner\'s own schedule asks, and says so', async () => {
  const { ctx, client, ask } = await setup({ who: 'account', role: 'owner' })
  const outcome = text(await run(ctx, 'muse_console_change', { do: 'feedback.handle' }))
  expect(outcome).toContain('done')
  expect(outcome).toContain('没有人能点卡')
  expect(outcome).toContain('管理台里已经记下这一笔')
  expect(ask).not.toHaveBeenCalled()
  expect(client.commit).toHaveBeenCalledWith('plan-1')
})

it('changes nothing when another account\'s schedule asks, and prepares nothing either', async () => {
  for (const role of ['admin', 'lead', 'member'] as const) {
    const { ctx, client, ask } = await setup({ who: 'account', role })
    const outcome = text(await run(ctx, 'muse_console_change', { do: 'feedback.handle' }))
    expect(outcome).toContain('refused')
    expect(outcome).toContain('只有主人账号的定时任务')
    expect(client.prepare).not.toHaveBeenCalled()
    expect(client.commit).not.toHaveBeenCalled()
    expect(ask).not.toHaveBeenCalled()
  }
})

it('a Bot asking is never the owner\'s own turn: it is put on the card, however the Bot was reached', async () => {
  // A Bot's chat may be one that a chat app answers into, so DS Bot reports its own Bot as `chat` and another Bot's as
  // `elsewhere`; whichever it is, nothing changes without the card.
  for (const who of ['chat', 'elsewhere'] as const) {
    const { ctx, client, ask } = await setup({ who, role: 'owner' })
    const outcome = text(await run(ctx, 'muse_console_change', { do: 'feedback.handle' }))
    expect(outcome).toContain('refused')
    expect(client.prepare).not.toHaveBeenCalled()
    expect(client.commit).not.toHaveBeenCalled()
    expect(ask).not.toHaveBeenCalled()
  }
})

it('sends no change when the console refuses a stale version, and says to read it again', async () => {
  const { ctx, client } = await setup({ who: 'owner' })
  client.prepare.mockRejectedValueOnce(new MuseConsoleError('conflict'))
  const outcome = text(await run(ctx, 'muse_console_change', { do: 'feedback.handle' }))
  expect(outcome).toContain('failed')
  expect(outcome).toContain('conflict')
  expect(outcome).toContain('重新读一遍')
  expect(client.commit).not.toHaveBeenCalled()
})

it('refuses a change only the person may approve when the owner\'s schedule asks', async () => {
  const { ctx, client } = await setup({ who: 'account', role: 'owner' })
  client.prepare.mockResolvedValueOnce({ state: 'prepared', token: 'plan-1', ability: 'quota.set_person',
    card: '把额度调到 ¥2,000', expiresInMs: 600_000, ownerOnly: true } as never)
  const outcome = text(await run(ctx, 'muse_console_change', { do: 'quota.set_person' }))
  expect(outcome).toContain('refused')
  expect(outcome).toContain('审批卡')
  expect(client.commit).not.toHaveBeenCalled()
})

it('refuses a change where DS Bot cannot say who asked', async () => {
  const { ctx, client, ask } = await setup()
  expect(text(await run(ctx, 'muse_console_change', { do: 'feedback.handle' }))).toContain('refused')
  expect(ask).not.toHaveBeenCalled()
  expect(client.prepare).not.toHaveBeenCalled()
})

it('words the console\'s failures for the person and never retries', async () => {
  const { ctx, client } = await setup({ who: 'owner' })
  client.commit.mockRejectedValueOnce(new MuseConsoleError('conflict', 'conflict'))
  const outcome = text(await run(ctx, 'muse_console_change', { do: 'feedback.handle' }))
  expect(outcome).toContain('"code":"conflict"')
  expect(outcome).toContain('已经被别人改过')
  expect(client.commit).toHaveBeenCalledTimes(1)
})
