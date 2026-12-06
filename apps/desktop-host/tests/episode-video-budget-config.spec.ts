/** The final Desktop product layer owns the optional native episode budget action. */
import { Context } from '@deepseek-ai/cordis'
import { interpolate } from '@deepseek-ai/cordis-plugin-loader'
import { composeEntries, loadOverlayPatches, readProfilePatches, type Profile, type ProfileContext } from '@deepseek-ai/dsh-app-boot'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools from '@deepseek-ai/dsh-tools'
import * as Jubian from '@deepseek-ai/dsh-tool-jubian'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MemoryCredentials } from '../../../packages/credentials/credentials/tests/memory.ts'

it.each([undefined, '0', 'true', '1'])('registers the episode budget action only for launch opt-in %s', async (value) => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-episode-budget-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  vi.stubEnv('MUSE_EPISODE_VIDEO_BUDGET', value)
  vi.stubEnv('DSH_HOME', root)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No provider requests during registration'))
  onTestFinished(() => { fetch.mockRestore() })
  const enabled = value === '1'
  const defaultsPath = join(import.meta.dirname, '../config/defaults.cordis.patch.yml')
  const defaults = loadOverlayPatches('muse-med', defaultsPath)
  const product = loadOverlayPatches('muse-med', join(import.meta.dirname, '../config/desktop.cordis.patch.yml'))
  const profile: Profile = {
    name: 'desktop', dir: root, patchPath: join(root, 'profile.patch.yml'), skippedBundles: [],
    layers: [{ packageName: 'desktop-defaults', packageDir: root, patchPaths: [defaultsPath], patches: defaults }],
    patches: [{ id: 'tool-jubian', config: { episodeVideoBudget: !enabled } }],
  }
  // Both editable layers precede insertion of the product-owned tool row.
  await writeFile(join(root, 'cordis.patch.yml'), JSON.stringify([
    { id: 'tool-jubian', config: { episodeVideoBudget: !enabled } },
    { id: 'muse-session-coordinator', config: { unattended: true, maxWorkers: 1 } },
  ]))
  const context: ProfileContext = {
    name: 'desktop', dir: root, patchPath: profile.patchPath, installAnchor: join(root, 'package.json'),
    cwd: root, home: root, startedBundles: ['desktop-defaults'], overlays: [], telemetryDisabledEnv: undefined,
  }
  const before = composeEntries([readProfilePatches('muse-med', context, profile)])
  expect(before.some(row => row.id === 'tool-jubian')).toBe(false)
  const rows = composeEntries([readProfilePatches('muse-med', { ...context, overlays: product }, profile)])
  const jubian = rows.filter(row => row.id === 'tool-jubian')
  expect(jubian).toHaveLength(1)
  expect(jubian[0]?.name).toBe('@deepseek-ai/dsh-tool-jubian')
  expect(rows.find(row => row.id === 'muse-session-coordinator')).toEqual(before.find(row => row.id === 'muse-session-coordinator'))
  expect(rows.find(row => row.id === 'muse-session-coordinator')?.config).toMatchObject({ unattended: true, maxWorkers: 1 })

  const ctx = new Context()
  try {
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(Tools)
    await ctx.plugin(MemoryCredentials)
    const credentials = vi.spyOn(ctx.credentials, 'resolve')
    const config = interpolate(ctx, jubian[0]?.config) as Jubian.Config
    expect(config.episodeVideoBudget === true).toBe(enabled)
    expect(config).toMatchObject({ mediaKitPostprocess: true, videoRecoverySettings: true, sessionVideoSelection: true })
    await ctx.plugin(Jubian, { ...config, ledgerRoot: join(root, 'ledger'), generationWatchRoot: join(root, 'watches'), workspaceSecrets: false })
    const budget = ctx.tools.get('jubian_budget')
    expect(budget?.parameters).toMatchObject({ properties: { action: { enum: [
      'read', 'update', 'update_upscale_batch', 'refresh_upscale_batch', ...(enabled ? ['update_episode_video'] : []),
    ] } } })
    if (enabled) expect(budget?.parameters.properties).toHaveProperty('episode_ids')
    else expect(budget?.parameters.properties).not.toHaveProperty('episode_ids')
    expect(fetch).not.toHaveBeenCalled()
    expect(credentials).not.toHaveBeenCalled()
  } finally {
    await ctx.fiber.dispose()
  }
})
