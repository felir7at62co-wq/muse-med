/** Offline CLI inspection against real preset scopes, local skill registrations and synthetic profile settings. */
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Approval from '@deepseek-ai/dsh-user-approval'
import z from '@deepseek-ai/schemastery'
import { expect, it, onTestFinished, vi } from 'vitest'
import { contribution, declare, harness, plugin } from '../../../packages/preset/agent-preset-registry/tests/harness.ts'
import { configurationFixture } from '../../../packages/settings/settings/tests/configuration-fixture.ts'
import { inspectMuse } from '../src/muse-inspect.ts'
import { inspectConfiguration } from '../src/muse-inventory.ts'

const request = { cwd: '/private/workspace', preset: 'read', localSkillSourcesOnly: true }

async function profile() {
  const ctx = await harness({ default: request.preset, selectablePresets: [request.preset] })
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SkillRegistry)
  await declare(ctx, contribution(request.preset))
  await declare(ctx, contribution('other'))
  return ctx
}

async function overlays(profilePatch?: string, homePatch?: string) {
  const home = await mkdtemp(join(tmpdir(), 'cli-inventory-'))
  onTestFinished(async () => { await rm(home, { recursive: true, force: true }) })
  if (profilePatch !== undefined) {
    const folder = join(home, 'profiles', 'muse')
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'cordis.patch.yml'), profilePatch)
  }
  if (homePatch !== undefined) await writeFile(join(home, 'cordis.patch.yml'), homePatch)
  return home
}

it('shows the selected preset and inherited tools without running a condition, creating an Agent or touching a sibling preset', async () => {
  const ctx = await profile()
  const when = vi.fn(async () => true)
  const execute = vi.fn(async () => [])
  ctx.effect(() => ctx.tools.register(defineContentToolFixture({
    name: 'optional', description: 'private description', parameters: {}, execute,
  }), { when }))
  const result = await inspectMuse(ctx, { ...request, kind: 'tools' })
  expect(result).toMatchObject({ ok: true, data: { preset: 'read', tools: [
    { name: 'optional', conditional: true }, { name: 'read', conditional: false },
  ] } })
  expect(when).not.toHaveBeenCalled()
  expect(execute).not.toHaveBeenCalled()
  expect(JSON.stringify(result)).not.toContain('private')
  expect(ctx.agents.list()).toHaveLength(0)
  expect(ctx.sessions.list()).toHaveLength(0)
})

it('refuses a recovery-only or unavailable preset instead of reporting global tools', async () => {
  const ctx = await profile()
  for (const preset of ['other', '/private/secret']) {
    const result = await inspectMuse(ctx, { ...request, kind: 'tools', preset })
    expect(result).toMatchObject({ ok: false, data: { reason: 'unavailable-preset' } })
    expect(JSON.stringify(result)).not.toContain(preset)
  }
})

it('identifies a pending preset entry without leaking plugin paths or registry diagnostics', async () => {
  const ctx = await harness()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await declare(ctx, { id: 'inactive', plugins: [{ id: 'missing-service', name: plugin('needs-missing') }] })
  const result = await inspectMuse(ctx, { ...request, kind: 'doctor', preset: 'inactive' })
  expect(result).toMatchObject({ ok: false, data: { reason: 'broken-preset', inactive: ['missing-service'] } })
  expect(JSON.stringify(result)).not.toMatch(/file:|serviceThatDoesNotExist/u)
})

it('does not pass private provider failures to the terminal or JSON stream', async () => {
  const ctx = await profile()
  vi.spyOn(ctx.llm, 'listProviders').mockImplementationOnce(() => { throw new Error('/private/provider') })
  const result = await inspectMuse(ctx, { ...request, kind: 'models' })
  expect(result).toMatchObject({ ok: false, data: { reason: 'inspection-failed' } })
  expect(JSON.stringify(result)).not.toContain('private')
})

it('reports local invocation permissions in the selected workspace without loading a skill', async () => {
  const ctx = await profile()
  const get = vi.fn()
  const list = vi.fn(async () => [{
    name: 'office', provider: 'fixture', source: 'bundled', rank: 10, locator: 'private locator',
    path: '/private/office', description: 'private description', invocation: { modelInvocable: false, userInvocable: true },
  }])
  ctx.skills.registerProvider(() => ({ name: 'fixture', get, list }))
  const result = await inspectMuse(ctx, { ...request, kind: 'skills' })
  expect(list).toHaveBeenCalledWith(expect.objectContaining({ cwd: request.cwd }))
  expect(get).not.toHaveBeenCalled()
  expect(result).toMatchObject({ ok: true, data: { status: 'complete', companyCatalog: 'unchecked', skills: [
    { name: 'office', source: 'bundled', modelInvocable: false, userInvocable: true },
  ] } })
  expect(JSON.stringify(result)).not.toContain('private')
})

it('skips all providers unless the launcher has isolated the local skill catalog', async () => {
  const ctx = await profile()
  const list = vi.fn(async () => [])
  ctx.skills.registerProvider(() => ({ name: 'company-knowledge', list, get: vi.fn() }))
  const result = await inspectMuse(ctx, { ...request, kind: 'skills', localSkillSourcesOnly: undefined })
  expect(list).not.toHaveBeenCalled()
  expect(result).toMatchObject({ ok: false, data: { status: 'unchecked', skills: null } })
})

