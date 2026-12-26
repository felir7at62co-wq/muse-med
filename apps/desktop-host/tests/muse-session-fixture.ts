/** Private keyless Muse CLI Host with an empty test preset and no provider until its caller mounts one. */
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Group from '@deepseek-ai/cordis-plugin-group'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import AgentPresets from '@deepseek-ai/dsh-agent-preset-registry'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionTitle from '@deepseek-ai/dsh-session-title'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import Approval from '@deepseek-ai/dsh-user-approval'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import { expect, onTestFinished, vi } from 'vitest'
import { createSessionTestController } from '../../../packages/api/session-controller/tests/test-remote.ts'

/**
 * Mount the native Session path with local storage and dispose all test state when the case ends.
 * @param mode - Effective sandbox mode, workspace-write unless testing the elevated-policy refusal.
 * @param selection - Local adapter route for new Sessions. Defaults to mock/standard.
 * @returns Live fixture, private workspace and a spy on attempts to change profile defaults.
 */
export async function museSessionFixture(
  mode: 'workspace-write' | 'danger-full-access' = 'workspace-write',
  selection: { provider: string; model: string } = { provider: 'mock', model: 'standard' },
): Promise<{ ctx: Context; cwd: string; preset: string; saveDefaultModelSelection: () => void }> {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'muse-cli-turn-')))
  const ctx = new Context()
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected network'))
  onTestFinished(async () => {
    try {
      await ctx.fiber.dispose()
      expect(network).not.toHaveBeenCalled()
    } finally {
      network.mockRestore()
      await rm(cwd, { recursive: true, force: true })
    }
  })
  await ctx.plugin(Loader)
  ctx.loader.builtins.group = Group
  await mountAgentLoopTestDependencies(ctx, { systemPrompt: { includeRuntimeContext: false } })
  await ctx.plugin(LocalFileSystem, { cwd })
  await ctx.plugin(WorkingDirectory)
  await ctx.plugin(JsonlPersistence, { root: join(cwd, 'sessions'), compression: 'none' })
  await ctx.plugin(AgentLoop, { agents: [], durableInboxClaims: true })
  await ctx.plugin(Storage)
  await ctx.plugin(JsonStorage, { root: join(cwd, 'state') })
  await ctx.plugin(StorageDomain, { backend: 'json' })
  await ctx.plugin(WorkspaceRegistry)
  await ctx.plugin(Approval, { policy: 'ask' })
  await ctx.plugin(SandboxPolicy, { mode, workspaceRoot: cwd })
  await ctx.plugin(SessionTitle, { fallbackMaxWords: 5, fallbackMaxBytes: 40, maxTitleBytes: 40 })
  const saveDefaultModelSelection = vi.fn()
  await createSessionTestController(ctx, {
    cwd, defaultModelSelection: () => ({ ...selection }), saveDefaultModelSelection,
  })
  const preset = 'muse-test'
  await ctx.plugin(AgentPresets, { default: preset })
  const unregister = await ctx.agentPresets.register({ id: preset, plugins: [] })
  ctx.effect(() => unregister)
  return { ctx, cwd, preset, saveDefaultModelSelection }
}
