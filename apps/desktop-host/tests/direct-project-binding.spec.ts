/** Desktop project binding through the Loader, native executor and official MCP transport. HTTP and login stay offline. */
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import * as Jubian from '@deepseek-ai/dsh-tool-jubian'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import { MemoryCredentials } from '../../../packages/credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../packages/settings/settings/tests/configuration-fixture.ts'
import * as Drama from '../src/product-drama-settings.ts'

const fixtureKey = 'offline-current-key'
const invalid = { isError: true, error: { info: { name: 'ToolArgsError', code: 'INVALID_ARGS' } } }
const changes = { jubian_script_id: 123 }
const detail = { name: 'get_script_detail', arguments: { scriptId: 123 } }
const local = '{"legacy":"keep"}'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

async function desktop(route: 'official' | 'forced' | 'direct' | 'history' = 'official') {
  const root = await mkdtemp(join(tmpdir(), 'desktop-project-binding-'))
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  vi.stubEnv('DSH_HOME', root)
  vi.stubEnv('MUSE_DESKTOP_HOST', route === 'forced' ? '1' : undefined)
  vi.stubEnv('MUSE_JUBIAN_HISTORY_READ_ONLY', route === 'history' ? '1' : undefined)
  const reads: unknown[] = []
  const remote = vi.fn(async (): Promise<object> => ({ code: 200, data: { projectId: '123', scriptName: 'never-log-detail' } }))
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe('https://mcp.jubianai.net/api/open/mcp')
    expect(init.method).toBe('POST')
    const headers = new Headers(init.headers)
    expect(headers.get('x-api-key')).toBe(fixtureKey)
    expect(headers.has('authorization')).toBe(false)
    if (typeof init.body !== 'string') throw new Error('No RPC request')
    const { method, id, params } = JSON.parse(init.body) as { method: string; id?: number; params: unknown }
    const reply = (result: object) => Response.json({ jsonrpc: '2.0', id, result })
    if (method === 'initialize') return reply({
      protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'offline', version: '1' },
    })
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    expect(method).toBe('tools/call')
    reads.push(params)
    return reply({ structuredContent: await remote() })
  })
  vi.stubGlobal('fetch', fetch)
  const config = route === 'forced' || route === 'direct' ? { directOnly: true } : { officialMcp: true }
  const { ctx, home } = await configurationFixture({ hmr: false, rows: [
    { id: 'config-editor', name: 'cordis:editor' }, { id: 'settings', name: 'cordis:settings' },
    { id: 'executor', name: 'cordis:executor' }, { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'legacy-fixture' } },
    { id: 'drama-settings', name: 'cordis:drama' },
    { id: 'tool-jubian', name: 'cordis:jubian', config: { ...config, workspaceSecrets: false } },
  ], builtins: { executor: NativeToolExecutor, prompt: SystemPrompt, tools: Tools,
    credentials: MemoryCredentials, drama: Drama, jubian: Jubian } })
  const identity = { id: 'employee-a', username: 'employee', origin: 'https://muse.example', login: 'private-login' }
  const account = vi.fn(async (): Promise<typeof identity | undefined> => ({ ...identity }))
  ctx.provide('museAccount', { verifiedLoginOwner: account, loginIdentity: async () => identity.login })
  const legacy = vi.spyOn(ctx.credentials, 'resolve')
  const configure = async () => {
    const { owner } = await ctx.jubianToken.officialStatus()
    if (!owner) throw new Error('Expected local account')
    await expect(ctx.jubianToken.officialSet(fixtureKey, owner)).resolves.toMatchObject({ state: 'configured' })
    return owner
  }
  const call = (args: object) => executeModelToolFixture(ctx, {
    name: 'drama_project', callId: ToolCallId('project-binding'), signal: new AbortController().signal,
    arguments: { project_dir: home, reason: 'Verified project', ...args },
  })
  const preview = async () => {
    const result = await call({ action: 'preview', changes })
    expect(result.isError, JSON.stringify(result.error)).toBe(false)
    const block = result.content[0]
    if (block?.type !== 'text') throw new Error('Missing project preview')
    expect(block.text).not.toMatch(/offline-current-key|private-login|legacy-fixture|never-log-detail|jubian_budget/u)
    expect(block.text).toContain('绑定项目不授予付费权限。')
    const { expected_revision, preview_fingerprint } = JSON.parse(block.text) as Record<string, string>
    expect(preview_fingerprint).toMatch(/^[0-9a-f]{64}$/u)
    return { action: 'update', changes, expected_revision, preview_fingerprint }
  }
  const unchanged = async () => {
    expect(await readFile(join(home, 'project_config.json'), 'utf8')).toBe(local)
    expect((await readdir(home)).filter(path => path.includes('project') || path.endsWith('.tmp'))).toEqual(['project_config.json'])
    expect(legacy).not.toHaveBeenCalled()
  }
  return { ctx, home, call, fetch, remote, reads, configure, account, identity, preview, unchanged, legacy,
    config: join(home, 'project_config.json'), bible: join(home, 'project-bible.md') }
}

