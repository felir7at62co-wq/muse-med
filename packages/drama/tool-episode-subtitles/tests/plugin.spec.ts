/** Subtitle tool registration and interpreter selection for supported deployment layouts. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { MuseAccountService } from '@deepseek-ai/dsh-muse-account'
import LocalSubprocess from '@deepseek-ai/dsh-subprocess-local'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { resolvePrimaryRuntime } from '@deepseek-ai/dsh-tool-workspace-dependencies'
import Tools from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as subtitles from '../src/index.ts'
import { pythonRules } from '../src/rules.ts'

vi.mock('../src/rules.ts', async (original) => {
  const rules = await original<typeof import('../src/rules.ts')>()
  return { ...rules, pythonRules: vi.fn(rules.pythonRules) }
})
vi.mock('@deepseek-ai/dsh-tool-workspace-dependencies', async original => ({
  ...await original<typeof import('@deepseek-ai/dsh-tool-workspace-dependencies')>(), resolvePrimaryRuntime: vi.fn(),
}))

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'muse-subtitles-plugin-'))
  const ctx = new Context()
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() }
    finally { await rm(root, { recursive: true, force: true }) }
  })
  vi.mocked(pythonRules).mockClear()
  vi.mocked(resolvePrimaryRuntime).mockReset()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Tools)
  await ctx.plugin(LocalSubprocess)
  await ctx.plugin(NativeToolExecutor)
  const signedOut = async () => ({ state: 'signed-out' as const })
  const unused = async () => { throw new Error('The account operation is unused by this fixture') }
  await ctx.plugin(MuseAccountService, {
    controller: { status: signedOut, logout: signedOut, login: unused, details: unused, usage: unused },
  })
  return { ctx, root }
}

async function configuredPython() {
  const settings = vi.mocked(pythonRules).mock.calls.at(-1)?.[0]
  if (settings === undefined) throw new Error('The tool did not configure subtitle rules')
  return await settings.python()
}

it('requires a configured interpreter or primary runtime when mounting the tool', async () => {
  const { ctx } = await setup()
  expect(() => { subtitles.apply(ctx, {}) }).toThrow('needs source (bundled runtime) or pythonPath')
})

it('prefers an explicit interpreter, registers the tool and returns a blocked episode through the executor', async () => {
  const { ctx, root } = await setup()
  const pythonPath = join(root, 'rules-python')
  const fiber = ctx.plugin(subtitles, { source: join(root, 'bundled-runtime'), pythonPath })
  await fiber.await()
  await expect(configuredPython()).resolves.toBe(pythonPath)
  expect(resolvePrimaryRuntime).not.toHaveBeenCalled()
  const result = await executeModelToolFixture(ctx, { name: 'episode_subtitles', callId: ToolCallId('subtitles-missing-package'),
    signal: new AbortController().signal, arguments: { source: 'local', project: root, episodes: [1] } })
  expect(result).toMatchObject({ isError: false, value: { status: 'blocked', blocked: [{ episode: 1, reason: 'package_missing' }] } })
  expect(result.content[0]).toMatchObject({ type: 'text', text: JSON.stringify(result.value) })
  await fiber.dispose()
  expect(ctx.tools.get('episode_subtitles')).toBeUndefined()
})

it.each(['win32', 'linux'] as const)('finds the bundled %s interpreter', async (platform) => {
  const { ctx, root } = await setup()
  const source = join(root, 'runtime')
  const resolved = join(source, 'bin', 'python3')
  vi.mocked(resolvePrimaryRuntime).mockResolvedValue({ python: resolved, pythonPackages: join(source, 'packages'), pythonDistributions: {} })
  await ctx.plugin(subtitles, { source })
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  if (descriptor === undefined) throw new Error('process.platform is unavailable')
  try {
    Object.defineProperty(process, 'platform', { ...descriptor, value: platform })
    const expected = platform === 'win32' ? join(dirname(source), 'media', 'python', 'python.exe') : resolved
    await expect(configuredPython()).resolves.toBe(expected)
  } finally { Object.defineProperty(process, 'platform', descriptor) }
  if (platform === 'win32') expect(resolvePrimaryRuntime).not.toHaveBeenCalled()
  else expect(resolvePrimaryRuntime).toHaveBeenCalledExactlyOnceWith(source)
})
