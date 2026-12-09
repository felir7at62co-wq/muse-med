/** `muse_script_fetch`: a library script's version saved into the workspace one episode per file, never through the context. */
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import * as files from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseConsoleError, type MuseConsoleClient } from '../src/console.ts'
import { mountMuseScriptFetch } from '../src/script-fetch.ts'

vi.mock('node:fs/promises', { spy: true })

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

async function fixture(ability: ReturnType<typeof library>, bot?: { id: string; name: string }) {
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => {
    // A stand-in for DS Bot's Bot team, which names the Bot of session `s-1`.
    if (bot !== undefined) scope.provide('museCallLabels', { bot: (session: string) => session === 's-1' ? bot : undefined } as never)
    mountMuseScriptFetch(scope, { ability })
  } })
  await fiber.await()
  const cwd = await mkdtemp(join(tmpdir(), 'muse-script-fetch-'))
  directories.push(cwd)
  let next = 0
  const invoke = (args: object, where: string | null = cwd, signal = new AbortController().signal) => executeToolFixture(ctx, {
    name: 'muse_script_fetch', arguments: args, callId: ToolCallId(`fetch-${++next}`), signal,
    ...where === null ? {} : { agent: { id: 's-1', session: { header: { cwd: where } } } } as never })
  const call = async (args: object, where?: string | null) => (await invoke(args, where)).value as Record<string, unknown>
  return { ctx, fiber, cwd, invoke, call }
}

it('registers one deferred tool that names how to find a script first, and removes it on unload', async () => {
  const f = await fixture(library(1))
  const [schema] = f.ctx.tools.schemas()
  expect(schema?.name).toBe('muse_script_fetch')
  expect(schema?.deferLoading).toBe(true)
  expect(schema?.description).toContain('scripts.list')
  expect(f.ctx.tools.get('muse_script_fetch')?.presentCall?.({ id: 42, version: 2 })).toEqual({ card: 'generic', title: '剧本 42 第2版', kind: 'read' })
  expect(f.ctx.tools.get('muse_script_fetch')?.presentCall?.({ id: 42 })).toEqual({ card: 'generic', title: '剧本 42', kind: 'read' })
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
  expect(await f.call({ id: 42, version: 0 })).toMatchObject({ state: 'failed', code: 'invalid' })
  expect(await f.call({ id: 42 }, null)).toMatchObject({ state: 'failed', code: 'workspace-required' })
  expect(await f.call({ id: 42 }, join(f.cwd, 'missing'))).toMatchObject({ state: 'failed', code: 'workspace-required' })
  expect(ability).not.toHaveBeenCalled()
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

it('writes into a numbered folder when older content occupies the original names', async () => {
  const f = await fixture(library(1))
  const base = join(f.cwd, '底子')
  const name = '真千金驾到_统统闪开（剧本42·第3版）'
  const first = join(base, name)
  const second = join(base, `${name}-2`)
  const third = join(base, `${name}-3`)
  await mkdir(first, { recursive: true })
  await mkdir(second)
  await mkdir(join(third, '第1集.md'), { recursive: true })
  await writeFile(join(first, 'notes.md'), 'other notes')
  await writeFile(join(second, '第1集.md'), 'a previous edit')
  await writeFile(join(base, `${name}-4`), 'other file')
  const path = join('底子', `${name}-5`)
  expect(await f.call({ id: 42 })).toMatchObject({ state: 'saved', path })
  expect(await readFile(join(f.cwd, path, '第1集.md'), 'utf8')).toBe('▲ 第1场。\n林晚：你回来了。')
  expect(await readFile(join(first, 'notes.md'), 'utf8')).toBe('other notes')
  expect(await readFile(join(second, '第1集.md'), 'utf8')).toBe('a previous edit')
  expect(await readFile(join(base, `${name}-4`), 'utf8')).toBe('other file')
})

it('removes an incomplete folder and lets the same version be saved on retry', async () => {
  const f = await fixture(library(2))
  const path = join('底子', '真千金驾到_统统闪开（剧本42·第3版）')
  const folder = join(await realpath(f.cwd), path)
  const { open } = await vi.importActual<typeof files>('node:fs/promises')
  const writes = vi.spyOn(files, 'open').mockImplementation(async (file, flags, mode) => {
    if (file === join(folder, '第2集.md') && flags === 'wx') throw new Error('Test write failed')
    return await open(file, flags, mode)
  })
  try {
    expect(await f.call({ id: 42 })).toMatchObject({ state: 'failed', code: 'write-failed' })
    expect(writes.mock.calls.filter(([file, flags]) => typeof file === 'string' && dirname(file) === folder && flags === 'wx'))
      .toEqual([[join(folder, '第1集.md'), 'wx'], [join(folder, '第2集.md'), 'wx']])
    expect(await readdir(join(f.cwd, '底子'))).toEqual([])
  } finally {
    writes.mockRestore()
  }
  expect(await f.call({ id: 42 })).toMatchObject({ state: 'saved', path, episodes: 2 })
  expect((await readdir(join(f.cwd, path))).sort()).toEqual(['第1集.md', '第2集.md'])
})

it('returns empty and invalid page results without creating workspace files', async () => {
  const ability = library(0)
  const f = await fixture(ability)
  const script = { id: 42, title: 'Library script' }
  const page = (episodes: readonly { order: number; content: string }[], total: number) =>
    ({ version: 2, at: 1, do: 'scripts.read', result: { script, exam: '', episodes: { version: 3, total, episodes } } })
  expect(await f.call({ id: 42 })).toMatchObject({ state: 'failed', code: 'empty' })
  ability.mockResolvedValueOnce(page([{ order: 1, content: 'a' }], 2)).mockResolvedValueOnce(page([], 2))
  expect(await f.call({ id: 42 })).toMatchObject({ state: 'failed', code: 'invalid-response' })
  ability.mockResolvedValueOnce(page([{ order: 1, content: 'a' }, { order: 1, content: 'b' }], 2))
  expect(await f.call({ id: 42 })).toMatchObject({ state: 'failed', code: 'invalid-response' })
  ability.mockResolvedValueOnce(page([{ order: 1, content: 'a'.repeat(8 * 1024 * 1024 + 1) }], 1))
  expect(await f.call({ id: 42 })).toMatchObject({ state: 'failed', code: 'invalid-response' })
  expect(await readdir(f.cwd)).toEqual([])

  ability.mockResolvedValueOnce(page([{ order: 1, content: 'Plain text only' }], 1))
  const saved = await f.call({ id: 42 })
  expect(saved).toMatchObject({ state: 'saved', han: { total: 0, min: 0, avg: 0, max: 0 } })
  expect(saved).not.toHaveProperty('kind')
  expect(saved).not.toHaveProperty('workId')
})

it('propagates cancellation during a library read and writes no episode files', async () => {
  const ability = library(1)
  const f = await fixture(ability)
  const controller = new AbortController()
  ability.mockImplementationOnce(async () => {
    controller.abort(new DOMException('Reader cancelled during script fetch', 'AbortError'))
    controller.signal.throwIfAborted()
  })
  const result = await f.invoke({ id: 42 }, f.cwd, controller.signal)
  expect(result.isError).toBe(true)
  expect(JSON.stringify(result)).toContain('Reader cancelled during script fetch')
  expect(ability).toHaveBeenCalledOnce()
  expect(await readdir(f.cwd)).toEqual([])
})