it('checks the official ID twice before the first binding and leaves local reads and unrelated edits offline', async () => {
  const f = await desktop()
  expect(await f.call({ action: 'preview', changes })).toMatchObject(invalid)
  await expect(readFile(f.config)).rejects.toMatchObject({ code: 'ENOENT' })
  await writeFile(f.config, local)
  for (const id of [0, -1, 1.1, Number.MAX_SAFE_INTEGER + 1]) {
    expect((await f.call({ action: 'preview', changes: { jubian_script_id: id } })).isError).toBe(true)
  }
  expect(await f.call({ action: 'bind_only', changes })).toMatchObject(invalid)
  expect(await f.call({ action: 'preview', changes, migration_from: { project_dir: f.home, script_id: 9 } })).toMatchObject(invalid)
  expect(await f.call({ action: 'preview', changes: { package_bindings: [] } })).toMatchObject(invalid)
  expect(f.account).not.toHaveBeenCalled()
  expect(f.fetch).not.toHaveBeenCalled()
  expect(await f.call({ action: 'preview', changes })).toMatchObject({
    isError: true, error: { info: { code: 'JUBIAN_MCP_MISSING_KEY' } },
  })
  await f.unchanged()
  await f.configure()
  const update = await f.preview()
  expect(f.reads).toEqual([detail])
  await f.unchanged()
  expect(await f.call({ ...update, expected_revision: 'missing' })).toMatchObject(invalid)
  expect(await f.call({ ...update, preview_fingerprint: 'forged' })).toMatchObject(invalid)
  expect(await f.call({ ...update, reason: 'unreviewed edit' })).toMatchObject(invalid)
  await f.unchanged()
  f.remote.mockResolvedValueOnce({ scriptId: 123 })
  const result = await f.call(update)
  expect(result.isError).toBe(false)
  const saved = await readFile(f.config, 'utf8')
  expect(JSON.parse(saved)).toMatchObject({ ...changes, legacy: 'keep', project_bible: { revision: 1 } })
  const bible = await readFile(f.bible, 'utf8')
  expect(bible).toContain('远端项目：123')
  expect(bible).toContain('绑定项目不授予付费权限。')
  expect(bible).not.toContain('jubian_budget')
  expect(JSON.stringify([saved, bible, result])).not.toMatch(/offline-current-key|legacy-fixture|private-login|never-log-detail/u)
  expect((await f.call(update)).isError).toBe(true)
  expect((await f.call({ action: 'preview', changes: { jubian_script_id: 234 } })).isError).toBe(true)
  expect((await f.call({ action: 'read' })).value).toMatchObject({
    project_identity: { account: 'not_checked', jubian: { status: 'recorded', script_id: 123 } },
  })
  expect((await f.call({ action: 'preview', changes: { title: 'Local' } })).isError).toBe(false)
  expect(await readFile(f.config, 'utf8')).toBe(saved)
  expect(f.reads).toEqual([detail, detail])
  expect(f.fetch).toHaveBeenCalledTimes(6)
  expect(f.legacy).not.toHaveBeenCalled()
})

