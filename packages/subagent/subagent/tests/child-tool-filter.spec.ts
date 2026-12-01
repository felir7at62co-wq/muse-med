/**
 * A child's declared tool restriction hides the named tools from its first
 * request and comes back with the descriptor after a cold resume.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import * as SubagentSpawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import SubagentRuntime, { foldSubagentDescriptor } from '../src/index.ts'
import type { SubagentToolRestriction } from '../src/index.ts'
import { mountWorkingDirectoryFixture } from './working-directory-fixture.ts'
import { TestSessionQuery } from './test-session-query.ts'
import { loadStoredSession } from './persistence-helpers.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  const errors: unknown[] = []
  for (const cleanup of cleanups.splice(0)) {
    try { await cleanup() } catch (error) { errors.push(error) }
  }
  if (errors.length === 1) throw errors[0]
  if (errors.length > 1) throw new AggregateError(errors, 'temp-root cleanup failed')
})

/** Minimal registered tool whose schema reaches the model. */
function tool(name: string): ToolDefinition {
  return defineTool({
    name,
    description: `tool ${name}`,
    parameters: {},
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    execute: () => Promise.resolve(`ran:${name}`),
  })
}

/** Boot the continuable stack with two global tools and a scripted child model. */
async function setup(script: ConstructorParameters<typeof MockAdapter>[0]) {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  const root = mkdtempSync(join(tmpdir(), 'dsh-subagent-tool-filter-'))
  await ctx.plugin(JsonlSessionPersistence, { root })
  await ctx.plugin(AgentLoop, { agents: [] })
  await ctx.plugin(TestSessionQuery)
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(SubagentSpawn, { providerName: 'spawn' })
  cleanups.push(async () => {
    await ctx.fiber.dispose()
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  })
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  ctx.tools.register(tool('bash'))
  ctx.tools.register(tool('read'))
  const parent = await ctx.agentLoop.create(SessionId('parent'), { provider: 'mock', model: 'mock' })
  return { ctx, adapter, parent, persistence: ctx.sessionPersistence }
}

const signal = new AbortController().signal

/** One local child request with an optional tool restriction. */
function startSpec(parent: Agent, toolFilter?: SubagentToolRestriction) {
  return {
    provider: 'spawn',
    label: 'child task',
    prompt: [{ type: 'text' as const, text: 'child task' }],
    parent,
    ...toolFilter === undefined ? {} : { toolFilter },
  }
}

/** Wait until the runtime released the child Agent after settlement. */
async function waitDetached(ctx: Context, childId: SessionId): Promise<void> {
  await vi.waitFor(() => { expect(ctx.agents.get(childId)).toBeUndefined() }, { timeout: 5_000 })
}

/** Model-visible tool names in one recorded request. */
function requestTools(adapter: MockAdapter, index: number): string[] {
  return (adapter.requests[index]?.tools ?? []).map(tool => tool.name)
}

describe('a declared child tool restriction', () => {
  it('hides the denied tool from the first request and records the restriction', async () => {
    const { ctx, adapter, parent, persistence } = await setup([textResponse('child done')])
    const started = await ctx.subagents.startActivation({
      ...startSpec(parent, { deny: ['bash'] }),
      signal,
      delivery: 'parent',
    })
    try {
      await waitDetached(ctx, started.childId)
      expect(requestTools(adapter, 0)).toEqual(['read'])
      const loaded = await loadStoredSession(persistence, started.childId)
      expect(foldSubagentDescriptor(loaded.events)).toMatchObject({
        mode: 'continuable',
        toolFilter: { deny: ['bash'] },
      })
    } finally {
      await started.dispose().catch(() => undefined)
    }
  })

  it('reapplies the recorded restriction when a settled child resumes cold', async () => {
    const { ctx, adapter, parent } = await setup([textResponse('first'), textResponse('after resume')])
    // Caller delivery keeps the completion notice off the parent, so every
    // recorded request belongs to the child under test.
    const started = await ctx.subagents.startActivation({
      ...startSpec(parent, { deny: ['bash'] }),
      signal,
      delivery: 'caller',
    })
    await waitDetached(ctx, started.childId)

    await ctx.subagents.sendMessage(parent, started.childId, [{ type: 'text', text: 'continue' }], { signal })
    await vi.waitFor(() => { expect(adapter.requests.length).toBeGreaterThanOrEqual(2) }, { timeout: 5_000 })
    await waitDetached(ctx, started.childId)

    expect(requestTools(adapter, 1)).toEqual(['read'])
  })

  it('leaves the inherited tool surface unchanged without a restriction', async () => {
    const { ctx, adapter, parent } = await setup([textResponse('child done')])
    const started = await ctx.subagents.startActivation({ ...startSpec(parent), signal, delivery: 'parent' })
    await waitDetached(ctx, started.childId)

    expect(requestTools(adapter, 0).sort()).toEqual(['bash', 'read'])
  })

  it('rejects a restriction for a provider that runs the child outside this process', async () => {
    const { ctx, parent } = await setup([])
    const dispose = ctx.subagents.registerProvider({
      name: 'remote',
      capabilities: { agentOptions: false, agentPreset: false, outputSchema: false, depthLimit: false },
      inheritsParentContext: false,
      start: () => Promise.reject(new Error('the remote start must not run')),
    })
    try {
      await expect(ctx.subagents.startActivation({
        ...startSpec(parent, { deny: ['bash'] }),
        provider: 'remote',
        signal,
        delivery: 'parent',
      })).rejects.toMatchObject({ code: 'UNSUPPORTED_CAPABILITY' })
    } finally {
      dispose()
    }
  })
})
