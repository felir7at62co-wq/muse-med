/** A tool's blocking wait ends on a user message for its own agent, or on input of a kind the tool lists, and on nothing else. */
import { Context } from '@deepseek-ai/cordis'
import { expect, it, vi } from 'vitest'
import { emitAgentEvent } from '@deepseek-ai/dsh-agent'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { releaseOnUserMessage } from '../src/user-message-release.ts'

/** The inbox fields the release reads, on an otherwise empty agent subject. */
function fakeAgent(): { agent: Agent; insert: (ctx: Context, message: UserMessage) => void } {
  const inbox: { nextStep: readonly UserMessage[] } = { nextStep: [] }
  const agent = { inbox } as Agent
  return { agent, insert: (ctx, message) => {
    inbox.nextStep = [...inbox.nextStep, message]
    emitAgentEvent(ctx, agent, 'agent/inbox/inserted', { message })
  } }
}

const user = (text: string): UserMessage => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
const notice = (text: string): UserMessage => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'tool-registry' } })

it('releases once when a user message is inserted for the waiting agent', async () => {
  const ctx = new Context()
  try {
    const { agent, insert } = fakeAgent()
    const onRelease = vi.fn()
    using release = releaseOnUserMessage(ctx, agent, onRelease)
    expect(release.signal.aborted).toBe(false)
    insert(ctx, user('are you there?'))
    expect(release.signal.aborted).toBe(true)
    insert(ctx, user('second message'))
    expect(onRelease).toHaveBeenCalledOnce()
  } finally { await ctx.fiber.dispose() }
})

it('releases at once when a user message is already pending', async () => {
  const ctx = new Context()
  try {
    const { agent, insert } = fakeAgent()
    insert(ctx, user('sent before the wait'))
    const onRelease = vi.fn()
    using release = releaseOnUserMessage(ctx, agent, onRelease)
    expect(release.signal.aborted).toBe(true)
    expect(onRelease).toHaveBeenCalledOnce()
  } finally { await ctx.fiber.dispose() }
})

it('keeps waiting for notices and for another agent\'s user message', async () => {
  const ctx = new Context()
  try {
    const waiting = fakeAgent(), other = fakeAgent()
    using release = releaseOnUserMessage(ctx, waiting.agent)
    waiting.insert(ctx, notice('background job finished'))
    other.insert(ctx, user('message for someone else'))
    expect(release.signal.aborted).toBe(false)
  } finally { await ctx.fiber.dispose() }
})

it('also releases on a listed source kind and reports which kind released it', async () => {
  const ctx = new Context()
  try {
    const { agent, insert } = fakeAgent()
    const onRelease = vi.fn()
    using release = releaseOnUserMessage(ctx, agent, onRelease, ['tool-registry'])
    insert(ctx, notice('a child finished'))
    expect(release.signal.aborted).toBe(true)
    expect(onRelease).toHaveBeenCalledExactlyOnceWith('tool-registry')
  } finally { await ctx.fiber.dispose() }
})

it('names the user when a user message and a listed kind are pending together', async () => {
  const ctx = new Context()
  try {
    const { agent, insert } = fakeAgent()
    insert(ctx, notice('a child finished'))
    insert(ctx, user('and a question'))
    const onRelease = vi.fn()
    using release = releaseOnUserMessage(ctx, agent, onRelease, ['tool-registry'])
    expect(release.signal.aborted).toBe(true)
    expect(onRelease).toHaveBeenCalledExactlyOnceWith('user')
  } finally { await ctx.fiber.dispose() }
})

it('never releases an execution without an agent', async () => {
  const ctx = new Context()
  try {
    const { agent, insert } = fakeAgent()
    using release = releaseOnUserMessage(ctx, undefined)
    insert(ctx, user('nobody is waiting on this agent'))
    expect(agent.inbox.nextStep).toHaveLength(1)
    expect(release.signal.aborted).toBe(false)
  } finally { await ctx.fiber.dispose() }
})

it('stops listening after disposal and after its plugin scope is disposed', async () => {
  const ctx = new Context()
  try {
    const { agent, insert } = fakeAgent()
    const disposed = releaseOnUserMessage(ctx, agent)
    disposed[Symbol.dispose]()
    const fiber = ctx.plugin(() => {})
    const scoped = releaseOnUserMessage(fiber.ctx, agent)
    await fiber.dispose()
    insert(ctx, user('after the wait ended'))
    expect(disposed.signal.aborted).toBe(false)
    expect(scoped.signal.aborted).toBe(false)
  } finally { await ctx.fiber.dispose() }
})
