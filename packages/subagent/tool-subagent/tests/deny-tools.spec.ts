/**
 * `denyTools` hides the configured tools from every delegated child and
 * records the same restriction in the child descriptor.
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
import SubagentRuntime, { foldSubagentDescriptor } from '@deepseek-ai/dsh-subagent'
import type { SubagentRunInfo } from '@deepseek-ai/dsh-subagent'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { mountWorkingDirectoryFixture } from '../../subagent/tests/working-directory-fixture.ts'
import * as tool from '../src/index.ts'
import type { Config } from '../src/index.ts'
import * as mock from './scripted-provider.ts'
import { callSubagent, text } from './harness.ts'

const contexts: Context[] = []
const roots: string[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

/** Minimal global tool whose schema reaches the child model. */
function toolDefinition(name: string): ToolDefinition {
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

/** Mount the real local delegation stack around one tool configuration. */
async function setup(config: Config, script: ConstructorParameters<typeof MockAdapter>[0]) {
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  const root = mkdtempSync(join(tmpdir(), 'dsh-tool-subagent-deny-tools-'))
  roots.push(root)
  await ctx.plugin(JsonlSessionPersistence, { root })
  await ctx.plugin(AgentLoop, { agents: [] })
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime)
  await ctx.plugin(Spawn, { providerName: 'spawn' })
  ctx.tools.register(toolDefinition('bash'))
  ctx.tools.register(toolDefinition('read'))
  const adapter = new MockAdapter(script)
  ctx.llm.registerAdapter(['mock'], adapter)
  const parent = await ctx.agentLoop.create(SessionId('parent'), { provider: 'mock', model: 'mock' })
  await ctx.plugin(tool, config)
  return { ctx, adapter, parent }
}

/** Dispatch one child through the model-facing tool and return its published run. */
async function delegate(ctx: Context, parent: Agent): Promise<SubagentRunInfo> {
  const starts: SubagentRunInfo[] = []
  ctx.on('subagent/start', info => void starts.push(info))
  const result = await callSubagent(ctx, { description: 'deny check', prompt: 'do the delegated work' }, { agent: parent })
  expect(text(result)).toContain('started subagent')
  return await vi.waitFor(() => {
    expect(starts).toHaveLength(1)
    const child = ctx.agents.get(starts[0]!.id)
    expect(child).toBeDefined()
    return starts[0]!
  })
}

/** Model-visible tool names in one recorded request. */
function requestTools(adapter: MockAdapter, index: number): string[] {
  return (adapter.requests[index]?.tools ?? []).map(definition => definition.name)
}

describe('tool-subagent denyTools', () => {
  it.each([{ denyTools: [] }, { denyTools: [''] }])('rejects an empty restriction in a direct application (%j)', async ({ denyTools }) => {
    const ctx = new Context()
    contexts.push(ctx)
    await expect(tool.apply(ctx, { provider: 'spawn', denyTools })).rejects.toThrow('denyTools must name at least one non-empty tool')
  })

  it('hides a configured tool from the child and records the restriction in its descriptor', async () => {
    const { ctx, adapter, parent } = await setup({ provider: 'spawn', denyTools: ['bash'] }, [textResponse('child done')])

    const started = await delegate(ctx, parent)
    const child = ctx.agents.get(started.id)!
    await vi.waitFor(() => {
      expect(foldSubagentDescriptor(child.session.snapshotEvents())).toMatchObject({ toolFilter: { deny: ['bash'] } })
    })
    await ctx.subagents.waitForTreeWork(parent)

    expect(requestTools(adapter, 0).sort()).toEqual(['read', 'subagent'])
  })

  it('leaves the child tool surface unchanged when no tool is denied', async () => {
    const { ctx, adapter, parent } = await setup({ provider: 'spawn' }, [textResponse('child done')])

    await delegate(ctx, parent)
    await ctx.subagents.waitForTreeWork(parent)

    expect(requestTools(adapter, 0).sort()).toEqual(['bash', 'read', 'subagent'])
  })

  it('fails the delegation when a denied name is not a registered tool', async () => {
    const { ctx, parent } = await setup({ provider: 'spawn', denyTools: ['ghost'] }, [])

    const result = await callSubagent(ctx, { description: 'deny check', prompt: 'do the delegated work' }, { agent: parent })

    expect(result.isError).toBe(true)
    expect(text(result)).toContain('ghost')
  })

  it('rejects denyTools at mount for a provider that cannot restrict the child scope', async () => {
    const ctx = new Context()
    contexts.push(ctx)
    await mountAgentLoopTestDependencies(ctx)
    await mountWorkingDirectoryFixture(ctx)
    await ctx.plugin(SubagentRuntime)
    await mock.mountScriptedProvider(ctx, { name: 'remote' })

    await expect(ctx.plugin(tool, { provider: 'remote', denyTools: ['bash'] }))
      .rejects.toThrow(/denyTools.*in-process/)
  })
})
