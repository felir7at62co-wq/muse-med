/** `muse_script_fetch`: a library script's version saved into the workspace one episode per file, never through the context. */
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseConsoleClient, MuseConsoleError } from '../src/console.ts'
import { mountMuseScriptFetch } from '../src/script-fetch.ts'
import { writeMuseSession } from '../src/session.ts'

const contexts: Context[] = []
const directories: string[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

/** A library script of `count` episodes, read 20 at a time the way the console's scripts.read answers. */
function library(count: number, version = 3) {
  const all = Array.from({ length: count }, (_value, index) => ({ order: index + 1, content: `▲ 第${index + 1}场。\n林晚：你回来了。${'好'.repeat(index)}` }))
  return vi.fn<MuseConsoleClient['ability']>(async (_name, args) => {
    const from = Number(args.from ?? 0)
    return { version: 2, at: 1, do: 'scripts.read', result: {
      script: { id: 42, title: '真千金驾到/统统闪开', kind: 'transcribe', status: 'final', platform: 'hongguo', work_id: 'hongguo:1' },
      episodes: { version, total: count, episodes: all.filter(item => item.order >= from).slice(0, 20) },
    } }
  })
}

async function fixture(ability: ReturnType<typeof library>, bot?: { id: string; name: string },
  desktop?: { owner: () => boolean; client?: MuseConsoleClient }) {
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  if (desktop !== undefined) ctx.provide('sessionController', { isDesktopOwnerTurn: desktop.owner } as never)
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => {
    // A stand-in for DS Bot's Bot team, which names the Bot of session `s-1`.
    if (bot !== undefined) scope.provide('museCallLabels', { bot: (session: string) => session === 's-1' ? bot : undefined } as never)
    mountMuseScriptFetch(scope, desktop?.client ?? { ability })
  } })
  await fiber.await()
  const cwd = await mkdtemp(join(tmpdir(), 'muse-script-fetch-'))
  directories.push(cwd)
  let next = 0
  const raw = async (args: object, where: string | null = cwd, signal = new AbortController().signal) => await executeToolFixture(ctx, {
    name: 'muse_script_fetch', arguments: args, callId: ToolCallId(`fetch-${++next}`), signal,
    ...where === null ? {} : { agent: { id: 's-1', session: { header: { cwd: where } } } } as never })
  const call = async (args: object, where: string | null = cwd) => (await raw(args, where)).value as Record<string, unknown>
  return { ctx, fiber, cwd, call, raw }
}

/** Use the real login binding with a temporary test identity and a local page provider. */
async function desktopFixture(ability: ReturnType<typeof library>) {
  const directory = await mkdtemp(join(tmpdir(), 'muse-script-login-'))
  directories.push(directory)
  const baseUrl = 'https://muse.test'
  const sessionFile = join(directory, 'session.json')
  const signIn = async (key: string) => await writeMuseSession(sessionFile,
    { baseUrl, username: 'reader', cookie: `__Host-muse=${key.repeat(43)}` })
  await signIn('A')
  const client = new MuseConsoleClient({ baseUrl, sessionFile, consolePath: '/console/api', requestTimeoutMs: 60_000,
    fetcher: async () => { throw new Error('Unexpected request outside the test reader') } })
  const bind = client.forDesktop.bind(client)
  const onVerify = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
  const bound = vi.spyOn(client, 'forDesktop').mockImplementation(async (signal) => {
    const account = await bind(signal)
    vi.spyOn(account, 'ability').mockImplementation(ability)
    const verify = account.checkLogin.bind(account)
    vi.spyOn(account, 'checkLogin').mockImplementation(async () => {
      await onVerify()
      await verify()
    })
    return account
  })
  const owner = vi.fn(() => true)
  const f = await fixture(ability, undefined, { owner, client })
  f.ctx.effect(() => () => { client.dispose() }, 'dispose test script client')
  return { ...f, owner, client, bound, signIn, onVerify }
}

it('registers one deferred tool that names how to find a script first, and removes it on unload', async () => {
  const f = await fixture(library(1))
  const [schema] = f.ctx.tools.schemas()
  expect(schema?.name).toBe('muse_script_fetch')
  expect(schema?.deferLoading).toBe(true)
  expect(schema?.description).toContain('scripts.list')
  expect(f.ctx.tools.get('muse_script_fetch')?.presentCall?.({ id: 42, version: 2 })).toEqual({ card: 'generic', title: '剧本 42 第2版', kind: 'read' })
  await f.fiber.dispose()
  expect(f.ctx.tools.schemas()).toEqual([])
})