it('distinguishes an incomplete discovery and a failed snapshot from a confirmed empty catalog', async () => {
  const ctx = await profile()
  expect(await inspectMuse(ctx, { ...request, kind: 'skills' })).toMatchObject({ ok: true, data: { status: 'complete', skills: [] } })
  const remove = ctx.skills.registerProvider(() => ({ name: 'partial',
    list: async () => ({ candidates: [], complete: false }), get: vi.fn(),
  }))
  expect(await inspectMuse(ctx, { ...request, kind: 'skills' })).toMatchObject({ ok: false, data: { status: 'partial', skills: [] } })
  remove()
  vi.spyOn(ctx.skills, 'snapshot').mockRejectedValueOnce(new Error('private provider failure'))
  const failed = await inspectMuse(ctx, { ...request, kind: 'skills' })
  expect(failed).toMatchObject({ ok: false, data: { status: 'failed', skills: null } })
  expect(JSON.stringify(failed)).not.toContain('private')
})

it('keeps configured model IDs separate from default selection and credential-gated discovery', async () => {
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'config-editor', name: 'cordis:editor' }, { id: 'settings', name: 'cordis:settings' },
    { id: 'llm', name: 'cordis:llm' },
    { id: 'agent-default-model', name: 'cordis:model', config: { provider: 'demo', model: 'example' } },
    { id: 'local-models', name: 'cordis:probe', config: { models: [{ id: 'configured' }, { id: 'local' }], secret: 'private' } },
  ], schema: z.object({
    secret: z.string().role('secret').volatile(), models: z.array(z.object({ id: z.string().required() })).volatile(),
  }), builtins: { llm: LlmRuntime } })
  ctx.llm.registerConfigurableProviders([{ provider: 'demo', displayName: 'private', settingsNs: 'local-models', settingsPath: [] }])
  const discover = vi.spyOn(ctx.llm, 'listModels')
  const result = await inspectMuse(ctx, { ...request, kind: 'models', models: [{ provider: 'demo', model: 'configured' }] })
  expect(result).toMatchObject({ ok: true, data: {
    default: { provider: 'demo', model: 'example' }, models: [{ provider: 'demo', model: 'configured' }, { provider: 'demo', model: 'local' }],
    providers: [], accountCatalog: 'unchecked',
  } })
  expect(discover).not.toHaveBeenCalled()
  expect(JSON.stringify(result)).not.toContain('private')
})

it('distinguishes unchecked MCP configuration from zero connections and excludes arguments, URLs and terminal escapes', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  expect(await inspectMuse(ctx, { ...request, kind: 'mcp' })).toMatchObject({ ok: false, data: { reason: 'mcp-unchecked' } })
  expect(await inspectMuse(ctx, { ...request, kind: 'mcp', mcpServers: [] })).toMatchObject({ ok: true, data: { servers: [] } })
  const mcpServers = [
    { name: 'local', enabled: true, args: ['private'] },
    { name: '/private/entry', enabled: false },
    { name: 'https://private', enabled: true },
    { name: '\u001b[2Jprivate', enabled: true },
  ]
  const result = await inspectMuse(ctx, { ...request, kind: 'mcp', mcpServers })
  expect(result).toMatchObject({ ok: true, data: { servers: [
    { name: 'local', enabled: true, connection: 'unchecked' }, { enabled: false }, { enabled: true }, { enabled: true },
  ] } })
  expect(JSON.stringify(result)).not.toContain('private')
})

it('reports missing session services and tools while keeping local login observations separate from account verification', async () => {
  const ctx = await profile()
  const marker = fileURLToPath(import.meta.url)
  const found = await inspectMuse(ctx, { ...request, kind: 'doctor', sessionFile: marker })
  expect(found).toMatchObject({ ok: false, data: {
    preset: 'read',
    missingTools: ['write', 'skill'], account: 'present', dialogue: 'account', tools: 1, policySupported: false,
    skills: { status: 'complete', count: 0, companyCatalog: 'unchecked' },
  } })
  expect(found.data).toHaveProperty('missingServices', expect.arrayContaining(['sessionController', 'workspaceRegistry']))
  expect(JSON.stringify(found)).not.toContain(marker)
  await ctx.plugin(Approval, { policy: 'ask' })
  await ctx.plugin(SandboxPolicy, { mode: 'read-only', workspaceRoot: request.cwd })
  const absent = await inspectMuse(ctx, { ...request, kind: 'doctor', sessionFile: marker + '.absent' })
  expect(absent.data).toMatchObject({ account: 'absent', policySupported: true })
  const empty = await inspectMuse(ctx, { ...request, kind: 'doctor', sessionFile: marker + '.absent',
    models: [], defaultModel: undefined, mcpServers: [], primaryAvailable: false })
  expect(empty.data).toMatchObject({ dialogue: 'missing', primaryRuntime: 'missing' })
  expect(empty.lines.join(' ')).toContain('配置独立的 CLI 模型')
})