it('forces official verification on an older desktop overlay and repairs a stale bible only for the same ID', async () => {
  const f = await desktop('forced')
  await f.configure()
  await writeFile(f.config, JSON.stringify(changes))
  await writeFile(f.bible, '远端项目：未绑定')
  expect((await f.call(await f.preview())).isError).toBe(false)
  expect(await readFile(f.bible, 'utf8')).toContain('远端项目：123')
  const update = await f.preview()
  const saved = await readFile(f.config)
  const plugin = [...f.ctx.loader.entries()].find(row => row.options.id === 'tool-jubian')?.fiber
  if (!plugin) throw new Error('Missing official plugin')
  await plugin.dispose()
  expect(f.ctx.get('jubianOfficialBinding')).toBeUndefined()
  for (const args of [update, { action: 'preview', changes }]) {
    expect(await f.call(args)).toMatchObject({
      isError: true, error: { info: { name: 'ToolContextUnavailableError', code: 'TOOL_CONTEXT_UNAVAILABLE' } },
    })
  }
  expect(await readFile(f.config)).toEqual(saved)
  expect(f.reads).toEqual([detail, detail, detail])
  expect(f.legacy).not.toHaveBeenCalled()
})

it.each(['direct', 'history'] as const)('keeps provider IDs out of the %s route while permitting local edits', async (route) => {
  const f = await desktop(route)
  await writeFile(f.config, local)
  expect(f.ctx.get('jubianOfficialBinding')).toBeUndefined()
  expect(await f.call({ action: 'preview', changes })).toMatchObject(invalid)
  expect((await f.call({ action: 'preview', changes: { title: 'Short drama' } })).isError).toBe(false)
  await f.unchanged()
  expect(f.fetch).not.toHaveBeenCalled()
})

it.each([
  [{ scriptId: 456 }, 'JUBIAN_MCP_PROJECT_UNCONFIRMED'],
  [{ scriptId: 123, projectId: 456 }, 'JUBIAN_MCP_PROJECT_UNCONFIRMED'],
  [{ id: 123 }, 'JUBIAN_MCP_PROJECT_UNCONFIRMED'],
  [{ success: false, scriptId: 123, message: 'never-log-detail' }, 'JUBIAN_MCP_BUSINESS'],
] as const)('refuses a changed official receipt at update without writing %j', async (reply, code) => {
  const f = await desktop()
  await writeFile(f.config, local)
  await f.configure()
  const update = await f.preview()
  f.remote.mockResolvedValueOnce(reply)
  const error = await f.call(update)
  expect(error).toMatchObject({ isError: true, error: { info: { code } } })
  expect(JSON.stringify(error)).not.toMatch(/offline-current-key|private-login|never-log-detail/u)
  expect(f.reads).toEqual([detail, detail])
  await f.unchanged()
})

it('keeps files unchanged on logout, key removal and silent identity changes between preview and update', async () => {
  const f = await desktop()
  await writeFile(f.config, local)
  const owner = await f.configure()
  const update = await f.preview()
  f.account.mockResolvedValueOnce(undefined)
  expect(await f.call(update)).toMatchObject({ isError: true, error: { info: { code: 'JUBIAN_MCP_SIGNED_OUT' } } })
  f.identity.login = 'different-login'
  expect(await f.call(update)).toMatchObject(invalid)
  f.identity.login = 'private-login'
  await expect(f.ctx.jubianToken.officialUnset(owner)).resolves.toMatchObject({ state: 'missing' })
  expect(await f.call(update)).toMatchObject({ isError: true, error: { info: { code: 'JUBIAN_MCP_MISSING_KEY' } } })
  await f.configure()
  expect(await f.call(update)).toMatchObject(invalid)
  expect(f.reads).toEqual([detail])
  await f.unchanged()
})

it('discards the official reply if the account changes while the save is waiting for Jubian', async () => {
  const f = await desktop()
  await writeFile(f.config, local)
  await f.configure()
  const update = await f.preview()
  f.remote.mockImplementationOnce(async () => {
    f.identity.id = 'employee-b'
    return { scriptId: 123 }
  })
  expect(await f.call(update)).toMatchObject({ isError: true, error: { info: { code: 'JUBIAN_MCP_OWNER_CHANGED' } } })
  await f.unchanged()
  expect(f.reads).toEqual([detail, detail])
})

it('does not overwrite a newer local revision that arrived during the official read', async () => {
  const f = await desktop()
  await writeFile(f.config, local)
  await f.configure()
  const update = await f.preview()
  f.remote.mockImplementationOnce(async () => {
    await writeFile(f.config, '{"newer":1}')
    return { scriptId: 123 }
  })
  expect((await f.call(update)).isError).toBe(true)
  expect(await readFile(f.config, 'utf8')).toBe('{"newer":1}')
  await expect(readFile(f.bible)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(f.reads).toEqual([detail, detail])
})