it('pages through every episode of one version and writes one Markdown file per episode, reporting counts and the parent', async () => {
  const ability = library(45)
  const f = await fixture(ability)
  const result = await f.call({ id: 42 })
  const folder = join('底子', '真千金驾到_统统闪开（剧本42·第3版）')
  expect(result).toMatchObject({ state: 'saved', path: folder, title: '真千金驾到/统统闪开', episodes: 45, kind: 'transcribe', workId: 'hongguo:1',
    parent: { scriptId: 42, version: 3 } })
  expect(result.han).toEqual({ total: 45 * 8 + (44 * 45) / 2, min: 8, avg: 30, max: 52 })
  expect(JSON.stringify(result)).not.toContain('你回来了')
  // The first page fixes the version, so later pages ask for that version, not whatever is current by then.
  expect(ability.mock.calls.map(([, args]) => args)).toEqual([
    { id: 42, from: 0, count: 20 }, { id: 42, version: 3, from: 21, count: 20 }, { id: 42, version: 3, from: 41, count: 20 }])
  const files = await readdir(join(f.cwd, folder))
  expect(files).toHaveLength(45)
  expect(await readFile(join(f.cwd, folder, '第1集.md'), 'utf8')).toBe('▲ 第1场。\n林晚：你回来了。')
  // The same version again is the same folder; nothing is rewritten or numbered.
  expect(await f.call({ id: 42, version: 3 })).toMatchObject({ state: 'saved', path: folder, alreadyThere: true })
  expect(await readdir(join(f.cwd, '底子'))).toEqual(['真千金驾到_统统闪开（剧本42·第3版）'])
})

it('asks for each page as the Bot the Bot team names for the session, so a grading Bot reads a script under exam', async () => {
  const grader = { id: 'bot-grader', name: '阅卷' }
  const ability = library(1)
  const f = await fixture(ability, grader)
  expect(await f.call({ id: 42 })).toMatchObject({ state: 'saved', episodes: 1 })
  expect(ability.mock.calls.map(([, , labels]) => labels)).toEqual([{ bot: grader }])
  const unlabelled = library(1)
  await (await fixture(unlabelled)).call({ id: 42 })
  expect(unlabelled.mock.calls.map(([, , labels]) => labels)).toEqual([{ bot: undefined }])
})

it('returns the console\'s sentence for a script under exam and writes nothing', async () => {
  const EXAM = '这部剧在做对照考试，考完再开放。现在请只根据成片来写。'
  const ability = vi.fn<MuseConsoleClient['ability']>(async () => ({ version: 2, at: 1, do: 'scripts.read', result: {
    script: { id: 42, title: '顾先生的失约挚爱', kind: 'shell', status: 'final', platform: null, work_id: null }, exam: EXAM, episodes: null } }))
  const f = await fixture(ability)
  expect(await f.call({ id: 42 })).toEqual({ state: 'exam', id: 42, title: '顾先生的失约挚爱', guidance: EXAM })
  expect(ability).toHaveBeenCalledTimes(1)
  expect(await readdir(f.cwd)).toEqual([])
})

it('turns console refusals and bad arguments into fixed codes and writes nothing', async () => {
  const ability = library(2)
  const f = await fixture(ability)
  expect(await f.call({ id: 0 })).toMatchObject({ state: 'failed', code: 'invalid' })
  expect(await f.call({ id: 42 }, null)).toMatchObject({ state: 'failed', code: 'workspace-required' })
  ability.mockRejectedValueOnce(new MuseConsoleError('forbidden'))
  const refused = await f.call({ id: 42 })
  expect(refused).toMatchObject({ state: 'failed', code: 'forbidden' })
  expect(String(refused.guidance)).toContain('权限')
  ability.mockResolvedValueOnce({ version: 2, at: 1, do: 'scripts.read', result: { script: { id: 42, title: 'x' }, episodes: null } })
  expect(await f.call({ id: 42, version: 9 })).toMatchObject({ state: 'failed', code: 'not-found' })
  ability.mockResolvedValueOnce({ version: 2, at: 1, do: 'scripts.read', result: { nothing: true } })
  expect(await f.call({ id: 42 })).toMatchObject({ state: 'failed', code: 'invalid-response' })
  expect(await readdir(f.cwd)).toEqual([])
})

