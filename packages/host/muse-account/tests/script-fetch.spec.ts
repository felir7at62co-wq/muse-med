/** `muse_script_fetch`: a library script's version saved into the workspace one episode per file, never through the context. */
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseConsoleError, type MuseConsoleClient } from '../src/console.ts'
import { mountMuseScriptFetch } from '../src/script-fetch.ts'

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
  const call = async (args: object, where: string | null = cwd) => (await executeToolFixture(ctx, {
    name: 'muse_script_fetch', arguments: args, callId: ToolCallId(`fetch-${++next}`), signal: new AbortController().signal,
    ...where === null ? {} : { agent: { id: 's-1', session: { header: { cwd: where } } } } as never })).value as Record<string, unknown>
  return { ctx, fiber, cwd, call }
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
