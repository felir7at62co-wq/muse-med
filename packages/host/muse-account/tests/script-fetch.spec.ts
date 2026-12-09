/** `muse_script_fetch`: a library script's version saved into the workspace one episode per file, never through the context. */
import * as fs from 'node:fs/promises'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseConsoleError, type MuseConsoleClient } from '../src/console.ts'
import { mountMuseScriptFetch } from '../src/script-fetch.ts'

vi.mock('node:fs/promises', async original => ({ ...await original<typeof import('node:fs/promises')>() }))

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
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'muse-script-fetch-')))
  directories.push(cwd)
  let next = 0
  const invoke = (args: object, where: string | null = cwd, signal = new AbortController().signal) => executeToolFixture(ctx, {
    name: 'muse_script_fetch', arguments: args, callId: ToolCallId(`fetch-${++next}`), signal,
    ...where === null ? {} : { agent: { id: 's-1', session: { header: { cwd: where } } } } as never })
  const call = async (args: object, where: string | null = cwd) => (await invoke(args, where)).value as Record<string, unknown>
  return { ctx, fiber, cwd, call, invoke }
}

it('registers one deferred tool that names how to find a script first, and removes it on unload', async () => {
  const f = await fixture(library(1))
  const [schema] = f.ctx.tools.schemas()
  expect(schema?.name).toBe('muse_script_fetch')
  expect(schema?.deferLoading).toBe(true)
  expect(schema?.description).toContain('scripts.list')
  expect(f.ctx.tools.get('muse_script_fetch')?.presentCall?.({ id: 42, version: 2 })).toEqual({ card: 'generic', title: '剧本 42 第2版', kind: 'read' })
  expect(f.ctx.tools.get('muse_script_fetch')?.presentCall?.({ id: 42 })).toMatchObject({ title: '剧本 42' })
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

const script = { id: 42, title: '对白' }
const edition = (episodes: readonly { order: number; content: string }[], total = episodes.length) => ({
  result: { script, episodes: { version: 3, total, episodes } },
})

it('saves a version without optional metadata and reports the count for non-Chinese text', async () => {
  const ability = library(1).mockResolvedValueOnce(edition([{ order: 1, content: 'Night shift 1' }]))
  const f = await fixture(ability)
  const saved = await f.call({ id: 42 })
  expect(saved).toMatchObject({ state: 'saved', title: '对白', episodes: 1, han: { total: 0, min: 0, avg: 0, max: 0 } })
  expect(saved).not.toHaveProperty('kind')
  expect(saved).not.toHaveProperty('workId')
  expect(await readFile(join(f.cwd, '底子', '对白（剧本42·第3版）', '第1集.md'), 'utf8')).toBe('Night shift 1')
})

it.each([
  { title: 'empty', answer: edition([]), code: 'empty' },
  { title: 'short', answer: edition([], 2), code: 'invalid-response' },
  { title: 'duplicate', answer: edition([{ order: 1, content: '甲' }, { order: 1, content: '乙' }]), code: 'invalid-response' },
  { title: 'too large', answer: () => edition([{ order: 1, content: 'x'.repeat(8 * 1024 * 1024 + 1) }]), code: 'invalid-response' },
])('reports a $title script before writing files', async ({ answer, code }) => {
  const f = await fixture(library(0).mockResolvedValueOnce(typeof answer === 'function' ? answer() : answer))
  await expect(f.call({ id: 42 })).resolves.toMatchObject({ state: 'failed', code })
  expect(await readdir(f.cwd)).toEqual([])
})

it('keeps existing changes and reuses an exact copy in the next numbered folder', async () => {
  const f = await fixture(library(1))
  const folder = join('底子', '真千金驾到_统统闪开（剧本42·第3版）')
  await expect(f.call({ id: 42 })).resolves.toMatchObject({ state: 'saved', path: folder })
  const first = join(f.cwd, folder, '第1集.md')
  await writeFile(first, '本地改稿')
  await expect(f.call({ id: 42 })).resolves.toMatchObject({ state: 'saved', path: `${folder}-2` })
  expect(await readFile(first, 'utf8')).toBe('本地改稿')
  await writeFile(join(f.cwd, folder, 'notes.txt'), '保留')
  await expect(f.call({ id: 42 })).resolves.toMatchObject({ state: 'saved', path: `${folder}-2`, alreadyThere: true })
})

it('leaves existing files and occupied edition names intact when no name is free', async () => {
  const f = await fixture(library(1))
  const base = join(f.cwd, '底子')
  const folder = '真千金驾到_统统闪开（剧本42·第3版）'
  await mkdir(base)
  await writeFile(join(base, folder), '已有内容')
  await Promise.all(Array.from({ length: 49 }, async (_, index) => { await mkdir(join(base, `${folder}-${index + 2}`)) }))
  await expect(f.call({ id: 42 })).resolves.toMatchObject({ state: 'failed', code: 'write-failed' })
  expect(await readFile(join(base, folder), 'utf8')).toBe('已有内容')
  expect(await readdir(base)).toHaveLength(50)
})

it('removes the new edition folder when writing the second episode fails', async () => {
  const f = await fixture(library(2))
  const base = join(f.cwd, '底子')
  const editionFolder = join(base, '真千金驾到_统统闪开（剧本42·第3版）')
  const original = fs.open
  let firstEpisode: string | undefined
  const open = vi.spyOn(fs, 'open').mockImplementation(async (path, ...args) => {
    if (path === join(editionFolder, '第2集.md')) {
      firstEpisode = await readFile(join(editionFolder, '第1集.md'), 'utf8')
      throw new Error('second episode unavailable')
    }
    return await original(path, ...args)
  })
  try { await expect(f.call({ id: 42 })).resolves.toMatchObject({ state: 'failed', code: 'write-failed' }) }
  finally { open.mockRestore() }
  expect(firstEpisode).toContain('第1场')
  expect(await readdir(base)).toEqual([])
})

it('leaves no files when the caller cancels while the console is reading', async () => {
  const cancel = new AbortController()
  const reason = new Error('cancelled script read')
  const ability = library(1).mockImplementationOnce(async () => { cancel.abort(reason); throw reason })
  const f = await fixture(ability)
  await expect(f.invoke({ id: 42 }, f.cwd, cancel.signal)).resolves.toMatchObject({ isError: true })
  expect(ability).toHaveBeenCalledOnce()
  expect(cancel.signal.aborted).toBe(true)
  expect(await readdir(f.cwd)).toEqual([])
})