it('checks native persistence and inbox projection services needed for cold resume', async () => {
  const ctx = await profile()
  const isolated = ctx.isolate('sessions').isolate('sessionProjections')
  const result = await inspectMuse(isolated, { ...request, kind: 'doctor' })
  expect(result.ok).toBe(false)
  expect(result.data).toHaveProperty('missingServices', expect.arrayContaining(['sessions', 'sessionProjections', 'sessionPersistence']))
})

it('composes profile, home and Muse overlays in order and emits only literal IDs and enablement', async () => {
  const home = await overlays(`
- id: agent-default-model
  config: { provider: obsolete, model: initial }
- id: llm-pi-ai
  config: { providers: { obsolete: { models: [{ id: initial }] } } }
- id: llm-deepseek
  config: { models: [{ id: local-model }], apiKeyEnv: PRIVATE_NAME }
- id: mcp-manager
  config:
    servers:
      retired: { transport: stdio, command: private }
- insert:
    - id: panel-mcp-demo
      name: '@deepseek-ai/dsh-mcp-client'
      config: { serverName: example, transport: stdio, command: private, args: [private] }
`, `
- id: agent-default-model
  config: { provider: demo, model: saved }
- id: llm-pi-ai
  config:
    providers:
      demo:
        apiKeyEnv: !!js "'PRIVATE_NAME'"
        models: [{ id: saved, name: private }]
- id: panel-mcp-demo
  disabled: true
- insert:
    - name: '@deepseek-ai/dsh-mcp-client'
      config: { serverName: extra, transport: streamable-http, url: "https://private.invalid/mcp", headers: { token: private } }
`)
  const report = inspectConfiguration(home)
  expect(report).toEqual({
    defaultModel: { provider: 'demo', model: 'saved' },
    models: [{ provider: 'demo', model: 'saved' }, { provider: 'deepseek-official', model: 'local-model' }],
    mcpServers: [{ name: 'retired', enabled: false }, { name: 'example', enabled: false }, { name: 'extra', enabled: true }],
  })
  const ctx = await profile()
  const models = await inspectMuse(ctx, { ...request, ...report, kind: 'models' })
  expect(models).toMatchObject({ ok: true, data: { source: 'profile', default: report.defaultModel, models: report.models } })
  const mcp = await inspectMuse(ctx, { ...request, ...report, kind: 'mcp' })
  expect(mcp).toMatchObject({ ok: true, data: { servers: report.mcpServers } })
  expect(JSON.stringify([report, models, mcp])).not.toMatch(/private|obsolete|initial|https:|command|headers|apiKeyEnv/iu)
})

it('keeps the temporary Host default out of a fresh profile and a dynamic user selection', async () => {
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'config-editor', name: 'cordis:editor' }, { id: 'settings', name: 'cordis:settings' },
    { id: 'agent-default-model', name: 'cordis:model', config: { provider: 'mock', model: 'transient' } },
  ] })
  const describe = vi.spyOn(ctx.settings, 'describe')
  for (const patch of [undefined, "- id: agent-default-model\n  config: { provider: mock, model: !!js \"'evaluated'\" }\n"]) {
    const report = inspectConfiguration(await overlays(patch))
    expect(report).toStrictEqual({ mcpServers: [], models: [], defaultModel: undefined })
    const result = await inspectMuse(ctx, { ...request, ...report, kind: 'models' })
    expect(result).toMatchObject({ ok: true, data: { source: 'profile', default: null, models: [] } })
    expect(JSON.stringify(result)).not.toMatch(/transient|evaluated/u)
  }
  expect(describe).not.toHaveBeenCalled()
})

it('leaves a dynamic inventory unchecked without dropping independent literal selections', async () => {
  const home = await overlays(`
- id: agent-default-model
  config: { provider: demo, model: saved }
- id: llm-pi-ai
  config: { providers: { demo: { models: [{ id: !!js "'evaluated'" }] } } }
- insert:
    - name: '@deepseek-ai/dsh-mcp-client'
      disabled: !!js "false"
      config: { serverName: dynamic }
`)
  const report = inspectConfiguration(home)
  expect(report).toStrictEqual({ defaultModel: { provider: 'demo', model: 'saved' }, models: undefined, mcpServers: undefined })
  const ctx = await profile()
  expect(await inspectMuse(ctx, { ...request, ...report, kind: 'models' })).toMatchObject({
    ok: false, data: { default: report.defaultModel, models: null },
  })
  expect(await inspectMuse(ctx, { ...request, ...report, kind: 'mcp' })).toMatchObject({ ok: false, data: { reason: 'mcp-unchecked' } })
})

it('distinguishes absent files from a malformed overlay, a non-file or a redirected profile directory', async () => {
  const malformed = await overlays('[]', '[private')
  const directory = await overlays()
  await mkdir(join(directory, 'cordis.patch.yml'))
  const redirect = await overlays()
  await symlink(malformed, join(redirect, 'profiles'), 'junction')
  for (const home of [malformed, directory, redirect]) {
    expect(inspectConfiguration(home)).toStrictEqual({ defaultModel: undefined, models: undefined, mcpServers: undefined })
  }
})