it('binds all desktop pages once, and refuses a desktop call without a bound reader', async () => {
  const ability = library(21)
  const f = await desktopFixture(ability)
  expect(await f.call({ id: 42 })).toMatchObject({ state: 'saved', episodes: 21 })
  expect(f.bound).toHaveBeenCalledTimes(1)
  expect(ability).toHaveBeenCalledTimes(2)
  for (const call of ability.mock.calls) expect(call[3]).toBe(f.bound.mock.calls[0]?.[0])
  const legacy = await fixture(ability, undefined, { owner: () => true })
  expect(await legacy.call({ id: 42 })).toMatchObject({ state: 'failed', code: 'forbidden' })
  expect(ability).toHaveBeenCalledTimes(2)
  expect(await readdir(legacy.cwd)).toEqual([])
})

it('stops before the next page when the login is replaced under the same username', async () => {
  const ability = library(21)
  const f = await desktopFixture(ability)
  f.onVerify.mockImplementationOnce(async () => { await f.signIn('B') })
  expect(await f.call({ id: 42 })).toMatchObject({ state: 'failed', code: 'sign-in-required' })
  expect(ability).toHaveBeenCalledTimes(1)
  expect(await readdir(f.cwd)).toEqual([])
})

it('rolls back a newly written version on revocation and keeps a previously saved version untouched', async () => {
  const ability = library(2)
  const f = await desktopFixture(ability)
  const saved = await f.call({ id: 42 })
  const original = join(f.cwd, String(saved.path), '第1集.md')
  const before = await readFile(original, 'utf8')
  ability.mockImplementation(library(2, 4))
  const version = join(f.cwd, '底子', '真千金驾到_统统闪开（剧本42·第4版）')
  let sawWritten = false
  f.onVerify.mockImplementation(async () => {
    if ((await readdir(join(f.cwd, '底子'))).length === 2) {
      sawWritten = (await readdir(version)).length === 2
      f.client.loginChanged()
    }
  })
  expect(await f.call({ id: 42 })).toMatchObject({ state: 'failed', code: 'sign-in-required' })
  expect(sawWritten).toBe(true)
  expect(await readdir(join(f.cwd, '底子'))).toEqual(['真千金驾到_统统闪开（剧本42·第3版）'])
  expect(await readFile(original, 'utf8')).toBe(before)
})

it('checks the live desktop turn before reporting reuse of a saved script', async () => {
  const f = await desktopFixture(library(1))
  const saved = await f.call({ id: 42 })
  f.onVerify.mockResolvedValueOnce(undefined).mockImplementationOnce(async () => { f.owner.mockReturnValue(false) })
  expect(await f.call({ id: 42 })).toMatchObject({ state: 'failed', code: 'forbidden' })
  expect(await readdir(join(f.cwd, String(saved.path)))).toEqual(['第1集.md'])
})

it('propagates cancellation to an older provider, even if its final reply ignores cancellation', async () => {
  const controller = new AbortController()
  const ability = library(1)
  ability.mockImplementationOnce(async (...request) => {
    const answer = await library(1)(...request)
    controller.abort()
    return answer
  })
  const f = await fixture(ability)
  const result = await f.raw({ id: 42 }, f.cwd, controller.signal)
  expect(ability.mock.calls[0]?.[3]?.aborted).toBe(true)
  expect(result).toMatchObject({ error: { info: { name: 'AbortError', code: 'ABORTED' } } })
  expect(await readdir(f.cwd)).toEqual([])
})

it('keeps only public script facts and episode text for an unknown turn', async () => {
  const ability = library(1).mockResolvedValueOnce({ version: 2, at: 1, do: 'scripts.read', result: {
    script: { id: 42, title: '旧码头', author: 'private', holder: 'private' },
    versions: [{ savedBy: 'private' }], tagLog: ['private'], origin: { user: 'private' },
    episodes: { version: 1, total: 1, episodes: [{ order: 1, title: 'private', editedBy: 'private', content: '信到了。' }] },
  } })
  const f = await fixture(ability)
  const saved = await f.call({ id: 42 })
  expect(saved).toMatchObject({ state: 'saved', title: '旧码头', parent: { scriptId: 42, version: 1 } })
  expect(JSON.stringify(saved)).not.toContain('private')
  expect(await readFile(join(f.cwd, String(saved.path), '第1集.md'), 'utf8')).toBe('信到了。')
})

it('refuses inconsistent script versions across pages without creating workspace files', async () => {
  const ability = library(21, 4).mockImplementationOnce(library(21, 3))
  const f = await fixture(ability)
  expect(await f.call({ id: 42 })).toMatchObject({ state: 'failed', code: 'invalid-response' })
  expect(await readdir(f.cwd)).toEqual([])
})
